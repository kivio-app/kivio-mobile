//! ChatGPT subscription transport. The phone's pinned SDK predates desktop's
//! responses::chatgpt_plan. Reuse its message, SSE and final output codecs, but
//! require the plan namespace and response.completed before committing tools.
use super::*;
use kivio_agent_sdk::{
    agent::{history::request_from_history, provider_runtime::ModelDelivery},
    model::{
        responses, sse::SseDecoder, stream_read_error, GenerateRequest, MessagePart, StreamPart,
        StreamSink,
    },
};
use reqwest::header::{ACCEPT, ACCEPT_ENCODING};

const ENDPOINT: &str = "https://api.openai.com/v1/responses";
const NAMESPACE: &str = "kivio";
const LABEL: &str = "ChatGPT Responses";

struct Plan {
    client: reqwest::Client,
    token: String,
}

pub(super) fn online(provider: Provider) -> Result<Online, &'static str> {
    // Check the *original* spelling as well as using a constant for the POST.
    // Never resolve relative paths, rotate API keys, or retry another provider.
    if !provider.chatgpt || provider.endpoint != ENDPOINT {
        return Err("ChatGPT 订阅仅支持 OpenAI 官方 Responses 接口");
    }
    if provider.key.is_empty() || !provider.key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("请重新登录 ChatGPT");
    }
    if provider.model.is_empty() || !provider.model.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("请选择 ChatGPT 模型");
    }
    Ok(Online {
        runtime: Arc::new(Plan {
            client: client()?,
            token: provider.key,
        }),
        model: provider.model,
        effort: provider.effort.filter(|level| !level.is_empty()),
    })
}

fn invalid() -> ModelError {
    ModelError::with_kind(LABEL, ModelErrorKind::InvalidRequest)
}

pub(super) fn message(kind: &str, fallback: &'static str) -> &'static str {
    match kind {
        "auth" => "请重新登录 ChatGPT 或检查订阅和模型权限。",
        "model" => "当前 ChatGPT 订阅无法使用这个模型，请重新选择模型。",
        "invalid" => "ChatGPT 请求未完成，请检查所选模型和工具支持。",
        _ => fallback,
    }
}

fn body(mut request: GenerateRequest) -> Result<Value, ModelError> {
    if request
        .messages
        .iter()
        .flat_map(|m| &m.content)
        .any(|p| matches!(p, MessagePart::Video { .. }))
    {
        return Err(invalid());
    }
    // No provider-specific overrides from a restored API-key session. The SDK
    // accepts arbitrary JSON here, including unsupported stateful parameters.
    request.options.provider_options = Value::Null;
    request.options.max_tokens = 0;
    request.options.temperature = None;
    let mut body = responses::request_body(&request, true, &Default::default());
    for item in body["input"].as_array_mut().ok_or_else(invalid)? {
        if item["role"] == "system" {
            item["role"] = json!("developer");
        }
        if item["type"] == "function_call" {
            item["namespace"] = json!(NAMESPACE);
        }
    }
    if let Some(tools) = body.get_mut("tools").and_then(Value::as_array_mut) {
        let mut local = Vec::new();
        for tool in std::mem::take(tools) {
            match tool["type"].as_str() {
                Some("function") => local.push(tool),
                Some("web_search") => tools.push(tool),
                _ => return Err(invalid()),
            }
        }
        if !local.is_empty() {
            tools.insert(
                0,
                json!({"type":"namespace","name":NAMESPACE,
                "description":"Tools executed locally by Kivio.","tools":local}),
            );
        }
    }
    Ok(body)
}

impl Plan {
    fn request(&self, input: GenerateRequest) -> Result<reqwest::Request, ModelError> {
        self.client
            .post(ENDPOINT)
            .header(ACCEPT, "text/event-stream")
            .header(ACCEPT_ENCODING, "identity")
            .bearer_auth(&self.token)
            .json(&body(input)?)
            .build()
            .map_err(|_| invalid())
    }
}

impl ModelRuntime for Plan {
    fn generate<'a>(
        &'a self,
        call: ModelCall,
        sink: &'a mut dyn ModelOutputSink,
    ) -> ProviderFuture<'a, Result<GenerateOutput, ModelError>> {
        Box::pin(async move {
            sink.request_started(&call);
            let request = self.request(request_from_history(
                &call.history,
                &call.model,
                call.tools,
                call.options,
                call.metadata,
            ))?;
            let response = self
                .client
                .execute(request)
                .await
                .map_err(|e| stream_read_error(LABEL, &e))?;
            if call.delivery == ModelDelivery::Collected {
                decode(response, &call.model, &mut |_| Ok(())).await
            } else {
                decode(response, &call.model, sink).await
            }
        })
    }
}

