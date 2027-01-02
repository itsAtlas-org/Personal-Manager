// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The requests that make, name, colour and share a Google calendar (#1724), and how the answers read.
//! No deletion of a calendar is in here: PM leaves that to Google Calendar.
//!
//! Google has no way to make a calendar under an id of PM's choosing, so a repeat could make a second one.
//! It is never sent twice: PM looks at the account's list instead ([`made`]).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::attendees::is_address;
use super::classify::Method;
use super::plan::{is_plain_segment, url, RequestPlan};

/// The longest name PM sends. Google doesn't say what it takes.
const MAX_NAME: usize = 200;

/// A name as it is sent, or `None` for one that is empty or too long.
pub fn name_of(typed: &str) -> Option<String> {
    let name = typed.split_whitespace().collect::<Vec<_>>().join(" ");
    (!name.is_empty() && name.chars().count() <= MAX_NAME).then_some(name)
}

/// `#rrggbb` in lower case, or `None` for anything else.
pub fn colour_of(text: &str) -> Option<String> {
    let hex = text.strip_prefix('#')?;
    (hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then(|| text.to_lowercase())
}

/// Black or white, whichever reads better on `colour` (sRGB's relative luminance, WCAG 2).
fn words_on(colour: &str) -> &'static str {
    let part = |at: usize| {
        let c = u8::from_str_radix(&colour[at..at + 2], 16).unwrap_or(0) as f64 / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    let light = 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
    // Where black and white are as easy to read as each other.
    if light > 0.179 {
        "#000000"
    } else {
        "#ffffff"
    }
}

fn request(method: Method, url: String, body: Option<Value>) -> RequestPlan {
    RequestPlan {
        method,
        url,
        if_match: None,
        body,
    }
}

/// A new calendar, in the zone its events are shown in.
pub fn create(name: &str, zone: &str) -> RequestPlan {
    let body = json!({ "summary": name, "timeZone": zone });
    request(Method::Insert, url(&["calendars"], &[]), Some(body))
}

pub fn rename(calendar: &str, name: &str) -> RequestPlan {
    let url = url(&["calendars", calendar], &[]);
    request(Method::Patch, url, Some(json!({ "summary": name })))
}

/// The colour is the account's own: it changes nothing for anybody the calendar is shared with.
pub fn colour(calendar: &str, colour: &str) -> RequestPlan {
    let url = url(
        &["users", "me", "calendarList", calendar],
        &[("colorRgbFormat", "true")],
    );
    let body = json!({ "backgroundColor": colour, "foregroundColor": words_on(colour) });
    request(Method::Patch, url, Some(body))
}

/// One calendar as the account's list has it.
pub fn listed(calendar: &str) -> RequestPlan {
    let url = url(&["users", "me", "calendarList", calendar], &[]);
    request(Method::Get, url, None)
}

fn paged(page: Option<&str>) -> Vec<(&str, &str)> {
    let mut query = vec![("maxResults", "250")];
    query.extend(page.map(|p| ("pageToken", p)));
    query
}

/// The account's list of calendars, a page at a time.
pub fn list(page: Option<&str>) -> RequestPlan {
    let url = url(&["users", "me", "calendarList"], &paged(page));
    request(Method::Get, url, None)
}

/// The calendar that a request to make `name` made, when its answer never came: one of the account's own
/// with that name that PM didn't know of. Two of them leave it open.
pub fn made<'a>(items: &'a [Value], name: &str, known: &[String]) -> Option<&'a Value> {
    let text = |it: &'a Value, key: &str| it.get(key).and_then(Value::as_str);
    let mut new = items.iter().filter(|it| {
        text(it, "summary") == Some(name)
            && text(it, "accessRole") == Some("owner")
            && text(it, "id").is_some_and(|id| !known.iter().any(|k| k == id))
    });
    let first = new.next()?;
    new.next().is_none().then_some(first)
}

// --- who sees it ---

/// What PM gives somebody on a calendar. Making somebody an owner, who can share it on and delete it, is
/// left to Google Calendar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    /// Only when the person is busy.
    Busy,
    /// Every event, and what it is about.
    See,
    /// The same, and may change them.
    Change,
}

