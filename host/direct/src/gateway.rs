//! The local Kivio process remains the sole authorization authority.
//! No HTML, cookie login, Link tunnel headers, or arbitrary destinations.
use bytes::Bytes;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited};
use hyper::{
    body::Incoming, header::*, service::service_fn, Method, Request, Response, StatusCode, Uri,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    convert::Infallible,
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};
use tokio_rustls::TlsAcceptor;

use crate::identity::Identity;

type Out = UnsyncBoxBody<Bytes, hyper::Error>;
type Reply = Response<Out>;
const DENIED: StatusCode = StatusCode::FORBIDDEN;
const UNAVAILABLE: StatusCode = StatusCode::BAD_GATEWAY;
const CHALLENGE: &str = "urn:ietf:params:oauth:grant-type:token-exchange";
const RENEW: &str = "urn:kivio:params:oauth:grant-type:dpop-renewal";

#[derive(Clone, Copy)]
pub(crate) struct Interface {
    pub ip: Ipv4Addr,
    pub mask: Ipv4Addr,
}
impl Interface {
    pub fn permits(&self, candidate: Ipv4Addr) -> bool {
        #[cfg(test)]
        if self.ip.is_loopback() {
            return candidate == self.ip;
        }
        let mask = u32::from(self.mask);
        let net = u32::from(self.ip) & mask;
        let addr = u32::from(candidate);
        self.ip.is_private()
            && candidate.is_private()
            && candidate != self.ip
            && mask.count_ones() == mask.leading_ones()
            && (1..=31).contains(&mask.leading_ones())
            && addr & mask == net
            && (mask.leading_ones() == 31 || (addr != net && addr != (net | !mask)))
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LinkState {
    #[default]
    Waiting,
    Connected,
    Reconnecting,
    DesktopOffline,
}

#[derive(Default)]
pub(crate) struct Presence {
    online: AtomicUsize,
    seen: AtomicBool,
    unavailable: AtomicBool,
    grant: Mutex<Option<(String, Instant)>>,
}
impl Presence {
    pub fn set_grant(&self, code: String, lifetime: Duration) {
        // Issuing a fresh code required a new successful desktop response.
        self.unavailable.store(false, Ordering::Release);
        *self.grant.lock().unwrap() = Some((code, Instant::now() + lifetime));
    }
    pub fn clear_grant(&self) {
        self.grant.lock().unwrap().take();
    }
    pub fn live(&self) -> bool {
        self.online.load(Ordering::Acquire) != 0
    }
    fn connected(self: &Arc<Self>) -> Live {
        self.unavailable.store(false, Ordering::Release);
        self.seen.store(true, Ordering::Release);
        self.online.fetch_add(1, Ordering::AcqRel);
        Live(self.clone())
    }
    // A socket alone is not a paired phone. Only count the desktop's
    // successful ticketed WebSocket upgrades, including parallel streams.
    pub fn state(&self) -> LinkState {
        if self.live() {
            LinkState::Connected
        } else if self.unavailable.load(Ordering::Acquire) {
            LinkState::DesktopOffline
        } else if self.seen.load(Ordering::Acquire) {
            LinkState::Reconnecting
        } else {
            LinkState::Waiting
        }
    }
    pub fn retire_startup_code(&self) {
        if self.seen.load(Ordering::Acquire) {
            self.clear_grant();
        }
    }
    pub fn pairing(&self) -> bool {
        self.grant
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(_, end)| *end > Instant::now())
    }
    fn consume(&self, token: &str) -> bool {
        let mut slot = self.grant.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|(code, end)| code == token && *end > Instant::now())
        {
            slot.take();
            true
        } else {
            false
        }
    }
}
struct Dial {
    host_port: u16,
    authority: String,
    presence: Arc<Presence>,
    ws_slots: Arc<Semaphore>,
}
struct Live(Arc<Presence>);
impl Drop for Live {
    fn drop(&mut self) {
        self.0.online.fetch_sub(1, Ordering::AcqRel);
    }
}
struct PeerSlot {
    ip: Ipv4Addr,
    peers: Arc<Mutex<std::collections::HashMap<Ipv4Addr, usize>>>,
}
impl PeerSlot {
    fn try_acquire(
        peers: &Arc<Mutex<std::collections::HashMap<Ipv4Addr, usize>>>,
        ip: Ipv4Addr,
        max_per_ip: usize,
    ) -> Option<Self> {
        let mut map = peers.lock().unwrap();
        let entry = map.entry(ip).or_insert(0);
        if *entry >= max_per_ip {
            return None;
        }
        *entry += 1;
        drop(map);
        Some(Self {
            ip,
            peers: peers.clone(),
        })
    }
}
impl Drop for PeerSlot {
    fn drop(&mut self) {
        let mut map = self.peers.lock().unwrap();
        if let Some(count) = map.get_mut(&self.ip) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                map.remove(&self.ip);
            }
        }
    }
}

