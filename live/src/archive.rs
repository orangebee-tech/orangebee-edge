//! Ordered local archive. The durable cursor, open journal, sealed payload and
//! outbox advance in the same redb transaction. Network I/O holds no DB locks.
use crate::collect::now;
use flate2::{write::ZlibEncoder, Compression, Decompress, FlushDecompress, Status};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition, WriteTransaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env,
    io::Write,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const META: TableDefinition<&str, &[u8]> = TableDefinition::new("cursor_v1");
const OPEN: TableDefinition<u64, &[u8]> = TableDefinition::new("journal_v1");
const INDEX: TableDefinition<u64, &[u8]> = TableDefinition::new("blocks_v1");
const DATA: TableDefinition<u64, &[u8]> = TableDefinition::new("zlib_v1");
pub const RAW_LIMIT: usize = 512 * 1024;
pub const WIRE_LIMIT: usize = RAW_LIMIT + 4096;
const SEAL_BYTES: usize = 256 * 1024;
const MAX_RECORD: usize = 64 * 1024;
const MAX_ROWS: u64 = 2048;
const QUEUE: usize = 512;
const BATCH: usize = 128;
pub fn open_db(path: &Path) -> Result<Database> {
    let mut b = Database::builder();
    b.set_cache_size(4 * 1024 * 1024);
    Ok(b.create(path)?)
}
fn opt(key: &str, default: u64, min: u64, max: u64) -> Result<u64> {
    let n = match env::var(key) {
        Ok(v) => v.parse()?,
        Err(_) => default,
    };
    if !(min..=max).contains(&n) {
        return Err(format!("{key} must be within {min}..{max}").into());
    }
    Ok(n)
}
pub fn name_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 48
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
pub fn secret() -> Result<String> {
    let t = env::var("OB_SYNC_TOKEN").unwrap_or_default();
    if !(24..=128).contains(&t.len()) || !t.bytes().all(|c| c.is_ascii_graphic()) {
        return Err("OB_SYNC_TOKEN requires 24-128 visible ASCII characters".into());
    }
    Ok(t)
}
pub fn port() -> Result<u16> {
    Ok(opt("OB_CLOUD_PORT", 7455, 1024, 65535)? as u16)
}
struct Config {
    edge: String,
    port: u16,
    token: String,
    keep: u64,
    quota: u64,
    span: u64,
    level: u32,
    packed: bool,
    queue_bytes: u64,
    batch_ms: u64,
    batch_frames: usize,
}
impl Config {
    fn load() -> Result<Self> {
        let edge = env::var("OB_EDGE_ID").unwrap_or_else(|_| "edge-01".to_string());
        if !name_ok(&edge) {
            return Err("invalid OB_EDGE_ID".into());
        }
        Ok(Self {
            edge,
            port: port()?,
            token: if env::var("OB_LOCAL_ONLY").as_deref() == Ok("1") {
                String::new()
            } else {
                secret()?
            },
            keep: opt("OB_KEEP_HOURS", 24, 1, 8760)? * 3600000,
            quota: opt("OB_QUOTA_MIB", 512, 1, 1048576)? * 1024 * 1024,
            span: opt("OB_BLOCK_SECONDS", 30, 1, 3600)? * 1000,
            level: opt("OB_ZLIB_LEVEL", 3, 1, 9)? as u32,
            packed: match env::var("OB_ARCHIVE_MODE").as_deref() {
                Ok("packed") => true,
                Ok("journal") | Err(_) => false,
                _ => return Err("OB_ARCHIVE_MODE should be journal or packed".into()),
            },
            queue_bytes: opt("OB_QUEUE_MIB", 16, 1, 256)? * 1024 * 1024,
            batch_ms: opt("OB_BATCH_MS", 40, 1, 250)?,
            batch_frames: opt("OB_BATCH_FRAMES", BATCH as u64, 1, 1024)? as usize,
        })
    }
}
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
struct Cursor {
    edge: String,
    last: u64,
    sealed: u64,
    ack: u64,
    opened: u64,
    journal: u64,
    stored: u64,
    raw: u64,
    blocks: u64,
    pending: u64,
    expired: u64,
    #[serde(default)]
    local_only: bool,
    #[serde(default)]
    rejected: u64,
    /// Confirmed losses from prior sessions plus the last successful checkpoint.
    #[serde(default)]
    admission_rejected: u64,
    #[serde(default)]
    storage_errors: u64,
    #[serde(default)]
    last_loss_ms: u64,
    #[serde(default)]
    active_since: u64,
    #[serde(default)]
    interruptions: u64,
    #[serde(default)]
    last_interruption_ms: u64,
    #[serde(default)]
    recovered_unclean: bool,
    #[serde(default)]
    first_stamp: u64,
    #[serde(default)]
    last_stamp: u64,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Info {
    pub first: u64,
    pub last: u64,
    pub raw: u64,
    pub bytes: u64,
    pub sha256: String,
    pub created: u64,
    pub confirmed: u64,
    pub compress_us: u64,
    #[serde(default)]
    pub min_ms: u64,
    #[serde(default)]
    pub max_ms: u64,
}
fn cursor(tx: &WriteTransaction) -> Result<Cursor> {
    let table = tx.open_table(META)?;
    let value = table.get("edge")?;
    Ok(match value {
        None => Cursor::default(),
        Some(row) => serde_json::from_slice(row.value())?,
    })
}
fn save(tx: &WriteTransaction, s: &Cursor) -> Result<()> {
    tx.open_table(META)?
        .insert("edge", serde_json::to_vec(s)?.as_slice())?;
    Ok(())
}
pub fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn encode(raw: &[u8], level: u32) -> Result<Vec<u8>> {
    let mut z = ZlibEncoder::new(Vec::new(), Compression::new(level));
    z.write_all(raw)?;
    Ok(z.finish()?)
}
pub fn decode(data: &[u8]) -> Result<Vec<u8>> {
    // Require a complete stream and reject trailing data, including extra members.
    if data.len() > WIRE_LIMIT {
        return Err("compressed block too large".into());
    }
    let mut z = Decompress::new(true);
    let mut out = vec![0; RAW_LIMIT + 1];
    let status = z.decompress(data, &mut out, FlushDecompress::Finish)?;
    out.truncate(z.total_out() as usize);
    if status != Status::StreamEnd
        || out.len() > RAW_LIMIT
        || z.total_in() != data.len() as u64
        || out.last() != Some(&b'\n')
    {
        return Err("invalid stream or size".into());
    }
    Ok(out)
}
fn seal(tx: &WriteTransaction, s: &mut Cursor, ts: u64, level: u32) -> Result<()> {
    if s.journal == 0 {
        return Ok(());
    }
    let mut tail = tx.open_table(OPEN)?;
    let mut raw = Vec::with_capacity(s.journal as usize);
    let mut first = s.sealed + 1;
    for pair in tail.iter()? {
        let (k, v) = pair?;
        if k.value() != first {
            return Err("journal gap".into());
        }
        raw.extend_from_slice(v.value());
        first += 1;
    }
    if first != s.last + 1 || raw.len() as u64 != s.journal {
        return Err("journal cursor mismatch".into());
    }
    write_payload(tx, s, ts, level, &raw)?;
    tail.retain(|_, _| false)?;
    Ok(())
}
fn write_payload(
    tx: &WriteTransaction,
    s: &mut Cursor,
    ts: u64,
    level: u32,
    raw: &[u8],
) -> Result<()> {
    if raw.is_empty() || raw.len() as u64 != s.journal || s.sealed >= s.last {
        return Err("block cursor mismatch".into());
    }
    let clock = Instant::now();
    let zipped = encode(raw, level)?;
    let took = clock.elapsed().as_micros() as u64;
    let m = Info {
        first: s.sealed + 1,
        last: s.last,
        raw: s.journal,
        bytes: zipped.len() as u64,
        sha256: hash(&zipped),
        created: ts,
        confirmed: 0,
        compress_us: took,
        min_ms: s.first_stamp,
        max_ms: s.last_stamp,
    };
    tx.open_table(DATA)?.insert(m.first, zipped.as_slice())?;
    tx.open_table(INDEX)?
        .insert(m.first, serde_json::to_vec(&m)?.as_slice())?;
    s.stored += m.bytes;
    s.raw += s.journal;
    s.journal = 0;
    s.first_stamp = 0;
    s.last_stamp = 0;
    s.opened = 0;
    s.sealed = s.last;
    s.blocks += 1;
    if !s.local_only {
        s.pending += 1;
    }
    Ok(())
}
fn prune(tx: &WriteTransaction, s: &mut Cursor, ts: u64, keep: u64) -> Result<()> {
    let mut index = tx.open_table(INDEX)?;
    let mut keys = Vec::new();
    for entry in index.iter()?.take(256) {
        let (k, v) = entry?;
        let m: Info = serde_json::from_slice(v.value())?;
        if if s.local_only {
            ts.saturating_sub(m.created) < keep
        } else {
            m.confirmed == 0 || m.last > s.ack || ts.saturating_sub(m.confirmed) < keep
        } {
            break;
        }
        keys.push((k.value(), m));
    }
    if keys.is_empty() {
        return Ok(());
    }
    let mut data = tx.open_table(DATA)?;
    for (key, m) in keys {
        data.remove(key)?;
        index.remove(key)?;
        s.stored -= m.bytes;
        s.raw -= m.raw;
        s.blocks -= 1;
        s.expired += m.last - m.first + 1;
    }
    Ok(())
}
#[derive(Default)]
struct Checkpoint {
    rejected: u64,
    errors: u64,
    stopping: bool,
}
// Preferences live alongside one archive, never in the exported device map.
// Existing launches may pin individual values. A changed preference only
// becomes effective the next time this archive is opened by the service.
const POLICY_FIELDS: [(&str, &str); 5] = [
    ("hours", "OB_KEEP_HOURS"),
    ("quota_mib", "OB_QUOTA_MIB"),
    ("encoding", "OB_ARCHIVE_MODE"),
    ("level", "OB_ZLIB_LEVEL"),
    ("seconds", "OB_BLOCK_SECONDS"),
];

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct StoragePolicy {
    revision: u64,
    values: serde_json::Map<String, Value>,
}

impl StoragePolicy {
    fn read(data: Option<&[u8]>) -> Result<Self> {
        Ok(match data {
            None => Self::default(),
            Some(bytes) => serde_json::from_slice(bytes)?,
        })
    }
    fn locked() -> Vec<&'static str> {
        POLICY_FIELDS
            .iter()
            .filter_map(|(field, var)| env::var_os(var).map(|_| *field))
            .collect()
    }
    fn current(c: &Config) -> Value {
        json!({"hours":c.keep/3_600_000,"quota_mib":c.quota/1_048_576,
            "encoding":if c.packed {"packed"} else {"journal"},"level":c.level,"seconds":c.span/1000})
    }
    fn effective(&self, c: &Config, locks: &[&str]) -> Result<Value> {
        let mut values = Self::current(c);
        for (key, val) in &self.values {
            if !POLICY_FIELDS.iter().any(|(name, _)| name == key) {
                return Err("存储策略中存在未知设置".into());
            }
            if !locks.contains(&key.as_str()) {
                values[key] = val.clone();
            }
        }
        for (k, high) in [
            ("hours", 8760),
            ("quota_mib", 1_048_576),
            ("seconds", 3600),
            ("level", 9),
        ] {
            if !values[k].as_u64().is_some_and(|n| (1..=high).contains(&n)) {
                return Err(format!("存储设置 {k} 需为 1 至 {high} 的整数").into());
            }
        }
        if !matches!(values["encoding"].as_str(), Some("journal" | "packed")) {
            return Err("请选用顺序日志或内存压缩".into());
        }
        Ok(values)
    }
    fn apply(&self, c: &mut Config) -> Result<()> {
        if self.values.is_empty() {
            return Ok(());
        }
        let values = self.effective(c, &Self::locked())?;
        c.keep = values["hours"].as_u64().ok_or("保留时长无效")? * 3_600_000;
        c.quota = values["quota_mib"].as_u64().ok_or("存储配额无效")? * 1_048_576;
        c.span = values["seconds"].as_u64().ok_or("封存周期无效")? * 1000;
        c.level = values["level"].as_u64().ok_or("压缩级别无效")? as u32;
        c.packed = values["encoding"] == "packed";
        Ok(())
    }
}

