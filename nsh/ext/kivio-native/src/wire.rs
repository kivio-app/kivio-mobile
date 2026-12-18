use crate::crypto::{ProofKey, pin_host_public_key};
use crate::error::{
    Fault, RawJson, Row, RowExt, map_http_fault, now_secs, parse_object,
    parse_retry_after_seconds,
};
use crate::proxy::{NetworkProxyConfig, ParsedProxy, should_bypass_proxy};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use percent_encoding::percent_decode_str;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue, RETRY_AFTER};
use reqwest::redirect::Policy;
use rustls::pki_types::ServerName;
use serde_json::{Map, Value, json};
use std::sync::{Arc, Once, RwLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_socks::tcp::Socks5Stream;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, client_async_with_config};
use url::Url;

const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const MAX_WS_MESSAGE_BYTES: usize = 24 * 1024 * 1024;

static RUSTLS_INIT: Once = Once::new();

#[allow(deprecated)]
pub fn ensure_rustls_provider() {
    RUSTLS_INIT.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Validates and normalizes a mandatory HTTPS origin/subpath base URL (matches `Wire.swift:secureBase`).
pub fn secure_base(input: &str) -> Result<String, Fault> {
    let mut base = input.trim().to_owned();
    while base.ends_with('/') {
        base.pop();
    }
    if !base.to_ascii_lowercase().starts_with("https://") {
        return Err(Fault::new("HTTPS"));
    }
    if base.chars().any(|c| {
        c.is_whitespace() || (c as u32) < 32 || matches!(c, '\\' | '?' | '#' | '%' | '@')
    }) {
        return Err(Fault::new("HTTPS"));
    }
    // Check raw path BEFORE `Url::parse` normalizes `.` or `..` segments away.
    let after_scheme = &base[8..];
    if let Some(slash) = after_scheme.find('/') {
        let raw_path = &after_scheme[slash..];
        if raw_path.contains("//")
            || raw_path.split('/').any(|seg| seg == ".." || seg == ".")
        {
            return Err(Fault::new("HTTPS"));
        }
    }
    let mut url = Url::parse(&base).map_err(|_| Fault::new("HTTPS"))?;
    if url.scheme() != "https" {
        return Err(Fault::new("HTTPS"));
    }
    let host = url.host_str().ok_or_else(|| Fault::new("HTTPS"))?;
    if host.is_empty()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(Fault::new("HTTPS"));
    }
    let path = url.path().to_owned();
    if path.contains("//")
        || path.contains('%')
        || path.split('/').any(|seg| seg == ".." || seg == ".")
    {
        return Err(Fault::new("HTTPS"));
    }
    if let Some(port) = url.port()
        && port == 443
    {
        let _ = url.set_port(None);
    }
    let mut normalized = url.as_str().to_owned();
    while normalized.ends_with('/') {
        normalized.pop();
    }
    Ok(normalized)
}

/// Parses a Kivio pairing URL (`https://host[/path]#pair=<code-16-or-24-base64url>`).
/// Secret stays strictly in the URL fragment and is never sent in HTTP requests.
pub fn parse_pairing_url(input: &str) -> Result<(String, String), Fault> {
    let value = input.trim();
    if value.len() < 8 || !value[..8].eq_ignore_ascii_case("https://") {
        return Err(Fault::new("HTTPS"));
    }
    if value.len() > 4096 || value.bytes().any(|b| b < 32 || b == 127) {
        return Err(Fault::new("INVALID"));
    }
    let Some(hash_idx) = value.find("#pair=") else {
        // Also accept case-insensitive `#PAIR=`
        let lower = value.to_ascii_lowercase();
        let Some(ci_idx) = lower.find("#pair=") else {
            return Err(Fault::new("INVALID"));
        };
        return parse_pairing_parts(&value[..ci_idx], &value[ci_idx + 6..]);
    };
    parse_pairing_parts(&value[..hash_idx], &value[hash_idx + 6..])
}

