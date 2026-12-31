//! Local, read-only production inbox. The scheduler uses Beijing time (UTC+08).
use crate::{catalog::Channel, collect, App};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
};
use tiny_http::Request;

const OFFSET: u64 = 480;
const DAY: u64 = 1440;
#[derive(Serialize, Deserialize, Clone)]
struct Message {
    day: u64,
    at: u64,
    lines: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    blocks: Vec<Block>,
}
// Layout uses only fixed OpenUI component names. Device strings stay in data.
#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Block {
    pub(crate) kind: String,
    pub(crate) data: Value,
}
impl Block {
    fn new(kind: &str, data: Value) -> Self {
        Self {
            kind: kind.into(),
            data,
        }
    }
}
#[derive(Serialize, Deserialize, Clone)]
struct Inbox {
    enabled: bool,
    minute: u64,
    messages: Vec<Message>,
}

pub struct Briefs {
    path: Option<PathBuf>,
    state: Inbox,
    bench: bool,
    failed: bool,
}
fn scheduled(now: u64, state: &Inbox) -> Option<u64> {
    let total = now / 60000 + OFFSET;
    let day = total / DAY;
    (state.enabled
        && total % DAY >= state.minute
        && state.messages.last().is_none_or(|x| day > x.day))
    .then_some(day)
}
impl Briefs {
    pub fn open(channels: &[Channel]) -> Result<Self, String> {
        let bench = channels[0].dev.bench;
        let path = std::env::var_os("OB_ALARM_DIR")
            .or_else(|| std::env::var_os("OB_EDGE_DIR"))
            .map(|dir| {
                let id = if bench {
                    "bench".into()
                } else if let Some(p) = &channels[0].dev.plan {
                    format!("project-{:x}", Sha256::digest(p.project.as_bytes()))
                } else {
                    let profile: Vec<_> = channels
                        .iter()
                        .map(|c| {
                            let d = &c.dev;
                            (&d.name, d.addr, d.station, d.fc, d.start)
                        })
                        .collect();
                    format!("{:x}", Sha256::digest(format!("{profile:?}").as_bytes()))
                };
                PathBuf::from(dir).join(format!("briefs-{id}.json"))
            });
        let state = match &path {
            Some(file) if file.exists() => {
                let saved: Inbox =
                    serde_json::from_slice(&fs::read(file).map_err(|_| "简报读取失败")?)
                        .map_err(|_| "简报记录格式异常，请核对存档")?;
                if saved.minute >= DAY || saved.messages.len() > 7 {
                    return Err("简报设置异常".into());
                }
                saved
            }
            _ => Inbox {
                enabled: true,
                minute: 480,
                messages: vec![],
            },
        };
        Ok(Self {
            path,
            state,
            bench,
            failed: false,
        })
    }
    fn persist(&mut self, next: Inbox) -> io::Result<()> {
        if let Some(path) = &self.path {
            let temp = path.with_extension("json.new");
            let mut f = fs::File::create(&temp)?;
            f.write_all(&serde_json::to_vec(&next)?)?;
            f.sync_all()?;
            drop(f);
            fs::rename(temp, path)?;
        }
        self.state = next;
        self.failed = false;
        Ok(())
    }
    pub fn tick(&mut self, app: &App, now: u64) {
        if let Some(day) = scheduled(now, &self.state) {
            let mut next = self.state.clone();
            next.messages.retain(|m| m.day + 7 > day);
            let mut blocks = Vec::new();
            let lines = answer(app, "简报", &mut blocks);
            next.messages.push(Message {
                day,
                at: now,
                lines,
                blocks,
            });
            if next.messages.len() > 7 {
                next.messages.remove(0);
            }
            if self.persist(next).is_err() {
                self.failed = true;
            }
        }
    }
    pub fn dispatch(&mut self, app: &App, v: &Value) -> Value {
        if v["save"] == true {
            let (Some(enabled), Some(minute)) = (
                v["enabled"].as_bool(),
                v["minute"].as_u64().filter(|&x| x < DAY),
            ) else {
                return json!({"error":"请选择有效的每日时间"});
            };
            let mut next = self.state.clone();
            next.enabled = enabled;
            next.minute = minute;
            if self.persist(next).is_err() {
                return json!({"error":"设置保存失败，仍沿用原时间"});
            }
        }
        self.tick(app, collect::now());
        json!({"enabled":self.state.enabled,"minute":self.state.minute,"bench":self.bench,"demo":app.site.as_ref().is_some_and(|s|s.demo),
            "messages":self.state.messages,"persistent":self.path.is_some(),"failed":self.failed})
    }
}
fn matches_any(q: &str, terms: &[&str]) -> bool {
    terms.iter().any(|t| q.contains(t))
}
// Read the same bounded snapshot as the quality page, only on explicit requests.
fn replay_answer(app: &App, blocks: &mut Vec<Block>) -> Vec<String> {
    let channels = app.channels.lock().unwrap().clone();
    let mut sampled = 0;
    let mut changed = vec![];
    let mut issues = 0;
    for c in &channels {
        let report = {
            let s = c.state.lock().unwrap();
            crate::review::review(&s.samples.since(0), s.generation, c.dev.interval)
        };
        if report["frames"].as_array().is_none_or(Vec::is_empty) {
            continue;
        }
        sampled += 1;
        let count = report["issues"].as_u64().unwrap_or_default();
        issues += count;
        let edge = &report["boundary"];
        if edge.is_null() {
            continue;
        }
        let interval = match edge["intervalMs"].as_u64() {
            Some(ms) => format!("接收间隔 {ms} 毫秒"),
            None => "接收时钟倒退，间隔未知".into(),
        };
        changed.push((
            edge["current"]["received"].as_u64().unwrap_or_default(),
            json!({"name":c.dev.name,"from":edge["previous"],"to":edge["current"],
                "interval":edge["intervalMs"],"issues":count}),
            format!(
                "{}，第 {} 轮末帧 #{} → 第 {} 轮首帧 #{}，{interval}。本轮窗口异常 {count} 帧。",
                c.dev.name,
                edge["previous"]["epoch"],
                edge["previous"]["seq"],
                edge["current"]["epoch"],
                edge["current"]["seq"]
            ),
        ));
    }
    if sampled == 0 {
        return vec!["暂无本轮采样。请核对采集是否已启动，等收到数据后再查看。".into()];
    }
    let summary = if changed.is_empty() {
        "当前窗口没有可核对的轮次切换。".into()
    } else {
        format!("{} 条通道有采集轮次切换。", changed.len())
    };
    let mut lines = vec![format!(
        "{summary}共 {} 条通道，{sampled} 条有本轮采样，每条最多取最近 60 帧，合计异常 {issues} 帧。",
        channels.len()
    )];
    changed.sort_by_key(|row| std::cmp::Reverse(row.0));
    let more = changed.len() > 3;
    let records: Vec<_> = changed.iter().take(3).map(|row| &row.1).collect();
    blocks.push(Block::new(
        "Replay",
        json!({"rows":records,"sampled":sampled,"issues":issues}),
    ));
    lines.extend(changed.into_iter().take(3).map(|(_, _, line)| line));
    if more {
        lines.push("这里只列出最近 3 条，全部记录见采集复盘。".into());
    }
    lines.push(
        "请到采集复盘核对前后两帧与操作记录。接收间隔无法证明停机时长，通信恢复后仍需核实产量。"
            .into(),
    );
    lines
}

