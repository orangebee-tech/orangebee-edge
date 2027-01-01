//! Bounded, offline readers for selected national-standard messages.
//! No live channel, site, credentials, external entity resolution or persistence.
use crate::bus::R;
use chrono::NaiveDate;
use quick_xml::events::Event;
use serde_json::{json, Value};

pub fn read(v: &Value) -> R<Value> {
    let Some((kind, sample)) = v["kind"].as_str().zip(v["sample"].as_str()) else {
        return Err("请提供报文类型和文本。".into());
    };
    // main strips caller-supplied _actor. Authorization adds back only the
    // authenticated identity, which the offline reader must not echo or store.
    if v.as_object().is_none_or(|o| {
        o.keys()
            .any(|k| !matches!(k.as_str(), "kind" | "sample" | "_actor"))
    }) {
        return Err("本机报文核对仅接受类型和文本，不接收设备地址或其他参数。".into());
    }
    if sample.len() > 8192 || sample.trim().is_empty() {
        return Err("每次仅核对一条报文，文本上限 8 KiB。".into());
    }
    match kind {
        "bcl" | "bcs" => charge(kind, sample),
        "vehicle" => vehicle(&hex(sample, 14)?),
        "keepalive" => keepalive(sample),
        "dlt645" => electricity(&hex(sample, 24)?),
        "modbus" => modbus_pdu(sample),
        "ft12" => ft12(&hex(sample, 261)?),
        "ua_ack" => ua_ack(&hex(sample, 28)?),
        "hart" => hart(&hex(sample, 36)?),
        "ethercat" => ethercat(&hex(sample, 1500)?),
        "bacnet" => bacnet(&hex(sample, 15)?),
        "fire" => fire(&hex(sample, 1054)?),
        _ => Err("未提供此类型的离线解码。".into()),
    }
}

fn hex(input: &str, max: usize) -> R<Vec<u8>> {
    let mut out = Vec::with_capacity(max.min(input.len() / 2));
    let mut high = None;
    for b in input.bytes() {
        if b.is_ascii_whitespace() && high.is_none() {
            continue;
        }
        let digit = (b as char)
            .to_digit(16)
            .ok_or("请用两位十六进制表示每个字节，只允许在字节之间加空格或换行。")?
            as u8;
        if let Some(top) = high.take() {
            if out.len() >= max {
                return Err(format!("此处最多接收 {max} 字节，请核对报文类型和范围。"));
            }
            out.push(top << 4 | digit);
        } else {
            high = Some(digit);
        }
    }
    if high.is_some() || out.is_empty() {
        return Err("报文缺少完整字节。".into());
    }
    Ok(out)
}

fn le(bytes: &[u8]) -> u16 {
    u16::from_le_bytes([bytes[0], bytes[1]])
}

// Integer tenths avoid sign loss for -0.1 and floating-point rounding artifacts.
fn tenths(n: i32, unit: &str) -> String {
    let sign = if n < 0 { "-" } else { "" };
    format!("{sign}{}.{:01} {unit}", n.abs() / 10, n.abs() % 10)
}
fn charge(kind: &str, input: &str) -> R<Value> {
    // GB/T 27930-2023 §5.3 and §11.3.1/2. BCS is already reassembled.
    let demand = kind == "bcl";
    let payload = if let Some((id, body)) = input.trim().split_once('#') {
        if !demand || !id.eq_ignore_ascii_case("181056F4") {
            return Err("仅 BCL 接受 CAN 标识符 181056F4。BCS 请粘贴重组后的 9 字节数据。".into());
        }
        body
    } else {
        input
    };
    let size = if demand { 5 } else { 9 };
    let bytes = hex(payload, size)?;
    if bytes.len() != size {
        return Err(format!("请核对数据区，所选报文应为 {size} 字节。"));
    }
    let v = le(&bytes);
    let i = le(&bytes[2..]);
    if v == 0xffff || i == 0xffff {
        return Err("电压或电流为全 1，无法确认有效读数。".into());
    }
    let mut fields = vec![
        json!([
            if demand {
                "需求电压"
            } else {
                "接口电压"
            },
            tenths(v.into(), "V"),
            "字节 1–2 · 小端"
        ]),
        json!([
            if demand {
                "需求电流"
            } else {
                "接口电流"
            },
            tenths(i as i32 - 4000, "A"),
            "字节 3–4 · 偏移 −400 A"
        ]),
    ];
    let section = if demand {
        let mode = match bytes[4] {
            1 => "恒压充电",
            2 => "恒流充电",
            _ => return Err("充电模式应为 01（恒压）或 02（恒流）。".into()),
        };
        fields.push(json!(["充电模式", mode, "字节 5"]));
        "A 类 BCL · PGN 4096 · 充电需求"
    } else {
        let packed = le(&bytes[4..]);
        let cell = packed & 0x0fff;
        let minutes = le(&bytes[7..]);
        if cell > 2400 || bytes[6] > 100 || minutes == 0xffff {
            return Err("请核对最高单体电压、SOC 或剩余时间，存在超范围或全 1 字段。".into());
        }
        fields.extend([
            json!([
                "最高单体电压",
                format!("{}.{:02} V", cell / 100, cell % 100),
                "字节 5–6 · 低 12 位"
            ]),
            json!(["所在组号", (packed >> 12).to_string(), "字节 5–6 · 高 4 位"]),
            json!(["荷电状态", format!("{} %", bytes[6]), "字节 7"]),
            json!(["剩余充电时间", format!("{minutes} min"), "字节 8–9"]),
        ]);
        "A 类 BCS · PGN 4352 · 已重组数据"
    };
    Ok(
        json!({"standard":"GB/T 27930-2023","section":section,"fields":fields,
        "note":"仅解析所选数据区，未校验 CAN 链路、会话时序或设备限值。需求值不能当作实测值。"}),
    )
}

