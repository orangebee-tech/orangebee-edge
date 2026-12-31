//! Estimate the logical payload budget from successful *newly sealed bytes*.
//! No database scans, no wall clock, no readings from the browser. A cleanup
//! must not reduce the measured input rate. Estimates are local to one process.
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const WINDOW: u64 = 300;
const MIN_SPAN: u64 = 60;
const MAX_GAP: u64 = 90;
const MIB: u64 = 1 << 20;

#[derive(Default)]
pub struct Meter {
    base: Option<Instant>,
    samples: VecDeque<(u64, u64)>, // monotonic millisecond, cumulative bytes
}

#[derive(Default, Copy, Clone)]
pub struct Reading {
    span_ms: u64,
    bytes: u64,
    samples: usize,
    stale: bool,
}

impl Meter {
    pub fn observe(&mut self, now: Instant, sealed: u64) {
        if sealed == 0 {
            return;
        }
        let origin = *self.base.get_or_insert(now);
        let ms = now.saturating_duration_since(origin).as_millis() as u64;
        if self
            .samples
            .back()
            .is_some_and(|&(t, _)| t > ms || ms - t > MAX_GAP * 1000)
        {
            self.samples.clear();
        }
        let mut total = sealed;
        if let Some(&(last, sum)) = self.samples.back() {
            total = total.saturating_add(sum);
            if last / 1000 == ms / 1000 {
                self.samples.pop_back();
            }
        }
        self.samples.push_back((ms, total));
        while self
            .samples
            .front()
            .is_some_and(|&(t, _)| ms - t > WINDOW * 1000)
        {
            self.samples.pop_front();
        }
    }

    pub fn read(&self, now: Instant) -> Reading {
        let (Some(base), Some(&(a, start)), Some(&(b, end))) =
            (self.base, self.samples.front(), self.samples.back())
        else {
            return Reading::default();
        };
        let elapsed = now.saturating_duration_since(base);
        Reading {
            span_ms: b - a,
            bytes: end - start,
            samples: self.samples.len(),
            stale: elapsed.saturating_sub(Duration::from_millis(b)) > Duration::from_secs(MAX_GAP),
        }
    }
}

fn ceil_div(a: u128, b: u128) -> u64 {
    a.div_ceil(b).min(u64::MAX as u128) as u64
}

