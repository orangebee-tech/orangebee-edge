//! Keep one full frame and 119 typed rows for the trend window. For older
//! diagnostics use the original immutable stream in the durable archive.
use serde_json::{json, Value};
use std::collections::VecDeque;
struct Trend {
    seq: u64,
    generation: u64,
    time: u64,
    us: u64,
    lag: Option<u64>,
    source: Option<u64>,
    values: Box<[f64]>,
}
impl Trend {
    fn take(row: &Value) -> Self {
        Self {
            seq: row["seq"].as_u64().unwrap_or(0),
            generation: row["epoch"].as_u64().unwrap_or(0),
            time: row["time"].as_u64().unwrap_or(0),
            us: row["us"].as_u64().unwrap_or(0),
            lag: row["lag_us"].as_u64(),
            source: row["sourceTime"].as_u64(),
            values: row["values"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|x| x.as_f64().unwrap_or(f64::NAN))
                .collect(),
        }
    }
    fn render(&self) -> Value {
        // A non-finite engineering value can never pass the decoder. The
        // private NaN sentinel serializes as JSON null, never as zero.
        let mut row = json!({"seq":self.seq,"epoch":self.generation,"time":self.time,"ms":self.us/1000,"us":self.us,"values":self.values});
        if let Some(l) = self.lag {
            row["lag_us"] = json!(l)
        }
        if let Some(t) = self.source {
            row["sourceTime"] = json!(t)
        }
        row
    }
}
#[derive(Default)]
pub struct Recent {
    tail: Option<Value>,
    older: VecDeque<Trend>,
}
impl Recent {
    pub fn push_back(&mut self, v: Value) {
        if let Some(prev) = self.tail.replace(v) {
            if self.older.len() >= 119 {
                self.older.pop_front();
            }
            self.older.push_back(Trend::take(&prev))
        }
    }
    pub fn back(&self) -> Option<&Value> {
        self.tail.as_ref()
    }
    pub fn back_mut(&mut self) -> Option<&mut Value> {
        self.tail.as_mut()
    }
    pub fn since(&self, after: u64) -> VecDeque<Value> {
        let mut out = self
            .older
            .iter()
            .filter(|s| s.seq > after)
            .map(Trend::render)
            .collect::<VecDeque<_>>();
        if let Some(last) = self
            .tail
            .as_ref()
            .filter(|v| v["seq"].as_u64().is_some_and(|n| n > after))
        {
            out.push_back(last.clone())
        }
        out
    }
    /// Evaluate a bounded window of this run without reconstructing JSON history.
    /// A gap is a non-increasing clock, a sequence gap, or a wait of more than
    /// one and a half requested periods. Incomplete reads are separate.
    pub fn continuity(&self, epoch: u64, period: u64, width: usize) -> Value {
        let Some(tail) = self.tail.as_ref().filter(|r| r["epoch"] == epoch) else {
            return json!({"count":0,"gaps":0,"invalid":0});
        };
        let limit = period.saturating_add(period / 2);
        let mut count = 1;
        let mut gaps = 0;
        let mut invalid = u32::from(
            !tail["values"]
                .as_array()
                .is_some_and(|v| v.len() == width && v.iter().all(Value::is_number)),
        );
        let mut newer = (
            tail["seq"].as_u64().unwrap_or(0),
            tail["time"].as_u64().unwrap_or(0),
        );
        for x in self
            .older
            .iter()
            .rev()
            .take_while(|x| x.generation == epoch)
            .take(59)
        {
            count += 1;
            if x.seq.checked_add(1) != Some(newer.0)
                || newer.1 <= x.time
                || newer.1 - x.time > limit
            {
                gaps += 1;
            }
            if x.values.len() != width || !x.values.iter().all(|v| v.is_finite()) {
                invalid += 1;
            }
            newer = (x.seq, x.time);
        }
        json!({"count":count,"gaps":gaps,"invalid":invalid})
    }
    pub fn latencies(&self, epoch: u64) -> (Vec<u64>, Vec<u64>) {
        let mut samples = Vec::with_capacity(self.older.len() + 1);
        let mut lag = Vec::with_capacity(self.older.len() + 1);
        for v in self.older.iter().filter(|v| v.generation == epoch) {
            samples.push(v.us);
            if let Some(l) = v.lag {
                lag.push(l)
            }
        }
        if let Some(x) = self.tail.as_ref().filter(|x| x["epoch"] == epoch) {
            if let Some(t) = x["us"].as_u64() {
                samples.push(t)
            }
            if let Some(l) = x["lag_us"].as_u64() {
                lag.push(l)
            }
        }
        (samples, lag)
    }
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.older.len() + self.tail.is_some() as usize
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stability_is_bounded_to_the_current_run_and_checks_gaps() {
        let mut r = Recent::default();
        assert_eq!(r.continuity(0, 1000, 1)["count"], 0);
        for (seq, time, value) in [
            (1, 1000, Some(0)),
            (2, 2000, None),
            (3, 3700, Some(2)),
            (4, 3500, Some(3)),
        ] {
            r.push_back(json!({"seq":seq,"epoch":2,"time":time,"values":[value]}));
        }
        assert_eq!(
            r.continuity(2, 1000, 1),
            json!({"count":4,"gaps":2,"invalid":1})
        );
        assert_eq!(r.continuity(3, 1000, 1)["count"], 0);
        for seq in 5..=65 {
            r.push_back(json!({"seq":seq,"epoch":3,"time":seq*1000,"values":[0]}));
        }
        assert_eq!(
            r.continuity(3, 1000, 1),
            json!({"count":60,"gaps":0,"invalid":0})
        );
        r.push_back(json!({"seq":67,"epoch":3,"time":66000,"values":[2]}));
        assert_eq!(r.continuity(3, 1000, 1)["gaps"], 1);
    }
    #[test]
    fn compact_preserves_precision_and_conditional_absence() {
        let mut s = Recent::default();
        let n = 1.0000000000000218_f64;
        s.push_back(json!({"seq":1,"epoch":2,"time":20,"us":120,"values":[n,null,0.],"sourceTime":16,"raw":[1,2,3]}));
        s.push_back(json!({"seq":2,"epoch":2,"time":30,"us":40,"values":[2,4,6],"raw":[7,8,9]}));
        let rows = s.since(0);
        assert_eq!(rows[0]["values"], json!([n, null, 0.]));
        assert_eq!(rows[0]["sourceTime"], 16);
        assert_eq!(rows[1]["raw"], json!([7, 8, 9]));
        assert_eq!(s.latencies(2).0, vec![120, 40]);
    }
}