fn vehicle(b: &[u8]) -> R<Value> {
    // GB/T 32960.3-2025 Table 10. Explicit 14-byte slice, excluding the type
    // octet, vehicle identity, transport header, authentication and signature.
    if b.len() != 14 {
        return Err("请截取表 10 整车数据中从车辆状态到 SOC 的 14 字节，不含类型标志。".into());
    }
    let state = match b[0] {
        1 => "已启动",
        2 => "熄火",
        3 => "其他",
        _ => return Err("车辆状态异常、无效或未定义。".into()),
    };
    let charge = match b[1] {
        1 => "停车充电",
        2 => "行驶充电",
        3 => "未充电",
        4 => "充电完成",
        _ => return Err("充电状态异常、无效或未定义。".into()),
    };
    let mode = match b[2] {
        1 => "纯电",
        2 => "混动",
        3 => "燃油",
        _ => return Err("运行模式异常、无效或未定义。".into()),
    };
    let speed = u16::from_be_bytes([b[3], b[4]]) as i32;
    let distance = u32::from_be_bytes([b[5], b[6], b[7], b[8]]);
    let voltage = u16::from_be_bytes([b[9], b[10]]) as i32;
    let current = u16::from_be_bytes([b[11], b[12]]) as i32;
    for (bad, name) in [
        (speed > 5000, "车速"),
        (distance > 9_999_999, "累计里程"),
        (voltage > 60000, "总电压"),
        (current > 60000, "总电流"),
        (b[13] > 100, "SOC"),
    ] {
        if bad {
            return Err(format!(
                "{name}异常、无效或超出量程，请核对版本和数据偏移。"
            ));
        }
    }
    Ok(
        json!({"standard":"GB/T 32960.3-2025","section":"整车数据 · 表 10 前 14 字节",
        "fields":[["车辆状态",state,"字节 1"],["充电状态",charge,"字节 2"],["运行模式",mode,"字节 3"],
            ["车速",tenths(speed,"km/h"),"字节 4–5"],["累计里程",tenths(distance as i32,"km"),"字节 6–9"],
            ["总电压",tenths(voltage,"V"),"字节 10–11"],["总电流",tenths(current-30000,"A"),"字节 12–13"],
            ["荷电状态",format!("{} %",b[13]),"字节 14"]],
        "note":"仅核对指定明文字段和量程。未核验完整帧、身份、签名或上报时间。"}),
    )
}

fn keepalive(text: &str) -> R<Value> {
    // GB/T 28181-2022 A.2.5.2. A deliberately narrow, flat grammar.
    // The parser never requests a URI. Only an optional XML declaration and
    // the four required scalar elements, in their mandated order, are read.
    let text = text.trim_start_matches('\u{feff}').trim();
    let mut xml = quick_xml::Reader::from_str(text);
    let mut slots = [String::new(), String::new(), String::new(), String::new()];
    let names = ["CmdType", "SN", "DeviceID", "Status"];
    let mut root = false;
    let mut closed = false;
    let mut child = false;
    let mut n = 0;
    let err = "请提供单个 Notify，只保留 CmdType、SN、DeviceID、Status 四项，按此顺序排列。";
    loop {
        let event = xml
            .read_event()
            .map_err(|_| "XML 结构不完整，请检查起止标签。")?;
        match event {
            Event::Decl(e) if !root && !closed && text.starts_with("<?xml") => {
                let decl = e.as_ref();
                if !decl.is_ascii()
                    || !matches!(decl, "xml version=\"1.0\"" | "xml version='1.0'")
                        && !["UTF-8", "GB2312", "GBK", "GB18030"].iter().any(|enc| {
                            [
                                format!("xml version=\"1.0\" encoding=\"{enc}\""),
                                format!("xml version='1.0' encoding='{enc}'"),
                            ]
                            .iter()
                            .any(|s| s.eq_ignore_ascii_case(decl))
                        })
                {
                    return Err("请去掉 XML 声明后重试。".into());
                }
                // A declaration must be first; repeated declarations are rejected below.
                if text.matches("<?xml").count() != 1 {
                    return Err(err.into());
                }
            }
            Event::Start(e) if !child && !closed && e.attributes().next().is_none() => {
                if !root && e.name().as_ref() == "Notify" {
                    root = true;
                } else if root && n < 4 && e.name().as_ref() == names[n] {
                    child = true;
                } else {
                    return Err(err.into());
                }
            }
            Event::Text(e) => {
                let val = e.xml10_content();
                if child {
                    let value = val.trim();
                    if !slots[n].is_empty() || !value.is_ascii() || value.len() > 32 {
                        return Err(err.into());
                    }
                    slots[n].push_str(value);
                } else if !val.trim().is_empty() {
                    return Err(err.into());
                }
            }
            Event::End(e) if child && e.name().as_ref() == names[n] => {
                if slots[n].is_empty() {
                    return Err(err.into());
                }
                n += 1;
                child = false;
            }
            Event::End(e) if root && !child && n == 4 && e.name().as_ref() == "Notify" => {
                root = false;
                closed = true;
            }
            Event::Eof if closed => break,
            _ => return Err(err.into()),
        }
    }
    let [command, serial, id, status] = slots;
    if command != "Keepalive" {
        return Err("仅核对 Keepalive 状态报送。".into());
    }
    if !serial.bytes().all(|c| c.is_ascii_digit()) || !serial.bytes().any(|c| c != b'0') {
        return Err("SN 需为正整数。".into());
    }
    if !matches!(id.len(), 2 | 4 | 6 | 8 | 20) || !id.bytes().all(|c| c.is_ascii_digit()) {
        return Err("设备或系统编码应为 2、4、6、8 或 20 位数字。".into());
    }
    let report = match status.as_str() {
        "OK" => "OK · 报文自报正常",
        "ERROR" => "ERROR · 报文自报异常",
        _ => return Err("Status 应为 OK 或 ERROR。".into()),
    };
    let mask = if id.len() == 20 {
        format!("已隐藏 · 尾号 {}", &id[16..])
    } else {
        format!("已隐藏 · {} 位", id.len())
    };
    Ok(
        json!({"standard":"GB/T 28181-2022","section":"Notify · Keepalive","anomaly":status=="ERROR",
        "fields":[["命令","Keepalive","CmdType"],["序号",serial,"SN"],["来源编码",mask,"DeviceID"],["报送状态",report,"Status"]],
        "note":"仅检查 XML 必选字段，未核验设备身份、SIP 会话或视频流。历史心跳不能证明当前在线。"}),
    )
}