#[cfg(windows)]
fn enable_tcp_keepalive(socket: &TcpStream) {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{
        tcp_keepalive, WSAIoctl, SIO_KEEPALIVE_VALS, SOCKET,
    };
    let ka = tcp_keepalive {
        onoff: 1,
        keepalivetime: 20_000,
        keepaliveinterval: 5_000,
    };
    let mut returned = 0u32;
    unsafe {
        let _ = WSAIoctl(
            socket.as_raw_socket() as SOCKET,
            SIO_KEEPALIVE_VALS,
            (&ka as *const tcp_keepalive).cast(),
            std::mem::size_of::<tcp_keepalive>() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
            None,
        );
    }
}
#[cfg(not(windows))]
fn enable_tcp_keepalive(_socket: &TcpStream) {}

fn single<'a>(h: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut it = h.get_all(key).iter();
    let value = it.next()?.to_str().ok()?;
    if it.next().is_some() || value.is_empty() {
        None
    } else {
        Some(value)
    }
}

#[derive(PartialEq, Eq, Debug, Clone, Copy)]
enum Kind {
    Descriptor,
    Token,
    Authorized,
    Events,
    Preview,
}

fn classify(method: &Method, uri: &Uri, headers: &HeaderMap, authority: &str) -> Option<Kind> {
    if uri.scheme().is_some()
        || uri.authority().is_some()
        || uri.to_string().len() > 8192
        || single(headers, "host") != Some(authority)
        || headers.contains_key(ORIGIN)
        || headers.contains_key(COOKIE)
        || headers.contains_key(EXPECT)
        || headers.contains_key(PROXY_AUTHORIZATION)
    {
        return None;
    }
    let path = uri.path();
    let get = *method == Method::GET;
    let post = *method == Method::POST;
    if !get && !post {
        return None;
    }
    if path == "/ws/v1" && get {
        let query = uri.query()?;
        let mut seen = std::collections::HashSet::new();
        for field in query.split('&') {
            let (key, value) = field.split_once('=')?;
            if !matches!(key, "ticket" | "dpop" | "frameParts" | "ackWindow")
                || value.is_empty()
                || !seen.insert(key)
            {
                return None;
            }
        }
        return (seen.contains("ticket")
            && seen.contains("dpop")
            && single(headers, "upgrade").is_some_and(|x| x.eq_ignore_ascii_case("websocket"))
            && single(headers, "sec-websocket-version") == Some("13")
            && single(headers, "sec-websocket-key").is_some())
        .then_some(Kind::Events);
    }
    if headers.contains_key(UPGRADE) {
        return None;
    }
    if get
        && path.starts_with("/api/v1/preview/signed/")
        && !path.contains("..")
        && !path.contains('%')
        && !path.contains('\\')
    {
        return Some(Kind::Preview);
    }
    if uri.query().is_some() && path != "/api/v1/shell" {
        return None;
    }
    if get && path == "/api/v1/descriptor" {
        return Some(Kind::Descriptor);
    }
    single(headers, "dpop")?;
    if post && path == "/oauth/token" {
        return Some(Kind::Token);
    }
    let access = single(headers, "authorization")?.strip_prefix("DPoP ")?;
    if access.is_empty() || access.contains(char::is_whitespace) {
        return None;
    }
    if (get && path == "/api/v1/shell")
        || (post
            && matches!(
                path,
                "/api/v1/rpc" | "/api/v1/auth/ws-ticket" | "/api/v1/auth/logout"
            ))
    {
        return Some(Kind::Authorized);
    }
    None
}