// Keep only the failure class and status. Neither an HTTP error page nor a
// provider diagnostic (which may echo credentials) belongs in the transcript.
fn failure(event: &Value, status: Option<u16>) -> ModelError {
    use ModelErrorKind::*;
    let incomplete_reason = event["response"]["incomplete_details"]["reason"]
        .as_str()
        .or_else(|| event["incomplete_details"]["reason"].as_str());
    if incomplete_reason == Some("content_filter") {
        return ModelError::with_kind(LABEL, ContentModeration);
    }
    if incomplete_reason.is_some()
        || event["type"] == "response.incomplete"
        || (event["status"] == "incomplete" && event["error"].is_null())
        || (event["response"]["status"] == "incomplete" && event["response"]["error"].is_null())
    {
        return ModelError::with_kind(LABEL, TruncationRecoveryFailed);
    }
    let nested = event["response"]
        .get("error")
        .filter(|v| !v.is_null())
        .or_else(|| event.get("error").filter(|v| !v.is_null()));
    let payload = nested.unwrap_or(event);
    let code = payload["code"].as_str().or_else(|| {
        if nested.is_some() {
            payload["type"].as_str()
        } else {
            None
        }
    });
    let body_signal = payload.to_string();
    let mut error = match status {
        Some(status) => ModelError::from_provider_http(status, &body_signal, LABEL.into()),
        None => {
            if code.is_some() {
                ModelError::from_provider_stream(code, LABEL.into())
            } else {
                let mut classified = ModelError::from_provider_http(400, &body_signal, LABEL.into());
                classified.status = None;
                classified
            }
        }
    };
    error.kind = match code {
        Some(
            "subscription_sharing_usage_limit_exceeded"
            | "subscription_sharing_workplace_individual_usage_limit_exceeded"
            | "rate_limit_exceeded"
            | "insufficient_quota",
        ) => RateLimited,
        Some(
            "subscription_sharing_usage_unavailable"
            | "subscription_sharing_user_unavailable"
            | "server_is_overloaded",
        ) => ProviderUnavailable,
        Some(
            "subscription_sharing_user_not_eligible"
            | "subscription_sharing_invalid_user"
            | "chatpass_v2_scope_not_authorized"
            | "chatpass_v2_invalid_authorization_context"
            | "invalid_token"
            | "token_expired"
            | "invalid_api_key"
            | "authentication_error",
        ) => Auth,
        Some(
            "subscription_sharing_unsupported_capability"
            | "subscription_sharing_route_not_supported",
        ) => InvalidRequest,
        Some("context_length_exceeded" | "string_above_max_length" | "max_tokens_exceeded") => {
            ContextOverflow
        }
        Some("content_policy_violation" | "content_filter") => ContentModeration,
        _ => error.kind,
    };
    error.message = LABEL.into();
    error.provider_code = None;
    error
}

async fn decode(
    mut response: reqwest::Response,
    model: &str,
    sink: &mut dyn StreamSink,
) -> Result<GenerateOutput, ModelError> {
    let status = response.status().as_u16();
    if status != 200 {
        let mut raw = Vec::new();
        while let Ok(Some(chunk)) = response.chunk().await {
            if raw.len() + chunk.len() > 65536 {
                break;
            }
            raw.extend_from_slice(&chunk);
        }
        return Err(failure(
            &serde_json::from_slice(&raw).unwrap_or_default(),
            Some(status),
        ));
    }
    let mut decoder = SseDecoder::default();
    let mut state = Stream::default();
    let mut remaining = 16 * 1024 * 1024usize;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| stream_read_error(LABEL, &e))?
    {
        remaining = remaining.checked_sub(chunk.len()).ok_or_else(invalid)?;
        for data in decoder.push(&chunk) {
            if data.trim() == "[DONE]" {
                return Err(ModelError::stream_ended_early(LABEL));
            }
            if data.trim().is_empty() {
                continue;
            }
            let event: Value = serde_json::from_str(&data).map_err(|_| invalid())?;
            if let Some(output) = state.event(event, model, sink)? {
                return Ok(output);
            }
        }
    }
    Err(ModelError::stream_ended_early(LABEL))
}

