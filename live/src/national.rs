//! Local-only protocol compilation for read-only national-standard frame families.
//! The detector proposes a document structure. Rust independently checks each byte,
//! the allowed read scope, data quality and every supplied reference before export.
use crate::{national_wire::*, protocol_test::pair};
use serde_json::{json, Value};
use std::{
    fmt::Write as _,
    io::{Read, Write},
};

struct Template {
    profile: Profile,
    fields: Vec<Field>,
    explicit: bool,
}
struct Example {
    request: Vec<u8>,
    response: Vec<u8>,
    frame: Frame,
    holdout: bool,
}
fn label(v: &Value, limit: usize) -> Check<String> {
    let x = v.as_str().ok_or("测点名称和单位不能为空")?.trim();
    if x.is_empty()
        || x.chars().count() > limit
        || !x
            .chars()
            .all(|c| c.is_alphanumeric() || " _%/.-°℃³²μ".contains(c))
    {
        return Err("测点名称或单位过长或含非法字符".into());
    }
    Ok(x.into())
}
fn defs(v: &Value) -> Check<Vec<Field>> {
    if v.is_null() {
        return Ok(Vec::new());
    }
    let list = v
        .as_array()
        .filter(|t| t.len() <= 128)
        .ok_or("请提供最多 128 项有序字段定义")?;
    let mut fields = Vec::new();
    for f in list {
        let name = label(&f["name"], 24)?;
        let unit = label(&f["unit"], 12)?;
        let address = f["address"]
            .as_u64()
            .filter(|n| *n < 1 << 24)
            .ok_or("测点地址无效")? as u32;
        let decimals = f["decimals"]
            .as_u64()
            .filter(|n| *n <= 6)
            .ok_or("小数位应为 0–6")? as u8;
        let kind = match f["kind"].as_str() {
            Some("bit") => Kind::Bit,
            Some("dpi") => Kind::Dpi,
            Some("u16") => Kind::U16,
            Some("i16") => Kind::I16,
            Some("i32") => Kind::I32,
            Some("u32") => Kind::U32,
            Some("f32") => Kind::Float,
            Some("u32cdab") => Kind::U32Swap,
            Some("i32cdab") => Kind::I32Swap,
            Some("f32cdab") => Kind::FloatSwap,
            _ => return Err("不支持该字段类型或字序".into()),
        };
        if fields
            .iter()
            .any(|x: &Field| x.name == name || x.address == address)
        {
            return Err("测点名称或地址重复".into());
        }
        let raw_range = match (f.get("rawMin"), f.get("rawMax")) {
            (None, None) => None,
            (Some(a), Some(b)) => {
                let low = a.as_i64().ok_or("有效原码下限应为整数")?;
                let high = b.as_i64().ok_or("有效原码上限应为整数")?;
                let (start, end) = match kind {
                    Kind::U16 => (0, 65535),
                    Kind::I16 => (-32768, 32767),
                    _ => return Err("原码范围只适用于 16 位整型寄存器".into()),
                };
                if low >= high || low < start || high > end {
                    return Err("原码范围超出字段类型或上下限错误".into());
                }
                Some((low as i32, high as i32))
            }
            _ => return Err("必须同时提供原码范围上下限".into()),
        };
        fields.push(Field {
            raw_range,
            address,
            kind,
            decimals,
            name,
            unit,
        })
    }
    Ok(fields)
}
// Decimal comparison is textual. Do not silently round a mismatched float, scale or unit.
fn normal(s: &str) -> Check<String> {
    let v = s.strip_prefix('-').unwrap_or(s);
    let (i, d) = v.split_once('.').unwrap_or((v, ""));
    if s.len() > 80
        || i.is_empty()
        || v.ends_with('.')
        || !i.bytes().chain(d.bytes()).all(|b| b.is_ascii_digit())
    {
        return Err("参照值必须是十进制数，不支持表达式或科学计数法".into());
    }
    let i = i.trim_start_matches('0');
    let d = d.trim_end_matches('0');
    Ok(format!(
        "{}{i}.{d}",
        if s.starts_with('-') && (!i.is_empty() || !d.is_empty()) {
            "-"
        } else {
            ""
        }
    ))
}
fn mode(v: &Value, frame: &Value) -> Check<Wire> {
    if v["protocol"] == "gb-mbus" {
        return Ok(Wire::Meter);
    }
    if v["protocol"] == "gb-ft12" {
        let widths: [u8; 4] = serde_json::from_value(v["widths"].clone())
            .map_err(|_| "请提供 101 地址宽度，示例 2,1,2,2")?;
        return Ok(Wire::Ft(widths));
    }
    let len = hex_bytes(
        frame["request"]
            .as_str()
            .ok_or("需要与响应配对的只读请求")?,
    )?
    .len();
    match v["transport"].as_str().unwrap_or("auto") {
        "tcp" => Ok(Wire::Tcp),
        "rtu" => Ok(Wire::Rtu),
        "auto" if len == 8 => Ok(Wire::Rtu),
        "auto" if len == 12 => Ok(Wire::Tcp),
        _ => Err("请指定 Modbus RTU 或 TCP，并提供完整请求".into()),
    }
}
fn describe(w: Wire, f: u8) -> &'static str {
    match (w, f) {
        (Wire::Meter, 0x72) => "可变记录",
        (Wire::Meter, 0x73) => "固定计数",
        (Wire::Ft(_), 1) => "单点遥信",
        (Wire::Ft(_), 3) => "双点遥信",
        (Wire::Ft(_), 11) => "遥测标度值",
        (Wire::Ft(_), 13) => "短浮点遥测",
        (Wire::Ft(_), 15) => "累计量",
        (_, 1) => "读线圈",
        (_, 2) => "读离散输入",
        (_, 3) => "读保持寄存器",
        (_, 4) => "读输入寄存器",
        _ => "未识别",
    }
}
fn probe(w: Wire, s: &Example) -> Check<()> {
    let (mut rx, mut tx) = pair()?;
    let send_error = |_| "本机回放写入失败";
    // Two response frames, one byte stream. RTU and FT1.2 reuse the local transport
    // solely as a stream simulator. No ethernet/serial conversion or field command.
    if !s.request.is_empty() {
        let query = mb_request(w, &s.frame.profile, s.frame.transaction.unwrap_or(0))?;
        if query != s.request {
            return Err("生成的读取范围与文件不一致".into());
        }
        rx.write_all(&query).map_err(send_error)?;
        let mut delivered = vec![0; query.len()];
        tx.read_exact(&mut delivered)
            .map_err(|_| "回环请求不完整")?;
        if delivered != s.request {
            return Err("回环请求与文件不一致".into());
        }
    }
    let mut data = s.response.clone();
    data.extend(&s.response);
    let at = s.response.len() / 2;
    tx.write_all(&data[..at]).map_err(send_error)?;
    tx.write_all(&data[at..]).map_err(send_error)?;
    for _ in 0..2 {
        let response = read_reply(w, &mut rx)?;
        if response != s.response || inspect(w, &s.request, &response)?.profile != s.frame.profile {
            return Err("本机试读与文件不一致".into());
        }
    }
    Ok(())
}
fn negative(w: Wire, s: &Example) -> Check<Vec<Value>> {
    let b = &s.response;
    let n = b.len();
    let mut cases = Vec::new();
    let mut reject = |name: &str, data: Vec<u8>| -> Check<()> {
        let reason = match inspect(w, &s.request, &data) {
            Err(e) => e,
            Ok(p) if p.profile != s.frame.profile => "测站或地址超出已验证范围".to_string(),
            Ok(_) => return Err(format!("异常测试「{name}」意外通过")),
        };
        cases.push(json!({"name":name,"reason":reason}));
        Ok(())
    };
    reject("截断", b[..n - 1].to_vec())?;
    reject("单帧夹带另一帧", [&b[..], &b[..]].concat())?;
    let mut c = b.clone();
    let mut d = b.clone();
    let mut e = b.clone();
    let mut f = b.clone();
    match w {
        Wire::Rtu => {
            c[n - 1] ^= 1;
            reject("CRC 损坏", c)?;
            d[0] ^= 1;
            let sum = rtu_sum(&d[..n - 2]);
            d[n - 2..].copy_from_slice(&sum);
            reject("站号变化且 CRC 有效", d)?;
            e[1] ^= 1;
            let sum = rtu_sum(&e[..n - 2]);
            e[n - 2..].copy_from_slice(&sum);
            reject("功能码不符", e)?;
            f[2] ^= 1;
            let sum = rtu_sum(&f[..n - 2]);
            f[n - 2..].copy_from_slice(&sum);
            reject("字节数不符", f)?;
        }
        Wire::Tcp => {
            c[1] ^= 1;
            reject("事务号错配", c)?;
            d[6] ^= 1;
            reject("站号变化", d)?;
            e[3] ^= 1;
            reject("协议标识有误", e)?;
            f[5] ^= 1;
            reject("长度有误", f)?;
        }
        Wire::Meter => {
            c[n - 2] ^= 1;
            reject("校验和损坏", c)?;
            d[2] ^= 1;
            reject("双长度冲突", d)?;
            e[7] ^= 1;
            e[n - 2] = ft_sum(&e[4..n - 2]);
            reject("换表且校验有效", e)?;
            let status = if f[6] == 0x73 { 12 } else { 16 };
            f[status] |= 8;
            f[n - 2] = ft_sum(&f[4..n - 2]);
            reject("水表故障", f)?;
        }
        Wire::Ft(_) => {
            c[n - 2] ^= 1;
            reject("校验和损坏", c)?;
            d[2] ^= 1;
            reject("双长度冲突", d)?;
            e[5] ^= 1;
            e[n - 2] = ft_sum(&e[4..n - 2]);
            reject("换站且校验有效", e)?;
            f[n - 3] |= 0x80;
            f[n - 2] = ft_sum(&f[4..n - 2]);
            reject("数据品质无效", f)?;
        }
    }
    Ok(cases)
}
fn profile_code(p: &Profile) -> String {
    let meter = match &p.meter {
        None => "None".to_string(),
        Some(m) => {
            let records = m
                .records
                .iter()
                .map(|record| format!("vec!{record:?}"))
                .collect::<Vec<_>>()
                .join(",");
            format!(
                "Some(Meter{{id:{},manufacturer:{:?},version:{:?},medium:{},records:vec![{}]}})",
                m.id, m.manufacturer, m.version, m.medium, records
            )
        }
    };
    format!(
        "Profile {{ link:{}, common:{}, origin:{}, function:{}, addresses:vec!{:?}, meter:{} }}",
        p.link, p.common, p.origin, p.function, p.addresses, meter
    )
}
fn generate(mode: Wire, profiles: &[Template], examples: &[Example], matched: bool) -> String {
    let mut text = include_str!("national_wire.rs").replace(
        "include!(\"meter_wire.rs\");",
        include_str!("meter_wire.rs"),
    );
    let _ = writeln!(
        text,
        "\n// OrangeBee generated read-only decoder. References all matched: {matched}."
    );
    let _=writeln!(text,"// Valid only for the station, ADU type and address sets below. Not field acceptance.\nconst MODE:Wire=Wire::{mode:?};");
    text.push_str("fn verified() -> Vec<(Profile,Vec<Field>)> { vec![\n");
    for schema in profiles {
        let _ = writeln!(text, "({},vec![", profile_code(&schema.profile));
        for f in &schema.fields {
            let _=writeln!(text,"Field{{address:{},kind:Kind::{:?},decimals:{},name:{:?}.into(),unit:{:?}.into(),raw_range:{:?}}},",f.address,f.kind,f.decimals,f.name,f.unit,f.raw_range);
        }
        text.push_str("]),\n");
    }
    text.push_str("] }\n");
    text.push_str(
        r#"
// For Modbus, pass a zero-based profile index and transaction ID. FT1.2 and M-Bus are receive-only.
pub fn read_query(index:usize,transaction:u16)->Check<Vec<u8>>{
   let list=verified();
   let (profile,_)=list.get(index).ok_or("No verified profile at that index")?;
   mb_request(MODE,profile,transaction)
}
pub fn decode(request:&[u8],response:&[u8])->Check<Frame>{
   let pkt=inspect(MODE,request,response)?;
   let (_,fields)=verified().into_iter().find(|(p,_)|p==&pkt.profile)
     .ok_or("Unverified station, function or address set")?;
   pkt.apply(&fields)
}
pub fn receive<R:Read>(request:&[u8],stream:&mut R)->Check<Frame>{
    decode(request,&read_reply(MODE,stream)?)
}
// CLI consumes one complete hexadecimal exchange: request | response. FT1.2 / M-Bus: frame only.
#[cfg(not(test))]
#[allow(dead_code)]
fn main()->Check<()>{
    let mut data=String::new();
    std::io::stdin().take(4098).read_to_string(&mut data).map_err(|_|"Invalid input")?;
    if data.len()>4096{return Err("Input too long".into())}
    let (q,r)=match data.split_once('|'){
        Some((a,b))=>(hex_bytes(a)?,hex_bytes(b)?),
        None=>(Vec::new(),hex_bytes(&data)?),
    };
    let frame=decode(&q,&r)?;
    for v in frame.readings{println!("{}\t{}\t{}\t{}",v.address,v.name,v.value,v.unit)}
    Ok(())
}
#[cfg(test)]
mod samples {
    use super::*;
"#,
    );
    for (i, s) in examples.iter().filter(|e| !e.holdout).enumerate() {
        let _ = writeln!(
            text,
            "#[test] fn capture_{i}() {{let q:&[u8]=&{:?};let r:&[u8]=&{:?};",
            s.request, s.response
        );
        if !s.request.is_empty() {
            let index = profiles
                .iter()
                .position(|t| t.profile == s.frame.profile)
                .expect("validated schema");
            let _ = writeln!(
                text,
                "assert_eq!(read_query({index},{}).unwrap(),q);",
                s.frame.transaction.unwrap_or(0)
            );
        } else {
            text.push_str("assert!(read_query(0,0).is_err());\n");
        }
        let values = s
            .frame
            .readings
            .iter()
            .map(|x| (x.address, x.value.as_str(), x.unit.as_str()))
            .collect::<Vec<_>>();
        let _=writeln!(text,"let a=decode(q,r).unwrap();assert_eq!(a.readings.iter().map(|x|(x.address,x.value.as_str(),x.unit.as_str())).collect::<Vec<_>>(),vec!{values:?});");
        text.push_str("assert!(decode(q,&r[..r.len()-1]).is_err());let mut stream=std::io::Cursor::new([r,r].concat());for _ in 0..2{assert_eq!(receive(q,&mut stream).unwrap(),a);}}\n");
    }
    text.push_str("}\n");
    text
}

fn rows(v: &Value) -> Check<&[Value]> {
    v.as_array()
        .filter(|x| (1..=40).contains(&x.len()))
        .map(|x| x.as_slice())
        .ok_or_else(|| "一次上传 1–40 组完整报文".into())
}
fn read_sample(
    item: &Value,
    w: Wire,
    hold: bool,
    schemas: &mut Vec<Template>,
) -> Check<(Example, Vec<Value>, bool)> {
    let request = match item["request"].as_str() {
        Some(t) if !t.is_empty() => hex_bytes(t)?,
        _ if matches!(w, Wire::Ft(_) | Wire::Meter) => Vec::new(),
        _ => return Err("请保留响应对应的原始请求".into()),
    };
    let response = hex_bytes(item["raw"].as_str().ok_or("缺少完整数据帧")?)?;
    let packet = inspect(w, &request, &response)?;
    let p = &packet.profile;
    if let Some(t) = schemas.first() {
        if (t.profile.link, t.profile.common, t.profile.origin) != (p.link, p.common, p.origin) {
            return Err("站号、公共地址或源地址变化，请分站上传".into());
        }
    }
    let supplied = defs(&item["fields"])?;
    if matches!(w, Wire::Ft(_)) && supplied.iter().any(|f| f.raw_range.is_some()) {
        return Err("原码范围仅供 Modbus 16 位整数测点使用".into());
    }
    if w == Wire::Meter {
        if !supplied.is_empty() {
            return Err("水表字段由报文定义，不接受手动改写".into());
        }
        if schemas.first().is_some_and(|s| s.profile != *p) {
            return Err(
                "表号、介质、单位、存储号或记录布局变化，请按同一水表同类报文重新上传".into(),
            );
        }
    }
    let template = match schemas.iter().position(|x| x.profile == *p) {
        Some(index) => {
            let t = &schemas[index];
            if !supplied.is_empty() && (t.fields != supplied || hold) {
                return Err("同一地址组的字段已经锁定，验收报文不允许重新定义".into());
            }
            t
        }
        None => {
            if hold {
                return Err("验收报文的功能码或地址范围未在样本中出现".into());
            }
            if schemas.len() >= 16 {
                return Err("一次最多 16 组测点定义".into());
            }
            if schemas.iter().any(|s| {
                s.profile.function == p.function
                    && s.profile.addresses.iter().any(|a| p.addresses.contains(a))
            }) {
                return Err("同一功能下的地址范围重叠，请先按采集组拆分".into());
            }
            let explicit = !supplied.is_empty();
            let fields = if explicit {
                supplied
            } else {
                packet.defaults()
            };
            schemas.push(Template {
                profile: p.clone(),
                fields,
                explicit,
            });
            &schemas[schemas.len() - 1]
        }
    };
    let result = packet.apply(&template.fields)?;
    let refs = if item["refs"].is_null() {
        &[][..]
    } else {
        item["refs"].as_array().ok_or("参照值格式错误")?.as_slice()
    };
    if !refs.is_empty() && refs.len() != result.readings.len() {
        return Err(format!(
            "读数有 {} 项，参照有 {} 项。参照请按地址递增提供",
            result.readings.len(),
            refs.len()
        ));
    }
    let mut fields = Vec::with_capacity(result.readings.len());
    for (i, reading) in result.readings.iter().enumerate() {
        let f = &template.fields[i];
        let ex = refs.get(i);
        let expected = ex
            .map(|e| e["value"].as_str().ok_or("参照值格式错误"))
            .transpose()?;
        let mut ref_unit = None;
        let verdict = if let Some(e) = ex {
            ref_unit = e.get("unit").map(|v| label(v, 12)).transpose()?;
            if ref_unit.as_deref().is_some_and(|u| u != reading.unit) {
                "unit"
            } else if normal(expected.unwrap_or(""))? == normal(&reading.value)? {
                "matched"
            } else {
                "mismatch"
            }
        } else {
            "unchecked"
        };
        fields.push(json!({"address":reading.address,"name":reading.name,"value":reading.value,"unit":reading.unit,
           "format":format!("{:?}",f.kind),"decimals":f.decimals,"sequence":reading.sequence,"rawRange":f.raw_range,"verdict":verdict,
           "reference":expected,"referenceUnit":ref_unit}));
    }
    Ok((
        Example {
            request,
            response,
            frame: result,
            holdout: hold,
        },
        fields,
        template.explicit,
    ))
}

// Convert only verified read spans. Replay them with the production collector's
// own request builder and decoder before offering an offline project preview.
fn collector_groups(
    mode: Wire,
    schemas: &[Template],
    samples: &[Example],
    rows: &[Value],
) -> Check<Vec<Value>> {
    use crate::{bus::Device, forge::hex, industrial, proposal::matches_reading};
    let mut groups = Vec::new();
    let mut seen = Vec::new();
    for (e, row) in samples.iter().zip(rows) {
        let p = &e.frame.profile;
        let template = schemas
            .iter()
            .find(|s| &s.profile == p)
            .ok_or("缺少对应采集组")?;
        if p.addresses.len() > 125 {
            return Err("工程采集组上限为 125 项。请按设备实际请求分组。".into());
        }
        if !template.explicit && p.function >= 3 {
            return Err("寄存器缺少明确的类型与单位，暂不带入设备工程。".into());
        }
        let line = row["responseLine"]
            .as_u64()
            .filter(|x| (2..=1_048_576).contains(x))
            .ok_or("文件缺少响应行号")?;
        let first = p.addresses[0];
        let start = match mode {
            Wire::Tcp => 9,
            Wire::Rtu => 3,
            _ => return Err("仅 Modbus 支持生成采集组".into()),
        };
        let payload = &e.response[start..start + e.response[start - 1] as usize];
        let mut points = Vec::new();
        let mut expected = Vec::new();
        let mut width = 0;
        for (i, f) in template.fields.iter().enumerate() {
            let (kind, order, n) = match f.kind {
                Kind::Bit => ("bool", "AB", 1),
                Kind::U16 => ("u16", "AB", 1),
                Kind::I16 => ("i16", "AB", 1),
                Kind::U32 => ("u32", "ABCD", 2),
                Kind::I32 => ("i32", "ABCD", 2),
                Kind::Float => ("f32", "ABCD", 2),
                Kind::U32Swap => ("u32", "CDAB", 2),
                Kind::I32Swap => ("i32", "CDAB", 2),
                Kind::FloatSwap => ("f32", "CDAB", 2),
                Kind::MeterBcd | Kind::MeterInt => return Err("水表不使用 Modbus 寄存器".into()),
                Kind::Dpi => return Err("双点遥信不能映射为 Modbus".into()),
            };
            let bits = f.kind == Kind::Bit;
            let raw = if bits {
                format!("{:02X}", (payload[width / 8] >> (width % 8)) & 1)
            } else {
                hex(&payload[width * 2..(width + n) * 2])
            };
            width += n;
            let reference = row["fields"][i]["reference"]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|x| x.is_finite())
                .ok_or("缺少参照读数")?;
            expected.push(reference);
            let scale = 1.0 / 10f64.powi(i32::from(f.decimals));
            let origin = json!({"document":"Modbus","line":line,"header":"Modbus ADU","excerpt":format!("FC{:02} offset {} / {} / {}",p.function,f.address,raw,reference),
               "addressing":"offset","function":p.function,"extraction":"rules","fields":{},"corrected":[],"reviewed":false,
               "example":{"raw":raw,"expected":reference,"tolerance":0}});
            let mut point = json!({"id":format!("fc{:02}_{}",p.function,f.address),"name":f.name,"unit":f.unit,"offset":f.address,
                "type":kind,"order":order,"scale":scale,"bias":0,"semantic":if bits{"state"}else{"gauge"},"origin":origin});
            if let Some((lo, hi)) = f.raw_range {
                point["min"] = json!(f64::from(lo) * scale);
                point["max"] = json!(f64::from(hi) * scale);
            }
            points.push(point);
        }
        let config = json!({"name":"Modbus","endpoint":"127.0.0.1:15020","station":p.link,
           "function":p.function,"start":first,"count":p.addresses.len(),"period_ms":1000,"points":points});
        let d = Device::parse(&config, false)?;
        let tx = e.frame.transaction.unwrap_or(1);
        let (request, answer) = if mode == Wire::Rtu {
            (
                industrial::rtu_frame(&d),
                industrial::from_rtu(&d, &e.response, tx)?,
            )
        } else {
            (d.request(tx).to_vec(), e.response.clone())
        };
        if request != e.request {
            return Err("现场采集器重建的读取范围与请求不一致".into());
        }
        let values = d.decode(&answer, tx)?;
        if values.len() != expected.len()
            || !values
                .iter()
                .zip(expected)
                .all(|(x, y)| x.is_some_and(|n| matches_reading(n, y, 0.0)))
        {
            return Err(
                "原有采集器与参照值有差异，暂不生成工程。请核对字序、倍率与浮点精度。".into(),
            );
        }
        if !e.holdout && !seen.contains(&p) {
            seen.push(p);
            groups.push(json!({"name":format!("{} · {}",describe(mode,p.function),first),"station":p.link,"function":p.function,"points":points}))
        }
    }
    Ok(groups)
}

