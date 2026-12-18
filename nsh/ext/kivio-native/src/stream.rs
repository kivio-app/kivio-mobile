use crate::error::{Fault, Row, RowExt, parse_object};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

pub const LISTEN_EVENTS: &[&str] = &[
    "device-notifications-changed",
    "bots-changed",
    "scheduled-tasks-changed",
    "automation-run",
    "automation-changed",
    "bot-peer-changed",
    "bot-direct-message-changed",
];

pub const SHELL_FRAME_TYPES: &[&str] = &[
    "chat_protocol",
    "shell_snapshot",
    "shell_events",
    "shell_changes",
    "shell_ancestor_backfill",
    "shell_event",
    "shell_reset",
    "shell_error",
];

const MAX_REASSEMBLY_BYTES: usize = 24 * 1024 * 1024;
const MAX_ACTIVE_BUFFERS: usize = 8;

/// Reassembles `shell_chunk` and `_tag: "FramePart"` multi-part WebSocket frames.
#[derive(Debug, Default)]
pub struct Parts {
    buffers: HashMap<String, String>,
    bytes: usize,
    shell_id: String,
    total: i64,
    index: i64,
}

impl Parts {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn decode(&mut self, data: &str) -> Result<Option<(Row, String)>, Fault> {
        let frame = parse_object(data)?;
        let (key, chunk, is_final) = if frame.opt_str("type") == Some("shell_chunk") {
            let key = frame.text("chunkId")?;
            if self.index == 0 {
                self.shell_id = key.clone();
                self.total = frame.int("total")?;
            }
            if self.shell_id != key
                || !(1..=4096).contains(&self.total)
                || frame.int("index")? != self.index
                || frame.int("total")? != self.total
            {
                return Err(Fault::new("INVALID"));
            }
            let value = frame
                .get("data")
                .and_then(Value::as_str)
                .ok_or_else(|| Fault::new("INVALID"))?;
            self.index += 1;
            let done = self.index == self.total;
            if done {
                self.index = 0;
            }
            (key, value.to_owned(), done)
        } else if frame.opt_str("_tag") == Some("FramePart") {
            let key = frame.text("partId")?;
            let value = frame
                .get("chunk")
                .and_then(Value::as_str)
                .ok_or_else(|| Fault::new("INVALID"))?;
            let done = frame
                .get("final")
                .and_then(Value::as_bool)
                .ok_or_else(|| Fault::new("INVALID"))?;
            (key, value.to_owned(), done)
        } else {
            return Ok(Some((frame, data.to_owned())));
        };

        self.bytes = self.bytes.saturating_add(chunk.len());
        if self.bytes > MAX_REASSEMBLY_BYTES
            || (self.buffers.len() >= MAX_ACTIVE_BUFFERS && !self.buffers.contains_key(&key))
        {
            return Err(Fault::new("TOO_LARGE"));
        }
        self.buffers.entry(key.clone()).or_default().push_str(&chunk);
        if !is_final {
            return Ok(None);
        }
        let completed = self
            .buffers
            .remove(&key)
            .ok_or_else(|| Fault::new("INVALID"))?;
        self.bytes = self.bytes.saturating_sub(completed.len());
        let parsed = parse_object(&completed)?;
        Ok(Some((parsed, completed)))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeartbeatTick {
    Idle,
    Probe(String),
    Timeout,
}

#[derive(Debug)]
pub struct HeartbeatState {
    last: f64,
    last_tick: f64,
    probe_at: Option<f64>,
    probe_id: u64,
    reply_timeout: f64,
}

impl HeartbeatState {
    pub fn new(now: f64, link: bool) -> Self {
        Self {
            last: now,
            last_tick: now,
            probe_at: None,
            probe_id: 0,
            reply_timeout: if link { 30.0 } else { 18.0 },
        }
    }

    pub fn received(&mut self, frame: Option<&Row>, now: f64) {
        self.last = now;
        if let Some(frame) = frame
            && self.probe_at.is_some()
        {
            let is_ack = frame.opt_str("_tag") == Some("ServerProbeAck")
                || frame.opt_str("type") == Some("probe_ack");
            let ack_id = frame.opt_str("probeId").or_else(|| frame.opt_str("id"));
            if is_ack && ack_id == Some(&self.probe_id.to_string()) {
                self.probe_at = None;
            }
        }
    }

