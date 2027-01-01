//! Compile a station-specific, standalone input decoder from verified message
//! structure. Documents are data; no uploaded text is evaluated or executed.
use crate::{bus::R, sl651_wire::*};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fmt::Write as _, io::Write};

#[derive(Debug)]
struct Custom {
    def: u8,
    name: String,
    unit: String,
}
type Map = BTreeMap<u8, Custom>;

fn octet(v: &Value) -> R<u8> {
    let t = v.as_str().ok_or("要素标识应是两位十六进制数")?;
    if t.len() != 2 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("要素标识应是两位十六进制数".into());
    }
    u8::from_str_radix(t, 16).map_err(|_| "要素标识无法读取".into())
}
fn label(v: &Value, limit: usize) -> R<String> {
    let s = v.as_str().ok_or("请提供有效名称与单位")?.trim();
    if s.is_empty()
        || s.chars().count() > limit
        || !s
            .chars()
            .all(|c| c.is_alphanumeric() || " °%./³²μ℃_-".contains(c))
    {
        return Err("要素名称或单位含不允许的字符或过长".into());
    }
    Ok(s.to_owned())
}
fn extensions(v: &Value) -> R<Map> {
    let mut map = Map::new();
    if !v.is_null() {
        let list = v
            .as_array()
            .filter(|l| l.len() <= 16)
            .ok_or("一次最多 16 条厂家要素定义")?;
        for rule in list {
            let code = octet(&rule["code"])?;
            let def = octet(&rule["def"])?;
            if !private_code(code)
                || rule["encoding"] != "BCD"
                || !(1..=10).contains(&(def >> 3))
                || (def & 7) >= (def >> 3) * 2
            {
                return Err("只允许显式定义 C0–EF 或 7A 的 BCD 扩展，不得覆盖标准要素".into());
            }
            let name = label(&rule["name"], 24)?;
            let unit = label(&rule["unit"], 12)?;
            if map.insert(code, Custom { def, name, unit }).is_some() {
                return Err("厂家要素标识重复".into());
            }
        }
    }
    Ok(map)
}
fn signed_decimal(s: &str) -> Option<String> {
    if s.len() > 32 {
        return None;
    }
    let x = s.strip_prefix('-').unwrap_or(s);
    let (a, b) = x.split_once('.').unwrap_or((x, ""));
    if a.is_empty() || s.ends_with('.') || !a.bytes().chain(b.bytes()).all(|x| x.is_ascii_digit()) {
        return None;
    }
    let a = a.trim_start_matches('0');
    let b = b.trim_end_matches('0');
    let sign = if s.starts_with('-') && (!a.is_empty() || !b.is_empty()) {
        "-"
    } else {
        ""
    };
    Some(format!("{sign}{a}.{b}"))
}
fn report(input: &Value, f: &Observation, raw: &[u8], map: &Map) -> R<Value> {
    let mut refs = BTreeMap::new();
    if !input["refs"].is_null() {
        for r in input["refs"]
            .as_array()
            .filter(|r| r.len() <= 32)
            .ok_or("参照读数列表有误")?
        {
            if refs.insert(octet(&r["code"])?, r).is_some() {
                return Err("同一帧同一要素的参照值重复".into());
            }
        }
    }
    let mut fields = Vec::new();
    for el in &f.elements {
        let id = format!("{:02X}", el.code);
        let (name, unit) = if let Some(c) = map.get(&el.code) {
            if c.def != el.definition {
                return Err(format!("厂家要素 {id} 的长度或小数位与报文不符"));
            }
            (c.name.as_str(), c.unit.as_str())
        } else {
            (el.name, el.unit)
        };
        let test = refs.remove(&el.code);
        let expected = test
            .map(|v| v["value"].as_str().ok_or("参照值应使用精确的十进制文本"))
            .transpose()?;
        let verdict = if let (Some(r), Some(s)) = (test, expected) {
            if el.encoding == "unknown" {
                return Err(format!("参照值指向未知要素 {id}，请先提供要素定义"));
            }
            if r["unit"] != unit {
                return Err(format!("要素 {id} 参照单位不符，请使用 {unit}"));
            }
            let eq = if el.encoding == "HEX" {
                if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("状态字应为八位十六进制".into());
                }
                el.value.as_ref().is_some_and(|v| v.eq_ignore_ascii_case(s))
            } else {
                let wanted =
                    signed_decimal(s).ok_or("请提供十进制参照值，不支持表达式或科学计数法")?;
                el.value.as_deref().and_then(signed_decimal) == Some(wanted)
            };
            if eq {
                "matched"
            } else {
                "mismatch"
            }
        } else if el.encoding == "unknown" {
            "unknown"
        } else if el.value.is_none() {
            "missing"
        } else {
            "unchecked"
        };
        fields.push(json!({"code":id,"def":format!("{:02X}",el.definition),"offset":el.offset,
            "bytes":el.definition>>3,"decimals":if el.encoding=="BCD" {Some(el.definition&7)}else{None},
            "name":name,"unit":unit,"encoding":el.encoding,"value":el.value,"reference":expected,"verdict":verdict,
            "custom":map.contains_key(&el.code)}))
    }
    if let Some(id) = refs.keys().next() {
        return Err(format!("参照读数对应的要素 {id:02X} 不在本帧内"));
    }
    Ok(
        json!({"line":input["line"].as_u64().unwrap_or(1),"holdout":input["holdout"]==true,
      "bytes":raw.len(),"body":raw.len()-17,"sequence":f.sequence,"observed":f.observed,"sent":f.sent,
      "crc":format!("{:04X}",crc16(&raw[..raw.len()-2])),"fields":fields}),
    )
}
fn sanitize(raw: &[u8]) -> Vec<u8> {
    let mut v = raw.to_owned();
    v[8..10].fill(0);
    reseal(&mut v);
    v
}
fn reseal(frame: &mut [u8]) {
    let pos = frame.len() - 2;
    let crc = crc16(&frame[..pos]);
    frame[pos..].copy_from_slice(&crc.to_be_bytes())
}
fn trial(raw: &[u8], other: &[u8], ext: &[Extension]) -> R<()> {
    let (mut receiver, mut device) = crate::protocol_test::pair()?;
    // Two writes across the length field; the second also includes the following frame.
    let mut rest = raw[12..].to_vec();
    rest.extend_from_slice(other);
    device
        .write_all(&raw[..12])
        .and_then(|_| device.write_all(&rest))
        .map_err(|_| "发送本机样本失败")?;
    device
        .shutdown(std::net::Shutdown::Write)
        .map_err(|_| "回放未结束")?;
    for expected in [raw, other] {
        let got = read_frame(&mut receiver)?;
        if got != expected || parse_uplink(&got, ext)? != parse_uplink(expected, ext)? {
            return Err("本机流式拆帧与原始样本不一致".into());
        }
    }
    Ok(())
}

