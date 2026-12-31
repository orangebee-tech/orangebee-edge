//! Read-only, bounded CLI for larger history windows. Run with --help.
//! This is a separate binary. It never opens live databases or device sockets.
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, IsTerminal, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
type R<T> = Result<T, Box<dyn std::error::Error>>;
const HELP: &str = r#"橙蜂智能 · 按测点导出历史
双击程序可按提示选择本机采集组、测点和最近时段。请先启动橙蜂工作区。
命令行示例
  OrangeBeeHistory.exe --port 7471 --list
  OrangeBeeHistory.exe --port 7471 --project PROJECT --asset ASSET --group GROUP --tag TAG --minutes 60 --out new-folder
  可把 --minutes 60 换成 --from 2026-12-31T08:00:00+08:00 --until 2026-12-31T16:00:00+08:00
  需个人授权时，附加 --user USER 并由本机凭据工具通过标准输入管道传入一行令牌。
  不要将令牌写入命令、日志或批处理文件。只连接本机工作区。
仅导出已提交记录，按帧序号倒序。单次时间范围最多 31 天，超限请缩小范围。
以 manifest.json 标记分页读取完成。历史覆盖和设备读数是否完整需另行核对。
"#;

fn clock_ms() -> R<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}
fn safe_display(s: &str) -> String {
    s.chars().filter(|ch| !ch.is_control()).take(100).collect()
}
fn ask(s: &str) -> R<String> {
    print!("{s}  ");
    io::stdout().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 {
        return Err("没有收到输入".into());
    }
    Ok(line.trim().to_owned())
}
fn parse_time(v: &str) -> R<u64> {
    let date = DateTime::parse_from_rfc3339(v)
        .map_err(|_| "时间须包含时区，如 2026-12-31T08:00:00+08:00")?;
    if date.timestamp_subsec_nanos() % 1_000_000 != 0 {
        return Err("时间精度最多为毫秒".into());
    }
    Ok(date.timestamp_millis().try_into()?)
}
fn iso(v: u64) -> R<String> {
    Ok(DateTime::<Utc>::from_timestamp_millis(v.try_into()?)
        .ok_or("记录时间无效")?
        .to_rfc3339_opts(SecondsFormat::Millis, true))
}
fn num(v: &Value, key: &str) -> R<u64> {
    v[key]
        .as_u64()
        .ok_or_else(|| format!("缺少数字字段 {key}").into())
}
fn text<'a>(v: &'a Value, key: &str) -> R<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少字段 {key}").into())
}
fn rows(v: &Value) -> R<&Vec<Value>> {
    v["rows"].as_array().ok_or_else(|| "未收到记录列表".into())
}
type Args = BTreeMap<String, String>;
fn parse(args: Vec<String>) -> R<Args> {
    let mut opts = Args::new();
    let mut tokens = args.into_iter();
    while let Some(flag) = tokens.next() {
        let val = match flag.as_str() {
            "--list" => "1".to_owned(),
            "--port" | "--project" | "--asset" | "--group" | "--tag" | "--minutes" | "--from"
            | "--until" | "--out" | "--user" => tokens
                .next()
                .filter(|n| !n.is_empty() && !n.starts_with("--"))
                .ok_or("缺少参数值")?,
            _ => return Err("未知参数，请使用 --help".into()),
        };
        if opts.insert(flag, val).is_some() {
            return Err("参数重复".into());
        }
    }
    if opts.contains_key("--list")
        && opts
            .keys()
            .any(|k| !matches!(k.as_str(), "--port" | "--user" | "--list"))
    {
        return Err("列出采集组时不能同时导出，请分两步操作".into());
    }
    Ok(opts)
}
fn arg<'a>(opts: &'a Args, key: &str) -> R<&'a str> {
    opts.get(key)
        .map(String::as_str)
        .ok_or_else(|| format!("请提供 {key}").into())
}
fn range(opts: &Args, end: u64) -> R<(u64, u64)> {
    let (a, b) = match (
        opts.get("--minutes"),
        opts.get("--from"),
        opts.get("--until"),
    ) {
        (Some(n), None, None) => {
            let delta = n.parse::<u64>()?.checked_mul(60_000).ok_or("分钟数超限")?;
            (end.checked_sub(delta).ok_or("起始时间超限")?, end)
        }
        (None, Some(a), Some(b)) => (parse_time(a)?, parse_time(b)?),
        _ => return Err("请指定 --minutes 或一组 --from 与 --until".into()),
    };
    if a >= b || b - a > 31 * 86400000 || b > end {
        return Err("请选取不超过 31 天、已结束且起止顺序正确的时间范围".into());
    }
    Ok((a, b))
}

