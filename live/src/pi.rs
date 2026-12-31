//! Restricted PI Web API client. Paths and WebIds always come from the
//! approved project. We never follow Links/redirects or write PI data.
use crate::{
    acquire::Sample,
    bus::R,
    field::{Plan, Tag},
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};

pub struct Client {
    web: crate::web_source::Client,
    // All groups and user-initiated lookups share this rolling limit.
    reads: Mutex<VecDeque<Instant>>,
    history: Mutex<()>,
}
impl Client {
    pub fn new() -> Self {
        Self {
            web: Default::default(),
            reads: Mutex::new(VecDeque::new()),
            history: Mutex::new(()),
        }
    }
    fn reserve(&self, cap: u32) -> Option<Duration> {
        let mut q = self.reads.lock().unwrap();
        while q
            .front()
            .is_some_and(|t| t.elapsed() >= Duration::from_secs(1))
        {
            q.pop_front();
        }
        if q.len() >= cap as usize {
            return Some(Duration::from_secs(1).saturating_sub(q.front()?.elapsed()));
        }
        q.push_back(Instant::now());
        None
    }
    pub fn current(&self, p: &Plan, live: impl Fn() -> bool) -> R<(Vec<Sample>, String)> {
        let mut rows = Vec::with_capacity(p.group.points.len());
        let mut note = String::new();
        let mut success = false;
        let deadline = Instant::now() + Duration::from_millis(p.group.period_ms.clamp(5000, 12000));
        for t in &p.group.points {
            let result = loop {
                if !live() {
                    return Err("已暂停 PI 读取".into());
                }
                if Instant::now() >= deadline {
                    break Err("该组 PI 查询超过本组等待上限，请拆分采集组".into());
                }
                if let Some(d) = self.reserve(p.source.max_reads_per_sec) {
                    std::thread::park_timeout(d.min(Duration::from_millis(250)));
                    continue;
                }
                break self
                    .web
                    .get(&p.source, &format!("/streams/{}/value", t.key), 65536);
            };
            match result {
                Ok(v) => {
                    success = true;
                    rows.push(decode(t, &v))
                }
                Err(e) => {
                    if note.is_empty() {
                        note = format!("{}，{}", t.id, e)
                    }
                    rows.push(Sample::bad("bad_source"))
                }
            }
        }
        if !success {
            return Err(note);
        }
        Ok((rows, note))
    }
    pub fn recorded(&self, p: &Plan, v: &Value) -> R<Value> {
        let _busy = self
            .history
            .try_lock()
            .map_err(|_| "此连接已有一个 PI 历史查询正在进行")?;
        let t = p
            .group
            .points
            .iter()
            .find(|t| v["tag_id"] == t.id)
            .ok_or("请选择已部署的 PI 测点")?;
        let from = v["from"].as_u64().ok_or("缺少起始时间")?;
        let to = v["to"].as_u64().ok_or("缺少结束时间")?;
        if from >= to || to > crate::collect::now() + 5000 || to - from > 86_400_000 {
            return Err("请选择过去的时间段，单次最多 24 小时".into());
        }
        let stamp = |n: u64| {
            DateTime::<Utc>::from_timestamp_millis(n as i64)
                .ok_or("时间格式不正确")
                .map(|ts| {
                    ts.to_rfc3339_opts(SecondsFormat::Millis, true)
                        .replace(':', "%3A")
                })
        };
        let path=format!("/streamsets/recorded?webId={}&startTime={}&endTime={}&boundaryType=Inside&maxCount=1000",t.key,stamp(from)?,stamp(to)?);
        if self.reserve(p.source.max_reads_per_sec).is_some() {
            return Err("当前 PI 请求预算已满，请稍后再试或为历史查询预留容量".into());
        }
        let outer = self.web.get(&p.source, &path, 1_048_576)?;
        let list = outer["Items"]
            .as_array()
            .filter(|a| a.len() == 1)
            .ok_or("PI 未返回唯一的已授权测点")?;
        let stream = &list[0];
        if stream["WebId"] != t.key || stream.get("Errors").is_some() {
            return Err("PI 返回了其他 WebId 或读取异常，已拒绝".into());
        }
        let items = stream["Items"]
            .as_array()
            .filter(|rows| rows.len() <= 1000)
            .ok_or("PI 历史列表缺失或超过 1000 条")?;
        let mut rows = vec![];
        let mut previous = 0;
        for item in items {
            let mut r = decode(t, item);
            if r.quality == "good"
                && r.value
                    .is_some_and(|n| t.min.is_some_and(|m| n < m) || t.max.is_some_and(|m| n > m))
            {
                r.reject("out_of_range")
            }
            if let Some(ms) = r.source {
                if ms < from || ms > to || ms < previous {
                    return Err("PI 历史时间越界或未按时间顺序返回，已停止比对".into());
                }
                previous = ms;
            }
            rows.push(json!({"source_ms":r.source,"timestamp":safe_text(&item["Timestamp"],48),"quality":r.quality,"raw":r.raw,"value":r.value,"unit":safe_text(&item["UnitsAbbreviation"],48)}))
        }
        Ok(
            json!({"read_only":true,"tag_id":t.id,"unit":t.unit,"name":safe_text(&stream["Name"],96),
            "path":safe_text(&stream["Path"],512),"from":from,"to":to,"rows":rows,
            "may_be_truncated":rows.len()==1000||outer["Links"]["Next"].is_string()||stream["Links"]["Next"].is_string()}),
        )
    }
}
fn safe_text(v: &Value, n: usize) -> String {
    v.as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(n)
        .collect()
}
fn decode(t: &Tag, v: &Value) -> Sample {
    let stamp = v["Timestamp"]
        .as_str()
        .and_then(|x| DateTime::parse_from_rfc3339(x).ok())
        .and_then(|x| u64::try_from(x.timestamp_millis()).ok())
        .filter(|x| *x > 0);
    let mut sample = Sample::number(t, v["Value"].clone(), stamp);
    if v.get("Errors").is_some() || v["Good"] != true {
        sample.reject("bad_source")
    } else if v["Questionable"] != false {
        sample.reject("uncertain")
    } else if v["Substituted"] != false {
        sample.reject("substituted")
    } else if stamp.is_none() {
        sample.reject("bad_time")
    } else if !(v["UnitsAbbreviation"] == t.unit || t.unit == "1" && v["UnitsAbbreviation"] == "") {
        sample.reject("bad_unit")
    }
    sample
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pi_quality_is_explicit_and_utc() {
        let t: Tag = serde_json::from_value(
            json!({"id":"x","name":"温度","unit":"°C","key":"A","type":"number"}),
        )
        .unwrap();
        let base = json!({"Good":true,"Questionable":false,"Substituted":false,"Timestamp":"2025-01-01T08:00:00.1234567+08:00","UnitsAbbreviation":"°C","Value":21.4});
        let x = decode(&t, &base);
        assert_eq!(x.value, Some(21.4));
        assert_eq!(x.source, Some(1735689600123));
        for (field, value, why) in [
            ("Good", json!(false), "bad_source"),
            ("Questionable", json!(true), "uncertain"),
            ("Substituted", json!(true), "substituted"),
            ("Errors", json!(["err"]), "bad_source"),
            ("Timestamp", json!("unknown"), "bad_time"),
            ("UnitsAbbreviation", json!("°F"), "bad_unit"),
            ("Value", json!({"Name":"Digital"}), "bad_type"),
        ] {
            let mut v = base.clone();
            v[field] = value;
            let bad = decode(&t, &v);
            assert_eq!(bad.quality, why);
            assert_eq!(bad.value, None)
        }
    }
}
