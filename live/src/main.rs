mod access;
mod acquire;
mod ai;
mod alarm;
mod answer;
mod archive;
mod backup;
mod brief;
mod bus;
mod capacity;
mod catalog;
mod chat;
mod cloud;
mod collect;
mod delivery;
mod evidence;
mod field;
mod forge;
mod industrial;
mod lab;
mod market;
mod mqtt;
mod national;
mod national_wire;
mod ops;
mod pi;
mod proposal;
mod protocol_file;
mod protocol_test;
mod recent;
mod review;
mod shift;
mod sl651;
mod sl651_wire;
mod table;
mod ua;
mod web_source;
mod wire;
use bus::R;
use catalog::Channel;
use serde_json::{json, Value};
use std::{
    env,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tiny_http::{Header, Method, Request, Response, Server};

const HTML: &str = include_str!("../../target/OrangeBee-Live.html");
const ASSISTANT: &str = include_str!("../../target/OrangeBee-Bot.html");

// Both scripts are immutable, built-in resources. Never expose an account
// bootstrap or read code from a workspace file or the caller's request.
fn screen_script(document: &'static str) -> Option<&'static str> {
    let (_, body) = document.split_once("<script>/* ORANGEBEE_SCREEN */")?;
    body.split_once("</script>").map(|(script, _)| script)
}
struct App {
    access: Option<Arc<access::Access>>,
    dialog: chat::Gateway,
    inbox: Mutex<Result<brief::Briefs, String>>,
    store: Option<archive::Archive>,
    host: String,
    channels: Mutex<Vec<Arc<Channel>>>,
    model: Arc<Mutex<ai::Model>>,
    installed: bool,
    exiting: AtomicBool,
    reloading: AtomicBool,
    gate: Mutex<()>,
    site: Option<ops::Site>,
}
fn respond(req: Request, code: u16, ctype: &str, payload: &[u8]) {
    let mut res = Response::from_data(payload).with_status_code(code);
    for (k, v) in [
        ("Content-Type", ctype),
        ("Cache-Control", "no-store"),
        ("X-Frame-Options", "DENY"),
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"),
    ] {
        res.add_header(Header::from_bytes(k, v).unwrap())
    }
    let _ = req.respond(res);
}
fn header<'a>(req: &'a Request, name: &'static str) -> &'a str {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
        .unwrap_or("")
}
fn reply(req: Request, v: Value) {
    respond(
        req,
        200,
        "application/json; charset=utf-8",
        v.to_string().as_bytes(),
    )
}
impl App {
    fn handle(self: &Arc<Self>, mut req: Request) {
        let denied = |r| respond(r, 403, "text/plain", b"Local workspace only");
        if header(&req, "Host") != self.host {
            return denied(req);
        }
        if req.method() == &Method::Get {
            let screen = match req.url() {
                "/ui/workbench.js" => screen_script(HTML),
                "/ui/assistant.js" => screen_script(ASSISTANT),
                _ => None,
            };
            if let Some(script) = screen {
                return respond(
                    req,
                    200,
                    "text/javascript; charset=utf-8",
                    script.as_bytes(),
                );
            }
        }
        if req.method() == &Method::Get && matches!(req.url(), "/" | "/bot") {
            let html = if req.url() == "/" { HTML } else { ASSISTANT };
            if self.access.is_some() {
                let locked = html.replacen(
                    "</head>",
                    concat!("<script>", include_str!("../access.js"), "</script></head>"),
                    1,
                );
                return respond(req, 200, "text/html; charset=utf-8", locked.as_bytes());
            }
            return respond(req, 200, "text/html; charset=utf-8", html.as_bytes());
        }
        if req.method() == &Method::Get && req.url() == "/signin" && self.access.is_some() {
            return respond(
                req,
                200,
                "text/html; charset=utf-8",
                include_bytes!("../../target/OrangeBee-SignIn.html"),
            );
        }
        if req.method() == &Method::Get && req.url() == "/favicon.ico" {
            return respond(
                req,
                200,
                "image/png",
                include_bytes!("../../console/company.png"),
            );
        }
        if req.method() == &Method::Get {
            let index = req.url() == "/market-index.json";
            let compressed: Option<&[u8]> = match req.url() {
                "/market-index.json" => Some(include_bytes!("../../target/market-index.json.gz")),
                "/pdf.min.mjs" => Some(include_bytes!("../../target/pdf.min.mjs.gz")),
                "/pdf.worker.min.mjs" => Some(include_bytes!("../../target/pdf.worker.min.mjs.gz")),
                _ => None,
            };
            if let Some(data) = compressed {
                let mut res = Response::from_data(data);
                for (k, v) in [
                    ("Content-Type", if index { "application/json; charset=utf-8" }
                        else { "text/javascript; charset=utf-8" }),
                    ("Content-Encoding", "gzip"),
                    ("Cache-Control", "no-store"),
                    (
                        "Content-Security-Policy",
                        "default-src 'none'; script-src 'self'; connect-src 'none'",
                    ),
                    ("Cross-Origin-Resource-Policy", "same-origin"),
                    ("X-Content-Type-Options", "nosniff"),
                ] {
                    res.add_header(Header::from_bytes(k, v).unwrap())
                }
                let _ = req.respond(res);
                return;
            }
        }
        if req.method() == &Method::Get && req.url() == "/scene.js" {
            return respond(
                req,
                200,
                "text/javascript; charset=utf-8",
                concat!(
                    include_str!("../three.min.js"),
                    "\n;",
                    include_str!("../scene.js")
                )
                .as_bytes(),
            );
        }
        if req.method() != &Method::Post
            || header(&req, "Origin") != format!("http://{}", self.host)
            || header(&req, "X-Edge-Request") != "manual"
            || header(&req, "Content-Type") != "application/json"
            || !req.body_length().is_some_and(|size| {
                size > 0
                    && size
                        <= match req.url() {
                            "/project/protocol-file"
                            | "/project/propose"
                            | "/project/import"
                            | "/project/preview"
                            | "/project/deploy"
                            | "/validate" => 10 * 1024 * 1024,
                            "/project/protocol-test" | "/forge" | "/install" => 256 * 1024,
                            "/project/control" | "/control" => 131072,
                            _ => 32768,
                        }
            })
        {
            return denied(req);
        }
        let Ok(mut v) = serde_json::from_reader::<_, Value>(req.as_reader()) else {
            return denied(req);
        };
        if !v.is_object() {
            return denied(req);
        }
        v.as_object_mut().unwrap().remove("_actor");
        if let Some(auth) = &self.access {
            if req.url() == "/access/login" {
                let answer = auth.login(&v);
                if let (Some(site), Ok(info)) = (&self.site, &answer) {
                    let _ = site.access_event(
                        "login",
                        info["user"]["id"].as_str().unwrap_or(""),
                        "/access/login",
                        None,
                    );
                }
                return reply(req, answer.unwrap_or_else(|e| json!({"error":e})));
            }
            let session = header(&req, "X-OrangeBee-Session");
            let Some(actor) = auth.identify(session) else {
                return respond(
                    req,
                    401,
                    "application/json; charset=utf-8",
                    br#"{"error":"login_required"}"#,
                );
            };
            if req.url() == "/access/logout" {
                auth.logout(session);
                return reply(req, json!({"ok":true}));
            }
            if req.url() == "/access/me" {
                return reply(req, actor.public());
            }
            if let Err(e) = access::authorize(self, req.url(), &actor, &mut v) {
                return reply(req, json!({"error":e}));
            }
        }
        if req.url() == "/edge" || req.url().starts_with("/project/") {
            let out = ops::dispatch(self, req.url(), &v).unwrap_or_else(|e| json!({"error":e}));
            return reply(req, out);
        }
        if req.url() == "/brief" {
            let out = match &mut *self.inbox.lock().unwrap() {
                Ok(inbox) => inbox.dispatch(self, &v),
                Err(reason) => json!({"error":reason}),
            };
            return reply(req, out);
        }
        if req.url() == "/chat-model" {
            return reply(req, self.dialog.configure(&v, self.installed));
        }
        if req.url() == "/chat-stream" || req.url() == "/snapshot-stream" {
            let Some(q) = v["question"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 600)
            else {
                return denied(req);
            };
            if req.url() == "/chat-stream" {
                let _ = chat::stream(req, self, q, &v);
                return;
            }
            let _ = brief::stream(req, self, q);
            return;
        }
        if matches!(
            req.url(),
            "/storage" | "/storage-policy" | "/flush" | "/export-block" | "/verify-block"
        ) {
            let out = match &self.store {
                None => json!({"enabled":false}),
                Some(store) => match req.url() {
                    "/flush" => store.flush(),
                    "/verify-block" => store
                        .verify(v["first"].as_u64().unwrap_or(0))
                        .map_err(|_| "读回失败，请检查接收服务和块序号".into()),
                    "/export-block" => store.export(v["first"].as_u64().unwrap_or(0)),
                    "/storage-policy" => store.save_policy(&v),
                    _ => store.storage_view(),
                }
                .unwrap_or_else(|e| json!({"error":format!("本机归档操作失败：{e}")})),
            };
            return reply(req, out);
        }
        let id = match v.get("channel") {
            None => 0,
            Some(x) => match x.as_u64() {
                Some(n) => n as usize,
                None => return denied(req),
            },
        };
        if req.url() == "/forge" || req.url() == "/install" {
            let out = (|| -> R<Value> {
                let built = forge::generate(&v)?;
                if req.url() == "/forge" {
                    return Ok(built.result);
                }
                let mut profile = v["profile"].clone();
                if let Some(points) = profile["points"].as_array_mut() {
                    for p in points {
                        if let Some(scale) = p["scale"].as_f64() {
                            p["scale"] = json!(scale);
                        }
                    }
                }
                if v["confirmed"] != true || built.result["profile"] != profile {
                    return Err("定义有变化，请重新生成并确认".into());
                }
                let mut list = self.channels.lock().unwrap();
                if !list.first().is_some_and(|c| c.dev.bench) {
                    return Err("请在本机测试台中添加回放设备".into());
                }
                if list.len() >= 24 {
                    return Err("已达 24 个通道，退出测试台重启可清空临时设备".into());
                }
                if list
                    .iter()
                    .any(|c| built.result["profile"]["name"] == c.dev.name)
                {
                    return Err("名称已存在。请更名后重试，或从快速接入中选择已有设备".into());
                }
                let pos = list.len();
                list.push(Arc::new(built.install()?));
                Ok(json!({"channel":pos}))
            })();
            return reply(req, out.unwrap_or_else(|e| json!({"error":e})));
        }
        if req.url() == "/exit" && v["confirm"] == true {
            let _gate = self.gate.lock().unwrap();
            self.exiting.store(true, Ordering::Release);
            ops::stop_all(&self.channels.lock().unwrap());
            return reply(req, json!({"ok":true}));
        }
        if req.url() == "/validate" {
            return reply(
                req,
                match catalog::configured(&v["config"]) {
                    Ok(_) => json!({"ok":true}),
                    Err(e) => json!({"error":e}),
                },
            );
        }
        let Some(channel) = self.channels.lock().unwrap().get(id).cloned() else {
            if id == 0 && matches!(req.url(), "/catalog" | "/fleet" | "/plant") {
                return reply(
                    req,
                    json!({"rows":[],"now":collect::now(),"model":self.installed}),
                );
            }
            return denied(req);
        };
        let d = &channel.dev;
        if let (Some(site), Some(p)) = (&self.site, &d.plan) {
            if matches!(
                req.url(),
                "/shift" | "/control" | "/alarm" | "/alarm-preview"
            ) && (v["session"] != site.session || v["fingerprint"] != p.key)
            {
                return reply(
                    req,
                    json!({"error":"工程会话或信号来源已变化，刷新后请重新核对"}),
                );
            }
        }
        match req.url() {
            "/shift" => {
                let _gate = self.gate.lock().unwrap();
                if self.exiting.load(Ordering::Acquire) {
                    return denied(req);
                }
                let out = shift::change(
                    &mut channel.state.lock().unwrap(),
                    d,
                    &v,
                    self.site.as_ref(),
                );
                reply(req, out.unwrap_or_else(|e| json!({"error":e})))
            }
            "/alarm-preview" => {
                let preview = alarm::preview(d, &channel.state.lock().unwrap(), &v);
                reply(req, preview.unwrap_or_else(|e| json!({"error":e})))
            }
            "/alarm" => {
                let _gate = self.gate.lock().unwrap();
                if self.exiting.load(Ordering::Acquire) {
                    return denied(req);
                }
                let mut s = channel.state.lock().unwrap();
                let result = if v["action"] == "close" && s.health(d) != "online" {
                    Err("需先恢复本通道有效采样，再复核关闭".into())
                } else {
                    s.alarms.command(d, &v)
                };
                s.examine(d);
                let issue = s.alarms.issue;
                let ticket = s.alarms.ticket();
                drop(s);
                let durable = ticket.as_ref().is_some_and(|t| t.wait());
                let issue = issue || ticket.is_some() && !durable;
                reply(
                    req,
                    match result {
                        Ok(()) => json!({"ok":true,"saveIssue":issue,"durable":durable}),
                        Err(e) => json!({"error":e}),
                    },
                )
            }
            "/plant" => {
                let mut rows = vec![];
                let list = self.channels.lock().unwrap().clone();
                for (i, c) in list.iter().enumerate() {
                    let s = c.state.lock().unwrap();
                    let health = s.health(&c.dev);
                    let full = v["history"]
                        .as_array()
                        .is_some_and(|l| l.iter().any(|n| n.as_u64() == Some(i as u64)));
                    let mut r = json!({"channel":i,"name":c.dev.name,"state":health,"running":s.running,"seq":s.seq,"generation":s.generation,"latest":s.samples.back(),"rule":s.alarms.rule});
                    r["asset_id"] = json!(field::asset(&c.dev));
                    r["asset_name"] = json!(field::asset_name(&c.dev));
                    r["group_id"] = json!(c.dev.plan.as_ref().map(|p| &p.group.id));
                    r["suspendedRule"] = s.alarms.suspended.clone();
                    r["alarmStore"] = json!(s.alarms.storage());
                    r["verifiedFrames"] = json!(s.alarms.verified());
                    if v["production"] == true {
                        r["shift"] = s
                            .shift
                            .as_ref()
                            .map_or(Value::Null, |plan| plan.report(&s, &c.dev));
                    }
                    if full {
                        r["history"] = json!(s.samples.since(0))
                    }
                    if v["review"] == true {
                        r["review"] =
                            review::review(&s.samples.since(0), s.generation, c.dev.interval);
                    }
                    if v["incidents"] == true {
                        r["incidents"] = json!(s.alarms.items)
                    }
                    r["alerts"] = json!(s
                        .alarms
                        .items
                        .iter()
                        .filter(|a| a["restored"].is_null() && a["retired"].is_null())
                        .count());
                    r["pending"] = json!(s
                        .alarms
                        .items
                        .iter()
                        .filter(|a| a["closed"].is_null())
                        .count());
                    rows.push(r);
                }
                reply(
                    req,
                    json!({"rows":rows,"now":collect::now(),"demo":self.site.as_ref().is_some_and(|s|s.demo),"session":self.site.as_ref().map(|s|&s.session),"digest":self.site.as_ref().map(|s|&s.digest)}),
                )
            }
            "/catalog" | "/fleet" => {
                let full = req.url() == "/catalog";
                let mut rows = vec![];
                for (i, c) in self.channels.lock().unwrap().iter().enumerate() {
                    let s = c.state.lock().unwrap();
                    let mut row = json!({"channel":i,"state":s.health(&c.dev),"running":s.running,"generation":s.generation,"seq":s.seq});
                    drop(s);
                    if full {
                        row["meta"] = c.info.clone();
                        row["device"] = c.dev.public();
                    }
                    rows.push(row)
                }
                reply(
                    req,
                    json!({"rows":rows,"model":self.installed,"demo":self.site.as_ref().is_some_and(|s|s.demo),"session":self.site.as_ref().map(|s|&s.session),"digest":self.site.as_ref().map(|s|&s.digest)}),
                )
            }
            "/snapshot" => {
                let after = v["after"].as_u64().unwrap_or(0);
                let s = channel.state.lock().unwrap();
                let mut snap = s.snapshot(d, after);
                drop(s);
                snap["channel"] = json!(id);
                snap["device"] = d.public();
                snap["model"] = json!(self.installed);
                reply(req, snap);
            }
            "/control" => {
                let _gate = self.gate.lock().unwrap();
                if let Some(site) = &self.site {
                    if v.get("members").is_some() {
                        return denied(req);
                    }
                    match site.replay("/control", &v, self.access.is_some()) {
                        Ok(Some(receipt)) => return reply(req, receipt),
                        Err(e) => return reply(req, json!({"error":e})),
                        _ => (),
                    }
                }
                let mut s = channel.state.lock().unwrap();
                // Browsers serialize a scale of 1.0 as 1. Normalize via the same typed schema.
                if v["generation"].as_u64() != Some(s.generation)
                    || !field::matches_profile(d, &v["profile"])
                {
                    drop(s);
                    return reply(req, json!({"error":"配置或会话已变化，请刷新页面重新确认"}));
                }
                if self.exiting.load(Ordering::Acquire) {
                    drop(s);
                    return denied(req);
                }
                match v["action"].as_str().unwrap_or("") {
                    "start" if v["confirmed"] == true => {
                        if let Some(site) = &self.site {
                            if let Err(e) = site.set(
                                std::slice::from_ref(&channel),
                                true,
                                v["resume"] == true,
                                &v,
                            ) {
                                drop(s);
                                return reply(req, json!({"error":e}));
                            }
                        }
                        ops::enable(self, &channel, id, &mut s, true);
                    }
                    "stop" => {
                        ops::enable(self, &channel, id, &mut s, false);
                        if let Some(site) = &self.site {
                            if site
                                .set(std::slice::from_ref(&channel), false, false, &v)
                                .is_err()
                            {
                                drop(s);
                                return reply(
                                    req,
                                    json!({"error":"已停采，撤销自启写入失败，请修复存储并再次停止"}),
                                );
                            }
                        }
                    }
                    "disconnect" | "invalid" | "restore" if d.bench => {
                        let (flag, event) = match v["action"].as_str().unwrap() {
                            "disconnect" => (1, "测试台将断开连接"),
                            "invalid" if matches!(d.fc, 1 | 2) || d.wire.is_some() => {
                                drop(s);
                                return denied(req);
                            }
                            "invalid" => (2, "测试台将返回一个无效点"),
                            _ => (0, "已恢复测试台，等待新响应"),
                        };
                        s.fault.store(flag, Ordering::Relaxed);
                        s.event(event);
                    }
                    _ => {
                        drop(s);
                        return denied(req);
                    }
                }
                drop(s);
                reply(req, json!({"ok":true}))
            }
            "/ask" | "/design" => {
                let design = req.url() == "/design";
                let Some(q) = v["question"]
                    .as_str()
                    .map(str::trim)
                    .filter(|q| !q.is_empty() && q.chars().count() <= 600)
                else {
                    return denied(req);
                };
                let question = q.to_owned();
                let live = !design && v.get("live").is_some();
                let evidence = if live {
                    let s = channel.state.lock().unwrap();
                    let snap = s.snapshot(d, u64::MAX);
                    if v["live"]["generation"] != snap["generation"]
                        || v["live"]["state"] != snap["state"]
                    {
                        drop(s);
                        return reply(req, json!({"error":"采集状态已变化，请重新提问"}));
                    }
                    let active = matches!(s.status.as_str(), "online" | "partial")
                        && snap["state"] != "stale";
                    let selected = v["live"]["index"].as_u64().unwrap_or(0) as usize;
                    let data: Vec<_> = (0..d.points.len()).filter(|&i|i==selected)
                        .chain((0..d.points.len()).filter(|&i|i!=selected))
                        .map(|i| {
                            let p=&d.points[i];
                            let val = if active {
                                snap["latest"]["values"][i].clone()
                            } else {
                                Value::Null
                            };
                            json!({"信号":p.name,"当前值":val,"布尔":p.kind=="bool","单位":p.unit,"零基偏移":p.offset,"字段":p.key})
                        })
                        .collect();
                    json!({"来源":if d.bench{"本机测试台"}else{"已配置设备"},"协议":field::protocol(d),"路径":d.path,"功能码":d.fc,
                    "站号":d.station,"起始":d.start,"末尾":d.start as u32+d.count as u32-1,"数量":d.count,
                    "状态":snap["state"],"通信错误":s.error,"采样周期毫秒":d.interval,"测点":data,"帧号":snap["seq"]})
                } else {
                    v
                };
                if live && !self.installed {
                    let (kind, text) = answer::ground(&question, "OTHER", &evidence);
                    return reply(
                        req,
                        json!({"model":"Rust 本地规则","intent":kind,"text":text,"ms":0,"frame":evidence["帧号"]}),
                    );
                }
                let model = self.model.clone();
                thread::spawn(move || {
                    let Ok(mut m) = model.try_lock() else {
                        return reply(req, json!({"error":"模型忙，请稍后重试"}));
                    };
                    let mut answer = m
                        .ask(&question, &evidence, live, design)
                        .unwrap_or_else(|msg| json!({"error":msg}));
                    answer["frame"] = evidence["帧号"].clone();
                    drop(m);
                    reply(req, answer)
                });
            }
            _ => denied(req),
        }
    }
}
fn run() -> R<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if let [cmd, from, to] = args.as_slice() {
        if cmd == "--provision" {
            return access::provision(std::path::Path::new(from), std::path::Path::new(to));
        }
        if cmd == "--backup" || cmd == "--restore" {
            return backup::copy(
                std::path::Path::new(from),
                std::path::Path::new(to),
                cmd == "--restore",
            )
            .map_err(|e| e.to_string());
        }
    }
    let _workspace_lock = if let [mode, dir] = args.as_slice() {
        if mode == "--site" || mode == "--lab" {
            Some(backup::lock(std::path::Path::new(dir)).map_err(|e| e.to_string())?)
        } else {
            None
        }
    } else {
        None
    };
    if args == ["--cloud"] {
        return cloud::run().map_err(|e| e.to_string());
    }
    if args.first().is_some_and(|a| a == "--lab") {
        let directory = args.get(1).ok_or("请指定本机模拟工程目录")?;
        lab::start(std::path::Path::new(directory))?;
    }
    let port = env::var("OB_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(7433);
    let host = format!("127.0.0.1:{port}");
    let server = Arc::new(
        Server::http(&host).map_err(|_| "工作空间端口被占用，请先退出旧实例或修改 OB_PORT")?,
    );
    let access = access::Access::open(&args)?.map(Arc::new);
    loop {
        if !serve(&args, &host, &server, access.clone())? {
            break;
        }
    }
    Ok(())
}
fn serve(
    args: &[String],
    host: &str,
    server: &Arc<Server>,
    access: Option<Arc<access::Access>>,
) -> R<bool> {
    let (site, channels) = ops::load(args, access.as_deref())?;
    let bench = site.is_none();
    let base = env::current_exe()
        .map_err(|_| "程序路径不可用")?
        .parent()
        .unwrap()
        .to_path_buf();
    let model = ai::Model::new(
        env::var_os("OB_MODEL_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| base.join("model")),
    );
    let installed = model.installed;
    let model = Arc::new(Mutex::new(model));
    if installed {
        ai::unload_idle(model.clone())
    }

    let store = archive::Archive::start().map_err(|e| format!("本机归档启动失败：{e}"))?;
    if let Some(s) = &site {
        s.restore_shifts(&channels)?
    }
    let mut alarm_writer =
        alarm::attach(&channels).map_err(|e| format!("报警记录加载失败：{e}"))?;
    println!(
        "OrangeBee Edge  http://{host}/  {}  model={installed}",
        if bench {
            "loopback bench"
        } else {
            "device profile"
        }
    );
    let app = Arc::new(App {
        access,
        dialog: chat::Gateway::new(bench),
        inbox: Mutex::new(if channels.is_empty() {
            Err("请先部署设备工程".into())
        } else {
            brief::Briefs::open(&channels)
        }),
        store,
        site,
        gate: Mutex::new(()),
        reloading: AtomicBool::new(false),
        host: host.to_owned(),
        channels: Mutex::new(channels.into_iter().map(Arc::new).collect()),
        model,
        installed,
        exiting: AtomicBool::new(false),
    });
    let jobs = acquire::Jobs::prepare(
        &app.channels.lock().unwrap(),
        app.store.as_ref().map(|s| s.sink.clone()),
    )?;
    ops::resume(&app)?;
    let notifier = Arc::clone(&app);
    let notify = thread::spawn(move || {
        while !notifier.exiting.load(Ordering::Relaxed) {
            if let Ok(inbox) = &mut *notifier.inbox.lock().unwrap() {
                inbox.tick(&notifier, collect::now());
            }
            thread::park_timeout(Duration::from_secs(5));
        }
    });
    let mut workers = vec![];
    for _ in 0..4 {
        let a = app.clone();
        let s = server.clone();
        workers.push(thread::spawn(move || {
            while !a.exiting.load(Ordering::Acquire) {
                match s.recv_timeout(Duration::from_millis(120)) {
                    Ok(Some(req)) => a.handle(req),
                    Ok(None) => (),
                    Err(_) => break,
                }
            }
        }));
    }
    while !app.exiting.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(350));
        ops::checkpoint_shifts(&app);
        for c in app.channels.lock().unwrap().iter() {
            let mut s = c.state.lock().unwrap();
            if s.health(&c.dev) == "stale" {
                s.examine(&c.dev)
            }
            if s.alarms.issue {
                s.alarms.flush()
            }
        }
    }
    ops::stop_all(&app.channels.lock().unwrap());
    drop(jobs);
    notify.thread().unpark();
    let _ = notify.join();
    for t in workers {
        let _ = t.join();
    }
    ops::checkpoint_shifts(&app);
    if let Some(store) = &app.store {
        store.stop();
    }
    app.model.lock().unwrap().stop();
    if alarm_writer.as_mut().is_some_and(|w| !w.finish()) {
        return Err("报警仍有未提交的变更，请核对本机存储".into());
    }
    Ok(app.reloading.load(Ordering::Acquire))
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
#[cfg(test)]
mod checks;
