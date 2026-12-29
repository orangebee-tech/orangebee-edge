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
            token: secret()?,
            keep: opt("OB_KEEP_HOURS", 24, 1, 8760)? * 3600000,
            quota: opt("OB_QUOTA_MIB", 512, 1, 1048576)? * 1024 * 1024,
            span: opt("OB_BLOCK_SECONDS", 30, 1, 3600)? * 1000,
            level: opt("OB_ZLIB_LEVEL", 3, 1, 9)? as u32,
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
    let clock = Instant::now();
    let zipped = encode(&raw, level)?;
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
    };
    tx.open_table(DATA)?.insert(m.first, zipped.as_slice())?;
    tx.open_table(INDEX)?
        .insert(m.first, serde_json::to_vec(&m)?.as_slice())?;
    tail.retain(|_, _| false)?;
    s.stored += m.bytes;
    s.raw += s.journal;
    s.journal = 0;
    s.opened = 0;
    s.sealed = s.last;
    s.blocks += 1;
    s.pending += 1;
    Ok(())
}
fn prune(tx: &WriteTransaction, s: &mut Cursor, ts: u64, keep: u64) -> Result<()> {
    let mut index = tx.open_table(INDEX)?;
    let mut keys = Vec::new();
    for entry in index.iter()?.take(256) {
        let (k, v) = entry?;
        let m: Info = serde_json::from_slice(v.value())?;
        if m.confirmed == 0 || m.last > s.ack || ts.saturating_sub(m.confirmed) < keep {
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
struct Store {
    db: Database,
    config: Config,
}
impl Store {
    fn new(p: &Path, config: Config) -> Result<Self> {
        let db = open_db(p)?;
        let tx = db.begin_write()?;
        let mut s = cursor(&tx)?;
        if !s.edge.is_empty() && s.edge != config.edge {
            return Err("edge ID differs from existing database".into());
        }
        s.edge = config.edge.clone();
        tx.open_table(DATA)?;
        tx.open_table(INDEX)?;
        tx.open_table(OPEN)?;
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
    fn append(&self, batch: &[Value], ts: u64, force: bool, clean: bool) -> Result<(Cursor, u64)> {
        #[cfg(test)]
        let started = Instant::now();
        let tx = self.db.begin_write()?;
        let mut s = cursor(&tx)?;
        if clean {
            prune(&tx, &mut s, ts, self.config.keep)?
        }
        let mut missed = 0;
        for item in batch {
            let id = s.last.checked_add(1).ok_or("cursor overflow")?;
            let mut line = serde_json::to_vec(&(id, item))?;
            line.push(b'\n');
            let n = line.len() as u64;
            if line.len() > MAX_RECORD {
                missed += 1;
                continue;
            }
            if s.stored + s.journal + n + 4096 > self.config.quota {
                seal(&tx, &mut s, ts, self.config.level)?;
                if s.stored + n + 4096 > self.config.quota {
                    missed += 1;
                    continue;
                }
            }
            if s.journal == 0 {
                s.opened = ts;
            }
            tx.open_table(OPEN)?.insert(id, line.as_slice())?;
            s.last = id;
            s.journal += n;
            if s.journal >= SEAL_BYTES as u64 || s.last - s.sealed >= MAX_ROWS {
                seal(&tx, &mut s, ts, self.config.level)?;
            }
        }
        if force || ts.saturating_sub(s.opened) >= self.config.span {
            seal(&tx, &mut s, ts, self.config.level)?;
        }
        save(&tx, &s)?;
        #[cfg(test)]
        let committing = Instant::now();
        tx.commit()?;
        #[cfg(test)]
        load_test::committed(s.last, batch.len(), started, committing);
        Ok((s, missed))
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

struct Signals {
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
    Frame(Value),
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
        if self.queue.try_send(Message::Frame(frame)).is_err() {
            self.signals.missed.fetch_add(1, Ordering::Relaxed);
        }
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
        let store = Arc::new(Store::new(&dir.join("edge.redb"), cfg)?);
        let signals = Arc::new(Signals {
            stop: AtomicBool::new(false),
            missed: AtomicU64::new(0),
            write_error: Mutex::new(String::new()),
            cloud_error: Mutex::new(String::new()),
            retry: AtomicU64::new(0),
        });
        #[cfg(not(test))]
        let capacity = QUEUE;
        #[cfg(test)]
        let capacity = load_test::limits().0;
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
    pub fn status(&self) -> Result<Value> {
        let rd = self.store.db.begin_read()?;
        let s: Cursor =
            serde_json::from_slice(rd.open_table(META)?.get("edge")?.ok_or("cursor")?.value())?;
        let mut list: Vec<Info> = vec![];
        for pair in rd.open_table(INDEX)?.iter()?.rev().take(12) {
            list.push(serde_json::from_slice(pair?.1.value())?);
        }
        let flags = &self.sink.signals;
        let cfg = &self.store.config;
        Ok(
            json!({"enabled":true,"cursor":s,"blocks":list,"retentionHours":cfg.keep/3600000,"limit":cfg.quota,"seconds":cfg.span/1000,"level":cfg.level,
     "port":cfg.port,"missed":flags.missed.load(Ordering::Relaxed),"writeIssue":*flags.write_error.lock().unwrap(),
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
    let mut deadline = None;
    #[cfg(not(test))]
    let batch_limit = BATCH;
    #[cfg(test)]
    let batch_limit = load_test::limits().1;
    loop {
        let mut batch = Vec::new();
        let mut flush = None;
        let mut end = false;
        let start = Instant::now();
        loop {
            let delay = if batch.is_empty() {
                Duration::from_millis(250)
            } else {
                Duration::from_millis(40).saturating_sub(start.elapsed())
            };
            match rx.recv_timeout(delay) {
                Ok(Message::Frame(row)) => batch.push(row),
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
            if batch.len() >= batch_limit || start.elapsed() >= Duration::from_millis(40) {
                break;
            }
        }
        let clean = cleanup.elapsed() >= Duration::from_secs(60);
        let force = end || flush.is_some() || deadline.is_some_and(|d| Instant::now() >= d);
        if batch.is_empty() && !force && !clean {
            continue;
        }
        if clean {
            cleanup = Instant::now()
        }
        let ok = match store.append(&batch, now(), force, clean) {
            Ok((s, n)) => {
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
