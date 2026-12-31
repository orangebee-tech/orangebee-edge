//! Read a bounded data file. Never open paths, relationships or embedded objects
//! supplied by the document. PDF text stays in the browser until a table is chosen.
use crate::{bus::R, field::MAX_FILE};
use base64::Engine;
use quick_xml::events::Event;
use serde_json::{json, Value};
use std::io::{Cursor, Read};

const TEXT_LIMIT: usize = 1024 * 1024;
const XML_LIMIT: usize = 8 * 1024 * 1024;
fn plain(data: &[u8]) -> R<(String, &'static str)> {
    if data.len() > TEXT_LIMIT {
        return Err("纯文本协议请限制在 1 MiB 内，按设备拆分后重试".into());
    }
    let (s, code) = if data.starts_with(&[255, 254]) || data.starts_with(&[254, 255]) {
        let codec = if data[0] == 255 {
            encoding_rs::UTF_16LE
        } else {
            encoding_rs::UTF_16BE
        };
        let s = codec
            .decode_without_bom_handling_and_without_replacement(&data[2..])
            .ok_or("UTF-16 文件不完整")?;
        (s.into_owned(), codec.name())
    } else if let Ok(s) = std::str::from_utf8(data) {
        (s.trim_start_matches('\u{feff}').to_owned(), "UTF-8")
    } else {
        let s = encoding_rs::GB18030
            .decode_without_bom_handling_and_without_replacement(data)
            .ok_or("无法读取文字。请另存为 UTF-8 文本或 CSV")?;
        (s.into_owned(), "GB18030")
    };
    if s.chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r' | '\x0c'))
    {
        return Err("文件包含二进制内容。请导出纯文本协议或原始字节的十六进制文本".into());
    }
    Ok((s, code))
}
fn word(data: &[u8]) -> R<String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(data))
        .map_err(|_| "无法读取 DOCX，请用 Word 另存为未加密的 .docx")?;
    if zip.len() > 384 {
        return Err("文档内附件过多，请仅保留协议表格".into());
    }
    let mut source = None;
    for i in 0..zip.len() {
        let e = zip.by_index(i).map_err(|_| "无法读取 Word 内容")?;
        let name = e.name().map_err(|_| "文档目录无效")?.to_ascii_lowercase();
        if name.ends_with(".bin")
            || name.starts_with("word/embeddings/")
            || name.contains("activex/")
        {
            return Err("文档含宏或嵌入对象，请另存为仅含文字和表格的 DOCX".into());
        }
        if name == "word/document.xml" {
            if source.is_some() || e.size() > XML_LIMIT as u64 {
                return Err("文档正文过大或重复，请截取需要的章节".into());
            }
            let mut buf = Vec::new();
            e.take((XML_LIMIT + 1) as u64)
                .read_to_end(&mut buf)
                .map_err(|_| "Word 正文损坏")?;
            if buf.len() > XML_LIMIT {
                return Err("文档正文超过 8 MiB".into());
            }
            source = Some(buf);
        }
    }
    let xml = source.ok_or("未找到 Word 正文，请检查文件格式")?;
    let mut rd = quick_xml::Reader::from_reader(xml.as_slice());
    let (mut out, mut line, mut value) = (String::new(), Vec::<String>::new(), String::new());
    let (mut inside, mut cell, mut text, mut depth) = (false, false, false, 0usize);
    loop {
        match rd.read_event().map_err(|_| "Word XML 损坏，请重新导出")? {
            Event::Start(e) => {
                depth += 1;
                if depth > 128 {
                    return Err("文档结构过深，请简化表格".into());
                }
                match e.local_name().as_ref() {
                    "tr" if inside => return Err("不支持嵌套表格，请复制成单层表格".into()),
                    "tr" => {
                        inside = true;
                        line.clear()
                    }
                    "tc" => {
                        cell = true;
                        value.clear()
                    }
                    "t" => text = true,
                    "del" | "ins" | "moveFrom" | "moveTo" | "fldSimple" => {
                        return Err("文档含修订或域，请先确认修订并转换为普通文本".into())
                    }
                    _ => (),
                }
            }
            Event::Empty(e) => match e.local_name().as_ref() {
                "tab" | "br" | "cr" => value.push(if cell {
                    ' '
                } else if e.local_name().as_ref() == "tab" {
                    '\t'
                } else {
                    '\n'
                }),
                "tc" if inside => line.push(String::new()),
                _ => (),
            },
            Event::End(e) => {
                depth = depth.checked_sub(1).ok_or("文档标签不完整")?;
                match e.local_name().as_ref() {
                    "t" => text = false,
                    "p" if cell => value.push(' '),
                    "p" if !inside => {
                        out.push_str(value.trim());
                        out.push('\n');
                        value.clear()
                    }
                    "tc" if inside => {
                        line.push(value.trim().replace(['\n', '\t', '\r'], " "));
                        cell = false;
                        value.clear()
                    }
                    "tr" => {
                        out.push_str(&line.join("\t"));
                        out.push('\n');
                        line.clear();
                        inside = false
                    }
                    _ => (),
                }
            }
            Event::Text(e) if text => value.push_str(&e.xml10_content()),
            Event::GeneralRef(e) if text => {
                if let Some(c) = e.resolve_char_ref().map_err(|_| "Word 字符无效")? {
                    value.push(c)
                } else {
                    let s = e.xml10_content();
                    value.push_str(
                        quick_xml::escape::resolve_predefined_entity(&s)
                            .ok_or("不支持外部字符引用")?,
                    );
                }
            }
            Event::DocType(_) | Event::CData(_) => {
                return Err("请导出无外部定义的普通 Word 文档".into())
            }
            Event::Eof => break,
            _ => (),
        }
        if line.len() > 128 || out.len() + value.len() > TEXT_LIMIT {
            return Err("Word 表格过大，请截取协议章节".into());
        }
    }
    if depth != 0 || inside || cell || out.len() > TEXT_LIMIT {
        return Err("Word 正文不完整或超过 1 MiB".into());
    }
    Ok(out)
}

