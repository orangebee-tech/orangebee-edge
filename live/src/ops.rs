//! Site control plane. The active engineering version and the exact set of
//! approved restart scopes change in the same local transaction as the audit.
use crate::{
    archive::{self, hash, Result as DbResult},
    bus::R,
    catalog::{self, Channel},
    collect::now,
    field::{self, Project},
    App,
};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition, WriteTransaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc},
};
const VERSIONS: TableDefinition<u64, &[u8]> = TableDefinition::new("site_versions");
const META: TableDefinition<&str, &[u8]> = TableDefinition::new("site_state");
const RECEIPTS: TableDefinition<&str, &[u8]> = TableDefinition::new("site_receipts_v1");
const AUDIT: TableDefinition<u64, &[u8]> = TableDefinition::new("operations");
#[derive(Default, Serialize, Deserialize)]
struct Record {
    seq: u64,
    version: u64,
    digest: String,
    approved: BTreeSet<String>,
    #[serde(default)]
    protected_project: Option<String>,
    #[serde(default)]
    demo: Option<bool>,
    #[serde(default)]
    external_data: bool,
    #[serde(default)]
    archive_sync: Option<bool>,
}
pub struct Site {
    pub(crate) db: Database,
    pub(crate) freezes: crate::evidence::Freezes,
    pub project: Value,
    pub digest: String,
    pub managed: bool,
    pub demo: bool,
    pub session: String,
}
fn digest(v: &Value) -> String {
    hash(&serde_json::to_vec(v).unwrap())
}
fn record(tx: &WriteTransaction) -> DbResult<Record> {
    let t = tx.open_table(META)?;
    let row = t.get("state")?;
    Ok(match row {
        Some(r) => serde_json::from_slice(r.value())?,
        None => Record::default(),
    })
}
fn write(tx: &WriteTransaction, r: &mut Record, action: &str, detail: Value) -> DbResult<()> {
    r.seq += 1;
    let ev = json!({"id":r.seq,"time":now(),"version":r.version,"digest":r.digest,"action":action,"detail":detail});
    let mut log = tx.open_table(AUDIT)?;
    log.insert(r.seq, serde_json::to_vec(&ev)?.as_slice())?;
    if r.seq > 5000 {
        if let Some(old) = log.remove(r.seq - 5000)? {
            let event: Value = serde_json::from_slice(old.value())?;
            if let Some(id) = event["detail"]["command_id"].as_str() {
                tx.open_table(RECEIPTS)?.remove(id)?;
            }
        }
    }
    tx.open_table(META)?
        .insert("state", serde_json::to_vec(&r)?.as_slice())?;
    Ok(())
}
fn save_version(
    tx: &WriteTransaction,
    r: &mut Record,
    v: &Value,
    digest: &str,
    action: &str,
    detail: Value,
) -> DbResult<()> {
    if tx.open_table(SHIFTS)?.first()?.is_some() {
        return Err("有未结束的生产计划，请使用原配置核对、结束后再切换".into());
    }
    r.version += 1;
    r.approved.clear();
    r.digest = digest.to_owned();
    let mut versions = tx.open_table(VERSIONS)?;
    versions.insert(r.version, serde_json::to_vec(v)?.as_slice())?;
    if r.version > 16 {
        versions.remove(r.version - 16)?;
    }
    write(tx, r, action, detail)
}
fn load_file(file: &Path) -> R<Value> {
    let size = fs::metadata(file).map_err(|_| "无法打开工程文件")?.len();
    if size > field::MAX_FILE as u64 {
        return Err("工程文件不能超过 6 MiB".into());
    }
    let s = fs::read_to_string(file).map_err(|_| "无法读取 UTF-8 设备配置文件")?;
    serde_json::from_str(s.trim_start_matches('\u{feff}')).map_err(|_| "配置需为 UTF-8 JSON".into())
}
fn normalize(v: &Value) -> R<(Value, Vec<Channel>)> {
    let p = Project::parse(v)?;
    let c = p.compile()?;
    let project = serde_json::to_value(p).unwrap();
    if serde_json::to_vec(&project).unwrap().len() > field::MAX_FILE {
        return Err("工程展开后超过 6 MiB，请按车间拆分".into());
    }
    Ok((project, c))
}
fn db_error(e: Box<dyn std::error::Error + Send + Sync>) -> String {
    format!("本机工程事务失败，请检查磁盘与目录占用，{e}")
}
pub fn load(
    args: &[String],
    access: Option<&crate::access::Access>,
) -> R<(Option<Site>, Vec<Channel>)> {
    let (dir, managed, file) = match args {
        [] => return Ok((None, catalog::benches()?)),
        [flag, file] if flag == "--config" => {
            let path = Path::new(file);
            let dir = env::var_os("OB_SITE_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| path.with_extension("orangebee"));
            (dir, false, Some(path.to_owned()))
        }
        [flag, dir] if flag == "--site" || flag == "--lab" => (PathBuf::from(dir), true, None),
        _ => return Err(
            "usage: orangebee-live [--cloud | --site private-dir | --config approved-device.json]"
                .into(),
        ),
    };
    let demo = args.first().is_some_and(|a| a == "--lab");
    if demo {
        env::set_var("OB_LOCAL_ONLY", "1")
    }
    fs::create_dir_all(&dir).map_err(|_| "无法创建现场工程目录")?;
    if env::var_os("OB_EDGE_DIR").is_none() {
        env::set_var("OB_EDGE_DIR", dir.join("archive"))
    }
    if env::var_os("OB_ALARM_DIR").is_none() {
        env::set_var("OB_ALARM_DIR", dir.join("alarms"))
    }
    if env::var_os("OB_SYNC_TOKEN").is_none() {
        env::set_var("OB_LOCAL_ONLY", "1")
    }
    if env::var("OB_LOCAL_ONLY").as_deref() != Ok("1") {
        archive::secret().map_err(db_error)?;
    }
    let db = archive::open_db(&dir.join("project.redb")).map_err(db_error)?;
    let prior = (|| -> DbResult<Option<Value>> {
        let tx = db.begin_write()?;
        let r = record(&tx)?;
        let v = if r.version > 0 {
            let versions = tx.open_table(VERSIONS)?;
            let row = versions.get(r.version)?.ok_or("工程版本不存在")?;
            let v: Value = serde_json::from_slice(row.value())?;
            if digest(&v) != r.digest {
                return Err("工程摘要不一致，已阻止恢复".into());
            }
            Some(v)
        } else {
            None
        };
        Ok(v)
    })()
    .map_err(db_error)?;
    let input = if let Some(path) = file {
        load_file(&path)?
    } else if let Some(prev) = prior {
        prev
    } else if demo {
        crate::lab::seed()
    } else if dir.join("initial.json").is_file() {
        load_file(&dir.join("initial.json"))?
    } else {
        Value::Null
    };
    let (project, channels) = if input.is_null() && managed {
        (Value::Null, vec![])
    } else if managed || input.get("schema").is_some() {
        normalize(&input)?
    } else {
        let channels = catalog::configured(&input)?;
        let legacy = json!(channels.iter().map(|c| c.dev.public()).collect::<Vec<_>>());
        (legacy, channels)
    };
    if !demo
        && channels
            .iter()
            .any(|c| c.dev.plan.as_ref().is_some_and(|p| p.source.sample()))
    {
        return Err("样本回放仅可在本机模拟工作区使用，不能作为现场数据源".into());
    }
    if demo
        && channels.iter().any(|c| {
            c.dev
                .plan
                .as_ref()
                .is_none_or(|p| !crate::lab::source_ok(&p.source))
        })
    {
        return Err("演示目录中的地址不是自带测试台，已阻止启动".into());
    }
    let code = digest(&project);
    let session = (|| -> DbResult<String> {
        let tx = db.begin_write()?;
        let mut r = record(&tx)?;
        if r.demo.is_some_and(|d| d != demo) {
            return Err("演示与现场不能共用一个目录".into());
        }
        r.demo = Some(demo);
        let foreign = |key: &str, folder: &str| {
            env::var_os(key).is_some_and(|v| Path::new(&v) != dir.join(folder))
        };
        r.external_data = foreign("OB_EDGE_DIR", "archive") || foreign("OB_ALARM_DIR", "alarms");
        let sync = env::var("OB_LOCAL_ONLY").as_deref() != Ok("1");
        if let Some(old) = r.archive_sync {
            if sync != old {
                return Err(
                    "本工程已绑定归档模式。请沿用原本机或边云模式，避免切换归档丢失历史".into(),
                );
            }
        }
        r.archive_sync = Some(sync);
        if let Some(required) = r.protected_project.as_deref() {
            if access.map(|a| a.project()) != Some(required) {
                return Err("权限文件缺失或工程不一致，已拒绝降级启动".into());
            }
        }
        if let Some(a) = access {
            if !project.is_null() && project["project_id"] != a.project() {
                return Err("访问策略绑定的工厂与现场数据不一致".into());
            }
            if r.protected_project.is_none() {
                r.approved.clear();
            }
            r.protected_project = Some(a.project().to_owned());
        }
        if code != r.digest {
            save_version(
                &tx,
                &mut r,
                &project,
                &code,
                "load",
                json!({"groups":channels.len()}),
            )?;
        }
        let session = format!("{}-{}-{}", now(), std::process::id(), r.seq);
        let approvals = r.approved.len();
        write(
            &tx,
            &mut r,
            "boot",
            json!({"session":session,"resuming":approvals}),
        )?;
        tx.commit()?;
        Ok(session)
    })()
    .map_err(db_error)?;
    Ok((
        Some(Site {
            db,
            freezes: Default::default(),
            project,
            digest: code,
            managed,
            session,
            demo,
        }),
        channels,
    ))
}
impl Site {
    pub fn approved(&self) -> DbResult<BTreeSet<String>> {
        let tx = self.db.begin_read()?;
        let table = tx.open_table(META)?;
        let r: Record = serde_json::from_slice(table.get("state")?.ok_or("无部署记录")?.value())?;
        Ok(r.approved)
    }
    pub fn version(&self, n: u64) -> DbResult<Value> {
        let tx = self.db.begin_read()?;
        let table = tx.open_table(VERSIONS)?;
        let row = table.get(n)?.ok_or("工程快照已过期或不存在")?;
        Ok(serde_json::from_slice(row.value())?)
    }
    fn log(&self) -> DbResult<Value> {
        let tx = self.db.begin_read()?;
        let mut audit = vec![];
        let mut versions = vec![];
        for pair in tx.open_table(AUDIT)?.iter()?.rev().take(80) {
            audit.push(serde_json::from_slice::<Value>(pair?.1.value())?)
        }
        for pair in tx.open_table(VERSIONS)?.iter()?.rev() {
            let (n, value) = pair?;
            let v: Value = serde_json::from_slice(value.value())?;
            versions.push(json!({"version":n.value(),"project_id":v["project_id"],"revision":v["revision"],"groups":v["groups"].as_array().map(Vec::len),"digest":digest(&v)}));
        }
        Ok(json!({"audit":audit,"versions":versions,"digest":self.digest,"session":self.session}))
    }
    pub fn replay(&self, path: &str, v: &Value, required: bool) -> R<Option<Value>> {
        let Some(id) = v["command_id"].as_str() else {
            return if required || !v["command_id"].is_null() {
                Err("需要有效的命令编号".into())
            } else {
                Ok(None)
            };
        };
        if !field::valid_id(id) || id.len() < 8 {
            return Err("命令编号应为 8–40 个英文、数字或短横字符".into());
        }
        (|| -> DbResult<Option<Value>> {
            let tx = self.db.begin_read()?;
            let t = match tx.open_table(RECEIPTS) {
                Ok(t) => t,
                Err(redb::TableError::TableDoesNotExist(_)) => return Ok(None),
                Err(e) => return Err(e.into()),
            };
            if let Some(old) = t.get(id)? {
                let row: Value = serde_json::from_slice(old.value())?;
                if row["path"] != path || row["request"] != digest(v) {
                    return Err("命令编号已被另一项操作使用，请重新预览并确认".into());
                }
                let mut result = row["receipt"].clone();
                result["replayed"] = json!(true);
                return Ok(Some(result));
            }
            Ok(None)
        })()
        .map_err(|e| e.to_string())
    }
    pub fn set(&self, list: &[Arc<Channel>], start: bool, persist: bool, v: &Value) -> R<()> {
        let keys = list.iter().map(|c| field::key(&c.dev)).collect::<Vec<_>>();
        (||->DbResult<()>{
            let tx=self.db.begin_write()?;
            let mut r=record(&tx)?;
            if r.digest!=self.digest{return Err("工程已切换".into())}
            for k in &keys{
                if start && persist{r.approved.insert(k.clone());}
                else{r.approved.remove(k);}
            }
            let groups=list.iter().map(|c|c.dev.plan.as_ref().map(|p|&p.group.id).unwrap_or(&c.dev.name)).collect::<Vec<_>>();
            write(&tx,&mut r,if start{"start"}else{"stop"},json!({"groups":groups,"persist":start&&persist,"actor":v["_actor"],"command_id":v["command_id"]}))?;
            let route=if v["members"].is_array(){"/project/control"}else{"/control"};
            receipt(&tx,route,v,json!({"ok":true,"command_id":v["command_id"],"groups":list.len(),"resume":start&&persist}))?;
            tx.commit()?;
            Ok(())
        })().map_err(db_error)
    }
    fn deploy(&self, v: &Value, new: &str, back: Option<u64>, intent: &Value) -> R<()> {
        (||->DbResult<()>{
            let tx=self.db.begin_write()?;
            let mut r=record(&tx)?;
            if r.digest!=self.digest{return Err("当前工程版本已变化".into())}
            save_version(&tx,&mut r,v,new,if back.is_some(){"rollback"}else{"deploy"},json!({"revision":v["revision"],"from":back,"previous":self.digest,
                "actor":intent["_actor"],"command_id":intent["command_id"]}))?;
            receipt(&tx,"/project/deploy",intent,json!({"ok":true,"revision":v["revision"],"digest":new,"command_id":intent["command_id"]}))?;
            tx.commit()?;
            Ok(())
        })().map_err(db_error)
    }
}
fn flatten(v: &Value) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    for key in ["assets", "connections", "groups"] {
        for item in v[key].as_array().into_iter().flatten() {
            let mut row = item.clone();
            if key == "groups" {
                if let Some(pt) = row.as_object_mut().and_then(|m| m.remove("points")) {
                    for p in pt.as_array().into_iter().flatten() {
                        let id = format!(
                            "points/{}/{}",
                            item["asset_id"].as_str().unwrap_or(""),
                            p["id"].as_str().unwrap_or("")
                        );
                        out.insert(id, json!({"group":item["id"],"point":p}));
                    }
                }
            }
            out.insert(format!("{key}/{}", item["id"].as_str().unwrap_or("")), row);
        }
    }
    out
}
fn diff(old: &Value, new: &Value) -> Value {
    let a = flatten(old);
    let b = flatten(new);
    let added = b.keys().filter(|k| !a.contains_key(*k)).collect::<Vec<_>>();
    let removed = a.keys().filter(|k| !b.contains_key(*k)).collect::<Vec<_>>();
    let changed = b
        .keys()
        .filter(|k| a.get(*k).is_some_and(|v| v != &b[*k]))
        .collect::<Vec<_>>();
    let detail = changed
        .iter()
        .take(100)
        .map(|k| json!({"id":k,"before":a[*k],"after":b[*k]}))
        .collect::<Vec<_>>();
    json!({"added":added,"removed":removed,"changed":changed,"details":detail})
}
fn prepare(app: &App, v: &Value) -> R<(Value, Value)> {
    let prev = app
        .site
        .as_ref()
        .map(|s| &s.project)
        .unwrap_or(&Value::Null);
    let input = if let Some(n) = v["restore"].as_u64() {
        let mut saved = app
            .site
            .as_ref()
            .ok_or("本机工程未打开")?
            .version(n)
            .map_err(db_error)?;
        if saved.is_null() {
            return Err("初始空工程不能用于回退".into());
        }
        saved["revision"] = json!(prev["revision"].as_u64().unwrap_or(0) + 1);
        saved
    } else {
        v["config"].clone()
    };
    let (project, channels) = normalize(&input)?;
    let code = digest(&project);
    let mut warnings = vec![];
    let mut rates: BTreeMap<String, f64> = BTreeMap::new();
    let mut rows = vec![];
    for channel in &channels {
        let p = channel.dev.plan.as_ref().unwrap();
        let n = p.requests();
        let rate = if p.source.is_mqtt() {
            0.
        } else {
            1000. * n as f64 / p.group.period_ms as f64
        };
        *rates.entry(p.source.id.clone()).or_default() += rate;
        if p.group.period_ms < 500 {
            warnings.push(format!(
                "{} 按 {} ms 调度，请核实设备负载和实际抖动",
                p.group.id, p.group.period_ms
            ))
        }
        if p.group.points.iter().any(|t| t.kind == "bool") {
            warnings.push(format!(
                "{} 的开关量只反映采样时刻，短脉冲应在 PLC 锁存或累计",
                p.group.id
            ))
        }
        if !p.source.credentials.is_empty() && p.source.credential_keys().is_err() {
            warnings.push(format!("{} 只读账号尚未配置，当前无法登录", p.source.id))
        }
        rows.push(json!({"id":p.group.id,"asset":p.asset.name,"source":p.source.id,"protocol":p.source.protocol,"endpoint":p.source.endpoint,"points":p.tag_ids.len(),"segments":p.profile["segments"],"period_ms":p.group.period_ms,"fingerprint":p.key}))
    }
    let site = app.site.as_ref();
    let same = (prev["project_id"] == project["project_id"] || prev.is_null())
        && app
            .access
            .as_ref()
            .is_none_or(|a| project["project_id"] == a.project());
    let newer = project["revision"].as_u64() > prev["revision"].as_u64();
    if !site.is_some_and(|s| s.demo)
        && channels
            .iter()
            .any(|c| c.dev.plan.as_ref().is_some_and(|p| p.source.sample()))
    {
        return Err("现场工作区拒绝模拟样本，请用已核实的设备地址重新生成工程".into());
    }
    let reason = if site.is_some_and(|s| s.demo)
        && channels
            .iter()
            .any(|c| !crate::lab::source_ok(&c.dev.plan.as_ref().unwrap().source))
    {
        "演示工作区限定自带测试台，请导出工程并在独立现场工作区部署"
    } else if !site.is_some_and(|s| s.managed) {
        "请在现场工作区部署，当前窗口只提供校验与导出"
    } else if !same {
        "工程 ID 不一致，请为新工厂使用独立现场目录"
    } else if !newer {
        "版本号需高于当前版本，请先递增版本号"
    } else {
        ""
    };
    let out = json!({"ok":true,"digest":code,"previous":site.map(|s|&s.digest),"session":site.map(|s|&s.session),"diff":diff(prev,&project),"warnings":warnings,"rows":rows,"rates":rates,"reason":reason,
        "points":channels.iter().map(|c|c.dev.points.len()).sum::<usize>(),"revision":project["revision"]});
    Ok((project, out))
}
pub fn enable(app: &App, c: &Arc<Channel>, i: usize, s: &mut crate::collect::State, run: bool) {
    s.set(run);
    if let Some(t) = &s.worker {
        t.unpark()
    } else if run {
        s.worker = Some(crate::collect::run(
            c.dev.clone(),
            c.state.clone(),
            i,
            app.store.as_ref().map(|s| s.sink.clone()),
        ))
    }
}
// Freeze every selected group before changing any generation. Without this
// barrier a worker may observe one stopped station and start another one
// on that same connection while a single batch stop is still in progress.
// The registry contains unique channels. Always lock by index, never request
// order. No storage, I/O, joins or callbacks while holding the batch.
fn stop_batch(channels: &[Arc<Channel>], ids: &BTreeSet<usize>) {
    let mut states = ids
        .iter()
        .map(|&i| channels[i].state.lock().unwrap())
        .collect::<Vec<_>>();
    for state in &mut states {
        state.set(false);
    }
    let workers = states
        .iter()
        .filter_map(|s| s.worker.clone())
        .collect::<Vec<_>>();
    drop(states);
    for w in workers {
        w.unpark();
    }
}
pub fn stop_all(channels: &[Arc<Channel>]) {
    stop_batch(channels, &(0..channels.len()).collect())
}
pub fn resume(app: &App) -> R<()> {
    let Some(site) = &app.site else { return Ok(()) };
    let approved = site.approved().map_err(db_error)?;
    for (i, c) in app.channels.lock().unwrap().iter().enumerate() {
        if approved.contains(&field::key(&c.dev)) {
            let mut s = c.state.lock().unwrap();
            enable(app, c, i, &mut s, true);
            s.event("已核对工程版本与只读授权，重启后恢复采集")
        }
    }
    Ok(())
}
fn percentile(us: &[u64], pct: usize) -> Option<u64> {
    us.get((us.len() * pct).div_ceil(100).saturating_sub(1))
        .copied()
}
pub(crate) fn dashboard(app: &App, v: &Value) -> R<Value> {
    let now = now();
    let site = app.site.as_ref();
    let approved = site
        .map(|s| s.approved())
        .transpose()
        .map_err(db_error)?
        .unwrap_or_default();
    let mut rows = vec![];
    let mut assets: BTreeMap<String, (usize, usize, usize)> = BTreeMap::new();
    let mut sources = BTreeSet::new();
    let mut total = 0;
    let mut good = 0;
    let mut running = 0;
    let list = app.channels.lock().unwrap().clone();
    for (i, c) in list.iter().enumerate() {
        let d = &c.dev;
        let s = c.state.lock().unwrap();
        let state = s.health(d);
        let asset = field::asset(d);
        let id = d
            .plan
            .as_ref()
            .map(|p| p.source.id.clone())
            .unwrap_or_else(|| format!("source-{}", i + 1));
        sources.insert(id.clone());
        let counts = assets.entry(asset.to_owned()).or_default();
        counts.0 += 1;
        counts.1 += s.running as usize;
        counts.2 += (state == "online") as usize;
        let (mut duration, mut lag) = s.samples.latencies(s.generation);
        duration.sort_unstable();
        lag.sort_unstable();
        let latest = s.samples.back().filter(|r| r["epoch"] == s.generation);
        let current = latest.filter(|_| matches!(state, "online" | "partial"));
        let ok = current
            .and_then(|r| r["values"].as_array())
            .map_or(0, |l| l.iter().filter(|n| n.is_number()).count());
        total += d.points.len();
        good += ok;
        running += s.running as usize;
        let key = field::key(d);
        let mut intervals = s.interval_ms.iter().copied().collect::<Vec<_>>();
        intervals.sort_unstable();
        let mut jitter = intervals
            .iter()
            .map(|n| n.abs_diff(d.interval))
            .collect::<Vec<_>>();
        jitter.sort_unstable();
        let mut row = json!({"channel":i,"generation":s.generation,"running":s.running,"state":state,
            "name":d.name,"asset_id":asset,"asset":field::asset_name(d),"source":id,"protocol":field::protocol(d),"endpoint":d.plan.as_ref().map(|p|p.source.endpoint.clone()).unwrap_or_else(||d.addr.to_string()),
            "group_id":d.plan.as_ref().map(|p|p.group.id.as_str()).unwrap_or(&d.name),"points":d.points.len(),"ok":ok,
            "retiring_poll":s.retiring_poll(),"discarded_polls":s.discarded_polls,
            "run_since":s.run_since.map(|x|x.1),"runtime_ms":s.run_since.map(|x|x.0.elapsed().as_millis()as u64),
            "alarm_storage":s.alarms.storage(),"period_ms":d.interval,"resume":approved.contains(&key),"fingerprint":key,"seq":s.seq,"error":s.error,"failures":s.failures,"last_ms":latest.map(|r|&r["time"]),
            "last_complete":s.last_complete,"max_interval_ms":s.max_interval_ms,"longest_gap_ms":s.longest_gap_ms.max(s.gap(d)),"gap_ms":s.gap(d),"interval95_ms":percentile(&intervals,95),"interval99_ms":percentile(&intervals,99),"jitter95_ms":percentile(&jitter,95),
            "p95_us":percentile(&duration,95),"p99_us":percentile(&duration,99),"p95_lag":percentile(&lag,95),"window":duration.len(),"overruns":s.overruns,"bad_points":s.bad_points});
        if v["daily"] == true {
            row["window_health"] = s
                .samples
                .continuity(s.generation, d.interval, d.points.len());
            row["checks"] = json!(s.checks);
            row["alerts"] = json!(s
                .alarms
                .items
                .iter()
                .filter(|a| a["restored"].is_null() && a["retired"].is_null())
                .count());
            row["display_name"] = json!(field::asset_name(d));
            // Keep the public view small. Never fall back to the last valid value.
            row["latest"] = json!(current
                .map(|x| json!({"values":x["values"],"quality":x["quality"],
                         "epoch":x["epoch"],"time":x["time"]})));
            row["has_points"] = json!(d.plan.is_some());
        } else if v["channel"].as_u64() == Some(i as u64) {
            row["alarm_write"] = s.alarms.stats();
            row["latest"] = json!(current);
            row["events"] = json!(s.events);
            if let Some(frame) = current {
                row["parsed"] = json!((0..d.points.len())
                    .map(|n| crate::acquire::parsed(&s.wires, frame, n))
                    .collect::<Vec<_>>());
            }
            if s.running && latest.is_some() {
                row["wire"] =
                    Value::Array(s.wires.iter().map(crate::acquire::Wire::public).collect());
            }
            row["last_good"] = json!(s.last_ok);
            row["device"] = d.public();
            row["asset_info"] = json!(d.plan.as_ref().map(|p| &p.asset));
        }
        rows.push(row);
    }
    let storage = app.store.as_ref().map(|a| {
        a.status()
            .unwrap_or_else(|_| json!({"error":"无法读取归档状态"}))
    });
    let info = json!({"now":now,"protected":app.access.is_some(),"demo":site.is_some_and(|s|s.demo),"fault":crate::lab::fault(),"mode":match site{None=>"bench",Some(s)if s.managed=>"site",_=>"file"},"digest":site.map(|s|&s.digest),"session":site.map(|s|&s.session),
        "revision":site.map(|s|&s.project["revision"]),"project_id":site.map(|s|&s.project["project_id"]),"rows":rows,
        "assets":assets.len(),"active_assets":assets.values().filter(|v|v.1>0).count(),"healthy_assets":assets.values().filter(|v|v.0==v.2).count(),
        "sources":sources.len(),"running":running,"points":total,"good":good,"storage":storage});
    Ok(info)
}
pub fn dispatch(app: &App, url: &str, v: &Value) -> R<Value> {
    if app.exiting.load(Ordering::Acquire) {
        return Err("服务切换中，请稍后重试".into());
    }
    match url {
        "/edge" => return dashboard(app, v),
        "/project/import" => return crate::table::import(v),
        "/project/propose" => return crate::proposal::extract(app, v),
        "/project/protocol-file" => return crate::protocol_file::open(v),
        "/project/protocol-test" => return crate::protocol_test::run(v),
        "/project/market-read" => return crate::market::read(v),
        "/project/preview" => {
            let (p, mut out) = prepare(app, v)?;
            out["config"] = p;
            return Ok(out);
        }
        "/project/current" => return Ok(json!({"config":app.site.as_ref().map(|s|&s.project)})),
        "/project/history" | "/project/series" => {
            let list = app.channels.lock().unwrap();
            let c = v["channel"]
                .as_u64()
                .and_then(|i| list.get(i as usize))
                .ok_or("请选择一个采集组")?
                .clone();
            drop(list);
            if v["fingerprint"] != field::key(&c.dev) {
                return Err("采集组已切换，请刷新".into());
            }
            if url == "/project/series" {
                return app
                    .store
                    .as_ref()
                    .ok_or("此工作区未配置存储")?
                    .series(&c.dev, v)
                    .map_err(|e| e.to_string());
            }
            return app
                .store
                .as_ref()
                .ok_or("此工作区未配置存储")?
                .history(
                    &c.dev,
                    v["before"].as_u64().unwrap_or(u64::MAX),
                    v["take"].as_u64().unwrap_or(30).clamp(1, 120) as usize,
                )
                .map_err(db_error);
        }
        _ => (),
    }
    let site = app.site.as_ref().ok_or("请打开现场工作区")?;
    if url == "/project/delivery" {
        return crate::delivery::inspect(app, site, v);
    }
    if matches!(
        url,
        "/project/evidence" | "/project/freeze" | "/project/witness"
    ) {
        let _guard = app.gate.lock().unwrap();
        if app.exiting.load(Ordering::Acquire) {
            return Err("服务正在切换".into());
        }
        return crate::evidence::dispatch(app, site, url, v);
    }
    if url == "/project/log" {
        return site.log().map_err(db_error);
    }
    let changing = matches!(url, "/project/deploy" | "/project/control");
    let _gate = if changing {
        Some(app.gate.lock().unwrap())
    } else {
        None
    };
    if changing {
        if let Some(ack) = site.replay(url, v, app.access.is_some())? {
            return Ok(ack);
        }
    }
    if v["session"] != site.session || v["previous"] != site.digest || v["confirmed"] != true {
        return Err("需要确认当前现场版本，页面已过期请刷新后再试".into());
    }
    if url == "/project/lab" && site.demo {
        let fault = crate::lab::set(v["action"].as_str().unwrap_or(""))?;
        return Ok(json!({"ok":true,"fault":fault}));
    }
    if url == "/project/pi-history" {
        let c = v["channel"]
            .as_u64()
            .and_then(|i| app.channels.lock().unwrap().get(i as usize).cloned())
            .ok_or("请选择 PI 采集组")?;
        let p = c.dev.plan.as_ref().ok_or("请部署 PI 工程")?;
        if v["fingerprint"] != p.key {
            return Err("部署已变更，请刷新工作区".into());
        }
        return p
            .pi
            .as_ref()
            .ok_or("仅允许已部署的 PI Web API 连接")?
            .recorded(p, v);
    }
    if url == "/project/browse" {
        let src: field::Source =
            serde_json::from_value(v["source"].clone()).map_err(|_| "连接参数缺失")?;
        if !field::valid_id(&src.id) || src.protocol != "opc-ua" {
            return Err("请选择一个 OPC UA 连接".into());
        }
        src.validate()?;
        if (app.access.is_some()
            || !src.credentials.is_empty()
            || !src.socket()?.ip().is_loopback())
            && !site.project["connections"]
                .as_array()
                .is_some_and(|a| a.contains(&json!(src)))
        {
            return Err("现场地址须先经过工程审核，只允许浏览已部署连接".into());
        }
        return crate::ua::browse(&src, v["node"].as_str().unwrap_or("i=85"));
    }
    if app.exiting.load(Ordering::Acquire) {
        return Err("服务切换中，请稍后重试".into());
    }
    let list = app.channels.lock().unwrap().clone();
    match url {
        "/project/deploy" => {
            for c in &list {
                let ticket = c.state.lock().unwrap().alarms.ticket();
                if ticket.is_some_and(|t| !t.wait()) {
                    return Err("报警操作尚未提交，请排除存储问题后再部署".into());
                }
            }
            let (project, preview) = prepare(app, v)?;
            if preview["reason"] != "" {
                return Err(preview["reason"].as_str().unwrap_or_default().to_string());
            }
            if v["digest"] != preview["digest"] {
                return Err("工程已修改，请重新校验差异并确认".into());
            }
            if list.iter().any(|c| {
                let s = c.state.lock().unwrap();
                s.running || s.shift.is_some()
            }) {
                return Err("请先结束现有生产计划，并停止全部采集组再部署".into());
            }
            if let Some(groups) = project["groups"].as_array() {
                for prior in &list {
                    if let Some(p) = &prior.dev.plan {
                        if !groups
                            .iter()
                            .any(|g| g["id"] == p.group.id && g["asset_id"] == p.asset.id)
                            && prior
                                .state
                                .lock()
                                .unwrap()
                                .alarms
                                .items
                                .iter()
                                .any(|e| e["closed"].is_null())
                        {
                            return Err(format!(
                                "{} 仍有未关闭报警，请复核后再移除或更换设备",
                                p.group.id
                            ));
                        }
                    }
                }
            }
            site.deploy(
                &project,
                preview["digest"].as_str().unwrap(),
                v["restore"].as_u64(),
                v,
            )?;
            app.reloading.store(true, Ordering::Release);
            app.exiting.store(true, Ordering::Release);
            Ok(
                json!({"ok":true,"reloading":true,"revision":project["revision"],"command_id":v["command_id"],"digest":preview["digest"]}),
            )
        }
        "/project/control" => {
            let members = v["members"]
                .as_array()
                .filter(|m| !m.is_empty() && m.len() <= list.len())
                .ok_or("未选择采集组")?;
            let mut ids = BTreeSet::new();
            let mut selected = vec![];
            for scope in members {
                let i = scope["channel"].as_u64().ok_or("缺少采集组编号")? as usize;
                let c = list.get(i).ok_or("采集组不存在")?;
                let s = c.state.lock().unwrap();
                if !ids.insert(i)
                    || scope["fingerprint"] != field::key(&c.dev)
                    || scope["generation"] != s.generation
                {
                    return Err("采集组或运行状态已变化，请重新核对".into());
                }
                selected.push(c.clone());
            }
            let start = match v["action"].as_str() {
                Some("start") => true,
                Some("stop") => false,
                _ => return Err("仅支持只读启停".into()),
            };
            let persist = start && v["resume"] == true;
            let change = site.set(&selected, start, persist, v);
            if start {
                change.as_ref().map_err(Clone::clone)?;
                for i in ids {
                    let c = &list[i];
                    let mut s = c.state.lock().unwrap();
                    enable(app, c, i, &mut s, true)
                }
            } else {
                // Even if revoking restart approval failed on disk, invalidate
                // the live generations as one batch before returning the error.
                stop_batch(&list, &ids);
            }
            if change.is_err() {
                return Err(
                    "现场采集已停止，但撤销自启未能写入，请修复存储并再次停止后再重启".into(),
                );
            }
            Ok(
                json!({"ok":true,"groups":selected.len(),"resume":persist,"command_id":v["command_id"]}),
            )
        }
        _ => Err("不支持的现场操作".into()),
    }
}

