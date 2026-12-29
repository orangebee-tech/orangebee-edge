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
    pub running: bool,
    pub worker: Option<thread::Thread>,
    pub generation: u64,
    pub fault: Arc<AtomicU8>,
    pub samples: VecDeque<Value>,
    pub last_ok: Vec<Option<(u64, f64)>>,
    pub seq: u64,
    pub error: String,
    pub events: VecDeque<Value>,
    pub last_response: Option<Instant>,
    pub failures: u32,
    pub status: String,
}
impl State {
    pub fn new(dev: &Device, fault: Arc<AtomicU8>) -> Self {
        Self {
            alarms: Default::default(),
            running: false,
            worker: None,
            generation: 0,
            fault,
            samples: VecDeque::new(),
            last_ok: vec![None; dev.points.len()],
            seq: 0,
            error: String::new(),
            events: VecDeque::new(),
            last_response: None,
            failures: 0,
            status: "stopped".into(),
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
        self.running = run;
        self.error.clear();
        self.last_response = None;
        self.failures = 0;
        if run {
            self.transition("waiting", "已确认只读范围，等待第一帧")
        } else {
            self.transition("stopped", "已停止采集，当前值失效")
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
        "lastGood":self.last_ok,"latest":self.samples.back(),"samples":self.samples.iter().filter(|r|r["seq"].as_u64().unwrap()>after).collect::<Vec<_>>()})
    }
    fn accept(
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
        self.samples.push_back(
            json!({"seq":self.seq,"epoch":generation,"time":t,"ms":elapsed_us/1000,"us":elapsed_us,"values":values}),
        );
        if self.samples.len() > 120 {
            self.samples.pop_front();
        }
    }
}
pub fn run(
    device: Arc<Device>,
    state: Arc<Mutex<State>>,
    channel: usize,
    archive: Option<crate::archive::Sink>,
) -> thread::Thread {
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
            if let Some(archive) = archive.as_ref().filter(|_| s.seq != before) {
                let mut row = s.samples.back().unwrap().clone();
                row["device"] = json!(device.name);
                row["channel"] = json!(channel);
                row["points"] = json!(points);
                row["bench"] = json!(device.bench);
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
    fn late_frame_ignored_and_last_good_kept() {
        let dev = Device::parse(&crate::bus::demo_config(502), true).unwrap();
        let mut s = State::new(&dev, Arc::new(AtomicU8::new(0)));
        s.set(true);
        s.accept(1, Ok(vec![Some(2.); 5]), 1763);
        assert_eq!(s.samples[0]["ms"], 1);
        assert_eq!(s.samples[0]["us"], 1763);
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