fn faults(raw: &[u8], ext: &[Extension]) -> R<Vec<Value>> {
    let mut cases = Vec::new();
    let mut run = |label: &str, frame: Vec<u8>| -> R<()> {
        let error = parse_uplink(&frame, ext)
            .err()
            .ok_or_else(|| format!("异常样本未被拦截：{label}"))?;
        cases.push(json!({"name":label,"reason":error}));
        Ok(())
    };
    run("截断", raw[..raw.len() - 1].to_vec())?;
    for (label, i, mask) in [
        ("错误帧头", 0, 1),
        ("错误长度", 12, 1),
        ("下行标志", 11, 128),
        ("站址冲突", 28, 1),
        ("非法月份", 33, 0xf0),
        ("缺少观测标识", 30, 1),
        ("错误报尾", raw.len() - 3, 1),
        ("校验损坏", raw.len() - 1, 1),
    ] {
        let mut bad = raw.to_vec();
        bad[i] ^= mask;
        if i != raw.len() - 1 {
            reseal(&mut bad)
        }
        run(label, bad)?
    }
    if let Some(el) = parse_uplink(raw, ext)?
        .elements
        .iter()
        .find(|x| x.encoding == "BCD")
    {
        let mut bad = raw.to_vec();
        bad[el.offset] = 0xfa;
        reseal(&mut bad);
        run("非法 BCD", bad)?
    }
    Ok(cases)
}
fn generate(
    learn: &Observation,
    custom: &Map,
    frames: &[(Vec<u8>, Observation)],
    matched: bool,
) -> String {
    let mut src = String::from(include_str!("sl651_wire.rs"));
    writeln!(
        src,
        "\n// Profile generated by OrangeBee. Scope: HEX uplink decoding only."
    )
    .unwrap();
    writeln!(
        src,
        "// Station address retained. Embedded fixture passcodes cleared and checksums rebuilt."
    )
    .unwrap();
    writeln!(src,"// Samples with supplied references fully matched: {matched}. No field acceptance implied.").unwrap();
    writeln!(
        src,
        "const EXT:&[Extension]=&{:?};",
        custom.iter().map(|(&k, v)| (k, v.def)).collect::<Vec<_>>()
    )
    .unwrap();
    writeln!(src, "pub fn decode(data:&[u8])->Result651<Observation>{{").unwrap();
    writeln!(src, "    let mut f=parse_uplink(data,EXT)?;").unwrap();
    writeln!(
        src,
        "    check_profile(&f,{}, {:?}, {}, {}, &{:?})?;",
        learn.center,
        learn.station,
        learn.class,
        learn.function,
        shape(learn)
    )
    .unwrap();
    if !custom.is_empty() {
        writeln!(src, "    for e in &mut f.elements {{ match e.code {{").unwrap();
        for (tag, c) in custom {
            writeln!(
                src,
                "        {tag} => {{e.name={:?};e.unit={:?};}},",
                c.name, c.unit
            )
            .unwrap()
        }
        writeln!(src, "        _=>() }} }}").unwrap()
    }
    writeln!(src, "    f.elements.sort_by_key(|e|e.code);\n    Ok(f)\n}}").unwrap();
    src.push_str(
        r#"
pub fn receive<R:Read>(source:&mut R)->Result651<Observation> {
    decode(&read_frame(source)?)
}

// Build with rustc --edition=2021 --test or --crate-type lib.
// When compiled as a binary, feed ONE hexadecimal frame via stdin.
#[cfg(not(test))]
#[allow(dead_code)]
fn main()->Result651<()> {
    let mut text=String::new();
    std::io::stdin().take(16_385).read_to_string(&mut text).map_err(|_|"输入应为十六进制文本")?;
    let f=decode(&from_hex(&text)?)?;
    println!("{} / {:02X}H / {}",f.observed,f.function,f.sequence);
    for e in f.elements {
        println!("{:02X}\t{}\t{}\t{}",e.code,e.name,e.value.as_deref().unwrap_or("—"),e.unit);
    }
    Ok(())
}
#[cfg(test)]
mod replay {
    use super::*;
"#,
    );
    // Limit export size. The last example is still covered if the user supplied many.
    for (i, (raw, f)) in frames
        .iter()
        .enumerate()
        .filter(|(i, _)| *i == 0 || *i + 1 == frames.len())
    {
        let mut expected = f
            .elements
            .iter()
            .map(|e| (e.code, e.value.as_deref().unwrap()))
            .collect::<Vec<_>>();
        expected.sort_unstable();
        writeln!(src, "    #[test]\n    fn replay_{}(){{", i + 1).unwrap();
        writeln!(src, "        let mut frame=vec!{:?};", sanitize(raw)).unwrap();
        writeln!(src, "        let result=decode(&frame).unwrap();").unwrap();
        writeln!(src,"        let values=result.elements.iter().map(|e|(e.code,e.value.as_deref().unwrap())).collect::<Vec<_>>();").unwrap();
        writeln!(src, "        assert_eq!(values,vec!{expected:?});").unwrap();
        writeln!(
            src,
            "        assert!(decode(&frame[..frame.len()-1]).is_err());"
        )
        .unwrap();
        writeln!(
            src,
            "        frame[14]^=1; assert!(decode(&frame).is_err());\n    }}"
        )
        .unwrap();
    }
    src.push_str("}\n");
    src
}

// A labelled PDF layout can have placeholder addresses, dates, lengths and CRC.
// Extract shape only. This path cannot create an Observation or provide a value.
struct Layout {
    tags: Vec<(u8, u8)>,
    function: u8,
    class: u8,
    summary: Value,
}
fn layout(v: &Value) -> R<Layout> {
    let raw = from_hex(v["raw"].as_str().ok_or("说明表缺少原始列")?)?;
    if raw.len() < 43
        || raw[..2] != [0x7e, 0x7e]
        || raw[11] >> 4 != 0
        || !matches!(raw[10], 0x30 | 0x32 | 0x33)
        || raw[13] != 2
        || raw[22..24] != [0xf1, 0xf1]
        || raw[30..32] != [0xf0, 0xf0]
        || raw[raw.len() - 3] != 3
        || !raw[29].is_ascii_uppercase()
    {
        return Err("该表不符合所支持的单包上行布局。请选择 30H、32H 或 33H 完整表格".into());
    }
    let end = raw.len() - 3;
    let mut p = 37;
    let mut tags = Vec::new();
    let mut fields = Vec::new();
    while p < end {
        if end - p < 2 || tags.len() >= 32 {
            return Err("说明表中的要素标识不完整或超过 32 项".into());
        }
        let code = raw[p];
        let def = raw[p + 1];
        let size = usize::from(def >> 3);
        if size == 0
            || size + 2 > end - p
            || tags.iter().any(|(k, _)| *k == code)
            || code == 0
            || code >= 0xf0
        {
            return Err(format!(
                "说明表中 {code:02X} 的长度、标识或边界不明确，请截取完整要素表"
            ));
        }
        let (name, unit) = known(code).unwrap_or(("待确认要素", ""));
        tags.push((code, def));
        fields.push(
            json!({"name":name,"unit":unit,"code":format!("{code:02X}"),"def":format!("{def:02X}"),
            "bytes":size,"decimals":if code==0x45||unit.is_empty(){None}else{Some(def&7)}}),
        );
        p += size + 2
    }
    tags.sort_unstable();
    let declared = u16::from_be_bytes([raw[11], raw[12]]) as usize;
    let actual = raw.len() - 17;
    let mut issues = Vec::new();
    if declared != actual {
        issues.push(format!("声明正文 {declared} 字节，表内 {actual} 字节"))
    }
    if raw[3..8] != raw[24..29] {
        issues.push("两处站号不一致".into())
    }
    if crc16(&raw[..=end]) != u16::from_be_bytes([raw[end + 1], raw[end + 2]]) {
        issues.push("表内 CRC 不匹配".into())
    }
    let summary = json!({"fields":fields,"issues":issues,"declared":declared,"actual":actual,
        "class":format!("{:02X}",raw[29]),"function":format!("{:02X}",raw[10]),"line":v["line"].as_u64().unwrap_or(1)});
    Ok(Layout {
        tags,
        function: raw[10],
        class: raw[29],
        summary,
    })
}

pub fn run(v: &Value) -> R<Value> {
    let specification = if v["layout"].is_null() {
        None
    } else {
        Some(layout(&v["layout"])?)
    };
    if let Some(spec) = &specification {
        if v["frames"].as_array().is_some_and(|a| a.is_empty()) {
            if v["trial"] == true {
                return Err("说明表不能代替验收报文".into());
            }
            return Ok(
                json!({"protocol":"sl651","layout":spec.summary,"documentOnly":true,
                "matched":false,"blocked":true,"driver":null,"rows":[],"loopback":false}),
            );
        }
    }
    let list = v["frames"]
        .as_array()
        .filter(|r| (1..=40).contains(&r.len()))
        .ok_or("需要 1–40 条完整上行报文")?;
    let map = extensions(&v["extensions"])?;
    let custom = map.iter().map(|(&k, v)| (k, v.def)).collect::<Vec<_>>();
    let mut rows = Vec::new();
    let mut parsed: Vec<(Vec<u8>, Observation)> = Vec::new();
    let mut holdouts = 0;
    let mut counts = BTreeMap::<String, usize>::new();
    for (i, entry) in list.iter().enumerate() {
        let line = entry["line"].as_u64().unwrap_or(i as u64 + 1);
        let here = |e: String| format!("第 {line} 行，{e}");
        let bytes = from_hex(entry["raw"].as_str().ok_or("请提供十六进制报文")?).map_err(here)?;
        let frame = parse_uplink(&bytes, &custom).map_err(here)?;
        if let Some(spec) = &specification {
            if frame.class != spec.class
                || frame.function != spec.function
                || shape(&frame) != spec.tags
            {
                return Err(here(
                    "上行报文与说明表的报种、测站类型或要素定义不一致".into(),
                ));
            }
        }
        if i == 0 {
            if entry["holdout"] == true {
                return Err("请先给出用于生成协议的首帧".into());
            }
            if custom.iter().any(|k| !shape(&frame).contains(k)) {
                return Err("扩展定义与首帧标识不一致".into());
            }
        } else {
            let base = &parsed[0].1;
            if (
                base.center,
                base.station,
                base.class,
                base.function,
                shape(base),
            ) != (
                frame.center,
                frame.station,
                frame.class,
                frame.function,
                shape(&frame),
            ) {
                return Err(here(
                    "报文来源、报种或要素定义与首帧不一致，请分组上传".into(),
                ));
            }
        }
        if holdouts > 0 && entry["holdout"] != true {
            return Err("验收帧之后不能再加入生成样本".into());
        }
        if entry["holdout"] == true {
            if parsed
                .iter()
                .any(|(_, f)| f.sequence == frame.sequence && f.sent == frame.sent)
            {
                return Err(here(
                    "验收帧与已有报文流水号及发报时间重复，不能独立验收".into(),
                ));
            }
            if parsed.iter().any(|(_, f)| {
                let values = |t: &Observation| {
                    t.elements
                        .iter()
                        .map(|x| (x.code, x.value.clone()))
                        .collect::<BTreeMap<_, _>>()
                };
                values(f) == values(&frame)
            }) {
                return Err(here("验收帧的读数与已有样本相同，请换一组工况".into()));
            }
            holdouts += 1;
        }
        let row = report(entry, &frame, &bytes, &map).map_err(here)?;
        for field in row["fields"].as_array().unwrap() {
            *counts
                .entry(field["verdict"].as_str().unwrap().to_owned())
                .or_default() += 1;
        }
        rows.push(row);
        parsed.push((bytes, frame));
    }
    let count = |k: &str| counts.get(k).copied().unwrap_or(0);
    let first = &parsed[0].1;
    let blocked = count("unknown") + count("missing") + count("mismatch") > 0;
    let matched = !blocked && count("unchecked") == 0;
    let checks = faults(&parsed[0].0, &custom)?;
    let loopback = v["trial"] == true;
    if loopback {
        if blocked {
            return Err("请先处理未识别、缺测或不匹配的要素".into());
        }
        trial(&parsed[0].0, &parsed.last().unwrap().0, &custom)?;
    }
    let driver = if blocked {
        None
    } else {
        let tags = shape(first);
        for (_, frame) in &parsed {
            check_profile(
                frame,
                first.center,
                first.station,
                first.class,
                first.function,
                &tags,
            )?;
        }
        // Only definition samples may be embedded in the exported test suite.
        Some(generate(
            first,
            &map,
            &parsed[..parsed.len() - holdouts],
            matched,
        ))
    };
    let station = first
        .station
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<String>();
    let function = match first.function {
        0x30 => "测试报",
        0x32 => "定时报",
        _ => "加报",
    };
    Ok(
        json!({"protocol":"sl651","version":"SL/T 651-2014","layout":specification.map(|s|s.summary),"rows":rows,"station":station,"center":first.center,
        "class":format!("{:02X}",first.class),"function":format!("{:02X}",first.function),"kind":function,
        "driver":driver,"loopback":loopback,"holdouts":holdouts,"matched":matched,"blocked":blocked,"counts":counts,
        "checks":checks,"scope":"仅限 HEX 上行单包，未连接现场设备"}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    const METER:&str="7E7E0000205290040000320021020018220803135527F1F1002052900448F0F0220803135539230000123438121230035217";
    const SECOND:&str="7E7E0000205290040000320021020019220803140025F1F1002052900448F0F0220803140038121265392300002057034F6B";
    fn input(raw: &str) -> Value {
        json!({"frames":[{"raw":raw}]})
    }
    fn sample() -> Vec<u8> {
        from_hex(METER).unwrap()
    }
    fn make(tags: &str) -> Vec<u8> {
        let mut f = sample()[..37].to_vec();
        f.extend(from_hex(tags).unwrap());
        let n = (f.len() - 14) as u16;
        f[11..13].copy_from_slice(&n.to_be_bytes());
        f.extend([3, 0, 0]);
        reseal(&mut f);
        f
    }

    #[test]
    fn published_meter_has_a_known_crc_and_distinct_reference_readings() {
        let v = sample();
        assert_eq!(v.len(), 50);
        assert_eq!(crc16(&v[..48]), 0x5217);
        let obs = parse_uplink(&v, &[]).unwrap();
        assert_eq!(obs.sequence, 24);
        assert_eq!(obs.observed, "2022-08-03 13:55");
        assert_eq!(obs.sent, "2022-08-03 13:55:27");
        assert_eq!(obs.elements[0].value.as_deref(), Some("1.234"));
        assert_eq!(obs.elements[1].value.as_deref(), Some("12.30"));
        let blank = run(&input(METER)).unwrap();
        assert_eq!(blank["matched"], false);
        assert_eq!(blank["counts"]["unchecked"], 2);
        let checks = blank["checks"].as_array().unwrap();
        assert_eq!(
            checks
                .iter()
                .map(|c| c["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "截断",
                "错误帧头",
                "错误长度",
                "下行标志",
                "站址冲突",
                "非法月份",
                "缺少观测标识",
                "错误报尾",
                "校验损坏",
                "非法 BCD"
            ]
        );
        let labelled = json!({"frames":[{"raw":METER,"refs":[
            {"code":"39","value":"1.234","unit":"m"},{"code":"38","value":"12.3","unit":"V"}]}]});
        assert_eq!(run(&labelled).unwrap()["matched"], true);
    }

    #[test]
    fn two_frames_one_connection_and_each_possible_tcp_split() {
        struct Split<'a>(&'a [u8], usize);
        impl Read for Split<'_> {
            fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
                let n = if self.1 == 0 {
                    out.len()
                } else {
                    out.len().min(self.1)
                };
                let got = self.0.read(&mut out[..n])?;
                self.1 = self.1.saturating_sub(got);
                Ok(got)
            }
        }
        let a = sample();
        let b = from_hex(SECOND).unwrap();
        let bytes = [&a[..], &b[..]].concat();
        for at in 1..bytes.len() {
            let mut source = Split(&bytes, at);
            assert_eq!(read_frame(&mut source).unwrap(), a);
            assert_eq!(read_frame(&mut source).unwrap(), b);
            assert!(read_frame(&mut source).is_err())
        }
        assert!(parse_uplink(&bytes, &[]).is_err());
        trial(&a, &b, &[]).unwrap();
    }

    #[test]
    fn structural_faults_are_rejected_even_with_repaired_crc() {
        let v = sample();
        for n in 0..v.len() {
            assert!(parse_uplink(&v[..n], &[]).is_err());
            assert!(read_frame(&mut Cursor::new(&v[..n])).is_err());
        }
        for i in 0..v.len() {
            let mut f = v.clone();
            f[i] ^= 1;
            assert!(parse_uplink(&f, &[]).is_err());
        }
        for (idx, value) in [
            (0, 0x71),
            (3, 0xfa),
            (10, 0x36),
            (11, 0x80),
            (12, 32),
            (13, 0x16),
            (15, 0),
            (17, 0x13),
            (18, 0x32),
            (19, 0x24),
            (21, 0x60),
            (22, 0x01),
            (24, 0x24),
            (29, 1),
            (30, 0),
            (33, 0x00),
            (35, 0x16),
            (36, 0x60),
            (38, 0x20),
            (41, 0xaf),
            (43, 0x39),
            (44, 0x32),
            (47, 0x17),
        ] {
            let mut f = v.clone();
            f[idx] = value;
            reseal(&mut f);
            assert!(parse_uplink(&f, &[]).is_err(), "index {idx}");
        }
        for body in [
            "3923 00000000 3923 00012345",
            "3923 00000000 11",
            "3900 00",
            "F1F1 00",
            "FF1100 0012",
            "3812 FF24",
        ] {
            assert!(parse_uplink(&make(body), &[]).is_err(), "{body}");
        }
    }

    #[test]
    fn reference_conflict_unknown_missing_and_zero_are_distinct() {
        let bad =
            json!({"frames":[{"raw":METER,"refs":[{"code":"39","value":"12.340","unit":"m"}]}]});
        let out = run(&bad).unwrap();
        assert_eq!(out["counts"]["mismatch"], 1);
        assert!(out["driver"].is_null());
        let mut wrong = bad.clone();
        wrong["frames"][0]["refs"][0]["unit"] = json!("mm");
        assert!(run(&wrong).is_err());
        let f = make("391A 000000 3812 FFFF 2619 000160 C911 0250");
        let r = parse_uplink(&f, &[]).unwrap();
        assert_eq!(r.elements[0].value.as_deref(), Some("0.00"));
        assert_eq!(r.elements[1].value, None);
        assert_eq!(r.elements[2].value.as_deref(), Some("16.0"));
        assert_eq!(r.elements[3].encoding, "unknown");
        assert_eq!(r.elements[3].value, None);
        let m = run(&input(&crate::forge::hex(&f))).unwrap();
        assert!(m["driver"].is_null());
        assert_eq!(m["counts"]["missing"], 1);
        assert_eq!(m["counts"]["unknown"], 1);
        let v = parse_uplink(&make("3923 FF001234"), &[]).unwrap();
        assert_eq!(v.elements[0].value.as_deref(), Some("-1.234"));
        assert!(parse_uplink(&make("3923 FF00123A"), &[]).is_err());
    }

    #[test]
    fn holdout_never_changes_the_contract_or_station() {
        let a = parse_uplink(&sample(), &[]).unwrap();
        let mut b = parse_uplink(&from_hex(SECOND).unwrap(), &[]).unwrap();
        let valid = |x: &Observation| {
            check_profile(x, a.center, a.station, a.class, a.function, &shape(&a))
        };
        valid(&b).unwrap();
        b.station[4] ^= 1;
        assert!(valid(&b).is_err());
        let req = |second: &str| json!({"frames":[{"raw":METER},{"raw":second,"holdout":true}]});
        assert!(run(&req(METER)).is_err());
        let held = run(&req(SECOND)).unwrap();
        assert_eq!(held["holdouts"], 1);
        assert_eq!(held["driver"], run(&input(METER)).unwrap()["driver"]);
        for i in [2, 3, 10, 29] {
            let mut other = from_hex(SECOND).unwrap();
            other[i] ^= 1;
            if i == 3 {
                other[24] = other[3]
            }
            if i == 29 {
                other[29] = 0x4b
            }
            reseal(&mut other);
            let r = run(&req(&crate::forge::hex(&other)));
            assert!(r.is_err(), "{i}");
        }
        let changed = make("391A 001445 3812 1265");
        assert!(run(&req(&crate::forge::hex(&changed))).is_err())
    }

    #[test]
    fn custom_numbers_require_explicit_rules_and_never_echo_the_passcode() {
        let mut input_frame = make("C911 0257");
        input_frame[8] = 0xD3;
        input_frame[9] = 0x6B;
        reseal(&mut input_frame);
        let key = crate::forge::hex(&input_frame);
        let mut request = input(&key);
        assert_eq!(run(&request).unwrap()["blocked"], true);
        request["extensions"] =
            json!([{"code":"C9","def":"11","name":"温度","unit":"℃","encoding":"BCD"}]);
        let result = run(&request).unwrap();
        assert_eq!(result["rows"][0]["fields"][0]["value"], "25.7");
        assert!(!result.to_string().contains(&key));
        let cleared = sanitize(&input_frame);
        assert_eq!(&cleared[8..10], &[0, 0]);
        assert!(parse_uplink(&cleared, &[(0xc9, 0x11)]).is_ok());
        for (field, bad) in [
            ("code", "39"),
            ("def", "19"),
            ("unit", "<script>"),
            ("name", "bad\");"),
            ("encoding", "eval"),
        ] {
            let mut v = request.clone();
            v["extensions"][0][field] = json!(bad);
            assert!(run(&v).is_err())
        }
    }

    #[test]
    fn untrusted_table_is_not_a_measurement() {
        let mut template = make("391A 002730 3812 1290");
        template[10] = 0x33;
        template[12] = 104;
        template[29] = 0x4b;
        template[27] ^= 1;
        let n = template.len();
        template[n - 2..].fill(0);
        let mut req = json!({"frames":[],"layout":{"raw":crate::forge::hex(&template),"line":6}});
        let v = run(&req).unwrap();
        assert_eq!(v["layout"]["issues"].as_array().unwrap().len(), 3);
        assert_eq!(v["layout"]["actual"], 32);
        assert_eq!(v["layout"]["fields"][0]["def"], "1A");
        assert!(v["driver"].is_null() && v["rows"].as_array().unwrap().is_empty());
        let real = include_str!("../examples/sl651-table-check.txt")
            .lines()
            .next()
            .unwrap();
        req["frames"] = json!([{"raw":real}]);
        assert!(run(&req).unwrap()["driver"].is_string());
        req["frames"] = json!([{"raw":METER}]);
        assert!(run(&req).unwrap_err().contains("说明表"));
    }

    #[test]
    fn m21f_five_minute_rainfall_and_decimal_bounds() {
        let src = include_str!("../examples/sl651-m21f.txt");
        let first = src.lines().find_map(|v| v.strip_prefix("报文：")).unwrap();
        let p = parse_uplink(&from_hex(first).unwrap(), &[]).unwrap();
        assert_eq!(
            p.elements
                .iter()
                .map(|e| (e.code, e.value.as_deref().unwrap()))
                .collect::<Vec<_>>(),
            [
                (0x20, "13.0"),
                (0x22, "4.0"),
                (0x39, "0.550"),
                (0x38, "12.68")
            ]
        );
        for code in 0x1a..=0x26 {
            let p = parse_uplink(&make(&format!("{code:02X}19000045")), &[]).unwrap();
            assert_eq!(p.elements[0].value.as_deref(), Some("4.5"));
            assert_eq!(p.elements[0].unit, "mm");
            assert!(parse_uplink(&make(&format!("{code:02X}1A000045")), &[]).is_err())
        }
        assert!(parse_uplink(&make("2219100000"), &[]).is_err());
        for code in 0x29..=0x31 {
            let p = parse_uplink(&make(&format!("{code:02X}2B0000001234")), &[]).unwrap();
            assert_eq!(p.elements[0].value.as_deref(), Some("1.234"));
            assert_eq!(p.elements[0].unit, "m³/s");
        }
        for bad in ["2936000000001234", "292B1000001234", "371B101234"] {
            assert!(parse_uplink(&make(bad), &[]).is_err());
        }
        let p = parse_uplink(&make("371B001234"), &[]).unwrap();
        assert_eq!(p.elements[0].value.as_deref(), Some("1.234"));
        assert_eq!(p.elements[0].unit, "m/s");
    }
    #[test]
    fn bounds_and_calendar() {
        assert!(from_hex(&"7E".repeat(4113)).is_err());
        assert!(from_hex("7E 7").is_err());
        assert!(from_hex("7E7EZ9").is_err());
        assert!(run(&json!({"frames":vec![json!({"raw":METER});41]})).is_err());
        let mut f = sample();
        for year in [0x24, 0x23] {
            f[16..19].copy_from_slice(&[year, 2, 0x29]);
            f[32..35].copy_from_slice(&[year, 2, 0x29]);
            reseal(&mut f);
            assert_eq!(parse_uplink(&f, &[]).is_ok(), year == 0x24)
        }
        let mut f = sample();
        f[10] = 0x30;
        reseal(&mut f);
        assert_eq!(parse_uplink(&f, &[]).unwrap().function, 0x30);
        let d = (1..=33)
            .map(|i| format!("{:02X}0800", i + 0x50))
            .collect::<String>();
        assert!(parse_uplink(&make(&d), &[]).is_err());
    }
}
