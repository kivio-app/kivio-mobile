//! Exercise the real SDK through the loopback chat fixture. No image service
//! or separate provider is configured in these tests.
use super::*;

const IMAGE: &str = "generate_image";

fn request(url: &str, snapshot: Option<String>) -> Input {
    let isolated = snapshot.is_none();
    let mut input = auto_input(url, snapshot, "画两张不同的海报");
    input.dialogue = Some(
        serde_json::from_value(json!({
            "system":"Propose a task or answer directly.",
            "context":isolated.then_some(r#"{"imageStudio":[]}"#),
            "imageStudio":true
        }))
        .unwrap(),
    );
    input
}

fn tool(wire: &Value, name: &str) -> Value {
    wire["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| &t["function"])
        .find(|f| f["name"] == name)
        .unwrap()["parameters"]
        .clone()
}

fn reply(calls: Vec<Value>) -> Value {
    json!({"role":"assistant","tool_calls":calls})
}

fn assert_inert(out: &Value) {
    for key in [
        "action",
        "draft",
        "calls",
        "text",
        "snapshot",
        "artReview",
        "ticket",
    ] {
        assert!(out.get(key).is_none(), "{out}");
    }
}

#[tokio::test]
async fn only_typed_host_capability_exposes_images_and_prose_cannot_propose_work() {
    for flag in [json!("true"), json!([]), json!(1), Value::Null] {
        assert!(serde_json::from_value::<dialogue::Dialogue>(
            json!({"system":"request","imageStudio":flag})
        )
        .is_err());
    }
    let step = json!({"tool":"generate_image","objective":"blue landscape"});
    let prose = json!({"imageStudio":true,"requestedImage":true,"proposal":step}).to_string();
    let regular = reply(vec![proposal_call(
        0,
        "propose_tasks",
        json!({"steps":[step]}),
    )]);
    let (url, worker) = dialogue_fixture(vec![
        reply(vec![proposal_call(
            0,
            IMAGE,
            json!({"objective":"blue landscape"}),
        )]),
        regular.clone(),
        json!({"role":"assistant","content":prose}),
        regular,
    ]);
    for flag in [None, Some(false)] {
        let mut input = auto_input(&url, None, &prose);
        input.dialogue = Some(
            serde_json::from_value(json!({
                "system":"Images available", "context":prose, "imageStudio":false
            }))
            .unwrap(),
        );
        if flag.is_none() {
            input.dialogue = auto_input(&url, None, &prose).dialogue;
        }
        let out = run(input, &Turn::default()).await.unwrap();
        assert_inert(&out);
        assert!(out.get("proposal").is_none());
        assert_ne!(out["requestedImage"], true);
    }
    let answer = run(request(&url, None), &Turn::default()).await.unwrap();
    assert_eq!(answer["text"], prose);
    assert!(answer.get("proposal").is_none());
    assert_ne!(answer["requestedImage"], true);
    let compatible = run(request(&url, None), &Turn::default()).await.unwrap();
    assert_inert(&compatible);
    assert_eq!(
        serde_json::from_str::<Value>(compatible["proposal"].as_str().unwrap()).unwrap(),
        json!({"steps":[step]})
    );
    let wires = worker.join().unwrap();
    assert_eq!(wires.len(), 4);
    for wire in &wires[..2] {
        assert_eq!(wire["tools"].as_array().unwrap().len(), 1);
        assert_eq!(wire["tools"][0]["function"]["name"], "propose_tasks");
    }
}

#[tokio::test]
async fn luna_chat_and_image_tools_keep_their_distinct_wire_settings() {
    // DecisionRouteTest verifies the Android request before JNI. Send both
    // resulting profiles through the actual SDK and inspect its HTTP payload.
    let (url, worker) = dialogue_fixture(vec![
        json!({"role":"assistant","content":"plain answer"}),
        reply(vec![proposal_call(
            0,
            IMAGE,
            json!({"objective":"blue sea"}),
        )]),
    ]);
    let mut plain = auto_input(&url, None, "Explain what a poster is");
    plain.dialogue = None;
    plain.chat_only = true;
    plain.text_only = true;
    let mut tools = request(&url, None);
    for (input, effort) in [(&mut plain, "high"), (&mut tools, "none")] {
        let model = input.provider.as_mut().unwrap();
        model.model = "gpt-6-luna".into();
        model.effort = Some(effort.into());
    }
    let text = run(plain, &Turn::default()).await.unwrap();
    assert_eq!(text["text"], "plain answer");
    let out = run(tools, &Turn::default()).await.unwrap();
    assert_inert(&out);
    let step: Value = serde_json::from_str(out["proposal"].as_str().unwrap()).unwrap();
    assert_eq!(step["tool"], IMAGE);
    let wire = worker.join().unwrap();
    assert_eq!(wire.len(), 2);
    assert!(wire.iter().all(|r| r["model"] == "gpt-6-luna"));
    assert_eq!(wire[0]["reasoning_effort"], "high");
    assert!(wire[0]["tools"].as_array().is_none_or(Vec::is_empty));
    assert_eq!(wire[1]["reasoning_effort"], "none");
    assert!(tool(&wire[1], IMAGE).is_object());
}

#[tokio::test]
async fn first_turn_advertises_a_typed_image_tool_and_only_returns_an_uncommitted_proposal() {
    let args = json!({"objective":"蓝色海报","secondPrompt":"绿色海报","count":2,
        "value":"1024x1536","target":"p2"});
    let (url, worker) = dialogue_fixture(vec![
        reply(vec![proposal_call(0, IMAGE, args.clone())]),
        reply(vec![proposal_call(0, IMAGE, json!({"objective":"海边"}))]),
    ]);
    for mut expected in [args, json!({"objective":"海边"})] {
        let turn = Turn::default();
        let out = run(request(&url, None), &turn).await.unwrap();
        assert_inert(&out);
        expected["tool"] = json!(IMAGE);
        assert_eq!(
            serde_json::from_str::<Value>(out["proposal"].as_str().expect("proposal")).unwrap(),
            expected
        );
        assert!(turn.progress.lock().unwrap().text.is_empty());
    }
    let requests = worker.join().unwrap();
    assert_eq!(requests.len(), 2);
    let wire = &requests[0];
    assert_eq!(wire["tools"].as_array().unwrap().len(), 2);
    assert!(tool(wire, "propose_tasks").is_object());
    let schema = tool(wire, IMAGE);
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["required"], json!(["objective"]));
    let fields = &schema["properties"];
    assert_eq!(fields.as_object().unwrap().len(), 5);
    assert_eq!(fields["objective"]["maxLength"], 4000);
    assert_eq!(fields["secondPrompt"]["type"], "string");
    assert_eq!(fields["count"]["minimum"], 1);
    assert_eq!(fields["count"]["maximum"], 2);
    assert_eq!(fields["target"]["pattern"], "^p[1-8]$");
    assert_eq!(
        fields["value"]["enum"],
        json!(["1024x1024", "1536x1024", "1024x1536"])
    );
}

#[tokio::test]
async fn history_only_requests_replanning_and_never_supplies_image_arguments() {
    let (url, worker) = dialogue_fixture(vec![
        json!({"role":"assistant","content":"previous text"}),
        reply(vec![proposal_call(0, IMAGE, json!({}))]),
        reply(vec![proposal_call(
            0,
            IMAGE,
            json!({"objective":"from old text"}),
        )]),
        reply(vec![
            proposal_call(0, IMAGE, json!({})),
            proposal_call(1, "request_current_task", json!({})),
        ]),
        reply(vec![proposal_call(0, "request_current_task", json!({}))]),
    ]);
    let saved = run(request(&url, None), &Turn::default()).await.unwrap()["snapshot"]
        .as_str()
        .unwrap()
        .to_string();
    for (tools, image) in [(true, true), (false, false), (false, false), (true, false)] {
        let out = run(request(&url, Some(saved.clone())), &Turn::default())
            .await
            .unwrap();
        assert_inert(&out);
        assert!(out.get("proposal").is_none());
        assert_eq!(out["needsPlan"], true);
        assert_eq!(out["requestedTools"] == true, tools);
        assert_eq!(out["requestedImage"] == true, image);
    }
    let wires = worker.join().unwrap();
    for wire in &wires[1..] {
        assert!(tool(wire, "request_current_task").is_object());
        let schema = tool(wire, IMAGE);
        assert_eq!(schema["additionalProperties"], false);
        assert!(schema["properties"]
            .as_object()
            .is_none_or(|p| p.is_empty()));
    }
}

#[tokio::test]
async fn single_image_in_a_general_plan_accepts_matching_aliases_only() {
    let step =
        json!({"tool":IMAGE,"prompt":"poster","size":"1024x1536","n":1,"deliverable":"image"});
    let plan = json!({"steps":[step],"deliverable":"image"});
    let mut cases = vec![plan.clone()];
    for (field, value) in [
        ("objective", json!("different")),
        ("value", json!("1024x1024")),
        ("count", json!(2)),
        ("deliverable", json!("text")),
        ("approved", json!(true)),
    ] {
        let mut bad = plan.clone();
        bad["steps"][0][field] = value;
        cases.push(bad);
    }
    cases.push(json!({"steps":[step],"deliverable":"markdown"}));
    let total = cases.len();
    let (url, worker) = dialogue_fixture(
        cases
            .into_iter()
            .map(|args| reply(vec![proposal_call(0, "propose_tasks", args)]))
            .collect(),
    );
    for i in 0..total {
        let out = run(request(&url, None), &Turn::default()).await.unwrap();
        assert_inert(&out);
        if i == 0 {
            assert_eq!(
                serde_json::from_str::<Value>(out["proposal"].as_str().unwrap()).unwrap(),
                plan
            );
        } else {
            assert_eq!(out["needsPlan"], true);
            assert!(out.get("proposal").is_none());
        }
    }
    assert_eq!(worker.join().unwrap().len(), total);
}

#[tokio::test]
async fn image_requests_reject_unapproved_fields_invalid_shapes_and_mixed_effects() {
    let mut cases: Vec<_> = [
        json!({"prompt":"not the typed objective"}),
        json!({"objective":" "}),
        json!({"objective":"a","request":"create"}),
        json!({"objective":"a","approved":true}),
        json!({"objective":"a","model":"other"}),
        json!({"objective":"a","target":"file:///secret.png"}),
        json!({"objective":"a","target":"p9"}),
        json!({"objective":"a","value":"4k"}),
        json!({"objective":"a","count":3}),
        json!({"objective":"a","secondPrompt":"b"}),
        json!({"objective":"a","secondPrompt":" a ","count":2}),
        json!({"objective":"a","tool":"message"}),
        json!({"objective":"🦋".repeat(2001)}),
    ]
    .into_iter()
    .map(|args| reply(vec![proposal_call(0, IMAGE, args)]))
    .collect();
    let step = json!({"tool":"generate_image","objective":"a"});
    cases.extend([
        reply(vec![
            proposal_call(0, IMAGE, json!({"objective":"a"})),
            proposal_call(1, IMAGE, json!({"objective":"b"})),
        ]),
        reply(vec![
            proposal_call(0, IMAGE, json!({"objective":"a"})),
            proposal_call(1, "propose_tasks", json!({"steps":[{"tool":"search"}]})),
        ]),
        reply(vec![proposal_call(
            0,
            "propose_tasks",
            json!({"steps":[step,{"tool":"message"}]}),
        )]),
        reply(vec![proposal_call(
            0,
            "propose_tasks",
            json!({"steps":[step],"approved":true}),
        )]),
    ]);
    let total = cases.len();
    let (url, worker) = dialogue_fixture(cases);
    for i in 0..total {
        let out = run(request(&url, None), &Turn::default()).await.unwrap();
        assert_inert(&out);
        assert!(out.get("proposal").is_none(), "case {i}: {out}");
        assert_eq!(out["needsPlan"], true);
        assert_ne!(out["requestedImage"], true);
    }
    assert_eq!(worker.join().unwrap().len(), total);
}

#[tokio::test]
async fn propose_tasks_strips_null_fields_and_rejects_punctuation_only_prompts() {
    let valid_with_nulls = reply(vec![proposal_call(
        0,
        "propose_tasks",
        json!({
            "steps": [{
                "tool": "generate_image",
                "objective": "Poster of a lighthouse",
                "target": null,
                "count": null,
                "secondPrompt": null,
                "value": ""
            }],
            "continues": false,
            "skill": null
        }),
    )]);
    let punctuation_only = reply(vec![proposal_call(
        0,
        IMAGE,
        json!({"objective": "??? ... ！！！"}),
    )]);
    let (url, worker) = dialogue_fixture(vec![valid_with_nulls, punctuation_only]);
    let first = run(request(&url, None), &Turn::default()).await.unwrap();
    let proposal: Value = serde_json::from_str(first["proposal"].as_str().unwrap()).unwrap();
    let step = &proposal["steps"][0];
    assert_eq!(step["objective"], "Poster of a lighthouse");
    assert!(step.get("target").is_none());
    assert!(step.get("count").is_none());
    assert!(step.get("secondPrompt").is_none());
    assert!(proposal.get("skill").is_none());

    let second = run(request(&url, None), &Turn::default()).await.unwrap();
    assert!(second.get("proposal").is_none());
    assert_eq!(second["needsPlan"], true);
    assert_eq!(worker.join().unwrap().len(), 2);
}
