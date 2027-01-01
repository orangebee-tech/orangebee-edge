//! Replay files through the same read decoders used by the collector.  The
//! optional TCP exercise binds an ephemeral loopback listener. No user-supplied
//! host or port is ever used, and this module has no project/collector handle.
use crate::{
    bus::{Device, R, WAIT},
    field::Tag,
    forge::{hex, unhex},
    industrial,
    proposal::{matches_reading, show_reading},
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    time::Instant,
};

pub(super) fn pair() -> R<(TcpStream, TcpStream)> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "无法启动本机回放端口")?;
    let addr = listener.local_addr().map_err(|_| "无法分配本机地址")?;
    let a = TcpStream::connect_timeout(&addr, WAIT).map_err(|_| "无法建立本机试读连接")?;
    let (b, remote) = listener.accept().map_err(|_| "回放连接被中止")?;
    if a.local_addr().ok() != Some(remote) {
        return Err("本机回放连接不一致，请重试".into());
    }
    for s in [&a, &b] {
        s.set_read_timeout(Some(WAIT))
            .map_err(|_| "读取超时设置失败")?;
        s.set_write_timeout(Some(WAIT))
            .map_err(|_| "发送超时设置失败")?;
    }
    Ok((a, b))
}
fn probe(d: &Device, reply: &[u8]) -> R<Vec<u8>> {
    let (client, mut peer) = pair()?;
    std::thread::scope(|scope| {
        let responder = std::thread::Builder::new()
            .name("protocol-replay".into())
            .spawn_scoped(scope, move || -> R<()> {
                let mut b = [0; 12];
                peer.read_exact(&mut b)
                    .map_err(|_| "未收到完整的只读请求")?;
                if b != d.request(1) || !(1..=4).contains(&b[7]) {
                    return Err("请求地址、长度或只读功能码不符".into());
                }
                peer.write_all(reply)
                    .map_err(|_| "本机响应未送达".to_string())
            })
            .map_err(|_| "回放线程繁忙，请重试")?;
        let read = d.modbus(&mut Some(client), 1);
        responder.join().map_err(|_| "本机回放异常")??;
        read
    })
}
fn register(row: &Value, fc: u8, sta: u8, rtu: bool, trial: bool) -> R<Value> {
    let t: Tag = serde_json::from_value(row["point"].clone())
        .map_err(|_| "请补全测点类型、地址、单位和倍率")?;
    if !crate::field::valid_id(&t.id)
        || [&t.name, &t.unit].iter().any(|x| {
            x.is_empty()
                || x.trim() != x.as_str()
                || x.chars().any(char::is_control)
                || x.chars().count() > 48
        })
        || t.name.len() + t.unit.len() > 144
    {
        return Err("请核对测点 ID、名称与单位，名称和单位各最多 48 字".into());
    }
    if !matches!(t.semantic.as_str(), "gauge" | "state" | "counter")
        || t.semantic == "counter" && (t.kind == "bool" || t.scale <= 0.)
    {
        return Err("请核对测点用途，累计值应为正倍率的数值".into());
    }
    if t.offset.is_none() || fc >= 3 && t.order.is_empty() {
        return Err("请核对偏移和字节序".into());
    }
    if !t.scale.is_finite()
        || t.scale == 0.
        || t.kind == "bool" && (t.scale != 1. || t.bias != 0.)
        || t.min.zip(t.max).is_some_and(|(lo, hi)| lo > hi)
    {
        return Err("核对倍率、量程和偏置".into());
    }
    let mut p = serde_json::to_value(&t).unwrap();
    if fc <= 2 {
        p.as_object_mut().unwrap().remove("order");
    }
    let words = if matches!(t.kind.as_str(), "u32" | "i32" | "f32") {
        2
    } else {
        1
    };
    let d = Device::parse(
        &json!({"name":"offline","endpoint":"127.0.0.1:1","period_ms":1000,"station":sta,
        "function":fc,"start":t.offset,"count":words,"points":[p]}),
        false,
    )?;
    let request = if rtu {
        industrial::rtu_frame(&d)
    } else {
        d.request(1).to_vec()
    };
    let raw = row["raw"].as_str().unwrap_or_default().trim();
    if raw.is_empty() {
        if !row["expected"].is_null() || row["tolerance"].as_f64().unwrap_or(0.) != 0. {
            return Err("已有参照值或偏差，请补充原始字节".into());
        }
        return Ok(json!({"status":"waiting","request":hex(&request),"reason":"缺少样本字节"}));
    }
    let norm = raw
        .strip_prefix("0x")
        .or_else(|| raw.strip_prefix("0X"))
        .unwrap_or(raw)
        .replace('-', " ");
    let bytes = unhex(&norm)?;
    let len = if fc <= 2 { 1 } else { 2 * words };
    if bytes.len() != len {
        return Err(format!(
            "需要 {len} 字节原始数据，收到 {} 字节。请移除功能码、报文头和校验码",
            bytes.len()
        ));
    }
    if fc <= 2 && bytes[0] > 1 {
        return Err("单个位的样本只接受 00 或 01".into());
    }
    let mut response = vec![0, 1, 0, 0, 0, (len + 3) as u8, sta, fc, len as u8];
    response.extend_from_slice(&bytes);
    let mut payload = response.clone();
    let mut checks = vec!["截断", "错误站号", "错误功能码"];
    if rtu {
        payload = response[6..].to_vec();
        let crc = crc::Crc::<u16>::new(&crc::CRC_16_MODBUS).checksum(&payload);
        payload.extend_from_slice(&crc.to_le_bytes());
        response = industrial::from_rtu(&d, &payload, 1)?;
        let mut broken = payload.clone();
        *broken.last_mut().unwrap() ^= 1;
        if industrial::from_rtu(&d, &broken, 1).is_ok() {
            return Err("未拦截损坏的 CRC".into());
        }
        checks.push("错误 CRC");
    } else if trial {
        response = probe(&d, &payload)?;
    }
    if d.decode(&response[..response.len() - 1], 1).is_ok() {
        return Err("截断响应未被拒绝".into());
    }
    for at in [6, 7] {
        let mut bad = response.clone();
        bad[at] ^= 1;
        if d.decode(&bad, 1).is_ok() {
            return Err("不匹配的响应未被拒绝".into());
        }
    }
    let y = d.decode(&response, 1)?[0].ok_or("未读到有效数值，请核对数据类型或字节序")?;
    let mut result = json!({"decoded":y,"request":hex(&request),"response":hex(&payload),"raw":hex(&bytes),"rejected":checks,"loopback":trial&&!rtu});
    let (mut status, mut reason) = ("waiting", "缺少独立参照值".to_owned());
    if !row["expected"].is_null() {
        let x = row["expected"].as_f64().ok_or("请填写数字参照值")?;
        let tol = if row["tolerance"].is_null() {
            0.
        } else {
            row["tolerance"]
                .as_f64()
                .filter(|x| *x >= 0.)
                .ok_or("允许偏差需为非负数")?
        };
        if t.kind == "bool" && (!(x == 0. || x == 1.) || tol != 0.) {
            return Err("布尔量参照值需为 0 或 1，偏差为 0".into());
        }
        let shown = show_reading(y);
        if matches_reading(y, x, tol) {
            status = "passed";
            reason = "与参照值一致".into();
        } else {
            status = "failed";
            reason = format!("读得 {shown}，与参照 {x} ± {tol} 不符，请核对字节序、倍率和偏置");
            if fc >= 3 {
                let orders: &[&str] = if words == 2 {
                    &["ABCD", "CDAB", "BADC", "DCBA"]
                } else {
                    &["AB", "BA"]
                };
                let mut other = d.clone();
                let fits = orders
                    .iter()
                    .copied()
                    .filter(|order| {
                        other.points[0].order = order.to_string();
                        other
                            .decode(&response, 1)
                            .ok()
                            .and_then(|v| v[0])
                            .is_some_and(|n| matches_reading(n, x, tol))
                    })
                    .collect::<Vec<_>>();
                if let [candidate] = fits.as_slice() {
                    result["suggest_order"] = json!(candidate);
                    reason = format!(
                        "读得 {shown}，参照 {x}。改用 {candidate} 可匹配此样本，请对照手册后再采用"
                    );
                }
            }
        }
    }
    if t.min.is_some_and(|min| y < min) || t.max.is_some_and(|max| y > max) {
        status = "failed";
        reason = "读数超出声明的量程，请核对单位和换算".into();
        result.as_object_mut().unwrap().remove("suggest_order");
    }
    result["status"] = json!(status);
    result["reason"] = json!(reason);
    Ok(result)
}

