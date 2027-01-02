// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook's categories (#1490): names with a colour that the person keeps in their mailbox, any
//! number of which an event carries by name. They are what an Outlook event has in place of a colour,
//! so they go where Google's do: a change sends them as the event's `colorId` ([`key_of`]), and the
//! mirror keeps them as its label, which draws the event in the colour of the first one that has one
//! ([`crate::calendar_labels`]).
//!
//! The names come with the events. The list that says each one's colour belongs to the mailbox's
//! settings, whose permission PM asks for together with editing ([`READ_PERMISSION`]) and uses for this
//! one list. Without it an event shows in its calendar's colour. PM makes and renames no category.
//!
//! A category's name is the person's own text from outside PM: it is shown, and never logged.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

use crate::calendar_labels::EventLabel;
use crate::error::Result;
use crate::microsoft;

/// What reading the list takes.
pub const READ_PERMISSION: &str = "MailboxSettings.Read";

/// More than anybody keeps, and Outlook's own longest name.
const MAX_CATEGORIES: usize = 200;
const MAX_NAME_CHARS: usize = 255;

/// What marks a label or a colour as a list of categories. Google's ids are digits, or hold no colon.
const MARK: &str = "categories:";

/// One category as the editor offers it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Category {
    pub name: String,
    /// `#rrggbb`, or `None` for one without a colour.
    pub color: Option<String>,
}

/// `names` as one text, or `None` for no categories.
pub fn key_of(names: &[String]) -> Option<String> {
    let list = serde_json::to_string(names).ok()?;
    (!names.is_empty()).then(|| format!("{MARK}{list}"))
}

/// The names in `key`, or `None` when it isn't [`key_of`]'s.
pub fn names_in(key: &str) -> Option<Vec<String>> {
    serde_json::from_str(key.strip_prefix(MARK)?).ok()
}

/// The categories on `raw`, Graph's event, in its order.
pub fn on_event(raw: &Value) -> Vec<String> {
    let list = raw.get("categories").and_then(Value::as_array);
    let names = list.into_iter().flatten().filter_map(Value::as_str);
    names
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .collect()
}

/// Whether two keys name the same categories: in which order Outlook hands them back isn't said.
pub fn same(a: &str, b: &str) -> bool {
    let set = |key: &str| names_in(key).map(|list| list.into_iter().collect::<HashSet<_>>());
    set(a).is_some() && set(a) == set(b)
}

/// The colour of each of Outlook's presets, in their order (`preset0` is red).
const PRESETS: [&str; 25] = [
    "#d6252e", "#f06c15", "#ffca4c", "#fffe3d", "#4ab63f", "#40bd95", "#859a52", "#3267b8",
    "#613db4", "#a34e78", "#c4ccdd", "#8c9cbd", "#c4c4c4", "#a5a5a5", "#1c1c1c", "#af1e25",
    "#b14f0d", "#ab7b05", "#999400", "#35792b", "#2e7d64", "#5f6c3a", "#2a5191", "#50328f",
    "#82375f",
];

fn preset(name: &str) -> Option<&'static str> {
    let at: usize = name.strip_prefix("preset")?.parse().ok()?;
    PRESETS.get(at).copied()
}

/// The categories in a `masterCategories` reply, kept as a calendar's labels are. One without a colour
/// has an empty one. A name is what an event is matched by, so one PM can't keep as it is, is left out.
fn parse(reply: &Value) -> Vec<EventLabel> {
    let list = reply.get("value").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter_map(|one| {
            let name = one.get("displayName").and_then(Value::as_str)?;
            let fits = !name.trim().is_empty()
                && name.chars().count() <= MAX_NAME_CHARS
                && !name.chars().any(char::is_control);
            let color = one.get("color").and_then(Value::as_str).and_then(preset);
            fits.then(|| EventLabel {
                id: name.to_string(),
                name: Some(name.to_string()),
                color: color.unwrap_or_default().to_string(),
            })
        })
        .take(MAX_CATEGORIES)
        .collect()
}

/// Whether the account's sign-in lets PM read the list: a keychain read, so called with no DB lock held.
pub fn readable(token_key: &str) -> bool {
    let scope = microsoft::token_scope(token_key).ok().flatten();
    scope.is_some_and(|s| {
        [READ_PERMISSION, "MailboxSettings.ReadWrite"]
            .iter()
            .any(|p| microsoft::scope_grants(&s, p))
    })
}

/// Ask Microsoft for the account's categories. Network only: callers hold no lock across it.
pub async fn fetch(token_key: &str) -> Result<Vec<EventLabel>> {
    let url = format!("{}/me/outlook/masterCategories", microsoft::GRAPH_API);
    Ok(parse(&microsoft::authorized_get(token_key, &url).await?))
}

/// A stored list as the editor offers it.
pub fn offered(labels: Vec<EventLabel>) -> Vec<Category> {
    labels
        .into_iter()
        .map(|l| Category {
            name: l.id,
            color: Some(l.color).filter(|c| !c.is_empty()),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|n| n.to_string()).collect()
    }

    #[test]
    fn a_key_says_its_names_back() {
        for list in [names(&["Garden"]), names(&["A, \"B\"", "categories:", "5"])] {
            assert_eq!(names_in(&key_of(&list).unwrap()), Some(list));
        }
        assert_eq!(key_of(&[]), None);
        // Google's colours and labels are never read as categories.
        for other in ["5", "", "label-1", "categories:", "categories:5"] {
            assert_eq!(names_in(other), None, "{other}");
        }
    }

    #[test]
    fn the_order_makes_no_difference() {
        let key = |list: &[&str]| key_of(&names(list)).unwrap();
        assert!(same(&key(&["A", "B"]), &key(&["B", "A"])));
        assert!(!same(&key(&["A", "B"]), &key(&["A"])));
        assert!(!same("5", "5"));
    }

    #[test]
    fn a_reply_is_read_strictly() {
        let reply = json!({ "value": [
            { "displayName": "Garden", "color": "preset4" },
            { "displayName": "Plain", "color": "none" },
            { "displayName": "New colour", "color": "preset25" },
            { "displayName": " ", "color": "preset1" },
            { "displayName": "two\nlines", "color": "preset1" },
            { "color": "preset1" },
        ]});
        let got = offered(parse(&reply));
        let want = [
            ("Garden", Some("#4ab63f")),
            ("Plain", None),
            ("New colour", None),
        ]
        .map(|(name, color)| Category {
            name: name.into(),
            color: color.map(str::to_string),
        });
        assert_eq!(got, want);
        assert!(parse(&json!({ "error": "x" })).is_empty());
    }

    #[test]
    fn an_events_categories_keep_their_order() {
        let raw = json!({ "categories": ["B", "", "A"] });
        assert_eq!(on_event(&raw), names(&["B", "A"]));
        assert!(on_event(&json!({})).is_empty());
    }
}