struct Client {
    base: String,
    api: ureq::Agent,
    session: Option<String>,
}
impl Client {
    fn new(port: u16) -> R<Self> {
        if port < 1024 {
            return Err("请输入合法的工作区端口".into());
        }
        let api = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .proxy(None)
            .max_redirects(0)
            .build()
            .into();
        Ok(Self {
            base: format!("http://127.0.0.1:{port}"),
            api,
            session: None,
        })
    }
    fn post(&self, route: &str, data: Value) -> R<Value> {
        if !matches!(
            route,
            "/edge" | "/snapshot" | "/project/series" | "/access/login" | "/access/logout"
        ) {
            return Err("接口不在只读工具允许范围内".into());
        }
        let mut req = self
            .api
            .post(format!("{}{route}", self.base))
            .header("Content-Type", "application/json")
            .header("X-Edge-Request", "manual")
            .header("Origin", &self.base);
        if let Some(s) = &self.session {
            req = req.header("X-OrangeBee-Session", s.as_str())
        }
        let mut resp = req
            .send(serde_json::to_vec(&data)?.as_slice())
            .map_err(|e| match e {
                ureq::Error::StatusCode(401 | 403) => {
                    "需要个人授权，或会话已失效。请按 --help 说明使用授权管道。"
                }
                _ => "无法读取工作区，请核对本机端口、登录和服务状态。",
            })?;
        if resp.status().as_u16() != 200 {
            return Err("工作区响应异常，已停止".into());
        }
        let bytes = resp
            .body_mut()
            .with_config()
            .limit(8 * 1024 * 1024)
            .read_to_vec()?;
        let doc: Value = serde_json::from_slice(&bytes)?;
        // A valid snapshot includes the device's own latest transport error.
        // Offline data sources must still be selectable for historical review.
        let snapshot =
            route == "/snapshot" && doc["state"].is_string() && doc["device"].is_object();
        if let Some(msg) = doc["error"].as_str().filter(|_| !snapshot) {
            if route.starts_with("/access/") {
                return Err("个人身份验证未通过".into());
            }
            return Err(format!("读取中止。{}", safe_display(msg)).into());
        }
        Ok(doc)
    }
    fn login(&mut self, user: &str) -> R<()> {
        if io::stdin().is_terminal() {
            return Err("令牌仅接受凭据工具的标准输入管道，不能直接键入。".into());
        }
        let mut token = String::new();
        io::stdin().take(256).read_to_string(&mut token)?;
        let v = token.trim();
        if v.len() != 64 || !v.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("输入令牌格式不正确".into());
        }
        let session = self.post("/access/login", json!({"id":user,"token":v}))?;
        self.session = Some(text(&session, "session")?.to_owned());
        Ok(())
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        if self.session.is_some() && self.post("/access/logout", json!({})).is_err() {
            eprintln!("未收到退出回执，请核对个人授权。")
        }
    }
}

