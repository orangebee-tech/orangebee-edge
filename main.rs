#![forbid(unsafe_code)]
use std::{
    collections::HashMap,
    env,
    fs::File,
    hash::{Hash, Hasher},
    io::{self, IsTerminal, Read},
    process::ExitCode,
    time::Instant,
};

const HEADER: &str = "asset,property,address,type,unit";
const DEMO: &str = include_str!("example.txt");
const RULES: [(&str, &str, &str); 4] = [
    ("temperature", "float", "°C"),
    ("cycle_time", "float", "s"),
    ("part_count", "int", "pcs"),
    ("running", "bool", "-"),
];

// Borrow CSV slices and normalize small ASCII keys on the stack, without allocating per field.
#[derive(Clone, Copy, Debug)]
struct Key<'a>(&'a str);
impl PartialEq for Key<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.0.eq_ignore_ascii_case(other.0)
    }
}
impl Eq for Key<'_> {}
impl Hash for Key<'_> {
    fn hash<H: Hasher>(&self, h: &mut H) {
        let mut buf = [0u8; 120];
        for (to, from) in buf.iter_mut().zip(self.0.bytes()) {
            *to = from.to_ascii_uppercase();
        }
        buf[..self.0.len()].hash(h);
    }
}
type Mapping<'a> = HashMap<(Key<'a>, u8), (Key<'a>, u16)>;
#[derive(Default)]
struct Report<'a> {
    points: Mapping<'a>,
    issues: usize,
    messages: Vec<String>,
}
impl Report<'_> {
    fn issue(&mut self, n: u16, msg: std::fmt::Arguments) {
        self.issues += 1;
        if self.messages.len() < 30 {
            self.messages.push(format!("第 {n} 行　{msg}"));
        }
    }
}
fn ident(s: &str, address: bool) -> bool {
    s.len() <= if address { 120 } else { 80 }
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c) || (address && c == b':'))
}
fn check(csv: &str) -> Report<'_> {
    let mut out = Report::default();
    if csv.len() > 2_000_000
        || (csv.len() > 500_000 && csv.encode_utf16().take(500001).count() > 500000)
    {
        out.issue(1, format_args!("超出 50 万字符限制，请分批导入"));
        return out;
    }
    let mut lines = csv.trim_start_matches('\u{feff}').lines();
    if lines.next().unwrap_or("").trim() != HEADER {
        out.issue(1, format_args!("表头应为 {HEADER}"));
    }
    let capacity = lines.clone().take(5000).count();
    out.points.reserve(capacity);
    let mut sources = HashMap::<Key, (u16, bool)>::with_capacity(capacity);
    let mut targets = std::collections::HashSet::new();
    for (i, line) in lines.enumerate() {
        if i > 5000 || (i == 5000 && !line.is_empty()) {
            out.issue(1, format_args!("请分批校验，每批最多 5000 行"));
            break;
        }
        let n = (i + 2) as u16;
        if line.trim().is_empty() {
            continue;
        }
        let mut parts = line.split(',').map(str::trim);
        let [asset, property, addr, ty, unit] = std::array::from_fn(|_| parts.next().unwrap_or(""));
        if [asset, property, addr, ty, unit].contains(&"")
            || parts.next().is_some()
            || line.contains('"')
        {
            out.issue(n, format_args!("需要五个非空字段，暂不支持引号"));
            continue;
        }
        if !ident(asset, false) || !ident(addr, true) {
            out.issue(
                n,
                format_args!("设备编号或源地址无效，请检查前缀、字符和长度"),
            );
            continue;
        }
        let Some(id) = RULES.iter().position(|r| r.0 == property) else {
            out.issue(n, format_args!("属性不在模板内"));
            continue;
        };
        let (_, t, u) = RULES[id];
        if ty != t {
            out.issue(n, format_args!("类型应为 {t}"));
        }
        if unit != u {
            out.issue(n, format_args!("单位应为 {u}，请核实源值及换算"));
        }
        let source = Key(addr);
        let target = (Key(asset), id as u8);
        if let Some((prev, reported)) = sources.get_mut(&source) {
            if !*reported {
                out.issue(*prev, format_args!("源地址与第 {n} 行重复"));
                *reported = true;
            }
            out.issue(n, format_args!("源地址与第 {prev} 行重复"));
        } else {
            sources.insert(source, (n, false));
        }
        if let Some((_, prev)) = out.points.get(&target).copied() {
            if targets.insert(prev) {
                out.issue(prev, format_args!("设备属性与第 {n} 行重复"));
            }
            out.issue(n, format_args!("设备属性与第 {prev} 行重复"));
        } else {
            out.points.insert(target, (source, n));
        }
    }
    if out.points.is_empty() {
        out.issue(2, format_args!("没有有效点位"));
    }
    out
}
fn diff(old: &Mapping, new: &Mapping, mut emit: impl FnMut(String)) -> usize {
    let mut count = 0;
    for (&(asset, p), &(addr, n)) in new {
        let prop = RULES[p as usize].0;
        match old.get(&(asset, p)) {
            Some(&(from, _)) if from == addr => continue,
            Some(&(from, _)) => emit(format!(
                "第 {n} 行　换址 {}.{prop}　{} → {}",
                asset.0, from.0, addr.0
            )),
            None => emit(format!("第 {n} 行　新增 {}.{prop}　{}", asset.0, addr.0)),
        }
        count += 1;
    }
    for (&(asset, p), &(addr, n)) in old {
        if !new.contains_key(&(asset, p)) {
            count += 1;
            emit(format!(
                "原第 {n} 行　移除 {}.{}　{}",
                asset.0, RULES[p as usize].0, addr.0
            ));
        }
    }
    count
}
fn read(path: &str) -> io::Result<String> {
    let f: Box<dyn Read> = if path == "-" {
        Box::new(io::stdin())
    } else {
        Box::new(File::open(path)?)
    };
    let mut csv = String::new();
    f.take(2_000_001).read_to_string(&mut csv)?;
    Ok(csv)
}
fn bench() {
    for size in [5, 1000, 5000] {
        let mut csv = String::from(HEADER);
        for i in 0..size {
            csv.push_str(&format!(
                "\nST{i}.GUN,temperature,PLC01.DB10.DBD{},float,°C",
                4 * i
            ));
        }
        for _ in 0..30 {
            assert_eq!(check(&csv).issues, 0);
        }
        let mut times = [0u128; 300];
        for t in &mut times {
            let start = Instant::now();
            let r = check(std::hint::black_box(&csv));
            assert_eq!(r.points.len(), size);
            assert_eq!(r.issues, 0);
            drop(r);
            *t = start.elapsed().as_nanos();
        }
        times.sort_unstable();
        println!(
            "rows={size} runs=300 p50_us={:.2} p95_us={:.2} p99_us={:.2}",
            times[149] as f64 / 1000.,
            times[284] as f64 / 1000.,
            times[296] as f64 / 1000.
        );
    }
}
fn run(args: &[String]) -> io::Result<u8> {
    match args {
        [flag] if flag == "--bench" => {
            bench();
            Ok(0)
        }
        [flag] if flag == "--demo" => Ok(show(&check(DEMO))),
        [path] if !path.starts_with("--") => Ok(show(&check(&read(path)?))),
        [old, new] => {
            let a = read(old)?;
            let b = read(new)?;
            let x = check(&a);
            let y = check(&b);
            if x.issues + y.issues != 0 {
                println!("旧版");
                show(&x);
                println!("新版");
                show(&y);
                return Ok(1);
            }
            let n = diff(&x.points, &y.points, |s| println!("{s}"));
            println!("共 {n} 项变更。请对照现场记录复核。");
            Ok(if n == 0 { 0 } else { 3 })
        }
        _ => {
            println!("OrangeBee Industrial AI OS  /  Edge 0.2\n拖放一份 UTF-8 CSV 到程序上检查，或使用以下命令。\n  orangebee-edge points.csv\n  orangebee-edge old.csv new.csv\n  orangebee-edge --demo\n  orangebee-edge --bench\n表头 {HEADER}\n只读运行，不会上传数据或连接控制器。");
            if args.is_empty() {
                println!("\n以下是模拟点表的检查结果");
                show(&check(DEMO));
            }
            Ok(if args.is_empty() || args[0] == "--help" {
                0
            } else {
                2
            })
        }
    }
}
fn show(r: &Report) -> u8 {
    if r.issues == 0 {
        println!("通过模板检查，共 {} 个点位。仍需现场复核。", r.points.len());
        return 0;
    }
    for m in &r.messages {
        println!("{m}");
    }
    println!("共 {} 条提示，最多显示前 30 条。请修正后再检查。", r.issues);
    1
}
fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    let code = run(&args).unwrap_or_else(|e| {
        eprintln!("无法读取文件，请检查路径及 UTF-8 编码。{e}");
        2
    });
    if cfg!(windows)
        && io::stdin().is_terminal()
        && io::stdout().is_terminal()
        && !args.iter().any(|x| x.starts_with('-'))
    {
        println!("按回车退出，命令行批处理可使用管道或重定向。");
        let _ = io::stdin().read_line(&mut String::new());
    }
    ExitCode::from(code)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn good() -> String {
        DEMO.replacen("DBD0", "DBD4", 1).replace(",ms", ",s")
    }
    #[test]
    fn demo() {
        assert_eq!(check(DEMO).issues, 3);
    }
    #[test]
    fn valid() {
        assert_eq!(check(&good()).issues, 0);
    }
    #[test]
    fn windows() {
        assert_eq!(
            check(&format!("\u{feff}{}", good().replace('\n', "\r\n"))).issues,
            0
        );
    }
    #[test]
    fn units() {
        assert_eq!(check(&good().replace("°C", "C")).issues, 2);
    }
    #[test]
    fn ty() {
        assert!(check(&good().replace("float", "int")).issues > 0);
    }
    #[test]
    fn address() {
        assert_eq!(
            check(&good().replace("PLC01.DB10.DBD4", "plc01.db10.dbd0")).issues,
            2
        );
    }
    #[test]
    fn target() {
        assert_eq!(check(&good().replace("GUN_B", "gun_a")).issues, 2);
    }
    #[test]
    fn invalid() {
        for x in ["", HEADER, "xx", "abc,\n,abc"] {
            assert!(check(x).issues > 0)
        }
    }
    #[test]
    fn swap() {
        let s = good();
        let t = s
            .replace("GUN_A", "TMP")
            .replace("GUN_B", "GUN_A")
            .replace("TMP", "GUN_B");
        assert_eq!(check(&t).issues, 0);
        assert_eq!(diff(&check(&s).points, &check(&t).points, |_| {}), 2);
    }
    #[test]
    fn caps() {
        let x = good();
        let y = x.to_string().replace("PLC01", "plc01");
        assert_eq!(diff(&check(&x).points, &check(&y).points, |_| {}), 0);
    }
    #[test]
    fn add_remove() {
        let x = good();
        let y = x.replace("GUN_A", "GUN_C");
        assert_eq!(diff(&check(&x).points, &check(&y).points, |_| {}), 2);
    }
    #[test]
    fn bounded() {
        assert!(check(&"a".repeat(500001)).issues > 0);
        assert!(
            check(&format!(
                "{HEADER}\n{}",
                "ST,running,PLC.A,bool,-\n".repeat(5001)
            ))
            .issues
                > 0
        );
    }
    #[test]
    fn too_long() {
        assert!(check(&good().replace("PLC01", &"P".repeat(121))).issues > 0);
    }
}
