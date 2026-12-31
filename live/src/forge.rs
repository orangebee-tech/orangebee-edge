//! Synthesize a fixed-frame receiver from labelled, offline examples.
use crate::{
    bus::{Device, R},
    catalog::Channel,
    wire::{checksum, width, Field, Frame},
};
use serde_json::{json, Value};
use std::{
    fmt::Write as _,
    io::Write,
    net::TcpListener,
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

pub fn hex(b: &[u8]) -> String {
    b.iter()
        .map(|x| format!("{x:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn unhex(s: &str) -> R<Vec<u8>> {
    let b: Vec<_> = s.bytes().filter(|x| !x.is_ascii_whitespace()).collect();
    if b.is_empty() || b.len() > 512 || b.len() % 2 != 0 || !b.iter().all(|x| x.is_ascii_hexdigit())
    {
        return Err("需 1 至 256 个十六进制字节，如 A5 5A".into());
    }
    b.chunks_exact(2)
        .map(|pair| {
            u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16)
                .map_err(|_| "无效十六进制".into())
        })
        .collect()
}
#[derive(Debug)]
struct Example {
    raw: Vec<u8>,
    expected: Vec<f64>,
}
fn text<'a>(v: &'a Value, k: &str) -> R<&'a str> {
    v[k].as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少 {k}"))
}
fn csv(s: &str) -> Vec<&str> {
    s.split([',', '，']).map(str::trim).collect()
}
fn number(s: &str) -> R<f64> {
    s.parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("无效数字 {s}"))
}
fn examples(s: &str, n: usize) -> R<Vec<Example>> {
    let mut out = vec![];
    for (i, line) in s.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        if i >= 40 {
            return Err("最多 40 帧样本，请选择不同工况的代表值".into());
        }
        let (a, b) = line
            .split_once('|')
            .ok_or_else(|| format!("第 {} 帧缺少 | 分隔符", i + 1))?;
        let raw = unhex(a).map_err(|e| format!("第 {} 帧，{e}", i + 1))?;
        let expected = csv(b).into_iter().map(number).collect::<R<Vec<_>>>()?;
        if expected.len() != n {
            return Err(format!("第 {} 帧应有 {n} 个对照读数", i + 1));
        }
        if out.iter().any(|r: &Example| r.raw == raw) {
            return Err(format!("第 {} 帧重复，请补充不同样本", i + 1));
        }
        out.push(Example { raw, expected });
    }
    if !(3..=40).contains(&out.len()) {
        return Err("需要 3 至 40 组不同报文，最后一组保留用于验收".into());
    }
    Ok(out)
}
fn equal(x: f64, y: f64) -> bool {
    (x - y).abs() <= 1e-6 * y.abs().max(1e-12)
}
fn solve(
    frame: &Frame,
    train: &[Example],
    line: &str,
    i: usize,
    repairs: &mut Vec<String>,
) -> R<Field> {
    let a = csv(line);
    if !(3..=6).contains(&a.len()) || a[..3].iter().any(|s| s.is_empty()) {
        return Err(format!(
            "第 {} 行格式应为 名称,类型,单位[,偏移,字节序,倍率]",
            i + 1
        ));
    }
    let (name, k) = (a[0], a[1]);
    let hint = |i: usize| a.get(i).copied().filter(|s| !s.is_empty() && *s != "?");
    let off = hint(3)
        .map(|s| {
            s.parse::<usize>()
                .map_err(|_| format!("{name} 偏移需为零基整数"))
        })
        .transpose()?;
    let order = hint(4);
    let scale = hint(5).map(number).transpose()?;
    let w = width(k)?;
    if let Some(o) = order {
        if o != "BE" && !(w > 1 && o == "LE") {
            return Err(format!("{name} 字节序应为 BE 或多字节 LE"));
        }
    }
    let mut scales = if k == "bool" {
        vec![1.]
    } else {
        vec![1., 0.1, 0.01, 0.001, 0.0001, 10., 100., 1000.]
    };
    if let Some(s) = scale {
        if k != "bool" && s != 0. && !scales.contains(&s) {
            scales.push(s)
        }
    }
    let mut f = Field {
        name: name.into(),
        kind: k.into(),
        unit: a[2].into(),
        offset: 0,
        order: String::new(),
        scale: 1.,
    };
    let mut best = 0;
    let mut matches = 0;
    let mut choice = None;
    for pos in frame.prefix.len()..=frame.payload_end()?.saturating_sub(w) {
        f.offset = pos;
        for endian in ["BE", "LE"] {
            if w == 1 && endian == "LE" {
                continue;
            }
            f.order = endian.to_string();
            for &s in &scales {
                f.scale = s;
                if !train
                    .iter()
                    .all(|row| f.value(&row.raw).is_some_and(|v| equal(v, row.expected[i])))
                {
                    continue;
                }
                let score = (off == Some(pos)) as u8
                    + (order == Some(endian)) as u8
                    + (scale == Some(s)) as u8;
                if score > best {
                    best = score;
                    matches = 0;
                }
                if score == best {
                    matches += 1;
                    choice = Some(f.clone())
                }
            }
        }
    }
    let f = choice.ok_or_else(|| {
        format!(
            "{name} 在推断样本中没有匹配。核对字段类型、对照读数和倍率，非十进制倍率需手动填写。"
        )
    })?;
    if matches > 1 {
        return Err(format!(
            "{name} 有 {matches} 种等价解析。请补充变化更大的样本，或标明偏移、字节序、倍率。"
        ));
    }
    for (index, label, target) in [
        (3, "偏移", f.offset.to_string()),
        (4, "字节序", f.order.clone()),
        (5, "倍率", f.scale.to_string()),
    ] {
        if let Some(old) = hint(index) {
            if old != target && !(index == 5 && scale == Some(f.scale)) {
                repairs.push(format!("{name} · {label}  {old} → {target}"))
            }
        }
    }
    Ok(f)
}
fn source(f: &Frame, fields: &[Field], rows: &[Example]) -> String {
    let mut src = include_str!("wire.rs").to_owned();
    writeln!(src,"\npub fn driver() -> (Frame,Vec<Field>) {{\n    let spec=Frame{{size:{},prefix:vec!{:?},check:{:?}.into()}};\n    (spec, vec![",f.size,f.prefix,f.check).unwrap();
    for p in fields {
        writeln!(src,"        Field{{name:{:?}.into(),unit:{:?}.into(),kind:{:?}.into(),offset:{},order:{:?}.into(),scale:{:?}}},",p.name,p.unit,p.kind,p.offset,p.order,p.scale).unwrap()
    }
    src.push_str("    ])\n}\n#[test]\nfn replay() {\n    let (f,points)=driver();\n");
    for row in rows {
        writeln!(
            src,
            "    let data:&[u8]=&{:?};\n    let want:&[f64]=&{:?};",
            row.raw, row.expected
        )
        .unwrap();
        src.push_str("    let values=f.decode(&points,data).unwrap();\n    for (v,y) in values.iter().zip(want){assert!((v.unwrap()-y).abs()<=1e-6*y.abs().max(1e-12));}\n    assert!(f.decode(&points,&data[1..]).is_err());\n    let mut bad=data.to_vec();bad[0]^=1;assert!(f.decode(&points,&bad).is_err());\n");
        if f.check != "none" {
            src.push_str("    let mut corrupt=data.to_vec();*corrupt.last_mut().unwrap()^=1;assert!(f.decode(&points,&corrupt).is_err());\n")
        }
    }
    src.push_str("}\n");
    src
}
// Recheck the final, explicit decoder on every project import and restart.
// Never synthesize a replacement from the holdout sample.
pub(crate) fn verify_samples(frame: &Frame, fields: &[Field], raw: &str) -> R<()> {
    if raw.len() > 48 * 1024 {
        return Err("回放记录超过 48 KiB，请保留有代表性的样本".into());
    }
    let rows = examples(raw, fields.len())?;
    for (index, row) in rows.iter().enumerate() {
        let decoded = frame
            .decode(fields, &row.raw)
            .map_err(|e| format!("第 {} 帧，{e}", index + 1))?;
        for ((field, value), expected) in fields.iter().zip(decoded).zip(&row.expected) {
            if !value.is_some_and(|n| equal(n, *expected)) {
                return Err(format!(
                    "第 {} 帧的 {} 与样本不符，请重新调试",
                    index + 1,
                    field.name
                ));
            }
        }
    }
    Ok(())
}