impl Store {
    fn policy(&self) -> Result<Value> {
        let rd = self.db.begin_read()?;
        let meta = rd.open_table(META)?;
        let saved = StoragePolicy::read(meta.get("storage-policy")?.as_ref().map(|v| v.value()))?;
        let locks = StoragePolicy::locked();
        let current = StoragePolicy::current(&self.config);
        let next = saved.effective(&self.config, &locks)?;
        Ok(
            json!({"revision":saved.revision,"current":current,"next":next,"locked":locks,
                  "pending":next!=current}),
        )
    }
    fn save_policy(&self, input: &Value) -> Result<Value> {
        if input["confirmed"] != true {
            return Err("请预览并确认存储策略变更".into());
        }
        let tx = self.db.begin_write()?;
        let state = cursor(&tx)?;
        let mut meta = tx.open_table(META)?;
        let mut saved =
            StoragePolicy::read(meta.get("storage-policy")?.as_ref().map(|v| v.value()))?;
        if input["revision"].as_u64() != Some(saved.revision)
            || input["edge"] != state.edge
            || input["active_since"].as_u64() != Some(state.active_since)
            || input["local_only"].as_bool() != Some(state.local_only)
        {
            return Err("工作区或策略已更新，请刷新并重新核对".into());
        }
        let locks = StoragePolicy::locked();
        let old = saved.effective(&self.config, &locks)?;
        let changes = input["changes"]
            .as_object()
            .filter(|v| !v.is_empty())
            .ok_or("没有待保存的变更")?;
        for (key, value) in changes {
            if locks.contains(&key.as_str()) {
                return Err("启动配置已指定该参数，请由部署人员修改".into());
            }
            saved.values.insert(key.clone(), value.clone());
        }
        let next = saved.effective(&self.config, &locks)?;
        if next == old {
            return Err("存储策略没有变化".into());
        }
        if next["hours"].as_u64() < old["hours"].as_u64()
            && input["allow_shorter_retention"] != true
        {
            return Err("缩短保留时间可能清理旧数据，请先确认".into());
        }
        if changes.contains_key("quota_mib")
            && next["quota_mib"].as_u64().unwrap_or(0) * 1_048_576
                < state
                    .stored
                    .saturating_add(state.journal)
                    .saturating_add(4096)
        {
            return Err("配额小于当前数据用量及必要余量，请增大配额".into());
        }
        saved.revision = saved.revision.checked_add(1).ok_or("策略版本超限")?;
        meta.insert("storage-policy", serde_json::to_vec(&saved)?.as_slice())?;
        drop(meta);
        tx.commit()?;
        Ok(json!({"ok":true,"revision":saved.revision,"next":next}))
    }
}

impl Archive {
    pub fn storage_view(&self) -> Result<Value> {
        let mut v = self.status()?;
        v["policy"] = self.store.policy()?;
        v["database"] = json!(if self.store.config.token.is_empty() {
            "local.redb"
        } else {
            "edge.redb"
        });
        Ok(v)
    }
    pub fn save_policy(&self, input: &Value) -> Result<Value> {
        self.store.save_policy(input)
    }
}