fn parse_pairing_parts(raw_base: &str, raw_code: &str) -> Result<(String, String), Fault> {
    if raw_code.is_empty()
        || raw_code
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '&' | '#' | '?'))
    {
        return Err(Fault::new("INVALID"));
    }
    let base = secure_base(raw_base).map_err(|_| Fault::new("INVALID"))?;
    let code = percent_decode_str(raw_code)
        .decode_utf8()
        .map_err(|_| Fault::new("INVALID"))?
        .into_owned();
    if code.is_empty()
        || code
            .chars()
            .any(|c| c.is_whitespace() || (c as u32) < 32 || (c as u32) == 127 || matches!(c, '&' | '#' | '?'))
    {
        return Err(Fault::new("INVALID"));
    }
    Ok( (base, code) )
}

pub fn is_valid_pairing_code(code: &str) -> bool {
    let len = code.len();
    (len == 16 || len == 24)
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

struct WireInner {
    proxy_config: NetworkProxyConfig,
    parsed_proxy: Option<ParsedProxy>,
    active_client: Option<reqwest::Client>,
    direct_client: Option<reqwest::Client>,
}

/// HTTPS + WebSocket wire engine with strict HTTPS enforcement, custom HTTP/SOCKS5 proxy, and bypass support.
pub struct Wire {
    inner: RwLock<WireInner>,
}

impl Default for Wire {
    fn default() -> Self {
        Self::new(NetworkProxyConfig::system())
    }
}

impl Wire {
    pub fn new(proxy: NetworkProxyConfig) -> Self {
        ensure_rustls_provider();
        let parsed_proxy = if proxy.mode == "custom" {
            ParsedProxy::parse(&proxy.url)
        } else {
            None
        };
        Self {
            inner: RwLock::new(WireInner {
                proxy_config: proxy,
                parsed_proxy,
                active_client: None,
                direct_client: None,
            }),
        }
    }

    pub fn current_proxy(&self) -> NetworkProxyConfig {
        self.inner
            .read()
            .expect("wire lock")
            .proxy_config
            .clone()
    }

    pub fn configure_proxy(&self, next: NetworkProxyConfig) -> Result<(), Fault> {
        let parsed = if next.mode == "custom" {
            Some(ParsedProxy::parse(&next.url).ok_or_else(|| Fault::new("INVALID"))?)
        } else {
            None
        };
        let mut guard = self.inner.write().expect("wire lock");
        guard.proxy_config = next;
        guard.parsed_proxy = parsed;
        guard.active_client = None;
        guard.direct_client = None;
        Ok(())
    }

    fn build_client(
        config: &NetworkProxyConfig,
        parsed: Option<&ParsedProxy>,
        force_direct: bool,
    ) -> Result<reqwest::Client, Fault> {
        ensure_rustls_provider();
        let mut builder = reqwest::Client::builder()
            .redirect(Policy::none())
            .use_rustls_tls()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30));

        if force_direct || config.mode == "none" {
            builder = builder.no_proxy();
        } else if config.mode == "custom"
            && let Some(p) = parsed
        {
            builder = builder.no_proxy().proxy(p.to_reqwest_proxy()?);
        }
        // `mode == "system"` uses reqwest's default system/env proxy resolution.

        builder.build().map_err(|_| Fault::new("NETWORK"))
    }

    fn client_for(&self, url: &Url) -> Result<reqwest::Client, Fault> {
        let bypass_custom = {
            let guard = self.inner.read().expect("wire lock");
            guard.proxy_config.mode == "custom"
                && should_bypass_proxy(url.host_str(), &guard.proxy_config.bypass)
        };
        {
            let guard = self.inner.read().expect("wire lock");
            if bypass_custom {
                if let Some(ref c) = guard.direct_client {
                    return Ok(c.clone());
                }
            } else if let Some(ref c) = guard.active_client {
                return Ok(c.clone());
            }
        }

        let mut guard = self.inner.write().expect("wire lock");
        if bypass_custom {
            if let Some(ref c) = guard.direct_client {
                return Ok(c.clone());
            }
            let created = Self::build_client(&guard.proxy_config, None, true)?;
            guard.direct_client = Some(created.clone());
            Ok(created)
        } else {
            if let Some(ref c) = guard.active_client {
                return Ok(c.clone());
            }
            let created =
                Self::build_client(&guard.proxy_config, guard.parsed_proxy.as_ref(), false)?;
            guard.active_client = Some(created.clone());
            Ok(created)
        }
    }

    fn map_reqwest_error(err: &reqwest::Error) -> Fault {
        if let Some(status) = err.status()
            && status.as_u16() == 407
        {
            return Fault::with_status("PROXY_AUTH", 407);
        }
        let msg = err.to_string().to_ascii_lowercase();
        if msg.contains("407") || msg.contains("proxy authentication") {
            return Fault::with_status("PROXY_AUTH", 407);
        }
        if msg.contains("certificate")
            || msg.contains("tls")
            || msg.contains("ssl")
            || msg.contains("handshake")
            || msg.contains("invalid peer")
        {
            return Fault::new("HTTPS");
        }
        Fault::new("NETWORK")
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn request(
        &self,
        base: &str,
        path: &str,
        body: Option<&Row>,
        key: Option<&ProofKey>,
        token: Option<&str>,
        link: bool,
        binary: bool,
        timeout_secs: u64,
    ) -> Result<RawJson, Fault> {
        let full = format!("{base}{path}");
        let url = Url::parse(&full).map_err(|_| Fault::new("HTTPS"))?;
        if url.scheme() != "https" {
            return Err(Fault::new("HTTPS"));
        }

        let method = if body.is_some() { "POST" } else { "GET" };
        let mut headers = HeaderMap::new();
        headers.insert("X-Remote-Client", HeaderValue::from_static("1"));
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));

        if let Some(tok) = token {
            let prefix = if link { "Bearer " } else { "DPoP " };
            let val = HeaderValue::from_str(&format!("{prefix}{tok}"))
                .map_err(|_| Fault::new("INVALID"))?;
            headers.insert(AUTHORIZATION, val);
        }
        if let Some(k) = key {
            let dpop = k.sign_dpop(&url, method, token)?;
            let val = HeaderValue::from_str(&dpop).map_err(|_| Fault::new("INVALID"))?;
            headers.insert("DPoP", val);
        }

        let client = self.client_for(&url)?;
        let mut req = if body.is_some() {
            client.post(url.clone())
        } else {
            client.get(url.clone())
        };
        req = req.timeout(Duration::from_secs(timeout_secs));

        if let Some(payload) = body {
            let bytes =
                serde_json::to_vec(&Value::Object(payload.clone())).map_err(|_| Fault::new("INVALID"))?;
            if bytes.len() > MAX_REQUEST_BYTES {
                return Err(Fault::new("TOO_LARGE"));
            }
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            req = req.body(bytes);
        }

        let resp = req
            .headers(headers)
            .send()
            .await
            .map_err(|e| Self::map_reqwest_error(&e))?;

        let status = resp.status().as_u16();
        let retry_after = parse_retry_after_seconds(
            resp.headers().get(RETRY_AFTER).and_then(|v| v.to_str().ok()),
        );
        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();

        let bytes = resp.bytes().await.map_err(|e| Self::map_reqwest_error(&e))?;
        if !(200..=299).contains(&status) {
            let snippet = String::from_utf8_lossy(&bytes[..bytes.len().min(65536)]);
            return Err(map_http_fault(status, &snippet, link, retry_after));
        }
        if bytes.len() > MAX_RESPONSE_BYTES {
            return Err(Fault::new("TOO_LARGE"));
        }
        if binary && content_type == "application/octet-stream" {
            let encoded = STANDARD.encode(&bytes);
            let wrapped = serde_json::to_string(&json!({ "__rawBase64": encoded }))
                .map_err(|_| Fault::new("INVALID"))?;
            return Ok(RawJson(wrapped));
        }
        if content_type != "application/json" {
            return Err(Fault::new("INVALID"));
        }
        let text = String::from_utf8(bytes.to_vec()).map_err(|_| Fault::new("INVALID"))?;
        if text.is_empty() {
            return Err(Fault::new("INVALID"));
        }
        Ok(RawJson(text))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn json(
        &self,
        base: &str,
        path: &str,
        body: Option<&Row>,
        key: Option<&ProofKey>,
        token: Option<&str>,
        link: bool,
        timeout_secs: u64,
    ) -> Result<Row, Fault> {
        let raw = self
            .request(base, path, body, key, token, link, false, timeout_secs)
            .await?;
        parse_object(&raw.0)
    }

    pub async fn probe(&self, base: &str, expected: Option<&str>) -> Result<Row, Fault> {
        let desc = self
            .json(base, "/api/v1/descriptor", None, None, None, false, 30)
            .await?;
        let env = desc.text("environmentId")?;
        if let Some(exp) = expected
            && exp != env
        {
            return Err(Fault::new("MISMATCH"));
        }
        if desc.int("protocolVersion")? != 1 {
            return Err(Fault::new("UPGRADE"));
        }
        let platform = desc.obj("platform")?;
        let mut out = Map::new();
        out.insert("environmentId".into(), Value::String(env));
        out.insert(
            "serverVersion".into(),
            Value::String(desc.text("serverVersion")?),
        );
        out.insert("label".into(), Value::String(desc.text("label")?));
        out.insert("protocolVersion".into(), Value::from(1));
        out.insert(
            "capabilities".into(),
            Value::Object(desc.obj("capabilities")?.clone()),
        );
        out.insert(
            "platform".into(),
            json!({
                "os": platform.text("os")?,
                "arch": platform.text("arch")?,
                "machine": platform.opt_str("machine").unwrap_or(""),
            }),
        );
        Ok(out)
    }

    /// Reads the host's persisted public signing key over the authorized route via `device_push_key`
    /// and returns `"p256:" + b64url(sha256(publicKey))`.
    pub async fn host_key(&self, host: &Row) -> Result<Option<String>, Fault> {
        let grant = host.obj("grant")?;
        let has_full = grant
            .get("scopes")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().any(|v| v.as_str() == Some("environment:full")))
            .unwrap_or(false);
        if !has_full {
            return Ok(None);
        }
        let key = ProofKey::from_stored(&host.text("proof")?)?;
        let mut body = Map::new();
        body.insert("cmd".into(), Value::String("device_push_key".into()));
        body.insert("args".into(), Value::Object(Map::new()));
        let answer = self
            .json(
                &host.text("base")?,
                "/api/v1/rpc",
                Some(&body),
                Some(&key),
                Some(&grant.text("access")?),
                false,
                30,
            )
            .await?;
        let pub_key = answer.text("publicKey")?;
        let pin = pin_host_public_key(&pub_key)?;
        Ok(Some(pin))
    }

    /// Exchanges a bootstrap pairing/connect credential or renews an existing DPoP token via `/oauth/token`.
    pub async fn issue(&self, host: &Row, credential: &str, renew: bool) -> Result<Row, Fault> {
        let access_type = "urn:ietf:params:oauth:token-type:access_token";
        let key = ProofKey::from_stored(&host.text("proof")?)?;
        let mut body = Map::new();
        body.insert(
            "grant_type".into(),
            Value::String(
                if renew {
                    "urn:kivio:params:oauth:grant-type:dpop-renewal"
                } else {
                    "urn:ietf:params:oauth:grant-type:token-exchange"
                }
                .into(),
            ),
        );
        body.insert(
            "subject_token_type".into(),
            Value::String(
                if renew {
                    access_type
                } else {
                    "urn:kivio:params:oauth:token-type:environment-bootstrap"
                }
                .into(),
            ),
        );
        body.insert("subject_token".into(), Value::String(credential.to_owned()));
        body.insert(
            "requested_token_type".into(),
            Value::String(access_type.into()),
        );
        body.insert("client_label".into(), Value::String("Kivio Mobile".into()));
        body.insert(
            "client_device_type".into(),
            Value::String(client_device_type().into()),
        );
        body.insert("client_os".into(), Value::String(client_os().into()));

        let grant = self
            .json(
                &host.text("base")?,
                "/oauth/token",
                Some(&body),
                Some(&key),
                if renew { Some(credential) } else { None },
                false,
                30,
            )
            .await?;

        let ttl = grant.int("expires_in")?;
        if grant.text("token_type")? != "DPoP" || !(1..=86400).contains(&ttl) {
            return Err(Fault::new("INVALID"));
        }
        let scopes: Vec<Value> = grant
            .text("scope")?
            .split_whitespace()
            .map(|s| Value::String(s.to_owned()))
            .collect();

        let mut out = Map::new();
        out.insert("access".into(), Value::String(grant.text("access_token")?));
        out.insert("expires".into(), Value::from(now_secs() + ttl));
        out.insert(
            "sessionId".into(),
            Value::String(grant.text("sessionId")?),
        );
        out.insert("scopes".into(), Value::Array(scopes));
        Ok(out)
    }

    pub async fn fetch_preview(&self, base: &str, path: &str) -> Result<String, Fault> {
        if !path.starts_with("/api/v1/preview/signed/")
            || path
                .chars()
                .any(|c| c.is_whitespace() || (c as u32) < 32)
        {
            return Err(Fault::new("INVALID"));
        }
        let full = format!("{base}{path}");
        let url = Url::parse(&full).map_err(|_| Fault::new("INVALID"))?;
        if url.scheme() != "https" {
            return Err(Fault::new("INVALID"));
        }

        let mut headers = HeaderMap::new();
        headers.insert("X-Remote-Client", HeaderValue::from_static("1"));
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("text/html, text/plain, */*"),
        );

        let resp = self
            .client_for(&url)?
            .get(url)
            .timeout(Duration::from_secs(30))
            .headers(headers)
            .send()
            .await
            .map_err(|e| Self::map_reqwest_error(&e))?;

        let status = resp.status().as_u16();
        if status == 407 {
            return Err(Fault::with_status("PROXY_AUTH", 407));
        }
        if (300..=399).contains(&status) {
            return Err(Fault::with_status("REDIRECT", status));
        }
        let retry_after = parse_retry_after_seconds(
            resp.headers().get(RETRY_AFTER).and_then(|v| v.to_str().ok()),
        );
        if status == 429 {
            return Err(Fault::with_retry("RATE_LIMITED", 429, retry_after));
        }
        if !(200..=299).contains(&status) {
            return Err(Fault::with_retry(
                "NETWORK",
                status,
                if status == 503 { retry_after } else { None },
            ));
        }
        let bytes = resp.bytes().await.map_err(|e| Self::map_reqwest_error(&e))?;
        if bytes.len() > MAX_PREVIEW_BYTES {
            return Err(Fault::new("TOO_LARGE"));
        }
        String::from_utf8(bytes.to_vec()).map_err(|_| Fault::new("TOO_LARGE"))
    }

    pub async fn test_proxy(
        &self,
        candidate: NetworkProxyConfig,
        target: &str,
    ) -> Result<u64, Fault> {
        if candidate.mode == "custom" && ParsedProxy::parse(&candidate.url).is_none() {
            return Err(Fault::new("INVALID"));
        }
        let url = Url::parse(target).map_err(|_| Fault::new("HTTPS"))?;
        if url.scheme() != "https" || url.host_str().is_none() {
            return Err(Fault::new("HTTPS"));
        }
        let probe_wire = Wire::new(candidate);
        let client = probe_wire.client_for(&url)?;
        let start = Instant::now();
        let resp = client
            .get(url)
            .timeout(Duration::from_secs(15))
            .header("X-Remote-Client", "1")
            .send()
            .await
            .map_err(|e| Self::map_reqwest_error(&e))?;
        let elapsed = start.elapsed().as_millis() as u64;
        let status = resp.status().as_u16();
        if status == 407 {
            return Err(Fault::with_status("PROXY_AUTH", 407));
        }
        let retry_after = parse_retry_after_seconds(
            resp.headers().get(RETRY_AFTER).and_then(|v| v.to_str().ok()),
        );
        if status == 429 {
            return Err(Fault::with_retry("RATE_LIMITED", 429, retry_after));
        }
        if !(200..=299).contains(&status) {
            return Err(Fault::with_retry(
                "NETWORK",
                status,
                if status == 503 { retry_after } else { None },
            ));
        }
        Ok(elapsed.max(1))
    }

    /// Builds the authenticated `wss://<base>/ws/v1` URL with DPoP proof bound to `ticket`.
    pub fn build_ws_url(host: &Row, ticket: &str) -> Result<Url, Fault> {
        let https_url =
            Url::parse(&format!("{}/ws/v1", host.text("base")?)).map_err(|_| Fault::new("HTTPS"))?;
        let proof = ProofKey::from_stored(&host.text("proof")?)?.sign_dpop(
            &https_url,
            "GET",
            Some(ticket),
        )?;
        let mut wss = https_url;
        wss.set_scheme("wss").map_err(|_| Fault::new("INVALID"))?;
        wss.query_pairs_mut()
            .append_pair("ticket", ticket)
            .append_pair("dpop", &proof)
            .append_pair("ackWindow", "16")
            .append_pair("frameParts", "1");
        Ok(wss)
    }

    /// Opens an authenticated TLS WebSocket stream, honoring the configured custom HTTP CONNECT / SOCKS5 proxy + bypass rules.
    pub async fn connect_ws(
        &self,
        host: &Row,
        ticket: &str,
    ) -> Result<WebSocketStream<MaybeTlsStream<BoxedStream>>, Fault> {
        ensure_rustls_provider();
        let wss_url = Self::build_ws_url(host, ticket)?;
        let target_host = wss_url
            .host_str()
            .ok_or_else(|| Fault::new("HTTPS"))?
            .to_owned();
        let target_port = wss_url.port_or_known_default().unwrap_or(443);

        let proxy_choice = {
            let guard = self.inner.read().expect("wire lock");
            if guard.proxy_config.mode == "custom"
                && !should_bypass_proxy(Some(&target_host), &guard.proxy_config.bypass)
            {
                guard.parsed_proxy.clone()
            } else {
                None
            }
        };

        let raw_stream: BoxedStream = match proxy_choice {
            Some(proxy) => connect_via_proxy(&proxy, &target_host, target_port).await?,
            None => {
                let tcp = TcpStream::connect((target_host.as_str(), target_port))
                    .await
                    .map_err(|_| Fault::new("NETWORK"))?;
                Box::new(tcp)
            }
        };

        let tls_connector = make_rustls_connector();
        let server_name =
            ServerName::try_from(target_host.clone()).map_err(|_| Fault::new("HTTPS"))?;
        let tls_stream = tls_connector
            .connect(server_name, raw_stream)
            .await
            .map_err(|_| Fault::new("HTTPS"))?;

        let mut ws_config = WebSocketConfig::default();
        ws_config.max_message_size = Some(MAX_WS_MESSAGE_BYTES);
        ws_config.max_frame_size = Some(MAX_WS_MESSAGE_BYTES);

        let (ws_stream, _resp) = client_async_with_config(
            wss_url.as_str(),
            MaybeTlsStream::Rustls(tls_stream),
            Some(ws_config),
        )
        .await
        .map_err(|e| match e {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                let status = resp.status().as_u16();
                if status == 407 {
                    Fault::with_status("PROXY_AUTH", 407)
                } else if status == 401 {
                    Fault::with_status("SESSION", 401)
                } else {
                    Fault::with_status("NETWORK", status)
                }
            }
            tokio_tungstenite::tungstenite::Error::Tls(_) => Fault::new("HTTPS"),
            _ => Fault::new("NETWORK"),
        })?;

        Ok(ws_stream)
    }
}