fn fire_time(b: &[u8]) -> R<String> {
    if b[5] > 99 {
        return Err("请检查时间标签中的两位年份。".into());
    }
    let t = NaiveDate::from_ymd_opt(2000 + i32::from(b[5]), b[4].into(), b[3].into())
        .and_then(|d| d.and_hms_opt(b[2].into(), b[1].into(), b[0].into()))
        .ok_or("消防报文中的年月日或时分秒无效。")?;
    Ok(t.format("%Y-%m-%d %H:%M:%S").to_string())
}
fn fire(b: &[u8]) -> R<Value> {
    // GB/T 26875.3-2011 tables 1–3, Fig. 17, Fig. 18.
    if b.len() < 30 || !b.starts_with(b"@@") || !b.ends_with(b"##") {
        return Err("请提供完整消防帧，开头 40 40，结尾 23 23。".into());
    }
    let len = le(&b[24..]) as usize;
    if len > 1024 || b.len() != 30 + len {
        return Err("消防帧应用数据单元长度不符。".into());
    }
    if b[4] != 1 {
        return Err("仅支持主版本号 01。".into());
    }
    if b[2..27 + len]
        .iter()
        .fold(0u8, |sum, x| sum.wrapping_add(*x))
        != b[27 + len]
    {
        return Err("控制单元与数据单元的校验和不符。".into());
    }
    let mut fields = vec![
        json!(["业务流水号", le(&b[2..]).to_string(), "字节 3–4"]),
        json!(["发送时间", fire_time(&b[6..])?, "字节 7–12"]),
        json!(["应用数据长度", format!("{len} B"), "字节 25–26"]),
    ];
    let section = match b[26] {
        3 | 6 if len == 0 => {
            if b[26] == 3 {
                "空确认帧"
            } else {
                "空否认帧"
            }
        }
        2 if len >= 2 && b[27] == 1 => {
            let count = b[28] as usize;
            if !(1..=102).contains(&count) || len != 2 + count * 10 {
                return Err("上传系统状态的对象数与长度不符。".into());
            }
            for (j, obj) in b[29..27 + len].chunks_exact(10).enumerate() {
                fields.push(json!([
                    format!("系统 {} · 类型 {} / 地址 {}", j + 1, obj[0], obj[1]),
                    format!("0x{:04X}", le(&obj[2..])),
                    fire_time(&obj[4..])?
                ]));
            }
            "上传系统状态 · 类型 1"
        }
        _ => {
            return Err("仅核对系统状态上传（命令 02、类型 01）或无应用数据的确认、否认帧。".into())
        }
    };
    Ok(
        json!({"standard":"GB/T 26875.3-2011","section":section,"fields":fields,"anomaly":b[26]==6,
        "note":"帧长、校验和、时间格式已核对。年份按 2000–2099 解释。状态字按原码显示，不判断火情，不发送确认或触发联动。"}),
    )
}

