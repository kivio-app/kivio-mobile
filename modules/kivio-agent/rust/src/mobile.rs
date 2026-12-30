//! One step of an Android task. The service owns the task lifetime and validates
//! controls again on the target display. Never persist the screen in chat history.
use super::*;
use kivio_agent_sdk::model::{LanguageModelProvider, MessagePart, ModelMessage, ModelRole};

#[derive(Deserialize)]
pub(super) struct Observation {
    pub provider: Provider,
    pub system: String,
    pub input: String,
    pub image: Option<String>,
    // Already projected by the host for this chat and model. Separate
    // from the observation, so it cannot displace sources or tool receipts.
    #[serde(default)]
    pub conversation: Vec<ImportedTurn>,
}

pub(super) fn observation_history(
    system: String,
    conversation: Vec<ImportedTurn>,
) -> Result<Vec<RuntimeMessage>, &'static str> {
    let mut history = imported_history(conversation).map_err(|_| "context")?;
    history.insert(0, RuntimeMessage::system(system));
    Ok(history)
}

// Local scheduling metadata, never a provider option or part of the prompt.
// A separate selector may fail over once, before there is an executable plan.
#[cfg(not(target_os = "ios"))]
#[derive(Deserialize)]
pub(super) struct AndroidPlan {
    #[serde(flatten)]
    pub observation: Observation,
    #[serde(default)]
    pub selector: bool,
}

// A decision is atomic. Buffer the result through the SDK so compatible
// providers that only offer non-streaming chat can also drive Android.
pub(super) struct Buffered(pub OpenAiChatProvider);
impl ModelRuntime for Buffered {
    fn generate<'a>(
        &'a self,
        call: ModelCall,
        sink: &'a mut dyn ModelOutputSink,
    ) -> ProviderFuture<'a, Result<GenerateOutput, ModelError>> {
        sink.request_started(&call);
        let request = kivio_agent_sdk::agent::history::request_from_history(
            &call.history,
            &call.model,
            call.tools,
            call.options,
            call.metadata,
        );
        LanguageModelProvider::generate(&self.0, request)
    }
}

pub(super) async fn decide(obs: Observation, stop: &Notify) -> Result<Value, &'static str> {
    bounded(obs, stop, 4096, explain).await
}

#[cfg(not(target_os = "ios"))]
fn decision_kind(status: Option<u16>, kind: ModelErrorKind) -> &'static str {
    use ModelErrorKind::*;
    match (status, kind) {
        (Some(401 | 403), _) | (_, Auth) => "auth",
        (Some(429), _) | (_, RateLimited) => "limit",
        (Some(413), _) | (_, ContextOverflow) => "context",
        (_, Transport) => "connection",
        (_, ProviderUnavailable) => "service",
        (_, Timeout) => "timeout",
        _ => "request",
    }
}

#[cfg(all(test, not(target_os = "ios")))]
#[test]
fn android_decisions_preserve_stream_failures_without_http_status() {
    use ModelErrorKind::*;
    for (kind, name) in [
        (Auth, "auth"),
        (RateLimited, "limit"),
        (ContextOverflow, "context"),
        (Timeout, "timeout"),
        (Transport, "connection"),
        (ProviderUnavailable, "service"),
        (InvalidRequest, "request"),
    ] {
        assert_eq!(decision_kind(None, kind), name);
    }
    assert_eq!(decision_kind(Some(429), InvalidRequest), "limit");
    assert_eq!(decision_kind(Some(401), InvalidRequest), "auth");
    assert_eq!(decision_kind(Some(413), InvalidRequest), "context");
}

// Only the error class and HTTP status are safe for the Android UI. Keep the
// model's output, provider body, endpoint and credentials out of diagnostics.
#[cfg(not(target_os = "ios"))]
pub(super) async fn android_decision(
    obs: Observation,
    stop: &Notify,
) -> Result<Value, &'static str> {
    let chatgpt = obs.provider.chatgpt;
    let mut diagnostic = None;
    let result = bounded(obs, stop, 4096, |err| {
        if let AgentRunError::Failed {
            cause: AgentFailure::Model { source, .. },
            ..
        } = &err
        {
            diagnostic = Some((decision_kind(source.status, source.kind), source.status));
        }
        let (kind, message) = failure_info(err);
        if chatgpt {
            chatgpt_plan::message(kind, message)
        } else {
            message
        }
    })
    .await;
    match (result, diagnostic) {
        (Err(error), Some((kind, status))) => Ok(json!({
            "error": error, "errorKind": kind, "status": status
        })),
        (result, _) => result,
    }
}

// Both the Android planner and Apple text request have no tools. Give the
// caller a stable failure class. Provider bodies, headers and URLs must
// never cross the native bridge, even on protocol errors.
pub(super) async fn plan(obs: Observation, stop: &Notify) -> Result<Value, &'static str> {
    timed_plan(obs, stop, None).await
}