// Plans are checkpointed outside acquisition. A restored plan is visible but
// never computes production until someone reconciles the counter after a gap.
use crate::shift::Shift;
const SHIFTS: TableDefinition<&str, &[u8]> = TableDefinition::new("active_shifts_v1");
impl Site {
    pub fn save_shift(&self, d: &crate::bus::Device, plan: Option<&Shift>, action: &str) -> R<()> {
        let key = field::key(d);
        (|| -> DbResult<()> {
            let tx = self.db.begin_write()?;
            let mut r = record(&tx)?;
            if r.digest != self.digest {
                return Err("工程已切换".into());
            }
            let mut t = tx.open_table(SHIFTS)?;
            if let Some(value) = plan {
                t.insert(key.as_str(), serde_json::to_vec(value)?.as_slice())?;
            } else {
                t.remove(key.as_str())?;
            }
            drop(t);
            write(
                &tx,
                &mut r,
                &format!("shift_{action}"),
                json!({"fingerprint":key,"device":d.name,"plan":plan.map(|p|{
                    let mut value=serde_json::to_value(p).unwrap();
                    value.as_object_mut().unwrap().remove("trace");value
                })}),
            )?;
            tx.commit()?;
            Ok(())
        })()
        .map_err(db_error)
    }
    pub fn restore_shifts(&self, channels: &[Channel]) -> R<()> {
        (|| -> DbResult<()> {
            let tx = self.db.begin_read()?;
            let plans = match tx.open_table(SHIFTS) {
                Ok(t) => t,
                Err(redb::TableError::TableDoesNotExist(_)) => return Ok(()),
                Err(e) => return Err(e.into()),
            };
            for entry in plans.iter()? {
                let (key, value) = entry?;
                let c = channels
                    .iter()
                    .find(|c| field::key(&c.dev) == key.value())
                    .ok_or("存在尚未核对的旧计划，请先用原工程导出并结束计划")?;
                let p: Shift = serde_json::from_slice(value.value())?;
                c.state.lock().unwrap().shift = Some(p.restore(&c.dev)?)
            }
            Ok(())
        })()
        .map_err(db_error)
    }
}
pub fn checkpoint_shifts(app: &App) {
    let Some(site) = &app.site else { return };
    let Ok(_gate) = app.gate.try_lock() else {
        return;
    };
    let mut items = vec![];
    for c in app.channels.lock().unwrap().iter() {
        if let Some(p) = c
            .state
            .lock()
            .unwrap()
            .shift
            .as_ref()
            .filter(|p| p.checkpoint())
        {
            items.push((c.clone(), p.clone()))
        }
    }
    if items.is_empty() {
        return;
    }
    let saved = (|| -> DbResult<()> {
        let tx = site.db.begin_write()?;
        if record(&tx)?.digest != site.digest {
            return Err("工程已切换".into());
        }
        let mut plans = tx.open_table(SHIFTS)?;
        for (c, p) in &items {
            plans.insert(
                field::key(&c.dev).as_str(),
                serde_json::to_vec(p)?.as_slice(),
            )?;
        }
        drop(plans);
        tx.commit()?;
        Ok(())
    })()
    .is_ok();
    for (c, prior) in items {
        let mut s = c.state.lock().unwrap();
        if let Some(p) = s.shift.as_mut() {
            let warn = !saved && !p.persist_error;
            p.saved(&prior, saved);
            if warn {
                s.event("计划计数未能写入磁盘，请检查本机存储并核对台账")
            }
        }
    }
}
impl Site {
    pub fn access_event(
        &self,
        action: &str,
        actor: &str,
        route: &str,
        channel: Option<u64>,
    ) -> R<()> {
        (|| -> DbResult<()> {
            let tx = self.db.begin_write()?;
            let mut r = record(&tx)?;
            let route = route.chars().take(45).collect::<String>();
            let action_path = if route.starts_with('/')
                && route
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '-')
            {
                route
            } else {
                "unknown".into()
            };
            write(
                &tx,
                &mut r,
                action,
                json!({"actor":actor,"route":action_path,"channel":channel}),
            )?;
            tx.commit()?;
            Ok(())
        })()
        .map_err(db_error)
    }
}
fn receipt(tx: &WriteTransaction, path: &str, intent: &Value, result: Value) -> DbResult<()> {
    let Some(id) = intent["command_id"].as_str() else {
        return Ok(());
    };
    let content = json!({"request":digest(intent),"path":path,"receipt":result});
    let mut table = tx.open_table(RECEIPTS)?;
    if table.get(id)?.is_some() {
        return Err("命令编号已使用".into());
    }
    table.insert(id, serde_json::to_vec(&content)?.as_slice())?;
    Ok(())
}
pub fn check_backup(dir: &Path) -> DbResult<bool> {
    let db = archive::open_db(&dir.join("project.redb"))?;
    let tx = db.begin_write()?;
    let r = record(&tx)?;
    if r.version == 0 || r.external_data {
        return Err("没有当前工程或存在外置存储，请使用完整的本地现场目录".into());
    }
    let store = if r.archive_sync == Some(true) {
        "edge.redb"
    } else {
        "local.redb"
    };
    if !dir.join("archive").join(store).is_file() || !dir.join("alarms/alarms.redb").is_file() {
        return Err("缺少本机归档或报警库，拒绝生成不完整备份".into());
    }
    Ok(r.protected_project.is_some())
}
pub fn reset_restore(dir: &Path) -> DbResult<()> {
    let db = archive::open_db(&dir.join("project.redb"))?;
    let tx = db.begin_write()?;
    let mut r = record(&tx)?;
    let project: Value = {
        let t = tx.open_table(VERSIONS)?;
        let data = t.get(r.version)?.ok_or("当前工程版本不存在")?;
        serde_json::from_slice(data.value())?
    };
    if digest(&project) != r.digest {
        return Err("配置摘要校验失败，拒绝启动副本".into());
    }
    if project.get("schema").is_some() {
        normalize(&project)?;
    }
    let count = r.approved.len();
    r.approved.clear();
    write(&tx, &mut r, "restore_backup", json!({"cleared":count}))?;
    tx.commit()?;
    Ok(())
}