struct Store {
    db: Database,
    config: Config,
}
impl Store {
    fn new(p: &Path, mut config: Config) -> Result<Self> {
        let db = open_db(p)?;
        let tx = db.begin_write()?;
        let mut s = cursor(&tx)?;
        if !s.edge.is_empty() && s.edge != config.edge {
            return Err("edge ID differs from existing database".into());
        }
        let local = config.token.is_empty() && p.file_name().is_some_and(|n| n == "local.redb");
        if !s.edge.is_empty() && s.local_only != local {
            return Err("archive mode mismatch".into());
        }
        // An unclean termination can lose in-flight records. Never invent a
        // count. Keep both the warning and the cumulative confirmed losses.
        s.recovered_unclean = s.active_since != 0;
        if s.recovered_unclean {
            s.interruptions = s.interruptions.saturating_add(1);
            s.last_interruption_ms = now();
        }
        s.active_since = now();
        s.local_only = local;
        s.edge = config.edge.clone();
        tx.open_table(DATA)?;
        tx.open_table(INDEX)?;
        tx.open_table(OPEN)?;
        {
            let meta = tx.open_table(META)?;
            StoragePolicy::read(meta.get("storage-policy")?.as_ref().map(|v| v.value()))?
                .apply(&mut config)?;
        }
        // Resume even an underfilled journal after a process restart.
        seal(&tx, &mut s, now(), config.level)?;
        prune(&tx, &mut s, now(), config.keep)?;
        save(&tx, &s)?;
        tx.commit()?;
        Ok(Self { db, config })
    }
    fn current(&self) -> Result<Cursor> {
        let read = self.db.begin_read()?;
        let t = read.open_table(META)?;
        let val = t.get("edge")?.ok_or("missing cursor")?;
        Ok(serde_json::from_slice(val.value())?)
    }
    #[cfg(test)]
    fn append(&self, batch: &[Value], ts: u64, force: bool, clean: bool) -> Result<(Cursor, u64)> {
        let frames = batch.iter().map(Payload::new).collect::<Vec<_>>();
        self.commit(&frames, ts, force, clean, Checkpoint::default())
            .map(|(s, n, _)| (s, n))
    }
    fn commit(
        &self,
        batch: &[Payload],
        ts: u64,
        force: bool,
        clean: bool,
        checkpoint: Checkpoint,
    ) -> Result<(Cursor, u64, u64)> {
        #[cfg(test)]
        let started = Instant::now();
        let tx = self.db.begin_write()?;
        let mut s = cursor(&tx)?;
        if clean {
            prune(&tx, &mut s, ts, self.config.keep)?
        }
        // Retention deletes run before this baseline. Count only fresh bytes
        // of sealed blocks, and publish them only after the transaction commits.
        let retained_after_cleanup = s.stored;
        let mut missed = 0;
        let mut buffer = Vec::new();
        let seal_batch = |s: &mut Cursor, buf: &mut Vec<u8>| -> Result<()> {
            if self.config.packed && !buf.is_empty() {
                write_payload(&tx, s, ts, self.config.level, buf)?;
                buf.clear();
                return Ok(());
            }
            seal(&tx, s, ts, self.config.level)
        };
        for item in batch {
            let id = s.last.checked_add(1).ok_or("cursor overflow")?;
            let mut line = Vec::with_capacity(item.bytes.len() + 24);
            write!(line, "[{id},")?;
            line.extend_from_slice(&item.bytes);
            line.extend_from_slice(b"]\n");
            let n = line.len() as u64;
            if line.len() > MAX_RECORD {
                missed += 1;
                continue;
            }
            if s.stored + s.journal + n + 4096 > self.config.quota {
                seal_batch(&mut s, &mut buffer)?;
                if s.stored + n + 4096 > self.config.quota {
                    missed += 1;
                    continue;
                }
            }
            let stamp = item.stamp;
            if s.journal == 0 {
                s.opened = ts;
                s.first_stamp = stamp;
                s.last_stamp = stamp;
            } else {
                s.first_stamp = s.first_stamp.min(stamp);
                s.last_stamp = s.last_stamp.max(stamp);
            }
            if self.config.packed {
                buffer.extend_from_slice(&line)
            } else {
                tx.open_table(OPEN)?.insert(id, line.as_slice())?;
            }
            s.last = id;
            s.journal += n;
            if s.journal >= SEAL_BYTES as u64 || s.last - s.sealed >= MAX_ROWS {
                seal_batch(&mut s, &mut buffer)?;
            }
        }
        if self.config.packed || force || ts.saturating_sub(s.opened) >= self.config.span {
            seal_batch(&mut s, &mut buffer)?;
        }
        if missed > 0 || checkpoint.rejected > 0 || checkpoint.errors > 0 {
            s.last_loss_ms = ts
        }
        s.rejected = s.rejected.saturating_add(missed);
        s.admission_rejected = s.admission_rejected.saturating_add(checkpoint.rejected);
        s.storage_errors = s.storage_errors.saturating_add(checkpoint.errors);
        if checkpoint.stopping {
            s.active_since = 0
        }
        save(&tx, &s)?;
        #[cfg(test)]
        let committing = Instant::now();
        tx.commit()?;
        #[cfg(test)]
        load_test::committed(s.last, batch.len(), started, committing);
        let new_bytes = s.stored.saturating_sub(retained_after_cleanup);
        Ok((s, missed, new_bytes))
    }
    fn block(&self, first: u64) -> Result<(Info, Vec<u8>)> {
        let r = self.db.begin_read()?;
        let idx = r.open_table(INDEX)?;
        let data = r.open_table(DATA)?;
        let m: Info = serde_json::from_slice(idx.get(first)?.ok_or("unknown block")?.value())?;
        let body = data.get(first)?.ok_or("missing payload")?.value().to_vec();
        if m.bytes != body.len() as u64 || hash(&body) != m.sha256 {
            return Err("payload hash mismatch".into());
        }
        Ok((m, body))
    }
    fn acknowledge(&self, m: &Info, ts: u64) -> Result<()> {
        let tx = self.db.begin_write()?;
        let mut s = cursor(&tx)?;
        if m.first != s.ack + 1 || m.last > s.sealed || m.confirmed != 0 {
            return Err("out of order receipt".into());
        }
        let mut updated = m.clone();
        updated.confirmed = ts;
        tx.open_table(INDEX)?
            .insert(m.first, serde_json::to_vec(&updated)?.as_slice())?;
        s.ack = m.last;
        s.pending -= 1;
        save(&tx, &s)?;
        tx.commit()?;
        Ok(())
    }
}

// Serialize once so the actual queue footprint is bounded by bytes as well
// as row count. No database operation ever runs with this short mutex held.
struct Payload {
    bytes: Vec<u8>,
    stamp: u64,
    submitted: Instant,
}
impl Payload {
    fn new(row: &Value) -> Self {
        let bytes = serde_json::to_vec(row).expect("JSON value");
        Self {
            bytes,
            stamp: row["time"].as_u64().unwrap_or(0),
            submitted: Instant::now(),
        }
    }
}
#[derive(Default, Serialize)]
struct Flow {
    offered: u64,
    accepted: u64,
    committed: u64,
    failed: u64,
    queue_full: u64,
    byte_limit: u64,
    too_large: u64,
    closed: u64,
    queued: u64,
    writing: u64,
    peak_queued: u64,
    resident_bytes: u64,
    peak_bytes: u64,
    capacity: usize,
    byte_budget: u64,
    batches: u64,
    peak_commit_lag_us: u64,
    #[serde(skip)]
    lag: std::collections::VecDeque<u64>,
}
impl Flow {
    fn report(&self) -> Value {
        let mut result = serde_json::to_value(self).unwrap();
        let mut sorted = self.lag.iter().copied().collect::<Vec<_>>();
        sorted.sort_unstable();
        let get = |q: usize| {
            sorted
                .get((q * sorted.len()).div_ceil(100).saturating_sub(1))
                .copied()
        };
        result["commit_lag_p95_us"] = json!(get(95));
        result["commit_lag_p99_us"] = json!(get(99));
        result["lag_window"] = json!(sorted.len());
        result["rejected"] = json!(self.offered - self.accepted);
        result["uncommitted"] = json!(self.queued + self.writing);
        result
    }
    fn finish(&mut self, rows: &[Payload], failed: u64) {
        if rows.is_empty() {
            return;
        }
        self.writing -= rows.len() as u64;
        self.batches += 1;
        self.failed += failed;
        self.committed += rows.len() as u64 - failed;
        let t = Instant::now();
        for f in rows {
            self.resident_bytes -= f.bytes.capacity() as u64;
            if failed == 0 {
                let us = t.saturating_duration_since(f.submitted).as_micros() as u64;
                if self.lag.len() == 1024 {
                    self.lag.pop_front();
                }
                self.lag.push_back(us);
                self.peak_commit_lag_us = self.peak_commit_lag_us.max(us)
            }
        }
    }
}
struct Signals {
    flow: Mutex<Flow>,
    meter: Mutex<crate::capacity::Meter>,
    stop: AtomicBool,
    missed: AtomicU64,
    write_error: Mutex<String>,
    cloud_error: Mutex<String>,
    retry: AtomicU64,
}
impl Signals {
    fn failed(&self, n: u64, reason: &str) {
        self.missed.fetch_add(n, Ordering::Relaxed);
        *self.write_error.lock().unwrap() = reason.to_string();
        eprintln!("Edge storage: {reason} ({n})")
    }
}
enum Message {
    Frame(Payload),
    Flush(SyncSender<bool>),
    Stop,
}
#[derive(Clone)]
pub struct Sink {
    queue: SyncSender<Message>,
    signals: Arc<Signals>,
}
impl Sink {
    pub fn submit(&self, frame: Value) {
        let row = Payload::new(&frame);
        let cost = row.bytes.capacity() as u64;
        let mut f = self.signals.flow.lock().unwrap();
        f.offered += 1;
        if row.bytes.len() + 24 > MAX_RECORD {
            f.too_large += 1
        } else if f.resident_bytes + cost > f.byte_budget {
            f.byte_limit += 1
        } else {
            match self.queue.try_send(Message::Frame(row)) {
                Ok(()) => {
                    f.accepted += 1;
                    f.queued += 1;
                    f.peak_queued = f.peak_queued.max(f.queued);
                    f.resident_bytes += cost;
                    f.peak_bytes = f.peak_bytes.max(f.resident_bytes);
                    return;
                }
                Err(mpsc::TrySendError::Full(_)) => f.queue_full += 1,
                Err(mpsc::TrySendError::Disconnected(_)) => f.closed += 1,
            }
        }
        self.signals.missed.fetch_add(1, Ordering::Relaxed);
    }
}
pub struct Archive {
    pub sink: Sink,
    store: Arc<Store>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}
