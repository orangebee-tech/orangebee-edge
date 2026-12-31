//! Server-side, read-only dialogue. The GLM credential never enters the prompt or a snapshot.
use crate::{
    brief::{self, Block},
    collect, App,
};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, RecvTimeoutError},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tiny_http::Request;

const ENDPOINT: &str = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
const GLM: &str = "glm-5.3";
const LOCAL: &str = "qwen3-local";
type ResultT<T> = Result<T, &'static str>;

#[derive(Clone)]
enum Provider {
    Off,
    Local,
    Glm(Arc<str>),
}
impl Provider {
    fn id(&self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Local => LOCAL,
            Self::Glm(_) => GLM,
        }
    }
}
pub struct Gateway {
    provider: Mutex<Provider>,
    bench: bool,
    busy: Arc<AtomicBool>,
}
impl Gateway {
    pub fn new(bench: bool) -> Self {
        Self {
            provider: Mutex::new(Provider::Off),
            bench,
            busy: Arc::new(AtomicBool::new(false)),
        }
    }
    pub fn configure(&self, v: &Value, installed: bool) -> Value {
        let mut selected = self.provider.lock().unwrap();
        match v["action"].as_str() {
            Some("status") => {}
            Some("off") => *selected = Provider::Off,
            Some("local") if installed => *selected = Provider::Local,
            Some("glm") if self.bench => {
                let key = v["key"].as_str().unwrap_or("").trim();
                if !(20..=512).contains(&key.len())
                    || !key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                {
                    return json!({"error":"请填写有效的智谱 API Key。"});
                }
                *selected = Provider::Glm(Arc::from(key));
            }
            _ => return json!({"error":"模型不可用。请核对本机模型包或工作区类型。"}),
        }
        json!({"model":selected.id(),"local":installed,"bench":self.bench})
    }
}

struct Permit(Arc<AtomicBool>);
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release)
    }
}

// Whitelist fields. No point values, IP addresses, free-text operator names,
// shift labels, notes, event bodies or other engineering configuration.
fn context(blocks: &[Block]) -> Value {
    let mut out = json!({});
    for b in blocks {
        let d = &b.data;
        out[&b.kind] = match b.kind.as_str() {
            "Fleet" => json!({"total":d["total"],"active":d["active"],"healthy":d["good"]}),
            "Progress" => Value::Array(
                d["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(12)
                    .enumerate()
                    .map(|(i, r)| {
                        json!({"planNo":i+1,"actual":r["actual"],"dueNow":r["target"],
                    "shiftTarget":r["shiftTarget"],"behindNow":r["gap"],"unit":r["unit"]})
                    })
                    .collect(),
            ),
            "Incidents" => {
                json!({"open":d["total"],"items":d["rows"].as_array().into_iter().flatten().take(6).map(|r|
                json!({"type":r["kind"],"status":r["status"],"assigned":r["owner"]!="待接手"})).collect::<Vec<_>>()})
            }
            "Replay" => {
                json!({"sampled":d["sampled"],"issues":d["issues"],"recent":d["rows"].as_array().into_iter().flatten().take(3).map(|r|json!({
                "from":r["from"]["epoch"],"to":r["to"]["epoch"],"intervalMs":r["interval"]
            })).collect::<Vec<_>>()})
            }
            _ => continue,
        };
    }
    out
}
// The small offline model writes the explanation. Panel values come only from
// the same authorised, immutable snapshot used to assemble its context.
fn local_panels(q: &str) -> Vec<&'static str> {
    let mentions = |words: &[&str]| words.iter().any(|word| q.contains(word));
    let daily = mentions(&["简报", "交班", "总览", "概览"]);
    let replay = mentions(&["复盘", "重新采集", "重连", "切换记录", "重启"]);
    let mut ids = Vec::with_capacity(3);
    if replay {
        ids.push("Replay");
    }
    if daily
        || mentions(&[
            "报警",
            "告警",
            "未结",
            "谁在处理",
            "谁接手",
            "未接手",
            "待关闭",
        ])
    {
        ids.push("Incidents");
    }
    if daily
        || mentions(&[
            "进度",
            "完成率",
            "产量",
            "当班计划",
            "下线",
            "同期",
            "当班目标",
        ])
    {
        ids.push("Progress");
    }
    if daily
        || mentions(&[
            "设备", "在线", "读数", "信号", "断线", "通信", "采集", "掉线", "测点",
        ])
    {
        ids.push("Fleet");
    }
    ids.truncate(3);
    ids
}

