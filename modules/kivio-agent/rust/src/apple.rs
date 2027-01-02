//! C ABI used by the iOS pod. The credential is read by native code, never
//! returned through the React bridge. The mobile decision has no native tools:
//! a separate, typed UI validates the proposed actions before offering them.
mod choices;
mod starters;

use super::{client, mobile, Notify, Provider};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::{c_char, CString};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

#[derive(Default)]
struct Slot {
    id: u64,
    stop: Option<Arc<Notify>>,
    started: bool,
}
static ACTIVE: LazyLock<Mutex<Slot>> = LazyLock::new(Default::default);

impl Slot {
    fn reserve(&mut self) -> u64 {
        if let Some(old) = self.stop.take() {
            old.notify_one();
        }
        self.id = self.id.wrapping_add(1).max(1);
        self.stop = Some(Arc::default());
        self.started = false;
        self.id
    }
    fn begin(&mut self, id: u64) -> Option<Arc<Notify>> {
        if self.id != id || self.started {
            return None;
        }
        self.started = true;
        self.stop.clone()
    }
    fn cancel(&mut self, id: u64) {
        if self.id == id {
            if let Some(stop) = self.stop.take() {
                stop.notify_one();
            }
        }
    }
    fn finish(&mut self, id: u64) -> bool {
        self.id == id && self.stop.take().is_some()
    }
}

#[no_mangle]
pub extern "C" fn kivio_apple_reserve() -> u64 {
    std::panic::catch_unwind(|| ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).reserve())
        .unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn kivio_apple_cancel(id: u64) {
    let _ = std::panic::catch_unwind(|| ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).cancel(id));
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    operation: String,
    provider: Option<Provider>,
    #[serde(default)]
    system: String,
    #[serde(default)]
    input: String,
}

fn endpoint(value: &str) -> Result<reqwest::Url, &'static str> {
    let url = reqwest::Url::parse(value).map_err(|_| "address")?;
    if !(url.scheme() == "https" || (cfg!(test) && url.host_str() == Some("127.0.0.1")))
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().ends_with("/chat/completions")
    {
        return Err("address");
    }
    Ok(url)
}

fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && !s.chars().any(|c| c.is_control() || c.is_whitespace())
}
// Return only a small allowlist of level names. Never forward raw gateway
// metadata, model prompts, provider keys, or arbitrary schema values to JS.
fn effort_options(row: &Value, secret: &str) -> Option<Value> {
    let caps = &row["capabilities"];
    if row["reasoning"] == false || caps["reasoning"] == false {
        return Some(json!({"values":[]}));
    }
    for (source, scoped) in [
        (&row["reasoning"], true),
        (&caps["reasoning"], true),
        (row, false),
        (caps, false),
    ] {
        let Some(meta) = source.as_object() else {
            continue;
        };
        let group = [
            "supported_efforts",
            "supportedEfforts",
            "reasoning_effort_levels",
            "reasoning_efforts",
            "reasoningEfforts",
            "supported_reasoning_efforts",
            "supportedReasoningEfforts",
            "supported_reasoning_levels",
            "supportedReasoningLevels",
            "reasoning_levels",
            "reasoningLevels",
            "efforts",
        ]
        .into_iter()
        .find_map(|name| meta.get(name))
        .or_else(|| {
            [
                "reasoning_effort",
                "reasoningEffort",
                "reasoning_level",
                "reasoningLevel",
                "effort",
                "levels",
                "level",
            ]
            .into_iter()
            .take(if scoped { 7 } else { 4 })
            .filter_map(|name| meta.get(name))
            .find(|value| value.is_array() || value.is_object())
        });
        let group = group.or_else(|| {
            if scoped {
                return None;
            }
            source
                .pointer("/effort/supported_levels")
                .or_else(|| source.pointer("/supports/reasoning_effort"))
                .filter(|levels| levels.is_array())
        });
        let Some(spec) = group else { continue };
        let list = spec.as_array().or_else(|| {
            ["enum", "values", "options"]
                .into_iter()
                .find_map(|key| spec[key].as_array())
        });
        let mut values: Vec<&str> = Vec::new();
        for entry in list.into_iter().flatten() {
            let Some(v) = entry.as_str().or_else(|| {
                [
                    "reasoningEffort",
                    "reasoning_effort",
                    "effort",
                    "level",
                    "value",
                    "id",
                    "name",
                ]
                .into_iter()
                .find_map(|k| entry[k].as_str())
            }) else {
                continue;
            };
            if v.len() <= 40
                && v.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                && !(secret.len() >= 6 && v.contains(secret))
                && !v.eq_ignore_ascii_case("default")
                && !v.eq_ignore_ascii_case("persistent")
                && !values.contains(&v)
            {
                values.push(v);
            }
            if values.len() == 24 {
                break;
            }
        }
        let default = spec["default"]
            .as_str()
            .or_else(|| {
                [
                    "default_effort",
                    "defaultEffort",
                    "default_reasoning_effort",
                    "defaultReasoningEffort",
                    "default_reasoning_level",
                    "defaultReasoningLevel",
                ]
                .into_iter()
                .find_map(|key| source[key].as_str())
            })
            .filter(|v| values.contains(v));
        return Some(json!({"values":values,"nested":scoped,"default":default}));
    }
    let effort = &caps["effort"];
    if effort["supported"] == false {
        return Some(json!({"values":[]}));
    }
    let levels: Vec<_> = ["low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|key| effort[*key]["supported"] == true)
        .collect();
    if !levels.is_empty() {
        return Some(json!({"values":levels}));
    }
    row["reasoning"].is_object().then(|| json!({"values":[]}))
}

fn identifiers(raw: &[u8], secret: &str) -> Result<Value, &'static str> {
    let value: Value = serde_json::from_slice(raw).map_err(|_| "catalog")?;
    let rows = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or("catalog")?;
    let mut names = std::collections::BTreeSet::new();
    let mut efforts = serde_json::Map::new();
    for row in rows {
        let Some(id) = row.get("id").and_then(Value::as_str) else {
            continue;
        };
        if valid_id(id) && !(secret.len() >= 6 && id.contains(secret)) && names.insert(id) {
            if let Some(levels) = effort_options(row, secret) {
                efforts.insert(id.to_owned(), levels);
            }
        }
        if names.len() == 1000 {
            break;
        }
    }
    if names.is_empty() {
        return Err("catalog");
    }
    let mut reply = json!({"models":names});
    if !efforts.is_empty() {
        reply["efforts"] = Value::Object(efforts);
    }
    Ok(reply)
}

fn transport_failure(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "timeout"
    } else {
        "network"
    }
}

// Only stable codes cross the Swift bridge. A gateway's error page may
// contain arbitrary text, even if its normal responses are JSON.
fn check_status(code: u16, other: &'static str) -> Result<(), &'static str> {
    match code {
        200 => Ok(()),
        401 | 403 => Err("auth"),
        408 | 504 => Err("timeout"),
        429 => Err("limit"),
        500..=599 => Err("service"),
        _ => Err(other),
    }
}

async fn models(url: reqwest::Url, key: &str) -> Result<Value, &'static str> {
    let list = url.join("../models").map_err(|_| "address")?;
    let mut response = client()
        .map_err(|_| "network")?
        .get(list)
        .timeout(Duration::from_secs(18))
        .bearer_auth(key)
        .send()
        .await
        .map_err(transport_failure)?;
    check_status(response.status().as_u16(), "catalog")?;
    const CAP: usize = 2 * 1024 * 1024;
    let mut body = Vec::new();
    while let Some(part) = response.chunk().await.map_err(transport_failure)? {
        if part.len() > CAP - body.len() {
            return Err("catalog");
        }
        body.extend_from_slice(&part);
    }
    identifiers(&body, key)
}