impl Archive {
    pub fn start() -> Result<Option<Self>> {
        let Some(dir) = env::var_os("OB_EDGE_DIR") else {
            return Ok(None);
        };
        let cfg = Config::load()?;
        let dir = Path::new(&dir);
        std::fs::create_dir_all(dir)?;
        let filename = if cfg.token.is_empty() {
            "local.redb"
        } else {
            "edge.redb"
        };
        #[cfg(not(test))]
        let capacity = opt("OB_QUEUE_FRAMES", QUEUE as u64, 1, 16384)? as usize;
        #[cfg(test)]
        let capacity = load_test::limits().0;
        let store = Arc::new(Store::new(&dir.join(filename), cfg)?);
        let signals = Arc::new(Signals {
            meter: Mutex::default(),
            flow: Mutex::new(Flow {
                capacity,
                byte_budget: store.config.queue_bytes,
                ..Default::default()
            }),
            stop: AtomicBool::new(false),
            missed: AtomicU64::new(0),
            write_error: Mutex::new(String::new()),
            cloud_error: Mutex::new(String::new()),
            retry: AtomicU64::new(0),
        });
        let (queue, rx) = mpsc::sync_channel(capacity);
        let (s, x) = (store.clone(), signals.clone());
        let upload = thread::spawn(move || uploader(s, x));
        let (s, x, wake) = (store.clone(), signals.clone(), upload.thread().clone());
        let writer = thread::spawn(move || writer(s, x, rx, wake));
        Ok(Some(Self {
            store,
            sink: Sink { queue, signals },
            threads: Mutex::new(vec![writer, upload]),
        }))
    }
    pub fn stop(&self) {
        let mut handles = self.threads.lock().unwrap();
        if handles.is_empty() {
            return;
        }
        let _ = self.sink.queue.send(Message::Stop);
        let _ = handles.remove(0).join();
        // Drain a healthy link on a normal exit. An offline outbox stays durable.
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(1500)
            && self.sink.signals.cloud_error.lock().unwrap().is_empty()
            && self.store.current().is_ok_and(|s| s.pending > 0)
        {
            thread::sleep(Duration::from_millis(30));
        }
        self.sink.signals.stop.store(true, Ordering::Release);
        let transfer = handles.pop().unwrap();
        transfer.thread().unpark();
        let _ = transfer.join();
    }
    pub fn flush(&self) -> Result<Value> {
        let (tx, rx) = mpsc::sync_channel(1);
        self.sink
            .queue
            .try_send(Message::Flush(tx))
            .map_err(|_| "写入队列忙")?;
        if !rx.recv_timeout(Duration::from_secs(4))? {
            return Err("未能提交数据块".into());
        }
        Ok(json!({"ok":true}))
    }
    pub fn verify(&self, first: u64) -> Result<Value> {
        if self.store.config.token.is_empty() {
            return Err("仅本机留存，未配置云端".into());
        }
        let (m, wire) = self.store.block(first)?;
        let cfg = &self.store.config;
        let agent = client();
        let mut r = agent
            .get(format!("http://127.0.0.1:{}/v1/blocks", cfg.port))
            .header("Authorization", format!("Bearer {}", cfg.token))
            .header("X-Edge-Id", &cfg.edge)
            .header("X-First", first.to_string())
            .call()?;
        let body = r
            .body_mut()
            .with_config()
            .limit(WIRE_LIMIT as u64)
            .read_to_vec()?;
        Ok(json!({"match":body==wire,"sha256":m.sha256}))
    }
    pub fn export(&self, first: u64) -> Result<Value> {
        let (m, wire) = self.store.block(first)?;
        let bytes = decode(&wire)?;
        let mut rows = Vec::new();
        for line in bytes.split_inclusive(|&b| b == b'\n') {
            rows.push(serde_json::from_slice::<Value>(line)?);
        }
        Ok(json!({"block":m,"rows":rows}))
    }
    /// Read the durable tail, including unsealed records. Use a single read
    /// transaction so a concurrent seal cannot duplicate or skip records.
    pub fn history(&self, d: &crate::bus::Device, before: u64, take: usize) -> Result<Value> {
        let rd = self.store.db.begin_read()?;
        let index = rd.open_table(INDEX)?;
        let data = rd.open_table(DATA)?;
        let open = rd.open_table(OPEN)?;
        let mut rows = Vec::new();
        let mut earliest = before;
        let mut more = false;
        let key = crate::field::key(d);
        let mut scanned = 0;
        let mut visit = |line: &[u8]| -> Result<bool> {
            let (id, row): (u64, Value) = serde_json::from_slice(line)?;
            if id >= before {
                return Ok(false);
            }
            earliest = earliest.min(id);
            scanned += 1;
            let matches = if let Some(p) = &d.plan {
                row["project_id"] == p.project
                    && row["asset_id"] == p.asset.id
                    && row["group_id"] == p.group.id
            } else {
                row["profile_sha256"] == key
            };
            if matches {
                rows.push(json!({"id":id,"row":row,"same_profile":row["profile_sha256"]==key}));
            }
            Ok(rows.len() >= take || scanned >= 10000)
        };
        for pair in open.range(..before)?.rev() {
            if visit(pair?.1.value())? {
                more = true;
                break;
            }
        }
        if !more {
            'pages: for (num, pair) in index.range(..before)?.rev().enumerate() {
                if num >= 24 {
                    more = true;
                    break;
                }
                let (start, raw) = pair?;
                let info: Info = serde_json::from_slice(raw.value())?;
                let buf = data.get(start.value())?.ok_or("missing block")?;
                if hash(buf.value()) != info.sha256 {
                    return Err("archive checksum mismatch".into());
                }
                let payload = decode(buf.value())?;
                for line in payload
                    .split(|b| *b == b'\n')
                    .rev()
                    .filter(|b| !b.is_empty())
                {
                    if visit(line)? {
                        more = true;
                        break 'pages;
                    }
                }
            }
        }
        Ok(json!({"rows":rows,"before":earliest,"more":more&&earliest>1,"scanned":scanned}))
    }
    pub fn status(&self) -> Result<Value> {
        let rd = self.store.db.begin_read()?;
        let s: Cursor =
            serde_json::from_slice(rd.open_table(META)?.get("edge")?.ok_or("cursor")?.value())?;
        let mut list: Vec<Info> = vec![];
        for pair in rd.open_table(INDEX)?.iter()?.rev().take(12) {
            list.push(serde_json::from_slice(pair?.1.value())?);
        }
        let waiting_since = if !s.local_only && s.pending > 0 {
            let idx = rd.open_table(INDEX)?;
            let row = idx.get(s.ack + 1)?;
            match row {
                Some(val) => Some(serde_json::from_slice::<Info>(val.value())?.created),
                None => None,
            }
        } else {
            None
        };
        let flags = &self.sink.signals;
        let cfg = &self.store.config;
        let reading = flags.meter.lock().unwrap().read(Instant::now());
        let missed = flags.missed.load(Ordering::Relaxed);
        let problem = flags.write_error.lock().unwrap().clone();
        let capacity = reading.forecast(
            cfg.quota,
            s.stored.saturating_add(s.journal),
            cfg.keep,
            missed > 0 || !problem.is_empty(),
            !s.local_only,
        );
        Ok(
            json!({"enabled":true,"capacity":capacity,"mode":if s.local_only{"local"}else{"sync"},"cursor":s,"pending_ms":waiting_since.map(|t|now().saturating_sub(t)),"blocks":list,"retentionHours":cfg.keep/3600000,"limit":cfg.quota,"seconds":cfg.span/1000,"level":cfg.level,
     "encoding":if cfg.packed{"packed"}else{"journal"},"batch_ms":cfg.batch_ms,"batch_frames":cfg.batch_frames,"flow":flags.flow.lock().unwrap().report(),
     "port":cfg.port,"missed":missed,"writeIssue":problem,
     "syncIssue":*flags.cloud_error.lock().unwrap(),"retries":flags.retry.load(Ordering::Relaxed)}),
        )
    }
}
fn writer(
    store: Arc<Store>,
    signals: Arc<Signals>,
    rx: mpsc::Receiver<Message>,
    wake: thread::Thread,
) {
    let mut cleanup = Instant::now();
    let mut recorded_rejects = 0u64;
    let mut storage_errors = 0u64;
    let mut deadline = None;
    #[cfg(not(test))]
    let batch_limit = store.config.batch_frames;
    #[cfg(test)]
    let batch_limit = load_test::limits().1;
    loop {
        let mut batch = Vec::new();
        let mut flush = None;
        let mut end = false;
        let mut start = Instant::now();
        let span = Duration::from_millis(store.config.batch_ms);
        loop {
            let delay = if batch.is_empty() {
                Duration::from_millis(250)
            } else {
                span.saturating_sub(start.elapsed())
            };
            match rx.recv_timeout(delay) {
                Ok(Message::Frame(row)) => {
                    if batch.is_empty() {
                        start = Instant::now()
                    }
                    let mut flow = signals.flow.lock().unwrap();
                    flow.queued -= 1;
                    flow.writing += 1;
                    batch.push(row)
                }
                Ok(Message::Flush(sender)) => {
                    flush = Some(sender);
                    break;
                }
                Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => {
                    end = true;
                    break;
                }
                Err(RecvTimeoutError::Timeout) => break,
            }
            if batch.len() >= batch_limit || start.elapsed() >= span {
                break;
            }
        }
        let clean = cleanup.elapsed() >= Duration::from_secs(60);
        let force = end || flush.is_some() || deadline.is_some_and(|d| Instant::now() >= d);
        let rejected = {
            let f = signals.flow.lock().unwrap();
            f.offered - f.accepted
        };
        if batch.is_empty()
            && !force
            && !clean
            && rejected == recorded_rejects
            && storage_errors == 0
        {
            continue;
        }
        if clean {
            cleanup = Instant::now()
        }
        let checkpoint = Checkpoint {
            rejected: rejected.saturating_sub(recorded_rejects),
            errors: storage_errors,
            stopping: end,
        };
        let ok = match store.commit(&batch, now(), force, clean, checkpoint) {
            Ok((s, n, newly_sealed)) => {
                if newly_sealed > 0 {
                    signals
                        .meter
                        .lock()
                        .unwrap()
                        .observe(Instant::now(), newly_sealed);
                }
                recorded_rejects = rejected;
                storage_errors = 0;
                signals.flow.lock().unwrap().finish(&batch, n);
                if n > 0 {
                    signals.failed(n, "本机存储配额不足或单条数据超限，部分采集未存档")
                }
                if s.journal == 0 {
                    deadline = None
                } else if deadline.is_none() {
                    deadline = Some(Instant::now() + Duration::from_millis(store.config.span))
                }
                if s.pending > 0 && signals.cloud_error.lock().unwrap().is_empty() {
                    wake.unpark()
                }
                n == 0
            }
            Err(e) => {
                storage_errors = storage_errors.saturating_add(batch.len() as u64);
                signals
                    .flow
                    .lock()
                    .unwrap()
                    .finish(&batch, batch.len() as u64);
                signals.failed(batch.len() as u64, &format!("事务写入失败，检查磁盘：{e}"));
                false
            }
        };
        if let Some(tx) = flush {
            let _ = tx.send(ok);
        }
        if end {
            return;
        }
    }
}
fn post(store: &Store, agent: &ureq::Agent) -> Result<bool> {
    let s = store.current()?;
    if s.ack == s.sealed {
        return Ok(false);
    }
    let (m, wire) = store.block(s.ack + 1)?;
    let cfg = &store.config;
    let mut resp = agent
        .post(format!("http://127.0.0.1:{}/v1/blocks", cfg.port))
        .header("Authorization", format!("Bearer {}", cfg.token))
        .header("Content-Type", "application/zlib")
        .header("X-Edge-Id", &cfg.edge)
        .header("X-First", m.first.to_string())
        .header("X-Last", m.last.to_string())
        .header("X-Sha256", &m.sha256)
        .send(wire.as_slice())?;
    if resp.status().as_u16() != 200 {
        return Err("no receipt".into());
    }
    let bytes = resp.body_mut().with_config().limit(2048).read_to_vec()?;
    let ack: Value = serde_json::from_slice(&bytes)?;
    if !receipt(&ack, &cfg.edge, &m) {
        return Err("receipt mismatch".into());
    }
    store.acknowledge(&m, now())?;
    Ok(true)
}
fn receipt(v: &Value, id: &str, m: &Info) -> bool {
    v["stored"] == true
        && v["edge"] == id
        && v["first"] == m.first
        && v["last"] == m.last
        && v["sha256"] == m.sha256
}
fn client() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(4)))
        .proxy(None)
        .max_redirects(0)
        .build()
        .into()
}
fn uploader(store: Arc<Store>, signals: Arc<Signals>) {
    if store.config.token.is_empty() && store.current().is_ok_and(|s| s.local_only) {
        return;
    }
    let agent = client();
    let mut wait = 1;
    while !signals.stop.load(Ordering::Acquire) {
        match post(&store, &agent) {
            Ok(did) => {
                wait = 1;
                signals.cloud_error.lock().unwrap().clear();
                if !did {
                    thread::park_timeout(Duration::from_secs(2))
                }
            }
            Err(_) => {
                signals.retry.fetch_add(1, Ordering::Relaxed);
                *signals.cloud_error.lock().unwrap() = format!(
                    "没有收到匹配的落库确认，约 {wait} 秒后重试。请检查接收服务、凭证及序号。"
                );
                thread::park_timeout(Duration::from_secs(wait));
                wait = (wait * 2).min(30);
            }
        }
    }
}
#[cfg(test)]
#[path = "archive_load.rs"]
mod load_test;
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            static N: AtomicU64 = AtomicU64::new(1);
            let path = env::temp_dir().join(format!(
                "orangebee-{}-{}-{}.redb",
                std::process::id(),
                now(),
                N.fetch_add(1, Ordering::Relaxed)
            ));
            Self(path)
        }
        fn open(&self) -> Store {
            Store::new(
                &self.0,
                Config {
                    edge: "line1".into(),
                    port: 7455,
                    token: String::new(),
                    keep: 86400000,
                    quota: 1024 * 1024,
                    span: 30000,
                    level: 3,
                    packed: false,
                    queue_bytes: 16 * 1024 * 1024,
                    batch_ms: 40,
                    batch_frames: BATCH,
                },
            )
            .unwrap()
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    #[test]
    fn storage_policy_is_confirmed_versioned_and_applied_only_on_reopen() {
        let p = Temp::new();
        let store = p.open();
        let state = store.current().unwrap();
        let mut v = json!({"edge":state.edge,"active_since":state.active_since,"local_only":state.local_only,
            "revision":0,"confirmed":false,"changes":{"hours":12,"level":6,"encoding":"packed","quota_mib":2}});
        assert!(store.save_policy(&v).is_err());
        v["confirmed"] = json!(true);
        assert!(store.save_policy(&v).is_err());
        v["allow_shorter_retention"] = json!(true);
        let mut bad = v.clone();
        for patch in [
            json!({"quota_mib":0}),
            json!({"hours":1.5}),
            json!({"level":10}),
            json!({"seconds":0}),
            json!({"encoding":"raw"}),
            json!({"token":"no"}),
        ] {
            bad["changes"] = patch;
            assert!(store.save_policy(&bad).is_err());
        }
        bad = v.clone();
        bad["local_only"] = json!(!state.local_only);
        assert!(store.save_policy(&bad).is_err());
        assert_eq!(store.save_policy(&v).unwrap()["revision"], 1);
        assert!(store.save_policy(&v).is_err());
        assert_eq!(store.config.keep, 86_400_000);
        assert!(store.policy().unwrap()["pending"] == true);
        drop(store);
        let reopened = p.open();
        assert!(reopened.config.packed);
        assert_eq!(reopened.config.level, 6);
        assert_eq!(reopened.config.keep, 43_200_000);
        assert_eq!(reopened.policy().unwrap()["pending"], false);
        assert_eq!(reopened.current().unwrap().last, 0);
    }
    #[test]
    fn deployment_limits_override_only_the_pinned_fields() {
        let p = Temp::new();
        let s = p.open();
        let policy = StoragePolicy::read(Some(
            br#"{"revision":1,"values":{"encoding":"packed","level":9,"hours":168}}"#,
        ))
        .unwrap();
        let v = policy.effective(&s.config, &["level", "hours"]).unwrap();
        assert_eq!(v["level"], 3);
        assert_eq!(v["hours"], 24);
        assert_eq!(v["encoding"], "packed");
    }
    #[test]
    fn archived_doubles_roundtrip_exactly() {
        let p = Temp::new();
        let store = p.open();
        let values = [
            12.600000000000001_f64,
            10.392909049987793,
            12368.400000000001,
        ];
        store
            .append(&[json!({"values":values})], 10, true, false)
            .unwrap();
        let (_, data) = store.block(1).unwrap();
        let decoded: Value = serde_json::from_slice(&decode(&data).unwrap()).unwrap();
        for (i, value) in values.iter().enumerate() {
            assert_eq!(
                value.to_bits(),
                decoded[1]["values"][i].as_f64().unwrap().to_bits()
            );
        }
    }
    #[test]
    fn interrupted_journal_resumes_and_keeps_order() {
        let p = Temp::new();
        let s = p.open();
        let earlier = json!({"time":9999,"values":[null,3.25]});
        let later = json!({"time":111,"values":[-2.3]});
        let batch = [earlier.clone(), later.clone()];
        let (c, n) = s.append(&batch, 1234, false, false).unwrap();
        assert_eq!((c.last, c.sealed, n), (2, 0, 0));
        drop(s);
        let s = p.open();
        let (m, z) = s.block(1).unwrap();
        assert_eq!((m.first, m.last), (1, 2));
        let mut rows = decode(&z).unwrap();
        rows.pop();
        let r: Vec<Value> = rows
            .split(|&b| b == b'\n')
            .map(|v| serde_json::from_slice(v).unwrap())
            .collect();
        assert_eq!(r, vec![json!([1, earlier]), json!([2, later])]);
        assert_eq!(s.append(&batch, 5555, true, false).unwrap().0.last, 4);
        assert_eq!(s.block(3).unwrap().0.last, 4);
    }
    #[test]
    fn retention_starts_at_ack_and_never_prunes_pending() {
        let p = Temp::new();
        let s = p.open();
        let batch = [json!({"values":[1]})];
        for _ in 0..2 {
            s.append(&batch, 100, true, false).unwrap();
        }
        let a = s.block(1).unwrap().0;
        let b = s.block(2).unwrap().0;
        assert!(s.acknowledge(&b, 200).is_err());
        s.acknowledge(&a, 200).unwrap();
        s.append(&[], 86400199, false, true).unwrap();
        assert!(s.block(1).is_ok());
        let (x, _) = s.append(&[], 86400200, false, true).unwrap();
        assert_eq!((x.expired, x.blocks, x.pending, x.ack), (1, 1, 1, 1));
        assert!(s.block(1).is_err());
        assert!(s.block(2).is_ok());
        let (x, _) = s.append(&[], 86400200 * 20, false, true).unwrap();
        assert_eq!(x.blocks, 1);
    }
    #[test]
    fn pruning_does_not_discount_the_byte_rate() {
        let temp = Temp::new();
        let mut s = temp.open();
        s.config.packed = true;
        s.config.keep = 100;
        let sample = || vec![Payload::new(&json!({"time":2,"values":[10,11,12]}))];
        let (a, missing, bytes) = s
            .commit(&sample(), 1, true, false, Checkpoint::default())
            .unwrap();
        assert_eq!(missing, 0);
        assert!(bytes > 0);
        assert_eq!(a.stored, bytes);
        s.acknowledge(&s.block(1).unwrap().0, 2).unwrap();
        let (b, _, fresh) = s
            .commit(&sample(), 222, true, true, Checkpoint::default())
            .unwrap();
        assert_eq!(b.expired, 1);
        assert_eq!(b.stored, fresh);
        assert!(fresh > 0);
        s.acknowledge(&s.block(2).unwrap().0, 223).unwrap();
        let (c, _, unchanged) = s
            .commit(&[], 501, true, true, Checkpoint::default())
            .unwrap();
        assert_eq!(unchanged, 0);
        assert_eq!(c.stored, 0);
    }
    #[test]
    fn quota_refuses_new_records_instead_of_overwriting() {
        let p = Temp::new();
        let mut store = p.open();
        let row = json!({"values":[2]});
        store.append(&[row.clone()], 1, true, false).unwrap();
        store.config.quota = 4100;
        let (s, n) = store.append(&[row], 2, true, true).unwrap();
        assert_eq!((s.last, n), (1, 1));
        assert!(store.block(1).is_ok());
    }
    #[test]
    fn damaged_truncated_appended_and_oversized_streams_fail() {
        let z = encode(b"[1,1]\n", 3).unwrap();
        assert!(decode(&z[..z.len() - 1]).is_err());
        let mut bad = z.clone();
        bad[4] ^= 1;
        assert!(decode(&bad).is_err());
        let mut extra = z;
        extra.push(7);
        assert!(decode(&extra).is_err());
        assert!(decode(&encode(&vec![b'\n'; RAW_LIMIT + 1], 3).unwrap()).is_err());
    }
    #[test]
    fn packed_mode_never_leaves_uncompressed_open_rows_and_recovers() {
        let temp = Temp::new();
        let mut db = temp.open();
        db.config.packed = true;
        let rows = (0..137)
            .map(|n| json!({"time":1000+(137-n),"values":[n,2,null],"sample":"a".repeat(2000)}))
            .collect::<Vec<_>>();
        let (cursor, failed) = db.append(&rows, 1100, false, false).unwrap();
        assert_eq!(
            (failed, cursor.last, cursor.sealed, cursor.journal),
            (0, 137, 137, 0)
        );
        assert!(db
            .db
            .begin_read()
            .unwrap()
            .open_table(OPEN)
            .unwrap()
            .first()
            .unwrap()
            .is_none());
        let (m, payload) = db.block(1).unwrap();
        assert!(m.last < 137 && m.min_ms < m.max_ms && m.max_ms == 1137);
        let buf = decode(&payload).unwrap();
        let (id, value): (u64, Value) =
            serde_json::from_slice(buf.split(|b| *b == b'\n').next().unwrap()).unwrap();
        assert_eq!(id, 1);
        assert_eq!(value, rows[0]);
        drop(db);
        let reopened = temp.open();
        assert_eq!(reopened.current().unwrap().last, 137);
        assert_eq!(reopened.block(1).unwrap().1, payload);
    }
    #[test]
    fn queue_refusals_are_explicit_and_never_overwrite() {
        let (send, rx) = mpsc::sync_channel(1);
        let signals = Arc::new(Signals {
            meter: Mutex::default(),
            stop: AtomicBool::new(false),
            missed: AtomicU64::new(0),
            write_error: Mutex::new(String::new()),
            cloud_error: Mutex::new(String::new()),
            retry: AtomicU64::new(0),
            flow: Mutex::new(Flow {
                capacity: 1,
                byte_budget: 300,
                ..Default::default()
            }),
        });
        let sink = Sink {
            queue: send,
            signals: signals.clone(),
        };
        sink.submit(json!({"value":1}));
        sink.submit(json!({"value":2}));
        sink.submit(json!({"value":"x".repeat(510)}));
        sink.submit(json!({"value":"x".repeat(MAX_RECORD)}));
        assert_eq!(signals.missed.load(Ordering::Relaxed), 3);
        let Message::Frame(first) = rx.recv().unwrap() else {
            panic!()
        };
        assert_eq!(
            serde_json::from_slice::<Value>(&first.bytes).unwrap()["value"],
            1
        );
        let f = signals.flow.lock().unwrap();
        assert_eq!(
            (
                f.offered,
                f.accepted,
                f.byte_limit,
                f.queue_full,
                f.too_large
            ),
            (4, 1, 1, 1, 1)
        );
    }
    #[test]
    fn repeated_receipt_wrong_id_or_range_never_acks_other_blocks() {
        let p = Temp::new();
        let store = p.open();
        store.append(&[json!({"v":2})], 1, true, false).unwrap();
        let a = store.block(1).unwrap().0;
        let mut value = json!({"stored":true,"edge":"a","first":1,"last":1,"sha256":a.sha256});
        assert!(receipt(&value, "a", &a));
        assert!(!receipt(&value, "b", &a));
        value["last"] = json!(3);
        assert!(!receipt(&value, "a", &a));
        value["last"] = json!(1);
        value["sha256"] = json!("bad");
        assert!(!receipt(&value, "a", &a));
    }
    #[test]
    fn automatic_block_boundary_and_time_trigger() {
        let p = Temp::new();
        let store = p.open();
        let row = json!({"data":"a".repeat(8000)});
        let (s, n) = store.append(&vec![row; 36], 10, false, false).unwrap();
        assert_eq!((s.blocks, n), (1, 0));
        assert!(s.journal > 0);
        let (s, _) = store.append(&[], 30010, false, false).unwrap();
        assert_eq!((s.blocks, s.last, s.sealed, s.journal), (2, 36, 36, 0));
        let (m, z) = store.block(1).unwrap();
        assert_eq!(decode(&z).unwrap().len() as u64, m.raw);
    }
}