impl Access {
    pub fn role(self) -> &'static str {
        match self {
            Access::Busy => "freeBusyReader",
            Access::See => "reader",
            Access::Change => "writer",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Whom {
    Person,
    Group,
    /// Everybody at a company's or school's address.
    Domain,
    /// Everybody, signed in or not.
    Everyone,
}

/// One line of who sees a calendar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shared {
    /// Google's id of the rule.
    pub id: String,
    pub whom: Whom,
    /// The address, or the domain. Empty for everyone.
    pub who: String,
    /// Google's word for what they may do. PM sends the three of [`Access`] and shows the others.
    pub role: String,
    /// The account itself, or another owner: PM changes neither.
    pub fixed: bool,
}

/// The rules of one page of Google's answer, for `account`'s calendar `calendar`. The calendar's own entry
/// and what was taken away are no lines.
pub fn shared_in(body: &Value, account: &str, calendar: &str) -> Vec<Shared> {
    let items = body.get("items").and_then(Value::as_array);
    items
        .into_iter()
        .flatten()
        .filter_map(|it| {
            let id = it.get("id").and_then(Value::as_str)?;
            let role = it.get("role").and_then(Value::as_str)?;
            let scope = it.get("scope")?;
            let who = scope.get("value").and_then(Value::as_str).unwrap_or("");
            let whom = match scope.get("type").and_then(Value::as_str)? {
                "user" => Whom::Person,
                "group" => Whom::Group,
                "domain" => Whom::Domain,
                "default" => Whom::Everyone,
                _ => return None,
            };
            let itself =
                who.eq_ignore_ascii_case(calendar) && !calendar.eq_ignore_ascii_case(account);
            (role != "none" && !itself).then(|| Shared {
                id: id.to_string(),
                whom,
                who: who.to_string(),
                role: role.to_string(),
                fixed: role == "owner"
                    || who.eq_ignore_ascii_case(account)
                    || !is_plain_segment(id),
            })
        })
        .collect()
}

/// Who sees `calendar`, a page at a time.
pub fn sharing(calendar: &str, page: Option<&str>) -> RequestPlan {
    let url = url(&["calendars", calendar, "acl"], &paged(page));
    request(Method::Get, url, None)
}

/// Google tells the person by email: without that they would have to find the calendar themselves.
const TELLS: [(&str, &str); 1] = [("sendNotifications", "true")];

/// Share with one address. `None` for what isn't one.
pub fn share(calendar: &str, who: &str, access: Access) -> Option<RequestPlan> {
    let who = who.trim();
    if !is_address(who) {
        return None;
    }
    let url = url(&["calendars", calendar, "acl"], &TELLS);
    let body = json!({ "role": access.role(), "scope": { "type": "user", "value": who } });
    Some(request(Method::Insert, url, Some(body)))
}

/// Give somebody who sees it already something else.
pub fn share_as(calendar: &str, rule: &str, access: Access) -> RequestPlan {
    let url = url(&["calendars", calendar, "acl", rule], &TELLS);
    request(Method::Patch, url, Some(json!({ "role": access.role() })))
}

/// Google tells nobody of this one.
pub fn stop_sharing(calendar: &str, rule: &str) -> RequestPlan {
    request(
        Method::Delete,
        url(&["calendars", calendar, "acl", rule], &[]),
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAL: &str = "abc@group.calendar.google.com";

    #[test]
    fn a_name_and_a_colour_are_settled_before_they_go() {
        assert_eq!(
            name_of("  Choir \n practice "),
            Some("Choir practice".into())
        );
        assert_eq!(name_of(" \t"), None);
        assert!(name_of(&"x".repeat(200)).is_some() && name_of(&"x".repeat(201)).is_none());
        assert_eq!(colour_of("#0B8043"), Some("#0b8043".into()));
        for no in ["0b8043", "#0b804", "#0b80433", "#gggggg", "red", "#0b80é"] {
            assert_eq!(colour_of(no), None, "{no}");
        }
        assert_eq!(words_on("#000000"), "#ffffff");
        assert_eq!(words_on("#ffffff"), "#000000");
        assert_eq!(words_on("#0b8043"), "#ffffff");
        assert_eq!(words_on("#f6bf26"), "#000000");
    }

    #[test]
    fn each_request_names_the_one_calendar_and_only_what_changes() {
        let new = create("Choir", "Europe/London");
        assert_eq!(new.method, Method::Insert);
        assert!(new.url.ends_with("/calendar/v3/calendars"));
        assert_eq!(
            new.body,
            Some(json!({ "summary": "Choir", "timeZone": "Europe/London" }))
        );
        let named = rename("a/b@example.org", "Band");
        assert!(
            named.url.ends_with("/calendars/a%2Fb@example.org"),
            "{}",
            named.url
        );
        assert_eq!(named.body, Some(json!({ "summary": "Band" })));
        let blue = colour(CAL, "#0b8043");
        assert!(blue
            .url
            .ends_with(&format!("/users/me/calendarList/{CAL}?colorRgbFormat=true")));
        assert_eq!(
            blue.body,
            Some(json!({ "backgroundColor": "#0b8043", "foregroundColor": "#ffffff" }))
        );
        assert_eq!((named.method, blue.method), (Method::Patch, Method::Patch));
        for read in [listed(CAL), list(Some("p2")), sharing(CAL, None)] {
            assert_eq!((read.method, read.body), (Method::Get, None));
        }
    }

    #[test]
    fn sharing_says_who_and_what_and_has_them_told() {
        let plan = share(CAL, " sam@example.org ", Access::See).unwrap();
        assert!(plan.url.ends_with("/acl?sendNotifications=true"));
        assert_eq!(
            plan.body,
            Some(json!({
                "role": "reader",
                "scope": { "type": "user", "value": "sam@example.org" }
            }))
        );
        for no in ["", "sam", "sam@example.org, mia@example.org", "everyone@"] {
            assert!(share(CAL, no, Access::Busy).is_none(), "{no}");
        }
        let other = share_as(CAL, "user:sam@example.org", Access::Change);
        assert_eq!(other.body, Some(json!({ "role": "writer" })));
        let gone = stop_sharing(CAL, "user:sam@example.org");
        assert_eq!((gone.method, gone.body), (Method::Delete, None));
        assert!(gone.url.contains("/acl/user:sam@example.org"));
    }

    #[test]
    fn the_rules_read_as_who_sees_what() {
        let rule = |id: &str, role: &str, kind: &str, value: Option<&str>| json!({ "id": id, "role": role, "scope": { "type": kind, "value": value } });
        let body = json!({ "items": [
            rule("user:me@example.org", "owner", "user", Some("me@example.org")),
            rule(&format!("user:{CAL}"), "owner", "user", Some(CAL)),
            rule("user:sam@example.org", "reader", "user", Some("sam@example.org")),
            rule("user:mia@example.org", "owner", "user", Some("mia@example.org")),
            rule("group:band@example.org", "writer", "group", Some("band@example.org")),
            rule("domain:example.org", "freeBusyReader", "domain", Some("example.org")),
            rule("default", "reader", "default", None),
            rule("user:old@example.org", "none", "user", Some("old@example.org")),
            rule("odd", "reader", "planet", None),
        ]});
        let read = shared_in(&body, "me@example.org", CAL);
        let told: Vec<(&str, Whom, &str, bool)> = read
            .iter()
            .map(|s| (s.who.as_str(), s.whom, s.role.as_str(), s.fixed))
            .collect();
        assert_eq!(
            told,
            [
                ("me@example.org", Whom::Person, "owner", true),
                ("sam@example.org", Whom::Person, "reader", false),
                ("mia@example.org", Whom::Person, "owner", true),
                ("band@example.org", Whom::Group, "writer", false),
                ("example.org", Whom::Domain, "freeBusyReader", false),
                ("", Whom::Everyone, "reader", false),
            ]
        );
        // The account's first calendar goes by its address: its own line stays.
        let own = shared_in(&body, "me@example.org", "me@example.org");
        assert_eq!(own[0].who, "me@example.org");
        assert!(shared_in(&json!({}), "me@example.org", CAL).is_empty());
    }

    #[test]
    fn a_calendar_whose_answer_never_came_is_found_by_its_name() {
        let item = |id: &str, name: &str, role: &str| json!({ "id": id, "summary": name, "accessRole": role });
        let known = vec!["old".to_string()];
        let mut items = vec![
            item("old", "Choir", "owner"),
            item("theirs", "Choir", "reader"),
            item("new", "Choir", "owner"),
        ];
        assert_eq!(made(&items, "Choir", &known).unwrap()["id"], "new");
        assert!(made(&items, "Band", &known).is_none());
        items.push(item("new2", "Choir", "owner"));
        assert!(made(&items, "Choir", &known).is_none());
    }
}