#[derive(Default)]
struct Stream {
    text: String,
    items: Vec<Value>,
}

fn call_id(item: &Value) -> Result<&str, ModelError> {
    if item["namespace"] != NAMESPACE
        || item["status"].as_str().is_some_and(|s| s != "completed")
        || item["name"].as_str().is_none_or(str::is_empty)
        || !item["arguments"].is_string()
    {
        return Err(invalid());
    }
    item["call_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(invalid)
}

impl Stream {
    fn complete(&mut self, response: &mut Value) -> Result<(), ModelError> {
        if response["status"] != "completed"
            || !response["error"].is_null()
            || !response["incomplete_details"].is_null()
        {
            return Err(failure(response, None));
        }
        // The terminal snapshot may omit output_item.done events. Keep the
        // snapshot authoritative for each call ID and dispatch each at most once.
        if response["output"].is_null() || response["output"].as_array().is_some_and(Vec::is_empty)
        {
            response["output"] = Value::Array(std::mem::take(&mut self.items));
        }
        let output = response["output"].as_array_mut().ok_or_else(invalid)?;
        let mut calls = std::collections::HashSet::new();
        for item in output.iter().filter(|i| i["type"] == "function_call") {
            if !calls.insert(call_id(item)?.to_owned()) {
                return Err(invalid());
            }
        }
        // A stateless tool continuation also needs its opaque reasoning
        // items. Some terminal snapshots keep only the call (or just an
        // item ID). Never replace a complete terminal item or replay text.
        let mut recovered = Vec::new();
        for item in self.items.drain(..) {
            if item["type"] == "function_call" {
                if calls.insert(call_id(&item)?.to_owned()) {
                    output.push(item);
                }
            } else if item["type"] == "reasoning"
                && item["encrypted_content"]
                    .as_str()
                    .is_some_and(|v| !v.trim().is_empty())
            {
                let existing = output.iter_mut().chain(recovered.iter_mut()).find(|other| {
                    other["type"] == "reasoning"
                        && (item["id"]
                            .as_str()
                            .is_some_and(|id| !id.is_empty() && other["id"] == id)
                            || other["encrypted_content"] == item["encrypted_content"])
                });
                if let Some(other) = existing {
                    if other["encrypted_content"]
                        .as_str()
                        .is_none_or(|v| v.trim().is_empty())
                    {
                        other["encrypted_content"] = item["encrypted_content"].clone();
                    }
                } else {
                    recovered.push(item);
                }
            }
        }
        output.splice(..0, recovered);
        Ok(())
    }

    fn event(
        &mut self,
        mut event: Value,
        model: &str,
        sink: &mut dyn StreamSink,
    ) -> Result<Option<GenerateOutput>, ModelError> {
        match event["type"].as_str() {
            Some("response.output_text.delta") => {
                let delta = event["delta"].as_str().ok_or_else(invalid)?;
                self.text.push_str(delta);
                sink.emit(StreamPart::TextDelta {
                    delta: delta.into(),
                })?;
            }
            Some("response.output_item.done") => self.items.push(event["item"].take()),
            Some("response.failed" | "error") => return Err(failure(&event, None)),
            Some("response.cancelled") => {
                return Err(ModelError::with_kind(LABEL, ModelErrorKind::Cancelled))
            }
            Some("response.incomplete") => return Err(failure(&event, None)),
            Some("response.completed") => {
                let response = &mut event["response"];
                self.complete(response)?;
                let mut out = responses::output_from_responses(response, "", LABEL)?;
                for item in &mut out.reasoning_items {
                    item.model = model.into();
                }
                if out.text.is_empty() {
                    out.text = std::mem::take(&mut self.text);
                } else if let Some(suffix) =
                    out.text.strip_prefix(&self.text).filter(|s| !s.is_empty())
                {
                    sink.emit(StreamPart::TextDelta {
                        delta: suffix.into(),
                    })?;
                }
                for call in &out.tool_calls {
                    sink.emit(StreamPart::ToolCallStart {
                        id: call.id.clone(),
                        name: call.function_name.clone(),
                    })?;
                    sink.emit(StreamPart::ToolCallDone { call: call.clone() })?;
                }
                return Ok(Some(out));
            }
            _ => {}
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests;
