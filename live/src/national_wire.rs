// SPDX-License-Identifier: Apache-2.0
// OrangeBee local review. Shared verbatim by the service and exported Rust.
// Capped, read-only Modbus exchanges and secondary FT1.2 user-data frames.
// No networking or device writes. The caller owns transport, deadlines and retries.
use std::io::Read;
pub type Check<T> = Result<T, String>;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Wire {
    Rtu,
    Tcp,
    // link, cause (including originator), common address, information object
    Ft([u8; 4]),
    Meter,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Profile {
    pub link: u16,
    pub common: u16,
    pub origin: u8,
    pub function: u8,
    pub addresses: Vec<u32>,
    pub meter: Option<Meter>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Bit,
    Dpi,
    U16,
    I16,
    U32,
    I32,
    Float,
    U32Swap,
    I32Swap,
    FloatSwap,
    MeterBcd,
    MeterInt,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    pub address: u32,
    pub kind: Kind,
    pub decimals: u8,
    pub raw_range: Option<(i32, i32)>,
    pub name: String,
    pub unit: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub address: u32,
    pub name: String,
    pub value: String,
    pub unit: String,
    pub sequence: Option<u8>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub profile: Profile,
    pub transaction: Option<u16>,
    pub cause: Option<u8>,
    pub readings: Vec<Reading>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
struct Cell {
    address: u32,
    raw: i64,
    kind: Kind,
    seq: Option<u8>,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Packet {
    pub profile: Profile,
    pub transaction: Option<u16>,
    pub cause: Option<u8>,
    cells: Vec<Cell>,
    meter_fields: Vec<Field>,
}

pub fn hex_bytes(input: &str) -> Check<Vec<u8>> {
    if input.len() > 2048 {
        return Err("每段十六进制文本限 2048 字符".into());
    }
    let mut buf = Vec::new();
    let mut upper = None;
    for c in input.bytes().filter(|n| !n.is_ascii_whitespace()) {
        let v = (c as char).to_digit(16).ok_or("报文只能包含十六进制字节")? as u8;
        if let Some(hi) = upper.take() {
            buf.push((hi << 4) | v)
        } else {
            upper = Some(v)
        }
    }
    if upper.is_some() || buf.is_empty() || buf.len() > 261 {
        return Err("每帧需 1–261 个完整字节".into());
    }
    Ok(buf)
}
pub(crate) fn rtu_sum(bytes: &[u8]) -> [u8; 2] {
    let mut sum = 0xffff_u16;
    for byte in bytes {
        sum ^= u16::from(*byte);
        for _ in 0..8 {
            sum = (sum >> 1) ^ if sum & 1 != 0 { 0xa001 } else { 0 }
        }
    }
    sum.to_le_bytes()
}
pub(crate) fn ft_sum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |a, b| a.wrapping_add(*b))
}
fn big(b: &[u8]) -> u16 {
    u16::from_be_bytes([b[0], b[1]])
}
fn mb_body(mode: Wire, b: &[u8]) -> Check<(&[u8], Option<u16>)> {
    match mode {
        Wire::Rtu => {
            if !(5..=256).contains(&b.len()) {
                return Err("RTU 帧长度异常".into());
            }
            let (body, sum) = b.split_at(b.len() - 2);
            if sum != rtu_sum(body) {
                return Err("RTU CRC 不符，校验字节应低位在前".into());
            }
            Ok((body, None))
        }
        Wire::Tcp => {
            if !(9..=260).contains(&b.len()) {
                return Err("TCP 报文截断或超长".into());
            }
            if big(&b[2..]) != 0 {
                return Err("MBAP 协议标识应为 0".into());
            }
            if big(&b[4..]) as usize + 6 != b.len() {
                return Err("MBAP 长度与实际字节数不一致".into());
            }
            Ok((&b[6..], Some(big(b))))
        }
        Wire::Ft(_) | Wire::Meter => Err("该接口只接收 Modbus 报文".into()),
    }
}
fn mb_size(fc: u8, count: usize) -> Check<usize> {
    match fc {
        1 | 2 if (1..=128).contains(&count) => Ok(count.div_ceil(8)),
        3 | 4 if (1..=125).contains(&count) => Ok(count * 2),
        1..=4 => Err("本机一次限 1–128 位或 1–125 个寄存器，请分组核对".into()),
        _ => Err(format!("仅接收 01–04 只读请求，已拦截功能码 {fc:02X}")),
    }
}
fn allowed_unit(mode: Wire, s: u16) -> bool {
    match mode {
        Wire::Rtu => (1..=247).contains(&s),
        Wire::Tcp => (1..=247).contains(&s) || s == 255,
        _ => false,
    }
}
fn mb_parse(mode: Wire, request: &[u8], response: &[u8]) -> Check<Packet> {
    let (rq, transaction) = mb_body(mode, request).map_err(|e| format!("请求异常，{e}"))?;
    if rq.len() != 6 {
        return Err("需要一条完整的 Modbus 只读请求".into());
    }
    let link = rq[0] as u16;
    if !allowed_unit(mode, link) {
        return Err("拒绝广播或保留站号".into());
    }
    let function = rq[1];
    let start = big(&rq[2..]) as usize;
    let count = big(&rq[4..]) as usize;
    let size = mb_size(function, count)?;
    if start + count > 65536 {
        return Err("起始地址和数量超出 16 位地址空间".into());
    }
    let (rp, answer_id) = mb_body(mode, response).map_err(|e| format!("响应异常，{e}"))?;
    if transaction != answer_id {
        return Err("请求与响应的事务号不匹配".into());
    }
    if rp[0] != rq[0] {
        return Err("请求与响应站号不一致".into());
    }
    if rp[1] == (function | 0x80) {
        return Err(if rp.len() == 3 {
            format!("设备异常响应 {:02X}，无有效读数", rp[2])
        } else {
            "设备异常响应格式损坏".into()
        });
    }
    if rp[1] != function {
        return Err("请求与响应功能码不一致".into());
    }
    if rp.len() != 3 + size || rp[2] as usize != size {
        return Err("响应字节数与请求数量不一致".into());
    }
    let payload = &rp[3..];
    if function <= 2 && count % 8 != 0 && payload[size - 1] >> (count % 8) != 0 {
        return Err("末字节多余的高位必须为零".into());
    }
    let cells = (0..count)
        .map(|i| {
            let (kind, raw) = if function <= 2 {
                (Kind::Bit, i64::from((payload[i / 8] >> (i % 8)) & 1))
            } else {
                (Kind::U16, i64::from(big(&payload[2 * i..])))
            };
            Cell {
                address: (start + i) as u32,
                raw,
                kind,
                seq: None,
            }
        })
        .collect::<Vec<_>>();
    let profile = Profile {
        link,
        common: 0,
        origin: 0,
        function,
        addresses: cells.iter().map(|c| c.address).collect(),
        meter: None,
    };
    Ok(Packet {
        profile,
        transaction,
        cause: None,
        cells,
        meter_fields: Vec::new(),
    })
}
// No generic command builder. Regenerate only a contiguous read span from a validated profile.
pub(crate) fn mb_request(mode: Wire, p: &Profile, tx: u16) -> Check<Vec<u8>> {
    let n = p.addresses.len();
    mb_size(p.function, n)?;
    if p.meter.is_some()
        || !allowed_unit(mode, p.link)
        || p.common != 0
        || p.origin != 0
        || p.addresses[0] > 65535
        || p.addresses[0] as usize + n > 65536
        || p.addresses
            .iter()
            .enumerate()
            .any(|(i, a)| *a != p.addresses[0] + i as u32)
    {
        return Err("站号或读取区间无效".into());
    }
    let mut b = Vec::with_capacity(12);
    if mode == Wire::Tcp {
        b.extend(tx.to_be_bytes());
        b.extend([0, 0, 0, 6]);
    }
    b.extend([p.link as u8, p.function]);
    b.extend((p.addresses[0] as u16).to_be_bytes());
    b.extend((n as u16).to_be_bytes());
    if mode == Wire::Rtu {
        b.extend(rtu_sum(&b))
    }
    Ok(b)
}
fn little(data: &[u8], at: &mut usize, n: usize) -> Check<u32> {
    let slice = data.get(*at..*at + n).ok_or("远动数据单元截断")?;
    let mut b = [0; 4];
    b[..n].copy_from_slice(slice);
    *at += n;
    Ok(u32::from_le_bytes(b))
}
include!("meter_wire.rs");
pub(crate) fn long_frame(frame: &[u8]) -> Check<&[u8]> {
    if !(14..=261).contains(&frame.len())
        || frame[0] != 0x68
        || frame[3] != 0x68
        || frame[frame.len() - 1] != 0x16
    {
        return Err("需可变长完整数据帧，帧头 68、帧尾 16".into());
    }
    if frame[1] != frame[2] || frame[1] as usize + 6 != frame.len() {
        return Err("FT1.2 双长度或实收长度不一致".into());
    }
    let body = &frame[4..frame.len() - 2];
    let found = frame[frame.len() - 2];
    let want = ft_sum(body);
    if want != found {
        return Err(format!(
            "FT1.2 校验不符，原值 {found:02X}，复算 {want:02X}。请核对原始记录，不自动修复"
        ));
    }
    Ok(body)
}
fn ft_parse(widths: [u8; 4], frame: &[u8]) -> Check<Packet> {
    let [la, ct, ca, io] = widths.map(usize::from);
    if !(1..=2).contains(&la)
        || !(1..=2).contains(&ct)
        || !(1..=2).contains(&ca)
        || !(1..=3).contains(&io)
    {
        return Err("核对链路地址、传送原因、公共地址及信息对象地址的字节数".into());
    }
    let body = long_frame(frame)?;
    // Unbalanced, secondary user data. Permit the access-demand bit (ACD), not DFC.
    if !matches!(body[0], 0x08 | 0x28) {
        return Err("只接收非平衡方式的从站用户数据，拒绝命令或流控中报文".into());
    }
    let mut pos = 1;
    let link = little(body, &mut pos, la)? as u16;
    if u32::from(link) == (1u32 << (8 * la)) - 1 {
        return Err("拒绝广播链路地址".into());
    }
    let function = little(body, &mut pos, 1)? as u8;
    let width = match function {
        1 | 3 => 1,
        11 => 3,
        13 | 15 => 5,
        _ => {
            return Err(format!(
                "暂不解码类型 {function}，只接收无时标的单点、双点、标度值、短浮点和累计量"
            ))
        }
    };
    let vsq = little(body, &mut pos, 1)? as usize;
    let count = vsq & 0x7f;
    let seq = vsq & 0x80 != 0;
    if count == 0 || count > 64 {
        return Err("远动报文一次核对 1–64 个信息对象".into());
    }
    let cot = little(body, &mut pos, ct)?;
    let cause = cot as u8;
    let origin = (cot >> 8) as u8;
    if cause & 0xC0 != 0 {
        return Err("测试或否定标志有效，不作为现场读数".into());
    }
    if !matches!((function,cause),(15,3|37..=41)|(1|3,2|3|20..=36)|(11|13,1..=3|20..=36)) {
        return Err("传送原因不在本次只读范围".into());
    }
    let common = little(body, &mut pos, ca)? as u16;
    if common == 0 || u32::from(common) == (1u32 << (8 * ca)) - 1 {
        return Err("公共地址为零或广播地址".into());
    }
    if body.len() != pos + count * width + if seq { io } else { io * count } {
        return Err("信息对象数量与长度不符，请核对 101 地址宽度和顺序标记".into());
    }
    let mut cells = Vec::with_capacity(count);
    let mut address = 0;
    for i in 0..count {
        if !seq || i == 0 {
            address = little(body, &mut pos, io)?
        } else {
            address += 1
        }
        if address == 0 || address >= 1u32 << (io * 8) {
            return Err("信息对象地址为零或越界".into());
        }
        let data = &body[pos..pos + width];
        pos += width;
        let q = data[width - 1];
        let bad = || format!("信息对象 {address} 品质字 {q:02X} 异常或保留位非零，停止输出");
        let (kind, raw, number) = match function {
            1 => {
                if q > 1 {
                    return Err(bad());
                }
                (Kind::Bit, i64::from(q), None)
            }
            3 => {
                if !matches!(q, 1 | 2) {
                    return Err(bad());
                }
                (Kind::Dpi, i64::from(q), None)
            }
            11 => {
                if q != 0 {
                    return Err(bad());
                }
                (
                    Kind::I16,
                    i64::from(i16::from_le_bytes([data[0], data[1]])),
                    None,
                )
            }
            13 => {
                let f = f32::from_le_bytes([data[0], data[1], data[2], data[3]]);
                if q != 0 || !f.is_finite() {
                    return Err(bad());
                }
                (Kind::Float, i64::from(f.to_bits()), None)
            }
            15 => {
                if q & 0xe0 != 0 {
                    return Err(format!(
                        "累计对象 {address} 有进位、调整或无效标志，须单独复核"
                    ));
                }
                (
                    Kind::I32,
                    i64::from(i32::from_le_bytes([data[0], data[1], data[2], data[3]])),
                    Some(q & 31),
                )
            }
            _ => return Err("未知类型".into()),
        };
        cells.push(Cell {
            address,
            raw,
            kind,
            seq: number,
        });
    }
    cells.sort_by_key(|x| x.address);
    if cells.windows(2).any(|p| p[0].address == p[1].address) {
        return Err("同一报文的信息对象地址重复".into());
    }
    let profile = Profile {
        link,
        common,
        origin,
        function,
        addresses: cells.iter().map(|c| c.address).collect(),
        meter: None,
    };
    Ok(Packet {
        profile,
        transaction: None,
        cause: Some(cause),
        cells,
        meter_fields: Vec::new(),
    })
}
pub(crate) fn inspect(mode: Wire, request: &[u8], response: &[u8]) -> Check<Packet> {
    if mode == Wire::Meter {
        if !request.is_empty() {
            return Err("水表监听不接受任何下行请求".into());
        }
        return meter_parse(response);
    }
    if let Wire::Ft(widths) = mode {
        if !request.is_empty() {
            return Err("远动监听仅允许上行数据".into());
        }
        ft_parse(widths, response)
    } else {
        mb_parse(mode, request, response)
    }
}
fn fixed(value: i64, digits: u8) -> Check<String> {
    if digits > 6 {
        return Err("小数位须为 0–6".into());
    }
    if digits == 0 {
        return Ok(value.to_string());
    }
    let width = digits as usize;
    let m = 10u64.pow(u32::from(digits));
    let a = value.unsigned_abs();
    Ok(format!(
        "{}{}.{:0width$}",
        if value < 0 { "-" } else { "" },
        a / m,
        a % m
    ))
}
impl Packet {
    #[allow(dead_code)] // Also embedded in standalone decoders that have fixed fields.
    pub fn defaults(&self) -> Vec<Field> {
        if self.profile.meter.is_some() {
            return self.meter_fields.clone();
        }
        let mb = self.cause.is_none();
        self.cells
            .iter()
            .map(|c| {
                let (label, unit) = match (mb, self.profile.function) {
                    (true, 1) => ("线圈", "位"),
                    (true, 2) => ("离散输入", "位"),
                    (true, 3) => ("保持寄存器", "原码"),
                    (true, 4) => ("输入寄存器", "原码"),
                    (false, 1) => ("单点", "位"),
                    (false, 3) => ("双点", "状态码"),
                    (false, 11) => ("标度值", "原码"),
                    (false, 13) => ("短浮点", "原值"),
                    _ => ("累计量", "计数"),
                };
                Field {
                    address: c.address,
                    kind: c.kind,
                    decimals: 0,
                    raw_range: None,
                    name: format!("{label} {}", c.address),
                    unit: unit.into(),
                }
            })
            .collect()
    }
    pub fn apply(&self, spec: &[Field]) -> Check<Frame> {
        if self.profile.meter.is_some() && self.meter_fields != spec {
            return Err("水表字段与协议记录不一致".into());
        }
        let mut at = 0;
        let mut readings = Vec::with_capacity(spec.len());
        for f in spec {
            let c = self.cells.get(at).ok_or("定义超出报文范围")?;
            if c.address != f.address {
                return Err(format!(
                    "测点地址 {} 缺失、重复或顺序有误，需按地址递增完整覆盖",
                    c.address
                ));
            }
            let mut raw = c.raw;
            let float = matches!(f.kind, Kind::Float | Kind::FloatSwap);
            if f.decimals != 0 && (float || matches!(f.kind, Kind::Bit | Kind::Dpi)) {
                return Err("状态与浮点值不做隐式缩放".into());
            }
            if f.kind != c.kind {
                if self.cause.is_some() || c.kind != Kind::U16 {
                    return Err("测点定义与报文类型冲突".into());
                }
                raw = match f.kind {
                    Kind::I16 => i64::from(raw as i16),
                    Kind::U32
                    | Kind::U32Swap
                    | Kind::I32
                    | Kind::I32Swap
                    | Kind::Float
                    | Kind::FloatSwap => {
                        at += 1;
                        let d = self.cells.get(at).ok_or("32 位字段缺少第二个寄存器")?;
                        let (hi, lo) =
                            if matches!(f.kind, Kind::U32Swap | Kind::I32Swap | Kind::FloatSwap) {
                                (d.raw, c.raw)
                            } else {
                                (c.raw, d.raw)
                            };
                        let word = (hi << 16) | lo;
                        if matches!(f.kind, Kind::I32 | Kind::I32Swap) {
                            i64::from(word as i32)
                        } else {
                            word
                        }
                    }
                    _ => return Err("寄存器类型与定义不符".into()),
                }
            }
            at += 1;
            if let Some((min, max)) = f.raw_range {
                if self.cause.is_some()
                    || !matches!(f.kind, Kind::U16 | Kind::I16)
                    || !(i64::from(min)..=i64::from(max)).contains(&raw)
                {
                    return Err(format!(
                        "{} 原码 {} 超出厂家有效范围 {}–{}，不能输出为正常读数",
                        f.name, raw, min, max
                    ));
                }
            }
            let value = if float {
                let val = f32::from_bits(raw as u32);
                if !val.is_finite() {
                    return Err("浮点值无效，请检查设备质量和字序".into());
                }
                val.to_string()
            } else {
                fixed(raw, f.decimals)?
            };
            readings.push(Reading {
                address: c.address,
                name: f.name.clone(),
                unit: f.unit.clone(),
                value,
                sequence: c.seq,
            });
        }
        if at != self.cells.len() {
            return Err("点表未覆盖全部数据，不能丢弃其余字段".into());
        }
        Ok(Frame {
            profile: self.profile.clone(),
            transaction: self.transaction,
            cause: self.cause,
            readings,
        })
    }
}
pub fn read_reply<R: Read>(mode: Wire, reader: &mut R) -> Check<Vec<u8>> {
    let mut buf = vec![
        0;
        match mode {
            Wire::Rtu => 3,
            Wire::Tcp => 6,
            Wire::Ft(_) | Wire::Meter => 4,
        }
    ];
    reader
        .read_exact(&mut buf)
        .map_err(|_| "读取报头超时或中断")?;
    let len = match mode {
        Wire::Ft(_) | Wire::Meter => {
            if buf[0] != 0x68 || buf[3] != 0x68 || buf[1] != buf[2] || buf[1] < 8 {
                return Err("长帧头部或长度无效".into());
            }
            buf[1] as usize + 6
        }
        Wire::Tcp => {
            let l = big(&buf[4..]);
            if big(&buf[2..]) != 0 || !(3..=254).contains(&l) {
                return Err("MBAP 头部无效".into());
            }
            l as usize + 6
        }
        Wire::Rtu => {
            if buf[1] & 0x80 != 0 {
                5
            } else {
                if !(1..=4).contains(&buf[1]) || !(1..=250).contains(&buf[2]) {
                    return Err("RTU 功能码或字节数无效".into());
                }
                buf[2] as usize + 5
            }
        }
    };
    let n = buf.len();
    buf.resize(len, 0);
    reader
        .read_exact(&mut buf[n..])
        .map_err(|_| "读取数据超时或中断")?;
    Ok(buf)
}
