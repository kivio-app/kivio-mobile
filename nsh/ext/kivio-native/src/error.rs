use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub type Row = Map<String, Value>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fault {
    pub code: String,
    pub status: u16,
    pub retry_after: Option<u64>,
}

impl Fault {
    pub fn new(code: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            status: 0,
            retry_after: None,
        }
    }

    pub fn with_status(code: impl Into<String>, status: u16) -> Self {
        Self {
            code: code.into(),
            status,
            retry_after: None,
        }
    }

    pub fn with_retry(code: impl Into<String>, status: u16, retry_after: Option<u64>) -> Self {
        Self {
            code: code.into(),
            status,
            retry_after,
        }
    }

    pub fn to_response_json(&self) -> String {
        let mut obj = Map::new();
        obj.insert("error".into(), Value::String(self.code.clone()));
        obj.insert("status".into(), Value::from(self.status));
        if let Some(secs) = self.retry_after
            && secs > 0
        {
            obj.insert("retryAfter".into(), Value::from(secs));
        }
        serde_json::to_string(&Value::Object(obj))
            .unwrap_or_else(|_| r#"{"error":"INVALID"}"#.to_owned())
    }
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.code)
    }
}

impl std::error::Error for Fault {}

/// Marker wrapper for pre-serialized raw JSON strings returned directly to JS as `{"raw": "..."}`.
#[derive(Debug, Clone)]
pub struct RawJson(pub String);

pub enum ActionResult {
    Value(Value),
    Raw(RawJson),
}

impl ActionResult {
    pub fn null() -> Self {
        Self::Value(Value::Null)
    }

    pub fn into_response_json(self) -> String {
        match self {
            Self::Value(v) => serde_json::to_string(&json!({ "value": v }))
                .unwrap_or_else(|_| r#"{"error":"INVALID"}"#.to_owned()),
            Self::Raw(raw) => serde_json::to_string(&json!({ "raw": raw.0 }))
                .unwrap_or_else(|_| r#"{"error":"INVALID"}"#.to_owned()),
        }
    }
}

pub fn uuid_v4() -> String {
    Uuid::new_v4().to_string().to_lowercase()
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn b64url_encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn sha256_b64url(bytes: &[u8]) -> String {
    let hash = Sha256::digest(bytes);
    b64url_encode(&hash)
}

pub fn parse_object(input: &str) -> Result<Row, Fault> {
    match serde_json::from_str::<Value>(input) {
        Ok(Value::Object(map)) => Ok(map),
        _ => Err(Fault::new("INVALID")),
    }
}

pub trait RowExt {
    fn text(&self, name: &str) -> Result<String, Fault>;
    fn opt_str(&self, name: &str) -> Option<&str>;
    fn int(&self, name: &str) -> Result<i64, Fault>;
    fn obj(&self, name: &str) -> Result<&Row, Fault>;
    fn flag(&self, name: &str) -> bool;
}

impl RowExt for Row {
    fn text(&self, name: &str) -> Result<String, Fault> {
        match self.get(name).and_then(Value::as_str) {
            Some(s) if !s.trim().is_empty() => Ok(s.to_owned()),
            _ => Err(Fault::new("INVALID")),
        }
    }

    fn opt_str(&self, name: &str) -> Option<&str> {
        self.get(name).and_then(Value::as_str)
    }

    fn int(&self, name: &str) -> Result<i64, Fault> {
        match self.get(name) {
            Some(Value::Number(n)) => {
                if let Some(i) = n.as_i64() {
                    Ok(i)
                } else if let Some(u) = n.as_u64() {
                    i64::try_from(u).map_err(|_| Fault::new("INVALID"))
                } else if let Some(f) = n.as_f64() {
                    if f.is_finite() && f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
                        Ok(f as i64)
                    } else {
                        Err(Fault::new("INVALID"))
                    }
                } else {
                    Err(Fault::new("INVALID"))
                }
            }
            _ => Err(Fault::new("INVALID")),
        }
    }

    fn obj(&self, name: &str) -> Result<&Row, Fault> {
        match self.get(name).and_then(Value::as_object) {
            Some(map) => Ok(map),
            None => Err(Fault::new("INVALID")),
        }
    }

    fn flag(&self, name: &str) -> bool {
        self.get(name).and_then(Value::as_bool) == Some(true)
    }
}

/// Parses an HTTP `Retry-After` header containing positive integer seconds, clamped to 1..=300.
pub fn parse_retry_after_seconds(raw: Option<&str>) -> Option<u64> {
    let text = raw?.trim();
    if text.is_empty() || text.len() > 6 || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let secs: u64 = text.parse().ok()?;
    if secs == 0 {
        return None;
    }
    Some(secs.min(300))
}

/// Maps an HTTP non-2xx status and JSON error body to the whitelisted `TransportError` `Fault`.
pub fn map_http_fault(status: u16, body: &str, link: bool, retry_after: Option<u64>) -> Fault {
    let response = parse_object(body).ok();
    let code = response
        .as_ref()
        .and_then(|r| r.opt_str("error"))
        .unwrap_or("");
    let reason = response.as_ref().and_then(|r| r.opt_str("reason"));

    if (300..=399).contains(&status) {
        return Fault::with_status("REDIRECT", status);
    }
    if status == 407 {
        return Fault::with_status("PROXY_AUTH", status);
    }
    if status >= 500 || status == 408 {
        return Fault::with_retry("NETWORK", status, if status == 503 { retry_after } else { None });
    }
    if (status == 409
        && matches!(
            code,
            "Run already finished" | "This request is no longer pending" | "Request expired"
        ))
        || (status == 400 && code == "The requested automation run is no longer active")
    {
        return Fault::with_status("STALE_RUN", status);
    }
    if status == 400 && code == "Command previously rejected" {
        return Fault::with_status("REQUEST_REJECTED", status);
    }
    if status == 409 {
        return Fault::with_status("CONFLICT", status);
    }
    if status == 429 {
        return Fault::with_retry("RATE_LIMITED", status, retry_after);
    }
    if response
        .as_ref()
        .and_then(|r| r.opt_str("dpopFailureReason"))
        == Some("clock_skew")
    {
        return Fault::with_status("CLOCK", status);
    }
    if reason == Some("environment_link_not_found") || code == "session_revoked" {
        return Fault::with_status("REVOKED", status);
    }
    if matches!(
        code,
        "session_expired_or_revoked" | "invalid_or_expired_token" | "session_expired"
    ) {
        return Fault::with_status("SESSION", status);
    }

    let mapped = match code {
        "invalid_dpop_proof" | "invalid_dpop" => Some("PROOF"),
        "authorization_pending" => Some("PENDING"),
        "slow_down" => Some("SLOW"),
        "approval_pending" => Some("APPROVAL"),
        "invalid_credential" | "already_used" => Some("PAIRING"),
        "expired_token" => Some("EXPIRED"),
        "access_denied" => Some("DENIED"),
        _ => None,
    };
    if let Some(known) = mapped {
        return Fault::with_status(known, status);
    }
    if link && (status == 401 || code == "invalid_grant") {
        return Fault::with_status("LOGIN", status);
    }
    if status == 401 {
        return Fault::with_status("DENIED", status);
    }
    if matches!(status, 400 | 403 | 422) && !code.is_empty() {
        Fault::with_status("REJECTED", status)
    } else {
        Fault::with_status("INVALID", status)
    }
}
