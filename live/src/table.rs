//! Server-side point table importer. No macros, formula evaluation or silent
//! guessing of register bases. The first row is the schema, one row per tag.
use crate::{bus::R, field::SCHEMA};
use base64::Engine;
use calamine::{DataRef, Reader, Xlsx};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Cursor,
};
const MAX_ROWS: usize = 20001;
const MAX_COLS: usize = 46;
fn xlsx(data: &[u8]) -> R<Vec<Vec<String>>> {
    sheet(data, None, &mut Vec::new())
}
pub(crate) fn sheet(
    data: &[u8],
    selected: Option<usize>,
    names: &mut Vec<String>,
) -> R<Vec<Vec<String>>> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(data)).map_err(|_| "文件不是有效的 XLSX 工作簿")?;
    let mut total = 0u64;
    if archive.len() > 192 {
        return Err("工作簿结构过大，请仅保留点表工作表".into());
    }
    for i in 0..archive.len() {
        let f = archive.by_index(i).map_err(|_| "XLSX 压缩格式不支持")?;
        total = total.saturating_add(f.size());
        let name = f.name().map_err(|_| "压缩条目名称异常")?;
        let path = name.to_ascii_lowercase();
        if total > 32 * 1024 * 1024
            || path.ends_with(".bin")
            || path.contains("externallinks/")
            || path.contains("/embeddings/")
        {
            return Err("仅接收解压后最多 32 MiB、无宏和外部链接的点表".into());
        }
    }
    drop(archive);
    let mut book = Xlsx::new(Cursor::new(data)).map_err(|_| "无法解析 XLSX，请导出纯数值点表")?;
    *names = book.sheet_names();
    let name = if let Some(i) = selected {
        names.get(i).ok_or("未找到指定工作表")?
    } else if names.len() == 1 {
        &names[0]
    } else {
        names
            .iter()
            .find(|s| s.as_str() == "测点" || s.as_str() == "points")
            .ok_or("多表文件请将点表工作表命名为“测点”")?
    };
    let mut reader = book
        .worksheet_cells_reader(name)
        .map_err(|_| "无法读取点表工作表")?;
    let mut rows: Vec<Vec<String>> = vec![];
    let mut cells = 0;
    while let Some(cell) = reader
        .next_cell_with_formula()
        .map_err(|_| "单元格格式有误，请另存为纯值 XLSX")?
    {
        let (y, x) = (cell.pos.0 as usize, cell.pos.1 as usize);
        if y >= MAX_ROWS || x >= MAX_COLS || cells > 800000 {
            return Err("点表超过 20,000 行或 46 列".into());
        }
        if cell.formula.is_some() {
            return Err(format!(
                "第 {} 行第 {} 列包含公式，请复制为数值后导入",
                y + 1,
                x + 1
            ));
        }
        let value = match cell.value {
            DataRef::Int(n) => n.to_string(),
            DataRef::Float(n) if n.is_finite() => n.to_string(),
            DataRef::String(s) => s,
            DataRef::SharedString(s) => s.to_string(),
            DataRef::Empty => continue,
            _ => return Err(format!("第 {} 行第 {} 列需要文本或数字", y + 1, x + 1)),
        };
        if value.len() > 512 {
            return Err(format!("第 {} 行单元格过长", y + 1));
        }
        if selected.is_some() && (y >= 4096 || cells >= 40000 || value.contains(['\r', '\n', '\t']))
        {
            return Err(format!(
                "第 {} 行有多行单元格或超出协议表限制，请拆为单行、最多 4096 行及 40000 个单元格",
                y + 1
            ));
        }
        cells += 1;
        if rows.len() <= y {
            rows.resize(y + 1, vec![])
        }
        if rows[y].len() <= x {
            rows[y].resize(x + 1, String::new())
        }
        rows[y][x] = value.trim().to_string();
    }
    Ok(rows)
}
fn csv(text: &str) -> R<Vec<Vec<String>>> {
    let mut out = vec![];
    let mut rd = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(text.trim_start_matches('\u{feff}').as_bytes());
    for r in rd.records() {
        let row = r.map_err(|_| format!("第 {} 行 CSV 格式有误", out.len() + 1))?;
        if out.len() >= MAX_ROWS || row.len() > MAX_COLS {
            return Err("点表超过 20,000 行或 46 列".into());
        }
        if row.iter().any(|s| s.len() > 512) {
            return Err(format!("第 {} 行单元格超过 512 字节", out.len() + 1));
        }
        out.push(row.iter().map(str::to_owned).collect())
    }
    Ok(out)
}
fn key(s: &str) -> &str {
    match s {
        "设备ID" | "设备编号" => "asset_id",
        "设备" | "设备名称" => "asset_name",
        "工厂" => "site",
        "产线" => "line",
        "型号" => "model",
        "证书域名" => "tls_name",
        "根证书指纹" => "ca_sha256",
        "接入方式" => "route",
        "连接ID" | "连接编号" => "connection_id",
        "协议" => "protocol",
        "连接地址" | "地址" => "endpoint",
        "路径" => "path",
        "安全策略" => "security",
        "主题" => "topic",
        "每秒读取上限" => "max_reads_per_sec",
        "凭据别名" => "credentials",
        "机架" => "rack",
        "槽位" => "slot",
        "波特率" => "baud",
        "校验位" => "parity",
        "停止位" => "stop_bits",
        "采集组ID" | "组ID" => "group_id",
        "采集组" | "组名" => "group_name",
        "站号" => "station",
        "功能码" => "function",
        "DB号" => "db",
        "采集方式" => "mode",
        "周期ms" | "周期毫秒" | "采集周期(ms)" => "period_ms",
        "过期ms" => "max_age_ms",
        "测点ID" | "点位ID" => "tag_id",
        "测点" | "测点名称" => "name",
        "单位" => "unit",
        "零基偏移" | "偏移" => "offset",
        "字段" | "节点ID" => "key",
        "类型" => "type",
        "字节序" => "order",
        "倍率" => "scale",
        "偏置" => "bias",
        "语义" => "semantic",
        "下限" => "min",
        "上限" => "max",
        "说明" | "备注" => "note",
        x => x,
    }
}
fn upsert(rows: &mut BTreeMap<String, Value>, mut item: Value, group: bool) -> R<()> {
    let k = item["id"].as_str().unwrap().to_string();
    if let Some(old) = rows.get(&k) {
        for (name, val) in item.as_object().unwrap() {
            if val != &old[name] {
                return Err(format!(
                    "ID {k} 的 {name} 与前文不一致，请统一同一对象的参数"
                ));
            }
        }
    } else {
        if group {
            item["points"] = json!([])
        }
        rows.insert(k, item);
    }
    Ok(())
}
fn parse(rows: Vec<Vec<String>>, project: &str, revision: u64) -> R<Value> {
    let headers = rows.first().ok_or("点表为空")?;
    let available="asset_id asset_name site line model connection_id protocol route tls_name ca_sha256 endpoint path security topic credentials rack slot baud parity stop_bits max_reads_per_sec group_id group_name station function db period_ms max_age_ms mode tag_id name unit offset key type order scale bias semantic min max note";
    let mut cols = HashMap::new();
    for (i, h) in headers.iter().enumerate() {
        let k = key(h);
        if k.is_empty()
            || !available.split_whitespace().any(|a| a == k)
            || cols.insert(k, i).is_some()
        {
            return Err(format!(
                "表头第 {} 列为空、未知或重复，请使用模板列名",
                i + 1
            ));
        }
    }
    for k in [
        "asset_id",
        "asset_name",
        "connection_id",
        "protocol",
        "endpoint",
        "group_id",
        "period_ms",
        "tag_id",
        "name",
        "unit",
        "type",
    ] {
        if !cols.contains_key(k) {
            return Err(format!("表头缺少 {k}，请对照示例"));
        }
    }
    let mut assets = BTreeMap::new();
    let mut sources = BTreeMap::new();
    let mut groups = BTreeMap::new();
    let mut tags = HashSet::new();
    let mut indices = BTreeMap::new();
    for (i, row) in rows.iter().enumerate().skip(1) {
        if row.iter().all(|x| x.is_empty()) {
            continue;
        }
        if row.len() > headers.len() {
            return Err(format!("第 {} 行超出表头，请检查分隔符", i + 1));
        }
        let get = |k: &str| {
            cols.get(k)
                .and_then(|n| row.get(*n))
                .map_or("", String::as_str)
        };
        let number = |k: &str| -> R<u64> {
            let v = get(k);
            if v.is_empty() {
                Ok(0)
            } else {
                v.parse().map_err(|_| format!("列 {k} 需要非负整数"))
            }
        };
        let read = || -> R<(Value, Value, Value, Value)> {
            for k in [
                "asset_id",
                "asset_name",
                "connection_id",
                "protocol",
                "endpoint",
                "group_id",
                "period_ms",
                "tag_id",
                "name",
                "unit",
                "type",
            ] {
                if get(k).is_empty() {
                    return Err(format!("缺少 {k}"));
                }
            }
            for v in row {
                if v.starts_with('=') {
                    return Err("请使用实际值，不能使用公式".into());
                }
            }
            let asset = json!({"id":get("asset_id"),"name":get("asset_name"),"site":get("site"),"line":get("line"),"model":get("model")});
            let src = json!({"id":get("connection_id"),"endpoint":get("endpoint"),"protocol":get("protocol"),"route":get("route"),"tls_name":get("tls_name"),"ca_sha256":get("ca_sha256"),"path":get("path"),"security":get("security"),
                "topic":get("topic"),"max_reads_per_sec":number("max_reads_per_sec")?,"credentials":get("credentials"),"rack":number("rack")?,"slot":number("slot")?,"baud":number("baud")?,"parity":get("parity"),"stop_bits":number("stop_bits")?});
            let group = json!({"id":get("group_id"),"name":get("group_name"),"asset_id":get("asset_id"),"connection_id":get("connection_id"),"period_ms":number("period_ms")?,
                "function":number("function")?,"station":number("station")?,"db":number("db")?,"mode":get("mode"),"max_age_ms":number("max_age_ms")?});
            let mut pt = json!({"id":get("tag_id"),"name":get("name"),"unit":get("unit"),"key":get("key"),"semantic":get("semantic"),"type":get("type"),"order":get("order")});
            if !get("offset").is_empty() {
                pt["offset"] = json!(number("offset")?)
            }
            for k in ["scale", "bias", "min", "max"] {
                if !get(k).is_empty() {
                    pt[k] = json!(get(k)
                        .parse::<f64>()
                        .ok()
                        .filter(|f| f.is_finite())
                        .ok_or_else(|| format!("列 {k} 需要有效数值"))?)
                }
            }
            let _: crate::field::Source =
                serde_json::from_value(src.clone()).map_err(|_| "连接参数整数越界")?;
            let _: crate::field::Tag =
                serde_json::from_value(pt.clone()).map_err(|_| "测点参数或地址越界")?;
            Ok((asset, src, group, pt))
        };
        let at = |e: String| format!("第 {} 行，{e}", i + 1);
        let (asset, src, group, pt) = read().map_err(at)?;
        if !tags.insert((get("asset_id").to_string(), get("tag_id").to_string())) {
            return Err(at("同一台设备的测点 ID 重复".into()));
        }
        upsert(&mut assets, asset, false).map_err(at)?;
        upsert(&mut sources, src, false).map_err(at)?;
        upsert(&mut groups, group, true).map_err(at)?;
        groups.get_mut(get("group_id")).unwrap()["points"]
            .as_array_mut()
            .unwrap()
            .push(pt);
        indices.entry(get("group_id").to_owned()).or_insert(i + 1);
    }
    let v = json!({"schema":SCHEMA,"project_id":project,"revision":revision,"assets":assets.into_values().collect::<Vec<_>>(),"connections":sources.into_values().collect::<Vec<_>>(),"groups":groups.into_values().collect::<Vec<_>>()});
    let p = crate::field::Project::parse(&v)?;
    p.compile().map_err(|e| {
        match indices
            .iter()
            .find(|(id, _)| e.starts_with(&format!("组 {id}，")))
        {
            Some((_, n)) => format!("{e}，该组始于第 {n} 行"),
            None => e,
        }
    })?;
    Ok(json!({"config":v,"count":tags.len(),"ok":true}))
}
pub fn import(v: &Value) -> R<Value> {
    let content = v["data"].as_str().ok_or("请选择点表文件")?;
    let rows = match v["format"].as_str() {
        Some("xlsx") => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(content)
                .map_err(|_| "文件编码有误")?;
            if bytes.len() > crate::field::MAX_FILE {
                return Err("XLSX 文件超过 6 MiB".into());
            }
            xlsx(&bytes)?
        }
        Some("csv") => csv(content)?,
        _ => return Err("请使用 UTF-8 CSV 或 XLSX".into()),
    };
    parse(
        rows,
        v["project_id"].as_str().ok_or("缺少工程 ID")?,
        v["revision"].as_u64().ok_or("缺少工程版本")?,
    )
}
