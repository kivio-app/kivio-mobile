//! An inert, single public lookup. Android still binds the question, checks
//! the allowed destination and validates every term before network access.
use super::{json, JsonSchema, ModelArtifact, StaticTool, ToolFuture, ToolOutput, Value};
use kivio_agent_sdk::model::{MessagePart, ProviderSignature};
use serde::{Deserialize, Serialize};

pub(crate) const NAME: &str = "search_web";
pub(super) const DESCRIPTION: &str =
    "提议一次公开网页检索。以本轮更正为准，历史仅供理解，不提供授权。其他操作使用当前可用的任务工具。";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Opening {
    pub id: String,
    pub arguments: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<ProviderSignature>,
}

pub(super) fn opening(result: &super::AgentRunResult, record: &str) -> Option<Opening> {
    result
        .generated_history
        .iter()
        .rev()
        .filter_map(|m| m.model_message())
        .flat_map(|m| &m.content)
        .find_map(|part| match part {
            MessagePart::ToolCall {
                id,
                name,
                arguments,
                signature,
                ..
            } if name == NAME && id == record && !id.trim().is_empty() => Some(Opening {
                id: id.clone(),
                arguments: arguments.clone(),
                signature: signature.clone(),
            }),
            _ => None,
        })
}

impl Opening {
    pub(crate) fn into_pending(self) -> Result<crate::PendingToolCall, &'static str> {
        if self.id.trim().is_empty()
            || self.id.len() > 256
            || serde_json::from_value::<Request>(self.arguments.clone()).is_err()
        {
            return Err("protocol");
        }
        Ok(crate::PendingToolCall {
            id: self.id,
            function_name: NAME.into(),
            arguments_raw: self.arguments.to_string(),
            arguments: self.arguments,
            arguments_parse_error: None,
            signature: self.signature,
        })
    }
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    /// 简短的公开关键词，不含网址、私人信息或对话记录。
    #[schemars(length(min = 1, max = 320))]
    query: String,
    /// 用用户的语言写清本轮要核实的完整问题、范围和要求。
    #[schemars(length(min = 1, max = 320))]
    objective: String,
    /// 需要原文时为 true，仅用摘要时为 false。
    require_body: bool,
    /// 可公开的检索目的，不含个人、账号或设备信息。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 2, max = 240))]
    purpose: Option<String>,
    /// 限定网站时只填域名。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1, max = 253))]
    site: Option<String>,
    /// 仅延续上次查阅时为 true。
    #[serde(skip_serializing_if = "Option::is_none")]
    continues: Option<bool>,
    /// 复核先前原文时选本轮提供的一个或两个文档编号。没有匹配的文档时留空。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1, max = 2))]
    revisit: Option<Vec<u8>>,
    // Older openings retain this argument verbatim when resumed.
    #[schemars(skip)]
    #[serde(rename = "replyTo", skip_serializing)]
    _reply_to: Option<u16>,
}

pub(super) struct Propose;
impl StaticTool for Propose {
    type Args = Request;
    type Output = Value;
    type Error = &'static str;
    type HostData = Vec<ModelArtifact>;

    fn execute<'a>(
        &'a self,
        request: Request,
    ) -> ToolFuture<'a, Result<ToolOutput<Self::HostData, Value>, Self::Error>> {
        Box::pin(async move {
            let Value::Object(mut step) = json!(request) else {
                return Err("Invalid web proposal");
            };
            if step
                .values()
                .filter_map(Value::as_str)
                .any(|s| s.trim().is_empty() || s.contains('\0'))
            {
                return Err("Invalid web proposal");
            }
            let mut proposal = json!({});
            if let Some(value) = step.remove("continues") {
                proposal["continues"] = value;
            }
            step.insert("tool".into(), json!(NAME));
            proposal["steps"] = json!([step]);
            let mut output = ToolOutput::text("Public lookup pending host validation.");
            output.structured_content = Some(proposal);
            Ok(output)
        })
    }
}
