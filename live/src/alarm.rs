//! Per-channel incidents are evaluated by the collector even with no browser open.
use crate::bus::{Device, R};
use crate::collect::now;
use redb::{Database, TableDefinition};
#[path = "alarm_store.rs"]
mod disk;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::VecDeque, sync::Arc};

const LOGS: TableDefinition<&[u8], &[u8]> = TableDefinition::new("channel_alarms_v1");
const VERIFY: u8 = 3;

fn threshold(on: bool, value: Option<f64>, high: f64, clear: f64) -> bool {
    match value {
        Some(v) if v > high => true,
        Some(v) if v <= clear => false,
        _ => on,
    }
}

fn parameters(d: &Device, v: &Value) -> R<(usize, f64, f64)> {
    let p = v["point"]
        .as_u64()
        .filter(|i| *i < d.points.len() as u64)
        .ok_or("请选择测点")?;
    let high = v["high"].as_f64().ok_or("请输入上限")?;
    let clear = v["clear"]
        .as_f64()
        .filter(|n| *n <= high)
        .ok_or("恢复值不能超过上限")?;
    Ok((p as usize, high, clear))
}

/// Replay a proposed rule without mutating either the alarm log or the live rule.
pub fn preview(d: &Device, state: &crate::collect::State, v: &Value) -> R<Value> {
    let (point, high, clear) = parameters(d, v)?;
    let history = state.samples.since(0);
    let window: Vec<_> = history
        .iter()
        .filter(|r| r["epoch"] == state.generation)
        .collect();
    if window.is_empty() {
        return Err("本轮没有采样，请先启用采集".into());
    }
    let simulate = |hi: f64, lo: f64| {
        let (mut on, mut raised, mut cleared, mut invalid) = (false, 0, 0, 0);
        let mut first = None;
        for row in &window {
            let x = row["values"][point].as_f64();
            if x.is_none() {
                invalid += 1;
            }
            let next = threshold(on, x, hi, lo);
            if next && !on {
                raised += 1;
                first.get_or_insert(&row["time"]);
            }
            if !next && on {
                cleared += 1;
            }
            on = next;
        }
        json!({"raised":raised,"cleared":cleared,"invalid":invalid,"active":on,"first":first})
    };
    let applied = parameters(d, &state.alarms.rule)
        .ok()
        .filter(|r| r.0 == point)
        .map(|(_, h, c)| simulate(h, c));
    Ok(
        json!({"count":window.len(),"seq":state.seq,"proposal":simulate(high,clear),"applied":applied}),
    )
}
struct Journal {
    db: Arc<Database>,
    key: [u8; 32],
    queue: Option<Arc<disk::Queue>>,
}

