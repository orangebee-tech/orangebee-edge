// OrangeBee Edge -- fixed length, receive-only TCP driver. Apache-2.0
use std::{
    io::Read,
    net::{SocketAddrV4, TcpStream},
    time::{Duration, Instant},
};

#[derive(Clone, Debug)]
pub struct Frame {
    pub size: usize,
    pub prefix: Vec<u8>,
    pub check: String,
}
#[derive(Clone, Debug)]
pub struct Field {
    pub name: String,
    pub unit: String,
    pub offset: usize,
    pub kind: String,
    pub order: String,
    pub scale: f64,
}
pub fn width(k: &str) -> Result<usize, String> {
    match k {
        "u8" | "i8" | "bool" => Ok(1),
        "u16" | "i16" => Ok(2),
        "u32" | "i32" | "f32" => Ok(4),
        _ => Err(format!("不支持的类型 {k}")),
    }
}
pub fn checksum(check: &str, b: &[u8]) -> Result<Option<u8>, String> {
    match check {
        "none" => Ok(None),
        "xor8" => Ok(Some(b.iter().fold(0, |a, x| a ^ x))),
        "sum8" => Ok(Some(b.iter().fold(0u8, |a, x| a.wrapping_add(*x)))),
        _ => Err("仅支持 xor8、sum8 或明确指定 none".into()),
    }
}
impl Frame {
    pub fn payload_end(&self) -> Result<usize, String> {
        let tail = checksum(&self.check, &[])?.is_some() as usize;
        if self.size > 256
            || self.prefix.is_empty()
            || self.prefix.len() > 16
            || self.size <= self.prefix.len() + tail
        {
            return Err("帧头应为 1 至 16 字节，帧长不超过 256 字节且需留出数据区".into());
        }
        Ok(self.size - tail)
    }
    pub fn validate(&self, fields: &[Field]) -> Result<(), String> {
        let end = self.payload_end()?;
        if fields.is_empty() || fields.len() > 32 {
            return Err("需要 1 至 32 个字段".into());
        }
        let mut used = [false; 256];
        for (i, f) in fields.iter().enumerate() {
            let n = width(&f.kind)?;
            if f.offset < self.prefix.len() || f.offset > end || n > end - f.offset {
                return Err(format!("{} 超出数据区", f.name));
            }
            if f.name.trim().is_empty() || fields[..i].iter().any(|p| p.name == f.name) {
                return Err("字段名为空或重复".into());
            }
            if !f.scale.is_finite() || f.scale == 0. || f.kind == "bool" && f.scale != 1. {
                return Err(format!("{} 倍率无效", f.name));
            }
            if f.order != "BE" && (n == 1 || f.order != "LE") {
                return Err(format!("{} 字节序无效", f.name));
            }
            for slot in &mut used[f.offset..f.offset + n] {
                if *slot {
                    return Err(format!("{} 和其他字段重叠", f.name));
                }
                *slot = true;
            }
        }
        Ok(())
    }
    pub fn verify(&self, data: &[u8]) -> Result<(), String> {
        let end = self.payload_end()?;
        if data.len() != self.size {
            return Err(format!(
                "长度应为 {} 字节，实际 {} 字节",
                self.size,
                data.len()
            ));
        }
        if !data.starts_with(&self.prefix) {
            return Err("帧头不匹配".into());
        }
        if let Some(target) = checksum(&self.check, &data[..end])? {
            if target != data[end] {
                return Err(format!(
                    "{} 校验失败，字节 {end} 应为 {target:02X}，实际 {:02X}",
                    self.check, data[end]
                ));
            }
        }
        Ok(())
    }
    pub fn decode(&self, fields: &[Field], data: &[u8]) -> Result<Vec<Option<f64>>, String> {
        self.validate(fields)?;
        self.verify(data)?;
        Ok(fields.iter().map(|f| f.value(data)).collect())
    }
    // A fresh connection for each snapshot. No application bytes are sent.
    pub fn receive(
        &self,
        addr: SocketAddrV4,
        fields: &[Field],
        timeout: Duration,
    ) -> Result<Vec<Option<f64>>, String> {
        self.validate(fields)?;
        let start = Instant::now();
        let mut stream = TcpStream::connect_timeout(&addr.into(), timeout)
            .map_err(|_| "连接失败，检查推送服务")?;
        let data = self.read_from(&mut stream, timeout, start)?;
        self.decode(fields, &data)
    }
    pub fn read_from(
        &self,
        stream: &mut TcpStream,
        timeout: Duration,
        start: Instant,
    ) -> Result<Vec<u8>, String> {
        self.payload_end()?;
        let mut data = [0u8; 256];
        let mut n = 0;
        while n < self.size {
            let left = timeout.checked_sub(start.elapsed()).ok_or("等待推送超时")?;
            stream
                .set_read_timeout(Some(left))
                .map_err(|_| "等待推送超时")?;
            let got = stream
                .read(&mut data[n..self.size])
                .map_err(|_| "未及时收到完整帧")?;
            if got == 0 {
                return Err(format!("帧被截断，收到 {n}/{} 字节", self.size));
            }
            n += got;
        }
        Ok(data[..n].to_vec())
    }
}
impl Field {
    pub fn value(&self, data: &[u8]) -> Option<f64> {
        let n = width(&self.kind).ok()?;
        let bytes = data.get(self.offset..)?.get(..n)?;
        let mut b = [0; 4];
        b[..n].copy_from_slice(bytes);
        if self.order == "LE" {
            b[..n].reverse()
        }
        let pair = [b[0], b[1]];
        let raw = match self.kind.as_str() {
            "bool" if b[0] <= 1 => b[0] as f64,
            "u8" => b[0] as f64,
            "i8" => b[0] as i8 as f64,
            "u16" => u16::from_be_bytes(pair) as f64,
            "i16" => i16::from_be_bytes(pair) as f64,
            "u32" => u32::from_be_bytes(b) as f64,
            "i32" => i32::from_be_bytes(b) as f64,
            "f32" => f32::from_be_bytes(b) as f64,
            _ => return None,
        };
        let y = raw * self.scale;
        y.is_finite().then_some(y)
    }
}