fn csv_value(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => {
            let head = s.trim_start_matches(|c: char| {
                c.is_whitespace() || c == '\u{feff}' || c.is_control()
            });
            if head.starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
                || s.starts_with(['\r', '\t', '\n'])
            {
                format!("'{s}")
            } else {
                s.clone()
            }
        }
        _ => v.to_string(),
    }
}
fn write_new(p: &Path) -> R<BufWriter<File>> {
    Ok(BufWriter::new(
        OpenOptions::new().write(true).create_new(true).open(p)?,
    ))
}
fn hash_file(p: &Path) -> R<String> {
    let mut reader = BufReader::new(File::open(p)?);
    let mut sha = Sha256::new();
    let mut block = [0; 65536];
    loop {
        let n = reader.read(&mut block)?;
        if n == 0 {
            break;
        }
        sha.update(&block[..n]);
    }
    Ok(format!("{:x}", sha.finalize()))
}
fn source<'a>(e: &'a Value, project: &str, asset: &str, group: &str) -> R<&'a Value> {
    if text(e, "project_id")? != project || e["storage"]["enabled"] != true {
        return Err("工程不一致，或本机归档未启用".into());
    }
    let mut hits = rows(e)?
        .iter()
        .filter(|row| row["asset_id"] == asset && row["group_id"] == group);
    let row = hits.next().ok_or("设备与采集组不匹配")?;
    if hits.next().is_some() {
        return Err("采集组身份不唯一".into());
    }
    Ok(row)
}
fn unchanged(before: &Value, after: &Value) -> R<()> {
    for k in ["session", "digest", "revision", "project_id"] {
        if before[k].is_null() || before[k] != after[k] {
            return Err("工程内容、服务或会话发生变化。请重新导出。".into());
        }
    }
    Ok(())
}

