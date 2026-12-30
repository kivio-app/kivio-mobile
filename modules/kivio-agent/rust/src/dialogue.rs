//! The answering model may finish the turn immediately or request native
//! work. No proposal executes a command, reads data or submits a paid request.
mod image;
pub(super) mod web;

use super::{
    AgentRunHandle, AgentSessionConfig, ModelCall, PolicyFuture, RunSnapshot, RuntimeMessage,
    SessionPolicy,
};
use kivio_agent_sdk::{
    agent::{
        content::AgentToolStatus,
        session::{ToolsRejected, TurnDecision},
        types::{AgentRunResult, AgentRunStatus},
    },
    model::{ModelArtifact, ModelError, ModelErrorKind, ModelRole},
    tools::{StaticTool, ToolFuture, ToolOutput},
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Dialogue {
    system: String,
    // Only an isolated first turn may propose general task arguments.
    context: Option<String>,
    // Recomputed by Android for each turn. Never derive this capability from
    // user text, the context string, previous messages or the selected model.
    #[serde(default, rename = "imageStudio")]
    image_studio: bool,
    // A restored chat may propose a public lookup only when the host opts in
    // for this turn. Its transcript grants no access to other tools.
    #[serde(default, rename = "webSearch")]
    web_search: bool,
    // Set exclusively by the SDK's capability classifier. This flag must
    // never come from a prompt, a saved snapshot or the caller's JSON.
    #[serde(skip)]
    pub(super) rejected: Arc<AtomicBool>,
}

/// Only an explicit remedy in the provider's HTTP error can change the next
/// proposal. Never inspect assistant prose, a prompt, or a stream fragment.
/// Nothing from the diagnostic is forwarded to the Android host.
pub(super) fn requires_plain_tools(error: &ModelError) -> bool {
    if error.kind != ModelErrorKind::InvalidRequest || !matches!(error.status, Some(400 | 422)) {
        return false;
    }
    let Some((_, body)) = error.message.split_once(": ") else {
        return false;
    };
    let Ok(envelope) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    let Some(message) = envelope["error"]["message"].as_str() else {
        return false;
    };
    let lower = message.to_ascii_lowercase();
    let words: Vec<_> = lower
        .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_')
        .filter(|word| !word.is_empty())
        .collect();
    words.contains(&"tools")
        && words.windows(4).any(|part| {
            matches!(
                part,
                ["set", "reasoning_effort", "to", "none"]
                    | ["reasoning_effort", "must", "be", "none"]
            )
        })
}

impl Dialogue {
    pub(super) fn tools(&self) -> ProposalTools {
        ProposalTools {
            isolated: self.context.is_some(),
            image_studio: self.image_studio,
            web_search: self.web_search,
        }
    }

    pub(super) fn valid(&self, input: &super::Input) -> bool {
        !input.text_only
            && !input.chat_only
            && !input.context.native_planned
            && !input.context.observations
            && input.provider.is_some()
            && input.recalled.is_empty()
            && input.context.document.is_none()
            && input.context.status.is_empty()
            && !self.system.trim().is_empty()
            && self.system.len() <= 65536
            && self.context.as_deref().is_none_or(|data| {
                input.snapshot.is_none()
                    && input.imported.is_empty()
                    && input.instructions.trim().is_empty()
                    && data.len() <= 65536
            })
    }
}

impl SessionPolicy for Dialogue {
    fn tools_rejected(&mut self, _: RunSnapshot<'_>) -> ToolsRejected {
        // Keep the one-step budget. The host can plan the current turn
        // without tools before deciding whether a plain answer is suitable.
        self.rejected.store(true, Ordering::Release);
        ToolsRejected::Plain(None)
    }

    fn prepare_request<'a>(
        &'a mut self,
        _: RunSnapshot<'a>,
        call: &'a mut ModelCall,
        _: AgentRunHandle,
    ) -> PolicyFuture<'a, Result<(), String>> {
        Box::pin(async move {
            if call.tools.is_empty() {
                return Err("No proposal tool".into());
            }
            if let Some(data) = &self.context {
                let pos = call.history.len().saturating_sub(1);
                call.history
                    .insert(pos, RuntimeMessage::text(ModelRole::User, data.clone()));
            }
            call.history.push(RuntimeMessage::system(&self.system));
            Ok(())
        })
    }

    fn finish_turn<'a>(
        &'a mut self,
        run: RunSnapshot<'a>,
        _: AgentRunHandle,
    ) -> PolicyFuture<'a, Result<TurnDecision, String>> {
        let proposed = !run.tool_records.is_empty();
        Box::pin(async move {
            // The Android host validates the complete batch against the same
            // user turn before any effect. Never synthesize a success here.
            Ok(if proposed {
                TurnDecision::Stop
            } else {
                TurnDecision::Default
            })
        })
    }
}