fn electricity(raw: &[u8]) -> R<Value> {
    // DL/T 645-2007 §5, §7.1 and table A.1. Only 91H single-register replies.
    let prefix = raw.iter().take_while(|b| **b == 0xfe).count();
    let b = &raw[prefix..];
    if prefix > 4 || b.len() != 20 || b[0] != 0x68 || b[7] != 0x68 || b[19] != 0x16 {
        return Err("请提供 20 字节的读总电能应答，前导 FE 最多 4 个。".into());
    }
    if b[8] != 0x91 || b[9] != 8 {
        return Err("仅接收控制码 91、长度 08 的单帧读应答。".into());
    }
    if b[..18].iter().fold(0u8, |a, c| a.wrapping_add(*c)) != b[18] {
        return Err("表计应答的累加校验和不符。".into());
    }
    let bcd = |x: &u8| (*x & 15) <= 9 && (*x >> 4) <= 9;
    if !b[1..7].iter().all(bcd) || b[1..7] == [0x99; 6] {
        return Err("应答地址应为实际电表的 BCD 地址。".into());
    }
    let payload: Vec<_> = b[10..18].iter().map(|x| x.wrapping_sub(0x33)).collect();
    let item = match payload[..4] {
        [0, 0, 0, 0] => "组合有功总电能",
        [0, 0, 1, 0] => "正向有功总电能",
        [0, 0, 2, 0] => "反向有功总电能",
        _ => {
            return Err("仅核对当前组合、正向或反向有功总电能。不接受分时、冻结或历史记录。".into())
        }
    };
    if !payload[4..].iter().all(bcd) {
        return Err("电能值不是有效的 BCD 编码。".into());
    }
    let value = payload[4..]
        .iter()
        .rev()
        .fold(0u32, |a, c| a * 100 + u32::from((c >> 4) * 10 + (c & 15)));
    Ok(
        json!({"standard":"DL/T 645-2007","section":"电表 · 91H 单帧读应答",
        "fields":[[item,format!("{}.{:02} kWh",value/100,value%100),"当前累计示值"],
                  ["数据标识",format!("00{:02X}0000",payload[2]),"DI3 → DI0"],
                  ["表地址",format!("已隐藏 · 尾号 {:02X}{:02X}",b[2],b[1]),"低字节在前"]],
        "note":"已核对帧结构、累加校验和与 BCD 编码。未核对请求配对或互感器倍率，累计示值不能当作本期用电量。"}),
    )
}

// GB/T 19582.1-2008. Two payloads only. A response PDU has no station,
// address or transaction id. Show the requested offsets but never infer pairing.
fn modbus_pdu(text: &str) -> R<Value> {
    let mut lines = text.lines().filter(|s| !s.trim().is_empty());
    let (Some(request), Some(response), None) = (lines.next(), lines.next(), lines.next()) else {
        return Err("分两行粘贴请求和响应的 PDU，不含站号、TCP 头或 CRC。".into());
    };
    let q = hex(request, 5)?;
    let r = hex(response, 252)?;
    if q.len() != 5 || !matches!(q[0], 3 | 4) || r.len() < 2 {
        return Err("仅核对功能码 03 或 04 的寄存器读取。".into());
    }
    let address = u16::from_be_bytes([q[1], q[2]]) as usize;
    let count = u16::from_be_bytes([q[3], q[4]]) as usize;
    if !(1..=125).contains(&count) || address + count > 65536 {
        return Err("寄存器数量应为 1–125，地址不可超过 65535。".into());
    }
    if r[0] == q[0] | 0x80 && r.len() == 2 {
        return Err(format!("设备返回异常码 {:02X}，本次不输出读数。", r[1]));
    }
    if q[0] != r[0] || r[1] as usize != count * 2 || r.len() != 2 + count * 2 {
        return Err("请核对请求和响应的功能码、字节数及寄存器数量。".into());
    }
    let fields: Vec<_> = r[2..]
        .chunks_exact(2)
        .enumerate()
        .map(|(idx, pair)| {
            let raw = u16::from_be_bytes([pair[0], pair[1]]);
            json!([
                format!("零基地址 {}", address + idx),
                raw.to_string(),
                format!("原码 0x{raw:04X}")
            ])
        })
        .collect();
    Ok(
        json!({"standard":"GB/T 19582.1-2008","section":format!("Modbus · 功能码 {:02} · {count} 个寄存器",q[0]),
        "fields":fields,"note":"只核对 PDU 结构。响应中没有起始地址，需按原始记录确认配对。未推断有符号数、倍率或工程单位。"}),
    )
}

// GB/T 29910.4-2013, HART universal command 1. Delimiter, length, check byte
// and both status bytes are also checked. Refuse extension and burst frames.
fn hart(b: &[u8]) -> R<Value> {
    let n = b.iter().take_while(|c| **c == 0xff).count();
    if n != 0 && !(5..=20).contains(&n) {
        return Err("请省略前导字节或保留 5–20 个 FF。".into());
    }
    let frame = &b[n..];
    let addr = match frame.first() {
        Some(6) => 1,
        Some(0x86) => 5,
        _ => return Err("仅核对无扩展字段的 06 或 86 应答帧。".into()),
    };
    if frame.len() != addr + 11 || frame[addr + 1] != 1 || frame[addr + 2] != 7 {
        return Err("仅核对 HART 命令 1 的 7 字节正常应答。".into());
    }
    if frame.iter().fold(0u8, |a, c| a ^ c) != 0 {
        return Err("HART 异或校验不符。".into());
    }
    let payload = &frame[addr + 3..];
    if payload[0] != 0 || payload[1] != 0 {
        return Err(format!(
            "响应码 {:02X} 或设备状态 {:02X} 非零，请核实仪表状态。",
            payload[0], payload[1]
        ));
    }
    let value = f32::from_be_bytes([payload[3], payload[4], payload[5], payload[6]]);
    if !value.is_finite() || payload[2] == 0xff {
        return Err("主变量数值或单位代码不可用。".into());
    }
    let reading = if payload[2] == 32 {
        format!("{value} °C")
    } else {
        value.to_string()
    };
    Ok(
        json!({"standard":"GB/T 29910.4-2013","section":"HART · 命令 1 应答",
        "fields":[["主变量",reading,"IEEE 754 · 32 位"],["单位代码",format!("0x{:02X}",payload[2]),"仅转换 0x20 为摄氏度"],
            ["地址格式",if addr==1{"短地址"}else{"长地址"},"不回显设备地址"]],
        "note":"仅核对正常读应答。其他单位按原码显示，不推断量程、变量含义或现场在线状态。"}),
    )
}

