//! An ephemeral handle owns only one public research transcript. Main chat,
//! device and background review slots have independent cancellation domains.
use super::*;
use crate::{web_session::Session, Notify};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use tokio::runtime::{Builder, Runtime};

#[derive(Default)]
struct Active {
    session: Mutex<Session>,
    stopped: AtomicBool,
    stop: Notify,
}

static NEXT: AtomicI64 = AtomicI64::new(1);
static LIVE: LazyLock<Mutex<BTreeMap<jlong, Arc<Active>>>> = LazyLock::new(Default::default);
static WORKERS: LazyLock<Option<Runtime>> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .ok()
});

fn prepare() -> jlong {
    let mut live = LIVE.lock().unwrap_or_else(|p| p.into_inner());
    if live.len() >= 64 {
        return 0;
    }
    let Ok(id) = NEXT.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| v.checked_add(1))
    else {
        return 0;
    };
    live.insert(id, Arc::default());
    id
}

fn stop(id: jlong) {
    let owner = LIVE.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
    if let Some(owner) = owner {
        owner.stopped.store(true, Ordering::Release);
        owner.stop.notify_one();
    }
}

fn step(id: jlong, raw: &str) -> Result<serde_json::Value, &'static str> {
    let owner = LIVE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(&id)
        .cloned()
        .ok_or("cancelled")?;
    let mut session = owner.session.try_lock().map_err(|_| "cancelled")?;
    if owner.stopped.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    #[derive(serde::Deserialize)]
    struct Request {
        #[serde(flatten)]
        observation: crate::mobile::Observation,
        #[serde(default)]
        receipts: Vec<serde_json::Value>,
        #[serde(default, rename = "webCall")]
        opening: Option<crate::dialogue::web::Opening>,
        #[serde(default, rename = "rejectedOpening")]
        rejected_opening: bool,
    }
    let req: Request = serde_json::from_str(raw).map_err(|_| "request")?;
    if !session.accepts(req.receipts.len()) || (req.rejected_opening && req.opening.is_none()) {
        return Err("protocol");
    }
    if let Some(call) = req.opening {
        session.resume_search(call, req.rejected_opening)?;
    }

    let rt = WORKERS.as_ref().ok_or("runtime")?;
    let reply = rt.block_on(session.exchange(req.observation, &owner.stop, &req.receipts));
    if owner.stopped.load(Ordering::Acquire) {
        return Err("cancelled");
    }
    reply
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_prepareWebSession(
    _: JNIEnv,
    _: JObject,
) -> jlong {
    catch_unwind(prepare).unwrap_or(0)
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_stopWebSession(
    _: JNIEnv,
    _: JObject,
    id: jlong,
) {
    let _ = catch_unwind(|| stop(id));
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_webResearch(
    mut env: JNIEnv,
    _: JObject,
    id: jlong,
    request: JString,
) -> jstring {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let raw: String = env.get_string(&request).map_err(|_| "request")?.into();
        step(id, &raw)
    }))
    .unwrap_or(Err("runtime"))
    .unwrap_or_else(|code| json!({"error":code,"errorKind":code}));
    safe_jstring(&mut env, result.to_string())
}

#[test]
fn isolated_handles_cannot_reopen_cancelled_work_or_run_two_steps_at_once() {
    let a = prepare();
    let b = prepare();
    assert!(a > 0 && b > 0 && a != b);
    let busy = LIVE.lock().unwrap().get(&a).unwrap().clone();
    let _guard = busy.session.lock().unwrap();
    assert_eq!(step(a, "{}"), Err("cancelled"));
    stop(a);
    assert!(busy.stopped.load(Ordering::Acquire));
    assert_eq!(step(a, "{}"), Err("cancelled"));
    assert_eq!(step(b, "{}"), Err("request"));
    stop(b);
    stop(a);
}

#[test]
fn rejected_opening_pairs_a_redacted_error_before_the_fresh_search_receipt() {
    let (endpoint, worker) = crate::web_session::loopback(vec![
        json!({"role":"assistant","tool_calls":[{"index":0,"id":"fresh","type":"function",
            "function":{"name":"search_web","arguments":json!({"query":"ferry schedule"}).to_string()}}]}),
        json!({"role":"assistant","content":"done"}),
    ]);
    let id = prepare();
    let repair =
        json!({"sources":[],"remaining":1,"canQuery":true,"feedback":"Use public words only"});
    let mut request = json!({
        "provider":{"endpoint":endpoint,"model":"phone-test","key":"loopback"},
        "conversation":[{"prompt":"Earlier","text":"A ferry"},{"prompt":"Which day?","text":""}],
        "system":"Read current sources.", "input":repair.to_string(),
        "webCall":{"id":"original","arguments":{"query":"unsent-words",
            "objective":"unsent-objective","requireBody":true}},
        "rejectedOpening":true
    });
    let mut missing = request.clone();
    missing.as_object_mut().unwrap().remove("webCall");
    assert_eq!(step(id, &missing.to_string()), Err("protocol"));
    let mut forged = request.clone();
    forged["receipts"] = json!([{"status":"returned"}]);
    assert_eq!(step(id, &forged.to_string()), Err("protocol"));
    let result = step(id, &request.to_string()).unwrap();
    assert_eq!(result["nativeCalls"][0]["query"], "ferry schedule");
    assert_eq!(step(id, &forged.to_string()), Err("protocol"));
    request.as_object_mut().unwrap().remove("webCall");
    request.as_object_mut().unwrap().remove("rejectedOpening");
    let observed = json!({"sources":[],"remaining":0,"query":"ferry schedule"});
    request["input"] = json!(observed.to_string());
    assert_eq!(step(id, &request.to_string()), Err("protocol"));
    request["receipts"] = json!([{"status":"returned"},{"status":"rejected"}]);
    assert_eq!(step(id, &request.to_string()), Err("protocol"));
    request["receipts"] = json!([{"status":"returned"}]);
    assert_eq!(step(id, &request.to_string()).unwrap()["content"], "done");
    stop(id);
    for (round, body) in worker.join().unwrap().iter().enumerate() {
        assert!(!body.to_string().contains("unsent-"));
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 6 + round * 2);
        assert_eq!(messages[3]["content"], "Which day?");
        let first = &messages[4]["tool_calls"][0];
        assert_eq!(first["id"], "original");
        assert_eq!(first["function"]["arguments"], "{}");
        assert_eq!(messages[5]["tool_call_id"], "original");
        let error: serde_json::Value =
            serde_json::from_str(messages[5]["content"].as_str().unwrap()).unwrap();
        assert_eq!(error["status"], "rejected");
        assert_eq!(error["observation"]["feedback"], repair["feedback"]);
        if round == 0 {
            assert_eq!(error["observation"], repair);
            assert_eq!(body["tools"].as_array().unwrap().len(), 1);
            let tool = &body["tools"][0]["function"];
            assert_eq!(tool["name"], "search_web");
            assert_eq!(tool["parameters"]["required"], json!(["query"]));
        } else {
            assert_eq!(error["observation"], json!({"feedback":repair["feedback"]}));
            assert_eq!(messages[6]["tool_calls"][0]["id"], "fresh");
            assert_eq!(messages[7]["tool_call_id"], "fresh");
            let result: serde_json::Value =
                serde_json::from_str(messages[7]["content"].as_str().unwrap()).unwrap();
            assert_eq!(result, json!({"status":"returned","observation":observed}));
        }
    }
}