#[derive(Default)]
struct Cursor {
    mark: Option<u64>,
    floor: u64,
    before: u64,
    scanned: u64,
    pages: u64,
    rows: u64,
    bad: u64,
    interruptions: u64,
    rejected: u64,
    missed: u64,
}
impl Cursor {
    fn step(&mut self, v: &Value, limits: &Value) -> R<bool> {
        for k in ["project", "asset", "tag", "since", "until"] {
            if limits[k].is_null() || limits[k] != v[k] {
                return Err("历史记录范围或来源与请求不一致".into());
            }
        }
        let mark = num(v, "watermark")?;
        let floor = num(v, "floor")?;
        let next = num(v, "before")?;
        let expired = num(v, "expired")?;
        if v["aged_out"] != false || expired != floor || floor > mark {
            return Err("期间发生历史清理，已停止。请缩小范围重新读取。".into());
        }
        if self.mark.is_some() && (self.mark != Some(mark) || self.floor != floor) {
            return Err("归档水位或基准已变化".into());
        }
        let before = if self.mark.is_some() {
            self.before
        } else {
            mark.checked_add(1).ok_or("水位超限")?
        };
        let more = v["more"].as_bool().ok_or("没有分页结束标记")?;
        if next > before || next <= floor || (more && next == before) {
            return Err("分页游标停滞或回退".into());
        }
        let mut last = before;
        let records = rows(v)?;
        if records.len() > 750 || num(v, "scanned")? < records.len() as u64 {
            return Err("分页条数无效".into());
        }
        for row in records {
            let id = num(row, "id")?;
            let t = num(row, "time")?;
            if id >= last
                || id < next
                || id <= floor
                || t < num(limits, "since")?
                || t >= num(limits, "until")?
            {
                return Err("返回了重复、越界或乱序帧".into());
            }
            last = id;
            if row["quality"] != "good" || row["value"].is_null() {
                self.bad += 1
            }
        }
        self.mark = Some(mark);
        self.floor = floor;
        self.before = next;
        self.scanned = self
            .scanned
            .checked_add(num(v, "scanned")?)
            .ok_or("扫描计数超限")?;
        self.rows += records.len() as u64;
        self.pages += 1;
        self.missed = self.missed.max(num(v, "missed")?);
        self.rejected = self.rejected.max(num(v, "rejected")?);
        self.interruptions = self.interruptions.max(num(v, "interruptions")?);
        if self.rows > 5_000_000 || self.pages > 100_000 {
            return Err("超出本次导出上限，请拆分时段".into());
        }
        Ok(more)
    }
}
const FIELDS: [&str; 19] = [
    "id",
    "time",
    "source_ms",
    "received_ms",
    "revision",
    "group",
    "runtime",
    "epoch",
    "seq",
    "profile",
    "period_ms",
    "name",
    "unit",
    "us",
    "raw",
    "value",
    "quality",
    "status",
    "time_utc",
];
fn export(client: &Client, initial: &Value, opts: &Args) -> R<()> {
    let project = arg(opts, "--project")?;
    let asset = arg(opts, "--asset")?;
    let group = arg(opts, "--group")?;
    let tag = arg(opts, "--tag")?;
    let chosen = source(initial, project, asset, group)?;
    let (start, end) = range(opts, num(initial, "now")?)?;
    let path = PathBuf::from(arg(opts, "--out")?);
    let filter = json!({"project":project,"asset":asset,"tag":tag,"since":start,"until":end});
    let mut query = json!({"channel":num(chosen,"channel")?,"fingerprint":text(chosen,"fingerprint")?,
        "tag":tag,"since":start,"until":end,"take":750});
    let begun = Instant::now();
    let mut state = Cursor::default();
    let first = client.post("/project/series", query.clone())?;
    let mut more = state.step(&first, &filter)?;
    // The requested directory must be new. Leave .part files on all failures.
    fs::create_dir(&path).map_err(|_| "不能创建新目录。请检查上级目录、权限或已有同名文件夹。")?;
    let raw = path.join("rows.jsonl.part");
    let flat = path.join("points.csv.part");
    let mut data = write_new(&raw)?;
    let mut table = write_new(&flat)?;
    table.write_all(b"\xef\xbb\xbf")?;
    let mut csv = csv::WriterBuilder::new().from_writer(table);
    csv.write_record(["project", "asset", "tag"].into_iter().chain(FIELDS))?;
    let mut bytes = 0u64;
    let mut page = first;
    loop {
        for row in rows(&page)? {
            let line = serde_json::to_vec(row)?;
            bytes += line.len() as u64 + 1;
            if bytes > 512 * 1024 * 1024 {
                return Err("原始记录超过 512 MiB，请拆分时段".into());
            }
            data.write_all(&line)?;
            data.write_all(b"\n")?;
            let mut record = vec![
                csv_value(&filter["project"]),
                csv_value(&filter["asset"]),
                csv_value(&filter["tag"]),
            ];
            for k in FIELDS {
                record.push(if k == "time_utc" {
                    iso(num(row, "time")?)?
                } else {
                    csv_value(&row[k])
                });
            }
            csv.write_record(record)?;
        }
        if !more || state.pages % 64 == 0 {
            eprintln!("已读取 {} 页，{} 条记录", state.pages, state.rows);
            let now = client.post("/edge", json!({}))?;
            unchanged(initial, &now)?;
            let current = source(&now, project, asset, group)?;
            if current["fingerprint"] != chosen["fingerprint"]
                || now["storage"]["cursor"]["expired"].as_u64() != Some(state.floor)
                || num(&now["storage"]["cursor"], "last")? < state.mark.ok_or("缺少历史水位")?
            {
                return Err("记录范围发生变化，请重新读取。".into());
            }
        }
        if !more {
            break;
        }
        query["watermark"] = json!(state.mark);
        query["before"] = json!(state.before);
        query["floor"] = json!(state.floor);
        page = client.post("/project/series", query.clone())?;
        more = state.step(&page, &filter)?;
    }
    data.flush()?;
    data.get_ref().sync_all()?;
    drop(data);
    csv.flush()?;
    let mut table = csv.into_inner()?;
    table.flush()?;
    table.get_ref().sync_all()?;
    drop(table);
    let meta = json!({
        "schema":"orangebee.history-export/v1","pages_complete":true,"coverage_certified":false,
        "scope":"committed_archive_only","order":"frame_id_desc","filter":filter,"group_at_export":group,
        "query_clock":"edge_frame_ms_utc","since_inclusive":iso(start)?,"until_exclusive":iso(end)?,
        "project_digest":initial["digest"],"project_revision":initial["revision"],"demo":initial["demo"],
        "watermark":state.mark,"expired_at_start":state.floor,"pages":state.pages,"scanned":state.scanned,
        "rows":state.rows,"non_good_or_null":state.bad,"archive_counters_not_interval_counts":{
          "missed":state.missed,"rejected":state.rejected,"interruptions":state.interruptions},
        "sha256":{"points.csv":hash_file(&flat)?,"rows.jsonl":hash_file(&raw)?},
        "elapsed_ms":begun.elapsed().as_millis(),"created_ms":clock_ms()?,
        "note":"分页结束并不证明整个时间段无缺口。未提交数据不在本次范围内。全局漏存、拒收和异常退出不可相加。CSV 对可能被解释为公式的文本加单引号，原值见 JSONL。"
    });
    let marker = path.join("manifest.json.part");
    let mut f = write_new(&marker)?;
    serde_json::to_writer_pretty(&mut f, &meta)?;
    f.flush()?;
    f.get_ref().sync_all()?;
    drop(f);
    fs::rename(raw, path.join("rows.jsonl"))?;
    fs::rename(flat, path.join("points.csv"))?;
    fs::rename(marker, path.join("manifest.json"))?;
    println!(
        "分页读取结束，共 {} 条，其中质量非 good 或空值 {} 条。",
        state.rows, state.bad
    );
    println!(
        "目录 {}。请核对 manifest.json 的时间范围、已清理帧数和异常计数。",
        path.display()
    );
    Ok(())
}