// GB/T 31230.4-2014, EtherCAT protocol data. Accept the exact declared byte
// range, no Ethernet header, padding or FCS. Never treat WKC as a sensor value.
fn ethercat(b: &[u8]) -> R<Value> {
    if b.len() < 15 || le(b) >> 11 != 2 || (le(b) & 0x07ff) as usize != b.len() - 2 {
        return Err("请核对 EtherCAT 类型 1 帧头及总长度，去除以太网头、填充与 FCS。".into());
    }
    let cmd = match b[2] {
        1 => "APRD",
        4 => "FPRD",
        7 => "BRD",
        10 => "LRD",
        _ => return Err("仅核对 APRD、FPRD、BRD 或 LRD 读取数据报。".into()),
    };
    let length = le(&b[8..]);
    let bytes = (length & 0x07ff) as usize;
    if length & 0xb800 != 0 || bytes == 0 || b.len() != bytes + 14 {
        return Err("仅支持单个非空读数据报，请检查后续标记、保留位和数据长度。".into());
    }
    let wkc = le(&b[12 + bytes..]);
    let address = if b[2] == 10 {
        format!("0x{:08X}", u32::from_le_bytes([b[4], b[5], b[6], b[7]]))
    } else {
        format!("0x{:04X} / 0x{:04X}", le(&b[4..]), le(&b[6..]))
    };
    Ok(
        json!({"standard":"GB/T 31230.4-2014","section":"EtherCAT · 单读数据报",
       "fields":[["读取类型",cmd,"Cmd"],["索引",b[3].to_string(),"Idx"],["地址",address,if b[2]==10{"逻辑地址"}else{"地址原码 / 偏移"}],
       ["数据长度",format!("{bytes} B"),"Len"],["工作计数器",wkc.to_string(),"WKC"]],
       "note":"仅核对数据报结构。WKC 是否符合预期取决于收发方向和从站配置，未解析过程数据或判定设备健康。"}),
    )
}

fn bac_uint(b: &mut &[u8]) -> R<u16> {
    let err = "仅支持 1 或 2 字节的无符号整数标签。";
    let (value, rest) = match *b {
        [0x21, a, rest @ ..] => (u16::from(*a), rest),
        [0x22, a, c, rest @ ..] if *a != 0 => (u16::from_be_bytes([*a, *c]), rest),
        _ => return Err(err.into()),
    };
    *b = rest;
    Ok(value)
}

// GB/T 28847.5-2021. I-Am unconfirmed service APDU, no routed or link headers.
fn bacnet(b: &[u8]) -> R<Value> {
    if b.len() < 13 || b[..3] != [0x10, 0x00, 0xc4] {
        return Err("请只粘贴从 10 00 C4 开始的 BACnet I-Am APDU。".into());
    }
    let oid = u32::from_be_bytes([b[3], b[4], b[5], b[6]]);
    let instance = oid & 0x3fffff;
    if oid >> 22 != 8 || instance == 0x3fffff {
        return Err("对象应为 Device，且实例号不能是通配值。".into());
    }
    let mut data = &b[7..];
    let max = bac_uint(&mut data)?;
    if max < 50 || data.len() < 2 || data[0] != 0x91 {
        return Err("请核对最大 APDU 和分段枚举标签。".into());
    }
    let segmentation = match data[1] {
        0 => "双向分段",
        1 => "仅发送分段",
        2 => "仅接收分段",
        3 => "不分段",
        _ => return Err("分段枚举应为 0–3。".into()),
    };
    data = &data[2..];
    let vendor = bac_uint(&mut data)?;
    if !data.is_empty() {
        return Err("I-Am 报文末尾存在多余数据。".into());
    }
    Ok(
        json!({"standard":"GB/T 28847.5-2021","section":"BACnet · I-Am",
        "fields":[["设备实例号",instance.to_string(),"Device"],["最大 APDU",format!("{max} B"),"设备声明"],
                  ["分段能力",segmentation,"Segmentation"],["厂商编号",vendor.to_string(),"Vendor ID"]],
        "note":"只核对设备声明的 APDU 字段，不发起发现、连接或属性读取。未验证设备身份与可达性。"}),
    )
}

// No ASDU layout is implied by the transmission-frame standard. Reuse the
// same envelope checks as the 101 importer and leave station identifiers out.
fn ft12(frame: &[u8]) -> R<Value> {
    let body = crate::national_wire::long_frame(frame)?;
    if !matches!(body[0], 0x08 | 0x28) {
        return Err("本机仅核对控制字为 08H 或 28H 的从站可变长数据帧。".into());
    }
    let size = body.len();
    Ok(json!({
        "standard":"GB/T 18657.1-2002",
        "section":"FT1.2 · 可变长帧",
        "fields":[
            ["帧长",format!("{} B",frame.len()),"从起始字节至 16H"],
            ["链路块长度",format!("{size} B"),"两个长度字节与实收长度一致"],
            ["控制字",format!("{:02X}H", body[0]),"按 101 非平衡从站示例筛选"],
            ["校验和",format!("{:02X}H",frame[frame.len()-2]),"链路块逐字节累加的低 8 位已核对"]
        ],
        "note":"仅核对帧结构，不推断站址宽度、测量值或设备状态。需要核对读数时，请打开下方的电力远动 101 样例。"
    }))
}