    pub fn tick(&mut self, now: f64, check_route: bool) -> HeartbeatTick {
        let resumed = (now - self.last_tick) >= 15.0;
        self.last_tick = now;
        if !resumed
            && let Some(probe_at) = self.probe_at
        {
            return if (now - probe_at) >= self.reply_timeout {
                HeartbeatTick::Timeout
            } else {
                HeartbeatTick::Idle
            };
        }
        if !(resumed || check_route || (now - self.last) >= 5.0) {
            return HeartbeatTick::Idle;
        }
        self.probe_at = Some(now);
        self.probe_id += 1;
        HeartbeatTick::Probe(self.probe_id.to_string())
    }
}

pub fn build_workspace_watch_frame(workspace_watch: bool, params: &Row) -> Result<Row, Fault> {
    if !workspace_watch {
        return Err(Fault::new("UPGRADE"));
    }
    let id = params.int("watchId")?;
    if !(0..=9_007_199_254_740_991).contains(&id) {
        return Err(Fault::new("INVALID"));
    }
    if id == 0 {
        let mut frame = Map::new();
        frame.insert("type".into(), Value::String("workspace_unwatch".into()));
        return Ok(frame);
    }
    let dir = params.text("workdir")?;
    if dir.len() > 4096 {
        return Err(Fault::new("INVALID"));
    }
    let paths_arr = params
        .get("paths")
        .and_then(Value::as_array)
        .ok_or_else(|| Fault::new("INVALID"))?;
    if paths_arr.len() > 16 {
        return Err(Fault::new("INVALID"));
    }
    let mut paths = Vec::with_capacity(paths_arr.len());
    for item in paths_arr {
        let s = item.as_str().ok_or_else(|| Fault::new("INVALID"))?;
        if s.len() > 4096 {
            return Err(Fault::new("INVALID"));
        }
        paths.push(Value::String(s.to_owned()));
    }
    let mut frame = Map::new();
    frame.insert("type".into(), Value::String("workspace_watch".into()));
    frame.insert("id".into(), Value::from(id));
    frame.insert("workdir".into(), Value::String(dir));
    frame.insert("paths".into(), Value::Array(paths));
    Ok(frame)
}

pub fn probe_frame_json(probe_id: &str) -> String {
    json!({
        "_tag": "ServerProbe",
        "type": "probe",
        "probeId": probe_id,
        "id": probe_id,
    })
    .to_string()
}

pub fn is_forwarded_frame(frame: &Row, workspace_watch: bool) -> bool {
    let ty = frame.opt_str("type").unwrap_or("");
    if SHELL_FRAME_TYPES.contains(&ty) {
        return true;
    }
    if ty == "workspace_activity" && workspace_watch {
        return true;
    }
    if ty == "tauri_event" {
        let ev = frame.opt_str("event").unwrap_or("");
        return LISTEN_EVENTS.contains(&ev);
    }
    false
}

/// Thread-safe event bus delivering `(host_id, generation, frame_json)` from Tokio WS tasks
/// to NSH engine-thread `on_frame` subscribers.
#[derive(Default)]
pub struct FrameBus {
    next_id: AtomicU64,
    subscribers: Mutex<HashMap<u64, mpsc::UnboundedSender<(String, String, String)>>>,
}

impl FrameBus {
    pub fn new() -> Self {
        Self {
            next_id: AtomicU64::new(1),
            subscribers: Mutex::new(HashMap::new()),
        }
    }

    pub fn subscribe(&self) -> (u64, mpsc::UnboundedReceiver<(String, String, String)>) {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::unbounded_channel();
        self.subscribers.lock().expect("frame bus lock").insert(id, tx);
        (id, rx)
    }

    pub fn unsubscribe(&self, id: u64) {
        self.subscribers.lock().expect("frame bus lock").remove(&id);
    }

    pub fn emit(&self, host_id: &str, generation: &str, frame_json: &str) {
        let mut guard = self.subscribers.lock().expect("frame bus lock");
        guard.retain(|_, tx| {
            tx.send((
                host_id.to_owned(),
                generation.to_owned(),
                frame_json.to_owned(),
            ))
            .is_ok()
        });
    }
}

/// Represents a single generation-scoped WebSocket session for a host.
pub struct StreamSession {
    pub uid: u64,
    pub host_id: String,
    pub generation: String,
    pub ready: AtomicBool,
    pub workspace_watch: AtomicBool,
    pub epoch: Instant,
    pub heartbeat: Mutex<HeartbeatState>,
    outbound: Mutex<Option<mpsc::UnboundedSender<String>>>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

static NEXT_SESSION_UID: AtomicU64 = AtomicU64::new(1);

impl StreamSession {
    pub fn new(host_id: String, generation: String) -> Arc<Self> {
        let uid = NEXT_SESSION_UID.fetch_add(1, Ordering::Relaxed);
        Arc::new(Self {
            uid,
            host_id,
            generation,
            ready: AtomicBool::new(false),
            workspace_watch: AtomicBool::new(false),
            epoch: Instant::now(),
            heartbeat: Mutex::new(HeartbeatState::new(0.0, false)),
            outbound: Mutex::new(None),
            tasks: Mutex::new(Vec::new()),
        })
    }

    pub fn elapsed_secs(&self) -> f64 {
        self.epoch.elapsed().as_secs_f64()
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
    }

    pub fn has_workspace_watch(&self) -> bool {
        self.workspace_watch.load(Ordering::Acquire)
    }

    pub fn attach_outbound(&self, tx: mpsc::UnboundedSender<String>) {
        *self.outbound.lock().expect("outbound lock") = Some(tx);
    }

    pub fn add_task(&self, handle: JoinHandle<()>) {
        self.tasks.lock().expect("tasks lock").push(handle);
    }

    pub fn start_heartbeat(&self, hello: &Row, link: bool) {
        let ws_watch = hello
            .get("workspaceWatch")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.workspace_watch.store(ws_watch, Ordering::Release);
        let now = self.elapsed_secs();
        *self.heartbeat.lock().expect("heartbeat lock") = HeartbeatState::new(now, link);
    }

    pub fn record_received(&self, frame: Option<&Row>) {
        let now = self.elapsed_secs();
        self.heartbeat
            .lock()
            .expect("heartbeat lock")
            .received(frame, now);
    }

    pub fn tick_heartbeat(&self, check_route: bool) -> HeartbeatTick {
        let now = self.elapsed_secs();
        self.heartbeat
            .lock()
            .expect("heartbeat lock")
            .tick(now, check_route)
    }

    pub fn send_text(&self, text: String) -> Result<(), Fault> {
        let guard = self.outbound.lock().expect("outbound lock");
        let tx = guard.as_ref().ok_or_else(|| Fault::new("STALE"))?;
        tx.send(text).map_err(|_| Fault::new("NETWORK"))
    }

    pub fn cancel(&self) {
        self.ready.store(false, Ordering::Release);
        self.outbound.lock().expect("outbound lock").take();
        let mut tasks = self.tasks.lock().expect("tasks lock");
        for handle in tasks.drain(..) {
            handle.abort();
        }
    }
}