fn pick(n: usize, title: &str) -> R<usize> {
    if n == 0 {
        return Err("当前没有可选项".into());
    }
    let i = ask(title)?.parse::<usize>()?;
    if i == 0 || i > n {
        return Err("序号超出范围".into());
    }
    Ok(i - 1)
}
fn run(interactive: bool, args: Vec<String>) -> R<()> {
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        print!("{HELP}");
        return Ok(());
    }
    let mut opts = parse(args)?;
    if interactive {
        println!("橙蜂智能 · 导出已提交的测点历史\n仅访问本机。不会启动采集、修改工程或写入设备。");
        let p = ask("工作区端口，演示 7471，现场 7472。回车使用 7471")?;
        opts.insert(
            "--port".into(),
            if p.is_empty() { "7471".to_owned() } else { p },
        );
    }
    let mut client = Client::new(arg(&opts, "--port")?.parse()?)?;
    if let Some(user) = opts.get("--user") {
        client.login(user)?
    }
    let state = client.post("/edge", json!({}))?;
    let project = text(&state, "project_id")?;
    let groups = rows(&state)?;
    if interactive || opts.contains_key("--list") {
        println!(
            "{}   工程 {}   版本 {}",
            if state["demo"] == true {
                "本机演示"
            } else {
                "工作区"
            },
            safe_display(project),
            num(&state, "revision")?
        );
        for (i, row) in groups.iter().enumerate() {
            println!(
                "{:>3}   {} / {}    {}    {} 个点",
                i + 1,
                safe_display(text(row, "asset_id")?),
                safe_display(text(row, "group_id")?),
                safe_display(text(row, "name")?),
                num(row, "points")?
            );
        }
        if !interactive {
            return Ok(());
        }
        let row = &groups[pick(groups.len(), "请选择采集组序号")?];
        let snapshot = client.post(
            "/snapshot",
            json!({"channel":num(row,"channel")?,"after":u64::MAX}),
        )?;
        let device = &snapshot["device"];
        if device["project_id"] != state["project_id"]
            || device["asset_id"] != row["asset_id"]
            || device["group_id"] != row["group_id"]
        {
            return Err("设备标识与工程不一致，请重新打开。".into());
        }
        let points = device["points"].as_array().ok_or("无法读取测点信息")?;
        for (i, p) in points.iter().enumerate() {
            println!(
                "{:>3}   {}    {}  {}",
                i + 1,
                safe_display(text(p, "id")?),
                safe_display(text(p, "name")?),
                safe_display(p["unit"].as_str().unwrap_or(""))
            );
        }
        let point = &points[pick(points.len(), "请选择测点序号")?];
        let minutes = ask("读取最近多少分钟，回车使用 60 分钟")?;
        let out = format!("OrangeBee-History-{}", clock_ms()?);
        opts.insert("--project".into(), project.into());
        opts.insert("--asset".into(), text(row, "asset_id")?.into());
        opts.insert("--group".into(), text(row, "group_id")?.into());
        opts.insert("--tag".into(), text(point, "id")?.into());
        opts.insert(
            "--minutes".into(),
            if minutes.is_empty() {
                "60".to_owned()
            } else {
                minutes
            },
        );
        opts.insert("--out".into(), out.clone());
        println!("文件将保存到 {}", env::current_dir()?.join(&out).display());
        if !ask("请确认此处可保存数据。输入 Y 开始，其他键取消。")?.eq_ignore_ascii_case("y")
        {
            println!("已取消");
            return Ok(());
        }
    }
    let initial = client.post("/edge", json!({}))?;
    unchanged(&state, &initial)?;
    export(&client, &initial, &opts)
}
fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    let interactive = args.is_empty();
    let result = run(interactive, args);
    if let Err(e) = &result {
        eprintln!("未完成。{e}\n没有 manifest.json 的导出目录不可用于交付。")
    }
    if interactive {
        let _ = ask("按回车退出");
    }
    if result.is_err() {
        std::process::exit(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_zone_and_nonempty_window() {
        let t = parse_time("2026-12-31T08:00:00+08:00").unwrap();
        assert_eq!(t, parse_time("2026-12-31T00:00:00Z").unwrap());
        assert!(parse_time("2026-12-31T08:00:00").is_err());
        assert!(parse_time("2026-12-31T08:00:00.00001Z").is_err());
        for size in ["0", "-1", "44641", "99999999999999999"] {
            let opts = Args::from([("--minutes".into(), size.into())]);
            assert!(range(&opts, t).is_err());
        }
        assert_eq!(
            range(&Args::from([("--minutes".into(), "60".into())]), t).unwrap(),
            (t - 3600000, t)
        );
    }
    #[test]
    fn spreadsheet_text_is_inert_and_missing_stays_blank() {
        for s in ["=1", " @x", "\r+1", "-1", "＠试验", "\u{feff}=x"] {
            assert_eq!(csv_value(&json!(s)), format!("'{s}"))
        }
        assert_eq!(csv_value(&json!(-1.0)), "-1.0");
        assert_eq!(csv_value(&Value::Null), "");
    }
    fn sample() -> Value {
        json!({"project":"p","asset":"a","tag":"t","since":1,"until":10,"watermark":8,"floor":1,"before":5,
        "expired":1,"aged_out":false,"more":true,"scanned":4,"rejected":0,"missed":0,"interruptions":0,
        "rows":[{"id":7,"time":9,"quality":"good","value":2},{"id":5,"time":3,"quality":"offline","value":null}]})
    }
    #[test]
    fn reverse_paging_has_exact_bounds() {
        let v = sample();
        let mut c = Cursor::default();
        assert!(c.step(&v, &v).unwrap());
        assert_eq!((c.rows, c.bad), (2, 1));
        let mut next = v.clone();
        next["more"] = json!(false);
        next["rows"] = json!([]);
        next["before"] = json!(2);
        assert!(!c.step(&next, &v).unwrap());
        let mut no = sample();
        no["watermark"] = json!(0);
        no["floor"] = json!(0);
        no["expired"] = json!(0);
        no["more"] = json!(false);
        no["before"] = json!(1);
        no["rows"] = json!([]);
        assert!(!Cursor::default().step(&no, &v).unwrap());
    }
    #[test]
    fn integrity_mismatch_never_certifies_a_page() {
        let p = sample();
        for (k, v) in [
            ("asset", json!("other")),
            ("expired", json!(2)),
            ("aged_out", json!(true)),
            ("before", json!(9)),
            ("rows", json!([{"id":6,"time":10}])),
            ("rows", json!([{"id":7,"time":4},{"id":7,"time":3}])),
        ] {
            let mut bad = p.clone();
            bad[k] = v;
            assert!(Cursor::default().step(&bad, &p).is_err());
        }
        let mut c = Cursor::default();
        c.step(&p, &p).unwrap();
        assert!(c.step(&p, &p).is_err());
        let mut q = p.clone();
        q["watermark"] = json!(12);
        assert!(c.step(&q, &p).is_err());
    }
}
