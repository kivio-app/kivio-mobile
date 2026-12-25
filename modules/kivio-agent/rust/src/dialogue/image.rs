//! A typed, inert proposal for Android's ArtPlan. Profile selection, reference
//! resolution, user approval and image service credentials stay on the host.
use super::{JsonSchema, ModelArtifact, StaticTool, ToolFuture, ToolOutput};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, JsonSchema)]
#[schemars(inline)]
enum Size {
    #[serde(rename = "1024x1024")]
    Square,
    #[serde(rename = "1536x1024")]
    Landscape,
    #[serde(rename = "1024x1536")]
    Portrait,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    /// Complete first image or edit description, including subjects, style and exact text.
    #[schemars(length(min = 1, max = 4000))]
    objective: String,
    /// Only for two distinct images. Give a complete independent description of the second.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "String", length(min = 1, max = 4000))]
    second_prompt: Option<String>,
    /// Default 1. Use 2 for variants or two separate descriptions in this single call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "u8", range(min = 1, max = 2))]
    count: Option<u8>,
    /// Image dimensions in pixels. Omit if unspecified.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Size")]
    value: Option<Size>,
    /// For editing only, a temporary ID offered in this turn's imageStudio list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "String", pattern(r"^p[1-8]$"))]
    target: Option<String>,
}

impl Request {
    pub(super) fn validate(&self) -> Result<(), &'static str> {
        // Match Android ArtPlan.description: non-empty, <= 4000 UTF-16 units,
        // no NUL, and at least one alphanumeric or non-ASCII symbol character.
        let valid = |text: &str| {
            !text.trim().is_empty()
                && !text.contains('\0')
                && text.encode_utf16().count() <= 4000
                && text.chars().any(|c| {
                    c.is_alphanumeric()
                        || (!c.is_ascii()
                            && !c.is_whitespace()
                            && !c.is_control()
                            && !matches!(
                                c,
                                '，' | '。' | '！' | '？' | '；' | '：' | '、' | '…' | '—'
                                    | '（' | '）' | '【' | '】' | '《' | '》' | '“' | '”'
                                    | '‘' | '’'
                            ))
                })
        };
        if !valid(&self.objective)
            || !(1..=2).contains(&self.count.unwrap_or(1))
            || self.second_prompt.as_deref().is_some_and(|text| {
                self.count != Some(2) || !valid(text) || text.trim() == self.objective.trim()
            })
            || self
                .target
                .as_deref()
                .is_some_and(|id| !id.is_empty() && !matches!(id.as_bytes(), [b'p', b'1'..=b'8']))
        {
            return Err("Invalid image proposal");
        }
        Ok(())
    }
}

pub(super) struct Propose;
impl StaticTool for Propose {
    type Args = Request;
    type Output = Request;
    type Error = &'static str;
    type HostData = Vec<ModelArtifact>;

    fn execute<'a>(
        &'a self,
        mut request: Request,
    ) -> ToolFuture<'a, Result<ToolOutput<Self::HostData, Request>, Self::Error>> {
        Box::pin(async move {
            request.validate()?;
            if request.target.as_deref() == Some("") {
                request.target = None;
            }
            let mut result =
                ToolOutput::text("Image request pending local validation and user review.");
            result.structured_content = Some(request);
            Ok(result)
        })
    }
}
