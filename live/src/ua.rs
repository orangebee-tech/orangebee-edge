//! OPC UA client. No writes, calls, node management or implicit trust. Constrain
//! discovery to the exact reviewed endpoint, including the path.
use crate::{
    acquire::Sample,
    bus::R,
    field::{Plan, Source},
};
use futures_util::StreamExt;
use opcua::client::{SessionActivity, SessionPollResult, SubscriptionActivity};
use opcua::{
    client::{ClientBuilder, IdentityToken, Session},
    types::{
        BrowseDescription, BrowseDirection, DataValue, MessageSecurityMode, NodeId, ReadValueId,
        ReferenceTypeId, StatusCode, TimestampsToReturn, UserTokenType, Variant,
    },
};
use serde_json::{json, Value};
use std::time::Instant;
use std::{
    path::PathBuf,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{runtime::Runtime, task::JoinHandle, time::timeout};
const WAIT: Duration = Duration::from_secs(4);
pub fn runtime() -> R<&'static Runtime> {
    static RT: OnceLock<Option<Runtime>> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .ok()
    })
    .as_ref()
    .ok_or_else(|| "无法启动异步协议运行时".into())
}
pub fn validate_node(s: &str) -> R<NodeId> {
    let id = s
        .parse::<NodeId>()
        .map_err(|_| "节点需明确 NodeId，如 ns=2;s=Line.Temp")?;
    if id == NodeId::null() || s.len() > 180 || s.chars().any(char::is_control) {
        return Err("无效或过长的 NodeId".into());
    }
    Ok(id)
}
pub struct Link {
    session: Arc<Session>,
    loop_task: JoinHandle<StatusCode>,
    last_publish: Arc<Mutex<Instant>>,
    subscriptions: std::collections::HashMap<String, Feed>,
}
impl Drop for Link {
    fn drop(&mut self) {
        let abort = self.loop_task.abort_handle();
        let s = self.session.clone();
        if let Ok(rt) = runtime() {
            rt.spawn(async move {
                let _ = timeout(Duration::from_millis(550), s.disconnect()).await;
                abort.abort();
            });
        } else {
            abort.abort()
        }
    }
}
async fn connect(src: &Source) -> R<Link> {
    let secure = src.security == "Basic256Sha256";
    let mode = if secure {
        MessageSecurityMode::SignAndEncrypt
    } else {
        MessageSecurityMode::None
    };
    let auth = src.credential_keys()?;
    let token = if auth.is_some() {
        UserTokenType::UserName
    } else {
        UserTokenType::Anonymous
    };
    let identity = match auth {
        Some((user, pass)) => IdentityToken::UserName(user, pass.into()),
        None => IdentityToken::Anonymous,
    };
    let dir = std::env::var_os("OB_UA_PKI_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("OB_EDGE_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."))
                .join("pki")
        });
    let path = dir.join(&src.id);
    let url = format!("opc.tcp://{}{}", src.endpoint, src.path);
    let uri = std::env::var("OB_UA_APP_URI").unwrap_or_else(|_| "urn:orangebee:edge".into());
    let mut client = ClientBuilder::new()
        .application_name("OrangeBee Edge")
        .application_uri(uri)
        .pki_dir(path)
        .create_sample_keypair(false)
        .regenerate_unusable_keypair(false)
        .trust_server_certs(false)
        .verify_server_certs(true)
        .keep_alive_interval(Duration::from_secs(2))
        .max_failed_keep_alive_count(1)
        .session_retry_limit(0)
        .session_timeout(30000)
        .request_timeout(WAIT)
        .max_array_length(32768)
        .max_string_length(65536)
        .max_message_size(2 * 1024 * 1024)
        .client()
        .map_err(|_| "OPC UA 客户端配置无效，请检查证书目录和应用 URI")?;
    let endpoints = client
        .get_server_endpoints_from_url(&url)
        .await
        .map_err(|_| "无法获取 OPC UA 端点，请核对路径和网络")?;
    let policy = format!(
        "http://opcfoundation.org/UA/SecurityPolicy#{}",
        src.security
    );
    let ep = endpoints
        .into_iter()
        .find(|ep| {
            let advertised = ep.endpoint_url.as_ref();
            advertised.trim_end_matches('/') == url.trim_end_matches('/')
                && ep.security_mode == mode
                && ep.security_policy_uri.as_ref() == policy
                && ep
                    .user_identity_tokens
                    .as_ref()
                    .is_some_and(|tokens| tokens.iter().any(|t| t.token_type == token))
        })
        .ok_or("服务器端点与已核地址、路径、安全策略或身份类型不一致")?;
    let (session, events) = client
        .connect_to_endpoint_directly(ep, identity)
        .map_err(|_| "OPC UA 创建会话失败，请核对安全策略和证书")?;
    // Observable transport loss must invalidate the cache immediately. Unchanged
    // data values are normal. Successful Publish keep-alives prove freshness.
    let last_publish = Arc::new(Mutex::new(Instant::now()));
    let beat = last_publish.clone();
    let loop_task = tokio::spawn(async move {
        let stream = events.enter();
        tokio::pin!(stream);
        while let Some(evt) = stream.next().await {
            match evt {
                Err(code)
                | Ok(
                    SessionPollResult::ConnectionLost(code)
                    | SessionPollResult::ReconnectFailed(code)
                    | SessionPollResult::SessionActivity(SessionActivity::KeepAliveFailed(code))
                    | SessionPollResult::Subscription(SubscriptionActivity::FatalFailure(code)),
                ) => return code,
                Ok(SessionPollResult::Subscription(SubscriptionActivity::Publish)) => {
                    *beat.lock().unwrap() = Instant::now()
                }
                _ => {}
            }
        }
        StatusCode::Good
    });
    let link = Link {
        session,
        loop_task,
        last_publish,
        subscriptions: Default::default(),
    };
    if !link.session.wait_for_connection().await {
        return Err("OPC UA 建立会话失败，请核对双向信任、证书有效期和只读账号".into());
    }
    Ok(link)
}
fn value(tag: &crate::field::Tag, v: DataValue) -> Sample {
    let status = v.status.unwrap_or(StatusCode::Good);
    let raw = match &v.value {
        Some(Variant::Boolean(b)) => json!(b),
        Some(Variant::Int64(x)) => json!(x),
        Some(Variant::UInt64(x)) => json!(x),
        Some(n) => json!(n.as_f64()),
        None => Value::Null,
    };
    let source = v
        .source_timestamp
        .and_then(|t| u64::try_from(t.as_chrono().timestamp_millis()).ok());
    let mut r = Sample::number(tag, raw, source);
    r.status = Some(status.bits());
    if !status.is_good() {
        r.reject(if status.is_uncertain() {
            "uncertain"
        } else {
            "bad_source"
        })
    }
    r
}
pub fn read(state: &mut Option<Link>, p: &Plan) -> R<Vec<Sample>> {
    let rt = runtime()?;
    let result = rt.block_on(async {
        timeout(WAIT + Duration::from_secs(3), async {
            if state.is_none() {
                *state = Some(connect(&p.source).await?)
            }
            let link = state.as_mut().unwrap();
            if link.loop_task.is_finished() {
                return Err("OPC UA 会话已断开，等待重建".into());
            }
            if p.group.mode == "subscribe" {
                return link.subscribed(p).await;
            }
            let ids: Vec<ReadValueId> = p
                .group
                .points
                .iter()
                .map(|t| validate_node(&t.key).map(Into::into))
                .collect::<R<_>>()?;
            let data = link
                .session
                .read(&ids, TimestampsToReturn::Both, 0.0)
                .await
                .map_err(|_| "OPC UA 批量读取失败")?;
            if data.len() != ids.len() {
                return Err("OPC UA 返回节点数量不符".into());
            }
            Ok(p.group
                .points
                .iter()
                .zip(data)
                .map(|(t, v)| value(t, v))
                .collect())
        })
        .await
        .unwrap_or_else(|_| Err("OPC UA 会话或读取超时".into()))
    });
    if result.is_err() {
        *state = None
    }
    result
}
pub fn browse(src: &Source, node: &str) -> R<Value> {
    let id = validate_node(node)?;
    runtime()?.block_on(async {
        timeout(WAIT+Duration::from_secs(3),async {
            let link=connect(src).await?;
            let desc=BrowseDescription{
                node_id:id,browse_direction:BrowseDirection::Forward,reference_type_id:ReferenceTypeId::HierarchicalReferences.into(),
                include_subtypes:true,node_class_mask:3,result_mask:63
            };
            let pages=link.session.browse(&[desc],200,None).await.map_err(|_|"OPC UA 节点浏览失败")?;
            let res=pages.first().filter(|r|r.status_code.is_good()).ok_or("节点不存在或禁止浏览")?;
            let mut rows=vec![];
            for r in res.references.iter().flatten().take(200){
                if r.node_id.server_index!=0{continue}
                rows.push(json!({"id":r.node_id.node_id.to_string(),"name":r.display_name.text.to_string().chars().take(96).collect::<String>(),"class":format!("{:?}",r.node_class)}))
            }
            Ok(json!({"node":node,"rows":rows,"truncated":rows.len()==200 || res.continuation_point.value.is_some()}))
        }).await.unwrap_or_else(|_|Err("浏览超时，核对服务器地址与证书信任".into()))
    })
}