pub struct Build {
    pub result: Value,
    frames: Vec<Vec<u8>>,
}
pub fn generate(v: &Value) -> R<Build> {
    let defs: Vec<_> = text(v, "definitions")?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    if defs.is_empty() || defs.len() > 32 {
        return Err("需要 1 至 32 个字段".into());
    }
    let all = examples(text(v, "samples")?, defs.len())?;
    let train = &all[..all.len() - 1];
    let size = train[0].raw.len();
    let mut frame = Frame {
        size,
        prefix: unhex(text(v, "header")?)?,
        check: text(v, "checksum")?.into(),
    };
    for (i, e) in train.iter().enumerate() {
        if e.raw.len() != size || !e.raw.starts_with(&frame.prefix) {
            return Err(format!("第 {} 帧的长度或帧头与定义不符", i + 1));
        }
    }
    if frame.check == "auto" {
        let valid: Vec<_> = ["xor8", "sum8"]
            .into_iter()
            .filter(|c| {
                train.iter().all(|e| {
                    checksum(c, &e.raw[..size - 1]).ok().flatten() == e.raw.last().copied()
                })
            })
            .collect();
        frame.check =
            match valid.as_slice() {
                [c] => c.to_string(),
                [] => return Err(
                    "末字节无法匹配 XOR8 或 SUM8。核对原始报文与校验规则，确认无校验时请显式选择。"
                        .into(),
                ),
                _ => return Err("两种校验都匹配。请补充不同内容的报文或指定校验规则。".into()),
            };
    }
    for (i, e) in train.iter().enumerate() {
        frame
            .verify(&e.raw)
            .map_err(|err| format!("第 {} 帧，{err}", i + 1))?;
    }
    let mut repairs = vec![];
    let fields = defs
        .iter()
        .enumerate()
        .map(|(i, line)| solve(&frame, train, line, i, &mut repairs))
        .collect::<R<Vec<_>>>()?;
    frame.validate(&fields)?;
    let config = json!({"name":text(v,"name")?,"protocol":"tcp-frame","period_ms":v["period_ms"],"endpoint":"127.0.0.1:1",
        "size":size,"header":hex(&frame.prefix),"checksum":frame.check,
        "points":fields.iter().map(|p|json!({"name":p.name,"type":p.kind,"unit":p.unit,"offset":p.offset,"scale":p.scale,"order":p.order})).collect::<Vec<_>>()});
    let dev = Device::parse(&config, false)?;
    let mut reports = vec![];
    for (i, row) in all.iter().enumerate() {
        let tag = if i == train.len() {
            "独立验收"
        } else {
            "回放"
        };
        let parsed = dev
            .wire
            .as_ref()
            .unwrap()
            .decode(&dev.fields(), &row.raw)
            .map_err(|err| format!("{tag}第 {} 帧，{err}", i + 1))?;
        for (j, value) in parsed.iter().enumerate() {
            if !value.is_some_and(|x| equal(x, row.expected[j])) {
                return Err(format!(
                    "{tag}第 {} 帧，{} 应为 {}，解析为 {}。未使用验收帧重调参数，请检查样本。",
                    i + 1,
                    fields[j].name,
                    row.expected[j],
                    value.map_or("无效".into(), crate::proposal::show_reading)
                ));
            }
        }
        reports.push(json!({"tag":tag,"raw":hex(&row.raw),"values":parsed}))
    }
    let mut corrupt = all[0].raw.clone();
    let mut checks = vec![];
    let mut reject = |label: &str, b: &[u8]| -> R<()> {
        let err = frame.decode(&fields, b).err().ok_or("异常帧未被拒绝")?;
        checks.push(json!({"label":label,"detail":err}));
        Ok(())
    };
    reject("截断帧", &corrupt[..size - 1])?;
    corrupt[0] ^= 1;
    reject("错误帧头", &corrupt)?;
    corrupt[0] ^= 1;
    if frame.check != "none" {
        corrupt[size - 1] ^= 1;
        reject("校验损坏", &corrupt)?
    }
    let mut profile = config;
    profile.as_object_mut().unwrap().remove("endpoint");
    let result = json!({"profile":profile,"repairs":repairs,"rows":reports,"checks":checks,"source":source(&frame,&fields,&all)});
    Ok(Build {
        result,
        frames: all.into_iter().map(|e| e.raw).collect(),
    })
}

impl Build {
    pub fn install(self) -> R<Channel> {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "模拟端口不可用")?;
        let mut v = self.result["profile"].clone();
        v["endpoint"] = json!(listener.local_addr().unwrap().to_string());
        let d = Device::parse(&v, true)?;
        let fault = Arc::new(AtomicU8::new(0));
        let info =
            json!({"title":d.name,"group":"自研协议","id":"drive","keywords":"自定义 TCP 定长帧"});
        let channel = Channel::new(d, fault.clone(), info);
        thread::spawn(move || {
            for (i, mut client) in listener.incoming().flatten().enumerate() {
                if fault.load(Ordering::Relaxed) == 1 {
                    continue;
                }
                let bytes = &self.frames[i % self.frames.len()];
                let _ = client.set_write_timeout(Some(Duration::from_millis(500)));
                let split = bytes.len() / 2;
                if client.write_all(&bytes[..split]).is_ok() {
                    thread::sleep(Duration::from_millis(4));
                    let _ = client.write_all(&bytes[split..]);
                }
            }
        });
        Ok(channel)
    }
}
