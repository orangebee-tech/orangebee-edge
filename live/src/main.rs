mod ai;
mod alarm;
mod answer;
mod archive;
mod bus;
mod catalog;
mod cloud;
mod collect;
mod forge;
mod review;
mod wire;
use bus::{Device, R};
use catalog::Channel;
use serde_json::{json, Value};
use std::{
    env, fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tiny_http::{Header, Method, Request, Response, Server};

const HTML: &str = include_str!("../../target/OrangeBee-Live.html");
struct App {
    store: Option<archive::Archive>,
    host: String,
    channels: Mutex<Vec<Arc<Channel>>>,
    model: Arc<Mutex<ai::Model>>,
    installed: bool,
    exiting: AtomicBool,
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
        if req.method() == &Method::Get && req.url() == "/" {
            return respond(req, 200, "text/html; charset=utf-8", HTML.as_bytes());
        }
        if req.method() == &Method::Get && req.url() == "/favicon.ico" {
            return respond(
                req,
                200,
                "image/png",
                include_bytes!("../../console/company.png"),
            );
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
            || !matches!(req.body_length(), Some(1..=32768))
        {
            return denied(req);
        }
        let Ok(v) = serde_json::from_reader::<_, Value>(req.as_reader()) else {
            return denied(req);
        };
        if matches!(
            req.url(),
            "/storage" | "/flush" | "/export-block" | "/verify-block"
        ) {
            let out = match &self.store {
                None => json!({"enabled":false}),
                Some(store) => match req.url() {
                    "/flush" => store.flush(),
                    "/verify-block" => store
                        .verify(v["first"].as_u64().unwrap_or(0))
                        .map_err(|_| "读回失败，请检查接收服务和块序号".into()),
                    "/export-block" => store.export(v["first"].as_u64().unwrap_or(0)),
                    _ => store.status(),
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
                if !list[0].dev.bench {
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
        let Some(channel) = self.channels.lock().unwrap().get(id).cloned() else {
            return denied(req);
        };
        let d = &channel.dev;
        match req.url() {
            "/alarm" => {
                let mut s = channel.state.lock().unwrap();
                let result = s.alarms.command(d, &v);
                s.examine(d);
                drop(s);
                reply(
                    req,
                    match result {
                        Ok(()) => json!({"ok":true}),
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
                    if full {
                        r["history"] = json!(s.samples)
                    }
                    if v["review"] == true {
                        r["review"] = review::review(&s.samples, s.generation, c.dev.interval);
                    }
                    if v["incidents"] == true {
                        r["incidents"] = json!(s.alarms.items)
                    }
                    r["alerts"] = json!(s
                        .alarms
                        .items
                        .iter()
                        .filter(|a| a["restored"].is_null())
                        .count());
                    r["pending"] = json!(s
                        .alarms
                        .items
                        .iter()
                        .filter(|a| a["closed"].is_null())
                        .count());
                    rows.push(r);
                }
                reply(req, json!({"rows":rows,"now":collect::now()}))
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
                reply(req, json!({"rows":rows,"model":self.installed}))
            }
            "/validate" => match catalog::configured(&v["config"]) {
                Ok(_) => reply(req, json!({"ok":true})),
                Err(e) => reply(req, json!({"error":e})),
            },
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
                let mut s = channel.state.lock().unwrap();
                // Browsers serialize a scale of 1.0 as 1. Normalize via the same typed schema.
                if v["generation"].as_u64() != Some(s.generation)
                    || v["profile"]["bench"] != d.bench
                    || !Device::parse(&v["profile"], d.bench)
                        .is_ok_and(|profile| profile.public() == d.public())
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
                        s.set(true);
                        if let Some(t) = &s.worker {
                            t.unpark()
                        } else {
                            s.worker = Some(collect::run(
                                d.clone(),
                                channel.state.clone(),
                                id,
                                self.store.as_ref().map(|s| s.sink.clone()),
                            ))
                        }
                    }
                    "stop" => {
                        s.set(false);
                        if let Some(t) = &s.worker {
                            t.unpark()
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
                    json!({"来源":if d.bench{"本机测试台"}else{"已配置设备"},"协议":if d.wire.is_some(){"TCP 定长帧"}else if d.fc==0{"HTTP JSON"}else{"Modbus TCP"},"路径":d.path,"功能码":d.fc,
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
            "/exit" if v["confirm"] == true => {
                self.exiting.store(true, Ordering::Release);
                for c in self.channels.lock().unwrap().iter() {
                    c.state.lock().unwrap().set(false);
                }

                reply(req, json!({"ok":true}))
            }
            _ => denied(req),
        }
    }
}
fn run() -> R<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let channels = match args.as_slice() {
        [flag] if flag == "--cloud" => return cloud::run().map_err(|e| e.to_string()),
        [] => catalog::benches()?,
        [flag, file] if flag == "--config" => {
            let s = fs::read_to_string(file).map_err(|_| "无法读取设备配置文件")?;
            let v = serde_json::from_str(s.trim_start_matches('\u{feff}'))
                .map_err(|_| "配置需为 UTF-8 JSON")?;
            catalog::configured(&v)?
        }
        _ => return Err("usage: orangebee-live [--cloud | --config approved-device.json]".into()),
    };
    let port = env::var("OB_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(7433);
    let host = format!("127.0.0.1:{port}");
    let server = Arc::new(
        Server::http(&host).map_err(|_| "工作空间端口被占用，请先退出旧实例或修改 OB_PORT")?,
    );
    let base = env::current_exe()
        .map_err(|_| "程序路径不可用")?
        .parent()
        .unwrap()
        .to_path_buf();
    let model = ai::Model::new(base.join("model"));
    let installed = model.installed;
    let model = Arc::new(Mutex::new(model));
    if installed {
        ai::unload_idle(model.clone())
    }

    let store = archive::Archive::start().map_err(|e| format!("本机归档启动失败：{e}"))?;
    println!(
        "OrangeBee Edge  http://{host}/  {}  model={installed}",
        if channels[0].dev.bench {
            "loopback bench"
        } else {
            "device profile"
        }
    );
    let app = Arc::new(App {
        store,
        host,
        channels: Mutex::new(channels.into_iter().map(Arc::new).collect()),
        model,
        installed,
        exiting: AtomicBool::new(false),
    });
    for _ in 0..3 {
        let a = app.clone();
        let s = server.clone();
        thread::spawn(move || {
            while let Ok(req) = s.recv() {
                a.handle(req)
            }
        });
    }
    while !app.exiting.load(Ordering::Relaxed) {
        thread::sleep(Duration::from_millis(350));
        for c in app.channels.lock().unwrap().iter() {
            let mut s = c.state.lock().unwrap();
            if s.health(&c.dev) == "stale" {
                s.examine(&c.dev)
            }
        }
    }
    for c in app.channels.lock().unwrap().iter() {
        c.state.lock().unwrap().set(false);
    }
    if let Some(store) = &app.store {
        store.stop();
    }
    app.model.lock().unwrap().stop();
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
#[cfg(test)]
mod checks;
