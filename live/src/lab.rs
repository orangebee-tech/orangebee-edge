//! Optional, self-contained loopback senders for the portable edition. The
//! standard lab uses TCP. Sample-only routes decode the uploaded data locally.
use crate::bus::R;
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicU16, AtomicU8, Ordering},
    thread,
    time::{Duration, Instant},
};
// Each demo owns all its loopback endpoints. A second instance must never
// observe traffic or fault injection from a different demo workspace.
const DEFAULT_BASE: u16 = 15601;
static ACTIVE_PORTS: [AtomicU16; 3] = [
    AtomicU16::new(DEFAULT_BASE),
    AtomicU16::new(DEFAULT_BASE + 1),
    AtomicU16::new(DEFAULT_BASE + 2),
];
fn slot_base(slot: &str) -> R<u16> {
    match slot {
        "" | "0" => Ok(DEFAULT_BASE),
        "1" => Ok(15611),
        "2" => Ok(15621),
        "3" => Ok(15631),
        "4" => Ok(15641),
        _ => Err("模拟环境编号需为 0、1、2、3 或 4".into()),
    }
}
fn endpoint(index: u16) -> String {
    format!(
        "127.0.0.1:{}",
        ACTIVE_PORTS[index as usize].load(Ordering::Relaxed)
    )
}
static FAULT: AtomicU8 = AtomicU8::new(0);
pub fn fault() -> u8 {
    FAULT.load(Ordering::Relaxed)
}
pub fn set(v: &str) -> R<u8> {
    let n = match v {
        "restore" => 0,
        "bad" => 1,
        "drop" => 2,
        "clock" => 3,
        "toggle" => 4,
        _ => return Err("未知演示场景".into()),
    };
    FAULT.store(n, Ordering::Relaxed);
    Ok(n)
}
pub fn source_ok(s: &crate::field::Source) -> bool {
    if s.sample() {
        return s.validate().is_ok();
    }
    match s.protocol.as_str() {
        "modbus-tcp" => s.endpoint == endpoint(0) || s.endpoint == endpoint(1),
        "http-json" => s.endpoint == endpoint(2),
        _ => false,
    }
}
pub fn seed() -> serde_json::Value {
    let mut cfg: serde_json::Value =
        serde_json::from_str(include_str!("../examples/assembly.json")).unwrap();
    for entry in cfg["connections"].as_array_mut().unwrap() {
        let i = match entry["endpoint"].as_str() {
            Some("127.0.0.1:15601") => 0,
            Some("127.0.0.1:15602") => 1,
            Some("127.0.0.1:15603") => 2,
            _ => continue,
        };
        entry["endpoint"] = serde_json::Value::String(endpoint(i));
    }
    cfg
}
// Remember the three loopback ports for an isolated lab. An existing lab
// must reacquire exactly the same ports or fail closed; its saved connections
// must never be transferred to another process or silently reassigned.
fn bind_ports(ports: [u16; 3]) -> R<Vec<TcpListener>> {
    ports
        .into_iter()
        .map(|port| {
            TcpListener::bind(("127.0.0.1", port)).map_err(|_| {
                if port == 0 {
                    "无法分配本机演示临时端口".into()
                } else {
                    format!("本机演示端口 {port} 正在使用，请选择其他模拟环境")
                }
            })
        })
        .collect()
}
fn demo_listeners(slot: &str, dir: &std::path::Path) -> R<Vec<TcpListener>> {
    if slot != "ephemeral" {
        let b = slot_base(slot)?;
        return bind_ports([b, b + 1, b + 2]);
    }
    let path = dir.join(".lab-ports-v1");
    let invalid = "临时模拟端口记录无效，请检查模拟工程目录";
    match std::fs::symlink_metadata(&path) {
        Ok(meta) => {
            if !meta.is_file() || meta.len() != 6 {
                return Err(invalid.into());
            }
            let mut bytes = [0u8; 6];
            std::fs::File::open(&path)
                .and_then(|mut f| f.read_exact(&mut bytes))
                .map_err(|_| invalid)?;
            let ports = [0, 2, 4].map(|n| u16::from_be_bytes([bytes[n], bytes[n + 1]]));
            if ports.iter().any(|v| *v < 32768)
                || ports[0] == ports[1]
                || ports[1] == ports[2]
                || ports[0] == ports[2]
            {
                return Err(invalid.into());
            }
            bind_ports(ports)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let listeners = bind_ports([0; 3])?;
            let mut bytes = Vec::with_capacity(6);
            for listener in &listeners {
                let port = listener.local_addr().map_err(|_| invalid)?.port();
                if port < 32768 {
                    return Err("本机未分配可用的高位临时端口".into());
                }
                bytes.extend(port.to_be_bytes())
            }
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .and_then(|mut f| {
                    f.write_all(&bytes)?;
                    f.sync_all()
                })
                .map_err(|_| "本机演示端口记录保存失败，停止启动")?;
            Ok(listeners)
        }
        Err(_) => Err(invalid.into()),
    }
}
pub fn start(dir: &std::path::Path) -> R<()> {
    let listeners = demo_listeners(&std::env::var("OB_LAB_SLOT").unwrap_or_default(), dir)?;
    for (i, server) in listeners.iter().enumerate() {
        let port = server
            .local_addr()
            .map_err(|_| "读取本机演示端口失败")?
            .port();
        ACTIVE_PORTS[i].store(port, Ordering::Relaxed);
    }
    let born = Instant::now();
    for (index, server) in listeners.into_iter().enumerate() {
        let port = DEFAULT_BASE + index as u16;
        thread::spawn(move || {
            for mut socket in server.incoming().flatten() {
                let _ = socket.set_read_timeout(Some(Duration::from_secs(7)));
                let _ = socket.set_write_timeout(Some(Duration::from_secs(1)));
                if port == 15603 {
                    http(socket, born)
                } else {
                    mb(&mut socket, port, born)
                }
            }
        });
    }
    Ok(())
}
fn mb(s: &mut TcpStream, port: u16, born: Instant) {
    let mut b = [0u8; 12];
    while s.read_exact(&mut b).is_ok() {
        if b[2..6] != [0, 0, 0, 6] || !matches!(b[7], 1..=4) {
            break;
        }
        let t = born.elapsed().as_secs_f64();
        let n = u16::from_be_bytes([b[10], b[11]]);
        if !(1..=125).contains(&n) {
            break;
        }
        let start = u16::from_be_bytes([b[8], b[9]]);
        let (st, fc) = (b[6], b[7]);
        if port == 15602 && fault() == 2 {
            break;
        }
        let component = (12540. + (t / 5.).floor()) as u32;
        let cycle = 0.5 - 0.5 * (t * std::f64::consts::TAU / 5.).cos();
        let sample = |i| -> Option<u16> {
            let x = match (port, st, fc, i) {
                (15601, 1, 3, 0) => 75. + cycle.powi(4) * 846.,
                (15601, 1, 3, 1) => 40. + cycle * 1642.,
                (15601, 1, 3, 100) => (component >> 16) as f64,
                (15601, 1, 3, 101) => (component & 65535) as f64,
                (15601, 1, 4, 200) => 1360. + 85. * cycle,
                (15601, 1, 4, 201) => 458. + 23. * (t * 0.1).sin(),
                (15601, 2, 3, 0) => 128. + 7. * (t * 0.25).sin(),
                (15601, 2, 3, 1) => 440. + 22. * (t * 0.4).sin(),
                (15601, 2, 3, 2) => 416. + 12. * (t * 0.25).sin(),
                (15602, 1, 3, 20) => 178. + 35. * (t * 0.33).cos(),
                (15602, 1, 3, 21) => {
                    if fault() == 1 {
                        9999.
                    } else {
                        372. + 46. * (t * 0.23).sin()
                    }
                }
                (15602, 1, 3, 36) => ((component - 3) >> 16) as f64,
                (15602, 1, 3, 37) => ((component - 3) & 65535) as f64,
                _ => return None,
            };
            Some(x.round() as u16)
        };
        let values = if (port, st, fc, start, n) == (15601, 2, 2, 0, 2) {
            Some(vec![if fault() == 4 { 1u8 } else { 3u8 }])
        } else if fc <= 2 {
            None
        } else {
            (0..n)
                .map(|i| start.checked_add(i).and_then(sample))
                .collect::<Option<Vec<_>>>()
                .map(|v| v.into_iter().flat_map(u16::to_be_bytes).collect::<Vec<_>>())
        };
        let mut res = b[..4].to_vec();
        if let Some(data) = values {
            res.extend_from_slice(&[0, data.len() as u8 + 3, st, fc, data.len() as u8]);
            res.extend_from_slice(&data)
        } else {
            res.extend_from_slice(&[0, 3, st, fc | 128, 2]);
        }
        if s.write_all(&res).is_err() {
            break;
        }
    }
}
fn http(mut s: TcpStream, born: Instant) {
    let mut buf = vec![];
    let mut b = [0u8; 256];
    while buf.len() < 4096 && !buf.ends_with(b"\r\n\r\n") {
        let Ok(n) = s.read(&mut b) else { return };
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&b[..n])
    }
    if !buf.starts_with(b"GET /telemetry HTTP/") {
        return;
    }
    let t = born.elapsed().as_secs_f64() / 7.;
    let r = |n: f64| (n * 100.).round() / 100.;
    let ts = crate::collect::now().saturating_sub(if fault() == 3 { 15000 } else { 5 });
    let body=serde_json::json!({"source_ms":ts,"outlet":r(0.71+t.sin()*0.04),"power":r(36.+3.*t.cos()),"temperature":r(76.+t.cos()),"flow":r(5.8+0.3*t.cos())}).to_string();
    let _=write!(s,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",body.len(),body);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ephemeral_ports_are_distinct_and_loopback_only() {
        let a = bind_ports([0; 3]).unwrap();
        let b = bind_ports([0; 3]).unwrap();
        let mut used = std::collections::BTreeSet::new();
        for socket in a.iter().chain(b.iter()) {
            let addr = socket.local_addr().unwrap();
            assert!(addr.ip().is_loopback() && addr.port() != 0);
            assert!(used.insert(addr.port()));
        }
        assert_eq!(used.len(), 6);
        assert!(demo_listeners("127.0.0.1:502", std::path::Path::new(".")).is_err());
    }
    #[test]
    fn temporary_lab_reuses_its_own_ports_and_rejects_conflicts() {
        let dir = std::env::temp_dir().join(format!(
            "ob-lab-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        let a = demo_listeners("ephemeral", &dir).unwrap();
        assert!(demo_listeners("ephemeral", &dir).is_err());
        let ports = |sockets: &[TcpListener]| {
            sockets
                .iter()
                .map(|sock| sock.local_addr().unwrap())
                .collect::<Vec<_>>()
        };
        let prev = ports(&a);
        drop(a);
        let b = demo_listeners("ephemeral", &dir).unwrap();
        assert_eq!(prev, ports(&b));
        drop(b);
        let record = dir.join(".lab-ports-v1");
        std::fs::write(&record, [0; 6]).unwrap();
        assert!(demo_listeners("ephemeral", &dir).is_err());
        std::fs::remove_file(&record).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }
    #[test]
    fn demo_slots_are_separate_and_limited_to_local_senders() {
        let mut ports = std::collections::BTreeSet::new();
        for slot in ["0", "1", "2", "3", "4"] {
            let base = slot_base(slot).unwrap();
            for i in 0..3 {
                assert!(ports.insert(base + i));
            }
        }
        assert_eq!(slot_base("4").unwrap(), 15641);
        assert!(slot_base("5").is_err());
        assert!(slot_base("127.0.0.1:502").is_err());
        assert_eq!(slot_base("").unwrap(), DEFAULT_BASE);
        assert_eq!(seed()["connections"][0]["endpoint"], "127.0.0.1:15601");
    }
}

// Build only the data area from the supplied *raw* sample. Never copy a
// reference value into a live reading. Site loading rejects this route.
pub(crate) fn reply(
    d: &crate::bus::Device,
    tags: &[crate::field::Tag],
    tx: u16,
    rtu: bool,
    wire: &mut crate::acquire::Wire,
) -> R<Vec<u8>> {
    let mut bytes = Vec::new();
    for (index, t) in tags.iter().enumerate() {
        let input = &t
            .origin
            .as_ref()
            .and_then(|o| o.example.as_ref())
            .ok_or("缺少可回放样本")?
            .raw;
        let s = input.replace([' ', '-'], "");
        let x = crate::forge::unhex(
            s.strip_prefix("0x")
                .or_else(|| s.strip_prefix("0X"))
                .unwrap_or(&s),
        )?;
        if d.fc <= 2 {
            if index % 8 == 0 {
                bytes.push(0)
            }
            if x.len() != 1 || x[0] > 1 {
                return Err("位样本格式错误".into());
            }
            bytes[index / 8] |= x[0] << (index % 8);
        } else {
            bytes.extend(x)
        }
    }
    if bytes.is_empty() || bytes.len() > 250 {
        return Err("样本帧字节数异常".into());
    }
    let mut response = vec![d.station, d.fc, bytes.len() as u8];
    response.extend(bytes);
    if rtu {
        wire.request = crate::industrial::rtu_frame(d);
        let crc = crc::Crc::<u16>::new(&crc::CRC_16_MODBUS).checksum(&response);
        response.extend_from_slice(&crc.to_le_bytes());
        wire.response = response;
        crate::industrial::from_rtu(d, &wire.response, tx)
    } else {
        wire.request = d.request(tx).to_vec();
        wire.response = tx.to_be_bytes().to_vec();
        wire.response
            .extend_from_slice(&[0, 0, 0, response.len() as u8]);
        wire.response.extend(response);
        Ok(wire.response.clone())
    }
}
