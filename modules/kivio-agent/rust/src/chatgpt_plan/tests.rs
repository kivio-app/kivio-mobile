use super::*;
use kivio_agent_sdk::model::{GenerateOptions, ModelMessage, ModelRole, ModelTool};

fn provider(endpoint: &str) -> Provider {
    serde_json::from_value(json!({
        "id":"test-account", "endpoint":endpoint, "model":"account-model",
        "key":"local-test-token", "effort":"low", "chatgpt":true
    }))
    .unwrap()
}

#[test]
fn plan_requires_explicit_opt_in_and_exact_endpoint_for_chat_and_decisions() {
    for decision in [false, true] {
        let result = crate::online(provider(ENDPOINT), decision).unwrap();
        assert_eq!(result.model, "account-model");
        assert_eq!(result.effort.as_deref(), Some("low"));
        for url in [
            "http://127.0.0.1/v1/responses",
            "https://gateway.test/v1/responses",
            "https://api.openai.com/v1/chat/completions",
            "https://api.openai.com:443/v1/responses",
            "https://api.openai.com/v1/other/../responses",
            "https://api.openai.com/v1/responses?route=bad",
            "https://api.openai.com/v1/responses#fragment",
        ] {
            assert!(crate::online(provider(url), decision).is_err(), "{url}");
        }
        for key in ["", "token with spaces", "token\r\nheader"] {
            let mut cfg = provider(ENDPOINT);
            cfg.key = key.into();
            assert!(crate::online(cfg, decision).is_err());
        }
    }
    let legacy: Provider = serde_json::from_value(json!({
        "endpoint":"https://api.openai.com/v1/chat/completions", "model":"gpt-5", "key":"test"
    }))
    .unwrap();
    assert!(!legacy.chatgpt);
    assert!(online(legacy).is_err());
}

fn request() -> GenerateRequest {
    let mut user = ModelMessage::text(ModelRole::User, "check the current screen");
    user.content.push(MessagePart::ImageUrl {
        url: "data:image/jpeg;base64,YQ==".into(),
        detail: None,
    });
    GenerateRequest {
        model: "account-model".into(),
        system: "Answer briefly".into(),
        messages: vec![user],
        tools: vec![ModelTool {
            name: "read_document".into(),
            description: "Read the current document".into(),
            input_schema: json!({"type":"object"}),
        }],
        options: GenerateOptions {
            max_tokens: 4096,
            temperature: Some(0.5),
            builtin_web_search: true,
            thinking_level: Some("low".into()),
            provider_options: json!({"store":true,"stream":false,"max_output_tokens":32,
                "previous_response_id":"stale","temperature":1,"metadata":{},"user":"test",
                "background":true,"conversation":"old","prompt_cache_retention":"24h",
                "tools":[{"type":"computer_use"}]}),
            ..Default::default()
        },
        metadata: Default::default(),
    }
}

#[tokio::test]
async fn planner_research_memory_and_screen_decisions_all_reject_legacy_routes() {
    let observation = || mobile::Observation {
        conversation: Vec::new(),
        provider: provider("http://127.0.0.1:0/v1/chat/completions"),
        system: "do not call".into(),
        input: "example".into(),
        image: None,
    };
    let stop = Notify::new();
    let expected = json!({"error":"request"});
    assert_eq!(mobile::plan(observation(), &stop).await.unwrap(), expected);
    assert_eq!(
        mobile::research(observation(), &stop).await.unwrap(),
        expected
    );
    let error = online(observation().provider).err().unwrap();
    assert_eq!(
        mobile::review_memory(observation()).await.unwrap_err(),
        error
    );
    let mut screen = observation();
    screen.image = Some("data:image/jpeg;base64,YQ==".into());
    assert_eq!(
        mobile::android_decision(screen, &stop).await.unwrap_err(),
        error
    );
}

#[test]
fn stateless_stream_has_only_plan_headers_and_preserves_images_and_namespaced_tools() {
    let plan = Plan {
        client: client().unwrap(),
        token: "local-test-token".into(),
    };
    let wire = plan.request(request()).unwrap();
    assert_eq!(wire.url().as_str(), ENDPOINT);
    assert_eq!(wire.method(), reqwest::Method::POST);
    assert_eq!(wire.headers()["authorization"], "Bearer local-test-token");
    assert_eq!(wire.headers()["accept"], "text/event-stream");
    for key in [
        "chatgpt-account-id",
        "originator",
        "openai-beta",
        "x-session-id",
    ] {
        assert!(!wire.headers().contains_key(key));
    }
    let json: Value = serde_json::from_slice(wire.body().unwrap().as_bytes().unwrap()).unwrap();
    assert!(!json.to_string().contains("local-test-token"));
    assert_eq!(json["stream"], true);
    assert_eq!(json["store"], false);
    assert_eq!(json["instructions"], "Answer briefly");
    assert_eq!(json["input"][0]["role"], "user");
    assert_eq!(json["input"][0]["content"][1]["type"], "input_image");
    assert_eq!(
        json["input"][0]["content"][1]["image_url"],
        "data:image/jpeg;base64,YQ=="
    );
    assert_eq!(json["reasoning"]["effort"], "low");
    assert_eq!(json["tools"][0]["type"], "namespace");
    assert_eq!(json["tools"][0]["name"], NAMESPACE);
    assert_eq!(json["tools"][0]["tools"][0]["name"], "read_document");
    assert_eq!(json["tools"][1]["type"], "web_search");
    for field in [
        "messages",
        "max_output_tokens",
        "temperature",
        "previous_response_id",
        "user",
        "metadata",
        "background",
        "conversation",
        "prompt_cache_retention",
    ] {
        assert!(json.get(field).is_none(), "{field}");
    }
    let mut decision = request();
    decision.tools.clear();
    decision.options.builtin_web_search = false;
    let wire = body(decision).unwrap();
    assert_eq!(wire["stream"], true);
    assert!(wire.get("tools").is_none());
}