pub(super) async fn timed_plan(
    obs: Observation,
    stop: &Notify,
    budget: Option<Duration>,
) -> Result<Value, &'static str> {
    text_step(obs, stop, 4096, budget).await
}

// The host supplies only the owner's text exchanges and public observations.
// Each retry has a fresh SDK session without device tools or a screen.
#[cfg(not(target_os = "ios"))]
pub(super) async fn research(obs: Observation, stop: &Notify) -> Result<Value, &'static str> {
    if obs.image.is_some()
        || obs.input.trim().is_empty()
        || obs.input.len() > 24_000
        || obs.system.trim().is_empty()
        || obs.system.len() > 4_800
    {
        return Err("request");
    }
    text_step(obs, stop, 1200, Some(Duration::from_secs(18))).await
}

async fn text_step(
    obs: Observation,
    stop: &Notify,
    max_tokens: u32,
    budget: Option<Duration>,
) -> Result<Value, &'static str> {
    match run_step(obs, stop, max_tokens, budget, |err| failure_info(err).0).await {
        Ok(value) => Ok(value),
        Err(err) => {
            let code = match err {
                "auth" | "model" | "limit" | "timeout" | "network" | "service" | "context" => err,
                "已停止后台任务" => "cancelled",
                "无效的手机操作指令" => "empty",
                _ => "request",
            };
            Ok(json!({"error": code}))
        }
    }
}

pub(super) fn normalize_bounded_error(err: &'static str) -> &'static str {
    match err {
        "auth" | "model" | "limit" | "timeout" | "network" | "service" | "context" | "address"
        | "cancelled" | "invalid" => err,
        "请检查模型地址" => "address",
        "已停止后台任务" => "cancelled",
        "TLS 初始化失败" | "无法初始化 HTTPS 连接" => "network",
        _ => "invalid",
    }
}

pub(super) async fn review_memory(obs: Observation) -> Result<Value, &'static str> {
    if obs.image.is_some()
        || !obs.conversation.is_empty()
        || obs.input.is_empty()
        || obs.input.len() > 8192
        || obs.system.is_empty()
        || obs.system.len() > 4800
    {
        return Err("invalid");
    }
    // One tool-free step. Do not allocate an ordinary chat or a durable session.
    let stop = Notify::new();
    tokio::time::timeout(
        Duration::from_secs(30),
        bounded(obs, &stop, 1024, |err| failure_info(err).0),
    )
    .await
    .map_err(|_| "timeout")?
}

pub(super) async fn bounded(
    obs: Observation,
    stop: &Notify,
    max_tokens: u32,
    report: impl FnOnce(AgentRunError) -> &'static str,
) -> Result<Value, &'static str> {
    run_step(obs, stop, max_tokens, None, report).await
}

async fn run_step(
    obs: Observation,
    stop: &Notify,
    max_tokens: u32,
    budget: Option<Duration>,
    report: impl FnOnce(AgentRunError) -> &'static str,
) -> Result<Value, &'static str> {
    let history = observation_history(obs.system, obs.conversation)?;
    let Online {
        runtime,
        model,
        effort,
    } = online(obs.provider, true)?;
    let meter = stats::Meter::default();
    let mut config = AgentSessionConfig::new(meter.wrap(runtime), &model);
    config.history = history.into();
    config.limits.timeout = Some(Duration::from_secs(60));
    config.limits.max_model_steps = std::num::NonZeroU32::new(1);
    config.options.thinking_enabled = true;
    config.options.thinking_level = effort;
    config.options.max_tokens = max_tokens;
    let mut message = ModelMessage::text(ModelRole::User, obs.input);
    if let Some(url) = obs.image {
        if !url.starts_with("data:image/jpeg;base64,") || url.len() > 8 * 1024 * 1024 {
            return Err("无法读取副屏图片");
        }
        message
            .content
            .push(MessagePart::ImageUrl { url, detail: None });
    }
    let session = AgentSession::new(config);
    let result = tokio::select! {
        biased;
        _=stop.notified()=>{session.abort();return Err("已停止后台任务");},
        output=session.prompt(RuntimeMessage::model(message))=>output.map_err(report)?,
        // Keep expiry inside the owning session. A real stop or replacement
        // wins a race with the deadline and must never dispatch a fallback.
        _=tokio::time::sleep(budget.unwrap_or_default()), if budget.is_some()=>{
            session.abort();
            return Err("timeout");
        },
    };
    if result.content.is_empty() || result.content.len() > 65536 {
        return Err("无效的手机操作指令");
    }
    let mut response = json!({"content":result.content});
    if let Some(stats) = meter.summary(result.usage.as_ref()) {
        response["performance"] = stats;
    }
    Ok(response)
}
