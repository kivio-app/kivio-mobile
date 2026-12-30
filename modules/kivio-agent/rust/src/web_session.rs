//! Public web work has its own, turn-local transcript. Android executes each
//! proposed action under its live permissions. This module has no fetcher.
use super::{
    dialogue, mobile::Observation, online, research_tools, stats, ModelError, ModelErrorKind,
    Notify, Online, PendingToolCall, Provider, RuntimeMessage,
};
use kivio_agent_sdk::model::{MessagePart, ModelMessage, ModelRole, StreamPart};
use serde_json::{json, Value};
use std::{
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};

mod round;
#[cfg(test)]
pub(super) use tests::loopback;
#[cfg(test)]
mod tests;

#[derive(Default)]
pub(super) struct Session {
    connection: Option<(Provider, Online)>,
    history: Vec<RuntimeMessage>,
    opening: Option<SearchOpening>,
    pending: Vec<PendingToolCall>,
    pending_text: Option<String>,
}

struct SearchOpening {
    call: PendingToolCall,
    rejection: Option<Value>,
}

// The host deadline and transport bound the wait for the first delta.
// Wake the idle watchdog once, then update only its last progress time.
#[derive(Default)]
struct Progress {
    started: Notify,
    last: Mutex<Option<Instant>>,
}

impl Progress {
    fn observe(&self, part: &StreamPart) {
        if matches!(part, StreamPart::TextDelta { delta }
            | StreamPart::ReasoningDelta { delta }
            | StreamPart::ToolCallDelta { delta, .. } if !delta.trim().is_empty())
        {
            if self.last.lock().unwrap().replace(Instant::now()).is_none() {
                self.started.notify_one();
            }
        }
    }
}

async fn await_output<T>(
    stop: &Notify,
    progress: &Progress,
    idle: Duration,
    generation: impl Future<Output = Result<T, ModelError>>,
) -> Result<T, &'static str> {
    let expired = async {
        progress.started.notified().await;
        loop {
            let deadline = progress.last.lock().unwrap().expect("first delta") + idle;
            if Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep_until(deadline.into()).await;
        }
    };
    tokio::select! {
        biased;
        _ = stop.notified() => Err("cancelled"),
        result = generation => result.map_err(|err| failure(&err)),
        _ = expired => Err("idle_timeout"),
    }
}

// Only a closed vocabulary crosses JNI. Do not export a provider diagnostic.
fn failure(e: &ModelError) -> &'static str {
    use ModelErrorKind::*;
    match (e.status, e.kind) {
        (Some(401 | 403), _) | (_, Auth) => "auth",
        (Some(429), _) | (_, RateLimited) => "limit",
        (Some(404), _) => "model",
        (Some(408 | 504), _) | (_, Timeout) => "timeout",
        (Some(413), _) | (_, ContextOverflow) => "context",
        (_, Transport) => "network",
        (_, ProviderUnavailable) => "service",
        (_, Cancelled) => "cancelled",
        (_, TruncationRecoveryFailed) => "truncated",
        (_, ToolsUnsupported) => "tools_unsupported",
        (_, InvalidRequest) if dialogue::requires_plain_tools(e) => "tools_unsupported",
        (_, EmptyResponse) => "empty",
        (Some(500..=599), _) => "service",
        (_, Other) => "protocol",
        _ => "request",
    }
}

// Preserve only the public objective and structured receipts between steps.
// Replaying old bodies would both grow the prompt and reintroduce expired
// source IDs. The current observation supplies all live passages and handles.
fn compact(packet: &Value) -> Value {
    fn one(v: &Value) -> Value {
        let mut result = json!({});
        for key in [
            "slot",
            "goal",
            "userQuestion",
            "previousQuestion",
            "originalQuery",
            "query",
            "site",
            "feedback",
        ] {
            if let Some(value) = v.get(key) {
                result[key] = value.clone();
            }
        }
        if let Some(last) = v["attempts"].as_array().and_then(|steps| steps.last()) {
            result["receipt"] = last.clone();
        }
        result
    }
    let mut view = one(packet);
    if let Some(rows) = packet["observations"].as_array() {
        view["observations"] = Value::Array(rows.iter().map(one).collect());
    }
    view
}

impl Session {
    pub(super) fn accepts(&self, count: usize) -> bool {
        self.pending.len() == count
    }