pub trait AsyncStream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> AsyncStream for T {}
pub type BoxedStream = Box<dyn AsyncStream>;

#[allow(deprecated)]
fn make_rustls_connector() -> TlsConnector {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .expect("valid tls versions")
    .with_root_certificates(root_store)
    .with_no_client_auth();
    TlsConnector::from(Arc::new(config))
}

async fn connect_via_proxy(
    proxy: &ParsedProxy,
    target_host: &str,
    target_port: u16,
) -> Result<BoxedStream, Fault> {
    let proxy_addr = (proxy.host.as_str(), proxy.port);
    match proxy.scheme.as_str() {
        "socks5" | "socks5h" => {
            let stream = if let Some(ref user) = proxy.username
                && !user.is_empty()
            {
                Socks5Stream::connect_with_password(
                    proxy_addr,
                    (target_host, target_port),
                    user,
                    proxy.password.as_deref().unwrap_or(""),
                )
                .await
            } else {
                Socks5Stream::connect(proxy_addr, (target_host, target_port)).await
            }
            .map_err(|e| {
                let s = e.to_string().to_ascii_lowercase();
                if s.contains("auth") {
                    Fault::with_status("PROXY_AUTH", 407)
                } else {
                    Fault::new("NETWORK")
                }
            })?;
            Ok(Box::new(stream))
        }
        "http" | "https" => {
            let tcp = TcpStream::connect(proxy_addr)
                .await
                .map_err(|_| Fault::new("NETWORK"))?;
            let mut transport: BoxedStream = if proxy.scheme == "https" {
                let connector = make_rustls_connector();
                let sn =
                    ServerName::try_from(proxy.host.clone()).map_err(|_| Fault::new("HTTPS"))?;
                let tls = connector
                    .connect(sn, tcp)
                    .await
                    .map_err(|_| Fault::new("HTTPS"))?;
                Box::new(tls)
            } else {
                Box::new(tcp)
            };

            let host_header = if target_host.contains(':') {
                format!("[{target_host}]:{target_port}")
            } else {
                format!("{target_host}:{target_port}")
            };
            let mut req = format!(
                "CONNECT {host_header} HTTP/1.1\r\nHost: {host_header}\r\nProxy-Connection: keep-alive\r\n"
            );
            if let Some(ref user) = proxy.username
                && !user.is_empty()
            {
                let creds =
                    STANDARD.encode(format!("{}:{}", user, proxy.password.as_deref().unwrap_or("")));
                req.push_str(&format!("Proxy-Authorization: Basic {creds}\r\n"));
            }
            req.push_str("\r\n");

            transport
                .write_all(req.as_bytes())
                .await
                .map_err(|_| Fault::new("NETWORK"))?;
            transport.flush().await.map_err(|_| Fault::new("NETWORK"))?;

            let mut reader = BufReader::new(transport);
            let mut status_line = String::new();
            reader
                .read_line(&mut status_line)
                .await
                .map_err(|_| Fault::new("NETWORK"))?;
            let code: u16 = status_line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            loop {
                let mut line = String::new();
                let n = reader
                    .read_line(&mut line)
                    .await
                    .map_err(|_| Fault::new("NETWORK"))?;
                if n == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
            }
            if code == 407 {
                return Err(Fault::with_status("PROXY_AUTH", 407));
            }
            if !(200..=299).contains(&code) {
                return Err(Fault::with_status("NETWORK", code));
            }
            Ok(reader.into_inner())
        }
        _ => Err(Fault::new("INVALID")),
    }
}

fn client_device_type() -> &'static str {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        "phone"
    } else {
        "desktop"
    }
}

fn client_os() -> &'static str {
    if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}