// OPC UA Part 6, UACP Acknowledge. Fixed frame only. Limits are reported
// as advertised. Without a paired HEL there is no negotiated session to verify.
fn ua_ack(b: &[u8]) -> R<Value> {
    if b.len() != 28 || !b.starts_with(b"ACKF") {
        return Err("请提供 28 字节的 OPC UA TCP 确认报文，从 41 43 4B 46 开始。".into());
    }
    let word = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    if word(4) != 28 {
        return Err("ACKF 声明的报文长度与 28 字节实收长度不一致。".into());
    }
    if word(8) != 0 {
        return Err("当前仅支持协议版本 0 的 ACKF。".into());
    }
    let (receive, send, max_bytes, max_chunks) = (word(12), word(16), word(20), word(24));
    if receive < 8192 || send < 8192 {
        return Err("当前仅核对收发缓冲区均至少 8192 字节的常规配置。较小缓冲区需要结合请求和安全策略核对。".into());
    }
    let limit = |n: u32, suffix: &str| {
        if n == 0 {
            "未设上限".to_owned()
        } else {
            format!("{n}{suffix}")
        }
    };
    Ok(json!({
        "standard":"GB/T 33863.6-2017",
        "section":"OPC UA TCP · ACKF",
        "fields":[
            ["接收缓冲区",format!("{receive} B"),"服务端可接收的最大分块"],
            ["发送缓冲区",format!("{send} B"),"服务端声明的最大发送分块"],
            ["请求消息上限",limit(max_bytes," B"),"0 表示未设上限"],
            ["请求分块上限",limit(max_chunks," 块"),"0 表示未设上限"],
            ["协议版本","0","UACP"]
        ],
        "note":"仅核对服务端确认报文。未与 HEL 请求比对，不能据此判断建立会话、授权或读点成功。"
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    const XML:&str="<Notify><CmdType>Keepalive</CmdType><SN>7</SN><DeviceID>34020000001320000001</DeviceID><Status>OK</Status></Notify>";
    const FIRE:&str="40 40 2A 00 01 01 05 04 0A 01 01 1B 01 00 00 00 00 00 02 00 00 00 00 00 0C 00 02 01 01 01 03 01 00 00 04 0A 01 01 1B 9F 23 23";
    const VEHICLE: &str = "01 03 01 02 8A 00 01 E2 40 0F A0 74 9C 50";
    const METER: &str = "68 78 56 34 12 00 00 68 91 08 33 33 34 33 AB 89 67 45 2A 16";
    fn run(kind: &str, sample: &str) -> R<Value> {
        read(&json!({"kind":kind,"sample":sample}))
    }
    fn show_hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02X}")).collect()
    }
    #[test]
    fn strict_offline_inputs() {
        let actor = read(&json!({"kind":"bcl","sample":"A00FB80B02","_actor":"local-operator-id"}))
            .unwrap();
        assert!(!actor.to_string().contains("local-operator-id"));
        assert!(read(&json!({"kind":"bcl","sample":"A00FB80B02","address":"a"})).is_err());
        for sample in [
            "",
            "  ",
            "fg",
            "A 00F B80B02",
            "A00FB80B0",
            "A00FB80B0200",
            "0xA00FB80B02",
            "A00FB80B03",
        ] {
            assert!(run("bcl", sample).is_err(), "{sample}");
        }
        assert!(run("x", "00").is_err());
        assert!(run("keepalive", &" ".repeat(8193)).is_err());
        assert!(run("fire", &"11".repeat(1055)).is_err());
    }
    #[test]
    fn charge_request_and_status_are_distinct() {
        let v = run("bcl", "181056F4#a00fb80b02").unwrap();
        assert_eq!(v["fields"][0][1], "400.0 V");
        assert_eq!(v["fields"][1][1], "-100.0 A");
        assert_eq!(v["fields"][2][1], "恒流充电");
        assert_eq!(
            run("bcl", "A0 0F 9F 0F 01").unwrap()["fields"][1][1],
            "-0.1 A"
        );
        for input in ["1810F456#A00FB80B02", "FFFFB80B02", "A00FFFFF01"] {
            assert!(run("bcl", input).is_err());
        }
        let r = run("bcs", "A00FB80B9021501E00").unwrap();
        assert_eq!(r["fields"][2][1], "4.00 V");
        assert_eq!(r["fields"][3][1], "2");
        assert_eq!(r["fields"][4][1], "80 %");
        for bad in [
            "A00FB80BFF2F501E00",
            "A00FB80B9021651E00",
            "A00FB80B902150FFFF",
            "A00FB80B02",
        ] {
            assert!(run("bcs", bad).is_err());
        }
    }
    #[test]
    fn vehicle_offsets_and_unavailable_codes() {
        let r = run("vehicle", VEHICLE).unwrap();
        assert_eq!(r["fields"][3][1], "65.0 km/h");
        assert_eq!(r["fields"][4][1], "12345.6 km");
        assert_eq!(r["fields"][5][1], "400.0 V");
        assert_eq!(r["fields"][6][1], "-14.8 A");
        for index in [0, 1, 2, 3, 5, 9, 11, 13] {
            let mut b = hex(VEHICLE, 14).unwrap();
            b[index] = 0xff;
            assert!(vehicle(&b).is_err(), "offset {index}");
        }
        assert!(vehicle(&[0; 13]).is_err());
        assert!(run("vehicle", &VEHICLE.replace("02 8A", "13 89")).is_err());
        assert!(run("vehicle", &VEHICLE.replace("9C 50", "9C 65")).is_err());
    }
    #[test]
    fn keepalive_masks_number_and_rejects_structural_shortcuts() {
        for xml in [
            XML.to_string(),
            format!("<?xml version=\"1.0\" encoding=\"GB2312\"?>\n{XML}"),
        ] {
            let out = run("keepalive", &xml).unwrap();
            assert!(!out.to_string().contains("34020000001320000001"));
            assert_eq!(out["anomaly"], false);
        }
        assert_eq!(
            run("keepalive", &XML.replace("OK", "ERROR")).unwrap()["anomaly"],
            true
        );
        for bad in [
            XML.replace("OK", "BAD"),
            XML.replace("Keepalive", "Catalog"),
            XML.replace(">7<", ">0<"),
            XML.replace("<SN>", "<SN>1</SN><SN>"),
            XML.replace("34020000001320000001", "a"),
            XML.replace("OK", "<x>OK</x>"),
            XML.replace("OK", "&x;"),
            XML.replace("<Notify>", "<Notify k='1'>"),
            format!("<!DOCTYPE Notify>{XML}"),
            XML.repeat(2),
            XML.replace("</Notify>", ""),
            XML.replace("OK", "<![CDATA[OK]]>"),
            XML.replace("Status>OK", "Status>OK<!-- -->"),
            XML.replace("OK", "OK&amp;"),
            XML.replace("<SN>", "<SN/>"),
        ] {
            assert!(run("keepalive", &bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn fire_lengths_checksum_dates_and_counts() {
        let r = run("fire", FIRE).unwrap();
        assert_eq!(r["fields"][0][1], "42");
        assert_eq!(r["fields"][1][1], "2027-01-01 10:04:05");
        assert_eq!(r["fields"][3][1], "0x0001");
        let b = hex(FIRE, 1054).unwrap();
        for n in 0..b.len() {
            assert!(fire(&b[..n]).is_err());
        }
        for i in 0..b.len() {
            let mut raw = b.clone();
            raw[i] ^= 1;
            assert!(fire(&raw).is_err());
        }
        for (index, x) in [
            (4, 2),
            (6, 60),
            (10, 0),
            (27, 2),
            (28, 0),
            (28, 102),
            (36, 32),
        ] {
            let mut raw = b.clone();
            raw[index] = x;
            raw[39] = raw[2..39].iter().fold(0u8, |n, c| n.wrapping_add(*c));
            assert!(fire(&raw).is_err());
        }
        for cmd in [3, 6] {
            let mut ack = b[..27].to_vec();
            ack[24] = 0;
            ack[26] = cmd;
            ack.extend([ack[2..].iter().fold(0u8, |n, c| n.wrapping_add(*c)), 35, 35]);
            assert_eq!(fire(&ack).unwrap()["anomaly"], cmd == 6);
        }
    }
    #[test]
    fn electricity_only_single_current_energy_reply() {
        let out = run("dlt645", &format!("FE FE FE FE {METER}")).unwrap();
        assert_eq!(out["fields"][0][1], "123456.78 kWh");
        assert_eq!(out["fields"][1][1], "00010000");
        assert!(!out.to_string().contains("12345678"));
        let b = hex(METER, 20).unwrap();
        for i in 0..b.len() {
            let mut raw = b.clone();
            raw[i] ^= 1;
            assert!(electricity(&raw).is_err());
        }
        for (index, x) in [(8, 0xb1), (1, 0xaa), (10, 0x34), (15, 0xdd)] {
            let mut raw = b.clone();
            raw[index] = x;
            raw[18] = raw[..18].iter().fold(0u8, |n, c| n.wrapping_add(*c));
            assert!(run("dlt645", &show_hex(&raw)).is_err());
        }
    }

    #[test]
    fn modbus_pdu_pairs_have_intervals_and_no_address_guess() {
        let v = run("modbus", "03 00 10 00 02\n03 04 04 D2 00 2A").unwrap();
        assert_eq!(v["fields"][0][1], "1234");
        assert_eq!(v["fields"][1][0], "零基地址 17");
        assert_eq!(v["fields"][1][1], "42");
        assert!(run("modbus", "04FFFF0001\n04020000").is_ok());
        for bad in [
            "03FFFF0002\n030400000000",
            "0300010001\n04020000",
            "0300010001\n8302",
            "0600010001\n06020000",
            "0300010002\n03020000",
            "0300010001\n03020000\n00",
        ] {
            assert!(run("modbus", bad).is_err(), "{bad}");
        }
    }
    #[test]
    fn hart_masks_address_checks_status_and_finite_float() {
        let b = hex("06 80 01 07 00 00 20 41 C8 00 00 29", 12).unwrap();
        assert_eq!(hart(&b).unwrap()["fields"][0][1], "25 °C");
        for i in 0..b.len() {
            let mut v = b.clone();
            v[i] ^= 1;
            assert!(hart(&v).is_err());
        }
        let mut ext = vec![0xff; 5];
        ext.extend([0x86, 0x80, 0, 0, 0, 2]);
        ext.extend(&b[2..11]);
        ext.push(ext[5..].iter().fold(0u8, |x, c| x ^ c));
        assert_eq!(hart(&ext).unwrap()["fields"][2][1], "长地址");
        for (idx, value) in [(4, 1), (5, 1), (6, 0xff), (7, 0x7f)] {
            let mut v = b.clone();
            v[idx] = value;
            v[11] = v[..11].iter().fold(0u8, |x, c| x ^ c);
            assert!(hart(&v).is_err());
        }
    }
    #[test]
    fn ethercat_declared_length_command_and_more_bit() {
        let b = hex("0E 10 04 2A 01 00 30 01 02 00 00 00 08 00 01 00", 16).unwrap();
        let r = ethercat(&b).unwrap();
        assert_eq!(r["fields"][0][1], "FPRD");
        assert_eq!(r["fields"][2][1], "0x0001 / 0x0130");
        assert_eq!(r["fields"][4][1], "1");
        for (idx, value) in [(0, 15), (1, 0x18), (2, 5), (9, 0x80), (9, 0x08), (8, 0)] {
            let mut v = b.clone();
            v[idx] = value;
            assert!(ethercat(&v).is_err());
        }
        for n in 0..b.len() {
            assert!(ethercat(&b[..n]).is_err());
        }
    }
    #[test]
    fn ft12_distinct_envelope_lengths_and_checksums() {
        let s = "68 09 09 68 08 05 01 01 03 01 05 00 01 19 16";
        let b = hex(s, 261).unwrap();
        let v = run("ft12", s).unwrap();
        assert_eq!(v["fields"][1][1], "9 B");
        assert_eq!(v["fields"][3][1], "19H");
        assert_eq!(v["standard"], "GB/T 18657.1-2002");
        for n in 0..b.len() {
            assert!(ft12(&b[..n]).is_err());
            let mut bad = b.clone();
            bad[n] ^= 1;
            assert!(ft12(&bad).is_err());
        }
        let mut ctrl = b.clone();
        ctrl[4] = 0x28;
        ctrl[13] = 0x39;
        assert_eq!(ft12(&ctrl).unwrap()["fields"][2][1], "28H");
        ctrl[4] = 0x48;
        ctrl[13] = 0x59;
        assert!(ft12(&ctrl).is_err());
        let example = "68 0F 0F 68 08 0C 00 0F 01 03 0C 00 81 30 DA 16 00 00 07 DB 16";
        assert_eq!(run("ft12", example).unwrap()["fields"][3][1], "DBH");
        assert!(run("ft12", METER).is_err());
        assert!(run("ft12", &s.repeat(2)).is_err());
        let mut edge = vec![0x68, 255, 255, 0x68, 0x08];
        edge.resize(259, 0);
        edge.extend([8, 0x16]);
        assert_eq!(ft12(&edge).unwrap()["fields"][1][1], "255 B");
    }

    #[test]
    fn ua_ack_fixed_envelope_version_and_advertised_limits() {
        let s =
            "41 43 4B 46 1C 00 00 00 00 00 00 00 00 00 01 00 00 80 00 00 00 00 10 00 10 00 00 00";
        let b = hex(s, 28).unwrap();
        let decoded = run("ua_ack", s).unwrap();
        assert_eq!(decoded["fields"][0][1], "65536 B");
        assert_eq!(decoded["fields"][1][1], "32768 B");
        assert_eq!(decoded["fields"][2][1], "1048576 B");
        assert_eq!(decoded["fields"][3][1], "16 块");
        for n in 0..b.len() {
            assert!(ua_ack(&b[..n]).is_err());
        }
        for (i, n) in [
            (0, 0),
            (3, b'C'),
            (4, 29),
            (5, 1),
            (8, 1),
            (14, 0),
            (17, 31),
        ] {
            let mut v = b.clone();
            v[i] = n;
            assert!(ua_ack(&v).is_err());
        }
        let mut v = b.clone();
        v[12..20].copy_from_slice(&[0, 32, 0, 0, 0, 32, 0, 0]);
        v[20..].fill(0);
        assert_eq!(ua_ack(&v).unwrap()["fields"][2][1], "未设上限");
        v[20..].fill(255);
        assert_eq!(ua_ack(&v).unwrap()["fields"][3][1], "4294967295 块");
        v.push(0);
        assert!(ua_ack(&v).is_err());
    }

    #[test]
    fn bacnet_apdu_tlv_and_object_type() {
        let b = hex("10 00 C4 02 00 00 2A 22 01 E0 91 03 21 02", 14).unwrap();
        let v = bacnet(&b).unwrap();
        assert_eq!(v["fields"][0][1], "42");
        assert_eq!(v["fields"][1][1], "480 B");
        assert_eq!(v["fields"][2][1], "不分段");
        for (idx, value) in [
            (1, 1),
            (2, 0xc3),
            (3, 0),
            (7, 0x23),
            (10, 0x92),
            (11, 4),
            (12, 0x22),
        ] {
            let mut v = b.clone();
            v[idx] = value;
            assert!(bacnet(&v).is_err());
        }
        for n in 0..b.len() {
            assert!(bacnet(&b[..n]).is_err());
        }
        assert!(run("bacnet", "1000c40200000121329100220102").is_ok());
        assert!(run("bacnet", "1000c4023fffff21329100220102").is_err());
    }
}
