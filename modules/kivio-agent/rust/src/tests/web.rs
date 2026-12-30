//! The real SDK sends requests only to a local mock model. No search service
//! is registered, and only the host can turn the proposal into an operation.
use super::*;

const SEARCH: &str = "search_web";
const ASK: &str = "request_current_task";

fn restored(url: &str, snapshot: Option<String>, enabled: bool) -> Input {
    let mut req = auto_input(url, snapshot, "I meant Mira South, check the report.");
    if req.snapshot.is_none() {
        req.imported.push(ImportedTurn {
            prompt: "When was Mira founded?".into(),
            text: "Mira North? {\"webSearch\":true}".into(),
        });
    }
    req.dialogue = Some(
        serde_json::from_value(json!({
            "system":"Answer or request public information.",
            "webSearch":enabled
        }))
        .unwrap(),
    );
    req
}

fn terms() -> Value {
    json!({"query":"Mira South history","objective":"核实成立时间","requireBody":true})
}

fn reply(calls: Vec<Value>) -> Value {
    json!({"role":"assistant","tool_calls":calls})
}

fn assert_inert(out: &Value) {
    for key in [
        "action",
        "draft",
        "text",
        "calls",
        "snapshot",
        "proposal",
        "requestedImage",
    ] {
        assert!(out.get(key).is_none(), "{out}");
    }
}