async fn execute(req: Request, stop: &Notify) -> Result<Value, &'static str> {
    // This host accepts Chat Completions configurations and derives /models and
    // /decisions URLs from them. Never send a subscription token on these routes.
    if req.provider.as_ref().is_some_and(|p| p.chatgpt) {
        return Err("address");
    }
    if req.operation == "skills" && req.system.is_empty() {
        if let Some(p) = &req.provider {
            endpoint(&p.endpoint)?;
            if !valid_id(&p.model)
                || p.key.is_empty()
                || p.key.len() > 8192
                || !p.key.bytes().all(|b| b.is_ascii_graphic())
            {
                return Err("invalid");
            }
        }
        return super::workshop::inspect(&req.input, req.provider, stop).await;
    }
    let provider = req.provider.ok_or("invalid")?;
    let url = endpoint(&provider.endpoint)?;
    let secret = &provider.key;
    if secret.is_empty() || secret.len() > 8192 || !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("auth");
    }
    match req.operation.as_str() {
        "models" if req.system.is_empty() && req.input.is_empty() => tokio::select! {
            biased;
            _=stop.notified()=>Err("cancelled"),
            list=async {
                // Only retry an idempotent catalogue read on network loss.
                // Never repeat a model call or a rejected credential.
                match models(url.clone(),secret).await {
                    Err("network") => models(url,secret).await,
                    response => response,
                }
            }=>list,
        },
        // Only an explicit native choice request uses the bounded
        // classifier. The same model can serve any text generation role.
        "choice"
            if valid_id(&provider.model)
                && choices::supports_choice(&provider.model)
                && !req.input.trim().is_empty()
                && req.input.len() <= 65536
                && req.system.len() <= 8192 =>
        {
            choices::classify(url, &provider, &req.input, &req.system, stop).await
        }
        "brief" if valid_id(&provider.model) && req.system.is_empty() => {
            super::brief::suggest(provider, &req.input, stop).await
        }
        "starters" if valid_id(&provider.model) && req.system.is_empty() => {
            starters::suggest(provider, &req.input, stop).await
        }
        "text"
            if valid_id(&provider.model)
                && !req.input.trim().is_empty()
                && req.input.len() <= 65536
                && req.system.len() <= 8192
                && !req.system.is_empty() =>
        {
            let secret = secret.clone();
            let result = mobile::plan(
                mobile::Observation {
                    provider,
                    system: req.system,
                    input: req.input,
                    image: None,
                },
                stop,
            )
            .await
            .map_err(mobile::normalize_bounded_error)?;
            if secret.len() >= 6
                && result["content"]
                    .as_str()
                    .is_some_and(|s| s.contains(&secret))
            {
                return Err("model");
            }
            Ok(result)
        }
        _ => Err("invalid"),
    }
}

fn run(id: u64, raw: &[u8]) -> Result<Value, &'static str> {
    let token = ACTIVE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .begin(id)
        .ok_or("cancelled")?;
    let outcome = (|| {
        let req: Request = serde_json::from_slice(raw).map_err(|_| "invalid")?;
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "network")?;
        struct Shutdown(Option<tokio::runtime::Runtime>);
        impl Drop for Shutdown {
            fn drop(&mut self) {
                if let Some(rt) = self.0.take() {
                    rt.shutdown_background();
                }
            }
        }
        let guard = Shutdown(Some(rt));
        guard.0.as_ref().unwrap().block_on(execute(req, &token))
    })();
    if !ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).finish(id) {
        return Err("cancelled");
    }
    outcome
}

