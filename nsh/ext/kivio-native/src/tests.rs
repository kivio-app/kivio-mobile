use crate::crypto::{
    ProofKey, derive_verification_code, pin_host_public_key, verify_dpop_jwt,
};
use crate::error::{
    b64url_encode, map_http_fault, parse_object, parse_retry_after_seconds, sha256_b64url,
};
use crate::hub::Hub;
use crate::mdns::{MdnsCollector, SERVICE_TYPE, encode_dns_name, encode_ptr_query};
use crate::proxy::{NetworkProxyConfig, ParsedProxy, is_loopback_host, should_bypass_proxy};
use crate::stream::{
    FrameBus, HeartbeatState, HeartbeatTick, Parts, build_workspace_watch_frame,
    is_forwarded_frame,
};
use crate::vault::Vault;
use crate::wire::{Wire, is_valid_pairing_code, parse_pairing_url, secure_base};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use url::Url;

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kivio-native-test-{name}-{}",
        uuid::Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

// =========================================================================
// 1. Vault Atomicity, Hashing & Permissions
// =========================================================================

#[test]
fn vault_atomic_crud_and_permissions() {
    let base = temp_dir("vault");
    let vault = Vault::with_base(base.clone());

    assert_eq!(vault.read_data("cache/v2/dir").unwrap(), None);

    vault.write_data("cache/v2/dir", r#"{"ok":true}"#).unwrap();
    assert_eq!(
        vault.read_data("cache/v2/dir").unwrap().as_deref(),
        Some(r#"{"ok":true}"#)
    );

    // Business key filename must be SHA-256 hashed, never raw key.
    let expected_path = vault.data_path_for_key("cache/v2/dir");
    assert!(expected_path.exists());
    assert!(!expected_path.to_string_lossy().contains("cache/v2/dir"));
    assert!(!expected_path.with_extension("json.new").exists());

    // Overwrite atomically
    vault.write_data("cache/v2/dir", r#"{"ok":2}"#).unwrap();
    assert_eq!(
        vault.read_data("cache/v2/dir").unwrap().as_deref(),
        Some(r#"{"ok":2}"#)
    );

    // Auth partition is separate from data partition
    vault
        .write_authorizations(Some(r#"{"schema":1,"hosts":{}}"#))
        .unwrap();
    let auth_path = vault.root().join("auth").join("authorizations.json");
    assert!(auth_path.exists());
    assert_eq!(
        vault.read_authorizations().unwrap().as_deref(),
        Some(r#"{"schema":1,"hosts":{}}"#)
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let data_file_mode = fs::metadata(&expected_path).unwrap().permissions().mode() & 0o777;
        let auth_file_mode = fs::metadata(&auth_path).unwrap().permissions().mode() & 0o777;
        let data_dir_mode = fs::metadata(vault.root().join("data"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        let auth_dir_mode = fs::metadata(vault.root().join("auth"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(data_file_mode, 0o600);
        assert_eq!(auth_file_mode, 0o600);
        assert_eq!(data_dir_mode, 0o700);
        assert_eq!(auth_dir_mode, 0o700);
    }

    // Remove and idempotent remove
    vault.remove_data("cache/v2/dir").unwrap();
    assert_eq!(vault.read_data("cache/v2/dir").unwrap(), None);
    vault.remove_data("cache/v2/dir").unwrap();

    let _ = fs::remove_dir_all(&base);
}

// =========================================================================
// 2. DPoP P-256 Cryptography & Host Key Pinning
// =========================================================================

#[test]
fn dpop_keypair_thumbprint_verification_code_and_jwt_signature() {
    let key = ProofKey::generate().unwrap();
    let restored = ProofKey::from_stored(&key.stored()).unwrap();

    assert_eq!(key.thumbprint(), restored.thumbprint());
    assert_eq!(key.verification_code(), restored.verification_code());
    assert_eq!(key.jwk_value(), restored.jwk_value());

    // Verify canonical RFC 7638 JWK thumbprint independently.
    let jwk = key.jwk_value();
    let canonical = format!(
        r#"{{"crv":"P-256","kty":"EC","x":"{}","y":"{}"}}"#,
        jwk["x"].as_str().unwrap(),
        jwk["y"].as_str().unwrap()
    );
    assert_eq!(key.thumbprint(), sha256_b64url(canonical.as_bytes()));

    // Verification code format: XXXX-XXXX using restricted Crockford-like alphabet.
    let vc = key.verification_code();
    assert_eq!(vc.len(), 9);
    assert_eq!(vc.as_bytes()[4], b'-');
    let allowed = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    for (i, ch) in vc.chars().enumerate() {
        if i != 4 {
            assert!(allowed.contains(ch), "unexpected char {ch} in {vc}");
        }
    }
    assert_eq!(derive_verification_code("AAAAAAAA"), "2222-2222");

    // Sign DPoP proof with query & fragment (must be stripped in `htu`) and token (`ath`).
    let url = Url::parse("https://host.example.com/api/v1/rpc?foo=bar#frag").unwrap();
    let token = "tok_secret_12345";
    let jwt = key.sign_dpop(&url, "POST", Some(token)).unwrap();

    let (header, payload) = verify_dpop_jwt(&jwt).unwrap();
    assert_eq!(header["typ"], "dpop+jwt");
    assert_eq!(header["alg"], "ES256");
    assert_eq!(header["jwk"], key.jwk_value());
    assert_eq!(payload["htu"], "https://host.example.com/api/v1/rpc");
    assert_eq!(payload["htm"], "POST");
    assert!(payload["iat"].as_i64().unwrap() > 1_700_000_000);
    assert!(!payload["jti"].as_str().unwrap().is_empty());
    assert_eq!(payload["ath"], sha256_b64url(token.as_bytes()));

    // Without token: `ath` must be omitted.
    let jwt_no_tok = key.sign_dpop(&url, "GET", None).unwrap();
    let (_, payload_no_tok) = verify_dpop_jwt(&jwt_no_tok).unwrap();
    assert!(payload_no_tok.get("ath").is_none());

    // Tampered JWT must fail verification.
    let mut parts: Vec<&str> = jwt.split('.').collect();
    parts[1] = "eyJodHUiOiJodHRwczovL2V2aWwuZXhhbXBsZSJ9";
    assert!(verify_dpop_jwt(&parts.join(".")).is_err());

    // SPKI pin is deterministic and prefixed with p256:
    let spki_pin = key.spki_sha256_pin().unwrap();
    assert!(spki_pin.starts_with("p256:"));
    assert_eq!(spki_pin, restored.spki_sha256_pin().unwrap());
}

#[test]
fn host_public_key_pinning_validates_uncompressed_p256() {
    let host_key = ProofKey::generate().unwrap();
    let sec1 = host_key.verifying_key().to_encoded_point(false);
    let pub_b64url = b64url_encode(sec1.as_bytes());
    assert_eq!(pub_b64url.len(), 87);

    let pin = pin_host_public_key(&pub_b64url).unwrap();
    assert_eq!(pin, format!("p256:{}", sha256_b64url(pub_b64url.as_bytes())));

    // Reject wrong length, bad encoding, or non-curve point.
    assert_eq!(pin_host_public_key("short").unwrap_err().code, "MISMATCH");
    let invalid_point = b64url_encode(&[0x04; 65]);
    assert_eq!(
        pin_host_public_key(&invalid_point).unwrap_err().code,
        "MISMATCH"
    );
}

// =========================================================================
// 3. HTTPS Base Enforcement & Pairing URL Parser
// =========================================================================

#[test]
fn secure_base_and_pairing_url_validation() {
    assert_eq!(
        secure_base("HTTPS://Host.Example.COM:443///").unwrap(),
        "https://host.example.com"
    );
    assert_eq!(
        secure_base("https://host.example.com:8443/sub/path/").unwrap(),
        "https://host.example.com:8443/sub/path"
    );
    assert_eq!(secure_base("http://host.example.com").unwrap_err().code, "HTTPS");
    assert_eq!(
        secure_base("https://user:pass@host.example.com").unwrap_err().code,
        "HTTPS"
    );
    assert_eq!(
        secure_base("https://host.example.com/a/../b").unwrap_err().code,
        "HTTPS"
    );
    assert_eq!(
        secure_base("https://host.example.com/a//b").unwrap_err().code,
        "HTTPS"
    );
    assert_eq!(
        secure_base("https://host.example.com?q=1").unwrap_err().code,
        "HTTPS"
    );

    let (base, code) =
        parse_pairing_url("https://MacBook.ts.net:8443/kivio#pair=AbCdEfGh12345678").unwrap();
    assert_eq!(base, "https://macbook.ts.net:8443/kivio");
    assert_eq!(code, "AbCdEfGh12345678");
    assert!(is_valid_pairing_code(&code));
    assert!(is_valid_pairing_code("AbCdEfGh12345678_901234-"));
    assert!(!is_valid_pairing_code("too_short"));
    assert!(!is_valid_pairing_code("invalid!chars123"));

    assert_eq!(
        parse_pairing_url("http://macbook.local#pair=AbCdEfGh12345678")
            .unwrap_err()
            .code,
        "HTTPS"
    );
    assert_eq!(
        parse_pairing_url("https://macbook.ts.net/no-fragment")
            .unwrap_err()
            .code,
        "INVALID"
    );
}

// =========================================================================
// 4. Proxy Parsing, Redaction & Bypass Rules (CIDR / Wildcard / Loopback)
// =========================================================================

#[test]
fn proxy_parsing_and_redaction() {
    let p = ParsedProxy::parse("socks5h://alice%40co:p%40ss@127.0.0.1:1088/").unwrap();
    assert_eq!(p.scheme, "socks5h");
    assert_eq!(p.host, "127.0.0.1");
    assert_eq!(p.port, 1088);
    assert_eq!(p.username.as_deref(), Some("alice@co"));
    assert_eq!(p.password.as_deref(), Some("p@ss"));
    assert_eq!(p.redacted_url(), "socks5h://***@127.0.0.1:1088");

    let v6 = ParsedProxy::parse("https://[2001:db8::1]").unwrap();
    assert_eq!(v6.port, 443);
    assert_eq!(v6.host, "2001:db8::1");
    assert_eq!(v6.redacted_url(), "https://[2001:db8::1]:443");

    let http_default = ParsedProxy::parse("http://proxy.internal").unwrap();
    assert_eq!(http_default.port, 80);

    assert!(ParsedProxy::parse("ftp://proxy.internal:21").is_none());
    assert!(ParsedProxy::parse("http://proxy.internal/path").is_none());
    assert!(ParsedProxy::parse("http://proxy.internal:99999").is_none());
    assert!(ParsedProxy::parse("http://proxy.internal?a=1").is_none());
}

#[test]
fn proxy_bypass_cidr_wildcard_and_loopback() {
    // Loopback is always bypassed even with empty bypass string.
    assert!(is_loopback_host("localhost"));
    assert!(is_loopback_host("app.localhost"));
    assert!(is_loopback_host("127.0.0.1"));
    assert!(is_loopback_host("127.99.1.2"));
    assert!(is_loopback_host("::1"));
    assert!(is_loopback_host("[::1]"));
    assert!(is_loopback_host("::ffff:127.0.0.1"));
    assert!(!is_loopback_host("10.0.0.1"));
    assert!(should_bypass_proxy(Some("127.0.0.1"), ""));

    let rules = "10.0.0.0/8, 192.168.1.0/24; fd00::/8 *.ts.net .internal.corp exact.host:8443";
    assert!(should_bypass_proxy(Some("10.23.45.67"), rules));
    assert!(should_bypass_proxy(Some("192.168.1.254"), rules));
    assert!(!should_bypass_proxy(Some("192.168.2.1"), rules));
    assert!(should_bypass_proxy(Some("fd12:3456::1"), rules));
    assert!(!should_bypass_proxy(Some("2001:db8::1"), rules));
    assert!(should_bypass_proxy(Some("macbook.ts.net"), rules));
    assert!(!should_bypass_proxy(Some("ts.net"), rules));
    assert!(should_bypass_proxy(Some("internal.corp"), rules));
    assert!(should_bypass_proxy(Some("api.internal.corp"), rules));
    assert!(should_bypass_proxy(Some("exact.host"), rules));
    assert!(!should_bypass_proxy(Some("link.kivio-desktop.xyz"), rules));

    // Wildcard `*` bypasses everything.
    assert!(should_bypass_proxy(Some("link.kivio-desktop.xyz"), "*"));
}

// =========================================================================
// 5. Retry-After & HTTP Fault Mapping
// =========================================================================

#[test]
fn retry_after_and_http_fault_mapping() {
    assert_eq!(parse_retry_after_seconds(Some("45")), Some(45));
    assert_eq!(parse_retry_after_seconds(Some(" 999 ")), Some(300));
    assert_eq!(parse_retry_after_seconds(Some("0")), None);
    assert_eq!(parse_retry_after_seconds(Some("abc")), None);
    assert_eq!(parse_retry_after_seconds(None), None);

    assert_eq!(map_http_fault(302, "", false, None).code, "REDIRECT");
    assert_eq!(map_http_fault(407, "", false, None).code, "PROXY_AUTH");

    let rate = map_http_fault(429, "{}", false, Some(12));
    assert_eq!(rate.code, "RATE_LIMITED");
    assert_eq!(rate.status, 429);
    assert_eq!(rate.retry_after, Some(12));

    let unavailable = map_http_fault(503, "", false, Some(20));
    assert_eq!(unavailable.code, "NETWORK");
    assert_eq!(unavailable.retry_after, Some(20));

    assert_eq!(
        map_http_fault(401, r#"{"dpopFailureReason":"clock_skew"}"#, false, None).code,
        "CLOCK"
    );
    assert_eq!(
        map_http_fault(401, r#"{"reason":"environment_link_not_found"}"#, true, None).code,
        "REVOKED"
    );
    assert_eq!(
        map_http_fault(401, r#"{"error":"session_revoked"}"#, false, None).code,
        "REVOKED"
    );
    assert_eq!(
        map_http_fault(401, r#"{"error":"session_expired"}"#, false, None).code,
        "SESSION"
    );
    assert_eq!(
        map_http_fault(400, r#"{"error":"authorization_pending"}"#, true, None).code,
        "PENDING"
    );
    assert_eq!(
        map_http_fault(400, r#"{"error":"slow_down"}"#, true, None).code,
        "SLOW"
    );
    assert_eq!(
        map_http_fault(400, r#"{"error":"invalid_credential"}"#, false, None).code,
        "PAIRING"
    );
    assert_eq!(
        map_http_fault(401, r#"{"error":"invalid_grant"}"#, true, None).code,
        "LOGIN"
    );
    assert_eq!(
        map_http_fault(409, r#"{"error":"Run already finished"}"#, false, None).code,
        "STALE_RUN"
    );
    assert_eq!(
        map_http_fault(400, r#"{"error":"Command previously rejected"}"#, false, None).code,
        "REQUEST_REJECTED"
    );
}

// =========================================================================
// 6. WebSocket Chunk Reassembly, Heartbeat, WorkspaceWatch & FrameBus
// =========================================================================

#[test]
fn websocket_parts_reassembly_and_heartbeat() {
    let mut parts = Parts::new();

    // `shell_chunk` reassembly
    let c0 = json!({
        "type": "shell_chunk",
        "chunkId": "chk-1",
        "index": 0,
        "total": 2,
        "data": r#"{"type":"shell_snapshot","#
    })
    .to_string();
    let c1 = json!({
        "type": "shell_chunk",
        "chunkId": "chk-1",
        "index": 1,
        "total": 2,
        "data": r#""sequence":42}"#
    })
    .to_string();
    assert!(parts.decode(&c0).unwrap().is_none());
    let (frame, raw) = parts.decode(&c1).unwrap().unwrap();
    assert_eq!(frame["type"], "shell_snapshot");
    assert_eq!(frame["sequence"], 42);
    assert!(raw.contains("shell_snapshot"));
    assert!(is_forwarded_frame(&frame, false));

    // `FramePart` reassembly
    let p0 = json!({
        "_tag": "FramePart",
        "partId": "p-1",
        "chunk": r#"{"type":"chat_protocol","#,
        "final": false
    })
    .to_string();
    let p1 = json!({
        "_tag": "FramePart",
        "partId": "p-1",
        "chunk": r#""delta":"hi"}"#,
        "final": true
    })
    .to_string();
    assert!(parts.decode(&p0).unwrap().is_none());
    let (f2, _) = parts.decode(&p1).unwrap().unwrap();
    assert_eq!(f2["type"], "chat_protocol");
    assert_eq!(f2["delta"], "hi");

    // Heartbeat cadence: Direct (18s timeout) vs Link (30s timeout)
    let mut hb = HeartbeatState::new(0.0, false);
    assert_eq!(hb.tick(4.0, false), HeartbeatTick::Idle);
    assert_eq!(hb.tick(5.0, false), HeartbeatTick::Probe("1".into()));
    assert_eq!(hb.tick(15.0, false), HeartbeatTick::Idle);
    assert_eq!(hb.tick(23.0, false), HeartbeatTick::Timeout);

    // Ack clears probe; resume jump >= 15s triggers immediate new probe.
    let mut hb_link = HeartbeatState::new(0.0, true);
    assert_eq!(hb_link.tick(6.0, false), HeartbeatTick::Probe("1".into()));
    let ack = parse_object(r#"{"_tag":"ServerProbeAck","probeId":"1"}"#).unwrap();
    hb_link.received(Some(&ack), 8.0);
    assert_eq!(hb_link.tick(10.0, false), HeartbeatTick::Idle);
    assert_eq!(hb_link.tick(26.0, false), HeartbeatTick::Probe("2".into()));

    // Workspace watch validation
    let params = parse_object(r#"{"watchId":7,"workdir":"/repo","paths":["src"]}"#).unwrap();
    assert_eq!(
        build_workspace_watch_frame(false, &params).unwrap_err().code,
        "UPGRADE"
    );
    let wf = build_workspace_watch_frame(true, &params).unwrap();
    assert_eq!(wf["type"], "workspace_watch");
    assert_eq!(wf["id"], 7);

    let unwatch = parse_object(r#"{"watchId":0}"#).unwrap();
    assert_eq!(
        build_workspace_watch_frame(true, &unwatch).unwrap()["type"],
        "workspace_unwatch"
    );

    // FrameBus fan-out & unsubscribe
    let bus = FrameBus::new();
    let (s1, mut rx1) = bus.subscribe();
    let (s2, mut rx2) = bus.subscribe();
    bus.emit("host-1", "gen-1", r#"{"type":"shell_reset"}"#);
    assert_eq!(rx1.try_recv().unwrap().0, "host-1");
    assert_eq!(rx2.try_recv().unwrap().1, "gen-1");
    bus.unsubscribe(s1);
    bus.emit("host-1", "gen-2", r#"{"type":"disconnected"}"#);
    assert!(rx1.try_recv().is_err());
    assert_eq!(rx2.try_recv().unwrap().1, "gen-2");
    bus.unsubscribe(s2);
}

// =========================================================================
// 7. LAN mDNS Packet Parsing & Sorting
// =========================================================================

fn build_mdns_response(
    instance: &str,
    target_host: &str,
    port: u16,
    ip: [u8; 4],
    txt_entries: &[&str],
) -> Vec<u8> {
    let mut pkt = Vec::new();
    // Header: ID=0, QR=1 (0x8400), QD=0, AN=4, NS=0, AR=0
    pkt.extend_from_slice(&[0, 0, 0x84, 0x00, 0, 0, 0, 4, 0, 0, 0, 0]);

    let full_instance = format!("{instance}._kivio._tcp.local.");

    // 1. PTR: _kivio._tcp.local. -> <full_instance>
    encode_dns_name(SERVICE_TYPE, &mut pkt);
    pkt.extend_from_slice(&12u16.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt.extend_from_slice(&120u32.to_be_bytes());
    let mut ptr_rdata = Vec::new();
    encode_dns_name(&full_instance, &mut ptr_rdata);
    pkt.extend_from_slice(&(ptr_rdata.len() as u16).to_be_bytes());
    pkt.extend_from_slice(&ptr_rdata);

    // 2. TXT
    encode_dns_name(&full_instance, &mut pkt);
    pkt.extend_from_slice(&16u16.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt.extend_from_slice(&120u32.to_be_bytes());
    let mut txt_rdata = Vec::new();
    for entry in txt_entries {
        let b = entry.as_bytes();
        txt_rdata.push(b.len() as u8);
        txt_rdata.extend_from_slice(b);
    }
    pkt.extend_from_slice(&(txt_rdata.len() as u16).to_be_bytes());
    pkt.extend_from_slice(&txt_rdata);

    // 3. SRV
    encode_dns_name(&full_instance, &mut pkt);
    pkt.extend_from_slice(&33u16.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt.extend_from_slice(&120u32.to_be_bytes());
    let mut srv_rdata = Vec::new();
    srv_rdata.extend_from_slice(&0u16.to_be_bytes()); // priority
    srv_rdata.extend_from_slice(&0u16.to_be_bytes()); // weight
    srv_rdata.extend_from_slice(&port.to_be_bytes());
    encode_dns_name(target_host, &mut srv_rdata);
    pkt.extend_from_slice(&(srv_rdata.len() as u16).to_be_bytes());
    pkt.extend_from_slice(&srv_rdata);

    // 4. A
    encode_dns_name(target_host, &mut pkt);
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt.extend_from_slice(&1u16.to_be_bytes());
    pkt.extend_from_slice(&120u32.to_be_bytes());
    pkt.extend_from_slice(&4u16.to_be_bytes());
    pkt.extend_from_slice(&ip);

    pkt
}

#[test]
fn mdns_query_encoding_and_response_sorting() {
    let query = encode_ptr_query(SERVICE_TYPE, true);
    assert!(query.len() > 16);
    // QDCOUNT == 1
    assert_eq!(u16::from_be_bytes([query[4], query[5]]), 1);

    let mut collector = MdnsCollector::default();
    let lan_only = build_mdns_response(
        "Alpha Mac",
        "alpha.local.",
        8787,
        [192, 168, 1, 10],
        &[
            "env_id=env_alpha",
            "label=Alpha Mac",
            "os=macos",
            "machine=MacBookPro",
            "version=1.4.0",
        ],
    );
    let ts_host = build_mdns_response(
        "Zeta Studio",
        "zeta.local.",
        8788,
        [192, 168, 1, 20],
        &[
            "env_id=env_zeta",
            "label=Zeta Studio",
            "os=macos",
            "ts_https=https://zeta.tail123.ts.net/",
        ],
    );
    collector.ingest_packet(&lan_only);
    collector.ingest_packet(&ts_host);

    let hosts = collector.into_sorted_hosts();
    assert_eq!(hosts.len(), 2);
    // Tailscale HTTPS host MUST sort before LAN-only host even though "Zeta" > "Alpha".
    assert_eq!(hosts[0]["environmentId"], "env_zeta");
    assert_eq!(hosts[0]["source"], "lan+tailscale");
    assert_eq!(hosts[0]["tailscaleHttpsUrl"], "https://zeta.tail123.ts.net");
    assert_eq!(hosts[0]["lanAddress"], "http://192.168.1.20:8788");

    assert_eq!(hosts[1]["environmentId"], "env_alpha");
    assert_eq!(hosts[1]["source"], "lan");
    assert!(hosts[1].get("tailscaleHttpsUrl").is_none());
    assert_eq!(hosts[1]["lanAddress"], "http://192.168.1.10:8787");
    assert_eq!(hosts[1]["machine"], "MacBookPro");
    assert_eq!(hosts[1]["version"], "1.4.0");
}

// =========================================================================
// 8. Hub Action Router End-to-End Tests
// =========================================================================

#[tokio::test]
async fn hub_router_vault_proxy_and_error_contracts() {
    let base = temp_dir("hub");
    let hub = Hub::new(Vault::with_base(base.clone()), Wire::default());

    // 1. Vault read/write/removeFile through JSON bridge
    let r = hub.response("write", r#"{"key":"draft:1","value":"hello"}"#).await;
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap(), json!({"value": null}));

    let r = hub.response("read", r#"{"key":"draft:1"}"#).await;
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap(), json!({"value": "hello"}));

    let r = hub.response("removeFile", r#"{"key":"draft:1"}"#).await;
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap(), json!({"value": null}));

    let r = hub.response("read", r#"{"key":"draft:1"}"#).await;
    assert_eq!(serde_json::from_str::<Value>(&r).unwrap(), json!({"value": null}));

    // 2. Initial empty catalog
    let cat: Value = serde_json::from_str(&hub.response("catalog", "{}").await).unwrap();
    assert_eq!(cat["value"]["account"], Value::Null);
    assert_eq!(cat["value"]["hosts"], json!([]));

    // 3. Network proxy get/set + persistence across Hub restart
    let p_get: Value = serde_json::from_str(&hub.response("networkProxyGet", "{}").await).unwrap();
    assert_eq!(p_get["value"]["mode"], "system");

    let p_bad: Value = serde_json::from_str(
        &hub.response(
            "networkProxySet",
            r#"{"mode":"custom","url":"not-a-proxy","bypass":""}"#,
        )
        .await,
    )
    .unwrap();
    assert_eq!(p_bad["error"], "INVALID");

    let p_set: Value = serde_json::from_str(
        &hub.response(
            "networkProxySet",
            r#"{"mode":"custom","url":"socks5://127.0.0.1:1080","bypass":"*.local,10.0.0.0/8"}"#,
        )
        .await,
    )
    .unwrap();
    assert_eq!(p_set["value"]["mode"], "custom");
    assert_eq!(p_set["value"]["url"], "socks5://127.0.0.1:1080");

    // Reload a fresh Hub on the same Vault to verify proxy config persisted cleanly.
    let hub2 = Hub::new(Vault::with_base(base.clone()), Wire::default());
    let p_reloaded: Value =
        serde_json::from_str(&hub2.response("networkProxyGet", "{}").await).unwrap();
    assert_eq!(
        NetworkProxyConfig::from_row(p_reloaded["value"].as_object().unwrap()).unwrap(),
        NetworkProxyConfig {
            mode: "custom".into(),
            url: "socks5://127.0.0.1:1080".into(),
            bypass: "*.local,10.0.0.0/8".into(),
        }
    );

    // 4. Strict HTTPS & Pairing validation
    let probe_http: Value =
        serde_json::from_str(&hub.response("probe", r#"{"base":"http://insecure.local"}"#).await)
            .unwrap();
    assert_eq!(probe_http["error"], "HTTPS");

    let pair_bad_code: Value = serde_json::from_str(
        &hub.response(
            "pair",
            r#"{"base":"https://host.example.com","code":"short","expectedEnvironmentId":"env_1"}"#,
        )
        .await,
    )
    .unwrap();
    assert_eq!(pair_bad_code["error"], "PAIRING");

    // 5. Stale / expired / unknown action contracts
    let stale_rpc: Value = serde_json::from_str(
        &hub.response(
            "rpc",
            r#"{"id":"missing","generation":"g1","cmd":"ping","args":{}}"#,
        )
        .await,
    )
    .unwrap();
    assert_eq!(stale_rpc["error"], "STALE");

    let expired_poll: Value =
        serde_json::from_str(&hub.response("pollDeviceAuth", r#"{"id":"none"}"#).await).unwrap();
    assert_eq!(expired_poll["error"], "EXPIRED");

    let unknown: Value =
        serde_json::from_str(&hub.response("doesNotExist", "{}").await).unwrap();
    assert_eq!(unknown["error"], "INVALID");

    let malformed: Value =
        serde_json::from_str(&hub.response("catalog", "not json").await).unwrap();
    assert_eq!(malformed["error"], "INVALID");

    // 6. Logout retains direct hosts while removing link hosts & account
    let direct_key = ProofKey::generate().unwrap().stored();
    let link_key = ProofKey::generate().unwrap().stored();
    hub.vault()
        .write_authorizations(Some(
            &json!({
                "schema": 1,
                "link": { "id": "acc1", "user": "u1", "relay": "https://link.kivio-desktop.xyz", "email": "a@b.com", "access": "tok", "ignored": [] },
                "hosts": {
                    "h_direct": { "id": "h_direct", "kind": "direct", "base": "https://mac.ts.net", "environmentId": "env_d", "label": "Mac", "proof": direct_key },
                    "h_link": { "id": "h_link", "kind": "link", "base": "https://link.kivio-desktop.xyz/t/env_l", "environmentId": "env_l", "label": "Mini", "proof": link_key }
                }
            })
            .to_string(),
        ))
        .unwrap();

    let hub3 = Hub::new(Vault::with_base(base.clone()), Wire::default());
    let before: Value = serde_json::from_str(&hub3.response("catalog", "{}").await).unwrap();
    assert_eq!(before["value"]["hosts"].as_array().unwrap().len(), 2);
    assert_eq!(before["value"]["account"]["email"], "a@b.com");

    // verificationCode action works on loaded host
    let vc: Value = serde_json::from_str(
        &hub3
            .response("verificationCode", r#"{"id":"h_direct"}"#)
            .await,
    )
    .unwrap();
    assert_eq!(vc["value"].as_str().unwrap().len(), 9);

    let _ = hub3.response("logout", "{}").await;
    let after: Value = serde_json::from_str(&hub3.response("catalog", "{}").await).unwrap();
    assert_eq!(after["value"]["account"], Value::Null);
    let remaining = after["value"]["hosts"].as_array().unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0]["id"], "h_direct");

    let _ = fs::remove_dir_all(&base);
}

#[test]
fn build_ws_url_embeds_verified_dpop_proof_for_ticket() {
    let key = ProofKey::generate().unwrap();
    let host = parse_object(
        &json!({
            "base": "https://studio.ts.net/kivio",
            "proof": key.stored(),
        })
        .to_string(),
    )
    .unwrap();
    let ticket = "ws_ticket_xyz987";
    let wss = Wire::build_ws_url(&host, ticket).unwrap();
    assert_eq!(wss.scheme(), "wss");
    assert_eq!(wss.host_str(), Some("studio.ts.net"));
    assert_eq!(wss.path(), "/kivio/ws/v1");

    let params: std::collections::HashMap<_, _> = wss.query_pairs().into_owned().collect();
    assert_eq!(params.get("ticket").map(String::as_str), Some(ticket));
    assert_eq!(params.get("ackWindow").map(String::as_str), Some("16"));
    assert_eq!(params.get("frameParts").map(String::as_str), Some("1"));

    let dpop = params.get("dpop").unwrap();
    let (header, payload) = verify_dpop_jwt(dpop).unwrap();
    assert_eq!(header["typ"], "dpop+jwt");
    assert_eq!(payload["htm"], "GET");
    assert_eq!(payload["htu"], "https://studio.ts.net/kivio/ws/v1");
    assert_eq!(payload["ath"], sha256_b64url(ticket.as_bytes()));
}

#[test]
fn websocket_parts_enforces_order_and_buffer_limits() {
    let mut parts = Parts::new();
    // Out-of-order shell_chunk index rejected
    let bad_idx = json!({
        "type": "shell_chunk",
        "chunkId": "c1",
        "index": 1,
        "total": 2,
        "data": "{}"
    })
    .to_string();
    assert_eq!(parts.decode(&bad_idx).unwrap_err().code, "INVALID");

    // Exceeding 8 active FramePart buffers rejected with TOO_LARGE
    let mut parts2 = Parts::new();
    for i in 0..8 {
        let p = json!({
            "_tag": "FramePart",
            "partId": format!("p-{i}"),
            "chunk": "{",
            "final": false
        })
        .to_string();
        assert!(parts2.decode(&p).unwrap().is_none());
    }
    let ninth = json!({
        "_tag": "FramePart",
        "partId": "p-8",
        "chunk": "{",
        "final": false
    })
    .to_string();
    assert_eq!(parts2.decode(&ninth).unwrap_err().code, "TOO_LARGE");
}