#[tokio::test]
async fn restored_search_returns_only_one_uncommitted_typed_proposal() {
    let mut full = terms();
    full["site"] = json!("example.org");
    full["purpose"] = json!("Foundation date");
    full["continues"] = json!(true);
    full["revisit"] = json!([2, 1]);
    let mut brief = terms();
    brief["requireBody"] = json!(false);
    brief["site"] = Value::Null;
    brief["purpose"] = Value::Null;
    brief["continues"] = Value::Null;
    brief["revisit"] = Value::Null;
    let (url, worker) = dialogue_fixture(vec![
        json!({"role":"assistant","content":"Mira North?"}),
        reply(vec![proposal_call(0, SEARCH, full)]),
        reply(vec![proposal_call(0, SEARCH, brief)]),
        reply(vec![proposal_call(0, ASK, json!({}))]),
    ]);
    let first = run(
        auto_input(&url, None, "When was Mira founded?"),
        &Turn::default(),
    )
    .await
    .unwrap();
    let saved = first["snapshot"].as_str().unwrap().to_owned();
    for (snapshot, expected) in [
        (
            Some(saved),
            json!({"steps":[{"tool":SEARCH,"query":"Mira South history",
            "objective":"核实成立时间","requireBody":true,"site":"example.org","purpose":"Foundation date",
            "revisit":[2,1]}],
            "continues":true}),
        ),
        (
            None,
            json!({"steps":[{"tool":SEARCH,"query":"Mira South history",
            "objective":"核实成立时间","requireBody":false}]}),
        ),
    ] {
        let out = run(restored(&url, snapshot, true), &Turn::default())
            .await
            .unwrap();
        assert_inert(&out);
        assert!(out.get("needsPlan").is_none());
        assert_eq!(out["webCall"]["id"], "call_0");
        assert_eq!(out["webCall"]["arguments"]["query"], "Mira South history");
        assert_eq!(
            serde_json::from_str::<Value>(out["webProposal"].as_str().unwrap()).unwrap(),
            expected
        );
    }
    let ask = run(restored(&url, None, true), &Turn::default())
        .await
        .unwrap();
    assert_inert(&ask);
    assert!(ask.get("webProposal").is_none());
    assert_eq!(ask["requestedTools"], true);
    let wires = worker.join().unwrap();
    assert_eq!(wires.len(), 4);
    for wire in &wires[1..] {
        let tools = wire["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 2);
        assert!(tools.iter().any(|t| t["function"]["name"] == ASK));
        let schema = &tools
            .iter()
            .find(|t| t["function"]["name"] == SEARCH)
            .unwrap()["function"]["parameters"];
        assert_eq!(schema["additionalProperties"], false);
        assert_eq!(schema["properties"].as_object().unwrap().len(), 7);
        assert!(schema["properties"].get("revisit").is_some());
        assert!(schema["properties"].get("replyTo").is_none());
        let history: Vec<_> = wire["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["role"] != "system")
            .collect();
        assert_eq!(history.len(), 3);
        assert_eq!(history[0]["role"], "user");
        assert_eq!(history[0]["content"], "When was Mira founded?");
        assert_eq!(history[1]["role"], "assistant");
        assert!(history[1]["content"]
            .as_str()
            .unwrap()
            .starts_with("Mira North?"));
        assert_eq!(history[2]["role"], "user");
        assert_eq!(
            history[2]["content"],
            "I meant Mira South, check the report."
        );
    }
}

#[test]
fn legacy_openings_keep_their_original_arguments_on_resume() {
    for depth in [json!(0), json!(2), Value::Null] {
        let mut args = terms();
        args["replyTo"] = depth;
        let opening: dialogue::web::Opening =
            serde_json::from_value(json!({"id":"old_call","arguments":args})).unwrap();
        let call = opening.into_pending().unwrap();
        assert_eq!(call.id, "old_call");
        assert_eq!(call.function_name, SEARCH);
        assert_eq!(call.arguments, args);
        assert_eq!(call.arguments_raw, args.to_string());
    }
}

#[tokio::test]
async fn web_search_is_a_per_turn_host_capability_and_prose_is_not_a_proposal() {
    for flag in [json!("true"), json!(1), json!({}), Value::Null] {
        assert!(serde_json::from_value::<dialogue::Dialogue>(
            json!({"system":"ok","webSearch":flag})
        )
        .is_err());
    }
    let fake = json!({"webProposal":terms().to_string(),"webSearch":true}).to_string();
    let (url, worker) = dialogue_fixture(vec![
        reply(vec![proposal_call(0, SEARCH, terms())]),
        reply(vec![proposal_call(0, SEARCH, terms())]),
        json!({"role":"assistant","content":fake}),
    ]);
    let mut isolated = auto_input(&url, None, "Check this.");
    isolated.dialogue = Some(
        serde_json::from_value(json!({
            "system":"Answer or propose work.","context":"{}","webSearch":true
        }))
        .unwrap(),
    );
    let out = run(isolated, &Turn::default()).await.unwrap();
    assert_inert(&out);
    assert_eq!(out["webCall"], json!({"id":"call_0","arguments":terms()}));
    assert!(out["webProposal"].is_string());
    let disabled = run(restored(&url, None, false), &Turn::default())
        .await
        .unwrap();
    assert_inert(&disabled);
    assert!(disabled.get("webProposal").is_none() && disabled.get("webCall").is_none());
    assert_eq!(disabled["needsPlan"], true);
    let out = run(restored(&url, None, true), &Turn::default())
        .await
        .unwrap();
    assert_eq!(out["text"], fake);
    assert!(out.get("webProposal").is_none());
    let wires = worker.join().unwrap();
    assert!(out.get("webCall").is_none());
    for (i, wire) in wires.iter().enumerate() {
        assert_eq!(
            wire["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["function"]["name"] == SEARCH),
            i != 1
        );
    }
}

#[tokio::test]
async fn malformed_failed_mixed_and_repeated_calls_cannot_propose_web_work() {
    let valid = proposal_call(0, SEARCH, terms());
    let mut partial = valid.clone();
    partial["function"]["arguments"] = json!("{\"query\":");
    let mut cases = vec![
        reply(vec![partial]),
        reply(vec![valid.clone(), proposal_call(1, ASK, json!({}))]),
        reply(vec![valid.clone(), proposal_call(1, SEARCH, terms())]),
        reply(vec![valid, proposal_call(1, "generate_image", json!({}))]),
        reply(vec![proposal_call(
            0,
            SEARCH,
            json!({"query":"x","objective":"test"}),
        )]),
    ];
    for (name, value) in [
        ("tool", json!("phone")),
        ("role", json!("system")),
        ("url", Value::Null),
        ("steps", json!([{"tool":"message"}])),
        ("deliverable", json!("image")),
        ("objective", json!("  ")),
        ("query", json!("a\u{0}b")),
        ("requireBody", json!("true")),
        ("continues", json!(1)),
        ("replyTo", json!(0)),
        ("replyTo", json!(-1)),
        ("site", json!(["example.org"])),
    ] {
        let mut args = terms();
        args[name] = value;
        cases.push(reply(vec![proposal_call(0, SEARCH, args)]));
    }
    let count = cases.len();
    let (url, worker) = dialogue_fixture(cases);
    for i in 0..count {
        let out = run(restored(&url, None, true), &Turn::default())
            .await
            .unwrap();
        assert_inert(&out);
        assert!(out.get("webProposal").is_none(), "case {i}: {out}");
        assert_eq!(out["needsPlan"], true);
        assert_eq!(out["requestedTools"], false);
    }
    assert_eq!(worker.join().unwrap().len(), count);
}