pub fn run(v: &Value) -> Check<Value> {
    let batch = rows(&v["frames"])?;
    if v["protocol"] == "gb-ft12" && v["widths"].is_null() {
        let first = &batch[0];
        if first["holdout"] == true || first["request"].as_str().is_some_and(|q| !q.is_empty()) {
            return Err("请从第一条上行数据帧开始，不得用验收帧或命令定规则".into());
        }
        let data = hex_bytes(first["raw"].as_str().ok_or("缺少上行数据帧")?)?;
        let mut choices = Vec::new();
        for link in 1..=2 {
            for cot in 1..=2 {
                for common in 1..=2 {
                    for object in 1..=3 {
                        let widths = [link, cot, common, object];
                        if inspect(Wire::Ft(widths), &[], &data).is_ok() {
                            choices.push(widths)
                        }
                    }
                }
            }
        }
        if choices.is_empty() {
            let message = inspect(Wire::Ft([2, 1, 2, 2]), &[], &data)
                .err()
                .unwrap_or_default();
            return Err(format!(
                "未找到有效的 101 结构。按常用地址宽度核对，{message}"
            ));
        }
        return Ok(
            json!({"protocol":"gb-ft12","needsWidths":true,"blocked":true,"candidates":choices,"driver":null,"loopback":false}),
        );
    }
    let w = mode(v, &batch[0])?;
    let (family, version, scope) = match w {
        Wire::Rtu => (
            "Modbus RTU",
            "GB/T 19582.1-2008 · GB/T 19582.2-2008",
            "只读功能码 01–04，未打开串口。",
        ),
        Wire::Tcp => (
            "Modbus TCP",
            "GB/T 19582.1-2008 · GB/T 19582.3-2008",
            "只读功能码 01–04，未连接现场。",
        ),
        Wire::Meter => (
            "有线水表 M-Bus",
            "GB/T 36243-2018 · C 型接口",
            "仅核对有线水表明文响应，未连接表具。",
        ),
        Wire::Ft(_) => (
            "远动 101",
            "GB/T 18657.1-2002 · FT1.2",
            "只读解析 101 从站上行子集，未建立远动会话。",
        ),
    };
    let mut schemas: Vec<Template> = Vec::new();
    let mut parsed: Vec<Example> = Vec::new();
    let mut rows = Vec::new();
    let (mut held, mut total, mut missing, mut mismatch) = (0, 0, 0, 0);
    for (i, item) in batch.iter().enumerate() {
        let line = item["line"].as_u64().unwrap_or(i as u64 + 1);
        let hold = if item["holdout"].is_null() {
            false
        } else {
            item["holdout"].as_bool().ok_or("验收标记格式错误")?
        };
        if held != 0 && !hold {
            return Err("验收数据应放在所有样本之后".into());
        }
        if hold {
            held += 1
        }
        let (s, fields, explicit) =
            read_sample(item, w, hold, &mut schemas).map_err(|e| format!("第 {line} 行，{e}"))?;
        total += fields.len();
        if total > 512 {
            return Err("一次最多复核 512 项读数，请拆分文件".into());
        }
        if hold
            && parsed.iter().any(|e| {
                e.frame.profile == s.frame.profile
                    && e.frame.readings.iter().map(|v| &v.value).eq(s
                        .frame
                        .readings
                        .iter()
                        .map(|v| &v.value))
            })
        {
            return Err(format!(
                "第 {line} 行，验收读数与已有样本重复。请用另一组实际工况，不能只换事务号"
            ));
        }
        for f in &fields {
            if f["verdict"] == "unchecked" {
                missing += 1
            } else if f["verdict"] != "matched" {
                mismatch += 1
            }
        }
        let p = &s.frame.profile;
        rows.push(json!({"function":p.function,"kind":describe(w,p.function),"line":line,
          "responseLine":item["responseLine"].as_u64().unwrap_or(line),"bytes":s.response.len(),"requestBytes":s.request.len(),
          "start":p.addresses[0],"count":p.addresses.len(),"transaction":s.frame.transaction,"cause":s.frame.cause,
          "explicit":explicit,"holdout":hold,"fields":fields}));
        parsed.push(s);
    }
    let blocked = mismatch > 0;
    let matched = !blocked && missing == 0;
    let loopback = !blocked && v["trial"] == true;
    let mut checks = Vec::new();
    for (index, s) in parsed.iter().enumerate() {
        let tests = negative(w, s)?;
        if index == 0 {
            checks = tests
        }
        if loopback {
            probe(w, s)?
        }
    }
    let driver = if blocked {
        None
    } else {
        Some(generate(w, &schemas, &parsed, matched))
    };
    let (groups, group_note) = if matched && matches!(w, Wire::Rtu | Wire::Tcp) {
        match collector_groups(w, &schemas, &parsed, &rows) {
            Ok(g) => (g, None),
            Err(error) => (vec![], Some(error)),
        }
    } else {
        (vec![], None)
    };
    let p = &schemas[0].profile;
    let widths = if let Wire::Ft(x) = w { Some(x) } else { None };
    Ok(
        json!({"protocol":v["protocol"],"version":version,"family":family,"scope":scope,"widths":widths,
      "station":p.link,"meter":p.meter.as_ref().map(|m|format!("{:08}",m.id)),"common":p.common,"origin":p.origin,"groups":schemas.len(),"rows":rows,
      "collection":groups,"collectionNote":group_note,"blocked":blocked,"matched":matched,"unchecked":missing,"total":total,"mismatch":mismatch,"holdouts":held,
      "checks":checks,"faults":checks.len()*parsed.len(),"loopback":loopback,"driver":driver}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};
    fn h(s: &str) -> Vec<u8> {
        hex_bytes(s).unwrap()
    }
    fn r(s: &str) -> Vec<u8> {
        let mut b = h(s);
        b.extend(rtu_sum(&b));
        b
    }
    fn packet(body: &str) -> Vec<u8> {
        let t = h(body);
        let n = t.len() as u8;
        let mut b = vec![0x68, n, n, 0x68];
        b.extend(&t);
        b.extend([ft_sum(&t), 0x16]);
        b
    }
    fn problem(f: Vec<u8>, msg: &str) {
        let err = inspect(Wire::Ft([2, 1, 2, 2]), &[], &f).unwrap_err();
        assert!(err.contains(msg), "{err}")
    }
    fn values(p: Packet) -> Vec<String> {
        p.apply(&p.defaults())
            .unwrap()
            .readings
            .into_iter()
            .map(|x| x.value)
            .collect()
    }
    const LEVEL: &str = "01030100000185F6";
    const RSP: &str = "01030202F238A1";
    const COUNT: &str = "680F0F68080C000F01030C008130DA16000007DB16";
    const BAD:&str="682B2B68080C000B07030C001030BE090011309009000E30750000283025090029307500000F300F0A002E30AE05008516";
    const FIXED: &str = "68131368080573785634120A00E97E01000000350100003C16";
    const VARIABLE: &str =
        "681F1F680802727856341224400107550000000313153100DA023B13018B60043718021816";
    fn level() -> Value {
        json!({"protocol":"gb-modbus","frames":[{"line":3,"responseLine":4,"request":LEVEL,"raw":RSP,"fields":[
            {"address":256,"kind":"u16","name":"距离","unit":"mm","decimals":0}
        ],"refs":[{"value":"754","unit":"mm"}]}]})
    }
    #[test]
    fn request_and_crc_must_agree_before_decoding() {
        let q = h(LEVEL);
        let a = h(RSP);
        assert_eq!(rtu_sum(&q[..6]), [0x85, 0xf6]);
        let p = inspect(Wire::Rtu, &q, &a).unwrap();
        assert_eq!(mb_request(Wire::Rtu, &p.profile, 0).unwrap(), q);
        assert_eq!(values(p), ["754"]);
        for q in [
            r("000301000001"),
            r("F80301000001"),
            r("010601000001"),
            r("0103FFFF0002"),
            r("010300000000"),
            h("01030100000185F7"),
        ] {
            assert!(inspect(Wire::Rtu, &q, &a).is_err())
        }
        let msg = inspect(Wire::Rtu, &h(LEVEL), &r("018302")).unwrap_err();
        assert!(msg.contains("异常响应 02"));
        for a in [
            r("02030202F2"),
            r("01040202F2"),
            r("01030302F2"),
            h("01030202F2A138"),
        ] {
            assert!(inspect(Wire::Rtu, &h(LEVEL), &a).is_err())
        }
    }
    #[test]
    fn bit_order_padding_and_address_limits() {
        for (fc, q, a) in [
            (1, "010100000002BDCB", "01010102D049"),
            (2, "010200000002F9CB", "010201022049"),
        ] {
            let p = inspect(Wire::Rtu, &h(q), &h(a)).unwrap();
            assert_eq!(p.profile.function, fc);
            assert_eq!(values(p), ["0", "1"]);
            let bad = r(&format!("010{fc}0182"));
            assert!(inspect(Wire::Rtu, &h(q), &bad)
                .unwrap_err()
                .contains("高位"));
        }
        let p = inspect(Wire::Rtu, &r("0102FFF6000A"), &r("0102020202")).unwrap();
        assert_eq!(p.profile.addresses.last(), Some(&65535));
        assert_eq!(
            values(p),
            ["0", "1", "0", "0", "0", "0", "0", "0", "0", "1"]
        );
        assert!(inspect(Wire::Rtu, &r("0102FFF7000A"), &r("0102020202")).is_err());
        assert!(inspect(
            Wire::Rtu,
            &r("010200000081"),
            &r("0102110000000000000000000000000000000000")
        )
        .is_err());
        assert_eq!(
            values(
                inspect(
                    Wire::Rtu,
                    &r("010200000080"),
                    &r("01021000000000000000000000000000000000")
                )
                .unwrap()
            )
            .len(),
            128
        );
    }
    #[test]
    fn tcp_typed_words_and_matching_transaction() {
        let q = h("002400000006010400640005");
        let reply = h("00240000000D01040A04D20001000200004130");
        let p = inspect(Wire::Tcp, &q, &reply).unwrap();
        assert_eq!(p.transaction, Some(36));
        let mut fields = p.defaults();
        fields[0].decimals = 3;
        fields[1].kind = Kind::U32;
        fields[1].decimals = 1;
        fields[3].kind = Kind::FloatSwap;
        fields.remove(4);
        fields.remove(2);
        let values = p
            .apply(&fields)
            .unwrap()
            .readings
            .into_iter()
            .map(|v| v.value)
            .collect::<Vec<_>>();
        assert_eq!(values, ["1.234", "6553.8", "11"]);
        for at in [0, 2, 5, 6, 7, 8] {
            let mut wrong = reply.clone();
            wrong[at] ^= 1;
            assert!(inspect(Wire::Tcp, &q, &wrong).is_err())
        }
        let mut nonfinite = reply.clone();
        nonfinite[17..].copy_from_slice(&[0x7f, 0x80]);
        assert!(inspect(Wire::Tcp, &q, &nonfinite)
            .unwrap()
            .apply(&fields)
            .is_err());
        fields[2].decimals = 1;
        assert!(p.apply(&fields).is_err());
        assert!(p.apply(&fields[..2]).is_err());
        let s = inspect(Wire::Rtu, &r("010300010002"), &r("010304FFFEFFFF")).unwrap();
        let mut f = s.defaults();
        f.truncate(1);
        f[0].kind = Kind::I32Swap;
        assert_eq!(s.apply(&f).unwrap().readings[0].value, "-2");
        f[0].kind = Kind::I32;
        assert_eq!(s.apply(&f).unwrap().readings[0].value, "-65537");
    }
    #[test]
    fn generated_decoder_ignores_holdout_and_blocks_mismatch() {
        let x = level();
        let base = run(&x).unwrap();
        assert_eq!(base["matched"], true);
        assert_eq!(base["collection"].as_array().unwrap().len(), 1);
        assert_eq!(
            base["collection"][0]["points"][0]["origin"]["reviewed"],
            false
        );
        let mut v = x.clone();
        let hold = json!({"holdout":true,"line":6,"responseLine":7,"request":LEVEL,"raw":"0103020328B8AA","refs":[{"value":"808.0","unit":"mm"}]});
        v["frames"].as_array_mut().unwrap().push(hold);
        let two = run(&v).unwrap();
        assert_eq!(base["driver"], two["driver"]);
        assert_eq!(two["holdouts"], 1);
        assert_eq!(two["collection"], base["collection"]);
        assert_eq!(two["faults"], 12);
        v["frames"][1]["refs"][0]["value"] = json!("808.01");
        let mismatch = run(&v).unwrap();
        assert_eq!(mismatch["blocked"], true);
        assert!(mismatch["driver"].is_null());
        assert_eq!(mismatch["collection"], json!([]));
        v["frames"][1]["refs"][0] = json!({"value":"808","unit":"m"});
        assert_eq!(run(&v).unwrap()["rows"][1]["fields"][0]["verdict"], "unit");
        v["frames"][1]["raw"] = json!(RSP);
        assert!(run(&v).unwrap_err().contains("重复"));
        v["frames"][1]["raw"] = json!("0103020328B8AA");
        v["frames"][1]["fields"] = x["frames"][0]["fields"].clone();
        assert!(run(&v).is_err());
    }
    #[test]
    fn sentinel_is_local_to_the_declared_tag_and_survives_preview() {
        let mut v = level();
        v["frames"][0]["fields"][0]["rawMin"] = json!(1);
        v["frames"][0]["fields"][0]["rawMax"] = json!(65534);
        let good = run(&v).unwrap();
        assert_eq!(good["collection"][0]["points"][0]["min"], 1.0);
        assert_eq!(good["collection"][0]["points"][0]["max"], 65534.0);
        for code in ["0000", "FFFF"] {
            let mut row = v["frames"][0].clone();
            row["raw"] = json!(crate::forge::hex(&r(&format!("010302{code}"))));
            row["refs"] = json!([]);
            let mut x = json!({"protocol":"gb-modbus","frames":[row]});
            assert!(run(&x).unwrap_err().contains("厂家有效范围"));
            x["frames"][0]["fields"] = level()["frames"][0]["fields"].clone();
            assert!(!run(&x).unwrap()["driver"].is_null());
        }
        v["frames"][0]["fields"][0]["rawMin"] = json!(-1);
        assert!(run(&v).is_err())
    }
    #[test]
    fn provenance_and_reference_rules() {
        let mut x = level();
        x["frames"][0]["refs"] = json!([]);
        let v = run(&x).unwrap();
        assert_eq!(v["unchecked"], 1);
        assert!(!v["driver"].is_null());
        assert_eq!(v["collection"], json!([]));
        x["frames"][0]["fields"][0]["name"] = json!("bad\"; panic!()");
        assert!(run(&x).is_err());
        for s in ["+1", "1.2.3", "1.2e3", "1/3", "x", "1.", "", "-"] {
            assert!(normal(s).is_err())
        }
        assert_eq!(normal("000.000").unwrap(), normal("-0").unwrap());
        assert_eq!(normal("003.1200").unwrap(), normal("3.12").unwrap());
        for s in ["", "01Z3", "1", "ab cd 0", &"00".repeat(262)] {
            assert!(hex_bytes(s).is_err())
        }
        for n in [0, 41] {
            assert!(run(
                &json!({"protocol":"gb-modbus","frames":vec![level()["frames"][0].clone();n]})
            )
            .is_err())
        }
    }
    #[test]
    fn known_101_counter_and_unmodified_vendor_bad_checksum() {
        let p = inspect(Wire::Ft([2, 1, 2, 2]), &[], &h(COUNT)).unwrap();
        assert_eq!(
            (p.profile.common, p.profile.link, p.profile.addresses[0]),
            (12, 12, 12417)
        );
        let f = p.apply(&p.defaults()).unwrap();
        assert_eq!(f.readings[0].sequence, Some(7));
        assert_eq!(f.readings[0].value, "5850");
        assert!(mb_request(Wire::Ft([2, 1, 2, 2]), &p.profile, 0).is_err());
        problem(h(BAD), "原值 85，复算 86");
        let mut x = json!({"protocol":"gb-ft12","frames":[{"raw":COUNT}],"trial":true});
        let r = run(&x).unwrap();
        assert_eq!(r["needsWidths"], true);
        assert!(r["candidates"]
            .as_array()
            .unwrap()
            .contains(&json!([2, 1, 2, 2])));
        assert_eq!(r["blocked"], true);
        assert_eq!(r["loopback"], false);
        assert!(r["driver"].is_null());
        x["widths"] = json!([2, 1, 2, 2]);
        x["trial"] = json!(false);
        assert_eq!(run(&x).unwrap()["rows"][0]["fields"][0]["value"], "5850");
        x["widths"] = json!([2, 1, 2, 8]);
        assert!(run(&x).is_err());
    }
    #[test]
    fn bad_101_quality_or_commands_rejected_even_with_valid_checksum() {
        for body in [
            "080C000101030C00103081",
            "080C000301030C00103000",
            "080C000301030C00103003",
            "080C000B01030C001030010001",
            "080C000D01030C0010300000807F00",
            "080C000F01030C008130DA16000087",
            "080C000F01030C008130DA16000027",
            "080C000101830C00103000",
            "080C000101430C00103000",
            "080C000101060C00103000",
            "080C002D01060C00103000",
            "480C000101030C00103000",
            "080C000102030C00103001103000",
            "080C000182030C00FFFF0001",
        ] {
            assert!(
                inspect(Wire::Ft([2, 1, 2, 2]), &[], &packet(body)).is_err(),
                "{body}"
            )
        }
        let extended = inspect(
            Wire::Ft([1, 2, 1, 3]),
            &[],
            &packet("280401820302050000010100"),
        )
        .unwrap();
        assert_eq!(extended.profile.origin, 2);
        assert_eq!(extended.profile.addresses, [65536, 65537]);
        assert_eq!(values(extended), ["1", "0"]);
        let sequential = inspect(
            Wire::Ft([2, 1, 2, 2]),
            &[],
            &packet("080C000B82030C003030D20400F6FF00"),
        )
        .unwrap();
        let plain = inspect(
            Wire::Ft([2, 1, 2, 2]),
            &[],
            &packet("080C000B02030C003130F6FF003030D20400"),
        )
        .unwrap();
        assert_eq!(sequential, plain);
        assert_eq!(values(plain), ["1234", "-10"]);
    }
    #[test]
    fn water_current_vs_historic_and_dife_units() {
        let p = inspect(Wire::Meter, &[], &h(FIXED)).unwrap();
        assert_eq!(p.profile.meter.as_ref().unwrap().id, 12345678);
        assert_eq!(p.defaults()[1].name, "历史示值");
        assert_eq!(values(p), ["1", "135"]);
        let p = inspect(Wire::Meter, &[], &h(VARIABLE)).unwrap();
        let fields = p.defaults();
        assert_eq!(fields[1].name, "存储 5 · 最大流量");
        assert_eq!(fields[1].unit, "L/h");
        assert_eq!(fields[2].name, "通道 1 · 费率 2 · 能量");
        assert_eq!(fields[2].unit, "kWh");
        assert!(mb_request(Wire::Meter, &p.profile, 0).is_err());
        assert_eq!(values(p), ["12565", "113", "218.37"]);
        let signed = inspect(
            Wire::Meter,
            &[],
            &packet("0802727856341224400107550000000313153100033BFEFFFF"),
        )
        .unwrap();
        assert_eq!(values(signed), ["12565", "-2"]);
        let scale = inspect(
            Wire::Meter,
            &[],
            &packet("08027278563412244001075500000004102A0000000C3C21010000"),
        )
        .unwrap();
        assert_eq!(values(scale), ["0.042", "1210"]);
    }
    #[test]
    fn water_does_not_silently_skip_invalid_status_layout_or_identity() {
        let b = h(VARIABLE);
        for (at, x) in [
            (4, 0x48),
            (5, 0xfe),
            (6, 0x74),
            (7, 0xab),
            (12, 255),
            (14, 3),
            (16, 4),
            (17, 1),
            (19, 0x33),
            (19, 15),
            (20, 0xff),
            (25, 0x82),
            (27, 0x1a),
            (29, 0x8c),
        ] {
            let mut v = b.clone();
            v[at] = x;
            let n = v.len() - 2;
            v[n] = ft_sum(&v[4..n]);
            assert!(inspect(Wire::Meter, &[], &v).is_err(), "{at}");
        }
        for (at, x) in [(7, 0x79), (13, 2), (14, 6), (20, 0x14), (25, 3), (30, 0x50)] {
            let mut v = b.clone();
            v[at] = x;
            let n = v.len() - 2;
            v[n] = ft_sum(&v[4..n]);
            let t = run(
                &json!({"protocol":"gb-mbus","frames":[{"raw":VARIABLE},{"raw":crate::forge::hex(&v)}]}),
            );
            assert!(t.is_err(), "{at}")
        }
        assert!(inspect(Wire::Meter, &[1], &b).is_err());
        assert!(inspect(Wire::Meter, &[], &h(COUNT)).is_err());
        assert!(inspect(Wire::Ft([2, 1, 2, 2]), &[], &b).is_err());
    }
    #[test]
    fn bounded_stream_splits_and_sticky_frames() {
        struct Slow(Cursor<Vec<u8>>);
        impl Read for Slow {
            fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
                let n = b.len().min(1);
                self.0.read(&mut b[..n])
            }
        }
        for (mode, frame) in [
            (Wire::Rtu, h(RSP)),
            (Wire::Rtu, r("018302")),
            (Wire::Tcp, h("0024000000050104020102")),
            (Wire::Ft([2, 1, 2, 2]), h(COUNT)),
            (Wire::Meter, h(VARIABLE)),
        ] {
            for i in 0..frame.len() {
                assert!(read_reply(mode, &mut &frame[..i]).is_err())
            }
            let mut stream = Slow(Cursor::new([&frame[..], &frame[..]].concat()));
            for _ in 0..2 {
                assert_eq!(read_reply(mode, &mut stream).unwrap(), frame)
            }
            assert!(read_reply(mode, &mut stream).is_err());
        }
    }
    #[test]
    fn input_bounds_do_not_panic_on_partial_frames() {
        for n in 0..=269 {
            let mut b = (0..n)
                .map(|i| ((n * 51 + i * 3) % 256) as u8)
                .collect::<Vec<_>>();
            for mode in [
                Wire::Rtu,
                Wire::Tcp,
                Wire::Meter,
                Wire::Ft([1, 1, 1, 1]),
                Wire::Ft([255, 0, 1, 1]),
            ] {
                let _ = inspect(mode, &[], &b);
                let _ = read_reply(mode, &mut &b[..]);
            }
            if (14..=261).contains(&n) {
                b[0] = 0x68;
                b[1] = (n - 6) as u8;
                b[2] = b[1];
                b[3] = 0x68;
                b[4] = 8;
                b[5] = 1;
                b[n - 1] = 0x16;
                for ci in [1, 3, 11, 13, 15, 0x72, 0x73] {
                    b[6] = ci;
                    b[n - 2] = ft_sum(&b[4..n - 2]);
                    let _ = inspect(Wire::Meter, &[], &b);
                    let _ = inspect(Wire::Ft([1, 1, 1, 1]), &[], &b);
                }
            }
        }
    }
}
