//! Parse bounded, pasted Modbus manual tables. Exact cell locations survive
//! export. The model only classifies columns; all values come from the operator.
use crate::{
    bus::{Device, R},
    field::Tag,
    App,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
const FIELDS: &[&str] = &[
    "id",
    "name",
    "address",
    "type",
    "order",
    "unit",
    "scale",
    "bias",
    "semantic",
    "min",
    "max",
    "raw",
    "expected",
    "tolerance",
    "ignore",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub document: String,
    pub line: u32,
    pub header: String,
    pub excerpt: String,
    pub addressing: String,
    pub function: u8,
    pub extraction: String,
    pub fields: BTreeMap<String, u8>,
    #[serde(default)]
    pub corrected: Vec<String>,
    pub reviewed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example: Option<Example>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Example {
    pub(crate) raw: String,
    expected: f64,
    tolerance: f64,
}
fn clean(s: &str, max: usize) -> bool {
    !s.trim().is_empty()
        && s.chars().count() <= max
        && !s.chars().any(|c| c.is_control() && c != '\t')
}
// Ignore only the final binary rounding of a decimal conversion (e.g. 3 × 0.1).
// Do not add an absolute tolerance near zero, or mask an invalid byte order.
pub(crate) fn matches_reading(actual: f64, expected: f64, tolerance: f64) -> bool {
    if !actual.is_finite() || !expected.is_finite() || !tolerance.is_finite() || tolerance < 0. {
        return false;
    }
    let delta = (actual - expected).abs();
    delta <= tolerance || delta - tolerance <= f64::EPSILON * 2. * actual.abs().max(expected.abs())
}

pub(crate) fn show_reading(x: f64) -> String {
    if x != 0. && !(1e-6..1e10).contains(&x.abs()) {
        return format!("{x:.8e}");
    }
    let shown = format!("{x:.12}");
    let simple = shown.trim_end_matches('0').trim_end_matches('.');
    if simple
        .parse::<f64>()
        .is_ok_and(|n| matches_reading(n, x, 0.))
    {
        simple.to_owned()
    } else {
        x.to_string()
    }
}

impl Origin {
    pub fn validate(&self, t: &Tag, fc: u8) -> R<()> {
        if !self.reviewed
            || self.line < 2
            || !clean(&self.document, 96)
            || !clean(&self.header, 340)
            || !clean(&self.excerpt, 340)
            || self.function != fc
            || !matches!(self.addressing.as_str(), "reference" | "one" | "offset")
            || !matches!(self.extraction.as_str(), "local-model" | "rules" | "manual")
            || self
                .fields
                .iter()
                .any(|(k, i)| !FIELDS.contains(&k.as_str()) || *i == 0 || *i > 20)
            || self.corrected.len() > 16
            || self
                .corrected
                .iter()
                .any(|s| !FIELDS.contains(&s.as_str()) && s != "offset")
        {
            return Err("请复核手册来源、地址基准、功能码和对应字段".into());
        }
        if t.semantic.is_empty() || fc >= 3 && t.order.is_empty() {
            return Err("请确认用途和字节序".into());
        }
        if let Some(ex) = &self.example {
            let value = check_sample(t, fc, ex)?;
            if !matches_reading(value, ex.expected, ex.tolerance) {
                return Err(format!(
                    "手册第 {} 行样本算得 {value:?}，超出 {} ± {}，请核对字序、倍率与偏置",
                    self.line, ex.expected, ex.tolerance
                ));
            }
        }
        Ok(())
    }
}
// Pass only the data bytes through the production decoder. No socket is opened.
fn check_sample(t: &Tag, fc: u8, ex: &Example) -> R<f64> {
    if ex.raw.len() > 40
        || !ex.expected.is_finite()
        || !ex.tolerance.is_finite()
        || ex.tolerance < 0.0
        || t.kind == "bool" && (!(ex.expected == 0. || ex.expected == 1.) || ex.tolerance != 0.)
    {
        return Err("示例读数或允许偏差无效".into());
    }
    let bytes = ex.raw.replace([' ', '-'], "");
    let bytes = bytes
        .strip_prefix("0x")
        .or_else(|| bytes.strip_prefix("0X"))
        .unwrap_or(&bytes);
    let words = if matches!(t.kind.as_str(), "u32" | "i32" | "f32") {
        2
    } else {
        1
    };
    let length = if fc <= 2 { 1 } else { words * 2 };
    if bytes.len() != length * 2 || !bytes.as_bytes().iter().all(u8::is_ascii_hexdigit) {
        return Err(format!("请提供 {length} 字节十六进制数据，不带报文头"));
    }
    let mut frame = vec![0, 1, 0, 0, 0, (length + 3) as u8, 1, fc, length as u8];
    for i in (0..bytes.len()).step_by(2) {
        frame.push(u8::from_str_radix(&bytes[i..i + 2], 16).map_err(|_| "十六进制数据错误")?)
    }
    if fc <= 2 && frame[9] > 1 {
        return Err("单个位样本需要 00 或 01".into());
    }
    let mut tag = serde_json::to_value(t).unwrap();
    if t.order.is_empty() {
        tag.as_object_mut().unwrap().remove("order");
    }
    let spec = json!({"name":"manual","endpoint":"127.0.0.1:15020","station":1,"function":fc,
        "period_ms":1000,"start":t.offset,"count":words,"points":[tag]});
    let dev = Device::parse(&spec, false)?;
    dev.decode(&frame, 1)?[0].ok_or_else(|| "示例值为非数或布尔值不合规".into())
}
fn alias(k: &str) -> &'static str {
    let key = k
        .trim()
        .trim_start_matches('\u{feff}')
        .to_ascii_lowercase()
        .replace([' ', '_', '-'], "");
    match key.as_str() {
        "id" | "tagid" | "测点id" | "点号" | "代号" => "id",
        "name" | "signal" | "测点名称" | "名称" | "信号" | "参数" | "测点" => "name",
        "address" | "addr" | "寄存器" | "寄存器地址" | "地址" | "偏移" | "offset" | "零基偏移" => {
            "address"
        }
        "datatype" | "type" | "数据类型" | "格式" | "类型" => "type",
        "order" | "byteorder" | "字节序" | "字序" => "order",
        "unit" | "单位" | "工程单位" => "unit",
        "scale" | "倍率" | "系数" | "比例系数" => "scale",
        "bias" | "加数" | "偏置" => "bias",
        "semantic" | "用途" | "语义" => "semantic",
        "min" | "最小值" | "下限" => "min",
        "max" | "最大值" | "上限" => "max",
        "raw" | "原始字节" | "样本hex" | "原始值hex" => "raw",
        "expected" | "参照值" | "样例读数" | "样本读数" => "expected",
        "tolerance" | "偏差" | "允许偏差" => "tolerance",
        _ => "ignore",
    }
}
fn hex_register_column(label: &str) -> bool {
    let label = label
        .to_ascii_lowercase()
        .replace([' ', '.', '-', '_', '(', ')', '（', '）'], "");
    let Some(root) = label
        .strip_suffix("hex")
        .or_else(|| label.strip_suffix("十六进制"))
    else {
        return false;
    };
    matches!(
        root,
        "寄存器"
            | "寄存器地址"
            | "地址"
            | "零基偏移"
            | "偏移"
            | "地址偏移"
            | "起始地址"
            | "offset"
            | "addr"
            | "address"
            | "register"
            | "registeraddress"
            | "reg"
            | "regaddress"
    )
}
fn file_offset(s: &str, mode: &str, fc: u8, hexadecimal: bool) -> Option<u16> {
    let suffix = s.strip_suffix(['H', 'h']);
    if !hexadecimal && suffix.is_none() {
        return offset(s, mode, fc);
    }
    let number = suffix.unwrap_or(s);
    let digits = number
        .strip_prefix("0x")
        .or_else(|| number.strip_prefix("0X"))
        .unwrap_or(number);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    offset(&format!("0x{digits}"), mode, fc)
}
fn file_alias(s: &str) -> &'static str {
    if hex_register_column(s) {
        return "address";
    }
    let key = s
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '.', '-', '_'], "");
    match key.as_str() {
        "description" | "parameter" | "pointname" | "参数名" | "寄存器名称" | "参数名称"
        | "变量名称" | "功能描述" | "变量名" | "数据名称" | "信号名称" => "name",
        "reg"
        | "register"
        | "regno"
        | "registerno"
        | "registeraddress"
        | "regaddress"
        | "参考地址"
        | "五位参考地址"
        | "地址(十进制)"
        | "地址（十进制）"
        | "地址0基"
        | "地址1基"
        | "偏移地址"
        | "地址偏移"
        | "偏移量"
        | "零基地址"
        | "寄存器偏移"
        | "起始地址"
        | "寄存器编号"
        | "地址(0基)"
        | "地址(1基)"
        | "地址（0基）"
        | "地址（1基）" => "address",
        "format" | "数据格式" | "寄存器类型" => "type",
        "endian" | "endianness" | "字节顺序" | "字节排列" => "order",
        "multiplier" | "factor" | "比例因子" | "放大系数" | "缩放系数" => "scale",
        "量纲" | "units" => "unit",
        "点位id" | "tag" => "id",
        "数据用途" | "信号用途" => "semantic",
        "样本字节" | "样例字节" | "报文数据" | "hex" | "rawhex" | "样例hex" | "数据字节" => {
            "raw"
        }
        "参考值" | "对照读数" | "样本值" | "示例读数" | "样例值" | "读数" => {
            "expected"
        }
        "误差" | "容差" | "允许误差" => "tolerance",
        _ => alias(s),
    }
}
fn offset(s: &str, mode: &str, fc: u8) -> Option<u16> {
    let n = if let Some(hex) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        if mode == "reference" {
            return None;
        }
        u32::from_str_radix(hex, 16).ok()?
    } else {
        s.parse::<u32>().ok()?
    };
    let adjusted = match mode {
        "offset" => n,
        "one" => n.checked_sub(1)?,
        "reference" if s.len() == 5 && s.bytes().all(|b| b.is_ascii_digit()) => {
            let prefix = match fc {
                1 => 0,
                2 => 1,
                3 => 4,
                4 => 3,
                _ => return None,
            };
            if n / 10000 != prefix {
                return None;
            }
            (n % 10000).checked_sub(1)?
        }
        _ => return None,
    };
    u16::try_from(adjusted).ok()
}
fn cells(s: &str, sep: char) -> R<Vec<String>> {
    let s = s.trim_matches([' ', '\r']);
    if sep == ',' {
        let record = csv::ReaderBuilder::new()
            .has_headers(false)
            .from_reader(s.as_bytes())
            .records()
            .next()
            .ok_or("空行")?
            .map_err(|_| "CSV 行格式异常")?;
        return Ok(record.iter().map(|s| s.trim().to_owned()).collect());
    }
    if sep == ' ' {
        return Ok(s.split_whitespace().map(str::to_owned).collect());
    }
    let s = if sep == '|' {
        s.strip_prefix('|').unwrap_or(s)
    } else {
        s
    };
    let s = if sep == '|' {
        s.strip_suffix('|').unwrap_or(s)
    } else {
        s
    };
    Ok(s.split(sep).map(|s| s.trim().to_owned()).collect())
}
fn norm_type(s: &str) -> &'static str {
    match s.to_ascii_lowercase().as_str() {
        "word" | "uint16" | "u16" | "无符号16位" => "u16",
        "i16" | "int16" | "有符号16位" => "i16",
        "dword" | "uint32" | "u32" => "u32",
        "int32" | "i32" => "i32",
        "f32" | "float" | "float32" | "real" | "单精度" => "f32",
        "bit" | "bool" | "boolean" | "开关" => "bool",
        _ => "",
    }
}
fn norm_semantic(s: &str) -> &'static str {
    match s.to_ascii_lowercase().as_str() {
        "gauge" | "连续量" | "模拟量" => "gauge",
        "counter" | "累计" | "累计量" | "累计计数" | "累计计数器" => "counter",
        "state" | "状态" | "开关量" => "state",
        "pulse" | "脉冲" | "短脉冲" => "pulse",
        _ => "",
    }
}
fn decimal(s: &str) -> Option<f64> {
    s.parse::<f64>().ok().filter(|x| x.is_finite())
}
pub fn extract(app: &App, v: &Value) -> R<Value> {
    let text = v["manual"]
        .as_str()
        .filter(|s| s.len() <= 65536)
        .ok_or("粘贴内容请限制在 64 KiB 内")?;
    let label = v["document"]
        .as_str()
        .map(str::trim)
        .filter(|s| clean(s, 96))
        .ok_or("请填写手册名称、版本与页码")?;
    let fc = v["function"]
        .as_u64()
        .filter(|x| (1..=4).contains(x))
        .ok_or("请选择只读功能码")? as u8;
    let addressing = v["addressing"].as_str().unwrap_or("");
    let lines = text
        .lines()
        .enumerate()
        .filter(|(_, s)| !s.trim().is_empty())
        .collect::<Vec<_>>();
    if !(2..=126).contains(&lines.len()) || lines.iter().any(|(_, s)| !clean(s, 340)) {
        return Err("每次粘贴一张表，含表头和 1–125 行，每行最多 340 个字".into());
    }
    let header = lines[0].1;
    let sep = ['\t', '|', ',']
        .into_iter()
        .find(|s| header.contains(*s))
        .unwrap_or(' ');
    let labels = cells(header, sep)?;
    if !(2..=20).contains(&labels.len()) || labels.iter().any(|s| !clean(s, 36)) {
        return Err("表头应为 2–20 个非空列名，用制表符、竖线、逗号或空格分列".into());
    }
    let mut table = vec![];
    for (i, line) in lines.iter().skip(1) {
        let values = cells(line, sep)?;
        if values.len() != labels.len() {
            return Err(format!(
                "第 {} 行有 {} 列，与表头 {} 列不一致，请核对分隔符与空白列",
                i + 1,
                values.len(),
                labels.len()
            ));
        }
        table.push((i + 1, *line, values))
    }
    let file = v["upload"] == true;
    if file {
        if let Some(nums) = v.get("lines") {
            let original: Vec<u32> =
                serde_json::from_value(nums.clone()).map_err(|_| "来源行号有误")?;
            if original.len() != table.len()
                || original.windows(2).any(|w| w[0] >= w[1])
                || original.iter().any(|i| !(2..=1000000).contains(i))
            {
                return Err("请核对表格的来源行号".into());
            }
            for (row, n) in table.iter_mut().zip(original) {
                row.0 = n as usize;
            }
        }
    }
    let mut fields: Vec<String> = labels
        .iter()
        .map(|s| if file { file_alias(s) } else { alias(s) }.to_owned())
        .collect();
    let mut method = "rules";
    let mut suggested = vec![];
    if v["columns"].is_array() {
        fields = serde_json::from_value(v["columns"].clone()).map_err(|_| "列映射无效")?;
        if fields.len() != labels.len() || fields.iter().any(|k| !FIELDS.contains(&k.as_str())) {
            return Err("手工映射与表头不匹配".into());
        }
        method = "manual";
    } else if v["model"] == true {
        let first = table[0]
            .2
            .iter()
            .map(|s| s.chars().take(40).collect::<String>())
            .collect::<Vec<_>>();
        let reply = app
            .model
            .lock()
            .unwrap()
            .classify(&labels, &first, FIELDS)?;
        method = "local-model";
        for (i, proposed) in reply.into_iter().enumerate() {
            if fields[i] == "ignore" && proposed != "ignore" && !fields.contains(&proposed) {
                fields[i] = proposed;
                suggested.push(i);
            }
        }
    }
    let mut mapped = BTreeMap::new();
    for (i, k) in fields.iter().enumerate() {
        if k != "ignore" && mapped.insert(k.clone(), (i + 1) as u8).is_some() {
            return Err(format!("第 {} 列存在重复字段，请保留一列 {k}", i + 1));
        }
    }
    let mut rows = vec![];
    for (line, excerpt, cells) in table {
        let get = |key: &str| {
            mapped
                .get(key)
                .map(|n| cells[*n as usize - 1].as_str())
                .unwrap_or("")
        };
        let pos = if file {
            let is_hex = mapped
                .get("address")
                .is_some_and(|n| hex_register_column(&labels[*n as usize - 1]));
            file_offset(get("address"), addressing, fc, is_hex)
        } else {
            offset(get("address"), addressing, fc)
        };
        let kind = norm_type(get("type"));
        let mut order = get("order").to_ascii_uppercase();
        if file && fc >= 3 {
            order = match order.as_str() {
                "大端" | "BE" | "BIG-ENDIAN" | "BIG ENDIAN" => {
                    if kind.ends_with("32") { "ABCD" } else { "AB" }.into()
                }
                "小端" | "LE" | "LITTLE-ENDIAN" | "LITTLE ENDIAN" => {
                    if kind.ends_with("32") { "DCBA" } else { "BA" }.into()
                }
                _ => order,
            }
        }
        let semantic = norm_semantic(get("semantic"));
        let scale = decimal(get("scale"));
        let mut issues = BTreeSet::new();
        if get("name").is_empty() {
            issues.insert("名称");
        }
        if get("unit").is_empty() {
            issues.insert("单位");
        }
        if get("id").is_empty() || !crate::field::valid_id(get("id")) {
            issues.insert("测点 ID");
        }
        if pos.is_none() {
            issues.insert("地址基准或功能码");
        }
        if kind.is_empty() || fc <= 2 && kind != "bool" {
            issues.insert("类型");
        }
        if semantic.is_empty() || semantic == "pulse" {
            issues.insert("用途或短脉冲风险");
        }
        if fc >= 3
            && !(if kind.ends_with("32") {
                matches!(order.as_str(), "ABCD" | "CDAB" | "BADC" | "DCBA")
            } else {
                matches!(order.as_str(), "AB" | "BA")
            })
        {
            issues.insert("字节序");
        }
        if scale.is_none_or(|x| x == 0.) {
            issues.insert("倍率");
        }
        let mut point = json!({"id":get("id"),"name":get("name"),"unit":get("unit"),"type":kind,"order":if fc<=2{""}else{&order},
            "offset":pos,"semantic":semantic,"scale":scale});
        for k in ["bias", "min", "max"] {
            if !get(k).is_empty() {
                point[k] = json!(decimal(get(k)));
                if point[k].is_null() {
                    issues.insert("偏置或量程");
                }
            }
        }
        let mut origin = json!({"document":label,"line":line,"header":header,"excerpt":excerpt,
            "addressing":addressing,"function":fc,"extraction":method,"fields":mapped,"reviewed":false});
        let mut decoded = None;
        if ["raw", "expected", "tolerance"]
            .iter()
            .any(|k| !get(k).is_empty())
        {
            origin["example"] = json!({"raw":get("raw"),"expected":decimal(get("expected")),"tolerance":if file&&get("tolerance").is_empty(){Some(0.)}else{decimal(get("tolerance"))}});
            if let (Ok(t), Ok(ex)) = (
                serde_json::from_value::<Tag>(point.clone()),
                serde_json::from_value::<Example>(origin["example"].clone()),
            ) {
                decoded = check_sample(&t, fc, &ex).ok();
                if decoded.is_none_or(|n| !matches_reading(n, ex.expected, ex.tolerance)) {
                    issues.insert("样本与读数不符");
                }
            } else {
                issues.insert("示例原始字节、读数或偏差");
            }
        }
        point["origin"] = origin;
        let mut record = json!({"line":line,"point":point,"issues":issues,"decoded":decoded,"address":get("address")});
        if file {
            // Do not silently turn bad optional values into 0, an empty sample or an omitted limit.
            let invalid = ["scale", "bias", "min", "max", "expected", "tolerance"]
                .into_iter()
                .filter(|k| !get(k).is_empty() && decimal(get(k)).is_none())
                .collect::<Vec<_>>();
            let blank = ["type", "order", "unit", "semantic", "scale"]
                .into_iter()
                .filter(|k| get(k).is_empty())
                .collect::<Vec<_>>();
            record["invalid"] = json!(invalid);
            record["blank"] = json!(blank);
        }
        rows.push(record)
    }
    Ok(
        json!({"choices":FIELDS,"labels":labels,"columns":fields,"method":method,"suggested":suggested,"rows":rows}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn addressing_is_explicit() {
        assert!(hex_register_column("寄存器地址（十六进制）"));
        assert!(hex_register_column("Address (HEX)"));
        assert!(!hex_register_column("样本 HEX"));
        assert_eq!(file_offset("10", "offset", 3, false), Some(10));
        assert_eq!(file_offset("10", "offset", 3, true), Some(16));
        assert_eq!(file_offset("10H", "offset", 3, false), Some(16));
        assert_eq!(file_offset("40001", "reference", 3, true), None);
        assert_eq!(file_offset("00C8", "offset", 3, true), Some(200));
        assert_eq!(offset("40001", "reference", 3), Some(0));
        assert_eq!(offset("30001", "reference", 3), None);
        assert_eq!(offset("40001", "", 3), None);
        assert_eq!(offset("40001", "offset", 3), Some(40001));
        assert_eq!(offset("0", "one", 4), None);
        assert_eq!(offset("0x0100", "offset", 3), Some(256));
        assert_eq!(offset("00001", "reference", 1), Some(0));
    }
    #[test]
    fn production_decoder_checks_document_example() {
        let p: Tag = serde_json::from_value(
            json!({"id":"speed","name":"转速","unit":"rpm","type":"f32","offset":0,"order":"CDAB"}),
        )
        .unwrap();
        let ex = Example {
            raw: "00 00 41 30".into(),
            expected: 11.,
            tolerance: 0.,
        };
        assert_eq!(check_sample(&p, 3, &ex).unwrap(), 11.);
    }
}