// Map one authorised, already-recorded read exchange back to the selected
// address table. The collector checks the full envelope before slicing bytes.
fn capture(v: &Value, rows: &[Value], fc: u8, sta: u8, rtu: bool) -> R<Value> {
    let packet = |key: &str| -> R<Vec<u8>> {
        let s = v[key]
            .as_str()
            .filter(|s| s.len() <= 2048)
            .ok_or("请提供一对完整的十六进制请求和响应")?;
        let compact = s.split_ascii_whitespace().collect::<String>();
        if !(2..=520).contains(&compact.len())
            || compact.len() % 2 != 0
            || !compact.bytes().all(|x| x.is_ascii_hexdigit())
        {
            return Err("报文应为 1–260 个十六进制字节，用空格分隔或连续填写".into());
        }
        (0..compact.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&compact[i..i + 2], 16).map_err(|_| "无效字节".into()))
            .collect()
    };
    let request = packet("request")?;
    let response = packet("response")?;
    if request.len() != if rtu { 8 } else { 12 } {
        return Err("请求长度不符，TCP 读请求为 12 字节，RTU 含 CRC 为 8 字节".into());
    }
    let body = if rtu { &request[..] } else { &request[6..] };
    if body[0] != sta || body[1] != fc {
        return Err("请求与所选站号或只读功能码不一致".into());
    }
    let start = u16::from_be_bytes([body[2], body[3]]);
    let count = u16::from_be_bytes([body[4], body[5]]);
    if !(1..=125).contains(&count) || u32::from(start) + u32::from(count) > 65536 {
        return Err("抓包读取范围须在 0–65535 内，每次 1–125 项".into());
    }
    let data=(0..count).map(|i|json!({"name":format!("raw_{i}"),"unit":"-","type":if fc<=2{"bool"}else{"u16"},"offset":start+i})).collect::<Vec<_>>();
    let tx = if rtu {
        1
    } else {
        u16::from_be_bytes([request[0], request[1]])
    };
    let d = Device::parse(
        &json!({"name":"capture","endpoint":"127.0.0.1:1","station":sta,"function":fc,
        "start":start,"count":count,"period_ms":1000,"points":data}),
        false,
    )?;
    let response = if rtu {
        if industrial::rtu_frame(&d) != request {
            return Err("请求 CRC 校验失败".into());
        }
        industrial::from_rtu(&d, &response, tx)?
    } else {
        if d.request(tx).as_slice() != request {
            return Err("请求协议或长度不符".into());
        }
        response
    };
    d.decode(&response, tx)?;
    let mut matches = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        let Some(off) = row["point"]["offset"].as_u64().filter(|n| *n <= 65535) else {
            continue;
        };
        let Some(pos) = (off as usize).checked_sub(start as usize) else {
            continue;
        };
        let width = match row["point"]["type"].as_str() {
            Some("bool") => 1,
            Some("u16" | "i16") if fc >= 3 => 1,
            Some("u32" | "i32" | "f32") if fc >= 3 => 2,
            _ => continue,
        };
        if pos + width > count as usize {
            continue;
        }
        let bytes = if fc <= 2 {
            vec![(response[9 + pos / 8] >> (pos % 8)) & 1]
        } else {
            response[9 + pos * 2..9 + (pos + width) * 2].to_vec()
        };
        matches.push(json!({"index":i,"raw":hex(&bytes),"offset":off}));
    }
    if matches.is_empty() {
        return Err("报文没有完整覆盖任何已定义测点，请核对起始偏移、数量和类型".into());
    }
    Ok(json!({"matches":matches,"start":start,"count":count}))
}

