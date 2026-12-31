use crate::{
    bus::{Device, R, WAIT},
    collect::State,
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

pub struct Channel {
    pub dev: Arc<Device>,
    pub state: Arc<Mutex<State>>,
    pub info: Value,
}
impl Channel {
    pub fn new(d: Device, fault: Arc<AtomicU8>, info: Value) -> Self {
        Self {
            state: Arc::new(Mutex::new(State::new(&d, fault))),
            dev: Arc::new(d),
            info,
        }
    }
}
pub fn configured(v: &Value) -> R<Vec<Channel>> {
    if v.get("schema").is_some() || v.get("groups").is_some() {
        return crate::field::Project::parse(v)?.compile();
    }
    let inputs = match v.as_array() {
        Some(a) => a.as_slice(),
        None => std::slice::from_ref(v),
    };
    if !(1..=24).contains(&inputs.len()) {
        return Err("需要 1 至 24 个独立通道".into());
    }
    let mut channels = Vec::<Channel>::new();
    for (i, c) in inputs.iter().enumerate() {
        let d = Device::parse(c, false).map_err(|err| format!("第 {} 台设备，{err}", i + 1))?;
        if channels.iter().any(|x| x.dev.name == d.name) {
            return Err("同一批设备名称不可重复".into());
        }
        if d.public().to_string().len() > 28000 {
            return Err("单台点表过大，请缩短名称或拆分".into());
        }
        let info = json!({"title":d.name,"group":"现场配置","id":"plc","keywords":""});
        channels.push(Channel::new(d, Arc::new(AtomicU8::new(0)), info));
    }
    Ok(channels)
}
pub fn benches() -> R<Vec<Channel>> {
    let recipes: Vec<Value> =
        serde_json::from_str(include_str!("../catalog.json")).map_err(|_| "模板无效")?;
    recipes
        .into_iter()
        .map(|mut row| {
            let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "无法启动本机测试台")?;
            let mut config = row["config"].take();
            config["endpoint"] = json!(listener.local_addr().unwrap().to_string());
            let d = Device::parse(&config, true)?;
            let signals: Vec<[f64; 2]> =
                serde_json::from_value(row["signals"].take()).map_err(|_| "信号无效")?;
            if signals.len() != d.points.len() {
                return Err("信号数量错误".into());
            }
            let fault = Arc::new(AtomicU8::new(0));
            let channel = Channel::new(d.clone(), fault.clone(), row);
            thread::spawn(move || serve(listener, d, signals, fault));
            Ok(channel)
        })
        .collect()
}
fn serve(listener: TcpListener, d: Device, signals: Vec<[f64; 2]>, fault: Arc<AtomicU8>) {
    let born = Instant::now();
    for mut conn in listener.incoming().flatten() {
        let _ = conn.set_read_timeout(Some(Duration::from_secs(65)));
        let _ = conn.set_write_timeout(Some(WAIT));
        loop {
            let mut req = [0; 12];
            if conn.read_exact(&mut req).is_err() {
                break;
            }
            if d.fc == 0 {
                let mut head = req.to_vec();
                let mut b = [0];
                while !head.ends_with(b"\r\n\r\n") && head.len() < 4096 {
                    if conn.read_exact(&mut b).is_err() {
                        break;
                    }
                    head.push(b[0]);
                }
                if !head.starts_with(format!("GET {} HTTP/1.", d.path).as_bytes()) {
                    break;
                }
            } else if req[2..] != d.request(0)[2..] {
                break;
            }
            let bad = fault.load(Ordering::Relaxed);
            if bad == 1 {
                break;
            }
            let t = born.elapsed().as_secs_f64();
            let mut body = vec![];
            let mut obj = json!({"data":{}});
            for (i, (p, [base, amp])) in d.points.iter().zip(&signals).enumerate() {
                let mut x =
                    base + amp * (0.8 * (t / (5. + i as f64)).sin() + 0.2 * (t / 1.7).cos());
                if p.name.starts_with("累计") || p.name == "检测件数" {
                    x += (t / 56.).floor()
                }
                if p.kind == "bool"
                    && p.name != "运行状态"
                    && (t / (4. + i as f64)).floor() as u64 % 2 == 1
                {
                    x = 1. - x;
                }
                let invalid = bad == 2 && i + 1 == d.points.len();
                if d.fc == 0 {
                    obj["data"][&p.key[6..]] = if invalid {
                        Value::Null
                    } else if p.kind == "bool" {
                        json!(x == 1.)
                    } else {
                        json!((x * 10.).round() / 10.)
                    };
                } else if d.fc <= 2 {
                    if i % 8 == 0 {
                        body.push(0u8)
                    }
                    body[i / 8] |= (x as u8) << (i % 8)
                } else {
                    match p.kind.as_str() {
                        "f32" => body.extend_from_slice(&(x as f32).to_be_bytes()),
                        "u32" => body.extend_from_slice(&(x as u32).to_be_bytes()),
                        _ => body
                            .extend_from_slice(&(if invalid { 9 } else { x as i16 }).to_be_bytes()),
                    }
                }
            }
            if d.fc == 0 {
                let json = obj.to_string();
                let _=write!(conn,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",json.len(),json);
                break;
            }
            let mut packet = vec![
                req[0],
                req[1],
                0,
                0,
                0,
                3 + body.len() as u8,
                d.station,
                d.fc,
                body.len() as u8,
            ];
            packet.extend(body);
            if conn.write_all(&packet).is_err() {
                break;
            }
        }
    }
}
