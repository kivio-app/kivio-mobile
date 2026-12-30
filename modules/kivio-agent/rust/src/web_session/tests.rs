use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Instant;

// Only the provider is scripted. Capture the SDK's actual HTTP request bodies
// so a JSON action in user text cannot stand in for a native tool exchange.
pub(crate) fn loopback(deltas: Vec<Value>) -> (String, thread::JoinHandle<Vec<Value>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    );
    let worker = thread::spawn(move || {
        let mut requests = Vec::new();
        for delta in deltas {
            let deadline = Instant::now() + Duration::from_secs(6);
            let mut socket = loop {
                match listener.accept() {
                    Ok((socket, _)) => break socket,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(Instant::now() < deadline, "missing model request");
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(e) => panic!("{e}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line.trim_end(), "POST /v1/chat/completions HTTP/1.1");
            let mut size = None;
            loop {
                line.clear();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                let (key, value) = line.split_once(':').unwrap();
                if key.eq_ignore_ascii_case("content-length") {
                    size = Some(value.trim().parse::<usize>().unwrap());
                }
            }
            let mut bytes = vec![0; size.unwrap()];
            reader.read_exact(&mut bytes).unwrap();
            requests.push(serde_json::from_slice::<Value>(&bytes).unwrap());
            let reason = if delta.get("tool_calls").is_some() {
                "tool_calls"
            } else {
                "stop"
            };
            let data = json!({"choices":[{"index":0,"delta":delta,"finish_reason":null}]});
            let end = json!({"choices":[{"index":0,"delta":{},"finish_reason":reason}]});
            let body = format!("data: {data}\n\ndata: {end}\n\ndata: [DONE]\n\n");
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
        requests
    });
    (url, worker)
}

fn call(id: &str, name: &str, args: Value) -> Value {
    json!({"role":"assistant","tool_calls":[{"index":0,"id":id,"type":"function",
        "function":{"name":name,"arguments":args.to_string()}}]})
}

#[tokio::test]
async fn continue_the_original_search_as_a_paired_tool_not_another_user() {
    let (endpoint, worker) = loopback(vec![
        call(
            "new-read",
            "search_web",
            json!({"query":"Route A schedule"}),
        ),
        json!({"role":"assistant","content":"done"}),
    ]);
    let mut session = Session::default();
    let stop = Notify::new();
    let opening = || {
        serde_json::from_value(json!({"id":"original-7","arguments":{
            "query":"Route A","objective":"Departure times","requireBody":true
        }}))
        .unwrap()
    };
    session.resume_search(opening(), false).unwrap();
    assert_eq!(session.resume_search(opening(), false), Err("protocol"));
    for n in 0..2 {
        let packet = json!({"sources":[],"remaining":2-n,"canQuery":true,"goal":"Departure times"});
        let obs = serde_json::from_value(json!({
            "provider":{"endpoint":endpoint,"model":"phone-test","key":"loopback"},
            "conversation":[{"prompt":"Earlier","text":"Route A"},{"prompt":"When is the next one?","text":""}],
            "system":"Read current sources.",
            "input":packet.to_string()
        })).unwrap();
        session.step(obs, &stop).await.unwrap();
    }
    for (turn, body) in worker.join().unwrap().into_iter().enumerate() {
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 6 + turn * 2);
        assert_eq!(messages[3]["role"], "user");
        assert_eq!(messages[3]["content"], "When is the next one?");
        assert_eq!(body.to_string().matches("When is the next one?").count(), 1);
        assert_eq!(messages[4]["role"], "assistant");
        let call = &messages[4]["tool_calls"][0];
        assert_eq!(call["id"], "original-7");
        assert_eq!(call["function"]["name"], "search_web");
        let args: Value =
            serde_json::from_str(call["function"]["arguments"].as_str().unwrap()).unwrap();
        assert_eq!(args["query"], "Route A");
        assert_eq!(messages[5]["role"], "tool");
        assert_eq!(messages[5]["tool_call_id"], "original-7");
        assert!(!body.to_string().contains("pending host validation"));
        if turn == 1 {
            assert_eq!(messages[6]["tool_calls"][0]["id"], "new-read");
            assert_eq!(messages[7]["tool_call_id"], "new-read");
        }
    }
}

#[tokio::test]
async fn rejected_opening_keeps_signature_and_error_but_cannot_expand_or_reuse_the_id() {
    let (endpoint, worker) = loopback(vec![call("denied", "search_web", json!({"query":"tides"}))]);
    let mut session = Session::default();
    let stop = Notify::new();
    let opening = serde_json::from_value(json!({
        "id":"denied","signature":{"model":"phone-test","value":"signed"},
        "arguments":{"query":"not sent","objective":"A tide table","requireBody":false}
    }))
    .unwrap();
    session.resume_search(opening, true).unwrap();
    let packet = json!({"sources":[],"remaining":1,"canQuery":true,"feedback":"Invalid format"});
    let observe = |input: &Value| {
        serde_json::from_value(json!({
            "provider":{"endpoint":endpoint,"model":"phone-test","key":"loopback"},
            "conversation":[{"prompt":"When is high tide?","text":""}],
            "system":"Check current sources.", "input":input.to_string()
        }))
        .unwrap()
    };
    for (field, value) in [
        ("sources", json!([{"id":1,"canRead":true}])),
        ("remaining", json!(2)),
        ("canQuery", json!(false)),
        ("feedback", json!(" ")),
        ("query", json!("not sent")),
    ] {
        let mut invalid = packet.clone();
        invalid[field] = value;
        assert_eq!(session.step(observe(&invalid), &stop).await, Err("request"));
    }
    assert!(session.connection.is_none());
    for input in [&packet, &compact(&packet)] {
        let history = session.messages(input, &[]);
        assert!(matches!(
            &history[0].model_message().unwrap().content[0],
            MessagePart::ToolCall { id, signature:Some(signature), arguments_raw, arguments, .. }
                if id == "denied" && signature.value() == "signed"
                    && arguments_raw == "{}" && arguments == &json!({})
        ));
        assert!(matches!(
            &history[1].model_message().unwrap().content[0],
            MessagePart::ToolResult { tool_call_id, is_error:true, content, .. }
                if tool_call_id == "denied" && content.contains("Invalid format")
        ));
    }
    assert_eq!(session.step(observe(&packet), &stop).await, Err("protocol"));
    assert!(session.pending.is_empty());
    assert_eq!(worker.join().unwrap().len(), 1);
}

#[tokio::test]
async fn owner_history_is_injected_once_before_each_tool_round_and_never_retained() {
    let (endpoint, worker) = loopback(vec![
        call("s1", "search_web", json!({"query":"Alder ferry"})),
        json!({"role":"assistant","content":"done"}),
    ]);
    let mut session = Session::default();
    let stop = Notify::new();
    let initial = "先前可见答复".repeat(2000);
    for turn in 0..2 {
        let packet = json!({"goal":"pier","sources":[],"remaining":2-turn,"canQuery":true});
        let obs = serde_json::from_value(json!({
            "provider":{"endpoint":endpoint,"model":"phone-test","key":"loopback"},
            "conversation":[{"prompt":"Earlier request","text":initial}],
            "system":"Read the current sources.",
            "input":packet.to_string()
        }))
        .unwrap();
        session.step(obs, &stop).await.unwrap();
        assert!(session
            .history
            .iter()
            .all(|m| !m.text_content().contains("Earlier request")));
    }
    for (turn, body) in worker.join().unwrap().into_iter().enumerate() {
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 4 + turn * 2);
        assert_eq!(messages[0]["role"], "system");
        assert_eq!(messages[1]["role"], "user");
        assert_eq!(messages[1]["content"], "Earlier request");
        assert_eq!(messages[2]["role"], "assistant");
        assert_eq!(messages[2]["content"], initial);
        assert_eq!(messages[3]["role"], "user");
        assert_eq!(body.to_string().matches("Earlier request").count(), 1);
        if turn == 1 {
            assert_eq!(messages[4]["tool_calls"][0]["id"], "s1");
            assert_eq!(messages[5]["tool_call_id"], "s1");
        }
    }
}

#[tokio::test]
async fn search_then_read_replays_paired_receipts_and_only_the_live_passages() {
    let goal = "Find the departure pier for the Alder ferry.";
    let original = "Alder ferry guide";
    let query = "Alder ferry departure pier";
    let old = "The ferry carries bicycles on weekdays.";
    let fresh = "The ferry departs from Willow Pier.";
    let answer = format!("{fresh}[[S3]]\n[[ANSWERED]]");
    let note = "I will check where this route leaves.";
    let mut search = call("lookup_41", "search_web", json!({"query":query}));
    search["content"] = json!(note);
    search["reasoning_content"] = json!("private scratch");
    let mut read = call(
        "open_67",
        "read_source",
        json!({"source_id":3,"find":null,"mode":null}),
    );
    read["content"] = json!("Earlier reference [[S1]]");
    let (endpoint, worker) = loopback(vec![
        search.clone(),
        read.clone(),
        json!({"role":"assistant","content":answer}),
    ]);
    let first = json!({
        "goal":goal,"originalQuery":original,"query":original,"remaining":5,
        "canQuery":true,"requireBody":true,
        "sources":[{"id":1,"title":"Bicycle policy","body":old}],
        "attempts":[{"searched":original},{"read":[{"id":1,"outcome":"PASSAGE"}]}]
    });
    let mut second = first.clone();
    second["query"] = json!(query);
    second["remaining"] = json!(3);
    second["sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":3,"title":"Pier guide","snippet":"Boarding details","canRead":true}));
    let failure = json!({"read":[{"attemptedSource":2,"outcome":"DOCUMENT_RESTRICTED"}]});
    second["attempts"]
        .as_array_mut()
        .unwrap()
        .extend([json!({"searched":query}), failure.clone()]);
    let mut third = second.clone();
    third["remaining"] = json!(2);
    third["canFinish"] = json!(true);
    third["sources"] = json!([{"id":3,"title":"Pier guide","body":fresh}]);
    third["attempts"]
        .as_array_mut()
        .unwrap()
        .push(json!({"read":[{"id":3,"outcome":"PASSAGE"}]}));

    let mut session = Session::default();
    let stop = Notify::new();
    let observation = |packet: &Value| Observation {
        conversation: Vec::new(),
        provider: Provider {
            endpoint: endpoint.clone(),
            model: "phone-test".into(),
            key: "loopback".into(),
            effort: None,
            nested_effort: false,
            chatgpt: false,
        },
        system: "Use the available web tools and cite the current passages.".into(),
        input: packet.to_string(),
        image: None,
    };
    for (packet, action) in [
        (&first, json!({"tool":"search_web","query":query})),
        (&second, json!({"tool":"read_source","source_id":3})),
    ] {
        let response = session.step(observation(packet), &stop).await.unwrap();
        assert_eq!(response["nativeAction"], true);
        assert!(!response.to_string().contains(note));
        assert!(!response.to_string().contains("private scratch"));
        let value: Value = serde_json::from_str(response["content"].as_str().unwrap()).unwrap();
        assert_eq!(value, action);
    }
    let final_reply = session.step(observation(&third), &stop).await.unwrap();
    assert_eq!(final_reply["nativeAction"], false);
    assert_eq!(final_reply["content"], answer);

    let requests = worker.join().unwrap();
    assert_eq!(requests.len(), 3);
    let calls = [&search["tool_calls"][0], &read["tool_calls"][0]];
    for (turn, packet) in [&first, &second, &third].into_iter().enumerate() {
        let request = &requests[turn];
        assert_eq!(request["stream"], true);
        let tools = request["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["function"]["name"] == "search_web"));
        assert_eq!(
            tools.iter().any(|t| t["function"]["name"] == "read_source"),
            turn == 1
        );
        let messages = request["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2 + 2 * turn);
        assert_eq!(messages[0]["role"], "system");
        assert_eq!(messages[1]["role"], "user");
        let content =
            |m: &Value| serde_json::from_str::<Value>(m["content"].as_str().unwrap()).unwrap();
        assert_eq!(content(&messages[1])["goal"], goal);
        assert_eq!(content(messages.last().unwrap()), *packet);
        for (i, pair) in messages[2..].chunks_exact(2).enumerate() {
            assert_eq!(pair[0]["role"], "assistant");
            let replayed = pair[0]["tool_calls"].as_array().unwrap();
            assert_eq!(replayed.len(), 1);
            assert_eq!(replayed[0]["id"], calls[i]["id"]);
            assert_eq!(replayed[0]["function"], calls[i]["function"]);
            assert_eq!(pair[1]["role"], "tool");
            assert_eq!(pair[1]["tool_call_id"], calls[i]["id"]);
        }
        let wire = request["messages"].to_string();
        assert_eq!(wire.matches(note).count(), usize::from(turn > 0));
        if turn > 0 {
            assert_eq!(messages[2]["content"], note);
        }
        assert!(!wire.contains("private scratch") && !wire.contains("[[S1]]"));
        assert_eq!(wire.matches(old).count(), usize::from(turn < 2));
        assert_eq!(wire.matches(fresh).count(), usize::from(turn == 2));
        if turn == 2 {
            assert_eq!(content(&messages[3])["receipt"], failure);
        }
    }
}

#[test]
fn provider_errors_do_not_collapse_into_a_single_retry_or_expose_payloads() {
    use ModelErrorKind::*;
    for (kind, expected) in [
        (Timeout, "timeout"),
        (ProviderUnavailable, "service"),
        (Transport, "network"),
        (ContextOverflow, "context"),
        (TruncationRecoveryFailed, "truncated"),
        (InvalidRequest, "request"),
        (ToolsUnsupported, "tools_unsupported"),
        (Other, "protocol"),
        (Auth, "auth"),
        (Cancelled, "cancelled"),
    ] {
        let err = ModelError::with_kind("private body: test".to_string(), kind);
        assert_eq!(failure(&err), expected);
    }
}

#[tokio::test]
async fn stopped_or_changed_provider_cannot_resume_a_public_session() {
    let stop = Notify::new();
    let mut session = Session::default();
    let observation = |token: &str| Observation {
        conversation: Vec::new(),
        provider: Provider {
            endpoint: "http://127.0.0.1:1/v1/chat/completions".into(),
            model: "model".into(),
            key: token.into(),
            effort: None,
            nested_effort: false,
            chatgpt: false,
        },
        input: r#"{"goal":"one","sources":[]}"#.into(),
        system: "a".into(),
        image: None,
    };
    stop.notify_one();
    assert_eq!(
        session.step(observation("a"), &stop).await,
        Err("cancelled")
    );
    assert_eq!(
        session.step(observation("b"), &stop).await,
        Err("cancelled")
    );
    assert!(session.pending.is_empty() && session.history.is_empty());
}

#[tokio::test]
async fn mixed_calls_share_one_observation_and_keep_their_individual_receipts() {
    let query = "Linden museum bag storage";
    let passage = "Lockers are beside the west entrance.";
    let answer = format!("{passage}[[S7]]\n[[ANSWERED]]");
    // Both calls belong to one goal. Android rejects the repeated query
    // while still opening the independent, previously discovered source.
    let mut batch = call("search_again", "search_web", json!({"query":query}));
    let read = call(
        "open_guide",
        "read_source",
        json!({"source_id":7,"find":null,"mode":null}),
    );
    batch["tool_calls"]
        .as_array_mut()
        .unwrap()
        .push(read["tool_calls"][0].clone());
    batch["tool_calls"][1]["index"] = json!(1);
    let note = "I will check the visitor guide.";
    batch["content"] = json!(note);
    let (endpoint, worker) = loopback(vec![
        batch.clone(),
        json!({"role":"assistant","content":answer}),
    ]);
    let observation = |packet: &Value| Observation {
        conversation: Vec::new(),
        provider: Provider {
            endpoint: endpoint.clone(),
            model: "phone-test".into(),
            key: "loopback".into(),
            effort: None,
            nested_effort: false,
            chatgpt: false,
        },
        system: "Locate the lockers using the current sources.".into(),
        input: packet.to_string(),
        image: None,
    };
    let initial = json!({
        "goal":"Where are the museum lockers?","originalQuery":query,"query":query,
        "canQuery":true,"remaining":4,"requireBody":true,"attempts":[{"searched":query}],
        "sources":[{"id":7,"title":"Visitor guide","snippet":"Bag storage","canRead":true}]
    });
    let mut session = Session::default();
    let stop = Notify::new();
    let reply = session
        .exchange(observation(&initial), &stop, &[])
        .await
        .unwrap();
    assert!(!reply.to_string().contains(note));
    assert_eq!(
        reply["nativeCalls"],
        json!([
            {"tool":"search_web","query":query},
            {"tool":"read_source","source_id":7}
        ])
    );

    let mut current = initial.clone();
    current["remaining"] = json!(3);
    current["canFinish"] = json!(true);
    current["sources"] = json!([{"id":7,"title":"Visitor guide","body":passage}]);
    current["attempts"].as_array_mut().unwrap().extend([
        json!({"tool":"rejected","issue":"UNAVAILABLE"}),
        json!({"read":[{"id":7,"outcome":"PASSAGE"}]}),
    ]);
    let receipts = [json!({"status":"rejected"}), json!({"status":"returned"})];
    let result = session
        .exchange(observation(&current), &stop, &receipts)
        .await
        .unwrap();
    assert_eq!(result["content"], answer);

    let requests = worker.join().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests.iter().all(|r| r["stream"] == true));
    let tools = requests[0]["tools"].as_array().unwrap();
    for name in ["search_web", "read_source"] {
        assert!(tools.iter().any(|t| t["function"]["name"] == name));
    }
    let history = requests[1]["messages"].as_array().unwrap();
    assert_eq!(history.len(), 5);
    assert_eq!(history[0]["role"], "system");
    assert_eq!(history[1]["role"], "user");
    assert_eq!(history[2]["role"], "assistant");
    assert_eq!(history[2]["content"], note);
    assert_eq!(requests[1]["messages"].to_string().matches(note).count(), 1);
    let replayed = history[2]["tool_calls"].as_array().unwrap();
    assert_eq!(replayed.len(), 2);
    for (i, message) in history[3..].iter().enumerate() {
        let original = &batch["tool_calls"][i];
        assert_eq!(replayed[i]["id"], original["id"]);
        assert_eq!(replayed[i]["function"], original["function"]);
        assert_eq!(message["role"], "tool");
        assert_eq!(message["tool_call_id"], original["id"]);
        let content: Value = serde_json::from_str(message["content"].as_str().unwrap()).unwrap();
        assert_eq!(content["status"], receipts[i]["status"]);
        if i == 0 {
            assert!(content.get("observation").is_none());
        } else {
            assert_eq!(content["observation"], current);
        }
    }
    assert_eq!(
        requests[1]["messages"].to_string().matches(passage).count(),
        1
    );
}

