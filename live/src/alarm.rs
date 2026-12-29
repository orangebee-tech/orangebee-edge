//! Per-channel incidents are evaluated by the collector even with no browser open.
use crate::bus::{Device, R};
use crate::collect::now;
use serde_json::{json, Value};
use std::collections::VecDeque;
#[derive(Default)]
pub struct Log {
    seq: u64,
    pub items: VecDeque<Value>,
    pub rule: Value,
}
impl Log {
    fn condition(&mut self, kind: &str, on: bool, detail: &str, sample: &Value) {
        let current = self
            .items
            .iter_mut()
            .find(|e| e["kind"] == kind && e["restored"].is_null());
        if let Some(e) = current {
            if !on {
                e["restored"] = json!(now())
            }
        } else if on {
            self.seq += 1;
            if self.items.len() >= 64 {
                let drop_at = self
                    .items
                    .iter()
                    .rposition(|e| e["closed"].is_number())
                    .or_else(|| self.items.iter().rposition(|e| e["restored"].is_number()));
                if let Some(i) = drop_at {
                    self.items.remove(i);
                }
            }
            self.items.push_front(json!({"id":self.seq,"kind":kind,"time":now(),"detail":detail,"sample":sample,"ack":null,"closed":null,"restored":null}))
        }
    }
    pub fn observe(&mut self, d: &Device, status: &str, error: &str, sample: &Value) {
        match status {
            "stale" | "offline" => {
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
            "online" | "partial" => self.condition("通信中断", false, "", sample),
            _ => return,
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
        } else {
            self.condition("测点无效", false, "", sample)
        }
        if let Some(i) = self.rule["point"].as_u64() {
            let i = i as usize;
            if let Some(v) = values[i].as_f64() {
                let (limit, back) = (
                    self.rule["high"].as_f64().unwrap(),
                    self.rule["clear"].as_f64().unwrap(),
                );
                if v > limit {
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
                } else if v <= back {
                    self.condition("超过上限", false, "", sample)
                }
            }
        }
    }
    pub fn command(&mut self, d: &Device, v: &Value) -> R<()> {
        match v["action"].as_str() {
            Some("rule") => {
                if self
                    .items
                    .iter()
                    .any(|e| e["kind"] == "超过上限" && e["restored"].is_null())
                {
                    return Err("上限报警仍在持续，恢复后再改规则".into());
                }
                if v["remove"] == true {
                    self.rule = Value::Null;
                    return Ok(());
                }
                let i = v["point"]
                    .as_u64()
                    .filter(|i| (*i as usize) < d.points.len())
                    .ok_or("请选择测点")?;
                let high = v["high"].as_f64().ok_or("请输入上限")?;
                let clear = v["clear"]
                    .as_f64()
                    .filter(|c| *c <= high)
                    .ok_or("恢复值不能超过上限")?;
                self.rule = json!({"point":i,"high":high,"clear":clear});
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
                    item["ack"] = json!(now());
                    item["owner"] = json!(note);
                } else if v["action"] == "close"
                    && item["ack"].is_number()
                    && item["restored"].is_number()
                    && item["closed"].is_null()
                    && !note.is_empty()
                {
                    item["closed"] = json!(now());
                    item["note"] = json!(note);
                } else {
                    return Err("关闭前须确认、恢复并填写处置记录".into());
                }
            }
            _ => return Err("未知报警操作".into()),
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_false_recovery() {
        let mut log = Log::default();
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        for _ in 0..8 {
            log.observe(&d, "offline", "中断", &Value::Null)
        }
        assert_eq!(log.items.len(), 1);
        log.command(&d, &json!({"action":"ack","id":1})).unwrap();
        log.observe(&d, "stopped", "", &Value::Null);
        let close = json!({"action":"close","id":1,"note":"恢复"});
        assert!(log.command(&d, &close).is_err());
        log.observe(&d, "online", "", &json!({"values":[1,2,3,4,1]}));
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
        log.observe(&d, "online", "", &json!({"values":[58]}));
        assert!(log.items.iter().all(|e| e["restored"].is_number()));
    }
}