    pub(super) fn resume_search(
        &mut self,
        call: dialogue::web::Opening,
        rejected: bool,
    ) -> Result<(), &'static str> {
        if self.connection.is_some() || self.opening.is_some() || !self.history.is_empty() {
            return Err("protocol");
        }
        let mut call = call.into_pending()?;
        // Replay the provider's identity, never the rejected arguments.
        // Both representations can be used by provider adapters.
        let rejection = rejected.then(|| {
            call.arguments = json!({});
            call.arguments_raw = "{}".into();
            json!({"status":"rejected"})
        });
        self.opening = Some(SearchOpening { call, rejection });
        Ok(())
    }

    fn messages(&self, content: &Value, receipts: &[Value]) -> Vec<RuntimeMessage> {
        let mut history = self.history.clone();
        // The first host observation answers the original assistant call.
        // Keep it pending across failed generations but consume it only once.
        let (pending, receipts) = match &self.opening {
            Some(first) => (
                std::slice::from_ref(&first.call),
                first.rejection.as_slice(),
            ),
            None => (self.pending.as_slice(), receipts),
        };
        if pending.is_empty() {
            history.push(RuntimeMessage::text(ModelRole::User, content.to_string()));
        } else {
            let mut parts = Vec::new();
            if let Some(text) = &self.pending_text {
                parts.push(MessagePart::Text { text: text.clone() });
            }
            parts.extend(pending.iter().map(PendingToolCall::replay_part));
            history.push(RuntimeMessage::model(ModelMessage {
                role: ModelRole::Assistant,
                content: parts,
            }));
            // Independent calls are joined by Android. Pair every call ID
            // exactly once, transmitting the common observation only once.
            for (n, call) in pending.iter().enumerate() {
                let last = n + 1 == pending.len();
                history.push(RuntimeMessage::model(ModelMessage {
                    role: ModelRole::Tool,
                    content: vec![MessagePart::ToolResult {
                        tool_call_id: call.id.clone(),
                        content: if let Some(outcome) = receipts.get(n) {
                            let mut result = outcome.clone();
                            if last {
                                result["observation"] = content.clone()
                            }
                            result.to_string()
                        } else {
                            content.to_string()
                        },
                        is_error: receipts.get(n).is_some_and(|r| r["status"] == "rejected"),
                        artifacts: Vec::new(),
                    }],
                }));
            }
        }
        history
    }

    #[cfg(test)]
    async fn step(&mut self, obs: Observation, stop: &Notify) -> Result<Value, &'static str> {
        self.exchange(obs, stop, &[]).await
    }

    pub(super) async fn exchange(
        &mut self,
        obs: Observation,
        stop: &Notify,
        receipts: &[Value],
    ) -> Result<Value, &'static str> {
        if (!receipts.is_empty() && receipts.len() != self.pending.len())
            || receipts
                .iter()
                .any(|r| !r.is_object() || r.to_string().len() > 1024)
            || obs.image.is_some()
            || obs.input.len() > 24_000
            || obs.system.trim().is_empty()
            || obs.system.len() > 4_800
        {
            return Err("request");
        }
        let packet: Value = serde_json::from_str(&obs.input).map_err(|_| "request")?;
        if !(packet["sources"].is_array() || packet["observations"].is_array()) {
            return Err("request");
        }
        // A rejected opening has no search results or permission to switch
        // sources. Only the host's bounded feedback can accompany the error.
        let rejected = self.opening.as_ref().filter(|o| o.rejection.is_some());
        if rejected.is_some()
            && !(packet.as_object().is_some_and(|p| p.len() == 4)
                && packet["sources"].as_array().is_some_and(Vec::is_empty)
                && packet["remaining"] == 1
                && packet["canQuery"] == true
                && packet["feedback"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.len() <= 1024))
        {
            return Err("request");
        }
        // Only the live request gets this owner's text. Persisting the
        // prefix in self.history would duplicate it on every subsequent call.
        if self.opening.is_some()
            && !obs
                .conversation
                .last()
                .is_some_and(|t| !t.prompt.trim().is_empty() && t.text.is_empty())
        {
            return Err("protocol");
        }
        let mut history = super::mobile::observation_history(obs.system, obs.conversation)?;
        // Credentials, endpoint, model and effort cannot change mid-task.
        if let Some((owner, _)) = &self.connection {
            if *owner != obs.provider {
                return Err("cancelled");
            }
        } else {
            let connected = online(obs.provider.clone(), false).map_err(|_| "request")?;
            self.connection = Some((obs.provider, connected));
        }
        history.extend(self.messages(&packet, receipts));
        let (_, conn) = self.connection.as_ref().ok_or("runtime")?;
        let meter = stats::Meter::default();
        let output =
            round::run(conn, history, research_tools::tools(&packet), &meter, stop).await?;
        let action = !output.tool_calls.is_empty();
        let mut calls = output.tool_calls;
        let mut ids = std::collections::HashSet::new();
        if let Some(first) = rejected {
            ids.insert(&first.call.id);
        }
        if calls.len() > 64
            || calls
                .iter()
                .any(|c| c.id.trim().is_empty() || c.id.len() > 256 || !ids.insert(&c.id))
        {
            return Err("protocol");
        }
        let mut actions = research_tools::actions(&calls);
        for (call, proposal) in calls.iter_mut().zip(&mut actions) {
            if proposal.is_null() || call.arguments_raw.len() > 8192 {
                // The invalid item keeps its ID and will receive its own
                // rejection, but malformed argument fragments are never replayed.
                *proposal = Value::Null;
                call.arguments = json!({});
                call.arguments_raw = "{}".into();
                call.arguments_parse_error = None;
                if !matches!(call.function_name.as_str(), "search_web" | "read_source") {
                    call.function_name = "unavailable".into();
                }
            }
        }
        let mut prose = None;
        let text = if action {
            // Keep intermediate prose on the model side only. Never carry
            // a previous observation's citation handles into a new window.
            if actions.iter().any(Value::is_object)
                && !output.text.trim().is_empty()
                && output.text.len() <= 65536
                && !output.text.contains("[[S")
                && !output.text.contains("[[A")
            {
                prose = Some(output.text);
            }
            if actions.len() == 1 {
                actions[0].to_string()
            } else {
                String::new()
            }
        } else {
            if output.text.trim().is_empty() {
                return Err("empty");
            }
            if output.text.len() > 65536 {
                return Err("truncated");
            }
            output.text
        };
        // A retry cannot append the same tool result twice.
        if !self.pending.is_empty() || self.history.is_empty() {
            self.history = self.messages(&compact(&packet), receipts);
            self.opening = None;
        }
        self.pending = calls;
        self.pending_text = prose;
        let mut reply = json!({"content":text,"nativeAction":action,"nativeCalls":actions});
        if let Some(stat) = meter.summary(output.usage.as_ref()) {
            reply["performance"] = stat;
        }
        Ok(reply)
    }
}