fn answer(app: &App, q: &str, blocks: &mut Vec<Block>) -> Vec<String> {
    let daily = matches_any(
        q,
        &["简报", "日报", "早报", "汇总", "总结", "今天怎么样", "概况"],
    );
    if matches_any(
        q,
        &[
            "帮我关闭",
            "调拨",
            "下发",
            "修改阈值",
            "停机指令",
            "启动设备",
            "关闭报警",
            "确认复产",
        ],
    ) {
        return vec![
            "我只读取生产信息，没有执行操作。请在对应工作台核对权限、范围和现场证据。".into(),
        ];
    }
    if matches_any(q, &["订单", "交付", "交货", "发货", "加班", "库存", "提货"]) {
        return vec![
            "当前没有接入订单与可用库存，无法判断能否交货或是否需要加班。".into(),
            "可以先查生产进度。产量差额不能直接当作订单缺口。".into(),
        ];
    }
    if matches_any(
        q,
        &[
            "重新采集",
            "采集复盘",
            "采集重启",
            "重启采集",
            "采集轮次",
            "轮次切换",
            "停采",
        ],
    ) {
        return replay_answer(app, blocks);
    }
    let mut assets = std::collections::BTreeMap::<&str, (usize, usize, usize)>::new();
    let mut plans = vec![];
    let mut counts = vec![];
    let mut incidents = vec![];
    let mut problems = vec![];
    let mut alarms = vec![];
    let mut names = vec![];
    let mut outstanding = 0;
    let list = app.channels.lock().unwrap().clone();
    for c in &list {
        let s = c.state.lock().unwrap();
        let name = &c.dev.name;
        let counts_by_asset = assets.entry(crate::field::asset(&c.dev)).or_default();
        if counts_by_asset.0 == 0 {
            names.push(crate::field::asset_name(&c.dev))
        }
        counts_by_asset.0 += 1;
        if s.running {
            counts_by_asset.1 += 1;
            let health = s.health(&c.dev);
            if health == "online" {
                counts_by_asset.2 += 1
            } else {
                problems.push(format!(
                    "{name} · {}",
                    match health {
                        "offline" => "通信中断",
                        "partial" => "部分数据无效",
                        "stale" => "数据过期",
                        _ => "等待读数",
                    }
                ))
            }
        }

        if let Some(plan) = &s.shift {
            let r = plan.report(&s, &c.dev);
            counts.push(json!({"name":r["label"],"device":name,"actual":r["actual"],
                "target":r["plan"],"shiftTarget":r["target"],"gap":r["gap"],
                "reason":r["reason"],"received":r["received"],
                "unit":r["unit"]}));
            plans.push(format!(
                "{}（{}）{}",
                r["label"].as_str().unwrap_or("当班计划"),
                name,
                r["brief"].as_str().unwrap_or("暂无有效产量")
            ));
        }
        for event in s.alarms.items.iter().filter(|e| e["closed"].is_null()) {
            outstanding += 1;
            if alarms.len() < 6 {
                let owner = event["owner"].as_str().unwrap_or("待接手");
                let kind = event["kind"].as_str().unwrap_or("事件");
                let status = if event["retired"].is_number() {
                    "采集映射已变，需人工核对原事件"
                } else if event["restored"].is_null() {
                    "仍在持续"
                } else {
                    "信号已恢复，待复核"
                };
                alarms.push(format!("{name} · {kind}，{status}。负责人：{owner}。"));
                incidents.push(json!({"name":name,"kind":kind,"status":status,"owner":owner,"at":event["time"]}));
            }
        }
    }
    let active = assets.values().filter(|v| v.1 > 0).count();
    let good = assets.values().filter(|v| v.0 == v.2).count();
    let mut lines = vec![];
    if daily
        || matches_any(
            q,
            &[
                "设备", "采集", "信号", "断", "连接", "在线", "机器", "失联", "哪里", "停机",
                "现场",
            ],
        )
    {
        blocks.push(Block::new(
            "Fleet",
            json!({"total":names.len(),"active":active,"good":good,"problems":problems}),
        ));
        lines.push(if active == 0 {
            format!(
                "已配置 {} 台设备，尚未启动采集。当前没有可核实的实时读数。",
                names.len()
            )
        } else {
            format!(
                "共 {} 台设备，{active} 台采集中，其中 {good} 台数据正常。",
                names.len()
            )
        });
        if !problems.is_empty() {
            lines.push(format!(
                "请先核对{}。数据异常不能证明设备已停机。",
                problems.join("、")
            ));
        } else if !daily {
            lines.push(format!("设备清单：{}。", names.join("、")))
        }
    }
    if daily
        || matches_any(
            q,
            &[
                "计划",
                "进度",
                "产量",
                "完成",
                "差多少",
                "生产",
                "做了",
                "下线",
                "落后",
                "达标",
            ],
        )
    {
        if !plans.is_empty() || !daily {
            blocks.push(Block::new("Progress", json!({"rows":counts})));
        }
        if plans.is_empty() {
            lines.push(
                "还没有当班计划。请在生产看板选定下线计数器并设置目标，才能比较计划与实绩。".into(),
            )
        } else if daily && plans.len() > 3 {
            lines.push(format!(
                "当前有 {} 份计划，以下列出前三份。追问“生产进度”可查看全部。",
                plans.len()
            ));
            lines.extend(plans.into_iter().take(3));
        } else {
            lines.extend(plans)
        }
    }
    if daily
        || matches_any(
            q,
            &[
                "谁",
                "报警",
                "告警",
                "异常",
                "跟进",
                "处理",
                "风险",
                "为什么",
                "怎么",
                "原因",
                "负责人",
                "待办",
                "问题",
                "恢复",
            ],
        )
    {
        if outstanding > 0 || !daily {
            blocks.push(Block::new(
                "Incidents",
                json!({"rows":incidents,"total":outstanding}),
            ));
        }
        if outstanding == 0 {
            lines.push(
                "目前没有未结报警。".to_string()
                    + if active == 0 {
                        "未采集的设备状态未知。"
                    } else {
                        ""
                    },
            );
        } else {
            lines.push(format!(
                "有 {outstanding} 条未结报警。{}",
                if outstanding > 6 {
                    "先列出 6 条，其余请打开报警管理。"
                } else {
                    ""
                }
            ));
            lines.extend(alarms);
        }
    }
    if lines.is_empty() {
        lines.push(
            "我可以查询采集状态、当班产量、未结报警和负责人。试试问“今天生产进度怎么样？”".into(),
        )
    }
    lines
}