pub fn attach(
    channels: &[crate::catalog::Channel],
) -> crate::archive::Result<Option<disk::Writer>> {
    let Some(path) = std::env::var_os("OB_ALARM_DIR").or_else(|| std::env::var_os("OB_EDGE_DIR"))
    else {
        return Ok(None);
    };
    std::fs::create_dir_all(&path)?;
    let db = Arc::new(crate::archive::open_db(
        &std::path::Path::new(&path).join("alarms.redb"),
    )?);
    let tx = db.begin_write()?;
    disk::schema(&tx)?;
    tx.commit()?;
    for channel in channels {
        channel.state.lock().unwrap().alarms = Log::load(db.clone(), &channel.dev)?;
    }
    disk::Writer::start(db, channels).map(Some)
}
#[derive(Default, Serialize, Deserialize)]
pub struct Log {
    seq: u64,
    pub items: VecDeque<Value>,
    pub rule: Value,
    #[serde(default)]
    pub suspended: Value,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    rule_binding: String,
    #[serde(skip)]
    context: Value,
    #[serde(skip)]
    journal: Option<Journal>,
    #[serde(skip)]
    dirty: bool,
    #[serde(skip)]
    changed: std::collections::BTreeSet<u64>,
    #[serde(skip)]
    pub issue: bool,
    #[serde(skip)]
    streak: u8,
    #[serde(skip)]
    last: Option<(u64, u64)>,
}
fn binding(p: &crate::field::Plan, t: &crate::field::Tag) -> String {
    let s = &p.source;
    let g = &p.group;
    let contract = json!([
        p.project, p.asset.id, g.id, s.id, s.protocol, s.endpoint, s.path, s.topic, s.rack, s.slot,
        g.db, g.function, g.station, t.id, t.kind, t.offset, t.key, t.order, t.unit, t.scale,
        t.bias, t.semantic, t.min, t.max
    ]);
    crate::archive::hash(&serde_json::to_vec(&contract).unwrap())
}
impl Log {
    fn load(db: Arc<Database>, d: &Device) -> crate::archive::Result<Self> {
        let mut profile = d.public();
        // The loopback simulator is assigned a fresh ephemeral port on each launch.
        if d.bench {
            profile["endpoint"] = Value::Null;
        }
        if let Some(p) = &d.plan {
            profile = json!(["v2", p.project, p.asset.id, p.group.id])
        }
        let key: [u8; 32] = Sha256::digest(serde_json::to_vec(&profile)?).into();
        let mut log = disk::load(&db, key)?;
        if let Some(p) = &d.plan {
            let tags:Vec<_>=p.group.points.iter().map(|t|json!({"id":t.id,"name":t.name,"unit":t.unit,"type":t.kind,"offset":t.offset,"key":t.key})).collect();
            let bindings: Vec<_> = p.group.points.iter().map(|t| binding(p, t)).collect();
            let scope = crate::archive::hash(&serde_json::to_vec(&bindings)?);
            log.context = json!({"project":p.project,"asset":p.asset.id,"group":p.group.id,"revision":p.revision,
                "source":p.source.id,"fingerprint":p.key,"tags":tags});
            if !log.scope.is_empty() && log.scope != scope {
                let time = now();
                for e in &mut log.items {
                    if e["mapping_changed"].is_null() {
                        e["mapping_changed"] = json!(time);
                        if e["restored"].is_null() {
                            e["retired"] = json!(time)
                        }
                    }
                }
                log.dirty = true;
            }
            log.scope = scope;
            if !log.rule.is_null() {
                match bindings.iter().position(|b| b == &log.rule_binding) {
                    Some(i) => log.rule["point"] = json!(i),
                    None => {
                        log.suspended = json!({"prior":log.rule,"time":now(),"reason":"原测点地址、单位、量程或来源已更改，上限规则已停用，请核对后重新配置"});
                        log.rule = Value::Null;
                        log.dirty = true;
                    }
                }
            }
        }
        if !log.rule.is_null() {
            let r = &log.rule;
            if !r["point"]
                .as_u64()
                .is_some_and(|i| i < d.points.len() as u64)
                || !r["high"]
                    .as_f64()
                    .zip(r["clear"].as_f64())
                    .is_some_and(|(h, c)| h >= c)
            {
                return Err("invalid alarm rule".into());
            }
        }
        log.journal = Some(Journal {
            db,
            key,
            queue: None,
        });
        if log.dirty {
            log.persist(log.journal.as_ref().unwrap())?;
            log.dirty = false;
        }
        Ok(log)
    }
    fn persist(&self, j: &Journal) -> crate::archive::Result<()> {
        disk::snapshot(&j.db, j.key, self)
    }
    pub fn flush(&mut self) {
        if !self.dirty {
            return;
        }
        self.issue = if let Some(j) = &self.journal {
            if let Some(q) = &j.queue {
                q.enqueue(self);
                false
            } else {
                self.persist(j).is_err()
            }
        } else {
            false
        };
        self.dirty = self.issue;
        if !self.issue {
            self.changed.clear()
        }
    }
    pub fn ticket(&self) -> Option<disk::Ticket> {
        self.journal.as_ref()?.queue.as_ref().map(|q| q.ticket())
    }
    pub fn stats(&self) -> Value {
        self.journal
            .as_ref()
            .and_then(|j| j.queue.as_ref())
            .map_or(Value::Null, |q| q.stats())
    }
    pub fn storage(&self) -> &'static str {
        if self.issue {
            return "error";
        }
        match &self.journal {
            None => "memory",
            Some(j) => j.queue.as_ref().map_or("local", |q| q.storage()),
        }
    }
    pub fn verified(&self) -> u8 {
        self.streak
    }
    pub fn reset_streak(&mut self) {
        self.streak = 0;
        self.last = None
    }
    fn check_frame(&mut self, sample: &Value) {
        let Some((epoch, seq)) = sample["epoch"].as_u64().zip(sample["seq"].as_u64()) else {
            return;
        };
        if self.last == Some((epoch, seq)) {
            return;
        }
        self.streak = if self
            .last
            .is_some_and(|(e, n)| e == epoch && n.checked_add(1) == Some(seq))
        {
            (self.streak + 1).min(VERIFY)
        } else {
            1
        };
        self.last = Some((epoch, seq));
    }
    fn condition(&mut self, kind: &str, on: bool, detail: &str, sample: &Value) {
        let current = self
            .items
            .iter_mut()
            .find(|e| e["kind"] == kind && e["retired"].is_null() && e["restored"].is_null());
        if let Some(e) = current {
            if !on {
                self.dirty = true;
                self.changed.insert(e["id"].as_u64().unwrap());
                e["restored"] = json!(now())
            }
        } else if on {
            self.dirty = true;
            self.seq += 1;
            self.changed.insert(self.seq);
            let mut event = json!({"id":self.seq,"kind":kind,"time":now(),"detail":detail,"sample":sample,"origin":self.context,"ack":null,"closed":null,"restored":null});
            // A cleared incident must still resolve to its original rule and point.
            if kind == "超过上限" {
                event["rule"] = self.rule.clone();
            }
            self.items.push_front(event)
        }
    }
    pub fn observe(&mut self, d: &Device, status: &str, error: &str, sample: &Value) {
        match status {
            "stale" | "offline" => {
                self.reset_streak();
                self.condition(
                    "通信中断",
                    true,
                    if status == "stale" {
                        "数据已过期"
                    } else {
                        error
                    },
                    sample,
                );
                return;
            }
            "online" => {
                self.check_frame(sample);
                if self.streak == VERIFY {
                    self.condition("通信中断", false, "", sample);
                }
            }
            "partial" => self.reset_streak(),
            _ => {
                self.reset_streak();
                return;
            }
        }
        let values = &sample["values"];
        if status == "partial" {
            let names: Vec<_> = d
                .points
                .iter()
                .enumerate()
                .filter(|(i, _)| values[*i].is_null())
                .map(|(_, p)| p.name.as_str())
                .collect();
            self.condition("测点无效", true, &names.join("、"), sample)
        } else if self.streak == VERIFY {
            self.condition("测点无效", false, "", sample)
        }
        if let Some(i) = self.rule["point"].as_u64() {
            let i = i as usize;
            if let Some(v) = values[i].as_f64() {
                let (limit, back) = (
                    self.rule["high"].as_f64().unwrap(),
                    self.rule["clear"].as_f64().unwrap(),
                );
                let active = self.items.iter().any(|e| {
                    e["kind"] == "超过上限" && e["retired"].is_null() && e["restored"].is_null()
                });
                if threshold(active, Some(v), limit, back) {
                    let p = &d.points[i];
                    self.condition(
                        "超过上限",
                        true,
                        &format!(
                            "{} {:.3} {} ＞ {}，回落至 {} 恢复",
                            p.name, v, p.unit, limit, back
                        ),
                        sample,
                    )
                } else {
                    self.condition("超过上限", false, "", sample)
                }
            }
        }
    }
    pub fn command(&mut self, d: &Device, v: &Value) -> R<()> {
        match v["action"].as_str() {
            Some("rule") => {
                if self.items.iter().any(|e| {
                    e["kind"] == "超过上限" && e["retired"].is_null() && e["restored"].is_null()
                }) {
                    return Err("上限报警仍在持续，恢复后再改规则".into());
                }
                if v["remove"] == true {
                    self.rule = Value::Null;
                    self.rule_binding.clear();
                    self.suspended = Value::Null;
                    self.dirty = true;
                    return Ok(());
                }
                let (i, high, clear) = parameters(d, v)?;
                self.rule = json!({"point":i,"high":high,"clear":clear});
                self.suspended = Value::Null;
                if let Some(p) = &d.plan {
                    self.rule_binding = binding(p, &p.group.points[i]);
                    self.rule["tag"] = json!(p.group.points[i].id);
                }
            }
            Some("ack" | "close") => {
                let item = self
                    .items
                    .iter_mut()
                    .find(|x| x["id"] == v["id"])
                    .ok_or("事件不存在")?;
                let note = v["note"].as_str().unwrap_or("").trim();
                if note.chars().count() > 120 {
                    return Err("记录请限制在 120 字以内".into());
                }
                if v["action"] == "ack" && item["ack"].is_null() {
                    if note.is_empty() {
                        return Err("请填写接手人".into());
                    }
                    self.changed.insert(item["id"].as_u64().unwrap());
                    item["ack"] = json!(now());
                    item["owner"] = json!(note);
                } else if v["action"] == "close"
                    && item["ack"].is_number()
                    && (item["restored"].is_number()
                        || item["retired"].is_number() && v["mapping_reviewed"] == true)
                    && item["closed"].is_null()
                    && !note.is_empty()
                {
                    self.changed.insert(item["id"].as_u64().unwrap());
                    item["closed"] = json!(now());
                    item["note"] = json!(note);
                    item["closed_by"] = v["_actor"].clone();
                    // Keep all unresolved events, regardless of the history limit.
                    let mut closed = 0;
                    self.items.retain(|e| {
                        if e["closed"].is_null() {
                            return true;
                        }
                        closed += 1;
                        if closed > 64 {
                            self.changed.insert(e["id"].as_u64().unwrap());
                        }
                        closed <= 64
                    });
                } else {
                    return Err("请刷新事件。关闭前须接手、恢复并填写处置记录".into());
                }
            }
            _ => return Err("未知报警操作".into()),
        }
        self.dirty = true;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trial_keeps_real_log_and_excludes_old_frames() {
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = crate::collect::State::new(&d, Arc::new(std::sync::atomic::AtomicU8::new(0)));
        s.set(true);
        s.alarms
            .command(&d, &json!({"action":"rule","point":0,"high":90,"clear":80}))
            .unwrap();
        s.accept(1, Ok(vec![Some(105.); 5]), 1);
        s.set(false);
        s.set(true);
        for n in [Some(80.), Some(82.), None, Some(76.), Some(75.), Some(81.)] {
            s.accept(3, Ok(vec![n; 5]), 1);
        }
        let trial = preview(&d, &s, &json!({"point":0,"high":80,"clear":75})).unwrap();
        assert_eq!(trial["count"], 6);
        assert_eq!(trial["proposal"]["raised"], 2);
        assert_eq!(trial["proposal"]["cleared"], 1);
        assert_eq!(trial["proposal"]["invalid"], 1);
        assert_eq!(trial["applied"]["raised"], 0);
        assert!(s.alarms.items.is_empty());
        assert_eq!(s.alarms.rule["high"], 90.);
    }
    #[test]
    fn no_false_recovery() {
        let mut log = Log::default();
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        for _ in 0..8 {
            log.observe(&d, "offline", "中断", &Value::Null)
        }
        assert_eq!(log.items.len(), 1);
        log.command(&d, &json!({"action":"ack","id":1,"note":"林工"}))
            .unwrap();
        log.observe(&d, "stopped", "", &Value::Null);
        let close = json!({"action":"close","id":1,"note":"恢复"});
        assert!(log.command(&d, &close).is_err());
        for seq in 1..=3 {
            log.observe(
                &d,
                "online",
                "",
                &json!({"epoch":1,"seq":seq,"values":[1,2,3,4,1]}),
            );
        }
        log.command(&d, &close).unwrap();
        log.observe(&d, "offline", "", &Value::Null);
        assert_eq!(log.items.len(), 2)
    }
    #[test]
    fn hysteresis_and_gaps() {
        let mut log = Log::default();
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        log.command(&d, &json!({"action":"rule","point":0,"high":60,"clear":58}))
            .unwrap();
        for x in [61, 62, 59] {
            log.observe(&d, "online", "", &json!({"values":[x]}))
        }
        assert_eq!(log.items.len(), 1);
        log.observe(&d, "offline", "", &Value::Null);
        assert!(log.items[1]["restored"].is_null());
        for seq in 1..=3 {
            log.observe(
                &d,
                "online",
                "",
                &json!({"epoch":1,"seq":seq,"values":[58]}),
            );
        }
        assert!(log.items.iter().all(|e| e["restored"].is_number()));
        log.command(&d, &json!({"action":"rule","point":1,"high":50,"clear":48}))
            .unwrap();
        assert_eq!(log.items[1]["rule"]["point"], 0);
        assert_eq!(log.items[1]["rule"]["high"], 60.0);
        assert!(log.items[0].get("rule").is_none());
    }
    #[test]
    fn repeated_reads_partial_and_new_generation_do_not_clear() {
        let mut log = Log::default();
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        log.observe(&d, "offline", "断开", &Value::Null);
        let tick = |l: &mut Log, epoch: u64, n: u64| {
            l.observe(
                &d,
                "online",
                "",
                &json!({"epoch":epoch,"seq":n,"values":[1,2,3,4,1]}),
            )
        };
        for _ in 0..6 {
            tick(&mut log, 1, 2)
        }
        assert_eq!(log.verified(), 1);
        tick(&mut log, 1, 3);
        log.observe(
            &d,
            "partial",
            "",
            &json!({"epoch":1,"seq":4,"values":[1,2,3,4,null]}),
        );
        tick(&mut log, 1, 5);
        tick(&mut log, 1, 6);
        tick(&mut log, 3, 7);
        tick(&mut log, 3, 9);
        tick(&mut log, 3, 10);
        assert_eq!(log.items.len(), 2);
        assert!(log.items.iter().all(|e| e["restored"].is_null()));
        tick(&mut log, 3, 11);
        assert!(log.items.iter().all(|e| e["restored"].is_number()));
    }
    #[test]
    fn reload_owner_rule_and_scope_without_reusing_streak() {
        let path =
            std::env::temp_dir().join(format!("ob-alarm-{}-{}.redb", std::process::id(), now()));
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        {
            let db = Arc::new(crate::archive::open_db(&path).unwrap());
            let tx = db.begin_write().unwrap();
            disk::schema(&tx).unwrap();
            tx.commit().unwrap();
            let mut log = Log::load(db, &d).unwrap();
            log.command(&d, &json!({"action":"rule","point":1,"high":70,"clear":65}))
                .unwrap();
            log.observe(&d, "stale", "", &Value::Null);
            assert!(log.command(&d, &json!({"action":"ack","id":1})).is_err());
            log.command(&d, &json!({"action":"ack","id":1,"note":"一班"}))
                .unwrap();
            log.observe(
                &d,
                "online",
                "",
                &json!({"epoch":1,"seq":4,"values":[1,2,3,4,1]}),
            );
            log.flush();
            assert!(!log.issue);
        }
        {
            let db = Arc::new(crate::archive::open_db(&path).unwrap());
            let d2 = Device::parse(&crate::bus::demo_config(7030), true).unwrap();
            let mut log = Log::load(db.clone(), &d2).unwrap();
            assert_eq!(log.verified(), 0);
            assert_eq!(log.items[0]["owner"], "一班");
            assert_eq!(log.rule["point"], 1);
            assert!(log
                .command(&d2, &json!({"action":"ack","id":1,"note":"二班"}))
                .is_err());
            let other = Device::parse(&crate::bus::demo_config(7030), false).unwrap();
            assert!(Log::load(db, &other).unwrap().items.is_empty());
        }
        std::fs::remove_file(path).unwrap();
    }
}
