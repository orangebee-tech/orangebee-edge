//! Replay the last acquisition epoch in receive order. No clock or network access.
use serde_json::{json, Value};
use std::collections::VecDeque;

pub fn review(rows: &VecDeque<Value>, epoch: u64, period: u64) -> Value {
    let mut accepted = VecDeque::new();
    let mut last: Option<(u64, u64)> = None;
    let mut skipped = 0;
    for row in rows.iter().filter(|r| r["epoch"] == epoch) {
        let (Some(seq), Some(rx), Some(values)) = (
            row["seq"].as_u64(),
            row["time"].as_u64(),
            row["values"].as_array(),
        ) else {
            continue;
        };
        if last.is_some_and(|(s, _)| seq <= s) {
            skipped += 1;
            continue;
        }
        let src = row["sourceTime"].as_u64();
        let skew = src.is_some_and(|t| rx.abs_diff(t) > period * 3);
        let gap = last.is_some_and(|(s, t)| seq - s > 1 || rx < t || rx - t > period * 3 + 1400);
        let n = values.iter().filter(|v| v.is_number()).count();
        let state = if n == 0 {
            "empty"
        } else if n < values.len() {
            "partial"
        } else {
            "full"
        };
        accepted.push_back(
            json!({"seq":seq,"received":rx,"source":src,"us":row["us"],"skew":skew,"gap":gap,"state":state}),
        );
        if accepted.len() > 60 {
            accepted.pop_front();
        }
        last = Some((seq, rx));
    }
    // Full responses only. Timeouts and partial frames remain visible as issues.
    let mut times: Vec<_> = accepted
        .iter()
        .filter(|r| r["state"] == "full")
        .filter_map(|r| r["us"].as_u64())
        .collect();
    times.sort_unstable();
    let p95 = if times.is_empty() {
        None
    } else {
        Some(times[(95 * times.len()).div_ceil(100) - 1])
    };
    let mut broken = false;
    let mut recoveries = 0;
    let mut issues = 0;
    for r in &accepted {
        if r["gap"] == true || r["state"] != "full" || r["skew"] == true {
            broken = true;
            issues += 1;
        }
        if broken && r["state"] == "full" && r["skew"] == false {
            recoveries += 1;
            broken = false
        }
    }
    json!({"p95Us":p95,"timed":times.len(),"frames":accepted,"issues":issues,"recoveries":recoveries,"skipped":skipped})
}
#[cfg(test)]
mod tests {
    use super::*;
    fn frame(seq: u64, time: u64, value: Value) -> Value {
        json!({"epoch":1,"time":time,"seq":seq,"values":[value]})
    }
    #[test]
    fn duplicate_and_reordered_dont_refresh_time() {
        let v = VecDeque::from([
            frame(3, 1000, json!(1)),
            frame(3, 4000, json!(0)),
            frame(1, 5000, json!(4)),
            frame(4, 6000, json!(1)),
        ]);
        let a = review(&v, 1, 1000);
        assert_eq!(a, review(&v, 1, 1000));
        assert_eq!(a["skipped"], 2);
        assert_eq!(a["frames"][1]["gap"], true);
        assert_eq!(a["frames"][0]["source"], Value::Null);
        assert_eq!(review(&v, 2, 1000)["frames"], json!([]));
    }
    #[test]
    fn source_clock_separate_and_reconnect() {
        let mut f = frame(1, 5000, json!(1));
        f["sourceTime"] = json!(100);
        let mut partial = frame(3, 7000, json!(5));
        partial["values"] = json!([null, 5]);
        let v = VecDeque::from([
            f,
            frame(2, 6000, Value::Null),
            partial,
            frame(4, 8000, json!(2)),
        ]);
        let a = review(&v, 1, 1000);
        assert_eq!(a["frames"][0]["skew"], true);
        assert_eq!(a["frames"][0]["received"], 5000);
        assert_eq!(a["frames"][1]["state"], "empty");
        assert_eq!(a["frames"][2]["state"], "partial");
        assert_eq!(a["issues"], 3);
        assert_eq!(a["recoveries"], 1);
    }
    #[test]
    fn nearest_rank_includes_zero_and_rejects_invalid_reads() {
        let mut v: VecDeque<_> = (0..20)
            .rev()
            .map(|n| {
                let mut row = frame(20 - n, (20 - n) * 1000, json!(1));
                row["us"] = json!(n);
                row
            })
            .collect();
        let mut invalid = frame(21, 21000, Value::Null);
        invalid["us"] = json!(5000000);
        v.push_back(invalid);
        let a = review(&v, 1, 1000);
        assert_eq!(a["p95Us"], 18);
        assert_eq!(a["timed"], 20);
        assert_eq!(a["issues"], 1);
        assert!(review(&v, 2, 1000)["p95Us"].is_null());
    }
    #[test]
    fn bounded_window() {
        let v = (1..=100).map(|i| frame(i, i * 1000, json!(1))).collect();
        let a = review(&v, 1, 1000);
        assert_eq!(a["frames"][0]["seq"], 41);
        assert_eq!(a["issues"], 0);
    }
}
