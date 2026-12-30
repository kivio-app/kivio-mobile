//! One SDK turn per host exchange. The SDK owns streaming and scheduling.
//! Android owns execution, so only its receipts enter the next request.
use super::{await_output, failure, stats, Duration, Mutex, Notify, Online, Progress};
use kivio_agent_sdk::{
    agent::{
        content::{AgentToolCall, AgentToolStatus},
        control::AgentRunHandle,
        events::RetryStatus,
        execute::{ToolFuture, ToolPreparation, ToolProgress},
        provider_runtime::{ModelCall, ModelOutputSink, ModelRuntime, ProviderFuture},
        session::{PolicyFuture, RunSnapshot, SessionPolicy, TurnDecision},
        types::AgentRunStatus,
        AgentFailure, AgentRunError, AgentSession, AgentSessionConfig, RuntimeMessage,
        ToolExecutionContext, ToolExecutor, ToolExecutorFuture,
    },
    model::{
        FinishKind, GenerateOutput, ModelError, ModelTool, ModelUsage, PendingToolCall, StreamPart,
        StreamSink,
    },
    tools::ToolDefinition,
};
use std::{num::NonZeroU32, sync::Arc};

#[cfg(test)]
mod tests;

pub(super) struct Reply {
    pub(super) text: String,
    pub(super) tool_calls: Vec<PendingToolCall>,
    pub(super) usage: Option<ModelUsage>,
}

// Do not register any transport or native operation as an SDK tool. This
// executor defers every proposal, including a batch, until host validation.
struct Android;

impl ToolExecutor for Android {
    fn before_tool_call<'a>(
        &'a self,
        _: &'a ToolProgress<'a>,
        _: &'a ToolExecutionContext<'a>,
        _: &'a ToolDefinition,
        _: PendingToolCall,
        mut record: AgentToolCall,
    ) -> ToolFuture<'a, Result<ToolPreparation, String>> {
        record.status = AgentToolStatus::Skipped;
        Box::pin(async move { Ok(ToolPreparation::Complete(record, String::new(), vec![])) })
    }

    fn call<'a>(
        &'a self,
        _: &'a ToolProgress<'a>,
        _: &'a ToolExecutionContext<'a>,
        _: &'a ToolDefinition,
        _: serde_json::Value,
    ) -> ToolExecutorFuture<'a> {
        Box::pin(async { Err("Android must authorize and execute web tools".into()) })
    }
}

impl SessionPolicy for Android {
    fn finish_turn<'a>(
        &'a mut self,
        _: RunSnapshot<'a>,
        _: AgentRunHandle<'a>,
    ) -> PolicyFuture<'a, Result<TurnDecision, String>> {
        Box::pin(async { Ok(TurnDecision::Stop) })
    }
}

// SDK tool records are display summaries. Retain the provider's original
// ordered call IDs, signatures, raw arguments and parse errors for replay.
struct Capture {
    inner: Arc<dyn ModelRuntime>,
    progress: Progress,
    reply: Mutex<Option<Result<Reply, &'static str>>>,
}

impl ModelRuntime for Capture {
    fn generate<'a>(
        &'a self,
        call: ModelCall,
        sink: &'a mut dyn ModelOutputSink,
    ) -> ProviderFuture<'a, Result<GenerateOutput, ModelError>> {
        Box::pin(async move {
            let mut forward = Forward(&self.progress, sink);
            let result = self.inner.generate(call, &mut forward).await;
            *self.reply.lock().unwrap() = Some(match &result {
                Err(error) => Err(failure(error)),
                Ok(output) if output.cancelled => Err("cancelled"),
                Ok(output) => match output.finish_reason.as_ref().map(|r| r.kind) {
                    Some(FinishKind::Cancelled) => Err("cancelled"),
                    Some(FinishKind::Length) => Err("truncated"),
                    Some(FinishKind::ContextOverflow) => Err("context"),
                    Some(FinishKind::ContentFilter) => Err("request"),
                    _ if output.tool_calls.is_empty() && output.text.trim().is_empty() => {
                        Err("empty")
                    }
                    // The SDK's Stop boundary after tools leaves result.content
                    // empty. Keep only the public text alongside the raw calls.
                    _ => Ok(Reply {
                        text: if output.tool_calls.is_empty() {
                            String::new()
                        } else {
                            output.text.clone()
                        },
                        tool_calls: output.tool_calls.clone(),
                        usage: None,
                    }),
                },
            });
            result
        })
    }
}

struct Forward<'a>(&'a Progress, &'a mut dyn ModelOutputSink);
impl StreamSink for Forward<'_> {
    fn emit(&mut self, part: StreamPart) -> Result<(), ModelError> {
        self.0.observe(&part);
        self.1.emit(part)
    }
}
impl ModelOutputSink for Forward<'_> {
    fn request_started(&mut self, call: &ModelCall) {
        self.1.request_started(call)
    }
    fn retry(&mut self, status: RetryStatus) {
        self.1.retry(status)
    }
    fn reset_attempt(&mut self) {
        self.1.reset_attempt()
    }
    fn draft_snapshot(&self) -> Vec<(String, String)> {
        self.1.draft_snapshot()
    }
}

pub(super) async fn run(
    conn: &Online,
    history: Vec<RuntimeMessage>,
    tools: Vec<ModelTool>,
    meter: &stats::Meter,
    stop: &Notify,
) -> Result<Reply, &'static str> {
    let runtime = Arc::new(Capture {
        inner: meter.wrap(conn.runtime.clone()),
        progress: Progress::default(),
        reply: Mutex::new(None),
    });
    let mut config = AgentSessionConfig::new(runtime.clone(), &conn.model).with_policy(Android);
    config.history = history.into();
    config.options.max_tokens = 4096;
    config.options.builtin_web_search = false;
    config.options.thinking_level = conn.effort.clone();
    config.limits.max_model_steps = NonZeroU32::new(1);
    for tool in tools {
        config
            .tools
            .register_dynamic(ToolDefinition::new(tool), Arc::new(Android))
            .map_err(|_| "request")?;
    }
    // continue_run enters run_agent_loop without inventing a second user
    // message after a tool result. Dropping its waiter requests an SDK stop.
    let session = AgentSession::new(config);
    let outcome = await_output(stop, &runtime.progress, Duration::from_secs(18), async {
        Ok(session.continue_run().await)
    })
    .await?;
    let reply = runtime.reply.lock().unwrap().take().transpose()?;
    let result = outcome.map_err(|error| match error {
        AgentRunError::Failed {
            cause: AgentFailure::Model { source, .. },
            ..
        } => failure(&source),
        AgentRunError::Admission(_) => "request",
        _ => "runtime",
    })?;
    if result.status == AgentRunStatus::Cancelled {
        return Err("cancelled");
    }
    let mut reply = reply.ok_or("runtime")?;
    if result.status != AgentRunStatus::Completed
        || result.tool_records.len() != reply.tool_calls.len()
    {
        return Err("protocol");
    }
    if reply.tool_calls.is_empty() {
        reply.text = result.content;
    }
    reply.usage = result.usage;
    Ok(reply)
}