fn local_summary(q: &str, facts: &Value) -> String {
    let panels = local_panels(q);
    let mut notes = Vec::new();
    if panels.is_empty() || (panels.contains(&"Fleet") && !panels.contains(&"Replay")) {
        let fleet = &facts["Fleet"];
        if let (Some(total), Some(active), Some(good)) = (
            fleet["total"].as_u64(),
            fleet["active"].as_u64(),
            fleet["healthy"].as_u64(),
        ) {
            if good <= active && active <= total {
                notes.push(format!(
                "共 {total} 台设备，已启动采集 {active} 台，其中采集正常 {good} 台、待核查 {} 台，未采集 {} 台。",
                active - good, total - active
            ));
                if total == 0 {
                    notes.push("尚未添加设备。".into());
                } else if active == 0 {
                    notes.push(
                    "没有实时读数，当前无法判断设备是否异常。可在设备接入页核对范围后启动采集。"
                        .into(),
                );
                } else {
                    notes.push(
                    "只能判断数据是否需要核查。设备是否故障需要到现场核实，具体的设备名称见记录卡。"
                        .into(),
                );
                }
            }
        }
    }
    if panels.is_empty() || panels.contains(&"Incidents") {
        let alarms = &facts["Incidents"];
        if let Some(open) = alarms["open"].as_u64() {
            notes.push(format!("未结报警 {open} 条。"));
            if open > 0 {
                notes.push(format!(
                    "事件摘录（assigned 表示是否接手，姓名仅在本机卡片显示）{}",
                    alarms["items"]
                ));
            }
        }
    }
    if panels.is_empty() || panels.contains(&"Progress") {
        if let Some(rows) = facts["Progress"].as_array() {
            notes.push(if rows.is_empty() {
                "当前没有当班计划，无法比较计划与实际产量。可在生产看板设置目标。".into()
            } else {
                format!("生产计划（shiftTarget 当班目标，dueNow 当前应完成，actual 已完成，behindNow 同期差额）{}",facts["Progress"])
            })
        }
    }
    if panels.is_empty() || panels.contains(&"Replay") {
        let replay = &facts["Replay"];
        if let Some(n) = replay["sampled"].as_u64() {
            notes.push(if n == 0 {
                "目前没有本轮采集样本，无法判断是否重连。".into()
            } else {
                format!("复盘范围内 {n} 组有样本，记录异常 {} 次，采集轮次变化摘要 {}。未记录切换时不得推断中断或恢复。", replay["issues"],replay["recent"])
            });
        }
    }
    notes.join("\n")
}

fn messages(q: &str, history: &Value, facts: &Value, local: bool, bench: bool) -> Value {
    let mut chat = if local {
        let source = if bench {
            "本机模拟设备"
        } else {
            "本机只读采集"
        };
        vec![json!({"role":"system","content":format!(
          "你是橙蜂智能的工厂助手。数据来源是{source}。先回答用户的问题，再给出一个可核查的下一步，使用一至三句简体中文。只使用本轮记录。未采集不能说明有故障，没有读数时明确说无法判断。不要猜测故障、停机、人员姓名、交付或产量。不能控制设备、签收报警或修改配置。不要输出推理过程、代码或卡片。"
        )})]
    } else {
        vec![json!({"role":"system","content":format!(
            "你是橙蜂智能的工业软件助手。用简洁中文直接回答当前问题。数据范围为{}。只根据本轮摘要陈述生产事实。空值为未知，不虚构停机、产量、订单、库存、交期或负责人。汇报进度时分别列出当班总目标 shiftTarget、截至目前应完成 dueNow 和实际完成 actual。behindNow 仅表示同期欠产，达到同期计划不代表完成当班目标。采集正常只说明数据情况，没有轮次切换记录时不推断发生过中断或恢复。人员姓名仅在本机卡片显示。不能操作设备、修改配置、签收或关闭报警。不要输出思考过程。可以回答通用问题。{}",
            if bench{"本机模拟设备，非生产现场"}else{"本机只读设备"},
            "第一行仅写 [[卡片名]]，可选 Fleet（采集）、Progress（进度）、Incidents（未结报警）、Replay（复盘），最多三个用英文逗号分隔，不需要则写 [[]]。第二行起给用户自然语言正文。禁止生成卡片数据和代码指令。"
        )})]
    };
    if let Some(pairs) = history.as_array() {
        for pair in pairs.iter().rev().take(if local { 1 } else { 3 }).rev() {
            if let (Some(user), Some(assistant)) =
                (pair["user"].as_str(), pair["assistant"].as_str())
            {
                chat.push(json!({"role":"user","content":user.chars().take(if local{120}else{400}).collect::<String>()}));
                chat.push(json!({"role":"assistant","content":assistant.chars().take(if local{180}else{600}).collect::<String>()}));
            }
        }
    }
    let input = if local {
        format!(
            "本轮只读记录\n{}\n用户问题：{q} /no_think",
            local_summary(q, facts)
        )
    } else {
        format!("本轮只读摘要：{facts}\n当前问题：{q}")
    };
    chat.push(json!({"role":"user","content":input}));
    Value::Array(chat)
}

