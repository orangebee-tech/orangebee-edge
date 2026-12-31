//! Replay the last acquisition epoch in receive order. No clock or network access.
use serde_json::{json, Value};
use std::collections::VecDeque;

#[derive(serde::Serialize)]
struct Stamp {
    epoch: u64,
    seq: u64,
    received: u64,
    source: Option<u64>,
}

// Keep only the newest intra-run gap. Normal frames carry no extra payload.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ReceiveGap {
    previous_seq: u64,
    seq: u64,
    previous_received: u64,
    received: u64,
    missing_count: u64,
    interval_ms: Option<u64>,
    limit_ms: u64,
    clock_reversed: bool,
    over_limit: bool,
}

pub fn review(rows: &VecDeque<Value>, epoch: u64, period: u64) -> Value {
    let mut accepted = VecDeque::new();
    let mut last: Option<(u64, u64)> = None;
    let mut last_source = None;
    let mut previous: Option<Stamp> = None;
    let mut first = None;
    let mut skipped = 0;
    let limit_ms = period.saturating_mul(3).saturating_add(1400);
    let mut last_gap = None;
    for row in rows {
        let Some(run) = row["epoch"].as_u64() else {
            continue;
        };
        if run > epoch || (run < epoch && last.is_some()) {
            continue;
        }
        let (Some(seq), Some(rx), Some(values)) = (
            row["seq"].as_u64(),
            row["time"].as_u64(),
            row["values"].as_array(),
        ) else {
            continue;
        };
        // Stop and start both advance generation. Compare observed epochs, not epoch - 1.
        let stamp = || Stamp {
            epoch: run,
            seq,
            received: rx,
            source: row["sourceTime"].as_u64(),
        };
        if run < epoch {
            if previous
                .as_ref()
                .is_none_or(|p| (run, seq) > (p.epoch, p.seq))
            {
                previous = Some(stamp());
            }
            continue;
        }
        if last.is_none() {
            first = Some(stamp());
        }
        if last.is_some_and(|(s, _)| seq <= s) {
            skipped += 1;
            continue;
        }
        let src = row["sourceTime"].as_u64();
        let source_reversed = src.zip(last_source).is_some_and(|(now, prev)| now < prev);
        last_source = src.or(last_source);
        let skew =
            source_reversed || src.is_some_and(|t| rx.abs_diff(t) > period.saturating_mul(3));
        let mut gap = false;
        if let Some((previous_seq, previous_received)) = last {
            // Sequence numbers are strictly increasing after the guard above.
            let missing_count = seq - previous_seq - 1;
            let interval_ms = rx.checked_sub(previous_received);
            let over_limit = interval_ms.is_some_and(|ms| ms > limit_ms);
            gap = missing_count > 0 || interval_ms.is_none() || over_limit;
            if gap {
                last_gap = Some(ReceiveGap {
                    previous_seq,
                    seq,
                    previous_received,
                    received: rx,
                    missing_count,
                    interval_ms,
                    limit_ms,
                    clock_reversed: interval_ms.is_none(),
                    over_limit,
                });
            }
        }
        let n = values.iter().filter(|v| v.is_number()).count();
        let state = if n == 0 {
            "empty"
        } else if n < values.len() {
            "partial"
        } else {
            "full"
        };
        accepted.push_back(
            json!({"seq":seq,"received":rx,"source":src,"us":row["us"],"skew":skew,
                "sourceReversed":source_reversed,"gap":gap,"state":state}),
        );
        if accepted.len() > 60 {
            accepted.pop_front();
            first = None;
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
    // The preceding endpoint may have rolled off. Expire the evidence only
    // when the marked frame itself leaves the 60 accepted frames on screen.
    let window_start = accepted.front().and_then(|f| f["seq"].as_u64());
    let last_gap = last_gap.filter(|g| window_start.is_some_and(|seq| g.seq >= seq));
    let boundary = previous.zip(first).map(|(old, current)| {
        let interval = current.received.checked_sub(old.received);
        json!({"previous":old,"current":current,"intervalMs":interval,"clockReversed":interval.is_none()})
    });
    json!({"p95Us":p95,"timed":times.len(),"frames":accepted,"issues":issues,
        "recoveries":recoveries,"skipped":skipped,"boundary":boundary,"lastGap":last_gap})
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
    fn source_clock_rollback_is_distinct_from_receive_gap_and_epoch_changes() {
        let rows = VecDeque::from([
            json!({"epoch":1,"seq":1,"time":9000,"sourceTime":20000,"values":[1]}),
            json!({"epoch":3,"seq":1,"time":10000,"sourceTime":10000,"values":[1]}),
            json!({"epoch":3,"seq":1,"time":10010,"sourceTime":40000,"values":[1]}),
            json!({"epoch":3,"seq":2,"time":11000,"values":[1]}),
            json!({"epoch":3,"seq":3,"time":12000,"sourceTime":9900,"values":[1]}),
            json!({"epoch":3,"seq":4,"time":13000,"sourceTime":13000,"values":[1]}),
        ]);
        let result = review(&rows, 3, 1000);
        let f = &result["frames"];
        assert_eq!(f[0]["skew"], false);
        assert!(f[1]["source"].is_null());
        assert_eq!(f[2]["sourceReversed"], true);
        assert_eq!(f[2]["skew"], true);
        assert_eq!(f[2]["gap"], false);
        assert_eq!(result["issues"], 1);
        assert_eq!(result["recoveries"], 1);
        assert_eq!(result["skipped"], 1);
        assert_eq!(result["boundary"]["intervalMs"], 1000);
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
    #[test]
    fn boundary_keeps_the_last_accepted_prior_sample_out_of_current_totals() {
        let mut prev = frame(9, 1000, json!(1));
        prev["sourceTime"] = json!(850);
        prev["us"] = json!(99999);
        let mut now = frame(1, 12000, json!(2));
        now["epoch"] = json!(3);
        now["us"] = json!(12);
        let rows = VecDeque::from([
            prev,
            frame(9, 2000, json!(0)),
            frame(7, 3000, json!(0)),
            json!({"epoch":1,"seq":10,"time":4000}),
            now,
        ]);
        let r = review(&rows, 3, 1000);
        assert_eq!(
            r["boundary"]["previous"],
            json!({
                "epoch":1, "seq":9, "received":1000, "source":850
            })
        );
        assert_eq!(
            r["boundary"]["current"],
            json!({
                "epoch":3, "seq":1, "received":12000, "source":null
            })
        );
        assert_eq!(r["boundary"]["intervalMs"], 11000);
        assert_eq!(r["boundary"]["clockReversed"], false);
        assert_eq!(r["frames"].as_array().unwrap().len(), 1);
        assert_eq!(r["frames"][0]["gap"], false);
        assert_eq!(r["timed"], 1);
        assert_eq!(r["p95Us"], 12);
        for field in ["issues", "recoveries", "skipped"] {
            assert_eq!(r[field], 0);
        }
        assert!(review(&rows, 2, 1000)["boundary"].is_null());
        assert!(review(&rows, 1, 1000)["boundary"].is_null());
    }
    #[test]
    fn boundary_uses_nearest_observed_epoch_and_expires_with_first_frame() {
        let mut rows = VecDeque::from([
            frame(99, 100, json!(1)),
            json!({"epoch":3,"seq":2,"time":3000,"values":[null]}),
        ]);
        for i in 1..=60 {
            rows.push_back(json!({"epoch":5,"seq":i,"time":i*1000,"values":[1]}));
        }
        let r = review(&rows, 5, 1000);
        assert_eq!(r["boundary"]["previous"]["epoch"], 3);
        assert_eq!(r["boundary"]["clockReversed"], true);
        assert!(r["boundary"]["intervalMs"].is_null());
        assert_eq!(r["recoveries"], 0);
        rows.push_back(json!({"epoch":5,"seq":61,"time":61000,"values":[1]}));
        let moved = review(&rows, 5, 1000);
        assert!(moved["boundary"].is_null());
        assert_eq!(moved["frames"][0]["seq"], 2);
    }

    #[test]
    fn last_gap_retains_both_causes_but_counts_one_issue() {
        let rows = VecDeque::from([
            frame(1, 1000, json!(1)),
            frame(4, 5401, json!(0)),
            frame(5, 6401, json!(1)),
        ]);
        let result = review(&rows, 1, 1000);
        assert_eq!(
            result["lastGap"],
            json!({
                "previousSeq":1, "seq":4, "previousReceived":1000, "received":5401,
                "missingCount":2, "intervalMs":4401, "limitMs":4400,
                "clockReversed":false, "overLimit":true
            })
        );
        assert_eq!(result["issues"], 1);
        assert_eq!(result["recoveries"], 1);
        assert_eq!(result["frames"][1]["gap"], true);
        assert_eq!(result["frames"][2]["gap"], false);
        assert_eq!(review(&rows, 1, 1000), result);
    }

    #[test]
    fn last_gap_uses_accepted_order_and_never_fabricates_a_negative_interval() {
        let mut rows = VecDeque::from([frame(2, 1000, json!(1)), frame(3, 5400, json!(1))]);
        let result = review(&rows, 1, 1000);
        assert_eq!(result["frames"][1]["gap"], false);
        assert_eq!(result["lastGap"], Value::Null);
        rows.push_back(frame(6, 5400, json!(1)));
        let skipped = review(&rows, 1, 1000);
        assert_eq!(skipped["lastGap"]["missingCount"], 2);
        assert_eq!(skipped["lastGap"]["intervalMs"], 0);
        assert_eq!(skipped["lastGap"]["clockReversed"], false);
        assert_eq!(skipped["lastGap"]["overLimit"], false);

        rows.push_back(frame(6, 20000, json!(1)));
        rows.push_back(frame(3, 20, json!(1)));
        rows.push_back(frame(7, 5300, Value::Null));
        let result = review(&rows, 1, 1000);
        assert_eq!(result["skipped"], 2);
        assert_eq!(result["issues"], 2);
        assert_eq!(
            result["lastGap"],
            json!({
                "previousSeq":6, "seq":7, "previousReceived":5400, "received":5300,
                "missingCount":0, "intervalMs":null, "limitMs":4400,
                "clockReversed":true, "overLimit":false
            })
        );
    }

    #[test]
    fn last_gap_expires_with_its_frame_and_does_not_cross_epochs() {
        let mut rows = VecDeque::from([frame(1, 1000, json!(1))]);
        for seq in 2..=61 {
            rows.push_back(frame(seq, 5000 + seq * 1000, json!(1)));
        }
        let visible = review(&rows, 1, 1000);
        assert_eq!(visible["frames"][0]["seq"], 2);
        assert_eq!(visible["lastGap"]["seq"], 2);
        assert_eq!(visible["lastGap"]["previousSeq"], 1);
        assert_eq!(visible["lastGap"]["missingCount"], 0);
        assert_eq!(visible["lastGap"]["overLimit"], true);
        rows.push_back(frame(62, 67000, json!(1)));
        let expired = review(&rows, 1, 1000);
        assert_eq!(expired["frames"][0]["seq"], 3);
        assert_eq!(expired["issues"], 0);
        assert_eq!(expired.get("lastGap"), Some(&Value::Null));
        rows.push_back(json!({"epoch":3, "seq":80, "time":5, "values":[1]}));
        let next = review(&rows, 3, 1000);
        assert_eq!(next["boundary"]["clockReversed"], true);
        assert_eq!(next["lastGap"], Value::Null);
        assert_eq!(next["frames"][0]["gap"], false);
    }
}
