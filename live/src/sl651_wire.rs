// SPDX-License-Identifier: Apache-2.0
// OrangeBee SL/T 651-2014 HEX uplinks. Input only. One reporting station per profile.
// This is a deliberately bounded single-block subset, not a centre-station server.
use std::io::Read;

#[derive(Clone, Debug, PartialEq)]
pub struct Element {
    pub code: u8,
    pub definition: u8,
    pub offset: usize,
    pub name: &'static str,
    pub unit: &'static str,
    // Exact decimal text preserves the instrument's resolution. None is never zero.
    pub value: Option<String>,
    pub encoding: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Observation {
    pub center: u8,
    pub station: [u8; 5],
    pub class: u8,
    pub function: u8,
    pub sequence: u16,
    pub sent: String,
    pub observed: String,
    pub elements: Vec<Element>,
}
pub type Result651<T> = Result<T, String>;

pub fn crc16(data: &[u8]) -> u16 {
    let mut crc = 0xffff_u16;
    for &v in data {
        crc ^= u16::from(v);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xa001
            } else {
                crc >> 1
            };
        }
    }
    crc
}

pub fn from_hex(s: &str) -> Result651<Vec<u8>> {
    if s.len() > 16384 {
        return Err("单条输入过长".into());
    }
    let mut bytes = Vec::new();
    let mut high = None;
    for b in s.bytes().filter(|c| !c.is_ascii_whitespace()) {
        let nibble = (b as char).to_digit(16).ok_or("报文含非十六进制字符")? as u8;
        if let Some(hi) = high.take() {
            bytes.push((hi << 4) | nibble)
        } else {
            high = Some(nibble)
        }
        if bytes.len() > 4112 {
            return Err("超出单帧长度上限".into());
        }
    }
    if high.is_some() || bytes.is_empty() {
        return Err("请提供完整的十六进制字节对".into());
    }
    Ok(bytes)
}

fn size(header: &[u8]) -> Result651<usize> {
    if header.len() < 14 {
        return Err("报头截断，至少需要 14 字节".into());
    }
    if header[..2] != [0x7e, 0x7e] {
        return Err("帧头必须为 7E 7E".into());
    }
    if header[11] >> 4 != 0 {
        return Err("仅解析上行报文，不使用下行命令或确认报文".into());
    }
    if !matches!(header[10], 0x30 | 0x32 | 0x33) {
        return Err(format!(
            "暂不支持功能码 {:02X}H。仅支持测试、定时、加报单包",
            header[10]
        ));
    }
    if header[13] != 2 {
        return Err("仅支持起始符 02 的单包报文".into());
    }
    let count = u16::from_be_bytes([header[11], header[12]]) as usize;
    if count < 26 {
        return Err("正文长度过小，缺少测站、观测时间或要素".into());
    }
    Ok(count + 17)
}

// One bounded frame per call. No reading past the declared frame and no replies.
// The transport owner sets its own read deadline and closes on framing errors.
pub fn read_frame<R: Read>(reader: &mut R) -> Result651<Vec<u8>> {
    let mut head = [0u8; 14];
    reader.read_exact(&mut head).map_err(|_| "报头未收齐")?;
    let mut frame = vec![0; size(&head)?];
    frame[..14].copy_from_slice(&head);
    reader
        .read_exact(&mut frame[14..])
        .map_err(|_| "正文或校验区未收齐")?;
    Ok(frame)
}

fn pair(b: u8) -> Result651<u8> {
    if b >> 4 > 9 || b & 15 > 9 {
        return Err("无效 BCD 数字".into());
    }
    Ok((b >> 4) * 10 + (b & 15))
}

fn timestamp(raw: &[u8]) -> Result651<String> {
    let mut d = [0u8; 6];
    for (n, b) in raw.iter().enumerate() {
        d[n] = pair(*b)?
    }
    // The test workspace resolves 2-digit years in 2000..=2099, without a timezone shift.
    let max = match d[1] {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if d[0] % 4 == 0 => 29,
        2 => 28,
        _ => 0,
    };
    if d[2] == 0 || d[2] > max || d[3] > 23 || d[4] > 59 || d[5] > 59 {
        return Err("日期或时间超出范围".into());
    }
    let time = format!(
        "20{:02}-{:02}-{:02} {:02}:{:02}",
        d[0], d[1], d[2], d[3], d[4]
    );
    Ok(if raw.len() == 6 {
        format!("{time}:{:02}", d[5])
    } else {
        time
    })
}

