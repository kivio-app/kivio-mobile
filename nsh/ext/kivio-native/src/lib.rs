//! Native Kivio transport bridge (`kivio-native` nshm crate).
//! Exports `KivioTransport` for HTTPS/DPoP, WebSocket generation streams, LAN mDNS discovery,
//! HTTP/SOCKS5 proxy, and private atomic file storage.

pub mod crypto;
pub mod error;
pub mod hub;
pub mod mdns;
pub mod proxy;
pub mod stream;
pub mod vault;
pub mod wire;

#[cfg(test)]
mod tests;

use crate::hub::Hub;
use nsh_base::theme;
use nsh_core::prelude::*;
use std::sync::{Arc, OnceLock};

fn tokio_rt() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("kivio-native-io")
            .enable_all()
            .build()
            .expect("failed to start kivio-native tokio runtime")
    })
}

fn shared_hub() -> &'static Arc<Hub> {
    static HUB: OnceLock<Arc<Hub>> = OnceLock::new();
    HUB.get_or_init(Hub::default_app)
}

/// What the nshm exports to TSX, imported from `kivio-native`.
#[native_module("kivio-native")]
fn native(registry: &mut Registry) {
    registry
        .module::<KivioTransport>()
        .register::<Badge>()
        .module::<Format>()
        .class::<Counter>();
}

/// Native Kivio transport bridge (HTTPS/DPoP, WebSocket stream, LAN mDNS, proxy, atomic vault).
#[module]
pub struct KivioTransport;

#[module]
impl KivioTransport {
    /// Async JSON-RPC bridge call. Returns a JSON envelope `{"value": ...}`, `{"raw": "..."}`,
    /// or `{"error": "...", "status": ..., "retryAfter"?: ...}`.
    pub async fn request(action: String, input: String) -> Result<String, String> {
        let hub = Arc::clone(shared_hub());
        let handle = tokio_rt().spawn(async move { hub.response(&action, &input).await });
        match handle.await {
            Ok(json) => Ok(json),
            Err(_) => Ok(r#"{"error":"INVALID","status":0}"#.to_owned()),
        }
    }

    /// Subscribe to server WebSocket frames (`id`, `generation`, `frame` JSON string).
    /// Runs as an async core task (with the NSH reactive runtime entered) and bridges frames
    /// from background Tokio tasks onto the NSH engine thread via `Callback::post`.
    pub async fn on_frame(
        #[args(id, generation, frame)] listener: Callback<(String, String, String), ()>,
    ) -> u64 {
        let (sub_id, mut rx) = shared_hub().bus().subscribe();
        let _ = spawn(async move {
            while let Some(frame) = rx.recv().await {
                listener.post(frame);
            }
        });
        sub_id
    }

    /// Unsubscribe a previously registered frame listener. Dropping the bus sender wakes
    /// the spawned receiver task on the engine executor so it exits cleanly inside the runtime.
    pub fn off_frame(subscription_id: u64) {
        shared_hub().bus().unsubscribe(subscription_id);
    }
}

/// The props of [`Badge`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct BadgeProps {
    /// The text.
    pub label: Prop<SharedString>,
}

/// The events of a [`Badge`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum BadgeEvent {
    /// The badge was pressed.
    Press,
}

/// A pill with a label; pressing it reports `onPress`.
#[component]
pub fn Badge(props: BadgeProps, cx: Scope<BadgeEvent>) -> impl IntoElement {
    view()
        .px_4()
        .py_2()
        .rounded_full()
        .bg(move || theme().primary)
        .active(|s| s.bg(move || theme().primary.opacity(0.9)))
        .on_press(move || cx.emit(BadgeEvent::Press))
        .child(text(props.label).text_color(move || theme().primary_foreground))
}

/// Text helpers.
#[module]
pub struct Format;

#[module]
impl Format {
    /// "once", "twice", "3 times".
    pub fn times(count: u32) -> String {
        match count {
            1 => "once".to_owned(),
            2 => "twice".to_owned(),
            n => format!("{n} times"),
        }
    }
}

/// A count kept in Rust.
#[class]
pub struct Counter {
    count: u32,
}

#[class]
impl Counter {
    /// A counter at 0.
    pub fn new() -> Self {
        Counter { count: 0 }
    }

    /// Adds one; the new count.
    pub fn increment(&mut self) -> u32 {
        self.count += 1;
        self.count
    }

    /// The count.
    #[getter]
    pub fn count(&self) -> u32 {
        self.count
    }
}
