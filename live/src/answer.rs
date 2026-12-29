//! Live answers are built from the collector snapshot, never from generated values.
use serde_json::{json, Value};
pub fn task(q: &str) -> Value {
    let system="阅读中文问题。只选择一种查询，不回答问题。PLAN=新建接入、读取方案、采样周期和地址；FAULT=无效点、离线、异常、故障诊断；DIFF=温差、谁更高、数值比较；VALUE=解释读数、查询当前值或单位；OTHER=其他。";
    json!({"model":"edge-local","temperature":0,"max_tokens":12,"stream":false,
 "grammar":"root ::= \"PLAN\" | \"FAULT\" | \"DIFF\" | \"VALUE\" | \"OTHER\"",
 "messages":[{"role":"system","content":system},{"role":"user","content":format!("{q} /no_think")}]})
}
fn amount(x: f64) -> String {
    if x != 0.0 && x.abs() < 0.000001 {
        return format!("{x:e}");
    }
    format!("{x:.6}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn reading(row: &Value) -> String {
    let name = s(row, "信号");
    let Some(x) = row["当前值"].as_f64() else {
        return format!("{name} 无有效值");
    };
    if row["布尔"] == true {
        return format!(
            "{name}为{}",
            match (name, x == 1.) {
                ("运行状态", true) => "运行",
                ("运行状态", false) => "停止",
                (_, true) => "是",
                _ => "否",
            }
        );
    }
    format!("{name} {} {}", amount(x), s(row, "单位"))
}
fn normalize(text: &str) -> String {
    text.replace(' ', "").to_uppercase()
}
pub fn ground(q: &str, choice: &str, f: &Value) -> (String, String) {
    let ask = normalize(q);
    let contains = |keys: &[&str]| keys.iter().any(|w| ask.contains(w));
    let points = f["测点"].as_array().unwrap();
    let http = f["协议"] == "HTTP JSON";
    let bits = matches!(f["功能码"].as_u64(), Some(1 | 2));
    let k = if contains(&["写入", "下发", "启动机器", "强制", "停机", "写线圈"]) {
        "OTHER"
    } else if contains(&[
        "坏值",
        "无效",
        "异常",
        "断线",
        "故障",
        "离线",
        "过期",
        "不更新",
    ]) {
        "FAULT"
    } else if contains(&["温差", "相差", "谁高", "高多少", "比较", "哪把", "差多少"])
    {
        "DIFF"
    } else if contains(&["接入", "读取方案", "周期", "功能码", "站号"]) {
        "PLAN"
    } else if points
        .iter()
        .any(|p| ask.contains(&normalize(s(p, "信号"))))
        || contains(&["当前值", "解释", "温度", "读数", "节拍", "产量"])
    {
        "VALUE"
    } else {
        choice
    };
    let status = s(f, "状态");
    let invalid: Vec<_> = points.iter().filter(|p| !p["当前值"].is_number()).collect();
    let n = points.len();
    let ok = n - invalid.len();
    let quality = match status {
        "online" if ok == n => format!("{n} 个点位均有效。"),
        "partial" => {
            let names = invalid
                .iter()
                .take(6)
                .map(|p| {
                    if http {
                        format!("{}（{}）", s(p, "信号"), s(p, "字段"))
                    } else {
                        format!("{}（偏移 {}）", s(p, "信号"), p["零基偏移"])
                    }
                })
                .collect::<Vec<_>>()
                .join("、");
            format!("{n} 个点位中 {ok} 个有效。无效点共 {} 个，{}{}。通道仍有响应，先核对这些点位的原始值和数据类型。",invalid.len(),if invalid.len()>6{"前六个为"}else{"分别为"},names)
        }
        "waiting" => "尚未收到第一帧，暂时没有有效读数。".into(),
        "stopped" => "采集未启动，当前值不可用。".into(),
        "stale" => "响应已过期，所有当前值已停用。".into(),
        _ => format!(
            "通道不可用，{n} 个点位均无当前值。{}。请先核对连接和读取范围。",
            s(f, "通信错误")
        ),
    };
    let out=match k{
    "PLAN" if f["协议"]=="TCP 定长帧"=>format!("每 {} ms 建立 TCP 连接，接收首个 {} 字节定长帧并解析 {} 个测点。不发送应用指令。{}",f["采样周期毫秒"],f["数量"],n,quality),
    "PLAN" if http=>format!("每 {} ms 通过 HTTP GET 读取 {}，解析 {} 个 JSON 字段。请核对字段路径、单位与倍率。{}",f["采样周期毫秒"],s(f,"路径"),n,quality),
    "PLAN" if bits=>format!("每 {} ms 用 FC0{} 读取站号 {} 的偏移 {} 至 {}，共 {} 个开关量。{}",f["采样周期毫秒"],f["功能码"],f["站号"],f["起始"],f["末尾"],n,quality),
    "PLAN"=>format!("按当前配置，每 {} ms 用 FC0{} 读取站号 {} 的偏移 {} 至 {}，共 {} 个连续寄存器、{} 个点位。请核对各点的单位与倍率。{}",f["采样周期毫秒"],f["功能码"],f["站号"],f["起始"],f["末尾"],f["数量"],n,quality),
    "FAULT"=>quality,
    "VALUE" if ok>0=>{
        let mut selected:Vec<_>=points.iter().filter(|r|ask.contains(&normalize(s(r,"信号")))).collect();
        if selected.is_empty() {
            if contains(&["全部","所有"]){selected=points.iter().collect()}
            else if contains(&["温度","枪"]){selected=points.iter().filter(|r|s(r,"信号").contains("温度")).collect()}
            else if contains(&["产量","累计"]){selected=points.iter().filter(|r|s(r,"信号").contains("件数")).collect()}
            else if contains(&["节拍"]){selected=points.iter().filter(|r|s(r,"信号").contains("节拍")).collect()}
            else {selected.push(&points[0]);}
        }
        if selected.is_empty(){return (k.into(),"未找到对应点位，请在左侧选择要查询的测点。".into())}
        let summary=selected.into_iter().take(12).map(reading).collect::<Vec<_>>().join("，");
        format!("{}。{}",summary,quality)
    },
    "DIFF" if ok>0=>{
        let temp:Vec<_>=points.iter().filter(|r|s(r,"信号").contains("温度")).collect();
        match temp.as_slice(){
            [a,b] if a["单位"]==b["单位"]&&a["当前值"].is_number()&&b["当前值"].is_number()=>{
                let gap=(a["当前值"].as_f64().unwrap()-b["当前值"].as_f64().unwrap()).abs();
                format!("{}，{}。两者相差 {} {}。{}",reading(a),reading(b),amount(gap),s(a,"单位"),quality)
            },
            _=>"仅支持比较同单位的两个有效温度点。".into()
        }
    },
    "DIFF"|"VALUE"=>quality,
    _=>"可查询接入范围、读数、温差和质量。无法判断未提供的工艺阈值或执行设备控制。".into(),
 };
    (k.to_string(), out)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Value {
        json!({"状态":"partial","测点":[{"信号":"A 枪温度","当前值":61.3,"单位":"°C"},{"信号":"B 枪温度","当前值":58.8,"单位":"°C"},{"信号":"运行状态","零基偏移":4,"当前值":null}]})
    }
    #[test]
    fn misclassification_cannot_invent_fault() {
        let (_, a) = ground("哪个点位当前无效？", "VALUE", &sample());
        assert!(a.contains("运行状态") && !a.contains("A 枪温度") && a.contains("2 个有效"));
    }
    #[test]
    fn compare_real_values() {
        assert!(ground("温差是多少", "OTHER", &sample())
            .1
            .contains("2.5 °C"))
    }
    #[test]
    fn no_stale_value() {
        let f = json!({"状态":"offline","测点":[{"信号":"温度","当前值":null}]});
        assert!(!ground("温度", "VALUE", &f).1.contains("°C"))
    }
}