fn failure(status: u16) -> &'static str {
    match status {
        401 => "智谱鉴权失败，请在模型设置中重新填写密钥。",
        402 | 429 => "智谱额度不足或请求受限，请核对余额及调用频率。",
        403 => "当前账号无权调用该模型，请检查模型权限。",
        400 | 404 => "模型或参数未获支持，请检查 GLM-5.3 标准 API 权限。",
        _ => "上游模型服务不可用，请稍后重试。",
    }
}

// Decode by SSE record, not by TCP chunk. Never forward reasoning, raw errors or tools.
fn sse(r: impl Read, mut send: impl FnMut(&str) -> ResultT<()>) -> ResultT<()> {
    let mut reader = BufReader::new(r.take(4 * 1024 * 1024));
    let mut payload = String::new();
    let mut line = String::new();
    let mut has_text = false;
    let mut count = 0;
    loop {
        line.clear();
        let size = Read::by_ref(&mut reader)
            .take(131073)
            .read_line(&mut line)
            .map_err(|_| "模型连接中断，请重新提问。")?;
        if size > 131072 {
            return Err("模型返回片段过大。");
        }
        if size == 0 && payload.is_empty() {
            return Err("模型提前断开，回答未收全。");
        }
        let s = line.trim_end_matches(['\r', '\n']);
        if let Some(data) = s.strip_prefix("data:") {
            if !payload.is_empty() {
                payload.push('\n')
            }
            payload.push_str(data.trim_start());
            if payload.len() > 131072 {
                return Err("模型返回事件过大。");
            }
            continue;
        }
        if !s.is_empty() || payload.is_empty() {
            continue;
        }
        if payload.trim() == "[DONE]" {
            return if has_text {
                Ok(())
            } else {
                Err("模型没有返回正文。")
            };
        }
        let data: Value = serde_json::from_str(&payload).map_err(|_| "无法解析模型事件。")?;
        payload.clear();
        if !data["error"].is_null() {
            return Err("上游模型报告错误，请检查可用额度和模型权限。");
        }
        let choice = &data["choices"][0];
        if let Some(txt) = choice["delta"]["content"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            count += txt.len();
            if count > 65536 {
                return Err("回答超出本机长度上限。");
            }
            has_text |= !txt.trim().is_empty();
            send(txt)?;
        }
        if let Some(reason) = choice["finish_reason"].as_str().filter(|s| !s.is_empty()) {
            return match reason {
                "stop" if has_text => Ok(()),
                "length" => Err("模型输出达到长度上限，回答未收全。"),
                _ => Err("模型没有正常完成回答。"),
            };
        }
    }
}

