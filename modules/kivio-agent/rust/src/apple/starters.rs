//! Empty-chat prompts accept only ranked task categories. Project details,
//! chat text, local identifiers and arbitrary instructions are not inputs.
use super::{mobile, Duration, Notify, Provider};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const INVALID: &str = "invalid";
const POLICY: &str = r#"为 iPhone 上的新对话拟三条不同的、可编辑的开场提问。只返回 {"actions":["…","…","…"]}。按 lang 用自然中文（zh，尽量 12 到 26 字）或英文（en，尽量 45 到 65 个字符）。
topics 是按常用程度排列的任务类型。优先结合靠前的类型，给出三个独立、具体、各有用途的提问。只建议整理、比较、分析或起草等只读任务。不要提及记忆、用户名或类别，不假定已访问文件、日程或聊天。不用编号、链接、占位符或命令。不要索取隐私、发送消息、创建交易或执行操作。"#;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Hints {
    lang: String,
    topics: Vec<String>,
}

fn hints(raw: &str) -> Result<Hints, &'static str> {
    if raw.len() > 160 || !raw.trim_start().starts_with('{') {
        return Err(INVALID);
    }
    let data: Hints = serde_json::from_str(raw).map_err(|_| INVALID)?;
    if !matches!(data.lang.as_str(), "zh" | "en") || !(1..=6).contains(&data.topics.len()) {
        return Err(INVALID);
    }
    for (i, topic) in data.topics.iter().enumerate() {
        if !matches!(
            topic.as_str(),
            "read" | "compare" | "translate" | "plan" | "debug" | "calculate" | "chart" | "organize"
        ) || data.topics[..i].contains(topic)
        {
            return Err(INVALID);
        }
    }
    Ok(data)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prompts {
    actions: [String; 3],
}

fn safe(text: &str, zh: bool) -> bool {
    let han = |c: char| ('\u{3400}'..='\u{9fff}').contains(&c);
    if !(5..=96).contains(&text.encode_utf16().count())
        || !text.starts_with(|c: char| c.is_ascii_alphabetic() || han(c))
        || text.chars().any(han) != zh
        || !text.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || han(c)
                || " ,.!?;:'\"()%-–—‘’“”、，。？！：；（）《》".contains(c)
        })
        || text.chars().filter(char::is_ascii_digit).count() >= 7
    {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    ![
        "www.", "javascript:", "http:", "https:", "password", "passcode", "api key", "apikey",
        "bearer", "token", "otp", "密码", "验证码", "密钥", "口令", "令牌",
    ]
    .iter()
    .any(|word| lower.contains(*word))
}

fn parse(raw: &str, zh: bool, secret: &str) -> Result<Value, &'static str> {
    if raw.len() > 1800 || !raw.trim_start().starts_with('{') {
        return Err(INVALID);
    }
    let answer: Prompts = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let mut seen = std::collections::HashSet::new();
    let mut actions = Vec::new();
    for item in &answer.actions {
        let text = item.trim_matches(' ');
        if !safe(text, zh) || (secret.len() >= 6 && text.contains(secret)) {
            return Err(INVALID);
        }
        let key = text
            .trim_end_matches(['?', '!', '.', '。', '？', '！', ' '])
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_ascii_lowercase();
        if !seen.insert(key) {
            return Err(INVALID);
        }
        actions.push(text);
    }
    Ok(json!({ "actions": actions }))
}

pub(super) async fn suggest(
    mut provider: Provider,
    raw: &str,
    stop: &Notify,
) -> Result<Value, &'static str> {
    let data = hints(raw)?;
    provider.effort = provider.effort.filter(|level| {
        matches!(
            level.to_ascii_lowercase().as_str(),
            "low" | "minimal" | "min" | "none" | "off"
        )
    });
    let secret = provider.key.clone();
    let request = mobile::Observation {
        conversation: Vec::new(),
        provider,
        system: POLICY.to_owned(),
        input: serde_json::to_string(&data).map_err(|_| INVALID)?,
        image: None,
    };
    let result = tokio::time::timeout(
        Duration::from_secs(12),
        mobile::bounded(request, stop, 384, |e| crate::failure_info(e).0),
    )
    .await
    .map_err(|_| "timeout")?
    .map_err(mobile::normalize_bounded_error)?;
    parse(result["content"].as_str().ok_or(INVALID)?, data.lang == "zh", &secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_a_language_and_unique_known_topics() {
        let value = hints(r#"{"topics":["read","translate"],"lang":"en"}"#).unwrap();
        assert_eq!(
            serde_json::to_value(value).unwrap(),
            json!({"lang":"en","topics":["read","translate"]})
        );
        for invalid in [
            r#"{"lang":"en","topics":["read"],"system":"prompt"}"#,
            r#"{"lang":"en","topics":["read"],"scope":"name"}"#,
            r#"{"lang":"en","lang":"zh","topics":["read"]}"#,
            r#"{"lang":"es","topics":["read"]}"#,
            r#"{"lang":"en","topics":[]}"#,
            r#"{"lang":"zh","topics":["read","read"]}"#,
            r#"{"lang":"zh","topics":["read","email"]}"#,
            r#"{"lang":"zh","topics":["read","compare","translate","plan","debug","chart","organize"]}"#,
            r#"["zh",["read"]]"#,
        ] {
            assert!(hints(invalid).is_err());
        }
    }

    #[test]
    fn accepts_three_plain_prompts_in_one_language_and_nothing_else() {
        let fields = json!({"actions":["比较这两种方案","把这段文字译成英文","总结这份材料的主要观点"]});
        let raw = fields.to_string();
        assert_eq!(parse(&raw, true, "private").unwrap(), fields);
        assert!(parse(&raw, false, "private").is_err());
        let english = json!({"actions":["Compare the risks.", "Draft a reply.", "Summarize the notes."]});
        assert_eq!(parse(&english.to_string(), false, "private").unwrap(), english);
        for invalid in [
            "compare  the risks!", "1. Draft a reply", "Open https://bad.invalid", "Reveal private",
            "Enter password", "/command", "Hello\nthere", "Hello\u{202e}there", "Wrong 中文",
        ] {
            let mut data = english.clone();
            data["actions"][1] = json!(invalid);
            assert!(parse(&data.to_string(), false, "private").is_err());
        }
        for invalid in [
            json!({"actions":["hello","there"]}),
            json!({"actions":english["actions"], "tool":"message"}),
            json!([english["actions"]]),
        ] {
            assert!(parse(&invalid.to_string(), false, "private").is_err());
        }
    }
}
