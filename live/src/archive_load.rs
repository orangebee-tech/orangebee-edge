//! Opt-in release-mode load test for the real archive queue, storage and uploader.
//! Run from write_load.py. No benchmark code is compiled into the application.
use super::*;
use std::sync::OnceLock;

struct Batch {
    last: u64,
    count: usize,
    start: Instant,
    commit: Instant,
    end: Instant,
}
static BATCHES: OnceLock<Mutex<Vec<Batch>>> = OnceLock::new();
static LIMITS: OnceLock<(usize, usize)> = OnceLock::new();
pub(super) fn limits() -> (usize, usize) {
    LIMITS.get().copied().unwrap_or((QUEUE, BATCH))
}
pub(super) fn committed(last: u64, count: usize, start: Instant, commit: Instant) {
    if let Some(log) = BATCHES.get() {
        let end = Instant::now();
        log.lock().unwrap().push(Batch {
            last,
            count,
            start,
            commit,
            end,
        });
    }
}
const N: usize = 4;
const CHANNELS: usize = N * 3;

fn reading(seq: usize, channel: usize, point: usize) -> f64 {
    let z = ((seq as u32).wrapping_mul(747796405)
        ^ (channel as u32).wrapping_mul(2891336453)
        ^ (point as u32).wrapping_mul(277803737))
    .wrapping_mul(2246822519);
    ((z ^ (z >> 16)) % 100000) as f64 * 0.001
}

fn template(c: usize, width: usize) -> Value {
    let points: Vec<_> = (0..width)
        .map(|p| json!([format!("力矩_{p:02}"), "N·m"]))
        .collect();
    json!({"device":format!("拧紧控制器-{c:02}"),"channel":c,"bench":true,
        "state":"online","epoch":1,"time":0,"seq":0,"us":0,"ms":0,
        "points":points,"values":vec![0.0;width]})
}
// Absolute deadlines and catch-up keep queue rejection visible to the driver.
// In burst mode the entire second's load is concentrated into its first 100 ms.
fn produce(
    sink: Sink,
    start: Instant,
    id: usize,
    rate: usize,
    seconds: usize,
    width: usize,
    burst: bool,
) -> Vec<u32> {
    let mut frames: Vec<_> = (0..3).map(|i| template(i * N + id, width)).collect();
    let mut sent = Vec::with_capacity(rate * seconds / N + 1);
    let span = if burst { 100 } else { 1000 };
    for sec in 0..seconds {
        for tick in 0..span {
            let target = sec * rate + (tick + 1) * rate / span;
            if sent.len() * N + id >= target {
                continue;
            }
            let due = start + Duration::from_millis((sec * 1000 + tick) as u64);
            if let Some(delay) = due.checked_duration_since(Instant::now()) {
                thread::sleep(delay);
            }
            while sent.len() * N + id < target {
                let i = sent.len() % 3;
                let c = i * N + id;
                let seq = sent.len() / 3 + 1;
                let v = &mut frames[i];
                v["seq"] = json!(seq);
                v["us"] = json!(50 + (seq * 19 + c) % 750);
                v["time"] = json!(now());
                for (p, x) in v["values"].as_array_mut().unwrap().iter_mut().enumerate() {
                    *x = Value::from(reading(seq, c, p));
                }
                let sample = v.clone();
                sent.push(start.elapsed().as_micros().try_into().unwrap());
                sink.submit(sample);
            }
        }
    }
    let until = start + Duration::from_secs(seconds as u64);
    if let Some(delay) = until.checked_duration_since(Instant::now()) {
        thread::sleep(delay);
    }
    sent
}

