//! One exact topic per group. The runtime consumes publishes continuously,
//! while the acquisition clock records the most recent bounded snapshot.
//! No publish path, commands, wildcard discovery or retained-state replay.
use crate::{
    acquire::Sample,
    bus::R,
    collect::now,
    field::{Plan, Tag},
};
use prost::Message;
use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::task::JoinHandle;
#[derive(Clone, PartialEq, Message)]
struct Payload {
    #[prost(uint64, optional, tag = "1")]
    timestamp: Option<u64>,
    #[prost(message, repeated, tag = "2")]
    metrics: Vec<Metric>,
    #[prost(uint64, optional, tag = "3")]
    seq: Option<u64>,
}
#[derive(Clone, PartialEq, Message)]
struct Metric {
    #[prost(string, optional, tag = "1")]
    name: Option<String>,
    #[prost(uint64, optional, tag = "2")]
    alias: Option<u64>,
    #[prost(uint64, optional, tag = "3")]
    timestamp: Option<u64>,
    #[prost(uint32, optional, tag = "4")]
    datatype: Option<u32>,
    #[prost(bool, optional, tag = "5")]
    historical: Option<bool>,
    #[prost(bool, optional, tag = "6")]
    transient: Option<bool>,
    #[prost(bool, optional, tag = "7")]
    null: Option<bool>,
    #[prost(oneof = "Scalar", tags = "10,11,12,13,14")]
    scalar: Option<Scalar>,
}
#[derive(Clone, PartialEq, prost::Oneof)]
enum Scalar {
    #[prost(uint32, tag = "10")]
    Int(u32),
    #[prost(uint64, tag = "11")]
    Long(u64),
    #[prost(float, tag = "12")]
    Float(f32),
    #[prost(double, tag = "13")]
    Double(f64),
    #[prost(bool, tag = "14")]
    Bool(bool),
}
#[derive(Default)]
struct Birth {
    alias: HashMap<u64, String>,
    types: HashMap<String, u32>,
    last: Option<u64>,
}
fn scalar(m: &Metric, t: u32) -> Value {
    match (t, m.scalar.as_ref()) {
        (1, Some(Scalar::Int(x))) => json!(*x as i8),
        (2, Some(Scalar::Int(x))) => json!(*x as i16),
        (3, Some(Scalar::Int(x))) => json!(*x as i32),
        (4, Some(Scalar::Long(x))) => json!(*x as i64),
        (5, Some(Scalar::Int(x))) if *x <= 255 => json!(x),
        (6, Some(Scalar::Int(x))) if *x <= 65535 => json!(x),
        (7, Some(Scalar::Int(x))) => json!(x),
        (8, Some(Scalar::Long(x))) => json!(x),
        (9, Some(Scalar::Float(x))) => json!(x),
        (10, Some(Scalar::Double(x))) => json!(x),
        (11, Some(Scalar::Bool(x))) => json!(x),
        _ => Value::Null,
    }
}
impl Birth {
    fn packet(
        &mut self,
        kind: &str,
        bytes: &[u8],
        tags: &[Tag],
        previous: &[Sample],
    ) -> R<Vec<Sample>> {
        if matches!(kind, "DDEATH" | "NDEATH" | "NBIRTH") {
            *self = Self::default();
            return Err("设备离线或节点已重启，等待新的 DBIRTH".into());
        }
        let birth = kind == "DBIRTH";
        if birth {
            *self = Self::default()
        }
        let body = Payload::decode(bytes).map_err(|_| "Sparkplug 数据格式无效")?;
        if body.metrics.len() > 2048 || body.seq.is_some_and(|n| n > 255) {
            return Err("Sparkplug 消息超过接入上限".into());
        }
        if !birth && body.seq.is_some() && self.last == body.seq {
            return Ok(previous.to_vec());
        }
        let mut out = if !birth && previous.len() == tags.len() {
            previous.to_vec()
        } else {
            vec![Sample::bad("missing"); tags.len()]
        };
        let mut seen = std::collections::HashSet::new();
        for m in &body.metrics {
            if m.historical == Some(true) || m.transient == Some(true) {
                continue;
            }
            let name = if let Some(n) = &m.name {
                if birth {
                    if let Some(k) = m.alias {
                        if self.alias.insert(k, n.clone()).is_some() {
                            return Err("DBIRTH 中有重复别名".into());
                        }
                    }
                    if let Some(t) = m.datatype {
                        self.types.insert(n.clone(), t);
                    }
                } else if let Some(a) = m.alias {
                    if self.alias.get(&a).is_some_and(|v| v != n) {
                        return Err("Sparkplug 别名与名称冲突".into());
                    }
                }
                n
            } else {
                m.alias
                    .and_then(|a| self.alias.get(&a))
                    .ok_or("Sparkplug 别名未建立，等待 DBIRTH")?
            };
            let Some(i) = tags.iter().position(|t| &t.key == name) else {
                continue;
            };
            if !seen.insert(i) {
                return Err("同一 Sparkplug 消息测点重复".into());
            }
            let typ = m
                .datatype
                .or_else(|| self.types.get(name).copied())
                .unwrap_or_default();
            let mut s = Sample::number(&tags[i], scalar(m, typ), m.timestamp.or(body.timestamp));
            if m.null == Some(true) {
                s.reject("missing")
            }
            out[i] = s;
        }
        self.last = body.seq;
        Ok(out)
    }
}
struct Feed {
    latest: Vec<Sample>,
    issue: Option<String>,
}
pub struct Link {
    feed: Arc<Mutex<Feed>>,
    task: JoinHandle<()>,
}
impl Drop for Link {
    fn drop(&mut self) {
        self.task.abort()
    }
}
fn subscribe(p: Arc<Plan>) -> R<Link> {
    let addr = p.source.socket()?;
    let mut options = MqttOptions::new(
        format!("ob-{}-{}", &p.key[..12], std::process::id()),
        addr.ip().to_string(),
        addr.port(),
    );
    options
        .set_keep_alive(Duration::from_secs(12))
        .set_max_packet_size(131072, 4096);
    if p.source.security == "tls" {
        options.set_transport(Transport::Tls(TlsConfiguration::Native));
    }
    if let Some((u, pw)) = p.source.credential_keys()? {
        options.set_credentials(u, pw);
    }
    let (client, mut event) = AsyncClient::new(options, 16);
    event.network_options.set_connection_timeout(4);
    let spark = p.source.protocol == "sparkplug-b";
    let topic = &p.source.topic;
    let mut topics = vec![topic.clone()];
    if spark {
        let t: Vec<_> = topic.split('/').collect();
        for k in ["DBIRTH", "DDEATH", "NBIRTH", "NDEATH"] {
            let mut v = format!("spBv1.0/{}/{}/{}", t[1], k, t[3]);
            if k.starts_with('D') {
                v.push('/');
                v.push_str(t[4])
            }
            topics.push(v)
        }
    }
    for t in &topics {
        client
            .try_subscribe(t, QoS::AtLeastOnce)
            .map_err(|_| "MQTT 创建订阅失败")?;
    }
    let feed = Arc::new(Mutex::new(Feed {
        latest: vec![],
        issue: None,
    }));
    let data = feed.clone();
    let task = crate::ua::runtime()?.spawn(async move {
        let _owner = client;
        let mut birth = Birth::default();
        loop {
            match event.poll().await {
                Ok(Event::Incoming(Packet::Publish(msg))) => {
                    if msg.retain || !topics.contains(&msg.topic) {
                        continue;
                    }
                    let result = if spark {
                        let kind = msg.topic.split('/').nth(2).unwrap_or("");
                        let f = data.lock().unwrap();
                        birth.packet(kind, &msg.payload, &p.group.points, &f.latest)
                    } else {
                        serde_json::from_slice(&msg.payload)
                            .map(|val| crate::acquire::from_json(&p, &val))
                            .map_err(|_| "MQTT 消息不是有效 JSON".into())
                    };
                    let mut f = data.lock().unwrap();
                    match result {
                        Ok(s) => {
                            f.latest = s;
                            f.issue = None
                        }
                        Err(e) => {
                            f.latest.clear();
                            f.issue = Some(e);
                            if spark {
                                birth = Birth::default()
                            }
                        }
                    }
                }
                Ok(Event::Incoming(Packet::SubAck(a)))
                    if a.return_codes
                        .contains(&rumqttc::SubscribeReasonCode::Failure) =>
                {
                    data.lock().unwrap().issue = Some("MQTT 代理未授权该主题".into());
                    break;
                }
                Ok(_) => (),
                Err(_) => {
                    data.lock().unwrap().issue =
                        Some("MQTT 连接中断，请核对地址、证书和只读权限".into());
                    break;
                }
            }
        }
    });
    Ok(Link { feed, task })
}
pub fn read(state: &mut Option<Link>, p: &Arc<Plan>) -> R<Vec<Sample>> {
    if state.as_ref().is_some_and(|link| link.task.is_finished()) {
        let old = state.take().unwrap();
        let reason = old
            .feed
            .lock()
            .unwrap()
            .issue
            .clone()
            .unwrap_or_else(|| "MQTT 连接已关闭".into());
        return Err(reason);
    }
    if state.is_none() {
        *state = Some(subscribe(p.clone())?)
    }
    let f = state.as_ref().unwrap().feed.lock().unwrap();
    if let Some(reason) = &f.issue {
        return Err(reason.clone());
    }
    if f.latest.is_empty() {
        return Ok(vec![Sample::bad("awaiting_message"); p.group.points.len()]);
    }
    let mut samples = f.latest.clone();
    let max = if p.group.max_age_ms > 0 {
        p.group.max_age_ms
    } else {
        (3 * p.group.period_ms).max(2000)
    };
    let ts = now();
    for s in &mut samples {
        if ts.saturating_sub(s.received) > max {
            s.reject("expired")
        }
    }
    Ok(samples)
}
