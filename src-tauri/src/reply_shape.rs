// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The JSON a background reply must be, for a server that can hold a model to it (#787).
//!
//! Most of PM's background work asks for JSON in prose and reads what comes back defensively. A small
//! local model often answers with something else. Ollama can hold a model to a JSON schema while it
//! writes, so the request to a recent Ollama carries one (`openai_compat::post_chat` decides). The
//! cloud arms never see it, and neither does any other local server, so the prompts still ask and the
//! parsers still doubt every reply.
//!
//! Each shape sits beside the prompt it goes with and says what that prompt says. A shape takes no
//! argument, so nothing a person or a document wrote (a project's name, a tag, a title) can be in one:
//! it would make a grammar as long as the vault, and an odd character in a name could make the server
//! refuse it.

use serde_json::{json, Value};

/// One reply's shape: a JSON schema and the name the wire format wants for it.
#[derive(Clone, Debug, PartialEq)]
pub struct ReplyShape {
    pub name: &'static str,
    pub schema: Value,
}

/// The day's plan and its notes on one project (`assistant/report.rs`): the longest replies PM asks for.
pub const DAY_PLAN: &str = "day_plan";
pub const DAY_NOTES: &str = "day_notes";

impl ReplyShape {
    /// How long a local server may take over it, where the usual time for background work is too short.
    pub fn deadline(&self) -> Option<std::time::Duration> {
        matches!(self.name, DAY_PLAN | DAY_NOTES)
            .then_some(crate::local_slot::tunables::DAY_PLAN_TIMEOUT)
    }
}

/// An object with exactly these keys, in this order.
///
/// Written as an `allOf` of one-key objects because the order matters and `properties` can't carry it:
/// the server makes the model write the keys in the order it reads them in, and Ollama 0.33.0 reads a
/// schema through a Go map, which sorts them (as PM's own `serde_json` does). The focus box's router
/// would then have to give a flag's id before it had said whether anything is being ticked off. An
/// array keeps its order all the way.
///
/// Every key is required, and one that may have no value is `null`. An optional key can only be written
/// in its turn, so a model that skips ahead to a later one can't go back: measured, it lost the key.
pub fn object(keys: &[(&str, Value)]) -> Value {
    let parts: Vec<Value> = keys
        .iter()
        .map(|(key, value)| {
            json!({ "type": "object", "properties": { *key: value }, "required": [key] })
        })
        .collect();
    json!({ "allOf": parts })
}

/// A list of `item`, which may be empty: "nothing found" is an answer. No upper limit either, since a
/// model stopped at one writes the rest of its list into the last item.
pub fn list_of(item: Value) -> Value {
    json!({ "type": "array", "items": item })
}

/// What the tests of the shapes ask of them. Hand-written, for the few words a shape uses.
#[cfg(test)]
pub(crate) mod check {
    use super::*;

    /// The keys of an [`object`] in order, each with what it holds.
    fn keys(schema: &Value) -> Vec<(&str, &Value)> {
        schema["allOf"]
            .as_array()
            .expect("an object is an allOf")
            .iter()
            .map(|part| {
                let properties = part["properties"].as_object().unwrap();
                let (key, value) = properties.iter().next().unwrap();
                assert_eq!(properties.len(), 1, "one key each keeps the order");
                assert_eq!(part["required"], json!([key]), "every key is required");
                (key.as_str(), value)
            })
            .collect()
    }