#[tokio::test]
async fn slow_first_delta_is_bounded_by_the_host_and_transport_not_stream_idle() {
    let stop = Notify::new();
    let progress = Progress::default();
    let idle = Duration::from_millis(10);
    let generation = async {
        progress.observe(&StreamPart::ReasoningDelta {
            delta: " \n".into(),
        });
        progress.observe(&StreamPart::ContextUsage {
            input_tokens: 2,
            output_tokens: 0,
        });
        tokio::time::sleep(idle * 3).await;
        assert!(progress.last.lock().unwrap().is_none());
        progress.observe(&StreamPart::TextDelta {
            delta: "ready".into(),
        });
        Ok("finished")
    };
    assert_eq!(
        await_output(&stop, &progress, idle, generation).await,
        Ok("finished")
    );

    let waiting = Progress::default();
    let (outcome, _) = tokio::join!(
        await_output(
            &stop,
            &waiting,
            Duration::ZERO,
            std::future::pending::<Result<(), ModelError>>()
        ),
        async {
            tokio::task::yield_now().await;
            stop.notify_one();
        }
    );
    assert_eq!(outcome, Err("cancelled"));
    let timeout = async { Err::<(), _>(ModelError::with_kind("timeout", ModelErrorKind::Timeout)) };
    assert_eq!(
        await_output(&stop, &waiting, idle, timeout).await,
        Err("timeout")
    );
}