// V2 sealed blocks have already passed the SHA-256 and zlib checks. The
// writer above serialises each frame as a JSON Value (unique keys), not
// arbitrary user JSON. Read the canonical leading asset field only to RULE
// OUT a different asset. Never use it to include a row. Legacy encodings,
// reordered/escaped keys and the unsealed journal take the full decoder.
fn other_asset_id(line: &[u8], target: &str) -> Option<u64> {
    let tail = line.strip_prefix(b"[")?.strip_suffix(b"}]")?;
    let sep = memchr::memchr(b',', &tail[..tail.len().min(21)])?;
    let (digits, body) = tail.split_at(sep);
    let value = body.strip_prefix(b",{\"asset_id\":\"")?;
    let end = memchr::memchr(b'"', &value[..value.len().min(49)])?;
    let name = std::str::from_utf8(&value[..end]).ok()?;
    if name == target
        || !name_ok(name)
        || value.get(end + 1) != Some(&b',')
        || !matches!(digits.first(), Some(b'1'..=b'9'))
        || !digits.iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse().ok()
}

fn series_row(line: &[u8], target: &str, expected: Option<u64>) -> Result<(u64, Option<Value>)> {
    let (id, row) = match expected.and_then(|_| other_asset_id(line, target)) {
        Some(id) => (id, None),
        None => {
            let (id, row): (u64, Value) = serde_json::from_slice(line)?;
            (id, Some(row))
        }
    };
    if expected.is_some_and(|n| n != id) {
        return Err("归档帧序号与块索引不符，请先复核数据块".into());
    }
    Ok((id, row))
}

