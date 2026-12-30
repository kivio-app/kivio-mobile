//! Translate model proposals only. Android owns scope, budget, I/O and receipts.
use kivio_agent_sdk::model::{ModelTool, PendingToolCall};
use serde_json::{json, Value};
use std::collections::HashSet;

const SEARCH: &str = "search_web";
const READ: &str = "read_source";

fn rows(packet: &Value) -> &[Value] {
    packet["sources"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn slots(packet: &Value) -> Option<Vec<&Value>> {
    if packet["selectionOnly"] == true {
        return None;
    }
    let Some(batch) = packet.get("observations") else {
        return packet.get("slot").is_none().then_some(vec![packet]);
    };
    let mut seen = HashSet::new();
    let mut active = Vec::new();
    for p in batch.as_array()? {
        let slot = p["slot"].as_u64()?;
        if !(1..=5).contains(&slot) || !seen.insert(slot) {
            return None;
        }
        if p["selectionOnly"] != true {
            active.push(p);
        }
    }
    Some(active)
}

fn credit(p: &Value) -> bool {
    p["remaining"].as_u64().unwrap_or_default() > 0
}

fn readable(p: &Value, row: &Value) -> bool {
    row["canRead"] == true
        || row["canExtract"] == true
        || credit(p)
            && (row["canReadMore"] == true
                || row["canFindSnippet"] == true
                || row["canReadRelease"] == true)
}

// Show the handles that exist in this observation. For parallel slots
// Android still checks the (slot, id, operation) together before dispatch.
fn handles(owners: &[&Value], offered: fn(&Value, &Value) -> bool) -> Vec<Value> {
    let mut ids = Vec::new();
    for owner in owners {
        for row in rows(owner) {
            let id = &row["id"];
            if id.as_u64().is_some_and(|n| n > 0) && offered(owner, row) && !ids.contains(id) {
                ids.push(id.clone());
            }
        }
    }
    ids
}

// Responses may require every declared property. Optional arguments use
// null, never placeholder IDs, a fabricated query or a guessed address.
fn tool(name: &str, description: &str, owners: &[&Value], mut fields: Value) -> ModelTool {
    if owners[0].get("slot").is_some() {
        let ids: Vec<_> = owners.iter().map(|p| &p["slot"]).collect();
        fields["slot"] = json!({"type":"integer","enum":ids});
    }
    let required: Vec<_> = fields.as_object().unwrap().keys().collect();
    ModelTool {
        name: name.into(),
        description: description.into(),
        input_schema: json!({"type":"object","properties":fields,"required":required,
            "additionalProperties":false}),
    }
}

pub(super) fn tools(packet: &Value) -> Vec<ModelTool> {
    let active = slots(packet).unwrap_or_default();
    let mut tools = Vec::new();
    let search: Vec<_> = active
        .iter()
        .copied()
        .filter(|p| credit(p) && p["canQuery"] == true)
        .collect();
    if !search.is_empty() {
        let mut fields = json!({});
        if search.iter().any(|p| p["canSwitchIndex"] == true) {
            fields["fallback"] = json!({"type":["boolean","null"],"enum":[true,null]});
        }
        if search.iter().any(|p| {
            p["remaining"].as_u64().unwrap_or_default() >= 2
                && p["openObjectives"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty())
        }) {
            fields["target_id"] = json!({"type":["integer","null"]});
        }
        fields["query"] = if fields.get("fallback").is_some() || fields.get("target_id").is_some() {
            json!({"type":["string","null"]})
        } else {
            json!({"type":"string"})
        };
        let mut sites = handles(&search, |_, r| r["canSearchSite"] == true);
        if !sites.is_empty() {
            sites.push(Value::Null);
            fields["site_source"] = json!({"type":["integer","null"],"enum":sites});
        }
        tools.push(tool(SEARCH, "用公开词补查缺项，不填网址。换索引或补指定目标时仅填 fallback 或 target_id。未用项填 null。", &search, fields));
    }
    let read: Vec<_> = active
        .into_iter()
        .filter(|p| {
            rows(p)
                .iter()
                .any(|r| r["id"].as_u64().is_some_and(|id| id > 0) && readable(p, r))
        })
        .collect();
    if !read.is_empty() {
        let any = |key: &str, need_credit: bool| {
            read.iter()
                .any(|p| (!need_credit || credit(p)) && rows(p).iter().any(|r| r[key] == true))
        };
        let mut fields = json!({"source_id":{"type":"integer","enum":handles(&read,readable)}});
        let more = any("canReadMore", true);
        if more || any("canFindSnippet", true) || any("canRead", true) || any("canExtract", true) {
            fields["find"] = json!({"type":["string","null"]});
        }
        if more {
            fields["passage"] = json!({"type":["integer","null"]});
            fields["keep"] = json!({"type":["string","null"]});
        }
        let mut modes = vec![json!("auto"), Value::Null];
        for (key, mode) in [
            ("canRead", "original"),
            ("canExtract", "extract"),
            ("canReadRelease", "release"),
        ] {
            if any(key, mode == "release") {
                modes.push(json!(mode));
            }
        }
        if modes.len() > 2 {
            fields["mode"] = json!({"type":["string","null"],"enum":modes});
        }
        tools.push(tool(READ, "用本项可用编号读正文。find 定位原词，passage 续读未读段。两篇原文可并行调用。未用项填 null。", &read, fields));
    }
    tools
}

// Keep SDK call order intact, including malformed calls. The host must be
// able to return a separate receipt for each call without losing siblings.
pub(super) fn actions(calls: &[PendingToolCall]) -> Vec<Value> {
    calls
        .iter()
        .map(|call| {
            let name = call.function_name.as_str();
            if !matches!(name, SEARCH | READ) || call.arguments_parse_error.is_some() {
                return Value::Null;
            }
            let Some(mut args) = call.arguments.as_object().cloned() else {
                return Value::Null;
            };
            if args.contains_key("tool") {
                return Value::Null;
            }
            args.retain(|_, v| !v.is_null());
            if name == READ && args.get("mode").is_some_and(|v| v == "auto") {
                args.remove("mode");
            }
            if name == SEARCH
                && args.get("fallback").and_then(Value::as_bool) == Some(false)
                && args
                    .get("query")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            {
                args.remove("fallback");
            }
            args.insert("tool".into(), json!(name));
            Value::Object(args)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, name: &str, arguments: Value) -> PendingToolCall {
        PendingToolCall {
            id: id.into(),
            function_name: name.into(),
            arguments_raw: arguments.to_string(),
            arguments,
            arguments_parse_error: None,
            signature: None,
        }
    }

    #[test]
    fn offer_only_current_capabilities_in_closed_responses_schemas() {
        let mut p = json!({"remaining":0,"canQuery":true,"sources":[
            {"id":1,"canReadMore":true},{"id":2,"canReadRelease":true}]});
        assert!(tools(&p).is_empty());
        p["sources"][0]["canRead"] = json!(true);
        assert_eq!(tools(&p).len(), 1);
        p["remaining"] = json!(1);
        let offered = tools(&p);
        assert_eq!(offered[0].name, SEARCH);
        assert_eq!(offered[1].name, READ);
        for tool in offered {
            let schema = &tool.input_schema;
            assert_eq!(schema["additionalProperties"], false);
            let keys = schema["properties"].as_object().unwrap();
            assert_eq!(keys.len(), schema["required"].as_array().unwrap().len());
            assert!(!keys.contains_key("slot") && !keys.contains_key("url"));
        }
        p["selectionOnly"] = json!(true);
        assert!(tools(&p).is_empty());
    }

    #[test]
    fn only_live_source_handles_are_offered_across_slots() {
        let p = json!({"observations":[
            {"slot":1,"remaining":1,"canQuery":true,"sources":[
                {"id":2,"canReadMore":true},{"id":3,"canSearchSite":true},{"id":4}]},
            {"slot":2,"remaining":0,"canQuery":true,"sources":[
                {"id":2,"canRead":true},{"id":5,"canExtract":true},
                {"id":6,"canReadMore":true,"canSearchSite":true}]}]});
        let offered = tools(&p);
        let search = &offered[0].input_schema["properties"];
        let read = &offered[1].input_schema["properties"];
        assert_eq!(search["site_source"]["enum"], json!([3, null]));
        assert_eq!(read["source_id"]["enum"], json!([2, 5]));
    }

    #[test]
    fn menus_advertise_only_the_current_slots_for_each_tool() {
        let p = json!({"observations":[
            {"slot":2,"remaining":1,"canQuery":true,"sources":[]},
            {"slot":4,"remaining":1,"sources":[{"id":7,"canReadMore":true,"unread":[2]}]}]});
        let offered = tools(&p);
        assert_eq!(
            offered[0].input_schema["properties"]["slot"]["enum"],
            json!([2])
        );
        assert_eq!(
            offered[1].input_schema["properties"]["slot"]["enum"],
            json!([4])
        );
    }

    #[test]
    fn malformed_calls_keep_their_place_without_suppressing_other_reads() {
        let mut broken = call("b", READ, json!({"source_id":1}));
        broken.arguments_parse_error = Some("invalid JSON".into());
        let calls = [
            call("a", READ, json!({"source_id":7,"mode":"auto","find":null})),
            broken,
            call("c", "unknown", json!({})),
            call("d", READ, json!({"tool":null,"source_id":2})),
            call("e", SEARCH, json!([])),
            call("f", READ, json!({"source_id":5})),
        ];
        assert_eq!(
            actions(&calls),
            vec![
                json!({"tool":"read_source","source_id":7}),
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                json!({"tool":"read_source","source_id":5})
            ]
        );
        assert!(actions(&[]).is_empty());
    }

    #[test]
    fn android_receives_all_non_default_arguments_for_its_own_checks() {
        let calls = [
            call(
                "a",
                SEARCH,
                json!({"slot":2,"query":"site:example.org opening hours","fallback":false,"site_source":null}),
            ),
            call("b", SEARCH, json!({"fallback":true,"query":null})),
            call("c", SEARCH, json!({"fallback":false,"query":" "})),
            call(
                "d",
                READ,
                json!({"slot":2,"source_id":"7","mode":"extract","extra":1}),
            ),
            call("e", SEARCH, json!({"tool":"read_source","query":"hours"})),
        ];
        assert_eq!(
            actions(&calls),
            vec![
                json!({"tool":"search_web","slot":2,"query":"site:example.org opening hours"}),
                json!({"tool":"search_web","fallback":true}),
                json!({"tool":"search_web","fallback":false,"query":" "}),
                json!({"tool":"read_source","slot":2,"source_id":"7","mode":"extract","extra":1}),
                Value::Null,
            ]
        );
    }
}