pub fn run(v: &Value) -> R<Value> {
    let trial = v["trial"] == true;
    let rtu = match v["protocol"].as_str() {
        Some("gb-modbus" | "gb-ft12" | "gb-mbus") => return crate::national::run(v),
        Some("sl651") => return crate::sl651::run(v),
        Some("modbus-tcp") => false,
        Some("modbus-rtu") => true,
        Some("tcp-frame") => {
            let mut result = crate::forge::generate(v)?.result;
            let mut cfg = result["profile"].clone();
            cfg["endpoint"] = json!("127.0.0.1:1");
            let d = Device::parse(&cfg, false)?;
            let spec = d.wire.as_ref().ok_or("缺少帧定义")?;
            if let Some(raw) = v["additional"].as_str().filter(|s| !s.trim().is_empty()) {
                let data = unhex(raw)?;
                let values = spec.decode(&d.fields(), &data)?;
                if values.iter().any(Option::is_none) {
                    return Err("补充帧中有无效值，请核对类型".into());
                }
                result["additional"] = json!({"raw":hex(&data),"values":values});
            }
            if trial {
                let last = result["rows"]
                    .as_array()
                    .and_then(|rows| rows.last())
                    .ok_or("缺少验收帧")?;
                let data = unhex(last["raw"].as_str().ok_or("无法读取样本")?)?;
                let (mut client, mut peer) = pair()?;
                peer.write_all(&data).map_err(|_| "回放响应未送达")?;
                let captured = spec.read_from(&mut client, WAIT, Instant::now())?;
                let actual = spec.decode(&d.fields(), &captured)?;
                if captured != data || json!(actual) != last["values"] {
                    return Err("试读与验收帧不一致".into());
                }
                result["loopback"] = json!(true);
            }
            return Ok(result);
        }
        _ => return Err("离线调试支持 Modbus、远动 101、水文 SL 651 和 TCP 定长帧".into()),
    };
    if rtu && trial {
        return Err("RTU 可离线验证报文与 CRC，串口试读需在现场工作区单独确认".into());
    }
    let fc = v["function"]
        .as_u64()
        .filter(|x| (1..=4).contains(x))
        .ok_or("请选择只读功能码 FC01–04")? as u8;
    let sta = v["station"]
        .as_u64()
        .filter(|x| *x >= 1 && *x <= if rtu { 247 } else { 255 })
        .ok_or("请核对非广播站号")? as u8;
    let rows = v["rows"]
        .as_array()
        .filter(|r| (1..=125).contains(&r.len()))
        .ok_or("每次调试 1–125 项")?;
    if let Some(pair) = v.get("capture") {
        if trial {
            return Err("导入报文仅用于离线复算".into());
        }
        return capture(pair, rows, fc, sta, rtu);
    }
    let mut out = Vec::with_capacity(rows.len());
    let mut seen = std::collections::BTreeMap::new();
    let mut labels = std::collections::BTreeMap::new();
    for (i, row) in rows.iter().enumerate() {
        let mut result = register(row, fc, sta, rtu, trial)
            .unwrap_or_else(|e| json!({"status":"failed","reason":e}));
        if let Some(off) = row["point"]["offset"].as_u64().filter(|x| *x <= 65535) {
            let w = if matches!(row["point"]["type"].as_str(), Some("i32" | "u32" | "f32")) {
                2
            } else {
                1
            };
            for n in off..off + w {
                if let Some(j) = seen.insert(n, i) {
                    result = json!({"status":"failed","reason":format!("偏移 {n} 与第 {} 个测点重叠",j+1)});
                    out[j] = json!({"status":"failed","reason":format!("偏移 {n} 与第 {} 个测点重叠",i+1)});
                }
            }
        }
        for (key, label) in [("id", "测点 ID"), ("name", "测点名称")] {
            if let Some(v) = row["point"][key].as_str().filter(|s| !s.is_empty()) {
                if let Some(j) = labels.insert((key, v), i) {
                    result = json!({"status":"failed","reason":format!("{label} 与第 {} 个测点重复",j+1)});
                    out[j] = json!({"status":"failed","reason":format!("{label} 与第 {} 个测点重复",i+1)});
                }
            }
        }
        out.push(result)
    }
    Ok(json!({"rows":out,"protocol":v["protocol"]}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one() -> Value {
        json!({"protocol":"modbus-tcp", "station":1,"function":3,
          "rows":[{"point":{"id":"p","name":"油压","unit":"MPa","type":"u16","semantic":"gauge",
                             "order":"AB","scale":0.01,"offset":200},"raw":"04 D2","expected":12.34}]})
    }

    fn row(v: &Value) -> Value {
        run(v).unwrap()["rows"][0].clone()
    }

    #[test]
    fn zero_missing_decimal_and_invalid_are_distinct() {
        let mut v = one();
        assert_eq!(row(&v)["status"], "passed");
        v["rows"][0]["raw"] = json!("00 00");
        v["rows"][0]["expected"] = json!(0);
        assert_eq!(row(&v)["decoded"], 0.0);
        v["rows"][0]["raw"] = json!("00 03");
        v["rows"][0]["point"]["scale"] = json!(0.1);
        v["rows"][0]["expected"] = json!(0.3);
        assert_eq!(row(&v)["status"], "passed");
        assert!(!matches_reading(1e-17, 0., 0.));
        assert_eq!(show_reading(36.800000000000004), "36.8");
        v["rows"][0]["expected"] = Value::Null;
        assert_eq!(row(&v)["status"], "waiting");
        v["rows"][0]["raw"] = json!("");
        assert_eq!(row(&v)["status"], "waiting");
        v["rows"][0]["raw"] = json!("F0");
        assert_eq!(row(&v)["status"], "failed");
    }

    #[test]
    fn wrong_word_order_suggests_a_unique_fix_without_applying_it() {
        let mut v = one();
        v["rows"][0]["point"]["type"] = json!("f32");
        v["rows"][0]["point"]["order"] = json!("ABCD");
        v["rows"][0]["point"]["scale"] = json!(1);
        v["rows"][0]["raw"] = json!("00004130");
        v["rows"][0]["expected"] = json!(11);
        let r = row(&v);
        assert_eq!(r["suggest_order"], "CDAB");
        assert_eq!(r["status"], "failed");
        v["rows"][0]["point"]["order"] = json!("CDAB");
        assert_eq!(row(&v)["status"], "passed");
        let mut next = one()["rows"][0].clone();
        next["point"]["id"] = json!("b");
        next["point"]["name"] = json!("流量");
        next["point"]["offset"] = json!(201);
        v["rows"].as_array_mut().unwrap().push(next);
        assert!(run(&v).unwrap()["rows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["reason"].as_str().unwrap().contains("重叠")));
        v["rows"][1]["point"]["offset"] = json!(202);
        v["rows"][1]["point"]["id"] = json!("p");
        assert!(row(&v)["reason"].as_str().unwrap().contains("重复"));
    }

    #[test]
    fn read_only_rtu_crc_and_offline_capture() {
        let mut v = one();
        v["protocol"] = json!("modbus-rtu");
        v["function"] = json!(4);
        let r = row(&v);
        assert_eq!(r["status"], "passed");
        assert_eq!(r["rejected"].as_array().unwrap().len(), 4);
        v["capture"] = json!({"request":r["request"],"response":r["response"]});
        assert_eq!(run(&v).unwrap()["matches"][0]["raw"], "04 D2");
        v["capture"]["response"] = json!("01 04 02 04 D2 00 00");
        assert!(run(&v).unwrap_err().contains("CRC"));
        v["capture"]["request"] = json!("01 04 00 C8 00 01 00 00");
        assert!(run(&v).unwrap_err().contains("CRC"));
        v.as_object_mut().unwrap().remove("capture");
        v["station"] = json!(248);
        assert!(run(&v).is_err());
        v["station"] = json!(1);
        v["trial"] = json!(true);
        assert!(run(&v).is_err());
        v["protocol"] = json!("modbus-tcp");
        v["function"] = json!(6);
        assert!(run(&v).is_err());
    }

    #[test]
    fn full_read_envelope_bits_and_transaction_checks() {
        let mut v = one();
        v["capture"] = json!({"request":"17 12 00 00 00 06 01 03 00 C7 00 03","response":"17 12 00 00 00 09 01 03 06 00 01 04 D2 00 00"});
        assert_eq!(run(&v).unwrap()["matches"][0]["raw"], "04 D2");
        v["capture"]["response"] = json!("00 01 00 00 00 09 01 03 06 00 01 04 D2 00 00");
        assert!(run(&v).unwrap_err().contains("事务"));
        v["capture"]["response"] = json!("17 12 00 00 00 03 01 83 02");
        assert!(run(&v).unwrap_err().contains("0x02"));
        v["function"] = json!(1);
        v["rows"][0]["point"]["type"] = json!("bool");
        v["capture"] =
            json!({"request":"000100000006010100C0000B","response":"0001000000050101020005"});
        assert_eq!(run(&v).unwrap()["matches"][0]["raw"], "01");
        v["rows"][0]["point"]["offset"] = json!(203);
        assert!(run(&v).is_err());
    }

    #[test]
    fn independent_frame_cannot_train_and_bad_frames_do_not_pass() {
        let mut v: Value = serde_json::from_str(include_str!("../example.json")).unwrap();
        v["protocol"] = json!("tcp-frame");
        let r = run(&v).unwrap();
        assert_eq!(r["rows"].as_array().unwrap().len(), 6);
        assert_eq!(r["checks"].as_array().unwrap().len(), 3);
        assert_eq!(r["profile"]["points"][0]["order"], "LE");
        v["additional"] = json!("A5 5A 70 01 00 8E 01 02");
        assert!(run(&v).is_err());
        v.as_object_mut().unwrap().remove("additional");
        v["samples"] = json!(v["samples"].as_str().unwrap().replace("36.8", "46.8"));
        let err = run(&v).unwrap_err();
        assert!(err.contains("独立验收") && err.contains("36.8") && err.contains("46.8"));
    }
}