// decode() guarantees a final newline. Keep only borrowed slices and find
// separators in reverse so a short page need not walk a whole block.
fn reversed_rows(payload: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut remaining = payload;
    std::iter::from_fn(move || {
        let body = remaining.strip_suffix(b"\n")?;
        let start = memchr::memrchr(b'\n', body).map_or(0, |pos| pos + 1);
        let (tail, line) = body.split_at(start);
        remaining = tail;
        Some(line)
    })
}

// A page may end midway through a bucket. Preserve enough information for a
// client to combine adjacent pages without averaging averages or mixing revisions.
#[derive(Serialize, Default)]
struct WindowStats {
    time: u64,
    until: u64,
    revision: u64,
    profile: String,
    group: String,
    unit: String,
    name: String,
    total: u64,
    valid: u64,
    min: Option<f64>,
    max: Option<f64>,
    mean: Option<f64>,
    first_ms: u64,
    last_ms: u64,
}
type Windows = std::collections::BTreeMap<(u64, u64, String, String, String), WindowStats>;

fn add_window(
    windows: &mut Windows,
    row: &Value,
    i: usize,
    t: u64,
    interval: u64,
    since: u64,
    until: u64,
) -> Result<()> {
    let bucket = t / interval * interval;
    let revision = row["revision"].as_u64().ok_or("记录缺少配置版本")?;
    let profile = row["profile_sha256"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or("记录缺少配置标识")?;
    let group = row["group_id"].as_str().ok_or("记录缺少测点组标识")?;
    let unit = row["points"][i][1].as_str().unwrap_or("");
    let key = (
        bucket,
        revision,
        profile.to_owned(),
        group.to_owned(),
        unit.to_owned(),
    );
    let w = windows.entry(key).or_insert_with(|| WindowStats {
        time: bucket.max(since),
        until: bucket.saturating_add(interval).min(until),
        revision,
        profile: profile.to_owned(),
        group: group.to_owned(),
        unit: unit.to_owned(),
        name: row["points"][i][0].as_str().unwrap_or("").to_owned(),
        first_ms: t,
        last_ms: t,
        ..Default::default()
    });
    w.first_ms = w.first_ms.min(t);
    w.last_ms = w.last_ms.max(t);
    w.total += 1;
    if row["quality"][i] == "good" {
        if let Some(value) = row["values"][i].as_f64().filter(|n| n.is_finite()) {
            w.valid += 1;
            let n = w.valid as f64;
            w.mean = Some(w.mean.unwrap_or(0.0) * ((n - 1.0) / n) + value / n);
            w.min = Some(w.min.map_or(value, |m| m.min(value)));
            w.max = Some(w.max.map_or(value, |m| m.max(value)));
        }
    }
    Ok(())
}

// Point queries use (project, asset, tag) rather than a mutable channel index.
// Filter blocks by measured time bounds, never by an assumed monotone clock.
// Cursor and both storage tiers belong to one read transaction. Pin the high
// water mark for subsequent pages and explicitly report records aged out.
impl Archive {
    pub fn series(&self, d: &crate::bus::Device, v: &Value) -> Result<Value> {
        static READER: Mutex<()> = Mutex::new(());
        let _guard = match READER.try_lock() {
            Ok(guard) => guard,
            Err(std::sync::TryLockError::WouldBlock) => {
                return Ok(json!({"error":"另一条曲线正在读取，请稍候","code":"series_busy"}))
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err("历史读取异常，请检查服务".into())
            }
        };
        let p = d.plan.as_ref().ok_or("按测点查询需使用 v2 工程")?;
        let tag = v["tag"]
            .as_str()
            .filter(|k| p.tag_ids.iter().any(|t| t == *k))
            .ok_or("当前设备没有该测点")?;
        let (since, until) = v["since"]
            .as_u64()
            .zip(v["until"].as_u64())
            .filter(|(a, b)| b > a && b - a <= 31 * 86400000)
            .ok_or("请选择有效的起止时间，单次最多 31 天")?;
        let take = v["take"].as_u64().unwrap_or(500).clamp(1, 1000) as usize;
        let interval = match v.get("bucket_ms") {
            None => 0,
            Some(n) => n
                .as_u64()
                .filter(|n| matches!(n, 0 | 1000 | 60000 | 300000 | 3600000))
                .ok_or("请选择原始记录、1 秒、1 分钟、5 分钟或 1 小时")?,
        };
        let mut windows = Windows::new();
        let rd = self.store.db.begin_read()?;
        let cursor: Cursor = serde_json::from_slice(
            rd.open_table(META)?
                .get("edge")?
                .ok_or("无法读取归档水位")?
                .value(),
        )?;
        let mark = v["watermark"].as_u64().unwrap_or(cursor.last);
        let end = mark
            .checked_add(1)
            .filter(|_| mark <= cursor.last)
            .ok_or("历史记录水位已改变，请重新查询")?;
        let before = v["before"].as_u64().unwrap_or(end).min(end);
        let base = v["floor"].as_u64().unwrap_or(cursor.expired);
        if base > cursor.expired || base > mark && mark > 0 {
            return Err("历史范围或归档游标无效".into());
        }
        let expired = cursor.expired > base;
        let index = rd.open_table(INDEX)?;
        let data = rd.open_table(DATA)?;
        let open = rd.open_table(OPEN)?;
        let mut rows = vec![];
        let mut earliest = before;
        let mut scanned = 0;
        let mut examined = 0;
        let mut more = false;
        let mut visit = |line: &[u8], earliest: &mut u64, expected: Option<u64>| -> Result<bool> {
            let (id, row) = series_row(line, &p.asset.id, expected)?;
            if id >= before {
                return Ok(false);
            }
            *earliest = id;
            scanned += 1;
            let Some(row) = row else {
                return Ok(scanned >= 6000);
            };
            let t = row["time"].as_u64().unwrap_or(0);
            if (since..until).contains(&t)
                && row["project_id"] == p.project
                && row["asset_id"] == p.asset.id
            {
                if let Some(i) = row["tag_ids"]
                    .as_array()
                    .and_then(|l| l.iter().position(|v| v == tag))
                {
                    if interval > 0 {
                        add_window(&mut windows, &row, i, t, interval, since, until)?;
                    } else {
                        rows.push(json!({"id":id,"time":t,"source_ms":row["source_ms"][i],"received_ms":row["received_ms"][i],
                        "revision":row["revision"],"group":row["group_id"],"runtime":row["runtime"],"epoch":row["epoch"],"seq":row["seq"],
                        "profile":row["profile_sha256"],"period_ms":row["period_ms"],"name":row["points"][i][0],
                        "unit":row["points"][i][1],"us":row["us"],"raw":row["raw"][i],"value":row["values"][i],
                        "quality":row["quality"][i],"status":row["status_code"][i]}));
                    }
                }
            }
            Ok(rows.len() >= take || windows.len() >= take || scanned >= 6000)
        };
        for entry in open.range(..before)?.rev() {
            if visit(entry?.1.value(), &mut earliest, None)? {
                more = true;
                break;
            }
        }
        let mut inflated = 0;
        if !more {
            'scan: for entry in index.range(..before)?.rev() {
                let (start, raw) = entry?;
                if examined >= 8192 || inflated >= 8 * 1024 * 1024 {
                    more = true;
                    break;
                }
                examined += 1;
                let info: Info = serde_json::from_slice(raw.value())?;
                if info.min_ms > 0 && (info.max_ms < since || info.min_ms >= until) {
                    earliest = start.value();
                    continue;
                }
                let buf = data.get(start.value())?.ok_or("缺少归档数据块")?;
                if hash(buf.value()) != info.sha256 {
                    return Err("归档块校验失败，已中止查询".into());
                }
                let payload = decode(buf.value())?;
                inflated += payload.len();
                if start.value() == 0
                    || start.value() != info.first
                    || info.first > info.last
                    || info.raw != payload.len() as u64
                {
                    return Err("归档块索引或长度异常".into());
                }
                let mut expected = info.last;
                for line in reversed_rows(&payload) {
                    if expected < info.first {
                        return Err("归档块行数与索引不符".into());
                    }
                    if visit(line, &mut earliest, Some(expected))? {
                        more = true;
                        break 'scan;
                    }
                    expected -= 1;
                }
                if expected != info.first - 1 {
                    return Err("归档块帧数不足".into());
                }
            }
        }
        Ok(
            json!({"project":p.project,"asset":p.asset.id,"tag":tag,"since":since,"until":until,"rows":rows,
            "bucket_ms":interval,"buckets":windows.into_values().rev().collect::<Vec<_>>(),
            "watermark":mark,"floor":base,"aged_out":expired,"expired":cursor.expired,"before":earliest,
            "more":more&&earliest>cursor.expired+1&&earliest<before,"scanned":scanned,"blocks_checked":examined,
            "rejected":cursor.rejected+cursor.admission_rejected+cursor.storage_errors,"interruptions":cursor.interruptions,"missed":self.sink.signals.missed.load(Ordering::Relaxed)}),
        )
    }
}