fn decimal(raw: &[u8], scale: usize, signed: bool) -> Result651<String> {
    let negative = raw.first() == Some(&0xff);
    let digits = if negative { &raw[1..] } else { raw };
    if negative && !signed {
        return Err("该要素不接受负值".into());
    }
    if digits.is_empty() || digits.len() * 2 <= scale {
        return Err("数值宽度与小数位不符".into());
    }
    let mut s = String::with_capacity(2 * digits.len() + 2);
    for &b in digits {
        pair(b)?;
        s.push(char::from(b'0' + (b >> 4)));
        s.push(char::from(b'0' + (b & 15)));
    }
    let cut = s.len() - scale;
    let integral = s[..cut].trim_start_matches('0');
    let prefix = if negative && s.bytes().any(|x| x != b'0') {
        "-"
    } else {
        ""
    };
    let mut v = format!(
        "{}{}",
        prefix,
        if integral.is_empty() { "0" } else { integral }
    );
    if scale > 0 {
        v.push('.');
        v.push_str(&s[cut..])
    }
    Ok(v)
}

pub fn known(code: u8) -> Option<(&'static str, &'static str)> {
    Some(match code {
        0x1a => ("1小时降水量", "mm"),
        0x1b => ("2小时降水量", "mm"),
        0x1c => ("3小时降水量", "mm"),
        0x1d => ("6小时降水量", "mm"),
        0x1e => ("12小时降水量", "mm"),
        0x21 => ("1分钟雨量", "mm"),
        0x22 => ("5分钟雨量", "mm"),
        0x23 => ("10分钟雨量", "mm"),
        0x24 => ("30分钟雨量", "mm"),
        0x25 => ("暴雨量", "mm"),
        0x29 => ("取排水口流量 2", "m³/s"),
        0x2a => ("取排水口流量 3", "m³/s"),
        0x2b => ("取排水口流量 4", "m³/s"),
        0x2c => ("取排水口流量 5", "m³/s"),
        0x2d => ("取排水口流量 6", "m³/s"),
        0x2e => ("取排水口流量 7", "m³/s"),
        0x2f => ("取排水口流量 8", "m³/s"),
        0x30 => ("总出库流量", "m³/s"),
        0x31 => ("输水流量", "m³/s"),
        0x37 => ("当前瞬时流速", "m/s"),
        0x1f => ("日降水量", "mm"),
        0x20 => ("当前降水量", "mm"),
        0x26 => ("累计降水量", "mm"),
        0x27 => ("瞬时流量", "m³/s"),
        0x28 => ("取排水口流量 1", "m³/s"),
        0x36 => ("断面平均流速", "m/s"),
        0x38 => ("电压", "V"),
        0x39 => ("水位", "m"),
        0x3a => ("下水位", "m"),
        0x3b => ("上水位", "m"),
        0x45 => ("遥测站状态字", "HEX"),
        _ => return None,
    })
}

// Numeric private fields may be explicitly labelled in a document. No supplied
// expressions, callbacks or executable code are accepted.
pub fn private_code(code: u8) -> bool {
    matches!(code, 0x7a | 0xc0..=0xef)
}
pub type Extension = (u8, u8);

fn element(
    code: u8,
    def: u8,
    offset: usize,
    raw: &[u8],
    custom: &[Extension],
) -> Result651<Element> {
    let ext = custom.contains(&(code, def)) && private_code(code);
    let Some((name, unit)) = known(code).or_else(|| ext.then_some(("厂家扩展", ""))) else {
        return Ok(Element {
            code,
            definition: def,
            offset,
            name: "待确认要素",
            unit: "",
            value: None,
            encoding: "unknown",
        });
    };
    let decimals = (def & 7) as usize;
    let (encoding, value) = if code == 0x45 {
        if def != 0x20 {
            return Err("状态字应为 4 字节 HEX".into());
        }
        (
            "HEX",
            Some(raw.iter().map(|b| format!("{b:02X}")).collect::<String>()),
        )
    } else {
        let valid = match code {
            0x39..=0x3b => matches!(decimals, 2 | 3) && (3..=5).contains(&raw.len()),
            0x38 => def == 0x12,
            0x1a..=0x26 => def == 0x19,
            0x27 | 0x28 => matches!(def, 0x2b | 0x36),
            0x29..=0x31 => def == 0x2b,
            0x36 | 0x37 => def == 0x1b,
            _ => ext && raw.len() <= 10,
        };
        if !valid || decimals >= raw.len() * 2 {
            return Err("要素长度或小数位不在已支持范围".into());
        }
        let value = if raw.iter().all(|v| *v == 0xff) {
            None
        } else {
            if matches!(code, 0x1a..=0x26) && (raw[0] == 0xff || (code != 0x26 && raw[0] > 9)) {
                return Err(format!("雨量要素 {code:02X} 超出本版正值精度范围"));
            }
            if matches!(code, 0x29..=0x31 | 0x37) && raw[0] != 0xff && raw[0] > 9 {
                return Err(format!("流量或流速要素 {code:02X} 超出有效精度"));
            }
            Some(decimal(
                raw,
                decimals,
                matches!(code, 0x39..=0x3b | 0x27..=0x31 | 0x36 | 0x37) || ext,
            )?)
        };
        ("BCD", value)
    };
    Ok(Element {
        code,
        definition: def,
        offset,
        name,
        unit,
        value,
        encoding,
    })
}