fn tool() -> Value {
    json!({"type":"function_call","namespace":"kivio","id":"fc_1","name":"read_document",
        "call_id":"call_1","arguments":"{}","status":"completed"})
}

fn completed(output: Value) -> Value {
    json!({"type":"response.completed","response":{"status":"completed","output":output,
        "usage":{"input_tokens":10,"output_tokens":5}}})
}

#[test]
fn partial_terminal_snapshot_retains_only_replayable_reasoning_once() {
    let opaque = json!({"type":"reasoning","id":"r1","encrypted_content":"opaque","summary":[]});
    for output in [
        json!([tool()]),
        json!([opaque, tool()]),
        json!([{"type":"reasoning","id":"r1","summary":[]},tool()]),
    ] {
        let mut stream = Stream {
            items: vec![
                opaque.clone(),
                opaque.clone(),
                json!({"type":"reasoning","id":"r2"}),
                tool(),
            ],
            ..Default::default()
        };
        let result = stream
            .event(completed(output), "account-model", &mut |_| Ok(()))
            .unwrap()
            .unwrap();
        assert_eq!(result.tool_calls.len(), 1);
        assert_eq!(result.reasoning_items.len(), 1);
        assert_eq!(
            result.reasoning_items[0].item["encrypted_content"],
            "opaque"
        );
        assert_eq!(result.reasoning_items[0].model, "account-model");
    }
}

#[test]
fn completed_local_call_is_committed_once_and_replayed_with_its_result() {
    for output in [json!([]), json!([tool()])] {
        let mut stream = Stream::default();
        let mut emitted = Vec::new();
        let mut sink = |part| {
            emitted.push(part);
            Ok(())
        };
        assert!(stream
            .event(
                json!({"type":"response.output_item.done","item":tool()}),
                "account-model",
                &mut sink
            )
            .unwrap()
            .is_none());
        assert!(emitted.is_empty());
        let out = stream
            .event(completed(output), "account-model", &mut |p| {
                emitted.push(p);
                Ok(())
            })
            .unwrap()
            .unwrap();
        assert_eq!(out.tool_calls.len(), 1);
        assert_eq!(out.tool_calls[0].function_name, "read_document");
        assert_eq!(out.tool_calls[0].arguments, json!({}));
        assert_eq!(
            emitted
                .iter()
                .filter(|p| matches!(p, StreamPart::ToolCallDone { .. }))
                .count(),
            1
        );
        let mut next = request();
        next.messages.push(out.replay_message());
        next.messages.push(ModelMessage {
            role: ModelRole::Tool,
            content: vec![MessagePart::ToolResult {
                tool_call_id: out.tool_calls[0].id.clone(),
                content: "file contents".into(),
                is_error: false,
                artifacts: vec![],
            }],
        });
        let input = &body(next).unwrap()["input"];
        assert_eq!(input[1]["namespace"], "kivio");
        assert_eq!(input[1]["call_id"], "call_1");
        assert_eq!(
            input[2],
            json!({"type":"function_call_output","call_id":"call_1","output":"file contents"})
        );
    }
}

#[test]
fn rejects_foreign_or_duplicate_calls_and_failed_terminal_states_before_tool_execution() {
    let mut foreign = tool();
    foreign["namespace"] = json!("foreign");
    let mut inconsistent = completed(json!([tool()]));
    inconsistent["response"]["incomplete_details"] = json!({"reason":"limit"});
    for terminal in [
        completed(json!([foreign])),
        completed(json!([tool(), tool()])),
        inconsistent,
        json!({"type":"response.incomplete","response":{"status":"incomplete"}}),
        json!({"type":"response.cancelled"}),
        json!({"type":"response.completed","response":{"status":"failed"}}),
    ] {
        let mut stream = Stream::default();
        let mut sink = |_| panic!("no tool may run on this stream");
        stream
            .event(
                json!({"type":"response.output_item.done","item":tool()}),
                "model",
                &mut sink,
            )
            .unwrap();
        assert!(stream.event(terminal, "model", &mut sink).is_err());
    }
}