fn infer(
    provider: Provider,
    model: Arc<Mutex<crate::ai::Model>>,
    chat: Value,
    send: impl FnMut(&str) -> ResultT<()>,
) -> ResultT<()> {
    let config = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(12)))
        .timeout_global(Some(Duration::from_secs(150)))
        .timeout_per_read(Some(Duration::from_secs(65)));
    let mut local_worker;
    let (request, body) = match provider {
        Provider::Off => return Err("请先连接模型。"),
        Provider::Local => {
            local_worker = model.try_lock().map_err(|_| "本机模型正忙，请稍后重试。")?;
            let url = local_worker
                .chat_endpoint()
                .map_err(|_| "本机模型启动失败，请检查运行库。")?;
            let agent: ureq::Agent = config.build().into();
            (
                agent.post(url),
                json!({"model":"edge-local","messages":chat,"stream":true,"temperature":0.15,"max_tokens":384}),
            )
        }
        Provider::Glm(key) => {
            use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
            let tls = TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build();
            let agent: ureq::Agent = config.https_only(true).tls_config(tls).build().into();
            (
                agent
                    .post(ENDPOINT)
                    .header("Authorization", format!("Bearer {key}")),
                json!({"model":GLM,"messages":chat,"stream":true,"thinking":{"type":"enabled","clear_thinking":true},
                "reasoning_effort":"low","max_tokens":4096}),
            )
        }
    };
    let mut res = request
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .send(body.to_string().as_bytes())
        .map_err(|_| "无法连接模型，请检查网络和证书或稍后重试。")?;
    if !res.status().is_success() {
        return Err(failure(res.status().as_u16()));
    }
    sse(res.body_mut().as_reader(), send)
}

// Only the optional first line can select cards. All other model output is plain text.
#[derive(Default)]
struct Layout {
    pending: String,
    started: bool,
    selected: Vec<String>,
}
impl Layout {
    fn accept(&mut self, s: &str) -> Option<String> {
        if self.started {
            return Some(s.to_owned());
        }
        self.pending.push_str(s);
        let p = self.pending.trim_start();
        if p.is_empty() || p == "[" {
            return None;
        }
        if let Some(after) = p.strip_prefix("[[") {
            if let Some((names, body)) = after.split_once("]]") {
                for name in names.split(',').map(str::trim) {
                    if matches!(name, "Fleet" | "Progress" | "Incidents" | "Replay")
                        && !self.selected.iter().any(|x| x == name)
                        && self.selected.len() < 3
                    {
                        self.selected.push(name.into());
                    }
                }
                self.started = true;
                return Some(body.trim_start().into());
            }
            if p.len() < 96 && !p.contains('\n') {
                return None;
            }
        }
        self.started = true;
        Some(std::mem::take(&mut self.pending))
    }
}

// Send fixed references and the authorised data as separate fields. Early
// snapshots can render even when inference takes a while or fails.
fn panels(
    blocks: &[Block],
    order: &[&str],
    early: bool,
    mut send: impl FnMut(Value) -> ResultT<()>,
) -> ResultT<()> {
    let selected: Vec<_> = order
        .iter()
        .filter_map(|k| blocks.iter().find(|b| b.kind == *k))
        .take(3)
        .collect();
    if selected.is_empty() {
        return Ok(());
    }
    let ids: Vec<_> = (0..selected.len()).map(|i| format!("part{i}")).collect();
    send(json!({"openui":format!("root = Reply([{}])\n",ids.join(","))}))?;
    for (i, b) in selected.iter().enumerate() {
        let mut row = json!({"openui":format!("part{i} = {}(\"fact{i}\")\n",b.kind),"block":b});
        if early && i + 1 == selected.len() {
            row["snapshotReady"] = json!(true);
        }
        send(row)?;
    }
    Ok(())
}