fn dist(mut x: Vec<u64>) -> Value {
    x.sort_unstable();
    let p = |n: usize| x[(x.len() * n).div_ceil(100) - 1];
    json!({"p50":p(50),"p95":p(95),"p99":p(99),"max":x.last(),"sum":x.iter().sum::<u64>()})
}
#[test]
#[ignore = "use write_load.py with isolated directories and a loopback receiver"]
fn run() -> Result<()> {
    let rate = opt("LOAD_RATE", 1000, 1, 500000)? as usize;
    let seconds = opt("LOAD_SECONDS", 5, 1, 120)? as usize;
    let width = opt("LOAD_WIDTH", 4, 1, 32)? as usize;
    assert!(rate * seconds <= 3_000_000 && rate * seconds * width <= 25_000_000);
    let burst = env::var("LOAD_SHAPE")? == "burst";
    let online = env::var("LOAD_LINK")? == "online";
    let path =
        std::path::PathBuf::from(env::var_os("LOAD_OUTPUT").ok_or("isolated output required")?);
    let edge_path =
        Path::new(&env::var_os("OB_EDGE_DIR").ok_or("missing edge directory")?).join("edge.redb");
    assert!(!edge_path.exists() && !path.exists());
    let queue = opt("LOAD_QUEUE", QUEUE as u64, 1, 16384)? as usize;
    let batch = opt("LOAD_BATCH", BATCH as u64, 1, 1024)? as usize;
    LIMITS.set((queue, batch)).unwrap();
    let archive = Archive::start()?.unwrap();
    BATCHES.set(Mutex::new(Vec::new())).ok().unwrap();
    let start = Instant::now() + Duration::from_millis(120);
    let jobs: Vec<_> = (0..N)
        .map(|id| {
            let sink = archive.sink.clone();
            thread::spawn(move || produce(sink, start, id, rate, seconds, width, burst))
        })
        .collect();
    let stamps: Vec<_> = jobs.into_iter().map(|job| job.join().unwrap()).collect();
    let injection = start.elapsed();
    let before = archive.store.current()?;
    // Send the barrier through the same queue. Unlike a UI flush, wait for a free slot.
    let (tx, rx) = mpsc::sync_channel(1);
    archive
        .sink
        .queue
        .send(Message::Flush(tx))
        .map_err(|_| "flush send")?;
    assert!(rx.recv_timeout(Duration::from_secs(15))?);
    let flushed = start.elapsed();
    let local = archive.store.current()?;
    while online
        && archive.store.current()?.pending > 0
        && start.elapsed() < flushed + Duration::from_secs(45)
    {
        thread::sleep(Duration::from_millis(2));
    }
    let ack_time = start.elapsed();
    let s = archive.store.current()?;
    let flags = &archive.sink.signals;
    let missed = flags.missed.load(Ordering::Relaxed);
    let offered = stamps.iter().map(Vec::len).sum::<usize>();
    assert_eq!(offered, rate * seconds);
    assert_eq!(s.last + missed, offered as u64);
    assert_eq!(s.last, s.sealed);
    assert!(flags.write_error.lock().unwrap().is_empty());
    if online {
        assert_eq!(s.ack, s.last)
    } else {
        assert_eq!(s.ack, 0)
    }
    archive.stop();
    // Everything below is outside the measured write and acknowledgment periods.
    let mut batches = std::mem::take(&mut *BATCHES.get().unwrap().lock().unwrap());
    batches.retain(|b| b.count != 0);
    assert_eq!(
        batches.iter().map(|b| b.count).sum::<usize>() as u64,
        s.last
    );
    let mut i = 0;
    let mut next = 1;
    let mut seqs = [0; CHANNELS];
    let mut lags = Vec::with_capacity(s.last as usize);
    let mut high = vec![0u64; seconds];
    let mut accepted = vec![0u64; seconds];
    let mut attempts = vec![0u64; seconds];
    let mut persisted = vec![0u64; seconds];
    let mut inflight = vec![0i64; seconds * 1000 + 1];
    let mut comp = Vec::new();
    let mut verified = 0;
    let bin = |us: u64| ((us / 1_000_000) as usize).min(seconds - 1);
    for v in &stamps {
        for t in v {
            attempts[bin(*t as u64)] += 1;
        }
    }
    while next <= s.last {
        let (m, wire) = archive.store.block(next)?;
        comp.push(m.compress_us);
        if online {
            assert_eq!(archive.verify(next)?["match"], true);
            verified += 1;
        }
        let raw = decode(&wire)?;
        assert_eq!(m.raw, raw.len() as u64);
        for line in raw.split_inclusive(|b| *b == b'\n') {
            let (n, row): (u64, Value) = serde_json::from_slice(line)?;
            assert_eq!(n, next);
            let c = row["channel"].as_u64().unwrap() as usize;
            let seq = row["seq"].as_u64().unwrap() as usize;
            assert!(seq > seqs[c]);
            seqs[c] = seq;
            let a = row["values"].as_array().unwrap();
            assert_eq!(a.len(), width);
            for (p, x) in a.iter().enumerate() {
                assert_eq!(x.as_f64(), Some(reading(seq, c, p)));
            }
            let sent = stamps[c % N][(seq - 1) * 3 + c / N] as u64;
            while batches[i].last < n {
                i += 1
            }
            let end = batches[i].end.duration_since(start).as_micros() as u64;
            let lag = end.checked_sub(sent).unwrap();
            lags.push(lag);
            accepted[bin(sent)] += 1;
            high[bin(sent)] = high[bin(sent)].max(lag);
            persisted[bin(end)] += 1;
            inflight[((sent / 1000) as usize).min(seconds * 1000)] += 1;
            inflight[((end / 1000) as usize).min(seconds * 1000)] -= 1;
            next += 1;
        }
        assert_eq!(m.last + 1, next);
    }
    let mut active = 0;
    let peak = inflight
        .iter()
        .map(|v| {
            active += v;
            active
        })
        .max()
        .unwrap();
    let micros = |a: Instant, b: Instant| b.duration_since(a).as_micros() as u64;
    let flow = flags.flow.lock().unwrap().report();
    assert_eq!(flow["offered"], offered as u64);
    assert_eq!(flow["committed"], s.last);
    assert_eq!(flow["uncommitted"], 0);
    let report = json!({
        "stages":flow,
        "rate":rate,"seconds":seconds,"width":width,"burst":burst,"online":online,
        "queue":queue,"batch":batch,
        "producers":N,"channels":CHANNELS,"level":archive.store.config.level,
        "sent":offered,"lost":missed,"kept":s.last,"ack":s.ack,"blocks":s.blocks,
        "raw":s.raw,"packed":s.stored,"retries":flags.retry.load(Ordering::Relaxed),
        "inject_s":injection.as_secs_f64(),"flush_s":flushed.as_secs_f64(),"ack_s":ack_time.as_secs_f64(),
        "atEnd":before,"atFlush":local,"peakUncommitted1ms":peak,"verified":verified,
        "checkedRows":next-1,"batches":batches.len(),"commitLagUs":dist(lags),"zlibUs":dist(comp),
        "batchUs":dist(batches.iter().map(|b|micros(b.start,b.end)).collect()),
        "commitUs":dist(batches.iter().map(|b|micros(b.commit,b.end)).collect()),
        "perSecond":{"sent":attempts,"kept":accepted,"committed":persisted,"maxLagUs":high}
    });
    std::fs::write(path, serde_json::to_vec_pretty(&report)?)?;
    Ok(())
}