// Simulate only the inbound HTTP response. The subscription URL and bearer
// header are never replaced by a test transport in the production code.
async fn fixture(status: u16, data: String) -> reqwest::Response {
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let worker = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        for line in BufReader::new(&socket).lines() {
            let line = line.unwrap();
            if line.is_empty() {
                break;
            }
            assert!(!line.to_lowercase().starts_with("authorization:"));
        }
        write!(socket, "HTTP/1.1 {status} Fixture\r\nContent-Type: text/event-stream\r\nLocation: http://{address}/redirect\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",data.len()).unwrap();
    });
    let response = client()
        .unwrap()
        .get(format!("http://{address}/fixture"))
        .send()
        .await
        .unwrap();
    worker.join().unwrap();
    response
}

#[tokio::test]
async fn text_is_streamed_once_and_only_completed_events_finalize_it() {
    let delta = json!({"type":"response.output_text.delta","delta":"你"});
    let done =
        completed(json!([{"type":"message","content":[{"type":"output_text","text":"你好"}]}]));
    let reply = fixture(
        200,
        format!("data: {delta}\r\n\r\ndata: {done}\r\n\r\ndata: [DONE]\n\n"),
    )
    .await;
    let mut live = String::new();
    let output = decode(reply, "account-model", &mut |part| {
        if let StreamPart::TextDelta { delta } = part {
            live.push_str(&delta);
        }
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(output.text, "你好");
    assert_eq!(live, output.text);
    assert_eq!(output.usage.unwrap().output_tokens, Some(5));
    for suffix in [
        "",
        "data: [DONE]\n\n",
        "data: {\"type\":\"response.done\"}\n\n",
    ] {
        let response = fixture(200, format!("data: {delta}\n\n{suffix}")).await;
        assert_eq!(
            decode(response, "account-model", &mut |_| Ok(()))
                .await
                .unwrap_err()
                .kind,
            ModelErrorKind::Transport
        );
    }
}

#[tokio::test]
async fn http_errors_redirects_and_plan_failures_do_not_expose_raw_diagnostics() {
    use ModelErrorKind::*;
    for (status, expected) in [
        (401, Auth),
        (403, Auth),
        (429, RateLimited),
        (503, ProviderUnavailable),
        (307, Other),
    ] {
        let reply = fixture(
            status,
            json!({"error":{"message":"never-echo-me"}}).to_string(),
        )
        .await;
        let error = decode(reply, "model", &mut |_| Ok(())).await.unwrap_err();
        assert_eq!(error.kind, expected);
        assert_eq!(error.status, Some(status));
        assert!(!format!("{error:?}").contains("never-echo-me"));
    }
    for (code, expected) in [
        ("subscription_sharing_usage_limit_exceeded", RateLimited),
        ("server_is_overloaded", ProviderUnavailable),
        ("subscription_sharing_invalid_user", Auth),
        ("subscription_sharing_route_not_supported", InvalidRequest),
    ] {
        let event = json!({"type":"response.failed","response":{"error":{"code":code,"message":"never-echo-me"}}});
        let reply = fixture(200, format!("data: {event}\n\n")).await;
        let error = decode(reply, "model", &mut |_| Ok(())).await.unwrap_err();
        assert_eq!(error.kind, expected);
        assert!(!format!("{error:?}").contains("never-echo-me"));
    }
    // Null error fields, content filters, tools rejections and zero-arg calls.
    let mod_event = json!({
        "type": "response.incomplete",
        "response": {"status": "incomplete", "error": null, "incomplete_details": {"reason": "content_filter"}}
    });
    let reply = fixture(200, format!("data: {mod_event}\n\n")).await;
    assert_eq!(
        decode(reply, "model", &mut |_| Ok(())).await.unwrap_err().kind,
        ContentModeration
    );
    let trunc_event = json!({
        "type": "response.completed",
        "response": {"status": "incomplete", "error": null, "incomplete_details": {"reason": "max_output_tokens"}}
    });
    let reply = fixture(200, format!("data: {trunc_event}\n\n")).await;
    assert_eq!(
        decode(reply, "model", &mut |_| Ok(())).await.unwrap_err().kind,
        TruncationRecoveryFailed
    );
    let tools_reply = fixture(
        400,
        json!({"error":{"message":"Tools are not supported by never-echo-me"}}).to_string(),
    )
    .await;
    let tools_err = decode(tools_reply, "model", &mut |_| Ok(())).await.unwrap_err();
    assert_eq!(tools_err.kind, ToolsUnsupported);
    assert!(!format!("{tools_err:?}").contains("never-echo-me"));

    let empty_arg_call = completed(json!([{
        "type": "function_call",
        "namespace": NAMESPACE,
        "status": "completed",
        "call_id": "call_empty_args",
        "name": "phone_status",
        "arguments": ""
    }]));
    let reply = fixture(200, format!("data: {empty_arg_call}\n\n")).await;
    let out = decode(reply, "model", &mut |_| Ok(())).await.unwrap();
    assert_eq!(out.tool_calls.len(), 1);
    assert_eq!(out.tool_calls[0].function_name, "phone_status");
    assert_eq!(out.tool_calls[0].arguments, json!({}));
}
