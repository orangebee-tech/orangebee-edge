//! Reviewable project model. Routing by stable IDs is independent of display names and channel order.
use crate::{
    bus::{Device, R},
    catalog::Channel,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddrV4,
    sync::{atomic::AtomicU8, Arc},
};
pub const SCHEMA: &str = "orangebee.edge/v2";
pub const MAX_FILE: usize = 6 * 1024 * 1024;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub schema: String,
    pub project_id: String,
    pub revision: u32,
    pub assets: Vec<Asset>,
    pub connections: Vec<Source>,
    pub groups: Vec<Group>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Asset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub line: String,
    #[serde(default)]
    pub model: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub id: String,
    pub protocol: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub route: String,
    pub endpoint: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tls_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ca_sha256: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub security: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub credentials: String,
    #[serde(default)]
    pub rack: u8,
    #[serde(default)]
    pub slot: u8,
    #[serde(default)]
    pub baud: u32,
    #[serde(default)]
    pub parity: String,
    #[serde(default)]
    pub stop_bits: u8,
    #[serde(default)]
    pub max_reads_per_sec: u32,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub id: String,
    pub asset_id: String,
    pub connection_id: String,
    pub period_ms: u64,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub station: u8,
    #[serde(default)]
    pub function: u8,
    #[serde(default)]
    pub db: u16,
    #[serde(default)]
    pub max_age_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<FrameSpec>,
    pub points: Vec<Tag>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FrameSpec {
    pub document: String,
    pub size: usize,
    pub header: String,
    pub checksum: String,
    pub samples: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub unit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<crate::proposal::Origin>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u16>,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub order: String,
    #[serde(default = "one")]
    pub scale: f64,
    #[serde(default)]
    pub bias: f64,
    #[serde(default)]
    pub semantic: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}
