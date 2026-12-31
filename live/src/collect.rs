use crate::bus::Device;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{atomic::AtomicU8, Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub struct State {
    pub alarms: crate::alarm::Log,
    pub shift: Option<crate::shift::Shift>,
    pub running: bool,
    pub run_since: Option<(Instant, u64)>,
    pub worker: Option<thread::Thread>,
    pub generation: u64,
    // One scheduler owns this group. A poll may still be waiting for rate
    // limiting or I/O after a stop, even if a newer run has already started.
    poll_generation: Option<u64>,
    pub discarded_polls: u64,
    // Latest operator comparison per point in this run. The full record lives in the site database.
    pub checks: std::collections::BTreeMap<usize, Value>,
    pub fault: Arc<AtomicU8>,
    pub samples: crate::recent::Recent,
    pub wires: Vec<crate::acquire::Wire>,
    pub last_ok: Vec<Option<(u64, f64)>>,
    pub seq: u64,
    pub error: String,
    pub events: VecDeque<Value>,
    pub last_response: Option<Instant>,
    pub failures: u32,
    pub status: String,
    pub source_clock: Vec<Option<(u64, f64)>>,
    pub counters: Vec<Option<f64>>,
    pub overruns: u64,
    pub bad_points: u64,
    pub last_complete: Option<u64>,
    pub max_interval_ms: u64,
    pub longest_gap_ms: u64,
    pub interval_ms: VecDeque<u64>,
    last_attempt: Option<Instant>,
    complete_clock: Option<Instant>,
}
impl State {
    pub fn new(dev: &Device, fault: Arc<AtomicU8>) -> Self {
        Self {
            alarms: Default::default(),
            shift: None,
            running: false,
            run_since: None,
            worker: None,
            generation: 0,
            poll_generation: None,
            discarded_polls: 0,
            checks: Default::default(),
            fault,
            samples: Default::default(),
            wires: vec![],
            last_ok: vec![None; dev.points.len()],
            seq: 0,
            error: String::new(),
            events: VecDeque::new(),
            last_response: None,
            failures: 0,
            status: "stopped".into(),
            source_clock: vec![None; dev.points.len()],
            counters: vec![None; dev.points.len()],
            overruns: 0,
            bad_points: 0,
            last_complete: None,
            max_interval_ms: 0,
            longest_gap_ms: 0,
            interval_ms: VecDeque::new(),
            last_attempt: None,
            complete_clock: None,
        }
    }
    pub fn examine(&mut self, d: &Device) {
        let status = self.health(d).to_owned();
        self.alarms.observe(
            d,
            &status,
            &self.error,
            self.samples.back().unwrap_or(&Value::Null),
        );
        self.alarms.flush();
    }
    pub fn event(&mut self, msg: &str) {
        self.events.push_front(json!({"time":now(),"text":msg}));
        self.events.truncate(20)
    }
    fn transition(&mut self, status: &str, msg: &str) {
        if self.status != status {
            self.status = status.into();
            self.event(msg)
        }
    }
    pub fn set(&mut self, run: bool) {
        if self.running == run {
            return;
        }
        self.generation += 1;
        self.checks.clear();
        self.last_attempt = None;
        self.complete_clock = None;
        self.interval_ms.clear();
        self.source_clock.fill(None);
        self.counters.fill(None);
        self.alarms.reset_streak();
        self.running = run;
        self.run_since = run.then(|| (Instant::now(), now()));
        self.error.clear();
        self.last_response = None;
        self.wires.clear();
        self.failures = 0;
        if run {
            self.transition("waiting", "已确认只读范围，等待第一帧")
        } else {
            self.transition("stopped", "已停止采集，当前值失效")
        }
    }
    pub fn begin_poll(&mut self, generation: u64) -> bool {
        if !self.running || self.generation != generation || self.poll_generation.is_some() {
            return false;
        }
        self.poll_generation = Some(generation);
        true
    }
    pub fn retiring_poll(&self) -> bool {
        self.poll_generation.is_some_and(|g| g != self.generation)
    }
    pub fn finish_poll(&mut self, generation: u64) -> bool {
        if self.poll_generation != Some(generation) {
            return false;
        }
        self.poll_generation = None;
        if !self.running || self.generation != generation {
            self.discarded_polls = self.discarded_polls.saturating_add(1);
            return false;
        }
        true
    }
    pub fn gap(&self, d: &Device) -> u64 {
        if !self.running {
            return 0;
        }
        self.complete_clock.map_or(0, |t| {
            (t.elapsed().as_millis() as u64).saturating_sub(d.interval)
        })
    }
    pub fn clock(&mut self, d: &Device) {
        let tick = Instant::now();
        if let Some(last) = self.last_attempt.replace(tick) {
            let span = tick.saturating_duration_since(last).as_millis() as u64;
            self.max_interval_ms = self.max_interval_ms.max(span);
            if self.interval_ms.len() >= 120 {
                self.interval_ms.pop_front();
            }
            self.interval_ms.push_back(span)
        }
        if self.complete_clock.is_none() {
            self.complete_clock = Some(tick)
        }
        self.longest_gap_ms = self.longest_gap_ms.max(self.gap(d));
        if self.status == "online" {
            self.complete_clock = Some(tick);
            self.last_complete = self.samples.back().and_then(|r| r["time"].as_u64());
        }
    }
    pub fn health(&self, d: &Device) -> &str {
        let stale = self.running
            && self
                .last_response
                .is_some_and(|x| x.elapsed().as_millis() as u64 > d.interval * 3 + 1400);
        if stale && self.status != "offline" {
            "stale"
        } else {
            self.status.as_str()
        }
    }
    pub fn snapshot(&self, d: &Device, after: u64) -> Value {
        let status = self.health(d);
        json!({"now":now(),"generation":self.generation,"seq":self.seq,"running":self.running,"state":status,"error":self.error,
        "fault":self.fault.load(std::sync::atomic::Ordering::Relaxed),"events":self.events,"failures":self.failures,
        "lastGood":self.last_ok,"latest":self.samples.back(),"samples":self.samples.since(after)})
    }
    pub(crate) fn accept(
        &mut self,
        generation: u64,
        reply: Result<Vec<Option<f64>>, String>,
        elapsed_us: u64,
    ) {
        if generation != self.generation || !self.running {
            return;
        }
        self.seq += 1;
        let t = now();
        let values = match reply {
            Ok(values) => {
                self.failures = 0;
                self.error.clear();
                self.last_response = Some(Instant::now());
                let mut bad = 0;
                for (p, v) in self.last_ok.iter_mut().zip(&values) {
                    if let Some(v) = v {
                        *p = Some((t, *v))
                    } else {
                        bad += 1
                    }
                }
                if bad > 0 {
                    self.transition("partial", &format!("{bad} 个读数无效，已隔离"))
                } else {
                    self.transition("online", "已收到有效响应")
                }
                values
            }
            Err(err) => {
                self.failures = self.failures.saturating_add(1);
                self.transition("offline", &format!("{err}，自动重试中"));
                self.error = err;
                vec![None; self.last_ok.len()]
            }
        };
        let q = values
            .iter()
            .map(|x| {
                if x.is_some() {
                    "good"
                } else if self.status == "offline" {
                    "offline"
                } else {
                    "bad_decode"
                }
            })
            .collect::<Vec<_>>();
        self.samples.push_back(
            json!({"seq":self.seq,"epoch":generation,"time":t,"ms":elapsed_us/1000,"us":elapsed_us,"values":values,"quality":q,"source_ms":vec![Value::Null;values.len()],"received_ms":vec![t;values.len()]}),
        );
        if let Some(shift) = &mut self.shift {
            shift.observe(self.samples.back().unwrap());
        }
    }
}
pub fn run(
    device: Arc<Device>,
    state: Arc<Mutex<State>>,
    channel: usize,
    archive: Option<crate::archive::Sink>,
) -> thread::Thread {
    let profile_key = crate::field::key(&device);
    let points = device
        .points
        .iter()
        .map(|p| json!([p.name, p.unit]))
        .collect::<Vec<_>>();
    thread::spawn(move || {
        let mut stream = None;
        let mut tx = 0u16;
        let mut generation = 0;
        let mut next = Instant::now();
        loop {
            let (enabled, epoch) = {
                let s = state.lock().unwrap();
                (s.running, s.generation)
            };
            if epoch != generation {
                stream = None;
                next = Instant::now();
                generation = epoch
            }
            if !enabled {
                thread::park();
                continue;
            }
            if Instant::now() < next {
                thread::park_timeout(next.saturating_duration_since(Instant::now()));
                continue;
            }
            let start = Instant::now();
            tx = tx.wrapping_add(1);
            let reply = device.poll(&mut stream, tx);
            if reply.is_err() {
                stream = None;
            }
            let elapsed_us = start.elapsed().as_micros() as u64;
            let mut s = state.lock().unwrap();
            let before = s.seq;
            s.accept(epoch, reply, elapsed_us);
            if s.seq != before {
                s.clock(&device);
            }
            if let Some(archive) = archive.as_ref().filter(|_| s.seq != before) {
                let mut row = s.samples.back().unwrap().clone();
                row["device"] = json!(device.name);
                row["channel"] = json!(channel);
                row["points"] = json!(points);
                row["bench"] = json!(device.bench);
                row["profile_sha256"] = json!(profile_key);
                row["state"] = json!(s.status);
                archive.submit(row);
            }
            s.examine(&device);
            let delay = if s.failures == 0 {
                device.interval
            } else {
                device
                    .interval
                    .max((1000u64 << s.failures.min(4)).min(15000))
            };
            next = if s.failures == 0 {
                start + Duration::from_millis(delay)
            } else {
                Instant::now() + Duration::from_millis(delay)
            };
            if s.failures == 0 && Instant::now() >= next {
                next = Instant::now() + Duration::from_millis(delay)
            }
        }
    })
    .thread()
    .clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_does_not_release_an_outstanding_poll_from_a_previous_run() {
        let dev = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = State::new(&dev, Arc::new(AtomicU8::new(0)));
        assert!(!s.begin_poll(0));
        s.set(true);
        let old = s.generation;
        assert!(s.begin_poll(old));
        assert!(!s.retiring_poll());
        s.set(false);
        assert!(s.retiring_poll());
        s.set(true);
        let next = s.generation;
        assert!(s.retiring_poll());
        assert!(!s.begin_poll(next));
        assert!(!s.finish_poll(next));
        assert!(s.retiring_poll());
        assert!(!s.finish_poll(old));
        assert!(!s.retiring_poll());
        assert_eq!(s.discarded_polls, 1);
        assert!(s.begin_poll(next));
        assert!(!s.finish_poll(old));
        assert!(s.finish_poll(next));
        assert_eq!(s.discarded_polls, 1);
        assert_eq!(s.seq, 0);
    }

    #[test]
    fn late_frame_ignored_and_last_good_kept() {
        let dev = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = State::new(&dev, Arc::new(AtomicU8::new(0)));
        s.set(true);
        s.accept(1, Ok(vec![Some(2.); 5]), 1763);
        assert_eq!(s.samples.back().unwrap()["ms"], 1);
        assert_eq!(s.samples.back().unwrap()["us"], 1763);
        s.accept(1, Err("disconnected".into()), 3);
        assert_eq!(s.status, "offline");
        assert_eq!(s.last_ok[0].unwrap().1, 2.);
        assert!(s.samples.back().unwrap()["values"][0].is_null());
        s.set(false);
        s.set(true);
        s.accept(1, Ok(vec![Some(9.); 5]), 1);
        assert_eq!(s.seq, 2);
        assert_eq!(s.status, "waiting");
    }
    #[test]
    fn history_bounded() {
        let dev = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = State::new(&dev, Arc::new(AtomicU8::new(0)));
        s.set(true);
        for _ in 0..500 {
            s.accept(1, Ok(vec![Some(5.); 5]), 1)
        }
        assert_eq!(s.samples.len(), 120);
        assert_eq!(
            s.snapshot(&dev, 490)["samples"].as_array().unwrap().len(),
            10
        )
    }
}
