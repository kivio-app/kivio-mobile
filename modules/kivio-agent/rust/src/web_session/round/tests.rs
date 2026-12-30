use super::*;
use kivio_agent_sdk::model::{FinishReason, ModelErrorKind, ModelRole};
use std::sync::atomic::{AtomicUsize, Ordering};

struct Probe {
    output: Option<Result<GenerateOutput, ModelError>>,
    requests: AtomicUsize,
    started: Notify,
    dropped: Notify,
}

struct InFlight<'a>(&'a Notify);
impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

impl ModelRuntime for Probe {
    fn generate<'a>(
        &'a self,
        call: ModelCall,
        sink: &'a mut dyn ModelOutputSink,
    ) -> ProviderFuture<'a, Result<GenerateOutput, ModelError>> {
        Box::pin(async move {
            self.requests.fetch_add(1, Ordering::SeqCst);
            assert!(call.metadata.conversation_id.is_some() && call.metadata.message_id.is_some());
            assert!(!call.options.builtin_web_search);
            assert_eq!(call.tools.len(), 1);
            assert_eq!(call.tools[0].name, "search_web");
            let _in_flight = InFlight(&self.dropped);
            sink.request_started(&call);
            sink.emit(StreamPart::ReasoningDelta {
                delta: "checking".into(),
            })?;
            self.started.notify_one();
            match &self.output {
                Some(result) => result.clone(),
                None => std::future::pending().await,
            }
        })
    }
}

fn probe(output: Option<Result<GenerateOutput, ModelError>>) -> Arc<Probe> {
    Arc::new(Probe {
        output,
        requests: AtomicUsize::new(0),
        started: Notify::new(),
        dropped: Notify::new(),
    })
}

async fn exchange(runtime: Arc<Probe>, stop: &Notify) -> Option<&'static str> {
    let conn = Online {
        runtime,
        model: "local-test".into(),
        effort: None,
    };
    let packet = serde_json::json!({"canQuery":true,"remaining":1,"sources":[]});
    run(
        &conn,
        vec![RuntimeMessage::text(ModelRole::User, packet.to_string())],
        super::super::research_tools::tools(&packet),
        &stats::Meter::default(),
        stop,
    )
    .await
    .err()
}

#[tokio::test]
async fn host_stop_drops_the_running_sdk_stream_and_never_restarts_it() {
    let runtime = probe(None);
    let stop = Notify::new();
    tokio::time::timeout(Duration::from_secs(3), async {
        let (failure, _) = tokio::join!(exchange(runtime.clone(), &stop), async {
            runtime.started.notified().await;
            stop.notify_one();
            runtime.dropped.notified().await;
        });
        assert_eq!(failure, Some("cancelled"));
        assert_eq!(runtime.requests.load(Ordering::SeqCst), 1);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn sdk_failure_never_retries_dispatched_work_or_exposes_partial_calls() {
    let mut cut = GenerateOutput::text("unfinished".into(), None);
    cut.finish_reason = Some(FinishReason::from_openai("length"));
    cut.tool_calls.push(PendingToolCall {
        id: "partial".into(),
        function_name: "search_web".into(),
        arguments: serde_json::json!({"query":"test"}),
        arguments_raw: r#"{"query":"test"}"#.into(),
        arguments_parse_error: None,
        signature: None,
    });
    let failed = |kind| {
        Err(ModelError::with_kind(
            "private diagnostic".to_string(),
            kind,
        ))
    };
    for (output, expected) in [
        (Ok(cut), "truncated"),
        (Ok(GenerateOutput::text(String::new(), None)), "empty"),
        (failed(ModelErrorKind::Transport), "network"),
        (failed(ModelErrorKind::Timeout), "timeout"),
        (failed(ModelErrorKind::ContextOverflow), "context"),
        (
            failed(ModelErrorKind::ToolsUnsupported),
            "tools_unsupported",
        ),
    ] {
        let runtime = probe(Some(output));
        assert_eq!(
            exchange(runtime.clone(), &Notify::new()).await,
            Some(expected)
        );
        assert_eq!(runtime.requests.load(Ordering::SeqCst), 1);
    }
}
