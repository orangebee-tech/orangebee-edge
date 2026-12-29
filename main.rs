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

const DEMO: &str = include_str!("example.txt");
include!("mapping.rs");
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