const TASK: &str = "propose_tasks";
const CONTINUE: &str = "request_current_task";
const IMAGE: &str = "generate_image";

#[derive(Clone, Copy)]
pub(super) struct ProposalTools {
    isolated: bool,
    image_studio: bool,
    web_search: bool,
}

#[derive(Deserialize, JsonSchema)]
struct Proposal {
    steps: Vec<Step>,
    #[serde(flatten)]
    options: BTreeMap<String, Value>,
}

#[derive(Deserialize, JsonSchema)]
struct Step {
    tool: String,
    #[serde(flatten)]
    args: BTreeMap<String, Value>,
}

struct Propose {
    image_studio: bool,
}
impl StaticTool for Propose {
    type Args = Proposal;
    type Output = String;
    type Error = &'static str;
    type HostData = Vec<ModelArtifact>;
    fn execute<'a>(
        &'a self,
        proposal: Proposal,
    ) -> ToolFuture<'a, Result<ToolOutput<Self::HostData, String>, Self::Error>> {
        Box::pin(async move {
            if !(1..=32).contains(&proposal.steps.len())
                || proposal.steps.iter().any(|s| s.tool.trim().is_empty())
            {
                return Err("Invalid proposal");
            }
            for (key, value) in &proposal.options {
                if value.is_null() {
                    continue;
                }
                let ok = match key.as_str() {
                    "skill" | "format" => value.is_string(),
                    "continues" => value.is_boolean(),
                    "deliverable" => value == "image",
                    _ => true,
                };
                if !ok {
                    return Err("Invalid proposal options");
                }
            }
            if let Some(step) = proposal
                .steps
                .iter()
                .find(|s| s.tool.trim().eq_ignore_ascii_case(IMAGE))
            {
                // Older providers may still use the general step format.
                // It cannot widen the image tool's scope or combine effects.
                if !self.image_studio
                    || proposal.steps.len() != 1
                    || proposal
                        .options
                        .iter()
                        .filter(|(_, value)| !value.is_null())
                        .any(|(key, value)| match key.as_str() {
                            "skill" | "format" => !value.is_string(),
                            "continues" => !value.is_boolean(),
                            "deliverable" => value != "image",
                            _ => true,
                        })
                {
                    return Err("Invalid image proposal");
                }
                let mut args = step.args.clone();
                args.retain(|_, v| !v.is_null());
                if args.remove("deliverable").is_some_and(|v| v != "image") {
                    return Err("Invalid image delivery");
                }
                for (meta, is_bool) in [("skill", false), ("format", false), ("continues", true)] {
                    if let Some(v) = args.remove(meta) {
                        if if is_bool { !v.is_boolean() } else { !v.is_string() } {
                            return Err("Invalid image arguments");
                        }
                    }
                }
                for (key, alias) in [("objective", "prompt"), ("value", "size"), ("count", "n")] {
                    if let Some(value) = args.remove(alias) {
                        if args.get(key).is_some_and(|other| other != &value) {
                            return Err("Conflicting image arguments");
                        }
                        args.insert(key.to_owned(), value);
                    }
                }
                if args.get("value").is_some_and(|v| v == "") {
                    args.remove("value");
                }
                if args.get("target").is_some_and(|v| v == "") {
                    args.remove("target");
                }
                let request: image::Request =
                    serde_json::from_value(json!(args)).map_err(|_| "Invalid image arguments")?;
                request.validate()?;
            }
            Ok(ToolOutput::text(
                "Pending native validation. No operation performed.",
            ))
        })
    }
}

struct Ask;
impl StaticTool for Ask {
    type Args = super::tools::Empty;
    type Output = String;
    type Error = &'static str;
    type HostData = Vec<ModelArtifact>;
    fn execute<'a>(
        &'a self,
        _: Self::Args,
    ) -> ToolFuture<'a, Result<ToolOutput<Self::HostData, String>, Self::Error>> {
        Box::pin(async move { Ok(ToolOutput::text("Check the current request in isolation.")) })
    }
}