impl Reading {
    pub fn forecast(
        &self,
        quota: u64,
        used: u64,
        keep_ms: u64,
        unreliable: bool,
        sync: bool,
    ) -> Value {
        // Never extrapolate a loss-reduced rate, old observations or one burst.
        let enough = self.samples >= 3 && self.span_ms >= MIN_SPAN * 1000 && self.bytes > 0;
        let measured = enough && !unreliable && !self.stale;
        let need =
            measured.then(|| ceil_div(self.bytes as u128 * keep_ms as u128, self.span_ms as u128));
        let bps = measured.then(|| ceil_div(self.bytes as u128 * 1000, self.span_ms as u128));
        let hours = keep_ms / 3_600_000;
        let coverage =
            measured.then(|| quota as f64 * self.span_ms as f64 / self.bytes as f64 / 3_600_000.0);
        let high = used as u128 * 100 >= quota as u128 * 85;
        let short = need.is_some_and(|n| n > quota);
        let tight = need.is_some_and(|n| n as u128 * 100 >= quota as u128 * 85);
        let warn = unreliable || high || tight;
        let status = if unreliable {
            "unreliable"
        } else if short {
            "short"
        } else if high {
            "high"
        } else if tight {
            "tight"
        } else if self.stale {
            "stale"
        } else if !measured {
            "measuring"
        } else {
            "estimate"
        };
        let summary = match status {
            "unreliable" => "存档异常，暂停估算",
            "short" => "配额可能不足",
            "high" => "配额用量已达 85% 或以上",
            "tight" => "预计配额余量偏小",
            "stale" => "暂无近期封块",
            "measuring" => "正在收集封块样本",
            _ => "已估算压缩载荷",
        };
        let mut detail = if unreliable {
            "本次运行曾出现漏存或写入异常。请先排查并对账，当前吞吐无法代表完整输入。".to_owned()
        } else if let (Some(bytes), Some(cap)) = (need, coverage) {
            let equivalent = if cap < 0.1 {
                "不足 0.1 小时".to_owned()
            } else if cap > 8760.0 {
                "超过 1 年".to_owned()
            } else {
                format!("约 {cap:.1} 小时")
            };
            let estimate = format!(
                "近 {} 秒的封块速率下，{hours} 小时的压缩载荷约需 {} MiB，当前配额折合{equivalent}。",
                self.span_ms/1000, bytes.div_ceil(MIB));
            if short {
                format!("{estimate} 请在核实磁盘余量后调整配额，或复核采样周期。")
            } else {
                estimate
            }
        } else if self.stale {
            "超过 90 秒没有新封块，暂不推算。请核对采集和封块周期。".to_owned()
        } else {
            "需至少 60 秒且有 3 个不同秒的封块记录。压缩载荷不足以估算时，仅显示当前用量。"
                .to_owned()
        };
        if high {
            detail.push_str(" 配额已使用至少 85%，请核对可用空间和清理进度。");
        }
        if sync {
            detail.push_str(" 从上游确认后计算保留期，未确认积压另需空间。");
        }
        json!({
            "state":status,"summary":summary,"detail":detail,"warning":warn,"high_usage":high,
            "window_ms":self.span_ms, "window_bytes":self.bytes,"sample_seconds":self.samples,
            "stale":self.stale,"quota_bytes":quota,"used_bytes":used,
            "remaining_quota_bytes":quota.saturating_sub(used),"retention_hours":hours,
            "bytes_per_second":bps,"projected_bytes":need,"equivalent_hours":coverage,
            "scope":"compressed_payload_only","clock":"monotonic","ack_required":sync
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const DAY: u64 = 86_400_000;

    fn observed() -> (Meter, Instant) {
        let origin = Instant::now();
        let mut m = Meter::default();
        for i in 0..=60 {
            m.observe(origin + Duration::from_secs(i), 65536);
        }
        (m, origin + Duration::from_secs(60))
    }
    #[test]
    fn retention_target_is_not_a_capacity_promise() {
        let (m, t) = observed();
        let x = m.read(t).forecast(512 * MIB, 100 * MIB, DAY, false, false);
        assert_eq!(x["state"], "short");
        assert_eq!(x["bytes_per_second"], 65536);
        assert_eq!(x["projected_bytes"], 65536u64 * 86400);
        assert_eq!(x["remaining_quota_bytes"], 412 * MIB);
        let h = x["equivalent_hours"].as_f64().unwrap();
        assert!((h - 2.2755555555).abs() < 0.00001);
        assert_eq!(x["warning"], true);
        let y = m.read(t).forecast(8192 * MIB, 0, DAY, false, true);
        assert_eq!(y["state"], "estimate");
        assert_eq!(y["warning"], false);
        assert!(y["detail"].as_str().unwrap().contains("积压"));
    }
    #[test]
    fn stale_loss_and_fresh_restart_do_not_project() {
        let (mut m, t) = observed();
        let x = m.read(t).forecast(4096 * MIB, 0, DAY, true, false);
        assert_eq!(x["state"], "unreliable");
        assert!(x["projected_bytes"].is_null());
        let later = t + Duration::from_secs(91);
        let old = m.read(later).forecast(MIB, 0, DAY, false, false);
        assert_eq!(old["state"], "stale");
        assert!(old["bytes_per_second"].is_null());
        m.observe(later, 20000);
        assert_eq!(m.read(later).samples, 1);
        assert!(m.read(later).forecast(MIB, 0, DAY, false, false)["projected_bytes"].is_null());
        assert_eq!(
            Meter::default().read(t).forecast(MIB, 0, DAY, false, false)["state"],
            "measuring"
        );
    }
    #[test]
    fn rate_window_is_bounded_and_does_not_charge_first_block_twice() {
        let t = Instant::now();
        let mut m = Meter::default();
        m.observe(t, 100000000);
        for i in 1..=10000 {
            m.observe(t + Duration::from_millis(i * 100), 100);
        }
        let end = t + Duration::from_secs(1000);
        let r = m.read(end);
        assert!(r.samples <= 301);
        assert_eq!(
            r.forecast(5000 * MIB, 0, DAY, false, false)["bytes_per_second"],
            1000
        );
        m.observe(end + Duration::from_secs(5), 0);
        assert_eq!(m.read(end + Duration::from_secs(5)).span_ms, r.span_ms);
    }
    #[test]
    fn quota_warns_without_late_or_speculative_samples() {
        let start = Instant::now();
        let mut m = Meter::default();
        for i in [0, 30, 59] {
            m.observe(start + Duration::from_secs(i), 1234)
        }
        let r = m.read(start + Duration::from_secs(59));
        let x = r.forecast(10000, 8500, DAY, false, false);
        assert_eq!(x["state"], "high");
        assert!(x["equivalent_hours"].is_null());
        assert_eq!(r.forecast(10000, 8400, DAY, false, false)["warning"], false);
        assert_eq!(
            r.forecast(10000, 10001, DAY, false, false)["remaining_quota_bytes"],
            0
        );
        let (m, t) = observed();
        assert_eq!(
            m.read(t).forecast(6000 * MIB, 0, DAY, false, false)["state"],
            "tight"
        );
    }
}
