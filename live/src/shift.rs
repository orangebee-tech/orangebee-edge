//! A single cumulative output counter, with an explicit baseline per channel.
//! Bound to a collection generation. Never infer output from a communication fault.
use crate::{
    bus::{Device, R},
    collect::{now, State},
};
use serde_json::{json, Value};
use std::{collections::VecDeque, time::Instant};

const MAX_EXACT: u64 = (1u64 << 53) - 1;
fn counter(frame: &Value, point: usize) -> Option<u64> {
    let v = frame["values"][point].as_f64()?;
    (v >= 0. && v.fract() == 0. && v <= MAX_EXACT as f64).then_some(v as u64)
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Shift {
    label: String,
    point: usize,
    generation: u64,
    first_seq: u64,
    start: u64,
    #[serde(skip, default = "Instant::now")]
    clock: Instant,
    #[serde(default)]
    elapsed_ms: u64,
    #[serde(default)]
    paused: bool,
    #[serde(skip)]
    dirty: bool,
    #[serde(skip)]
    pub(crate) persist_error: bool,
    cycle: u64,
    target: u64,
    baseline: u64,
    last: u64,
    reset: bool,
    trace: VecDeque<(u64, Option<u64>)>,
}
impl Shift {
    pub fn matches(&self, v: &Value) -> bool {
        v["start"] == self.start
            && v["generation"] == self.generation
            && v["firstSeq"] == self.first_seq
            && v["label"] == self.label
    }
    pub fn start(s: &State, d: &Device, v: &Value) -> R<Self> {
        if s.shift.is_some() {
            return Err("本通道已有计划，请先导出交班摘要并结束原计划".into());
        }
        let label = v["label"]
            .as_str()
            .map(str::trim)
            .filter(|s| {
                !s.is_empty() && s.chars().count() <= 32 && !s.chars().any(char::is_control)
            })
            .ok_or("请填写 1 至 32 字的产线或批次名称")?;
        let point = v["point"]
            .as_u64()
            .filter(|&i| i < d.points.len() as u64)
            .ok_or("请选择计数测点")? as usize;
        let p = &d.points[point];
        if d.plan
            .as_ref()
            .is_some_and(|p| p.group.points[point].semantic != "counter")
        {
            return Err("请在点表内将已核实的来源标为累计计数器，再建立生产计划".into());
        }
        if p.kind == "bool"
            || ["计划", "目标", "不良", "报废", "缺陷", "返工", "不合格"]
                .iter()
                .any(|word| p.name.contains(word))
            || !matches!(p.unit.trim(), "件" | "台" | "个" | "套" | "pcs" | "PCS")
        {
            return Err("请选用单位为件、台、个、套或 pcs 的累计计数器".into());
        }
        let target = v["target"]
            .as_u64()
            .filter(|n| (1..=100_000_000).contains(n))
            .ok_or("目标应为 1 至 1 亿的整数")?;
        let cycle = v["cycle"]
            .as_u64()
            .filter(|n| (1..=86400).contains(n))
            .ok_or("计划节拍应为 1 至 86400 整秒")?;
        if v["confirmed"] != true
            || v["generation"] != s.generation
            || v["device"] != d.name
            || v["signal"] != p.name
            || !matches!(s.health(d), "online" | "partial")
        {
            return Err("请核对当前通道、测点及采集状态后重新确认".into());
        }
        let sample = s
            .samples
            .back()
            .filter(|r| r["epoch"] == s.generation)
            .ok_or("未收到本轮计数")?;
        let baseline = counter(sample, point).ok_or("当前计数无效，须为非负整数")?;
        Ok(Self {
            label: label.into(),
            point,
            generation: s.generation,
            first_seq: s.seq,
            start: now(),
            clock: Instant::now(),
            elapsed_ms: 0,
            paused: false,
            dirty: false,
            persist_error: false,
            cycle,
            target,
            baseline,
            last: baseline,
            reset: false,
            trace: VecDeque::from([(0, Some(0))]),
        })
    }
    pub fn observe(&mut self, row: &Value) {
        if !self.paused && row["epoch"] == self.generation {
            let value = counter(row, self.point);
            if let Some(n) = value {
                self.dirty |= n != self.last;
                self.reset |= n < self.last;
                self.last = n;
            }
            if self.trace.len() >= 120 {
                self.trace.pop_front();
            }
            let actual = value.filter(|_| !self.reset).map(|n| n - self.baseline);
            self.trace.push_back((self.elapsed(), actual));
        }
    }
    pub(crate) fn mark_reset(&mut self, point: usize) {
        if point == self.point {
            self.reset = true;
            self.dirty = true;
        }
    }
    fn elapsed(&self) -> u64 {
        self.elapsed_ms
            .saturating_add(self.clock.elapsed().as_millis() as u64)
    }
    pub(crate) fn restore(mut self, d: &Device) -> R<Self> {
        if self.cycle == 0
            || self.target == 0
            || self.point >= d.points.len()
            || self.last < self.baseline && !self.reset
            || self.trace.len() > 120
        {
            return Err("班次记录与采集配置不符，已阻止自动恢复".into());
        }
        self.paused = true;
        self.clock = Instant::now();
        self.elapsed_ms = now().saturating_sub(self.start);
        if self.trace.len() >= 120 {
            self.trace.pop_front();
        }
        self.trace.push_back((self.elapsed_ms, None));
        Ok(self)
    }
    pub(crate) fn checkpoint(&self) -> bool {
        self.dirty || self.persist_error
    }
    pub(crate) fn saved(&mut self, prior: &Self, ok: bool) {
        if self.start == prior.start {
            self.persist_error = !ok;
            if ok && self.last == prior.last && self.reset == prior.reset {
                self.dirty = false
            }
        }
    }
    fn resume(&self, s: &State, d: &Device, v: &Value) -> R<Self> {
        if !(self.paused || self.generation != s.generation)
            || !self.matches(v)
            || v["confirmed"] != true
            || v["current_generation"] != s.generation
            || v["checkpoint"] != self.last
            || v["baseline"] != self.baseline
            || !matches!(s.health(d), "online" | "partial")
        {
            return Err("请刷新并核对当前轮次、上次计数与现场记录".into());
        }
        let row = s
            .samples
            .back()
            .filter(|r| r["epoch"] == s.generation)
            .ok_or("没有当前读数")?;
        let current = counter(row, self.point).ok_or("计数无效，不能恢复")?;
        if current < self.last || self.reset || self.start > now() {
            return Err("计数或本机时间有回退，请核对交班记录后重建基准".into());
        }
        let mut next = self.clone();
        next.paused = false;
        next.persist_error = false;
        next.generation = s.generation;
        next.first_seq = s.seq;
        if next.trace.len() >= 119 {
            next.trace.pop_front();
        }
        next.trace.push_back((next.elapsed(), None));
        next.observe(row);
        next.dirty = false;
        Ok(next)
    }
    pub fn report(&self, s: &State, d: &Device) -> Value {
        self.at(s, d, self.elapsed() / 1000)
    }
    fn at(&self, s: &State, d: &Device, seconds: u64) -> Value {
        let plan = (seconds / self.cycle).min(self.target);
        let frame = s.samples.back().filter(|r| r["epoch"] == self.generation);
        let pending = self.paused || s.generation != self.generation;
        let current = s
            .samples
            .back()
            .filter(|r| r["epoch"] == s.generation && matches!(s.health(d), "online" | "partial"))
            .and_then(|r| counter(r, self.point));
        let reason = if self.persist_error {
            "计数基准保存失败，请检查磁盘并导出交接记录"
        } else if self.reset
            || pending && current.is_some_and(|n| n < self.last)
            || now() < self.start
        {
            "计数出现回退，请核对清零或回绕并重建基准"
        } else if pending {
            "采集已重启，需对照班组台账确认累计计数未清零或回绕"
        } else if !matches!(s.health(d), "online" | "partial") {
            "计数源中断或过期，当前产量待核实"
        } else if frame.and_then(|f| counter(f, self.point)).is_none() {
            "当前计数无效，等待有效读数"
        } else {
            ""
        };
        let actual = reason.is_empty().then(|| self.last - self.baseline);
        let gap = actual.map(|a| plan.saturating_sub(a));
        let p = &d.points[self.point];
        let unit = &p.unit;
        let brief = match (actual, gap) {
            (Some(a), Some(n)) => {
                format!("同期计划 {plan} {unit}，实际 {a} {unit}，差额 {n} {unit}。")
            }
            _ => format!("同期计划 {plan} {unit}。{reason}，暂不计算差额。"),
        };
        json!({"label":self.label,"point":self.point,"generation":self.generation,
            "firstSeq":self.first_seq,"start":self.start,"seconds":seconds,"target":self.target,
            "pending":pending,"checkpoint":self.last,"current":current,
            "can_resume":pending&&!self.reset&&self.start<=now()&&current.is_some_and(|n|n>=self.last),
            "cycle":self.cycle,"baseline":self.baseline,"reading":actual.map(|_|self.last),
            "received":frame.and_then(|x|x["time"].as_u64()),"plan":plan,"actual":actual,"gap":gap,
            "unit":unit,"reason":reason,"brief":brief,"trace":self.trace})
    }
}
pub fn change(s: &mut State, d: &Device, v: &Value, site: Option<&crate::ops::Site>) -> R<Value> {
    let action = v["action"].as_str().unwrap_or("");
    let next = match action {
        "start" => Some(Shift::start(s, d, v)?),
        "resume" => Some(
            s.shift
                .as_ref()
                .ok_or("没有待复核的计划")?
                .resume(s, d, v)?,
        ),
        "end" if v["confirmed"] == true && s.shift.as_ref().is_some_and(|p| p.matches(v)) => None,
        _ => return Err("计划已变更或未确认，请刷新后重试".into()),
    };
    if let Some(db) = site {
        db.save_shift(d, next.as_ref(), action)?;
    }
    s.shift = next;
    Ok(json!({"ok":true}))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{atomic::AtomicU8, Arc};
    fn bench() -> (Device, State, Value) {
        let d = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = State::new(&d, Arc::new(AtomicU8::new(0)));
        s.set(true);
        s.accept(1, Ok(vec![Some(10.); 5]), 1);
        let v = json!({"cycle":10,"target":12,"label":"一线","point":3,"device":d.name,"signal":"累计件数","generation":1,"confirmed":true});
        (d, s, v)
    }
    #[test]
    fn capped_plan_missing_values_and_reset_between_requests() {
        let (d, mut s, v) = bench();
        s.shift = Some(Shift::start(&s, &d, &v).unwrap());
        let report = |s: &State| s.shift.as_ref().unwrap().at(s, &d, 160);
        s.accept(1, Ok(vec![Some(18.); 5]), 2);
        assert_eq!(report(&s)["actual"], 8);
        assert_eq!(report(&s)["gap"], 4);
        s.accept(1, Err("断流".into()), 1);
        assert!(report(&s)["actual"].is_null() && report(&s)["gap"].is_null());
        assert!(!report(&s)["brief"].as_str().unwrap().contains("实际"));
        s.accept(1, Ok(vec![Some(20.); 5]), 1);
        assert_eq!(report(&s)["actual"], 10);
        s.last_response = Some(Instant::now() - std::time::Duration::from_secs(7));
        assert!(report(&s)["actual"].is_null());
        s.accept(1, Ok(vec![Some(1.); 5]), 1);
        s.accept(1, Ok(vec![Some(70.); 5]), 1);
        assert!(report(&s)["actual"].is_null());
        s.set(false);
        s.set(true);
        s.accept(3, Ok(vec![Some(80.); 5]), 1);
        assert!(report(&s)["actual"].is_null());
    }
    #[test]
    fn only_confirmed_integer_counts() {
        let (d, mut s, v) = bench();
        for (key, val) in [
            ("generation", json!(2)),
            ("point", json!(0)),
            ("target", json!(-1)),
            ("cycle", json!(0)),
            ("signal", json!("其他")),
            ("confirmed", json!(false)),
        ] {
            let mut tmp = v.clone();
            tmp[key] = val;
            assert!(Shift::start(&s, &d, &tmp).is_err());
        }
        s.accept(1, Ok(vec![Some(0.2); 5]), 1);
        assert!(Shift::start(&s, &d, &v).is_err());
        s.accept(1, Ok(vec![None, Some(2.), None, Some(20.), None]), 1);
        let shift = Shift::start(&s, &d, &v).unwrap();
        assert_eq!(shift.at(&s, &d, 9)["plan"], 0);
        assert_eq!(shift.at(&s, &d, 12)["gap"], 1);
    }
}