#[cfg(test)]
mod series_tests {
    use super::*;

    #[test]
    fn windows_keep_unknown_values_and_version_boundaries() {
        let mut windows = Windows::new();
        for (t, q, v, rev) in [
            (3, "offline", None, 1),
            (500, "good", Some(0.0), 1),
            (600, "bad_source", Some(77.0), 1),
            (800, "good", Some(4.0), 1),
            (900, "good", Some(22.0), 2),
            (1200, "offline", None, 2),
        ] {
            let row = json!({"group_id":"pressure","revision":rev,"profile_sha256":"example",
                "points":[["表压","MPa"]],"quality":[q],"values":[v]});
            add_window(&mut windows, &row, 0, t, 1000, 3, 1550).unwrap();
        }
        let out: Vec<_> = windows.into_values().collect();
        assert_eq!(out.len(), 3);
        assert_eq!(
            (out[0].time, out[0].until, out[0].total, out[0].valid),
            (3, 1000, 4, 2)
        );
        assert_eq!(
            (out[0].min, out[0].mean, out[0].max),
            (Some(0.0), Some(2.0), Some(4.0))
        );
        assert_eq!(out[1].mean, Some(22.0));
        assert_eq!((out[2].time, out[2].until, out[2].valid), (1000, 1550, 0));
        assert!(out[2].min.is_none() && out[2].mean.is_none() && out[2].max.is_none());
    }
    #[test]
    fn ids_are_exact_and_asset_selection_is_never_inferred() {
        for id in [1, 2, 10, 99999, u64::MAX] {
            for asset in ["a", "a1", "a10", "b_9-0"] {
                let v = json!([id,{"time":99,"asset_id":asset,"project_id":"test",
                    "tag_ids":["probe"],"quality":["offline"],"values":[null],
                    "points":[["line\n\"a\"","%"]]}]);
                let line = serde_json::to_vec(&v).unwrap();
                let full: (u64, Value) = serde_json::from_slice(&line).unwrap();
                for target in ["a", "a1", "a10", "b_9-0", "A"] {
                    let r = series_row(&line, target, Some(id)).unwrap();
                    assert_eq!(r.0, id);
                    if target != asset {
                        assert!(r.1.is_none());
                    } else {
                        assert_eq!(r.1.unwrap(), full.1);
                    }
                    assert_eq!(
                        series_row(&line, target, None).unwrap().1.as_ref(),
                        Some(&full.1)
                    );
                }
            }
        }
    }
    #[test]
    fn uncertain_encodings_use_full_decoder() {
        for line in [
            r#"[7,{"asset_id":"\u0061","time":2}]"#,
            r#"[7,{"time":2,"asset_id":"b"}]"#,
            r#"[7, {"asset_id":"b","time":2}]"#,
            r#"[7,{"asset_id":"a\"b","time":2}]"#,
            r#"[7,{"asset_id":"a\\b","time":2}]"#,
            r#"[7,{"asset_id":"设备","time":2}]"#,
            r#"[7,{"asset_id":"a:b","time":2}]"#,
            r#"[7,{"time":2,"note":"\"asset_id\":\"b\""}]"#,
            r#"[7,{"time":2}]"#,
        ] {
            assert!(other_asset_id(line.as_bytes(), "other").is_none());
            assert_eq!(
                series_row(line.as_bytes(), "other", Some(7))
                    .unwrap()
                    .1
                    .unwrap(),
                serde_json::from_str::<(u64, Value)>(line).unwrap().1
            );
        }
    }
    #[test]
    fn wrong_ordinal_and_truncated_headers_fail_closed() {
        let line = br#"[7,{"asset_id":"B","time":2}]"#;
        for wanted in ["A", "B"] {
            assert!(series_row(line, wanted, Some(6)).is_err());
            for size in 0..line.len() {
                assert!(series_row(&line[..size], wanted, Some(7)).is_err());
            }
        }
        for bad in ["0", "-11", "02", "+3", "3e2", "18446744073709551616", ""] {
            let raw = format!("[{bad},{{\"asset_id\":\"x\",\"time\":2}}]");
            assert_eq!(other_asset_id(raw.as_bytes(), "B"), None);
        }
    }
    #[test]
    fn sealed_lines_match_legacy_across_block_boundaries() {
        for count in [1_u64, 2, 7, 17, 123, MAX_ROWS] {
            let mut buf = Vec::new();
            let mut ids = Vec::new();
            for n in 1..=count {
                let v = json!([n,{"asset_id":format!("a{}",n%10),"name":"温度\nA","seq":n}]);
                serde_json::to_writer(&mut buf, &v).unwrap();
                buf.push(b'\n');
                if n % 10 == 3 {
                    ids.push(n)
                }
            }
            let data = decode(&encode(&buf, 3).unwrap()).unwrap();
            let old: Vec<_> = data
                .split(|b| *b == b'\n')
                .rev()
                .filter(|line| !line.is_empty())
                .collect();
            assert_eq!(reversed_rows(&data).collect::<Vec<_>>(), old);
            let mut found = Vec::new();
            for (expected, line) in (1..=count).rev().zip(reversed_rows(&data)) {
                let (id, row) = series_row(line, "a3", Some(expected)).unwrap();
                if row.is_some_and(|v| v["asset_id"] == "a3") {
                    found.push(id)
                }
            }
            ids.reverse();
            assert_eq!(found, ids);
        }
    }
}
