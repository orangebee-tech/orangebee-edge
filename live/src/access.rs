//! Optional single-project operator policy for a localhost plant workspace.
//! No password store. Individual keys are high-entropy values provisioned
//! outside the project. Server assigns the operator and bounds session lifetime.
use crate::{archive::hash, bus::R, field::valid_id, App};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    fs,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Policy {
    schema: String,
    project_id: String,
    users: Vec<User>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct User {
    id: String,
    role: String,
    token_sha256: String,
    /// Read access is project-wide. This list scopes operations only.
    #[serde(default)]
    assets: Vec<String>,
}
struct Session {
    user: usize,
    created: Instant,
    used: Instant,
}
#[derive(Default)]
struct Sessions {
    tokens: HashMap<String, Session>,
    failed: VecDeque<Instant>,
}
pub struct Access {
    policy: Policy,
    sessions: Mutex<Sessions>,
}
#[derive(Clone)]
pub struct Actor {
    pub id: String,
    pub role: String,
    pub assets: Vec<String>,
}
impl Actor {
    fn has(&self, asset: &str) -> bool {
        self.role == "owner" || self.assets.iter().any(|s| s == asset)
    }
    fn allowed(&self, app: &App, url: &str, v: &Value) -> bool {
        if self.role == "owner" {
            return true;
        }
        let eng = self.role == "engineer";
        let worker = matches!(self.role.as_str(), "engineer" | "operator");
        let target = |i: &Value| {
            i.as_u64()
                .and_then(|n| app.channels.lock().unwrap().get(n as usize).cloned())
                .and_then(|c| c.dev.plan.as_ref().map(|p| self.has(&p.asset.id)))
                .unwrap_or(false)
        };
        match url {
            "/edge" | "/plant" | "/fleet" | "/catalog" | "/snapshot" | "/storage"
            | "/verify-block" | "/project/history" | "/project/series" | "/project/evidence"
            | "/project/delivery" | "/project/log" | "/ask" | "/chat-stream"
            | "/snapshot-stream" | "/access/me" | "/access/logout" => true,
            "/brief" => v["save"] != true,
            "/chat-model" => v["action"] == "status",
            "/project/current"
            | "/project/preview"
            | "/project/import"
            | "/project/propose"
            | "/project/protocol-file"
            | "/project/protocol-test"
            | "/project/market-read"
            | "/validate"
            | "/forge"
            | "/design" => eng,
            "/project/pi-history" => eng && target(&v["channel"]),
            "/project/browse" => {
                eng && app.channels.lock().unwrap().iter().any(|c| {
                    c.dev.plan.as_ref().is_some_and(|p| {
                        self.has(&p.asset.id)
                            && v["source"]["id"] == p.source.id
                            && v["source"]["endpoint"] == p.source.endpoint
                    })
                })
            }
            "/project/control" => {
                eng && v["resume"] != true
                    && v["members"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty() && a.iter().all(|m| target(&m["channel"])))
            }
            "/control" => eng && v["resume"] != true && target(&v["channel"]),
            "/shift" | "/project/freeze" => worker && target(&v["channel"]),
            // A freeze is scoped to a user and asset on the server.
            "/project/witness" => worker,
            "/alarm-preview" => eng && target(&v["channel"]),
            "/alarm" => worker && target(&v["channel"]) && (v["action"] != "rule" || eng),
            _ => false,
        }
    }
    pub fn public(&self) -> Value {
        json!({"id":self.id,"role":self.role,"assets":self.assets})
    }
}
impl Access {
    pub fn open(args: &[String]) -> R<Option<Self>> {
        if !args.first().is_some_and(|s| s == "--site") {
            return Ok(None);
        }
        let file = Path::new(args.get(1).ok_or("请指定现场目录")?).join("access.json");
        if !file.try_exists().map_err(|_| "无法检查权限文件")? {
            return Ok(None);
        }
        if fs::metadata(&file).map_err(|_| "无法读取访问策略")?.len() > 512 * 1024 {
            return Err("访问策略文件过大".into());
        }
        let text = fs::read_to_string(file).map_err(|_| "权限文件需为 UTF-8")?;
        Self::parse(&text).map(Some)
    }
    fn parse(text: &str) -> R<Self> {
        let policy: Policy = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|_| "访问策略结构无效")?;
        if policy.schema != "orangebee.access/v1"
            || !valid_id(&policy.project_id)
            || !(1..=256).contains(&policy.users.len())
            || !policy.users.iter().any(|u| u.role == "owner")
        {
            return Err("访问策略须绑定工程 ID，至少配置一名 owner".into());
        }
        let mut names = BTreeSet::new();
        let mut secrets = BTreeSet::new();
        for user in &policy.users {
            if !valid_id(&user.id)
                || !names.insert(&user.id)
                || !matches!(
                    user.role.as_str(),
                    "owner" | "engineer" | "operator" | "viewer"
                )
                || user.assets.len() > 256
                || user.assets.iter().any(|s| !valid_id(s))
                || user.token_sha256.len() != 64
                || !user
                    .token_sha256
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                || !secrets.insert(&user.token_sha256)
            {
                return Err("请核对访问策略中的用户 ID、资产、角色和令牌摘要，禁止重复使用".into());
            }
        }
        Ok(Self {
            policy,
            sessions: Mutex::new(Sessions::default()),
        })
    }
    pub fn project(&self) -> &str {
        &self.policy.project_id
    }
    fn locked(&self) -> std::sync::MutexGuard<'_, Sessions> {
        let mut s = self.sessions.lock().unwrap();
        s.tokens.retain(|_, t| {
            t.created.elapsed() < Duration::from_secs(8 * 3600)
                && t.used.elapsed() < Duration::from_secs(30 * 60)
        });
        s.failed.retain(|t| t.elapsed() < Duration::from_secs(60));
        s
    }
    fn actor(&self, index: usize) -> Actor {
        let u = &self.policy.users[index];
        Actor {
            id: u.id.clone(),
            role: u.role.clone(),
            assets: u.assets.clone(),
        }
    }
    pub fn login(&self, v: &Value) -> R<Value> {
        let mut lock = self.locked();
        if lock.failed.len() >= 12 {
            return Err("多次登录未通过，请稍后重试".into());
        }
        if lock.tokens.len() >= 128 {
            return Err("本机会话已满，请先退出不用的会话".into());
        }
        let key = v["token"].as_str().unwrap_or("");
        let digest = hash(key.as_bytes());
        let i = self.policy.users.iter().position(|u| {
            key.len() == 64
                && key.bytes().all(|b| b.is_ascii_hexdigit())
                && v["id"] == u.id
                && digest == u.token_sha256
        });
        let Some(i) = i else {
            lock.failed.push_back(Instant::now());
            return Err("人员编号或本机访问令牌不正确".into());
        };
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes).map_err(|_| "本机会话初始化失败")?;
        let key = hash(&bytes);
        let t = Instant::now();
        lock.tokens.insert(
            hash(key.as_bytes()),
            Session {
                user: i,
                created: t,
                used: t,
            },
        );
        Ok(json!({"session":key,"user":self.actor(i).public()}))
    }
    pub fn identify(&self, key: &str) -> Option<Actor> {
        if key.len() != 64 {
            return None;
        }
        let mut s = self.locked();
        let session = s.tokens.get_mut(&hash(key.as_bytes()))?;
        session.used = Instant::now();
        Some(self.actor(session.user))
    }
    pub fn logout(&self, key: &str) {
        self.locked().tokens.remove(&hash(key.as_bytes()));
    }
}
pub fn authorize(app: &App, url: &str, actor: &Actor, v: &mut Value) -> R<()> {
    let site = app.site.as_ref().ok_or("当前不是现场工程")?;
    if !actor.allowed(app, url, v) {
        site.access_event("denied", &actor.id, url, v["channel"].as_u64())?;
        return Err("账户无权操作该工程或设备，请联系现场管理员".into());
    }
    if url == "/alarm"
        && v["action"] == "ack"
        && v["note"]
            .as_str()
            .is_some_and(|n| !n.is_empty() && n != actor.id)
        || url == "/project/witness" && v["witness"] != actor.id
    {
        site.access_event("denied", &actor.id, url, v["channel"].as_u64())?;
        return Err("接手人和见证人必须使用当前已登录的人员编号".into());
    }
    if url == "/alarm" && v["action"] == "ack" {
        v["note"] = json!(actor.id)
    }
    if matches!(
        url,
        "/alarm"
            | "/project/witness"
            | "/project/browse"
            | "/project/pi-history"
            | "/exit"
            | "/project/freeze"
            | "/shift"
            | "/export-block"
            | "/storage-policy"
    ) || url == "/brief" && v["save"] == true
    {
        site.access_event("request", &actor.id, url, v["channel"].as_u64())?;
    }
    v["_actor"] = json!(actor.id);
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Roster {
    project_id: String,
    users: Vec<Member>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Member {
    id: String,
    role: String,
    assets: Vec<String>,
}
/// Local CLI only. Generate a policy without requiring execution of unsigned
/// scripts. Never include the cleartext tokens in a backup or reveal on GET.
pub fn provision(roster: &Path, site: &Path) -> R<()> {
    use std::io::Write;
    if fs::metadata(roster).map_err(|_| "找不到人员清单")?.len() > 512 * 1024 {
        return Err("人员清单过大".into());
    }
    let input = fs::read_to_string(roster).map_err(|_| "请提供 UTF-8 人员清单")?;
    let spec: Roster = serde_json::from_str(input.trim_start_matches('\u{feff}'))
        .map_err(|_| "请按 examples/roster.json 的格式提供人员信息")?;
    let _guard = crate::backup::lock(site).map_err(|_| "请先关闭工程，并确认现场目录可写")?;
    if site
        .join("access.json")
        .try_exists()
        .map_err(|_| "无法读取现场目录")?
    {
        return Err("已有访问策略。请在新目录生成候选文件并核对，原文件未修改".into());
    }
    let mut issued = vec![];
    let mut users = vec![];
    for u in spec.users {
        let mut random = [0; 32];
        getrandom::fill(&mut random).map_err(|_| "随机源未就绪")?;
        let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
        users.push(json!({"id":u.id,"role":u.role,"assets":u.assets,"token_sha256":hash(token.as_bytes())}));
        issued.push((u.id, u.role, token));
    }
    let data = serde_json::to_string_pretty(
        &json!({"schema":"orangebee.access/v1","project_id":spec.project_id,"users":users}),
    )
    .map_err(|_| "策略生成失败")?;
    Access::parse(&data)?;
    if data.len() > 512 * 1024 {
        return Err("策略文件过大，请精简人员和资产范围".into());
    }
    let mut file = fs::File::create_new(site.join("access.json"))
        .map_err(|_| "创建失败，禁止覆盖已有访问策略")?;
    file.write_all(data.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "策略写入失败，启动前请检查文件完整性")?;
    eprintln!("以下人员令牌只输出一次，请在受控终端逐人安全交付，不要发送到聊天或写入共享日志。");
    for (id, role, key) in issued {
        println!("{id} {role} {key}")
    }
    Ok(())
}
