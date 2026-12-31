//! Bounded scheduler: a single actor owns every transaction on a physical connection.
//! Groups retain independent clocks, generations and backoff. No per-tag worker.
use crate::{
    bus::{Device, R},
    catalog::Channel,
    collect::{now, State},
    field::{Plan, Tag},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::TcpStream,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Debug)]
pub struct Sample {
    pub value: Option<f64>,
    pub raw: Value,
    pub quality: &'static str,
    pub source: Option<u64>,
    pub received: u64,
    pub status: Option<u32>,
}
impl Sample {
    pub fn bad(reason: &'static str) -> Self {
        Self {
            value: None,
            raw: Value::Null,
            quality: reason,
            source: None,
            received: now(),
            status: None,
        }
    }
    pub fn number(tag: &Tag, raw: Value, source: Option<u64>) -> Self {
        let n = if tag.kind == "bool" {
            raw.as_bool().map(|x| u8::from(x) as f64)
        } else {
            raw.as_f64()
                .filter(|x| x.abs() <= 9_007_199_254_740_991. || !raw.is_i64() && !raw.is_u64())
        };
        let value = n
            .map(|x| x * tag.scale + tag.bias)
            .filter(|x| x.is_finite());
        let raw = if raw.is_number() || raw.is_boolean() {
            raw
        } else {
            Value::Null
        };
        Self {
            value,
            raw,
            quality: if value.is_some() { "good" } else { "bad_type" },
            source,
            received: now(),
            status: None,
        }
    }
    pub fn reject(&mut self, reason: &'static str) {
        self.value = None;
        self.quality = reason
    }
}
pub fn from_json(plan: &Plan, v: &Value) -> Vec<Sample> {
    let common = v.get("source_ms");
    plan.group
        .points
        .iter()
        .map(|tag| {
            let Some(data) = v.pointer(&tag.key) else {
                return Sample::bad("missing");
            };
            let x = data.get("value").unwrap_or(data);
            let time = data.get("source_ms").or(common);
            let mut sample = Sample::number(tag, x.clone(), time.and_then(Value::as_u64));
            if time.is_some() && sample.source.is_none() {
                sample.reject("bad_time")
            }
            if let Some(q) = data.get("quality") {
                if q != "good" {
                    sample.reject(if q == "uncertain" {
                        "uncertain"
                    } else {
                        "bad_source"
                    })
                }
            }
            sample
        })
        .collect()
}
// Hold only the latest bounded protocol exchanges. They are never put
// into the ordinary upload stream, or collected for authenticated sessions.
#[derive(Default)]
pub struct Wire {
    pub request: Vec<u8>,
    pub response: Vec<u8>,
    pub decoded: Vec<Option<f64>>,
    from: usize,
    limit: usize,
    address: u16,
    error: String,
}
impl Wire {
    pub fn public(&self) -> Value {
        json!({"start":self.address,"request":crate::forge::hex(&self.request),
            "response":crate::forge::hex(&self.response),"error":self.error,"first_point":self.from,"values":self.decoded})
    }
}
pub fn trace(wires: &[Wire], index: usize) -> Value {
    wires
        .iter()
        .find(|w| (w.from..w.limit).contains(&index))
        .map(Wire::public)
        .unwrap_or(Value::Null)
}
pub fn parsed(wires: &[Wire], frame: &Value, index: usize) -> Value {
    if let Some(w) = wires.iter().find(|w| (w.from..w.limit).contains(&index)) {
        return json!(w.decoded.get(index - w.from));
    }
    let raw = &frame["raw"][index];
    if raw.is_number() || raw.is_boolean() {
        raw.clone()
    } else {
        Value::Null
    }
}
fn registers(d: &Device, bytes: &[u8], tx: u16, wire: &mut Wire) -> R<Vec<Sample>> {
    let read = d.decode_sample(bytes, tx, Some(&mut wire.decoded))?;
    let received = now();
    Ok(d.points
        .iter()
        .zip(read)
        .map(|(p, value)| {
            let raw = if d.fc <= 2 {
                json!(value)
            } else {
                let i = 9 + 2 * (p.offset - d.start) as usize;
                json!(crate::forge::hex(&bytes[i..i + p.order.len()]))
            };
            Sample {
                raw,
                value,
                quality: if value.is_some() {
                    "good"
                } else {
                    "bad_decode"
                },
                source: None,
                received,
                status: None,
            }
        })
        .collect())
}
#[derive(Default)]
struct Link {
    tcp: Option<TcpStream>,
    serial: Option<Box<dyn serialport::SerialPort>>,
    last_serial: Option<Instant>,
    pacing: std::collections::VecDeque<Instant>,
    web: crate::web_source::Client,
    ua: Option<crate::ua::Link>,
    mqtt: Option<crate::mqtt::Link>,
    tx: u16,
    wires: Vec<Wire>,
}
impl Link {
    fn throttle(&mut self, p: &Plan, live: &impl Fn() -> bool) -> R<()> {
        let cap = p.source.max_reads_per_sec as usize;
        if cap == 0 {
            return Ok(());
        }
        while self.pacing.len() >= cap {
            let remain =
                Duration::from_secs(1).saturating_sub(self.pacing.front().unwrap().elapsed());
            if remain.is_zero() {
                self.pacing.pop_front();
                continue;
            }
            thread::park_timeout(remain);
            if !live() {
                return Err("采集已停止".into());
            }
        }
        if !live() {
            return Err("采集已停止".into());
        }
        self.pacing.push_back(Instant::now());
        Ok(())
    }
    fn poll(&mut self, dev: &Device, live: impl Fn() -> bool) -> R<(Vec<Sample>, String)> {
        let p = dev.plan.as_ref().unwrap();
        self.wires.clear();
        if let Some(pi) = &p.pi {
            return pi.current(p, live);
        }
        if p.parts.is_empty() {
            self.throttle(p, &live)?
        }
        match p.source.protocol.as_str() {
            "tcp-frame" => {
                let spec = dev.wire.as_ref().ok_or("缺少定长帧定义")?;
                let bytes = if p.source.sample() {
                    let frame = p.group.frame.as_ref().ok_or("缺少帧样本")?;
                    let mut lines = frame.samples.lines().filter(|s| !s.trim().is_empty());
                    let count = lines.clone().count().max(1);
                    let (raw, _) = lines
                        .nth(self.tx as usize % count)
                        .and_then(|s| s.split_once('|'))
                        .ok_or("回放帧格式错误")?;
                    self.tx = self.tx.wrapping_add(1);
                    crate::forge::unhex(raw)?
                } else {
                    let started = Instant::now();
                    let mut socket =
                        std::net::TcpStream::connect_timeout(&dev.addr.into(), crate::bus::WAIT)
                            .map_err(|_| "定长帧连接失败，核对推送地址")?;
                    spec.read_from(&mut socket, crate::bus::WAIT, started)?
                };
                let mut fields = dev.fields();
                let values = spec.decode(&fields, &bytes)?;
                let mut wire = Wire {
                    limit: fields.len(),
                    ..Default::default()
                };
                let mut readings = Vec::with_capacity(fields.len());
                for (field, value) in fields.iter_mut().zip(values) {
                    let n = crate::wire::width(&field.kind)?;
                    let segment = &bytes[field.offset..field.offset + n];
                    field.scale = 1.;
                    wire.decoded.push(field.value(&bytes));
                    readings.push(Sample {
                        value,
                        raw: json!(crate::forge::hex(segment)),
                        quality: if value.is_some() { "good" } else { "bad_type" },
                        source: None,
                        received: now(),
                        status: None,
                    });
                }
                wire.response = bytes;
                self.wires.push(wire);
                return Ok((readings, String::new()));
            }
            "https-json" => {
                return self
                    .web
                    .get(&p.source, "", 65536)
                    .map(|v| (from_json(p, &v), String::new()))
            }
            "http-json" => return dev.http().map(|v| (from_json(p, &v), String::new())),
            "opc-ua" => return crate::ua::read(&mut self.ua, p).map(|s| (s, String::new())),
            "mqtt-json" | "sparkplug-b" => {
                return crate::mqtt::read(&mut self.mqtt, p).map(|s| (s, String::new()))
            }
            _ => (),
        }
        let mut out = Vec::with_capacity(dev.points.len());
        let mut detail = String::new();
        let mut good = 0;
        let start = Instant::now();
        for part in &p.parts {
            self.throttle(p, &live)?;
            if !live() {
                return Err("采集已停止".into());
            }
            self.tx = self.tx.wrapping_add(1);
            let mut wire = Wire {
                from: out.len(),
                limit: out.len() + part.points.len(),
                address: part.path.parse().unwrap_or(part.start),
                ..Default::default()
            };
            let result = if start.elapsed() > crate::bus::WAIT {
                Err("本周期通信预算已用尽".into())
            } else {
                match p.source.protocol.as_str() {
                    "modbus-rtu" | "modbus-tcp" if p.source.sample() => crate::lab::reply(
                        part,
                        &p.group.points[wire.from..wire.limit],
                        self.tx,
                        p.source.protocol == "modbus-rtu",
                        &mut wire,
                    ),
                    "s7" => crate::industrial::s7(
                        &mut self.tcp,
                        &p.source,
                        p.group.db,
                        part,
                        self.tx,
                        &mut wire,
                    ),
                    "modbus-rtu" => crate::industrial::rtu(
                        &mut self.serial,
                        &mut self.last_serial,
                        &p.source,
                        part,
                        self.tx,
                        &mut wire,
                    ),
                    _ => {
                        wire.request = part.request(self.tx).to_vec();
                        part.modbus(&mut self.tcp, self.tx)
                            .inspect(|bytes| wire.response = bytes.clone())
                    }
                }
                .and_then(|bytes| registers(part, &bytes, self.tx, &mut wire))
            };
            match result {
                Ok(r) => {
                    out.extend(r);
                    good += 1;
                }
                Err(e) => {
                    wire.error = e.clone();
                    self.tcp = None;
                    self.serial = None;
                    if detail.is_empty() {
                        let offset = if part.path.is_empty() {
                            part.start.to_string()
                        } else {
                            part.path.clone()
                        };
                        detail = format!("地址 {offset} 读取失败，{e}");
                    }
                    out.extend((0..part.points.len()).map(|_| Sample::bad("bad_segment")));
                }
            }
            self.wires.push(wire);
        }
        if good == 0 {
            return Err(detail);
        }
        Ok((out, detail))
    }
}
pub fn accept(
    s: &mut State,
    d: &Device,
    generation: u64,
    result: R<(Vec<Sample>, String)>,
    elapsed_us: u64,
    lag: u64,
) {
    if !s.running || s.generation != generation {
        return;
    }
    let p = d.plan.as_ref().unwrap();
    let (mut readings, note, error) = match result {
        Ok((r, msg)) if r.len() == d.points.len() => (r, msg, None),
        other => (
            vec![Sample::bad("offline"); d.points.len()],
            String::new(),
            Some(other.err().unwrap_or_else(|| "数据长度不符".into())),
        ),
    };
    for (i, (r, t)) in readings.iter_mut().zip(&p.group.points).enumerate() {
        if r.quality != "good" {
            continue;
        }
        if let Some(src) = r.source {
            if src > r.received.saturating_add(5000) || src == 0 {
                r.reject("bad_time");
                continue;
            }
            if p.group.max_age_ms > 0 && r.received.saturating_sub(src) > p.group.max_age_ms {
                r.reject("expired");
                continue;
            }
            if let Some((prior, previous)) = s.source_clock[i] {
                if src < prior {
                    r.reject("out_of_order");
                    continue;
                }
                if src == prior && r.value != Some(previous) {
                    r.reject("time_conflict");
                    continue;
                }
            }
        } else if p.group.max_age_ms > 0 {
            r.reject("missing_time");
            continue;
        }
        let Some(value) = r.value else { continue };
        if t.min.is_some_and(|low| value < low) || t.max.is_some_and(|high| value > high) {
            r.reject("out_of_range");
            continue;
        }
        if let Some(stamp) = r.source {
            s.source_clock[i] = Some((stamp, value))
        }
        if t.semantic == "counter" {
            let prev = s.counters[i].replace(value);
            if prev.is_some_and(|n| n > value) {
                r.reject("counter_reset");
                if let Some(shift) = &mut s.shift {
                    shift.mark_reset(i)
                }
            }
        }
    }
    let reply = match error {
        Some(e) => Err(e),
        None => Ok(readings.iter().map(|r| r.value).collect()),
    };
    s.accept(generation, reply, elapsed_us);
    s.clock(d);
    if !note.is_empty() {
        s.error = note
    }
    let frame = s.samples.back_mut().unwrap();
    frame["raw"] = Value::Array(readings.iter_mut().map(|r| r.raw.take()).collect());
    frame["quality"] = json!(readings.iter().map(|r| r.quality).collect::<Vec<_>>());
    if let Some(Some(t)) = readings.first().map(|r| r.source) {
        if readings.iter().all(|r| r.source == Some(t)) {
            frame["sourceTime"] = json!(t)
        }
    }
    frame["source_ms"] = json!(readings.iter().map(|r| r.source).collect::<Vec<_>>());
    frame["received_ms"] = json!(readings.iter().map(|r| r.received).collect::<Vec<_>>());
    if readings.iter().any(|r| r.status.is_some()) {
        frame["status_code"] = json!(readings.iter().map(|r| r.status).collect::<Vec<_>>())
    }
    frame["lag_us"] = json!(lag);
    if p.group.mode == "subscribe" || p.source.is_mqtt() {
        frame["sampling"] = json!("subscription_snapshot")
    }
    if !s.error.is_empty() {
        frame["detail"] = json!(s.error)
    }
    s.bad_points += readings.iter().filter(|r| r.value.is_none()).count() as u64;
}
pub struct Jobs {
    quit: Arc<AtomicBool>,
    threads: Vec<thread::JoinHandle<()>>,
}
impl Drop for Jobs {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::Release);
        for t in &self.threads {
            t.thread().unpark()
        }
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}
struct Job {
    index: usize,
    c: Arc<Channel>,
    epoch: u64,
    next: Instant,
    meta: Value,
}
impl Jobs {
    pub fn prepare(list: &[Arc<Channel>], sink: Option<crate::archive::Sink>) -> R<Self> {
        let mut pools: HashMap<String, Vec<Job>> = HashMap::new();
        let runtime_id = format!("{}-{}", now(), std::process::id());
        for (index, c) in list.iter().enumerate() {
            let Some(p) = &c.dev.plan else { continue };
            let mut meta = p.ids();
            meta["device"] = json!(c.dev.name);
            meta["channel"] = json!(index);
            meta["bench"] = json!(false);
            meta["profile_sha256"] = json!(p.key);
            meta["period_ms"] = json!(p.group.period_ms);
            meta["runtime"] = json!(runtime_id);
            meta["points"] = json!(c
                .dev
                .points
                .iter()
                .map(|t| [&t.name, &t.unit])
                .collect::<Vec<_>>());
            pools.entry(p.source.id.clone()).or_default().push(Job {
                index,
                c: c.clone(),
                epoch: 0,
                next: Instant::now(),
                meta,
            });
        }
        let mut jobs = Self {
            quit: Arc::new(AtomicBool::new(false)),
            threads: vec![],
        };
        for (name, group) in pools {
            let channels = group.iter().map(|j| j.index).collect::<Vec<_>>();
            let stop = jobs.quit.clone();
            let storage = sink.clone();
            let handle = thread::Builder::new()
                .name(format!("ob-{name}"))
                .spawn(move || run(group, storage, stop))
                .map_err(|_| "启动采集工作线程失败")?;
            for idx in channels {
                list[idx].state.lock().unwrap().worker = Some(handle.thread().clone())
            }
            jobs.threads.push(handle);
        }
        Ok(jobs)
    }
}
fn run(mut group: Vec<Job>, sink: Option<crate::archive::Sink>, quit: Arc<AtomicBool>) {
    let mut link = Link::default();
    loop {
        if quit.load(Ordering::Acquire) {
            return;
        }
        let mut wake = None;
        let mut chosen = None;
        for (i, job) in group.iter_mut().enumerate() {
            let s = job.c.state.lock().unwrap();
            if job.epoch != s.generation {
                job.epoch = s.generation;
                job.next = Instant::now();
                if !s.running {
                    link = Link {
                        pacing: std::mem::take(&mut link.pacing),
                        ..Default::default()
                    }
                }
            }
            if !s.running {
                continue;
            }
            if wake.is_none_or(|t| job.next < t) {
                wake = Some(job.next);
                chosen = Some(i)
            }
        }
        let Some(i) = chosen else {
            link = Link {
                pacing: std::mem::take(&mut link.pacing),
                ..Default::default()
            };
            thread::park();
            continue;
        };
        let job = &mut group[i];
        let d = &job.c.dev;
        let next = job.next;
        if next > Instant::now() {
            thread::park_timeout(next.saturating_duration_since(Instant::now()));
            continue;
        }
        if quit.load(Ordering::Acquire) || !job.c.state.lock().unwrap().begin_poll(job.epoch) {
            continue;
        }
        let start = Instant::now();
        let lag = start.saturating_duration_since(next).as_micros() as u64;
        let result = link.poll(d, || {
            let s = job.c.state.lock().unwrap();
            !quit.load(Ordering::Acquire) && s.running && s.generation == job.epoch
        });
        let elapsed = start.elapsed().as_micros() as u64;
        let mut s = job.c.state.lock().unwrap();
        if !s.finish_poll(job.epoch) {
            continue;
        }
        std::mem::swap(&mut s.wires, &mut link.wires);
        accept(&mut s, d, job.epoch, result, elapsed, lag);
        if let Some(out) = &sink {
            let mut row = s.samples.back().unwrap().clone();
            row.as_object_mut()
                .unwrap()
                .extend(job.meta.as_object().unwrap().clone());
            row["state"] = json!(s.status);
            out.submit(row);
        }
        s.examine(d);
        let end = Instant::now();
        job.next = if s.failures != 0 {
            end + Duration::from_millis(d.interval.max((1000u64 << s.failures.min(4)).min(15000)))
        } else {
            let skipped = (end.saturating_duration_since(next).as_millis() as u64) / d.interval;
            s.overruns += skipped;
            next + Duration::from_millis((skipped + 1) * d.interval)
        };
    }
}