pub fn parse_uplink(data: &[u8], custom: &[Extension]) -> Result651<Observation> {
    let total = size(data)?;
    if data.len() != total {
        return Err(format!(
            "长度不符，声明整帧 {total} 字节，实收 {} 字节",
            data.len()
        ));
    }
    let end = total - 3;
    if data[end] != 0x03 {
        return Err("报尾不是 03，拒绝分包或不完整报文".into());
    }
    let actual = u16::from_be_bytes([data[end + 1], data[end + 2]]);
    if crc16(&data[..=end]) != actual {
        return Err("CRC 校验不符，检查传输或原始字节".into());
    }
    let station: [u8; 5] = data[3..8].try_into().map_err(|_| "测站地址未收齐")?;
    if station.iter().any(|x| pair(*x).is_err()) {
        return Err("仅支持 5 字节 BCD 测站地址".into());
    }
    if data[22..24] != [0xf1, 0xf1] || data[30..32] != [0xf0, 0xf0] {
        return Err("测站或观测时间标识符有误".into());
    }
    if data[24..29] != station {
        return Err("报头与正文的测站地址不一致".into());
    }
    if !data[29].is_ascii_uppercase() {
        return Err("测站分类码超出本版范围".into());
    }
    let sequence = u16::from_be_bytes([data[14], data[15]]);
    if sequence == 0 {
        return Err("流水号不能为 0".into());
    }
    let sent = timestamp(&data[16..22]).map_err(|e| format!("发报时间有误，{e}"))?;
    let observed = timestamp(&data[32..37]).map_err(|e| format!("观测时间有误，{e}"))?;
    if observed.as_str() > &sent[..16] {
        return Err("观测时间晚于发报时间，请核对测站时钟".into());
    }
    let mut elements = Vec::new();
    let mut seen = [false; 256];
    let mut at = 37;
    while at < end {
        if elements.len() >= 32 {
            return Err("单帧要素超过 32 项".into());
        }
        if end - at < 2 {
            return Err("要素定义截断".into());
        }
        let code = data[at];
        let def = data[at + 1];
        if code == 0 || code >= 0xf0 {
            return Err(format!("标识 {code:02X} 属特殊结构，需单独适配"));
        }
        if seen[code as usize] {
            return Err(format!("要素 {code:02X} 重复，不能确定唯一读数"));
        }
        seen[code as usize] = true;
        let next = at + 2 + (def >> 3) as usize;
        if next > end || next == at + 2 {
            return Err(format!("要素 {code:02X} 长度无效或越界"));
        }
        elements.push(
            element(code, def, at + 2, &data[at + 2..next], custom)
                .map_err(|e| format!("要素 {code:02X}（第 {} 字节）{e}", at + 1))?,
        );
        at = next;
    }
    if elements.is_empty() {
        return Err("正文没有测量要素".into());
    }
    Ok(Observation {
        center: data[2],
        station,
        class: data[29],
        function: data[10],
        sequence,
        sent,
        observed,
        elements,
    })
}

pub fn shape(f: &Observation) -> Vec<(u8, u8)> {
    let mut tags = f
        .elements
        .iter()
        .map(|x| (x.code, x.definition))
        .collect::<Vec<_>>();
    tags.sort_unstable();
    tags
}

pub fn check_profile(
    f: &Observation,
    center: u8,
    station: [u8; 5],
    class: u8,
    function: u8,
    tags: &[(u8, u8)],
) -> Result651<()> {
    if (f.center, f.station, f.class, f.function) != (center, station, class, function) {
        return Err("中心站、测站、类别或功能码与首帧不一致，请按来源和报种分开上传".into());
    }
    if shape(f) != tags {
        return Err("要素集合、宽度或小数位与首帧不一致，请按报文结构分组".into());
    }
    if f.elements.iter().any(|x| x.value.is_none()) {
        return Err("含未识别或缺测要素，拒绝输出完整记录".into());
    }
    Ok(())
}