/// # Safety
/// `bytes` must be readable for `len` bytes until the call returns. Run on a
/// worker thread. Pass the returned pointer to kivio_apple_free exactly once.
#[no_mangle]
pub unsafe extern "C" fn kivio_apple_request(id: u64, bytes: *const u8, len: usize) -> *mut c_char {
    std::panic::catch_unwind(|| {
        let outcome = if bytes.is_null() || len == 0 || len > 576 * 1024 {
            ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).cancel(id);
            Err("invalid")
        } else {
            let raw = unsafe { std::slice::from_raw_parts(bytes, len) };
            std::panic::catch_unwind(|| run(id, raw)).unwrap_or_else(|_| {
                ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).cancel(id);
                Err("invalid")
            })
        };
        let result = outcome.unwrap_or_else(|code| json!({"error":code}));
        CString::new(result.to_string())
            .map(CString::into_raw)
            .unwrap_or(std::ptr::null_mut())
    })
    .unwrap_or(std::ptr::null_mut())
}

/// # Safety
/// The pointer must be null or a live return value of kivio_apple_request.
#[no_mangle]
pub unsafe extern "C" fn kivio_apple_free(ptr: *mut c_char) {
    let _ = std::panic::catch_unwind(|| {
        if !ptr.is_null() {
            unsafe {
                drop(CString::from_raw(ptr));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn luna_text_and_light_requests_keep_the_selected_provider_and_no_prior_context() {
        use std::io::{BufRead, BufReader, Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!(
            "http://{}/v1/chat/completions",
            server.local_addr().unwrap()
        );
        let native = std::thread::spawn(move || {
            for starter in [false, true] {
                let (mut socket, _) = server.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with("POST /v1/chat/completions HTTP/"));
                let mut len = 0;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(length) = line.to_ascii_lowercase().strip_prefix("content-length:")
                    {
                        len = length.trim().parse::<usize>().unwrap();
                    }
                }
                assert!((1..16384).contains(&len));
                let mut body = vec![0; len];
                reader.read_exact(&mut body).unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(body["model"], "gpt-6-luna");
                assert!(body.get("questions").is_none());
                assert!(body.get("tools").is_none() || body["tools"] == json!([]));
                assert_eq!(body["messages"].as_array().unwrap().len(), 2);
                assert_eq!(
                    body["messages"].to_string().contains("this turn only"),
                    !starter
                );
                let text = if starter {
                    json!({"actions":["Compare the risks.", "Draft a reply.", "Summarize the notes."]}).to_string()
                } else {
                    "plain text".to_owned()
                };
                let reply = json!({"choices":[{"index":0,"finish_reason":"stop",
                    "message":{"role":"assistant","content":text}}]})
                .to_string();
                write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len()).unwrap();
            }
        });
        let request = |operation: &str, input: &str, system: &str| Request {
            operation: operation.into(),
            input: input.into(),
            system: system.into(),
            provider: Some(Provider {
                endpoint: endpoint.clone(),
                model: "gpt-6-luna".into(),
                key: "local-fixture".into(),
                effort: None,
                nested_effort: false,
                chatgpt: false,
            }),
        };
        let stop = Notify::new();
        let text = request("text", "this turn only", "Answer briefly");
        assert_eq!(execute(text, &stop).await.unwrap()["content"], "plain text");
        let small = request("starters", r#"{"lang":"en","topics":["read"]}"#, "");
        assert_eq!(
            execute(small, &stop).await.unwrap()["actions"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        native.join().unwrap();
    }

    #[tokio::test]
    async fn malformed_classifier_requests_never_fall_through_to_text() {
        for (model, system) in [
            ("gpt-6-luna", "Answer the current request"),
            (
                "gpt-6-luna",
                r#"[{"value":"plan","description":"a","history":"private"}]"#,
            ),
            (
                "gpt-6-luna-other",
                r#"[{"value":"plan","description":"other"},{"value":"project","description":"work"}]"#,
            ),
        ] {
            let raw = json!({
                "operation":"choice", "input":"request", "system":system,
                "provider":{"model":model, "key":"local-fixture", "endpoint":"http://127.0.0.1:1/v1/chat/completions"}
            });
            let result = execute(serde_json::from_value(raw).unwrap(), &Notify::new()).await;
            assert_eq!(result, Err("invalid"));
        }
    }

    #[test]
    fn catalogue_and_decision_errors_use_the_same_safe_codes() {
        for endpoint in ["model", "catalog"] {
            assert_eq!(check_status(200, endpoint), Ok(()));
            for (code, expected) in [
                (401, "auth"),
                (403, "auth"),
                (408, "timeout"),
                (429, "limit"),
                (500, "service"),
                (503, "service"),
                (504, "timeout"),
                (404, endpoint),
            ] {
                assert_eq!(check_status(code, endpoint), Err(expected));
            }
        }
    }
    #[test]
    fn stop_and_reuse_are_scoped_to_one_request() {
        let mut state = Slot::default();
        let first = state.reserve();
        state.cancel(first);
        assert!(state.begin(first).is_none());
        let old = state.reserve();
        assert!(state.begin(old).is_some());
        assert!(state.begin(old).is_none());
        let new = state.reserve();
        state.cancel(old);
        assert!(!state.finish(old));
        assert!(state.begin(new).is_some());
        assert!(state.finish(new));
        assert!(!state.finish(new));
    }
    #[test]
    fn only_same_host_catalog_returns_unique_model_ids() {
        let url = endpoint("https://test.invalid/route/v1/chat/completions").unwrap();
        assert_eq!(
            url.join("../models").unwrap().as_str(),
            "https://test.invalid/route/v1/models"
        );
        for bad in [
            "http://test.invalid/v1/chat/completions",
            "https://test.invalid/v1/chat/completions?key=1",
            "https://test.invalid/v1/chat/completions#x",
            "https://a@test.invalid/chat/completions",
            "https://test.invalid/models",
        ] {
            assert!(endpoint(bad).is_err());
        }
        let source=br#"{"data":[{"id":"m2"},{"id":"m1"},{"id":"m2"},{"id":"abc-secret"},{"id":"\n"},{"id":1}]}"#;
        assert_eq!(
            identifiers(source, "secret").unwrap(),
            json!({"models":["m1","m2"]})
        );
        assert!(identifiers(b"[]", "secret").is_err());
    }
    #[test]
    fn limits_efforts_to_clean_names_and_respects_empty_declarations() {
        let raw = br#"{"data":[{"id":"m","reasoning":{"effort":{"enum":["low",{"level":"MAX"},"secret","low","ultra","bad token","persistent"],"default":"MAX"}}},{"id":"x","reasoning":false},{"id":"z","supportedReasoningLevels":["HIGH","XHIGH"]}]}"#;
        let out = identifiers(raw, "secret").unwrap();
        assert_eq!(
            out["efforts"]["m"],
            json!({"values":["low","MAX","ultra"],"nested":true,"default":"MAX"})
        );
        assert_eq!(out["efforts"]["x"]["values"], json!([]));
        assert_eq!(out["efforts"]["z"]["values"], json!(["HIGH", "XHIGH"]));
        assert!(!out.to_string().contains("secret"));
    }
    #[test]
    fn ffi_rejects_unknown_or_cancelled_input_without_echo() {
        fn call(id: u64, b: &[u8]) -> String {
            unsafe {
                let p = kivio_apple_request(id, b.as_ptr(), b.len());
                let output = std::ffi::CStr::from_ptr(p).to_str().unwrap().to_owned();
                kivio_apple_free(p);
                output
            }
        }
        let raw = br#"{"key":"never-echo","operation":"exec"}"#;
        assert_eq!(call(kivio_apple_reserve(), raw), r#"{"error":"invalid"}"#);
        let id = kivio_apple_reserve();
        kivio_apple_cancel(id);
        assert_eq!(call(id, raw), r#"{"error":"cancelled"}"#);
    }
}
