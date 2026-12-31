//! Fixed read-only Modbus TCP or HTTP JSON profile.
use crate::wire::{Field, Frame};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{SocketAddrV4, TcpStream},
    time::{Duration, Instant},
};
pub type R<T> = Result<T, String>;
pub const WAIT: Duration = Duration::from_millis(1400);
#[derive(Clone)]
pub struct Point {
    pub key: String,
    pub name: String,
    pub unit: String,
    pub offset: u16,
    pub kind: String,
    pub scale: f64,
    pub bias: f64,
    pub order: String,
}
#[derive(Clone)]
pub struct Device {
    pub name: String,
    pub addr: SocketAddrV4,
    pub station: u8,
    pub fc: u8,
    pub start: u16,
    pub count: u16,
    pub interval: u64,
    pub points: Vec<Point>,
    pub bench: bool,
    pub path: String,
    pub wire: Option<Frame>,
    pub plan: Option<std::sync::Arc<crate::field::Plan>>,
}
fn num(v: &Value, key: &str, lo: u64, hi: u64) -> R<u64> {
    v[key]
        .as_u64()
        .filter(|x| (lo..=hi).contains(x))
        .ok_or_else(|| format!("参数 {key} 需要在 {lo} 到 {hi} 之间"))
}
fn text(v: &Value, key: &str) -> R<String> {
    v[key]
        .as_str()
        .filter(|s| {
            !s.trim().is_empty() && s.chars().count() <= 48 && !s.chars().any(char::is_control)
        })
        .map(str::to_string)
        .ok_or_else(|| format!("{key} 为空或过长"))
}
impl Device {
    pub fn parse(v: &Value, bench: bool) -> R<Self> {
        let name = text(v, "name")?;
        let addr: SocketAddrV4 = text(v, "endpoint")?
            .parse()
            .map_err(|_| "endpoint 必须是 IPv4:端口")?;
        if addr.port() == 0
            || addr.ip().is_unspecified()
            || addr.ip().is_multicast()
            || addr.ip().is_broadcast()
        {
            return Err("无效的单设备地址".into());
        }
        if v["protocol"] == "tcp-frame" {
            let spec = Frame {
                size: num(v, "size", 2, 256)? as usize,
                prefix: crate::forge::unhex(&text(v, "header")?)?,
                check: text(v, "checksum")?,
            };
            let list = v["points"].as_array().ok_or("缺少字段表")?;
            if list.len() > 32 {
                return Err("字段超过 32 个".into());
            }
            let mut points = vec![];
            for p in list {
                points.push(Point {
                    name: text(p, "name")?,
                    unit: text(p, "unit")?,
                    key: String::new(),
                    offset: num(p, "offset", 0, 255)? as u16,
                    kind: text(p, "type")?,
                    order: text(p, "order")?,
                    scale: p["scale"].as_f64().ok_or("请提供倍率")?,
                    bias: 0.,
                });
            }
            let d = Self {
                name,
                addr,
                bench,
                station: 0,
                fc: 0,
                start: 0,
                count: spec.size as u16,
                interval: num(v, "period_ms", 500, 60000)?,
                path: String::new(),
                points,
                wire: Some(spec),
                plan: None,
            };
            d.wire.as_ref().unwrap().validate(&d.fields())?;
            return Ok(d);
        }
        let http = match v.get("protocol").and_then(Value::as_str) {
            Some("http-json") => true,
            Some("modbus-tcp") => false,
            None if v.get("protocol").is_none() => false,
            _ => return Err("未知协议".into()),
        };
        let path = if http {
            let p = text(v, "path")?;
            if !p.starts_with('/')
                || p.contains("//")
                || p.contains("..")
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
            {
                return Err("仅支持固定 HTTP 路径".into());
            }
            p
        } else {
            String::new()
        };
        let (station, fc, start, count) = if http {
            (
                0,
                0,
                0,
                v["points"].as_array().map_or(0, |p| p.len()) as u16,
            )
        } else {
            (
                num(v, "station", 0, 255)? as u8,
                num(v, "function", 1, 4)? as u8,
                num(v, "start", 0, 65535)? as u16,
                num(v, "count", 1, 125)? as u16,
            )
        };
        if start as u32 + count as u32 > 65536 {
            return Err("寄存器范围越界".into());
        }
        let interval = num(v, "period_ms", 500, 60000)?;
        let list = v["points"]
            .as_array()
            .filter(|p| !p.is_empty() && p.len() <= 125)
            .ok_or("points 需要 1 到 125 个测点")?;
        let mut used = vec![false; count as usize];
        let mut points = Vec::<Point>::new();
        for (pos, p) in list.iter().enumerate() {
            let name = text(p, "name")?;
            if points.iter().any(|x| x.name == name) {
                return Err("点位名称重复".into());
            }
            let unit = text(p, "unit")?;
            let offset = if http {
                pos as u16
            } else {
                num(p, "offset", 0, 65535)? as u16
            };
            let key = if http {
                let k = text(p, "key")?;
                if !k.starts_with('/') || points.iter().any(|p| p.key == k) {
                    return Err("JSON 指针需以 / 开头且不可重复".into());
                }
                k
            } else {
                String::new()
            };
            let kind = text(p, "type")?;
            if fc == 1 || fc == 2 {
                if p.get("order").is_some_and(|v| v != "AB") {
                    return Err("位读取不支持字节交换".into());
                }
                if kind != "bool" {
                    return Err("位读取仅支持 bool".into());
                }
            }
            let width = if http {
                if !matches!(kind.as_str(), "number" | "bool") {
                    return Err("JSON 类型应为 number 或 bool".into());
                }
                1
            } else {
                match kind.as_str() {
                    "u16" | "i16" | "bool" => 1,
                    "u32" | "i32" | "f32" => 2,
                    _ => return Err("不支持的解码类型".into()),
                }
            };
            let order = if http {
                String::new()
            } else if p.get("order").is_some() {
                text(p, "order")?
            } else if width == 1 {
                "AB".into()
            } else {
                return Err("32 位数据请显式提供 order".into());
            };
            if !http
                && !matches!(
                    (width, order.as_str()),
                    (1, "AB" | "BA") | (2, "ABCD" | "CDAB" | "BADC" | "DCBA")
                )
            {
                return Err("字节序不匹配".into());
            }
            let idx = offset.checked_sub(start).ok_or("测点在读取范围之前")? as usize;
            for flag in used.get_mut(idx..idx + width).ok_or("测点超出读取范围")? {
                if *flag {
                    return Err("测点占用的寄存器有重叠".into());
                }
                *flag = true;
            }
            let factor = |k: &str, default: f64| {
                p.get(k)
                    .map_or(Some(default), Value::as_f64)
                    .filter(|x| x.is_finite())
                    .ok_or("无效缩放系数")
            };
            let scale = factor("scale", 1.)?;
            let bias = factor("bias", 0.)?;
            if scale == 0. || kind == "bool" && (scale != 1. || bias != 0.) {
                return Err("类型和缩放系数不匹配".into());
            }
            points.push(Point {
                key,
                name,
                unit,
                offset,
                kind,
                scale,
                bias,
                order,
            });
        }
        if used.contains(&false) {
            return Err("只允许读取点表明确覆盖的连续寄存器，请修正空洞".into());
        }
        Ok(Self {
            wire: None,
            plan: None,
            path,
            name,
            addr,
            station,
            fc,
            start,
            count,
            interval,
            points,
            bench,
        })
    }
    pub fn fields(&self) -> Vec<Field> {
        self.points
            .iter()
            .map(|p| Field {
                name: p.name.clone(),
                unit: p.unit.clone(),
                offset: p.offset as usize,
                kind: p.kind.clone(),
                order: p.order.clone(),
                scale: p.scale,
            })
            .collect()
    }
    pub fn public(&self) -> Value {
        if let Some(p) = &self.plan {
            return p.profile.clone();
        }
        if let Some(f) = &self.wire {
            return json!({"protocol":"tcp-frame","name":self.name,"endpoint":self.addr.to_string(),"bench":self.bench,
            "period_ms":self.interval,"size":f.size,"header":crate::forge::hex(&f.prefix),"checksum":f.check,
            "points":self.points.iter().map(|p|json!({"name":p.name,"unit":p.unit,"offset":p.offset,"type":p.kind,"order":p.order,"scale":p.scale})).collect::<Vec<_>>()});
        }
        if self.fc == 0 {
            return json!({"protocol":"http-json","name":self.name,"endpoint":self.addr.to_string(),"path":self.path,"period_ms":self.interval,"bench":self.bench,"points":self.points.iter().map(|p|json!({"name":p.name,"key":p.key,"type":p.kind,"unit":p.unit,"scale":p.scale,"bias":p.bias})).collect::<Vec<_>>()});
        }
        json!({"name":self.name,"endpoint":self.addr.to_string(),"station":self.station,"function":self.fc,"start":self.start,"count":self.count,"period_ms":self.interval,"bench":self.bench,
        "points":self.points.iter().map(|p|json!({"name":p.name,"unit":p.unit,"offset":p.offset,"type":p.kind,"order":p.order,"scale":p.scale,"bias":p.bias})).collect::<Vec<_>>()})
    }
    pub fn request(&self, tx: u16) -> [u8; 12] {
        let [a, b] = tx.to_be_bytes();
        let [x, y] = self.start.to_be_bytes();
        let [c, d] = self.count.to_be_bytes();
        [a, b, 0, 0, 0, 6, self.station, self.fc, x, y, c, d]
    }
    pub fn decode(&self, frame: &[u8], tx: u16) -> R<Vec<Option<f64>>> {
        self.decode_sample(frame, tx, None)
    }
    pub fn decode_sample(
        &self,
        frame: &[u8],
        tx: u16,
        mut raw_out: Option<&mut Vec<Option<f64>>>,
    ) -> R<Vec<Option<f64>>> {
        if frame.len() < 9
            || frame[..2] != tx.to_be_bytes()
            || frame[2..4] != [0, 0]
            || frame[6] != self.station
            || u16::from_be_bytes([frame[4], frame[5]]) as usize + 6 != frame.len()
        {
            return Err("响应事务号、协议、站号或长度不匹配".into());
        }
        if frame[7] == (self.fc | 0x80) && frame.len() == 9 {
            return Err(format!("设备异常码 0x{:02X}", frame[8]));
        }
        if frame[7] != self.fc
            || frame[8] as u16
                != (if self.fc <= 2 {
                    self.count.div_ceil(8)
                } else {
                    self.count * 2
                })
            || frame.len() != 9 + frame[8] as usize
        {
            return Err("响应功能码或数据长度不符".into());
        }
        Ok(self
            .points
            .iter()
            .map(|p| {
                if let Some(dst) = &mut raw_out {
                    dst.push(None);
                }
                if self.fc <= 2 {
                    let bit = (p.offset - self.start) as usize;
                    let raw = ((frame[9 + bit / 8] >> (bit % 8)) & 1) as f64;
                    if let Some(dst) = &mut raw_out {
                        *dst.last_mut().unwrap() = Some(raw)
                    }
                    return Some(raw);
                }
                let i = 9 + 2 * (p.offset - self.start) as usize;
                let mut b = [0u8; 4];
                for (j, k) in p.order.bytes().enumerate() {
                    b[j] = frame[i + (k - b'A') as usize];
                }
                let pair = [b[0], b[1]];
                let raw = match p.kind.as_str() {
                    "u16" => u16::from_be_bytes(pair) as f64,
                    "i16" => i16::from_be_bytes(pair) as f64,
                    "u32" => u32::from_be_bytes(b) as f64,
                    "i32" => i32::from_be_bytes(b) as f64,
                    "f32" => f32::from_be_bytes(b) as f64,
                    "bool" => match u16::from_be_bytes(pair) {
                        0 => 0.,
                        1 => 1.,
                        _ => return None,
                    },
                    _ => return None,
                };
                if let Some(dst) = &mut raw_out {
                    *dst.last_mut().unwrap() = raw.is_finite().then_some(raw)
                }
                let value = raw * p.scale + p.bias;
                value.is_finite().then_some(value)
            })
            .collect())
    }
    pub fn from_json(&self, v: &Value) -> Vec<Option<f64>> {
        self.points
            .iter()
            .map(|p| {
                let x = v.pointer(&p.key)?;
                let raw = if p.kind == "bool" {
                    if x.as_bool()? {
                        1.
                    } else {
                        0.
                    }
                } else {
                    x.as_f64()?
                };
                let value = raw * p.scale + p.bias;
                value.is_finite().then_some(value)
            })
            .collect()
    }
    pub fn poll(&self, socket: &mut Option<TcpStream>, tx: u16) -> R<Vec<Option<f64>>> {
        if let Some(f) = &self.wire {
            return f.receive(self.addr, &self.fields(), WAIT);
        }
        if self.fc == 0 {
            return Ok(self.from_json(&self.http()?));
        }
        self.decode(&self.modbus(socket, tx)?, tx)
    }
    pub fn http(&self) -> R<Value> {
        let client: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(WAIT))
            .proxy(None)
            .max_redirects(0)
            .build()
            .into();
        let mut r = client
            .get(format!("http://{}{}", self.addr, self.path))
            .header("Accept", "application/json")
            .call()
            .map_err(|_| "HTTP 请求失败，检查地址和路径")?;
        if r.status() != 200 {
            return Err(format!("HTTP {}，已拒绝跳转或非正常响应", r.status()));
        }
        let buf = r
            .body_mut()
            .with_config()
            .limit(65536)
            .read_to_vec()
            .map_err(|_| "HTTP 响应超时或超过 64 KiB")?;
        serde_json::from_slice(&buf).map_err(|_| "响应不是有效 JSON".into())
    }
    pub fn modbus(&self, socket: &mut Option<TcpStream>, tx: u16) -> R<Vec<u8>> {
        let start = Instant::now();
        if socket.is_none() {
            let s = TcpStream::connect_timeout(&self.addr.into(), WAIT)
                .map_err(|_| "连接失败，核对设备与端口")?;
            s.set_write_timeout(Some(WAIT))
                .map_err(|_| "设置超时失败")?;
            *socket = Some(s);
        }
        let s = socket.as_mut().unwrap();
        s.write_all(&self.request(tx)).map_err(|_| "请求未送达")?;
        let mut frame = [0u8; 260];
        let mut n = 0;
        let mut len = 7;
        while n < len {
            let wait = WAIT.checked_sub(start.elapsed()).ok_or("响应超时")?;
            s.set_read_timeout(Some(wait)).map_err(|_| "响应超时")?;
            let got = s
                .read(&mut frame[n..len])
                .map_err(|_| "读取超时或连接已中断")?;
            if got == 0 {
                return Err("对端已断开".into());
            }
            n += got;
            if n == 7 {
                len = 6 + u16::from_be_bytes([frame[4], frame[5]]) as usize;
                if !(9..=260).contains(&len) {
                    return Err("非法响应长度".into());
                }
            }
        }
        Ok(frame[..len].to_vec())
    }
}
#[cfg(test)]
pub fn demo_config(port: u16) -> Value {
    json!({"name":"ST02 焊装测试台","endpoint":format!("127.0.0.1:{port}"),"station":1,"function":3,"start":0,"count":5,"period_ms":1000,
 "points":[{"name":"A 枪温度","offset":0,"type":"i16","unit":"°C","scale":0.1},
 {"name":"B 枪温度","offset":1,"type":"i16","unit":"°C","scale":0.1},
 {"name":"生产节拍","offset":2,"type":"u16","unit":"s","scale":0.1},
 {"name":"累计件数","offset":3,"type":"u16","unit":"件"},
 {"name":"运行状态","offset":4,"type":"bool","unit":"-"}]})
}