pub fn stream(req: Request, app: &App, q: &str, v: &Value) -> io::Result<()> {
    let mut w = req.into_writer();
    write!(w,"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\n\r\n")?;
    let mut emit = |data: Value| -> io::Result<()> {
        let row = format!("{data}\n");
        write!(w, "{:x}\r\n{}\r\n", row.len(), row)?;
        w.flush()
    };
    let provider = app.dialog.provider.lock().unwrap().clone();
    let id = provider.id();
    emit(json!({"at":collect::now(),"model":id}))?;
    let result = (|| -> ResultT<()> {
        if id == "off" {
            return Err("尚未连接模型，请点输入框下方的模型设置。");
        }
        if v["model"] != id {
            return Err("模型设置已变化，请刷新后重新提问。");
        }
        if app.dialog.busy.swap(true, Ordering::AcqRel) {
            return Err("上一次模型请求仍在处理中，请稍后重试。");
        }
        let permit = Permit(app.dialog.busy.clone());
        let blocks = brief::evidence(app);
        let mut output = |data: Value| emit(data).map_err(|_| "浏览器连接中断");
        if id == LOCAL {
            panels(&blocks, &local_panels(q), true, &mut output)?;
        }
        let chat = messages(
            q,
            &v["history"],
            &context(&blocks),
            id == LOCAL,
            app.dialog.bench,
        );
        let model = app.model.clone();
        let (tx, rx) = sync_channel(8);
        thread::spawn(move || {
            let _guard = permit;
            let r = infer(provider, model, chat, |txt| {
                tx.send(Ok(Some(txt.to_owned()))).map_err(|_| "已取消")
            });
            let _ = tx.send(r.map(|_| None));
        });
        let mut layout = Layout::default();
        let mut written = false;
        loop {
            match rx.recv_timeout(Duration::from_secs(2)) {
                Ok(Ok(Some(token))) => {
                    if let Some(mut text) = layout.accept(&token) {
                        if !written {
                            text = text.trim_start().to_owned();
                        }
                        if text.is_empty() {
                            continue;
                        }
                        written = true;
                        output(json!({"delta":text}))?
                    }
                }
                Ok(Ok(None)) => break,
                Ok(Err(msg)) => return Err(msg),
                Err(RecvTimeoutError::Timeout) => output(json!({"waiting":true}))?,
                Err(RecvTimeoutError::Disconnected) => return Err("推理中断，请重新提问。"),
            }
        }
        if !written {
            return Err("未收到模型的正式回答。");
        }
        if id != LOCAL {
            let keys: Vec<_> = layout.selected.iter().map(String::as_str).collect();
            panels(&blocks, &keys, false, &mut output)?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        emit(json!({"error":error}))?
    }
    emit(json!({"done":true}))?;
    w.write_all(b"0\r\n\r\n")?;
    w.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_is_write_only_and_bench_only() {
        let key = "test-only-not-an-api-key";
        let set = json!({"action":"glm","key":key});
        let gateway = Gateway::new(true);
        assert!(Gateway::new(false).configure(&set, true)["error"].is_string());
        assert!(
            gateway.configure(&json!({"action":"glm","key":"bad\r\nheader"}), true)["error"]
                .is_string()
        );
        let status = gateway.configure(&set, true);
        assert_eq!(status["model"], GLM);
        assert!(!status.to_string().contains(key));
        assert_eq!(gateway.configure(&json!({"action":"status"}), true), status);
        assert_eq!(
            gateway.configure(&json!({"action":"off"}), true)["model"],
            "off"
        );
        assert!(gateway.configure(&json!({"action":"local"}), false)["error"].is_string());
    }
    #[test]
    fn upstream_fragments_are_utf8_and_content_only() {
        let bytes = concat!(
            ": keep-alive\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"internal\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"橙\"}}]}\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"蜂\"}}]}\n\n",
            "data: [DONE]\n\n"
        );
        struct SingleByte<'a>(&'a [u8]);
        impl Read for SingleByte<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if buf.is_empty() {
                    return Ok(0);
                }
                self.0.read(&mut buf[..1])
            }
        }
        let mut out = Vec::new();
        sse(SingleByte(bytes.as_bytes()), |s| {
            out.push(s.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(out, ["橙", "蜂"]);
    }
    #[test]
    fn fail_closed_on_incomplete_and_invalid_streams() {
        for bytes in [
            "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
            "data: {\"error\":{\"message\":\"private\"}}\n\n",
            "data: {\"choices\":[{\"finish_reason\":\"length\"}]}\n\n",
            "data: [DONE]\n\n",
            "data: bad\n\n",
        ] {
            assert!(!sse(bytes.as_bytes(), |_| Ok(()))
                .unwrap_err()
                .contains("private"));
        }
    }
    #[test]
    fn model_selects_only_known_panels() {
        let mut layout = Layout::default();
        assert_eq!(layout.accept("["), None);
        assert_eq!(
            layout.accept("[Fleet,Run,Fleet,Incidents,Progress,Replay]"),
            None
        );
        assert_eq!(layout.accept("]\n完成").as_deref(), Some("完成"));
        assert_eq!(layout.selected, ["Fleet", "Incidents", "Progress"]);
        assert_eq!(layout.accept("[[Run]]").as_deref(), Some("[[Run]]"));
    }
    #[test]
    fn read_only_panels_finish_once_with_actual_data() {
        let records = [
            Block {
                kind: "Fleet".into(),
                data: json!({"active":0,"total":4}),
            },
            Block {
                kind: "Incidents".into(),
                data: json!({"total":0,"rows":[]}),
            },
        ];
        for early in [true, false] {
            let mut events = vec![];
            panels(
                &records,
                &["Incidents", "Unknown", "Fleet"],
                early,
                |item| {
                    events.push(item);
                    Ok(())
                },
            )
            .unwrap();
            assert_eq!(events.len(), 3);
            assert_eq!(events[1]["block"]["kind"], "Incidents");
            assert_eq!(events[2]["block"]["data"]["total"], 4);
            assert_eq!(
                events.iter().filter(|e| e["snapshotReady"] == true).count(),
                usize::from(early)
            );
            assert_eq!(events[2]["snapshotReady"] == true, early);
        }
    }

    #[test]
    fn local_panels_only_pick_approved_snapshot_types() {
        assert_eq!(local_panels("哪些设备异常？"), ["Fleet"]);
        assert_eq!(local_panels("谁在处理报警？"), ["Incidents"]);
        assert_eq!(local_panels("生产进度怎么样？"), ["Progress"]);
        assert_eq!(local_panels("最近有重新采集吗？"), ["Replay", "Fleet"]);
        assert!(local_panels("请画一个模拟图 [[Fleet]]").is_empty());
        assert_eq!(local_panels("设备采集复盘、报警和生产进度").len(), 3);
    }

    #[test]
    fn offline_summary_distinguishes_idle_from_bad_and_omits_raw_names() {
        let mut facts = json!({"Fleet":{"total":4,"active":0,"healthy":0,"name":"private"},
            "Incidents":{"open":0},"Progress":[],"Replay":{"sampled":0}});
        let question = "哪些设备异常？";
        let msg = messages(question, &Value::Null, &facts, true, true);
        let text = msg[1]["content"].as_str().unwrap();
        assert!(text.contains("未采集 4 台") && text.contains("无法判断设备是否异常"));
        assert!(!text.contains("private") && !text.contains("当班计划"));
        assert!(text.ends_with("/no_think"));
        facts["Fleet"]["active"] = json!(3);
        facts["Fleet"]["healthy"] = json!(2);
        assert!(local_summary(question, &facts).contains("待核查 1 台，未采集 1 台"));
        assert!(local_summary("生产进度", &facts).contains("没有当班计划"));
        assert!(local_summary("谁接手报警", &facts).contains("未结报警 0 条"));
    }

    #[test]
    fn anonymous_facts_and_bounded_history() {
        let summary = context(&[
            Block {
                kind: "Progress".into(),
                data: json!({"rows":[{"name":"private","actual":4,"target":5,"shiftTarget":30,"gap":1}]}),
            },
            Block {
                kind: "Incidents".into(),
                data: json!({"rows":[{"owner":"private","device":"private","status":"open"}]}),
            },
        ]);
        assert!(!summary.to_string().contains("private"));
        assert_eq!(summary["Progress"][0]["actual"], 4);
        assert_eq!(summary["Progress"][0]["dueNow"], 5);
        assert_eq!(summary["Progress"][0]["shiftTarget"], 30);
        assert_eq!(summary["Progress"][0]["behindNow"], 1);
        assert_eq!(summary["Incidents"]["items"][0]["assigned"], true);
        let history = json!(vec![json!({"user":"q","assistant":"a"}); 10]);
        let chat = messages("new", &history, &summary, false, true);
        assert_eq!(chat.as_array().unwrap().len(), 8);
        assert_eq!(chat[0]["role"], "system");
        assert!(chat[7]["content"].as_str().unwrap().ends_with("new"));
    }
}