pub fn open(v: &Value) -> R<Value> {
    let format = v["format"].as_str().ok_or("请选择协议文件")?;
    let b64 = v["data"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= MAX_FILE.div_ceil(3) * 4)
        .ok_or("请选择非空文件，大小不超过 6 MiB")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|_| "文件未读完整，请重新选择")?;
    if bytes.len() > MAX_FILE {
        return Err("文件超过 6 MiB".into());
    }
    let digest = crate::archive::hash(&bytes);
    let mut list = Vec::new();
    let (body, encoding) = match format {
        "xlsx" => {
            let i = v
                .get("sheet")
                .map(|n| n.as_u64().filter(|n| *n < 192).ok_or("工作表编号无效"))
                .transpose()?
                .unwrap_or(0) as usize;
            let rows = match crate::table::sheet(&bytes, Some(i), &mut list) {
                Ok(rows) => rows,
                // A formula or an unsupported cell on a cover sheet must not hide
                // the other tabs. Return names and the failure, never partial cells.
                Err(issue) if list.len() > 1 && i < list.len() => {
                    return Ok(
                        json!({"sheet_issue":issue,"text":"","sheets":list,"encoding":"XLSX","digest":digest}),
                    )
                }
                Err(issue) => return Err(issue),
            };
            (
                rows.into_iter()
                    .map(|row| row.join("\t"))
                    .collect::<Vec<_>>()
                    .join("\n"),
                "XLSX",
            )
        }
        "docx" => (word(&bytes)?, "DOCX"),
        "txt" | "md" | "csv" | "tsv" | "log" | "json" => plain(&bytes)?,
        _ => return Err("文件类型不支持，请选择协议手册、寄存器表或报文文件".into()),
    };
    if body.len() > TEXT_LIMIT {
        return Err("文件文字过多，请把寄存器表单独导出".into());
    }
    if body.trim().is_empty() && list.len() < 2 {
        return Err("未提取到可读文字。图片版手册请先转为文字或表格".into());
    }
    Ok(json!({"text":body,"sheets":list,"encoding":encoding,"digest":digest}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_encodings_and_size() {
        assert_eq!(plain(&[0xff, 0xfe, 65, 0]).unwrap().0, "A");
        assert_eq!(plain(&[0xd1, 0xb9, 0xc1, 0xa6]).unwrap().0, "压力");
        assert!(plain(&[0, 1, 2, 3]).is_err());
        assert!(plain(&vec![b'a'; TEXT_LIMIT + 1]).is_err());
        assert!(open(&json!({"format":"exe","data":"QUJD"})).is_err());
        assert!(open(&json!({"format":"docx","data":"QUJD"})).is_err());
    }
}
