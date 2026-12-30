use super::{json, run, Input, Turn};
mod web;
use jni::{
    objects::{JObject, JString},
    sys::{jlong, jstring},
    JNIEnv,
};
use std::{
    collections::BTreeMap,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{Arc, LazyLock, Mutex},
};

// Called by a single serialized Kotlin host. Reset before scheduling the worker,
// so a stop delivered before the first model request is retained by Notify.
static CURRENT: LazyLock<Mutex<Arc<Turn>>> = LazyLock::new(Default::default);
fn current() -> Arc<Turn> {
    CURRENT.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

fn safe_jstring(env: &mut JNIEnv, text: String) -> jstring {
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_clear();
    }
    env.new_string(text)
        .map(JString::into_raw)
        .unwrap_or_default()
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_prepare(_: JNIEnv, _: JObject) {
    let _ = catch_unwind(|| {
        let mut slot = CURRENT.lock().unwrap_or_else(|p| p.into_inner());
        slot.stop.notify_one();
        *slot = Arc::default();
    });
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_stop(_: JNIEnv, _: JObject) {
    let _ = catch_unwind(|| current().stop.notify_one());
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_progress(
    mut env: JNIEnv,
    _: JObject,
) -> jstring {
    let value = catch_unwind(|| serde_json::to_string(&*current().progress.lock().unwrap()).ok())
        .ok()
        .flatten()
        .unwrap_or_else(|| "{}".into());
    safe_jstring(&mut env, value)
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_run(
    mut env: JNIEnv,
    _: JObject,
    request: JString,
) -> jstring {
    let turn = catch_unwind(current).ok();
    execute(&mut env, request, |raw, runtime| {
        let turn = turn.ok_or("本机运行时异常，任务已停止")?;
        let input: Input = serde_json::from_str(raw).map_err(|_| "无法恢复任务，请新建对话")?;
        runtime.block_on(run(input, &turn))
    })
}

// Foreground planning and scheduled reads must never cancel one another.
// A negative id belongs to the scheduler and zero is never a live request.
type DecisionSlot = LazyLock<Mutex<(jlong, Option<Arc<super::Notify>>)>>;
static DECISION: DecisionSlot = LazyLock::new(Default::default);
static SCHEDULED: DecisionSlot = LazyLock::new(Default::default);
const RESEARCH_BASE: jlong = 1 << 62;

fn prepare_in(slot: &DecisionSlot) -> jlong {
    let mut current = slot.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(old) = current.1.take() {
        old.notify_one();
    }
    let next = if current.0 + 1 < RESEARCH_BASE {
        current.0 + 1
    } else {
        1
    };
    *current = (next, Some(Arc::default()));
    current.0
}
fn prepare_decision() -> jlong {
    prepare_in(&DECISION)
}
fn decision_token(id: jlong) -> Option<Arc<super::Notify>> {
    let slot = if id < 0 { &SCHEDULED } else { &DECISION };
    let current = slot.lock().unwrap_or_else(|p| p.into_inner());
    if id != 0 && current.0 == id.checked_abs()? {
        current.1.clone()
    } else {
        None
    }
}
fn retire_decision(id: jlong) -> Option<Arc<super::Notify>> {
    let slot = if id < 0 { &SCHEDULED } else { &DECISION };
    let mut current = slot.lock().unwrap_or_else(|p| p.into_inner());
    if id != 0 && current.0 == id.checked_abs()? {
        current.1.take()
    } else {
        None
    }
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_prepareScheduledDecision(
    _: JNIEnv,
    _: JObject,
) -> jlong {
    catch_unwind(|| -prepare_in(&SCHEDULED)).unwrap_or(0)
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_prepareDecision(
    _: JNIEnv,
    _: JObject,
) -> jlong {
    catch_unwind(prepare_decision).unwrap_or(0)
}
#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_stopDecision(
    _: JNIEnv,
    _: JObject,
    id: jlong,
) {
    let _ = catch_unwind(|| {
        if let Some(stop) = retire_decision(id) {
            stop.notify_one();
        }
    });
}
#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_decide(
    mut env: JNIEnv,
    _: JObject,
    id: jlong,
    request: JString,
) -> jstring {
    execute(&mut env, request, |raw, runtime| {
        let stop = decision_token(id).ok_or("后台任务已变更")?;
        let obs = serde_json::from_str(raw).map_err(|_| "无效的手机任务")?;
        let reply = runtime.block_on(super::mobile::android_decision(obs, &stop));
        decision_token(id).ok_or("后台任务已变更")?;
        reply
    })
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_plan(
    mut env: JNIEnv,
    _: JObject,
    id: jlong,
    request: JString,
) -> jstring {
    execute(&mut env, request, |raw, runtime| {
        let stop = decision_token(id).ok_or("后台任务已变更")?;
        let call: super::mobile::AndroidPlan =
            serde_json::from_str(raw).map_err(|_| "无效的手机任务")?;
        if call.selector && !call.observation.conversation.is_empty() {
            return Err("request");
        }
        // Keep just over half of a 45 s foreground handoff for the main
        // model. A primary-only call retains the normal SDK deadline.
        let reply = if call.selector {
            runtime.block_on(super::mobile::timed_plan(
                call.observation,
                &stop,
                Some(std::time::Duration::from_secs(22)),
            ))
        } else {
            runtime.block_on(super::mobile::plan(call.observation, &stop))
        };
        decision_token(id).ok_or("后台任务已变更")?;
        reply
    })
}

// The Kotlin parent owns one handle per public research call. A slot is
// reserved before scheduling, then claimed exactly once. A stopped slot
// disappears even if the worker hasn't started. Never replace DECISION:
// the phone agent can be using it throughout this child's lifetime.
#[derive(Default)]
struct ResearchSlots {
    next: jlong,
    slots: BTreeMap<jlong, Option<Arc<super::Notify>>>,
}

static RESEARCH: LazyLock<Mutex<ResearchSlots>> = LazyLock::new(Default::default);

fn prepare_research() -> jlong {
    let mut registry = RESEARCH.lock().unwrap_or_else(|p| p.into_inner());
    if registry.slots.len() >= 64 {
        return 0;
    }
    let Some(id) = registry.next.max(RESEARCH_BASE).checked_add(1) else {
        return 0;
    };
    registry.next = id;
    registry.slots.insert(id, None);
    id
}

fn retire_research(id: jlong) -> Option<Arc<super::Notify>> {
    RESEARCH
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .slots
        .remove(&id)
        .flatten()
}

fn stop_research(id: jlong) {
    if let Some(stop) = retire_research(id) {
        stop.notify_one();
    }
}

struct ResearchCall {
    id: jlong,
    stop: Arc<super::Notify>,
}

impl ResearchCall {
    fn claim(id: jlong) -> Option<Self> {
        let mut registry = RESEARCH.lock().unwrap_or_else(|p| p.into_inner());
        let slot = registry.slots.get_mut(&id)?;
        if slot.is_some() {
            return None;
        }
        let stop: Arc<super::Notify> = Arc::default();
        *slot = Some(stop.clone());
        Some(Self { id, stop })
    }

    async fn run(mut self, raw: &str) -> Result<serde_json::Value, &'static str> {
        let obs = serde_json::from_str(raw).map_err(|_| "request")?;
        let reply = super::mobile::research(obs, &self.stop).await;
        // A stop racing a completed provider request invalidates delivery.
        retire_research(std::mem::take(&mut self.id)).ok_or("cancelled")?;
        reply
    }
}

impl Drop for ResearchCall {
    fn drop(&mut self) {
        // Also retire malformed input, runtime startup errors and panics.
        if self.id != 0 {
            retire_research(self.id);
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_prepareResearch(
    _: JNIEnv,
    _: JObject,
) -> jlong {
    catch_unwind(prepare_research).unwrap_or(0)
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_stopResearch(
    _: JNIEnv,
    _: JObject,
    id: jlong,
) {
    let _ = catch_unwind(|| stop_research(id));
}

#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_research(
    mut env: JNIEnv,
    _: JObject,
    id: jlong,
    request: JString,
) -> jstring {
    let call = catch_unwind(|| ResearchCall::claim(id)).ok().flatten();
    execute(&mut env, request, |raw, runtime| {
        runtime.block_on(call.ok_or("cancelled")?.run(raw))
    })
}

// Project copy has no tools, chat history or ownership of the active task.
#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_projectBrief(
    mut env: JNIEnv,
    _: JObject,
    request: JString,
) -> jstring {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        provider: super::Provider,
        input: String,
    }
    execute(&mut env, request, |raw, runtime| {
        let req: Input = serde_json::from_str(raw).map_err(|_| "invalid")?;
        runtime.block_on(super::brief::suggest(
            req.provider,
            &req.input,
            &super::Notify::new(),
        ))
    })
}

// Reviewing the current memory page cannot acquire or reset the phone task's
// cancellation token. The caller also checks the scope revision after the call.
#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_reviewMemory(
    mut env: JNIEnv,
    _: JObject,
    request: JString,
) -> jstring {
    execute(&mut env, request, |raw, runtime| {
        let input = serde_json::from_str(raw).map_err(|_| "invalid")?;
        runtime.block_on(super::mobile::review_memory(input))
    })
}

// Saving a skill must never claim the active display agent's cancel token.
#[no_mangle]
pub extern "system" fn Java_app_kivio_agent_NativeAgent_reviewSkill(
    mut env: JNIEnv,
    _: JObject,
    request: JString,
) -> jstring {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Input {
        provider: Option<super::Provider>,
        input: String,
    }
    execute(&mut env, request, |raw, runtime| {
        let check: Input = serde_json::from_str(raw).map_err(|_| "请重新检查技能")?;
        runtime.block_on(super::workshop::inspect(
            &check.input,
            check.provider,
            &super::Notify::new(),
        ))
    })
}

fn execute(
    env: &mut JNIEnv,
    request: JString,
    work: impl FnOnce(&str, &tokio::runtime::Runtime) -> Result<serde_json::Value, &'static str>,
) -> jstring {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let raw: String = env.get_string(&request).map_err(|_| "无法读取任务")?.into();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|_| "无法启动本机运行时")?;
        struct Shutdown(Option<tokio::runtime::Runtime>);
        impl Drop for Shutdown {
            fn drop(&mut self) {
                if let Some(rt) = self.0.take() {
                    rt.shutdown_background();
                }
            }
        }
        let guard = Shutdown(Some(runtime));
        work(&raw, guard.0.as_ref().unwrap())
    }))
    .unwrap_or(Err("本机运行时异常，任务已停止"))
    .unwrap_or_else(|error| json!({"error":error}));
    safe_jstring(env, result.to_string())
}

#[test]
fn replacing_a_mobile_decision_retires_its_cancel_handle() {
    let before = prepare_decision();
    let next = prepare_decision();
    assert!(decision_token(before).is_none());
    let timer = -prepare_in(&SCHEDULED);
    assert!(decision_token(next).is_some());
    let replacement = -prepare_in(&SCHEDULED);
    assert!(decision_token(timer).is_none());
    assert!(decision_token(next).is_some());
    let child = prepare_research();
    assert!(decision_token(child).is_none());
    stop_research(next);
    stop_research(replacement);
    let running = ResearchCall::claim(child).unwrap();
    stop_research(child);
    assert!(decision_token(next).is_some());
    assert!(decision_token(replacement).is_some());
    drop(running);
    prepare_decision();
    assert!(decision_token(replacement).is_some());
    assert!(decision_token(0).is_none());
    assert!(decision_token(jlong::MIN).is_none());
}

#[cfg(test)]
mod research_tests;
