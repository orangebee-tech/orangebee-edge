//! HTTP clients for reviewed industrial data sources. A DNS name is the TLS
//! identity only. The resolver always uses the IP and port approved on site.
use crate::{bus::R, field::Source};
use base64::Engine;
use serde_json::Value;
use std::{net::SocketAddrV4, sync::OnceLock, time::Duration};
use ureq::unversioned::{
    resolver::{ResolvedSocketAddrs, Resolver},
    transport::{DefaultConnector, NextTimeout},
};

#[derive(Debug)]
struct Fixed(SocketAddrV4);
impl Resolver for Fixed {
    fn resolve(
        &self,
        _uri: &ureq::http::Uri,
        _config: &ureq::config::Config,
        _timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let mut addrs = self.empty();
        addrs.push(self.0.into());
        Ok(addrs)
    }
}
pub fn validate(s: &Source) -> R<()> {
    if s.tls_name.is_empty() && s.ca_sha256.is_empty() {
        return Ok(());
    }
    if !matches!(s.protocol.as_str(), "pi-web-api" | "https-json") || s.security != "tls" {
        return Err("证书域名和 CA 指纹仅用于 PI HTTPS 和 HTTPS JSON".into());
    }
    let name = &s.tls_name;
    if !name.is_empty()
        && (name.len() > 253
            || !name.bytes().any(|c| c.is_ascii_alphabetic())
            || name.split('.').any(|label| {
                label.is_empty()
                    || label.len() > 63
                    || label.starts_with('-')
                    || label.ends_with('-')
                    || !label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            }))
    {
        return Err("证书域名请填写服务器 DNS 名称，不含协议、端口和路径".into());
    }
    if !s.ca_sha256.is_empty()
        && (s.ca_sha256.len() != 64 || !s.ca_sha256.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err("内部根证书需填写 64 位十六进制 SHA-256 指纹".into());
    }
    Ok(())
}
fn agent(s: &Source) -> R<ureq::Agent> {
    use ureq::tls::{Certificate, RootCerts, TlsConfig, TlsProvider};
    let roots = if !s.ca_sha256.is_empty() {
        // The administrator supplies the trust root, never the remote peer.
        let dir = std::env::var_os("OB_WEB_CA_DIR")
            .ok_or("请在服务端指定内部 CA 证书目录 OB_WEB_CA_DIR")?;
        let finger = s.ca_sha256.to_ascii_lowercase();
        let file = std::path::Path::new(&dir).join(format!("{finger}.der"));
        let data = std::fs::metadata(&file)
            .ok()
            .filter(|m| m.is_file() && m.len() <= 65536)
            .and_then(|_| std::fs::read(&file).ok())
            .ok_or("未找到已批准指纹对应的 DER 根证书")?;
        if crate::archive::hash(&data) != finger {
            return Err("内部 CA 文件与工程指定的指纹不符".into());
        }
        RootCerts::new_with_certs(&[Certificate::from_der(&data).to_owned()])
    } else {
        RootCerts::PlatformVerifier
    };
    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(roots)
        .build();
    let config = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(3)))
        .tls_config(tls)
        .https_only(s.security == "tls")
        .build();
    Ok(ureq::Agent::with_parts(
        config,
        DefaultConnector::default(),
        Fixed(s.socket()?),
    ))
}
#[derive(Default)]
pub struct Client(OnceLock<ureq::Agent>);
impl Client {
    pub fn get(&self, s: &Source, suffix: &str, limit: u64) -> R<Value> {
        let label = if s.protocol == "pi-web-api" {
            "PI"
        } else {
            "HTTPS JSON"
        };
        let scheme = if s.security == "tls" { "https" } else { "http" };
        let authority = if s.tls_name.is_empty() {
            s.endpoint.clone()
        } else {
            format!("{}:{}", s.tls_name, s.socket()?.port())
        };
        if self.0.get().is_none() {
            let _ = self.0.set(agent(s)?);
        }
        let mut req = self
            .0
            .get()
            .unwrap()
            .get(format!("{scheme}://{authority}{}{suffix}", s.path))
            .header("Accept", "application/json")
            .header("Cache-Control", "no-cache");
        if let Some((user, pass)) = s.credential_keys()? {
            if scheme != "https" || user.contains(':') || user.chars().any(char::is_control) {
                return Err("只读账号或安全策略无效".into());
            }
            let auth = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
            req = req.header("Authorization", format!("Basic {auth}"));
        }
        let mut resp = req.call().map_err(|e| match e {
            ureq::Error::StatusCode(401 | 403) => format!("{label} 拒绝访问，请核对只读授权"),
            ureq::Error::StatusCode(n) => format!("{label} 返回 HTTP {n}"),
            _ => format!("{label} 请求未完成，请核对端点、证书和超时"),
        })?;
        if resp.status() != 200 {
            return Err(format!("{label} 仅接受 HTTP 200，实际为 {}", resp.status()));
        }
        let buf = resp
            .body_mut()
            .with_config()
            .limit(limit)
            .read_to_vec()
            .map_err(|_| "响应过大或读取中断")?;
        let v: Value = serde_json::from_slice(&buf).map_err(|_| "响应必须为 JSON")?;
        if s.protocol == "pi-web-api" && (!v.is_object() || v.get("Errors").is_some()) {
            return Err("PI 返回异常对象".into());
        }
        Ok(v)
    }
}