#[tokio::test]
async fn streaming_progress_outlives_one_idle_period() {
    let stop = Notify::new();
    let progress = Progress::default();
    let idle = Duration::from_millis(110);
    let generation = async {
        for part in [
            StreamPart::ReasoningDelta {
                delta: "check".into(),
            },
            StreamPart::ToolCallDelta {
                id: "a".into(),
                delta: "{}".into(),
            },
            StreamPart::TextDelta {
                delta: "done".into(),
            },
        ] {
            tokio::time::sleep(Duration::from_millis(40)).await;
            let before = *progress.last.lock().unwrap();
            progress.observe(&part);
            assert!(*progress.last.lock().unwrap() > before);
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
        Ok("finished")
    };
    assert_eq!(
        await_output(&stop, &progress, idle, generation).await,
        Ok("finished")
    );
}

#[tokio::test]
async fn empty_frames_do_not_postpone_idle_and_cancellation_wins() {
    let stop = Notify::new();
    let progress = Progress::default();
    progress.observe(&StreamPart::ToolCallDelta {
        id: "a".into(),
        delta: "{".into(),
    });
    let start = progress.last.lock().unwrap().expect("tool progress");
    let stalled = async {
        tokio::time::sleep(Duration::from_millis(5)).await;
        progress.observe(&StreamPart::TextDelta {
            delta: String::new(),
        });
        progress.observe(&StreamPart::ReasoningDelta {
            delta: " \n".into(),
        });
        progress.observe(&StreamPart::ToolCallDelta {
            id: "a".into(),
            delta: String::new(),
        });
        progress.observe(&StreamPart::ContextUsage {
            input_tokens: 8,
            output_tokens: 0,
        });
        std::future::pending::<Result<(), ModelError>>().await
    };
    let idle = Duration::from_millis(40);
    assert_eq!(
        await_output(&stop, &progress, idle, stalled).await,
        Err("idle_timeout")
    );
    assert_eq!(*progress.last.lock().unwrap(), Some(start));
    stop.notify_one();
    assert_eq!(
        await_output(&stop, &progress, idle, async { Ok(()) }).await,
        Err("cancelled")
    );
    for status in [408, 504] {
        let err = ModelError::from_provider_http(status, "", String::new());
        assert_eq!(failure(&err), "timeout");
    }
}