impl ProposalTools {
    pub(super) fn register(self, config: &mut AgentSessionConfig) -> Result<(), &'static str> {
        use super::tools::{definition, Allow};
        let general = if self.isolated {
            let description = "Propose all steps of this request together for validation. Do not report execution.";
            config.tools.register_static(
                definition(TASK, description),
                Propose {
                    image_studio: self.image_studio,
                },
                Arc::new(Allow(TASK)),
            )
        } else {
            let description = "Request tools for this user turn only. No arguments or effects.";
            config.tools.register_static(
                definition(CONTINUE, description),
                Ask,
                Arc::new(Allow(CONTINUE)),
            )
        };
        general.map_err(|_| "无法初始化任务提议")?;
        if self.web_search {
            config
                .tools
                .register_static(
                    definition(web::NAME, web::DESCRIPTION),
                    web::Propose,
                    Arc::new(Allow(web::NAME)),
                )
                .map_err(|_| "无法初始化公开检索提议")?;
        }
        if self.image_studio {
            let auth = Arc::new(Allow(IMAGE));
            let image = if self.isolated {
                let description =
                    "Propose creating or editing images with the configured image model. \
                    Call alone when the user requests actual images. Kivio will ask for approval \
                    before any charges. Do not claim generation.";
                config
                    .tools
                    .register_static(definition(IMAGE, description), image::Propose, auth)
            } else {
                let description = "Request image creation or editing for this turn. Call alone with {}. \
                    Kivio will resolve the current request and ask for approval before any charges. \
                    Do not claim generation.";
                config
                    .tools
                    .register_static(definition(IMAGE, description), Ask, auth)
            };
            image.map_err(|_| "无法初始化图片提议")?;
        }
        Ok(())
    }

    // Only a single, completely emitted, validated SDK tool call can produce a
    // proposal. Assistant prose, including quoted JSON, remains ordinary text.
    pub(super) fn handoff(self, result: &AgentRunResult) -> Option<Value> {
        let fallback = || Some(json!({"needsPlan":true,"requestedTools":false}));
        if result.status != AgentRunStatus::Completed {
            return fallback();
        }
        let task = match result.tool_records.as_slice() {
            [] if !result.content.trim().is_empty() => return None,
            [task]
                if task.status == AgentToolStatus::Success
                    && task.error.is_none()
                    && task.arguments.len() <= 24576 =>
            {
                task
            }
            _ => return fallback(),
        };
        if self.web_search && task.name == web::NAME {
            // Only replay the call that actually produced this SDK record.
            // The host will replace the provisional output with its real result.
            let Some(proposal @ Value::Object(_)) = &task.structured_content else {
                return fallback();
            };
            let Some(call) = web::opening(result, &task.id) else {
                return fallback();
            };
            return Some(json!({"webProposal":proposal.to_string(),"webCall":call}));
        }
        if self.isolated {
            if task.name == TASK {
                // Strip JSON nulls from step objects and top-level options so
                // Android org.json.JSONObject never sees JSONObject.NULL on optional keys.
                let normalized = serde_json::from_str::<Value>(&task.arguments)
                    .ok()
                    .map(|mut root| {
                        if let Some(obj) = root.as_object_mut() {
                            obj.retain(|_, v| !v.is_null());
                            if let Some(steps) = obj.get_mut("steps").and_then(Value::as_array_mut) {
                                for step in steps {
                                    if let Some(map) = step.as_object_mut() {
                                        map.retain(|_, v| !v.is_null());
                                    }
                                }
                            }
                        }
                        root.to_string()
                    })
                    .unwrap_or_else(|| task.arguments.clone());
                return Some(json!({"proposal": normalized}));
            }
            if self.image_studio && task.name == IMAGE {
                // Only the typed local executor can supply this value.
                if let Some(Value::Object(mut step)) = task.structured_content.clone() {
                    step.insert("tool".into(), json!(IMAGE));
                    return Some(json!({"proposal": Value::Object(step).to_string()}));
                }
            }
        } else if serde_json::from_str::<super::tools::Empty>(&task.arguments).is_ok() {
            if task.name == CONTINUE {
                return Some(json!({"needsPlan":true,"requestedTools":true}));
            }
            if self.image_studio && task.name == IMAGE {
                return Some(json!({"needsPlan":true,"requestedTools":true,"requestedImage":true}));
            }
        }
        fallback()
    }
}