// Monitored data is sampled at the group's engineering clock. This is not
// a lossless sequence-of-events logger. Preserve original notification times.
use opcua::client::{MonitoredItem, OnSubscriptionNotification};
use opcua::types::{MonitoredItemCreateRequest, StatusChangeNotification};
use std::sync::Mutex;
struct Sink {
    nodes: Vec<NodeId>,
    tags: Vec<crate::field::Tag>,
    values: Arc<Mutex<Latest>>,
}
struct Latest {
    items: Vec<Sample>,
    failed: bool,
}
struct Feed {
    id: u32,
    values: Arc<Mutex<Latest>>,
}
impl OnSubscriptionNotification for Sink {
    fn on_subscription_status_change(&mut self, v: StatusChangeNotification) {
        if !v.status.is_good() {
            self.values.lock().unwrap().failed = true;
        }
    }
    fn on_data_value(&mut self, v: DataValue, item: &MonitoredItem) {
        if let Some(i) = self
            .nodes
            .iter()
            .position(|n| *n == item.item_to_monitor().node_id)
        {
            let s = value(&self.tags[i], v);
            self.values.lock().unwrap().items[i] = s
        }
    }
}
impl Link {
    async fn subscribed(&mut self, p: &Plan) -> R<Vec<Sample>> {
        if !self.subscriptions.contains_key(&p.group.id) {
            let nodes = p
                .group
                .points
                .iter()
                .map(|t| validate_node(&t.key))
                .collect::<R<Vec<_>>>()?;
            let values = Arc::new(Mutex::new(Latest {
                items: vec![Sample::bad("awaiting_message"); nodes.len()],
                failed: false,
            }));
            let sink = Sink {
                nodes: nodes.clone(),
                tags: p.group.points.clone(),
                values: values.clone(),
            };
            if self.subscriptions.is_empty() {
                *self.last_publish.lock().unwrap() = Instant::now()
            }
            let id = self
                .session
                .create_subscription(
                    Duration::from_millis(p.group.period_ms.min(1000)),
                    30,
                    5,
                    0,
                    0,
                    true,
                    sink,
                )
                .await
                .map_err(|_| "服务器未接受订阅，请检查权限与订阅限制")?;
            let items: Vec<MonitoredItemCreateRequest> = nodes
                .into_iter()
                .map(|n| {
                    let mut req = MonitoredItemCreateRequest::from(n);
                    req.requested_parameters.sampling_interval = p.group.period_ms as f64;
                    req.requested_parameters.queue_size = 1;
                    req.requested_parameters.discard_oldest = true;
                    req
                })
                .collect();
            let added = self
                .session
                .create_monitored_items(id, TimestampsToReturn::Both, items)
                .await
                .map_err(|_| "无法添加 OPC UA 监视项")?;
            if added.len() != p.group.points.len() {
                return Err("监视项回执不完整".into());
            }
            for (i, entry) in added.iter().enumerate() {
                if !entry.result.status_code.is_good() {
                    let mut val = Sample::bad("bad_source");
                    val.status = Some(entry.result.status_code.bits());
                    values.lock().unwrap().items[i] = val;
                }
            }
            self.subscriptions
                .insert(p.group.id.clone(), Feed { id, values });
        }
        let feed = &self.subscriptions[&p.group.id];
        if !self
            .session
            .subscription_state()
            .lock()
            .subscription_ids()
            .is_some_and(|v| v.contains(&feed.id))
        {
            return Err("OPC UA 订阅已失效，请等待重建".into());
        }
        if self.loop_task.is_finished()
            || self.last_publish.lock().unwrap().elapsed() > Duration::from_secs(8)
        {
            return Err("OPC UA 订阅未收到保活或数据回执，等待重建".into());
        }
        let snap = feed.values.lock().unwrap();
        if snap.failed {
            return Err("OPC UA 订阅状态异常，已停止沿用旧值".into());
        }
        Ok(snap.items.clone())
    }
}