// The model can choose which evidence to show, never its values.
pub(crate) fn evidence(app: &App) -> Vec<Block> {
    let mut blocks = Vec::new();
    answer(app, "简报", &mut blocks);
    if !blocks.iter().any(|b| b.kind == "Progress") {
        blocks.push(Block::new("Progress", json!({"rows":[]})));
    }
    if !blocks.iter().any(|b| b.kind == "Incidents") {
        blocks.push(Block::new("Incidents", json!({"rows":[],"total":0})));
    }
    replay_answer(app, &mut blocks);
    if !blocks.iter().any(|b| b.kind == "Replay") {
        blocks.push(Block::new(
            "Replay",
            json!({"rows":[],"sampled":0,"issues":0}),
        ));
    }
    blocks
}

/// Explicit read-only snapshots. These records do not represent a model response.
pub fn stream(req: Request, app: &App, q: &str) -> io::Result<()> {
    let mut w = req.into_writer();
    write!(w,"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nTransfer-Encoding: chunked\r\n\r\n")?;
    let mut emit = |v: Value| -> io::Result<()> {
        let row = format!("{v}\n");
        write!(w, "{:x}\r\n{}\r\n", row.len(), row)?;
        w.flush()
    };
    emit(json!({"at":collect::now()}))?;
    let mut blocks = Vec::new();
    let lines = answer(app, q, &mut blocks);
    // Keep text for older clients. The layout has bounded local references only.
    if !blocks.is_empty() {
        let refs: Vec<_> = (0..blocks.len()).map(|i| format!("part{i}")).collect();
        emit(json!({"openui":format!("root = Reply([{}])\n",refs.join(","))}))?;
    }
    for text in lines {
        emit(json!({"text":text}))?;
    }
    for (i, block) in blocks.into_iter().enumerate() {
        emit(json!({"openui":format!("part{i} = {}(\"fact{i}\")\n",block.kind),"block":block}))?;
    }
    emit(json!({"done":true}))?;
    w.write_all(b"0\r\n\r\n")?;
    w.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_time_catch_up_skip_paused_and_repeat() {
        let mut s = Inbox {
            enabled: true,
            minute: 480,
            messages: vec![],
        };
        let day = 21000;
        let time = day * 1440 * 60000;
        assert_eq!(scheduled(time - 1, &s), None);
        assert_eq!(scheduled(time, &s), Some(day));
        assert_eq!(scheduled(time + 6 * 3600000, &s), Some(day));
        s.messages.push(Message {
            at: time,
            day,
            lines: vec![],
            blocks: vec![],
        });
        assert_eq!(scheduled(time + 1000, &s), None);
        s.minute = 600;
        assert_eq!(scheduled(time + 3 * 3600000, &s), None);
        assert_eq!(scheduled(time + 86400000, &s), None);
        assert_eq!(scheduled(time + 86400000 + 2 * 3600000, &s), Some(day + 1));
        s.enabled = false;
        assert_eq!(scheduled(time + 2 * 86400000 + 2 * 3600000, &s), None);
    }
}