// Do not forward arbitrary grant types or desktop master tokens. Only the
// current CLI-generated code and normal DPoP renewal are meaningful here.
fn token_body(raw: &[u8], headers: &HeaderMap, presence: &Presence) -> Option<Bytes> {
    let value: serde_json::Value = serde_json::from_slice(raw).ok()?;
    let obj = value.as_object()?;
    if obj.iter().any(|(k, v)| {
        !v.is_string()
            || !matches!(
                k.as_str(),
                "grant_type"
                    | "subject_token"
                    | "subject_token_type"
                    | "requested_token_type"
                    | "client_label"
                    | "client_device_type"
                    | "client_os"
            )
    }) {
        return None;
    }
    let subject = obj.get("subject_token")?.as_str()?;
    let kind = obj.get("subject_token_type")?.as_str()?;
    let ok = match obj.get("grant_type")?.as_str()? {
        CHALLENGE => {
            !headers.contains_key(AUTHORIZATION)
                && subject.len() == 16
                && kind == "urn:kivio:params:oauth:token-type:environment-bootstrap"
                && presence.consume(subject)
        }
        RENEW => {
            !subject.is_empty()
                && kind == "urn:ietf:params:oauth:token-type:access_token"
                && single(headers, "authorization")?.strip_prefix("DPoP ")? == subject
        }
        _ => false,
    };
    if !ok {
        return None;
    }
    Some(Bytes::from(serde_json::to_vec(&value).ok()?))
}

fn error(status: StatusCode) -> Reply {
    Response::builder()
        .status(status)
        .header(CACHE_CONTROL, "no-store")
        .body(
            Full::new(Bytes::new())
                .map_err(|x| match x {})
                .boxed_unsync(),
        )
        .unwrap()
}