fn one() -> f64 {
    1.
}
pub struct Plan {
    pub source: Source,
    pub group: Group,
    pub asset: Asset,
    pub profile: Value,
    pub parts: Vec<Device>,
    pub pi: Option<Arc<crate::pi::Client>>,
    pub key: String,
    pub tag_ids: Vec<String>,
    pub revision: u32,
    pub project: String,
}
impl Plan {
    pub fn requests(&self) -> usize {
        if self.pi.is_some() {
            self.group.points.len()
        } else {
            self.parts.len().max(1)
        }
    }
    pub fn ids(&self) -> Value {
        json!({"project_id":self.project,"revision":self.revision,"asset_id":self.asset.id,"group_id":self.group.id,"connection_id":self.source.id,"tag_ids":self.tag_ids})
    }
}
pub fn valid_id(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && id.as_bytes()[0].is_ascii_alphanumeric()
}
fn label(s: &str) -> bool {
    s.trim() == s && s.chars().count() <= 48 && !s.chars().any(char::is_control)
}
fn distinct<'a>(list: impl Iterator<Item = &'a str>, label: &str) -> R<()> {
    let mut set = HashSet::new();
    for id in list {
        if !valid_id(id) {
            return Err(format!(
                "{label} ID 需为字母或数字开头的 1–40 位英文、数字、点、短横线或下划线"
            ));
        }
        if !set.insert(id) {
            return Err(format!("{label} ID {id} 重复"));
        }
    }
    Ok(())
}
pub fn address(s: &str) -> R<SocketAddrV4> {
    let a: SocketAddrV4 = s.parse().map_err(|_| "地址必须为固定 IPv4:端口")?;
    if a.port() == 0 || a.ip().is_unspecified() || a.ip().is_multicast() || a.ip().is_broadcast() {
        return Err("需要明确的单设备地址".into());
    }
    Ok(a)
}
impl Source {
    pub fn sample(&self) -> bool {
        self.route == "sample"
    }
    pub fn socket(&self) -> R<SocketAddrV4> {
        if self.sample() || self.protocol == "modbus-rtu" {
            return Ok(SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, 1));
        }
        address(&self.endpoint)
    }
    pub fn is_mqtt(&self) -> bool {
        matches!(self.protocol.as_str(), "mqtt-json" | "sparkplug-b")
    }
    pub fn is_modbus(&self) -> bool {
        matches!(self.protocol.as_str(), "modbus-tcp" | "modbus-rtu")
    }
    pub fn credential_keys(&self) -> R<Option<(String, String)>> {
        if self.credentials.is_empty() {
            return Ok(None);
        }
        let read = |suffix: &str| {
            std::env::var(format!("OB_AUTH_{}_{suffix}", self.credentials))
                .ok()
                .filter(|s| !s.is_empty() && s.len() <= 512)
                .ok_or_else(|| format!("缺少凭据 {}，请在服务端配置专用账号", self.credentials))
        };
        Ok(Some((read("USER")?, read("PASSWORD")?)))
    }
    pub fn validate(&self) -> R<()> {
        let addr = self.socket()?;
        let proto = self.protocol.as_str();
        crate::web_source::validate(self)?;
        if self.sample()
            && (self.endpoint != format!("sample://{}", self.id)
                || !(self.is_modbus() || proto == "tcp-frame")
                || self.baud != 0
                || self.stop_bits != 0
                || !self.parity.is_empty())
        {
            return Err("样本回放只接受本机样本标识，不能指定网络或串口地址".into());
        }
        if !matches!(
            self.route.as_str(),
            "" | "existing" | "gateway" | "direct" | "sample"
        ) || proto == "pi-web-api" && !matches!(self.route.as_str(), "" | "existing")
        {
            return Err("接入方式需为 existing、gateway 或 direct，PI 仅支持复用已有系统".into());
        }
        if self.max_reads_per_sec > 10000 || self.max_reads_per_sec > 0 && self.is_mqtt() {
            return Err("仅轮询连接可设读请求上限，上限需为 1–10000 次/秒，0 表示未配置".into());
        }
        if !self.credentials.is_empty()
            && (self.credentials.len() > 32
                || !self
                    .credentials
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                || !matches!(
                    proto,
                    "opc-ua" | "mqtt-json" | "sparkplug-b" | "pi-web-api" | "https-json"
                )
                || !matches!(self.security.as_str(), "Basic256Sha256" | "tls"))
        {
            return Err("凭据只能通过加密连接引用大写的服务端别名".into());
        }
        if !self.is_mqtt() && !self.topic.is_empty()
            || proto != "modbus-rtu"
                && (self.baud != 0 || self.stop_bits != 0 || !self.parity.is_empty())
            || proto != "s7" && (self.rack != 0 || self.slot != 0)
            || !matches!(proto, "http-json" | "opc-ua" | "pi-web-api" | "https-json")
                && !self.path.is_empty()
            || !matches!(
                proto,
                "opc-ua" | "mqtt-json" | "sparkplug-b" | "pi-web-api" | "https-json"
            ) && !self.security.is_empty()
        {
            return Err("存在与协议不匹配的连接参数，请核对列映射".into());
        }
        if !self.path.is_empty()
            && (!self.path.starts_with('/')
                || self.path.len() > 96
                || self.path.contains("//")
                || self.path.contains("..")
                || !self
                    .path
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)))
        {
            return Err("仅接受固定服务路径，如 /ua/".into());
        }
        match proto {
            "modbus-tcp" | "http-json" | "tcp-frame" => (),
            "https-json" => {
                if self.security != "tls" {
                    return Err("HTTPS JSON 需启用 tls 身份验证".into());
                }
            }
            "pi-web-api" => {
                if self.security != "tls" && !(self.security == "None" && addr.ip().is_loopback()) {
                    return Err(
                        "PI 必须使用 HTTPS 并验证服务器证书，None 仅限本机无账号测试".into(),
                    );
                }
                if self.path.trim_matches('/').is_empty()
                    || self.path.ends_with('/')
                    || self.path.split('/').any(|s| s == ".")
                {
                    return Err("PI 请填写固定根路径，如 /piwebapi，结尾不加 /".into());
                }
                if self.max_reads_per_sec == 0 || self.max_reads_per_sec > 100 {
                    return Err("PI 需要明确设置 1–100 次/秒的请求上限".into());
                }
            }
            "modbus-rtu" if self.sample() => (),
            "modbus-rtu" => {
                let port = self
                    .endpoint
                    .strip_prefix("COM")
                    .and_then(|n| n.parse::<u16>().ok())
                    .filter(|n| (1..=256).contains(n));
                if port.is_none()
                    || self.endpoint != format!("COM{}", port.unwrap())
                    || !matches!(
                        self.baud,
                        1200 | 2400 | 4800 | 9600 | 19200 | 38400 | 57600 | 115200
                    )
                    || !matches!(self.parity.as_str(), "none" | "even" | "odd")
                    || !matches!(self.stop_bits, 1 | 2)
                {
                    return Err(
                        "RTU 需指定 COM1–256、波特率、校验 none/even/odd 和停止位 1 或 2".into(),
                    );
                }
            }
            "opc-ua" => {
                if self.security != "Basic256Sha256"
                    && !(self.security == "None" && addr.ip().is_loopback())
                {
                    return Err(
                        "OPC UA 需 Basic256Sha256 签名加密并预置信任，None 仅限本机联调".into(),
                    );
                }
            }
            "s7" => {
                if self.rack > 7 || self.slot > 31 {
                    return Err("S7 机架需 0–7、槽位需 0–31".into());
                }
            }
            "mqtt-json" | "sparkplug-b" => {
                if self.security != "tls" && !(self.security == "None" && addr.ip().is_loopback()) {
                    return Err("MQTT 默认要求 TLS，None 仅限本机联调".into());
                }
                if self.topic.is_empty()
                    || self.topic.len() > 180
                    || self.topic.contains(['+', '#'])
                    || self.topic.chars().any(char::is_control)
                    || self.topic.starts_with('$')
                {
                    return Err("只允许明确的数据主题，禁止通配和系统主题".into());
                }
                if proto == "sparkplug-b" {
                    let t: Vec<_> = self.topic.split('/').collect();
                    if t.len() != 5
                        || t[0] != "spBv1.0"
                        || t[2] != "DDATA"
                        || !t.iter().all(|p| valid_id(p))
                    {
                        return Err("Sparkplug 请指定 spBv1.0/组/DDATA/节点/设备".into());
                    }
                }
            }
            _ => return Err("未知协议，请选择支持的只读驱动".into()),
        }
        Ok(())
    }
}
impl Project {
    pub fn parse(v: &Value) -> R<Self> {
        let p: Self = serde_json::from_value(v.clone()).map_err(|e| {
            format!(
                "工程结构无效，检查必填字段和字段类型（{}）",
                e.to_string().chars().take(130).collect::<String>()
            )
        })?;
        if p.schema != SCHEMA || !valid_id(&p.project_id) || p.revision == 0 {
            return Err("需要 orangebee.edge/v2、稳定工程 ID 和正整数版本".into());
        }
        if !(1..=128).contains(&p.connections.len())
            || !(1..=256).contains(&p.assets.len())
            || !(1..=256).contains(&p.groups.len())
        {
            return Err("每个工程支持 1–128 个连接、1–256 台设备和 1–256 个采集组".into());
        }
        Ok(p)
    }
    pub fn compile(&self) -> R<Vec<Channel>> {
        distinct(self.assets.iter().map(|a| a.id.as_str()), "设备")?;
        distinct(self.connections.iter().map(|s| s.id.as_str()), "连接")?;
        distinct(self.groups.iter().map(|g| g.id.as_str()), "采集组")?;
        let mut routes = HashSet::new();
        for src in &self.connections {
            src.validate()
                .map_err(|e| format!("连接 {}，{e}", src.id))?;
            let route = (
                &src.protocol,
                &src.endpoint,
                &src.path,
                &src.topic,
                src.rack,
                src.slot,
            );
            if !routes.insert(route) {
                return Err(format!(
                    "连接 {} 地址重复，请复用已有连接以串行访问",
                    src.id
                ));
            }
        }
        for a in &self.assets {
            if a.name.is_empty()
                || ![&a.name, &a.site, &a.line, &a.model]
                    .into_iter()
                    .all(|x| label(x))
            {
                return Err(format!("设备 {} 的名称或位置不合规", a.id));
            }
        }
        let mut names = HashSet::new();
        let mut ids = HashSet::new();
        let mut mappings = HashMap::new();
        let mut pi_clients = HashMap::new();
        let mut used_assets = HashSet::new();
        let mut used_sources = HashSet::new();
        let mut out = vec![];
        for g in &self.groups {
            let src = self
                .connections
                .iter()
                .find(|s| s.id == g.connection_id)
                .ok_or_else(|| format!("组 {} 引用了不存在的连接", g.id))?;
            let a = self
                .assets
                .iter()
                .find(|a| a.id == g.asset_id)
                .ok_or_else(|| format!("组 {} 引用了不存在的设备", g.id))?;
            if !used_sources.insert(&src.id) && (src.is_mqtt() || src.protocol == "tcp-frame") {
                return Err(format!(
                    "订阅或定长帧连接 {} 只能绑定一个组，请在组内选多个字段",
                    src.id
                ));
            }
            used_assets.insert(&a.id);
            for t in &g.points {
                if !ids.insert((&a.id, &t.id)) {
                    return Err(format!("设备 {} 的测点 ID {} 重复", a.id, t.id));
                }
                let words = if matches!(t.kind.as_str(), "u32" | "i32" | "f32") {
                    2
                } else {
                    1
                };
                let width = if src.protocol == "s7" {
                    words * 2
                } else if src.is_modbus() {
                    words
                } else {
                    1
                };
                for extra in 0..width {
                    let offset = t.offset.map(|n| u32::from(n) + extra);
                    let key = (&src.id, g.station, g.function, g.db, offset, &t.key);
                    if let Some(other) = mappings.insert(key, &g.id) {
                        return Err(format!(
                            "组 {other} 和 {} 重复读取同一地址，请核对 {} 的起点与宽度",
                            g.id, t.id
                        ));
                    }
                }
            }
            let mut d = self
                .channel(src, a, g)
                .map_err(|e| format!("组 {}，{e}", g.id))?;
            if !names.insert(d.name.clone()) {
                return Err(format!("设备和组的显示名称重复，请区分 {}", g.id));
            }
            if src.protocol == "pi-web-api" {
                let client = pi_clients
                    .entry(src.id.clone())
                    .or_insert_with(|| Arc::new(crate::pi::Client::new()));
                Arc::get_mut(d.plan.as_mut().unwrap()).unwrap().pi = Some(client.clone());
            }
            let meta = json!({"title":d.name,"group":if a.line.is_empty(){"现场工程"}else{&a.line},"id":"plc","keywords":format!("{} {} {} {}",a.name,a.model,src.protocol,g.id),"asset":a,"source":src,"group_id":g.id});
            out.push(Channel::new(d, Arc::new(AtomicU8::new(0)), meta));
        }
        if used_assets.len() != self.assets.len() || used_sources.len() != self.connections.len() {
            return Err("存在未绑定的连接或设备，请补全采集组".into());
        }
        for src in &self.connections {
            let mut nominal = 0.;
            let mut serial_min = 0.;
            for p in out
                .iter()
                .filter_map(|c| c.dev.plan.as_ref())
                .filter(|p| p.source.id == src.id)
            {
                let rate = 1000. / p.group.period_ms as f64;
                nominal += rate * p.requests() as f64;
                if src.protocol == "modbus-rtu" && !src.sample() {
                    for part in &p.parts {
                        let bytes = 13
                            + if part.fc <= 2 {
                                part.count.div_ceil(8)
                            } else {
                                part.count * 2
                            };
                        serial_min += (bytes as f64 + 7.) * 11. / src.baud as f64 * rate;
                    }
                }
            }
            if src.max_reads_per_sec > 0 && nominal > src.max_reads_per_sec as f64 + 1e-9 {
                return Err(format!(
                    "连接 {} 计划每秒 {nominal:.2} 次读取，超过设定上限 {}，请延长周期或合并连续段",
                    src.id, src.max_reads_per_sec
                ));
            }
            if serial_min > 1. {
                return Err(format!(
                    "串口 {} 帧传输时间已超过可用周期，请降低频率",
                    src.id
                ));
            }
        }
        if ids.len() > 20000 {
            return Err("超过 20,000 个测点，请按产线拆分工程".into());
        }
        Ok(out)
    }