    /// Whether `value` is what `schema` allows. A word this doesn't know is a panic, so a shape can't
    /// use one nobody has tried on a server.
    pub fn fits(schema: &Value, value: &Value) -> bool {
        let words: Vec<&str> = schema
            .as_object()
            .expect("a schema is an object")
            .keys()
            .map(String::as_str)
            .collect();
        match words.as_slice() {
            ["allOf"] => {
                let keys = keys(schema);
                value.as_object().is_some_and(|object| {
                    object.len() == keys.len()
                        && keys
                            .iter()
                            .all(|(key, inner)| object.get(*key).is_some_and(|v| fits(inner, v)))
                })
            }
            ["enum"] => schema["enum"].as_array().unwrap().contains(value),
            ["items", "type"] => {
                assert_eq!(schema["type"], "array");
                value
                    .as_array()
                    .is_some_and(|items| items.iter().all(|v| fits(&schema["items"], v)))
            }
            ["type"] => {
                let one = |t: &Value| match t.as_str().unwrap() {
                    "string" => value.is_string(),
                    "integer" => value.is_i64(),
                    "null" => value.is_null(),
                    other => panic!("nobody has tried the type {other}"),
                };
                match &schema["type"] {
                    Value::Array(types) => types.iter().any(one),
                    single => one(single),
                }
            }
            other => panic!("nobody has tried these words on a server: {other:?}"),
        }
    }

    /// `reply`, as a model would write it, is an answer the shape allows.
    pub fn assert_fits(shape: &ReplyShape, reply: &str) {
        let value: Value = serde_json::from_str(reply).expect("the reply is JSON");
        assert!(fits(&shape.schema, &value), "{}: {reply}", shape.name);
    }

    /// The shape says what the prompt says: every key and every listed value is named in the request's
    /// last line, which is where PM spells the reply out, and the keys come in the same order there.
    pub fn assert_follows_the_prompt(
        shape: &ReplyShape,
        messages: &[crate::openrouter::ChatMessage],
    ) {
        let asked = &messages.last().expect("a prompt").content;
        let contract = asked
            .rsplit_once(crate::openrouter::DATA_GUARD)
            .expect("a background request ends with the guard and the reply's form")
            .1;
        fn walk<'a>(schema: &Value, mut rest: &'a str, whole: &str) -> &'a str {
            if schema.get("allOf").is_some() {
                for (key, inner) in keys(schema) {
                    let quoted = format!("\"{key}\"");
                    let at = rest
                        .find(&quoted)
                        .unwrap_or_else(|| panic!("{quoted} is not next in: {whole}"));
                    rest = walk(inner, &rest[at + quoted.len()..], whole);
                }
            } else if let Some(items) = schema.get("items") {
                rest = walk(items, rest, whole);
            } else if let Some(values) = schema.get("enum") {
                for value in values.as_array().unwrap() {
                    let written = value.to_string();
                    let at = rest
                        .find(&written)
                        .unwrap_or_else(|| panic!("{written} is not next in: {whole}"));
                    rest = &rest[at + written.len()..];
                }
            }
            rest
        }
        walk(&shape.schema, contract, contract);
    }
}

#[cfg(test)]
mod tests {
    use super::check::fits;
    use super::*;

    /// The keys keep PM's order in the text that is sent, though they aren't in alphabetical order.
    #[test]
    fn an_objects_keys_are_sent_in_the_order_they_were_given() {
        let schema = object(&[
            ("kind", json!({ "enum": ["a", "b"] })),
            ("condition", json!({ "type": ["string", "null"] })),
        ]);
        let text = schema.to_string();
        assert!(text.find("kind").unwrap() < text.find("condition").unwrap());
    }

    /// The checker the shapes' tests lean on says no as well as yes.
    #[test]
    fn the_checker_refuses_what_a_shape_does_not_allow() {
        let schema = list_of(object(&[
            ("scope", json!({ "enum": ["global", null] })),
            ("index", json!({ "type": "integer" })),
            ("note", json!({ "type": ["string", "null"] })),
        ]));
        for good in [
            json!([]),
            json!([{ "scope": "global", "index": 3, "note": null }]),
            json!([{ "scope": null, "index": -1, "note": "x" }]),
        ] {
            assert!(fits(&schema, &good), "{good}");
        }
        for bad in [
            json!({}),
            json!("[]"),
            json!([{ "scope": "else", "index": 3, "note": null }]),
            json!([{ "scope": "global", "index": 3.5, "note": null }]),
            json!([{ "scope": "global", "index": 3 }]),
            json!([{ "scope": "global", "index": 3, "note": null, "more": 1 }]),
            json!(["garbage"]),
        ] {
            assert!(!fits(&schema, &bad), "{bad}");
        }
    }
}