async fn forward(mut request: Request<Incoming>, dial: Arc<Dial>) -> Result<Reply, StatusCode> {
    let kind = classify(
        request.method(),
        request.uri(),
        request.headers(),
        &dial.authority,
    )
    .ok_or(DENIED)?;
    let upgrade = (kind == Kind::Events).then(|| hyper::upgrade::on(&mut request));
    let (head, body) = request.into_parts();
    let limit = if head.method == Method::GET {
        0
    } else if kind == Kind::Token {
        8192
    } else {
        16 * 1024 * 1024
    };
    let mut payload = timeout(Duration::from_secs(15), Limited::new(body, limit).collect())
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?
        .to_bytes();
    if kind == Kind::Token {
        payload = token_body(&payload, &head.headers, &dial.presence).ok_or(DENIED)?;
    }
    // Reconstruct from an allowlist: no cookies, forwarded client identity,
    // local IPC signature, origin overrides or hop-by-hop headers can cross.
    let is_post = head.method == Method::POST;
    let mut safe = Request::builder()
        .uri(head.uri)
        .method(head.method)
        .header(HOST, &dial.authority)
        .header("x-forwarded-proto", "https");
    if kind == Kind::Events {
        safe = safe
            .header(CONNECTION, "Upgrade")
            .header(UPGRADE, "websocket")
            .header(SEC_WEBSOCKET_VERSION, "13")
            .header(SEC_WEBSOCKET_KEY, &head.headers[SEC_WEBSOCKET_KEY]);
    }
    if kind == Kind::Preview {
        if single(&head.headers, "x-remote-client") == Some("1") {
            safe = safe.header("x-remote-client", "1");
        }
        if let Some(accept) = single(&head.headers, "accept") {
            if accept.len() <= 256 {
                safe = safe.header(ACCEPT, accept);
            }
        }
    }
    if matches!(kind, Kind::Authorized | Kind::Token) {
        safe = safe.header("dpop", &head.headers["dpop"]);
        if is_post {
            safe = safe.header(CONTENT_TYPE, "application/json");
        }
        if let Some(access) = single(&head.headers, "authorization") {
            safe = safe.header(AUTHORIZATION, access);
        }
    }
    let out = safe.body(Full::new(payload)).map_err(|_| DENIED)?;
    let Ok(Ok(socket)) = timeout(
        Duration::from_secs(2),
        TcpStream::connect((Ipv4Addr::LOCALHOST, dial.host_port)),
    )
    .await
    else {
        // Report a failed loopback connection separately from a phone going
        // to sleep. No timer, extra health traffic or background CLI launches.
        dial.presence.unavailable.store(true, Ordering::Release);
        return Err(UNAVAILABLE);
    };
    let _ = socket.set_nodelay(true);
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(socket))
        .await
        .map_err(|_| UNAVAILABLE)?;
    tokio::spawn(async move {
        let _ = connection.with_upgrades().await;
    });
    let mut result = timeout(Duration::from_secs(120), sender.send_request(out))
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| UNAVAILABLE)?;
    dial.presence.unavailable.store(false, Ordering::Release);
    if result.status().is_redirection() {
        return Err(UNAVAILABLE);
    }
    if result.status() == StatusCode::SWITCHING_PROTOCOLS {
        let ws_permit = dial
            .ws_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let downstream = upgrade.ok_or(DENIED)?;
        let upstream = hyper::upgrade::on(&mut result);
        tokio::spawn(async move {
            let _ws_permit = ws_permit;
            let Ok(Ok((client, host))) = timeout(Duration::from_secs(8), async {
                tokio::try_join!(downstream, upstream)
            })
            .await
            else {
                return;
            };
            let _live = dial.presence.connected();
            let _ =
                tokio::io::copy_bidirectional(&mut TokioIo::new(client), &mut TokioIo::new(host))
                    .await;
        });
    }
    result.headers_mut().remove(SET_COOKIE);
    result.headers_mut().remove(LOCATION);
    result
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(result.map(|body| body.boxed_unsync()))
}