    fn channel(&self, src: &Source, a: &Asset, g: &Group) -> R<Device> {
        if !label(&g.name) || !(100..=60000).contains(&g.period_ms) {
            return Err("周期需 100–60000 ms，组名最多 48 字".into());
        }
        if g.max_age_ms != 0
            && (!(100..=86400000).contains(&g.max_age_ms)
                || g.max_age_ms < g.period_ms
                || !(src.protocol == "opc-ua"
                    || src.is_mqtt()
                    || matches!(
                        src.protocol.as_str(),
                        "http-json" | "pi-web-api" | "https-json"
                    )))
        {
            return Err("源时间窗需不小于采集周期且不超过 24 小时，仅适用于有源时间的协议".into());
        }
        if src.protocol == "pi-web-api"
            && (g.points.len() > 8 || g.period_ms < 1000 || g.max_age_ms == 0)
        {
            return Err(
                "PI 每组最多 8 个已授权 WebId，周期至少 1000 ms，需显式设定过期时间".into(),
            );
        }
        if !(1..=125).contains(&g.points.len()) {
            return Err("每组需要 1–125 个测点".into());
        }
        distinct(g.points.iter().map(|t| t.id.as_str()), "测点")?;
        if !g.mode.is_empty()
            && !(src.protocol == "opc-ua" && matches!(g.mode.as_str(), "read" | "subscribe"))
        {
            return Err("仅 OPC UA 组支持 read 批读或 subscribe 订阅".into());
        }
        let s7 = src.protocol == "s7";
        let regs = src.is_modbus() || s7;
        if !src.is_modbus() && (g.function != 0 || g.station != 0) || !s7 && g.db != 0 {
            return Err("请移除所选协议不使用的站号、功能码或 DB 号".into());
        }
        if src.is_modbus()
            && (!(1..=4).contains(&g.function)
                || g.station == 0
                || src.protocol == "modbus-rtu" && g.station > 247)
        {
            return Err("Modbus 仅允许只读 FC01–04 和非广播站号，RTU 站号 1–247".into());
        }
        if s7 && g.db == 0 {
            return Err("S7 需指定非零数据块 DB 编号".into());
        }
        let framed = src.protocol == "tcp-frame";
        if framed != g.frame.is_some() {
            return Err("请为 TCP 定长帧单独提供已调试的帧定义和样本".into());
        }
        let wire = if let Some(spec) = &g.frame {
            if spec.document.trim().is_empty()
                || spec.document.chars().count() > 96
                || spec.document.chars().any(char::is_control)
                || g.period_ms < 500
                || spec.header.len() > 64
                || spec.checksum.len() > 10
            {
                return Err("请核对帧来源和帧头，每次连接只收一帧，周期至少 500 ms".into());
            }
            Some(crate::wire::Frame {
                size: spec.size,
                prefix: crate::forge::unhex(&spec.header)?,
                check: spec.checksum.clone(),
            })
        } else {
            None
        };
        let mut group = g.clone();
        if regs {
            group.points.sort_by_key(|t| t.offset)
        }
        let mut names = HashSet::new();
        let mut points = vec![];
        let mut spans: Vec<(u16, u16, usize, usize)> = vec![];
        for (i, t) in group.points.iter().enumerate() {
            if !names.insert(&t.name)
                || t.name.is_empty()
                || t.unit.is_empty()
                || !label(&t.name)
                || !label(&t.unit)
                || t.name.len() + t.unit.len() > 144
            {
                return Err(format!("测点 {} 名称重复或名称、单位缺失/过长", t.id));
            }
            if !matches!(t.semantic.as_str(), "" | "gauge" | "state" | "counter") {
                return Err(format!(
                    "测点 {} 不能用轮询保证捕获短脉冲或事件，请由 PLC 锁存或改接累计计数器",
                    t.id
                ));
            }
            if t.semantic == "counter" && (t.kind == "bool" || t.scale <= 0.)
                || t.kind == "bool" && (t.scale != 1. || t.bias != 0.)
                || t.scale == 0.
                || !t.scale.is_finite()
                || !t.bias.is_finite()
                || t.min.zip(t.max).is_some_and(|(l, h)| l > h)
            {
                return Err(format!("测点 {} 的类型、量程或倍率无效", t.id));
            }
            if src.sample()
                && src.is_modbus()
                && t.origin.as_ref().and_then(|o| o.example.as_ref()).is_none()
            {
                return Err(format!("{} 缺少独立对照样本，不能添加为模拟设备", t.name));
            }
            if let Some(origin) = &t.origin {
                if !src.is_modbus() {
                    return Err("手册提取记录仅适用于 Modbus".into());
                }
                origin
                    .validate(t, g.function)
                    .map_err(|e| format!("测点 {}，{e}", t.id))?;
            }
            if framed {
                let at = t.offset.ok_or("定长帧请填写字节偏移")?;
                if !t.key.is_empty()
                    || t.bias != 0.
                    || t.name.trim() != t.name
                    || t.unit.trim() != t.unit
                {
                    return Err(format!("{} 定长帧不使用路径、偏置和首尾空格", t.id));
                }
                points.push(crate::bus::Point {
                    key: String::new(),
                    name: t.name.clone(),
                    unit: t.unit.clone(),
                    offset: at,
                    kind: t.kind.clone(),
                    order: t.order.clone(),
                    scale: t.scale,
                    bias: 0.,
                });
            } else if regs {
                let at = t.offset.ok_or_else(|| format!("{} 需要零基偏移", t.id))?;
                let width = match t.kind.as_str() {
                    "bool" if !s7 => 1,
                    "u16" | "i16" => 1,
                    "u32" | "i32" | "f32" => 2,
                    _ => return Err(format!("{} 为不支持的寄存器类型", t.id)),
                };
                if !t.key.is_empty() || !s7 && g.function <= 2 && t.kind != "bool" {
                    return Err(format!("{} 类型或地址与功能码冲突", t.id));
                }
                let len = if s7 { width * 2 } else { width };
                let max = if s7 { 200 } else { 125 };
                if at as u32 + len as u32 > 65536 {
                    return Err(format!("{} 越过地址上限", t.id));
                }
                if let Some(span) = spans.last_mut() {
                    let end = span.0 as u32 + span.1 as u32;
                    if (at as u32) < end {
                        return Err(format!("{} 占用地址与上一测点重叠", t.id));
                    }
                    if end == at as u32 && span.1 + len <= max {
                        span.1 += len;
                        span.3 += 1;
                        continue;
                    }
                }
                spans.push((at, len, i, i + 1))
            } else {
                if t.offset.is_some()
                    || t.key.is_empty()
                    || t.key.len() > 180
                    || t.key.chars().any(char::is_control)
                    || !t.order.is_empty()
                    || !matches!(t.kind.as_str(), "number" | "bool")
                {
                    return Err(format!(
                        "{} 需明确 key 及 number/bool 类型，无需寄存器地址或字节序",
                        t.id
                    ));
                }
                if src.protocol == "pi-web-api"
                    && (!t
                        .key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                        || t.scale != 1.
                        || t.bias != 0.)
                {
                    return Err(format!(
                        "{} 需要已授权 WebId 和原工程单位，PI 不重复应用倍率或偏置",
                        t.id
                    ));
                }
                if src.protocol == "opc-ua" {
                    crate::ua::validate_node(&t.key).map_err(|e| format!("{}，{e}", t.id))?;
                }
                if matches!(
                    src.protocol.as_str(),
                    "mqtt-json" | "http-json" | "https-json"
                ) && !t.key.starts_with('/')
                {
                    return Err(format!("{} 需以 / 开始的 JSON 指针", t.id));
                }
                points.push(crate::bus::Point {
                    key: t.key.clone(),
                    name: t.name.clone(),
                    unit: t.unit.clone(),
                    offset: i as u16,
                    kind: t.kind.clone(),
                    order: String::new(),
                    scale: t.scale,
                    bias: t.bias,
                });
            }
        }
        let addr = src.socket()?;
        let mut parts = vec![];
        for (at, len, l, r) in spans {
            let mut ps = vec![];
            for t in &group.points[l..r] {
                let mut v = serde_json::to_value(t).unwrap();
                if t.order.is_empty() {
                    v.as_object_mut().unwrap().remove("order");
                }
                if s7 {
                    v["offset"] = json!((t.offset.unwrap() - at) / 2)
                }
                ps.push(v)
            }
            if s7
                && group.points[l..r]
                    .iter()
                    .any(|t| (t.offset.unwrap() - at) % 2 != 0)
            {
                return Err("S7 字偏移不连续，请检查 DB 字节地址".into());
            }
            let spec = json!({"name":g.id,"endpoint":addr.to_string(),"function":if s7{3}else{g.function},"station":g.station,"start":if s7{0}else{at},"count":if s7{len/2}else{len},"points":ps,"period_ms":g.period_ms.max(500)});
            let mut d = Device::parse(&spec, false).map_err(|e| format!("地址 {at}，{e}"))?;
            d.interval = g.period_ms;
            if s7 {
                d.path = at.to_string()
            }
            for (i, p) in d.points.iter().enumerate() {
                let mut point = p.clone();
                if s7 {
                    point.offset = group.points[l + i].offset.unwrap()
                }
                points.push(point)
            }
            parts.push(d)
        }
        if parts.len() > 32 {
            return Err("每组最多 32 个明确地址段，请按周期拆组".into());
        }
        if matches!(src.protocol.as_str(), "http-json" | "https-json") && src.path.is_empty() {
            return Err("HTTP JSON 需要固定路径".into());
        }
        let suffix = if g.name.is_empty() { &g.id } else { &g.name };
        let name = format!("{} · {suffix}", a.name);
        let start = if framed { 0 } else { points[0].offset };
        let count = if let Some(spec) = &wire {
            let fields: Vec<_> = points
                .iter()
                .map(|p| crate::wire::Field {
                    name: p.name.clone(),
                    unit: p.unit.clone(),
                    offset: p.offset as usize,
                    kind: p.kind.clone(),
                    order: p.order.clone(),
                    scale: p.scale,
                })
                .collect();
            spec.validate(&fields)?;
            crate::forge::verify_samples(spec, &fields, &g.frame.as_ref().unwrap().samples)?;
            spec.size as u16
        } else if regs {
            parts.iter().map(|p| p.count).sum::<u16>() * if s7 { 2 } else { 1 }
        } else {
            points.len() as u16
        };
        let ids: Vec<_> = group.points.iter().map(|t| t.id.clone()).collect();
        let segments = parts
            .iter()
            .map(|p| {
                if s7 {
                    json!({"start":p.path.parse::<u16>().unwrap(),"count":p.count*2})
                } else {
                    json!({"start":p.start,"count":p.count})
                }
            })
            .collect::<Vec<_>>();
        let mut profile = json!({"name":name,"protocol":src.protocol,"endpoint":src.endpoint,"period_ms":g.period_ms,"path":src.path,"bench":false,
            "station":g.station,"function":g.function,"start":start,"count":count,"segments":segments,
            "project_id":self.project_id,"revision":self.revision,"asset_id":a.id,"asset_name":a.name,"connection_id":src.id,"group_id":g.id,
            "source":src,"mode":g.mode,"db":g.db,"max_age_ms":g.max_age_ms,"points":group.points});
        for (v, p) in profile["points"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .zip(&points)
        {
            if regs {
                v["order"] = json!(p.order)
            }
        }
        if let Some(spec) = &g.frame {
            for k in ["size", "header", "checksum"] {
                profile[k] = json!(spec)[k].clone();
            }
            profile["evidence"] = json!({"document":spec.document,"digest":crate::archive::hash(spec.samples.as_bytes()),"count":spec.samples.lines().filter(|s|!s.trim().is_empty()).count()});
        }
        let key = crate::archive::hash(&serde_json::to_vec(&profile).unwrap());
        profile["fingerprint"] = json!(key);
        if profile.to_string().len() > 65536 {
            return Err("单组描述超过 64 KiB，请拆组".into());
        }
        Ok(Device {
            name,
            addr,
            station: g.station,
            fc: g.function,
            start,
            count,
            interval: g.period_ms,
            points,
            bench: false,
            path: src.path.clone(),
            wire,
            plan: Some(Arc::new(Plan {
                pi: None,
                source: src.clone(),
                group,
                asset: a.clone(),
                profile,
                parts,
                key,
                tag_ids: ids,
                revision: self.revision,
                project: self.project_id.clone(),
            })),
        })
    }
}
pub fn matches_profile(d: &Device, v: &Value) -> bool {
    if v["bench"] != d.bench {
        return false;
    }
    if let Some(plan) = &d.plan {
        let mut candidate = v.clone();
        if let Some(points) = candidate["points"].as_array_mut() {
            for point in points {
                for k in ["scale", "bias", "min", "max"] {
                    if let Some(x) = point[k].as_f64() {
                        point[k] = json!(x)
                    }
                }
            }
        }
        candidate == plan.profile
    } else {
        Device::parse(v, d.bench).is_ok_and(|p| p.public() == d.public())
    }
}
pub fn protocol(d: &Device) -> &str {
    d.plan
        .as_ref()
        .map(|p| p.source.protocol.as_str())
        .unwrap_or_else(|| {
            if d.wire.is_some() {
                "tcp-frame"
            } else if d.fc == 0 {
                "http-json"
            } else {
                "modbus-tcp"
            }
        })
}
pub fn asset(d: &Device) -> &str {
    d.plan
        .as_ref()
        .map(|p| p.asset.id.as_str())
        .unwrap_or(&d.name)
}
pub fn asset_name(d: &Device) -> &str {
    d.plan
        .as_ref()
        .map(|p| p.asset.name.as_str())
        .unwrap_or(&d.name)
}
pub fn key(d: &Device) -> String {
    d.plan
        .as_ref()
        .map(|p| p.key.clone())
        .unwrap_or_else(|| crate::archive::hash(&serde_json::to_vec(&d.public()).unwrap()))
}
