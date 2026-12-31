//! A witness always signs a fixed sample, never whatever happened to arrive
//! when the operator clicked Save. References are operator-supplied, not inferred.
use crate::{
    archive::{self, Result as DbResult},
    bus::R,
    collect::now,
    ops::Site,
    App,
};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
};
const PROOFS: TableDefinition<u64, &[u8]> = TableDefinition::new("acceptance_v1");
#[derive(Default)]
pub struct Freezes(Mutex<BTreeMap<String, Value>>);
fn fixed(s: &Value, k: &str, max: usize) -> R<String> {
    s[k].as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty() && t.chars().count() <= max && !t.chars().any(char::is_control))
        .map(str::to_owned)
        .ok_or_else(|| format!("请填写 {k}，不超过 {max} 个字"))
}
fn visit(db: &Database, hash: &str, mut f: impl FnMut(u64, Value) -> bool) -> DbResult<()> {
    let tx = db.begin_read()?;
    let table = match tx.open_table(PROOFS) {
        Ok(t) => t,
        Err(redb::TableError::TableDoesNotExist(_)) => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    for entry in table.iter()?.rev() {
        let (id, bytes) = entry?;
        let row: Value = serde_json::from_slice(bytes.value())?;
        if row["digest"] == hash && !f(id.value(), row) {
            break;
        }
    }
    Ok(())
}
fn previous(db: &Database, hash: &str, row: &Value) -> DbResult<Option<Value>> {
    let mut prior = None;
    visit(db, hash, |_, a| {
        if a["group"] == row["group"]
            && a["tag"] == row["tag"]
            && a["session"] == row["session"]
            && a["epoch"] == row["epoch"]
            && a["verified"] == true
            && a["value"].is_number()
            && a["seq"].as_u64() < row["seq"].as_u64()
        {
            prior = Some(a);
            return false;
        }
        true
    })?;
    Ok(prior)
}
#[derive(Default)]
struct Summary {
    last: Option<bool>,
    normal: Option<bool>,
    change: Option<bool>,
}
pub fn report(app: &App, site: &Site, v: &Value) -> R<Value> {
    let mut readings: BTreeMap<(String, String), Summary> = BTreeMap::new();
    let mut failures = BTreeSet::new();
    let take = v["take"].as_u64().unwrap_or(100).clamp(1, 250) as usize;
    let before = v["before"].as_u64().unwrap_or(u64::MAX);
    let mut ceiling = v["watermark"].as_u64().unwrap_or(u64::MAX);
    let mut records = vec![];
    let mut total = 0;
    let mut more = false;
    if !v["digest"].is_null() && v["digest"] != site.digest {
        return Err("工程已变更，请重新读取对照记录".into());
    }
    visit(&site.db, &site.digest, |id, item| {
        if ceiling == u64::MAX {
            ceiling = id
        }
        if id > ceiling {
            return true;
        }
        total += 1;
        let g = item["group"].as_str().unwrap_or("").to_owned();
        if item["kind"] == "failure" {
            failures.insert(g);
        } else {
            let key = (g, item["tag"].as_str().unwrap_or("").to_owned());
            let state = readings.entry(key).or_default();
            let ok = item["verified"] == true;
            state.last.get_or_insert(ok);
            if item["kind"] == "change" {
                state.change.get_or_insert(ok);
            } else {
                state.normal.get_or_insert(ok);
            }
        }
        if id < before {
            if records.len() < take {
                records.push(item)
            } else {
                more = true
            }
        }
        true
    })
    .map_err(|_| "对照记录读取失败")?;
    let mut pending = vec![];
    let mut summary = BTreeMap::new();
    let mut passed = 0;
    let mut required = 0;
    for c in app.channels.lock().unwrap().iter() {
        let Some(p) = &c.dev.plan else { continue };
        let group = &p.group.id;
        let at = pending.len();
        let mut missing = Vec::new();
        for (i, t) in p.group.points.iter().enumerate() {
            let state = readings.get(&(group.clone(), t.id.clone()));
            let n = pending.len();
            required += 1;
            if !state.is_some_and(|s| s.normal == Some(true) && s.last == Some(true)) {
                pending.push(format!(
                    "{group} / {} 缺少通过的正常读数对照或最近一次超差",
                    t.name
                ))
            }
            if (t.kind == "bool" || t.semantic == "state")
                && !state.is_some_and(|s| s.change == Some(true))
            {
                pending.push(format!("{group} / {} 未验证状态变化", t.name))
            }
            if pending.len() == n {
                passed += 1
            } else {
                missing.push(i)
            }
        }
        if !failures.contains(group) {
            pending.push(format!("{group} 未留存失败样本"))
        }
        summary.insert(group.clone(),json!({"missing":missing,"failure_observed":failures.contains(group),"issues":pending.len()-at}));
    }
    let next = records.last().and_then(|r| r["id"].as_u64()).unwrap_or(0);
    Ok(
        json!({"digest":site.digest,"project_id":site.project["project_id"],"revision":site.project["revision"],"demo":site.demo,"records":records,
        "total":total,"watermark":if total==0{0}else{ceiling},"more":more,"before":next,"groups":summary,"passed":passed,"required":required,"pending":pending,"as_of":now()}),
    )
}
fn persist(db: &Database, mut row: Value) -> DbResult<Value> {
    let tx = db.begin_write()?;
    {
        let mut t = tx.open_table(PROOFS)?;
        let n = t.last()?.map(|p| p.0.value()).unwrap_or(0) + 1;
        row["id"] = json!(n);
        t.insert(n, serde_json::to_vec(&row)?.as_slice())?;
        // Acceptance evidence is a project record, separate from the short
        // retention horizon of sampled telemetry. Do not evict active evidence.
    }
    tx.commit()?;
    Ok(row)
}
pub fn dispatch(app: &App, site: &Site, url: &str, v: &Value) -> R<Value> {
    if url == "/project/evidence" {
        return report(app, site, v);
    }
    if v["session"] != site.session || v["previous"] != site.digest {
        return Err("会话或工程已经切换，请重新锁定采样".into());
    }
    if url == "/project/freeze" {
        let list = app.channels.lock().unwrap();
        let c = v["channel"]
            .as_u64()
            .and_then(|i| list.get(i as usize))
            .ok_or("请选择采集组")?;
        let p = c
            .dev
            .plan
            .as_ref()
            .ok_or("请先导入带有稳定 ID 的 v2 工程")?;
        if v["fingerprint"] != p.key {
            return Err("来源已改变，请重新选择".into());
        }
        let i = v["point"]
            .as_u64()
            .filter(|i| (*i as usize) < p.group.points.len())
            .ok_or("请选择测点")? as usize;
        let tag = &p.group.points[i];
        let s = c.state.lock().unwrap();
        let frame = s
            .samples
            .back()
            .filter(|r| r["epoch"] == s.generation && s.running)
            .ok_or("当前没有本轮采样，请先启动此组")?;
        let stale = s.health(&c.dev) == "stale";
        let mut row = json!({"project":p.project,"revision":p.revision,"group":p.group.id,"asset":p.asset.id,"source":p.source.id,"digest":site.digest,"session":site.session,"fingerprint":p.key,"demo":site.demo,
            "tag":tag.id,"name":tag.name,"unit":tag.unit,"type":tag.kind,"offset":tag.offset,"key":tag.key,"scale":tag.scale,"bias":tag.bias,"order":tag.order,
            "seq":frame["seq"],"epoch":s.generation,"received_ms":frame["received_ms"][i],"source_ms":frame["source_ms"][i],
            "captured":now(),"raw":frame["raw"][i],"parsed":crate::acquire::parsed(&s.wires,frame,i),"exchange":crate::acquire::trace(&s.wires,i),"status":frame["status_code"][i],"quality":frame["quality"][i],"value":frame["values"][i]});
        row["locked_by"] = v["_actor"].clone();
        if stale {
            row["quality"] = json!("expired");
            row["value"] = Value::Null
        }
        drop(s);
        drop(list);
        let id = archive::hash(&serde_json::to_vec(&row).unwrap());
        row["freeze"] = json!(id);
        let mut pending = site.freezes.0.lock().unwrap();
        pending.retain(|_, r| now().saturating_sub(r["captured"].as_u64().unwrap_or(0)) < 900000);
        if pending.len() >= 96 {
            if let Some(k) = pending
                .iter()
                .min_by_key(|(_, r)| r["captured"].as_u64())
                .map(|(k, _)| k.clone())
            {
                pending.remove(&k);
            }
        }
        pending.insert(id, row.clone());
        return Ok(row);
    }
    if url != "/project/witness" || v["confirmed"] != true {
        return Err("请核实参照值、单位和见证人".into());
    }
    let who = fixed(v, "witness", 48)?;
    let origin = fixed(v, "reference", 96)?;
    let id = fixed(v, "freeze", 64)?;
    let mut pending = site.freezes.0.lock().unwrap();
    let mut row = pending
        .get(&id)
        .cloned()
        .ok_or("样本已提交或不存在，请重新锁定")?;
    if row["locked_by"] != v["_actor"] {
        return Err("该样本由其他账户锁定，请重新取样".into());
    }
    if now().abs_diff(row["captured"].as_u64().unwrap_or(0)) > 900000 {
        return Err("锁定样本已超 15 分钟，请重新核对".into());
    }
    let kind = v["kind"].as_str().unwrap_or("");
    match kind {
        "failure" => {
            if row["quality"] == "good" || row["value"].is_number() {
                return Err("当前是有效样本，不能登记为失败".into());
            }
            row["verified"] = json!(true)
        }
        "normal" | "change" => {
            if row["quality"] != "good" || !row["value"].is_number() {
                return Err("无效点只能保存为失败样本".into());
            }
            if row["unit"] != v["unit"] {
                return Err("参照单位与测点不一致，不能直接比较".into());
            }
            let expected = v["expected"]
                .as_f64()
                .filter(|n| n.is_finite())
                .ok_or("需要独立参照读数")?;
            let tolerance = v["tolerance"]
                .as_f64()
                .filter(|n| n.is_finite() && *n >= 0.)
                .ok_or("允许偏差必须为非负数")?;
            if row["type"] == "bool" && (!(expected == 0. || expected == 1.) || tolerance != 0.) {
                return Err("开关量请用 0 或 1 对照，偏差为零".into());
            }
            let delta = row["value"].as_f64().unwrap() - expected;
            if !delta.is_finite() {
                return Err("偏差超出数值范围".into());
            }
            if kind == "change" {
                let previous = previous(&site.db, &site.digest, &row)
                    .map_err(|_| "无法读取前次样本")?
                    .ok_or("需先在同一采集轮次留存对照通过的前一状态")?;
                if previous["value"] == row["value"]
                    || previous["expected"].as_f64() == Some(expected)
                {
                    return Err("当前读数或参照值与前次相同，不能证明状态变化".into());
                }
                row["previous_id"] = previous["id"].clone();
            }
            row["expected"] = json!(expected);
            row["tolerance"] = json!(tolerance);
            row["difference"] = json!(delta);
            row["verified"] = json!(delta.abs() <= tolerance)
        }
        _ => return Err("请选择正常、变化或失败样本".into()),
    }
    row["witness"] = json!(who);
    row["reference"] = json!(origin);
    row["submitted"] = json!(now());
    row["kind"] = json!(kind);
    let record = persist(&site.db, row).map_err(|_| "无法写入对照记录，请检查磁盘")?;
    pending.remove(&id);
    drop(pending);
    // Only project a committed comparison. Late forms remain in the audit
    // trail, but cannot verify a later run or replace a newer observation.
    if record["kind"] != "failure" && record["session"] == site.session {
        let channels = app.channels.lock().unwrap();
        for channel in channels.iter() {
            let Some(p) = &channel.dev.plan else { continue };
            if record["fingerprint"] != p.key || record["group"] != p.group.id {
                continue;
            }
            let Some(index) = p.group.points.iter().position(|t| record["tag"] == t.id) else {
                continue;
            };
            let mut state = channel.state.lock().unwrap();
            if state.running && record["epoch"] == state.generation {
                let old_seq = state
                    .checks
                    .get(&index)
                    .and_then(|x| x["seq"].as_u64())
                    .unwrap_or(0);
                if record["seq"].as_u64().is_some_and(|seq| seq >= old_seq) {
                    state.checks.insert(index,json!({"seq":record["seq"],"at":record["received_ms"].as_u64().or_else(||record["captured"].as_u64()),
                      "verified":record["verified"],"value":record["value"],"reference":record["expected"],
                      "tolerance":record["tolerance"],"difference":record["difference"]}));
                }
            }
            break;
        }
    }
    Ok(json!({"ok":true,"record":record}))
}