pub(crate) async fn serve(
    listener: TcpListener,
    lan: Interface,
    identity: Identity,
    host_port: u16,
    presence: Arc<Presence>,
) -> std::io::Result<()> {
    let addr = listener.local_addr()?;
    if addr.ip() != lan.ip || host_port == 0 || host_port == addr.port() {
        return Err(std::io::Error::other("invalid listener"));
    }
    let dial = Arc::new(Dial {
        host_port,
        authority: format!("{}:{}", identity.name, addr.port()),
        presence,
        ws_slots: Arc::new(Semaphore::new(24)),
    });
    let tls = TlsAcceptor::from(identity.tls);
    let slots = Arc::new(Semaphore::new(24));
    let peers = Arc::new(Mutex::new(std::collections::HashMap::new()));
    loop {
        let (socket, peer) = listener.accept().await?;
        let std::net::IpAddr::V4(ip) = peer.ip() else {
            continue;
        };
        if !lan.permits(ip) {
            continue;
        }
        let Some(peer_slot) = PeerSlot::try_acquire(&peers, ip, 6) else {
            continue;
        };
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let tls = tls.clone();
        let dial = dial.clone();
        tokio::spawn(async move {
            let _peer_slot = peer_slot;
            let _permit = permit;
            let _ = socket.set_nodelay(true);
            enable_tcp_keepalive(&socket);
            let Ok(Ok(stream)) = timeout(Duration::from_secs(5), tls.accept(socket)).await else {
                return;
            };
            if stream.get_ref().1.server_name() != dial.authority.split(':').next() {
                return;
            }
            let service = service_fn(move |request| {
                let dial = dial.clone();
                async move { Ok::<_, Infallible>(forward(request, dial).await.unwrap_or_else(error)) }
            });
            let _ = timeout(
                Duration::from_secs(180),
                hyper::server::conn::http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(24))
                    .max_buf_size(65536)
                    .serve_connection(TokioIo::new(stream), service)
                    .with_upgrades(),
            )
            .await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "fixture.kivio.invalid:4946";
    fn allowed(method: Method, url: &str, extra: &[(&str, &str)]) -> Option<Kind> {
        let mut h = HeaderMap::new();
        h.insert(HOST, HeaderValue::from_static(ORIGIN));
        for &(name, value) in extra {
            h.append(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                value.parse().unwrap(),
            );
        }
        classify(&method, &url.parse().unwrap(), &h, ORIGIN)
    }

    #[test]
    fn bound_interface_is_not_a_public_listener() {
        let nic = Interface {
            ip: Ipv4Addr::new(192, 168, 1, 15),
            mask: Ipv4Addr::new(255, 255, 255, 0),
        };
        for candidate in [
            "192.168.1.0",
            "192.168.1.15",
            "192.168.1.255",
            "192.168.2.40",
            "10.0.2.1",
            "127.0.0.1",
            "198.51.100.1",
        ] {
            assert!(!nic.permits(candidate.parse().unwrap()));
        }
        assert!(nic.permits("192.168.1.16".parse().unwrap()));
        assert!(!Interface {
            mask: Ipv4Addr::new(255, 255, 0, 128),
            ..nic
        }
        .permits("192.168.1.16".parse().unwrap()));
    }

    #[test]
    fn no_remote_web_login_cookie_or_ipc_authority() {
        let valid = &[("authorization", "DPoP credential"), ("dpop", "proof")];
        assert_eq!(
            allowed(Method::POST, "/api/v1/rpc", valid),
            Some(Kind::Authorized)
        );
        assert_eq!(
            allowed(Method::GET, "/api/v1/shell?since=2", valid),
            Some(Kind::Authorized)
        );
        for path in [
            "/",
            "/api/v1/auth/login",
            "/api/v1/cloud/mint",
            "/peer/v1",
            "/hooks/mail",
            "/api/v1/rpc?url=x",
            "https://example.org/api/v1/rpc",
            "/api/v1/../rpc",
            "/api/v1/%72pc",
        ] {
            assert_eq!(allowed(Method::POST, path, valid), None);
        }
        for other in [
            ("cookie", "id"),
            ("origin", "https://evil.example"),
            ("host", ORIGIN),
            ("origin", "null"),
            ("authorization", "Bearer local"),
        ] {
            assert!(allowed(Method::POST, "/api/v1/rpc", &[valid[0], valid[1], other]).is_none());
        }
        assert!(allowed(
            Method::POST,
            "/api/v1/rpc",
            &[("authorization", "Bearer token"), ("dpop", "proof")]
        )
        .is_none());
        assert!(allowed(Method::POST, "/api/v1/rpc", &[]).is_none());
        assert_eq!(
            allowed(Method::GET, "/api/v1/descriptor", &[]),
            Some(Kind::Descriptor)
        );
    }
    #[test]
    fn events_require_proof_and_ticket_even_on_lan() {
        let h = &[
            ("upgrade", "websocket"),
            ("sec-websocket-version", "13"),
            ("sec-websocket-key", "key"),
        ];
        for uri in [
            "/ws/v1",
            "/ws/v1?ticket=a",
            "/ws/v1?ticket=a&dpop=",
            "/ws/v1?ticket=a&dpop=b&ticket=c",
            "/ws/v1?ticket=a&dpop=b&url=c",
        ] {
            assert_eq!(allowed(Method::GET, uri, h), None);
        }
        assert_eq!(
            allowed(
                Method::GET,
                "/ws/v1?ticket=a&dpop=b&frameParts=1&ackWindow=16",
                h
            ),
            Some(Kind::Events)
        );
    }
    #[test]
    fn exchange_is_one_use_expiring_and_scoped_to_the_window() {
        let bytes = |token: &str| {
            serde_json::to_vec(&serde_json::json!({
                "grant_type":CHALLENGE,"subject_token":token,
                "subject_token_type":"urn:kivio:params:oauth:token-type:environment-bootstrap"
            }))
            .unwrap()
        };
        let auth = Presence::default();
        let code = "abcde1234__-ABCD";
        let h = HeaderMap::new();
        assert!(token_body(&bytes(code), &h, &auth).is_none());
        auth.set_grant(code.to_owned(), Duration::ZERO);
        assert!(token_body(&bytes(code), &h, &auth).is_none());
        auth.set_grant(code.to_owned(), Duration::from_secs(5));
        assert!(token_body(&bytes("bad-master-token"), &h, &auth).is_none());
        assert!(token_body(&bytes(code), &h, &auth).is_some());
        assert!(token_body(&bytes(code), &h, &auth).is_none());
        auth.set_grant(code.to_owned(), Duration::from_secs(5));
        auth.clear_grant();
        assert!(token_body(&bytes(code), &h, &auth).is_none());
    }
    #[test]
    fn a_returning_phone_retires_the_automatic_code_without_breaking_a_second_pairing() {
        let p = Arc::new(Presence::default());
        p.set_grant("initial".into(), Duration::from_secs(30));
        assert_eq!(p.state(), LinkState::Waiting);
        p.retire_startup_code();
        assert!(p.pairing());
        let first = p.connected();
        p.retire_startup_code();
        assert!(!p.consume("initial"));
        assert_eq!(p.state(), LinkState::Connected);
        p.set_grant("requested".into(), Duration::from_secs(30));
        let other = p.connected();
        drop(first);
        assert!(p.consume("requested"));
        assert_eq!(p.state(), LinkState::Connected);
        drop(other);
        assert_eq!(p.state(), LinkState::Reconnecting);
    }

    #[test]
    fn desktop_outage_is_not_a_lost_pairing() {
        let p = Arc::new(Presence::default());
        let first = p.connected();
        p.unavailable.store(true, Ordering::Release);
        assert_eq!(p.state(), LinkState::Connected);
        drop(first);
        assert_eq!(p.state(), LinkState::DesktopOffline);
        p.set_grant("retry".into(), Duration::from_secs(5));
        assert!(p.pairing());
        assert_eq!(p.state(), LinkState::Reconnecting);
        let restored = p.connected();
        assert_eq!(p.state(), LinkState::Connected);
        drop(restored);
        assert_eq!(p.state(), LinkState::Reconnecting);
    }

    #[test]
    fn renewal_cannot_substitute_a_second_token() {
        let raw=serde_json::to_vec(&serde_json::json!({"grant_type":RENEW,"subject_token":"a","subject_token_type":"urn:ietf:params:oauth:token-type:access_token"})).unwrap();
        let state = Presence::default();
        let mut h = HeaderMap::new();
        assert!(token_body(&raw, &h, &state).is_none());
        h.insert(AUTHORIZATION, HeaderValue::from_static("DPoP different"));
        assert!(token_body(&raw, &h, &state).is_none());
        h.insert(AUTHORIZATION, HeaderValue::from_static("DPoP a"));
        assert!(token_body(&raw, &h, &state).is_some());
        let extra = serde_json::to_vec(&serde_json::json!({
            "grant_type": RENEW,
            "subject_token": "a",
            "subject_token_type": "urn:ietf:params:oauth:token-type:access_token",
            "unexpected_field": "blocked"
        }))
        .unwrap();
        assert!(token_body(&extra, &h, &state).is_none());
    }

    #[test]
    fn peer_connection_budget_prevents_single_ip_starvation() {
        let peers = Arc::new(Mutex::new(std::collections::HashMap::new()));
        let ip_a: Ipv4Addr = "192.168.1.20".parse().unwrap();
        let ip_b: Ipv4Addr = "192.168.1.21".parse().unwrap();
        let held: Vec<_> = (0..6)
            .map(|_| PeerSlot::try_acquire(&peers, ip_a, 6).unwrap())
            .collect();
        assert!(PeerSlot::try_acquire(&peers, ip_a, 6).is_none());
        assert!(PeerSlot::try_acquire(&peers, ip_b, 6).is_some());
        drop(held);
        assert!(PeerSlot::try_acquire(&peers, ip_a, 6).is_some());
    }
}
