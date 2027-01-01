// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `assistant.things.set` (API 1.23): what a mod has that PM's assistant may know of and suggest to move or to
//! pause, and the way the person's yes gets back to it ([`crate::mods::things`]).
//!
//! It is built as `focus.panel.set` is ([`super::focus_calls`]): what is sent is the whole list, the row is
//! `storage`, the gate is the installed manifest declaring `contributions['assistant.things']`, and it
//! **refuses bad input and never repairs it**. At most [`limits::THINGS_MAX`] things, each with an id of its own,
//! a `title` of one plain line, and at most one day: `on` is a day of its own, `next` when it comes up next.
//! `fixed` says that PM may not move that day, and a thing without `paused` can't be paused.
//!
//! **The answer is what the mod is asked to make**, by its own ids, in the same words. It makes that in its own
//! data and lists again, which is how PM knows that it is done. `assistant.asked` tells an open page to list
//! again right away; it says nothing itself.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::calls::{self, log_changed, quiet};
use super::events::{emit_with, Emitted, ASSISTANT_ASKED};
use super::handlers::parse;
use super::overlay_calls::{id_ok, real_date};
use super::{limits, Authorised, Code, Host, ModError, Reply};
use crate::mods::ids::ModId;
use crate::mods::package::user_line_fault;
use crate::mods::runtime::Audience;
use crate::mods::things::{self, Day, Item, Order};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetArgs {
    things: Vec<ThingArgs>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ThingArgs {
    id: String,
    title: String,
    on: Option<String>,
    next: Option<String>,
    #[serde(default)]
    fixed: bool,
    paused: Option<bool>,
}

fn refused(what: &str) -> ModError {
    ModError::bad_args(format!("A thing's {what} is not allowed."))
}

/// The whole list, or the first thing wrong with it.
fn check(raw: Vec<ThingArgs>) -> Result<Vec<Item>, ModError> {
    if raw.len() > limits::THINGS_MAX {
        return Err(ModError::bad_args(format!(
            "A mod may list at most {} things.",
            limits::THINGS_MAX
        )));
    }
    let mut seen = HashSet::new();
    raw.into_iter()
        .map(|t| {
            if !id_ok(&t.id) {
                return Err(refused("id"));
            }
            if !seen.insert(t.id.clone()) {
                return Err(ModError::bad_args("A thing's id may be used only once."));
            }
            user_line_fault(&t.title, limits::THING_TITLE_MAX_CHARS, false)
                .map_err(|_| refused("title"))?;
            let day = match (t.on, t.next) {
                (Some(_), Some(_)) => {
                    return Err(ModError::bad_args(
                        "A thing has a day of its own or comes up next, not both.",
                    ))
                }
                (Some(date), None) => Some(Day { date, next: false }),
                (None, Some(date)) => Some(Day { date, next: true }),
                (None, None) => None,
            };
            if day.as_ref().is_some_and(|d| !real_date(&d.date)) {
                return Err(refused("day"));
            }
            Ok(Item {
                thing: t.id,
                title: t.title,
                day,
                fixed: t.fixed,
                paused: t.paused,
            })
        })
        .collect()
}

fn told(order: &Order) -> Value {
    let mut out = Map::from_iter([("id".to_owned(), json!(order.thing))]);
    if let Some(day) = &order.day {
        out.insert(if day.next { "next" } else { "on" }.into(), json!(day.date));
    }
    if let Some(paused) = order.paused {
        out.insert("paused".into(), json!(paused));
    }
    Value::Object(out)
}

/// `assistant.things.set({things: [{id, title, on?|next?, fixed?, paused?}]})` → `{orders: [{id, on?|next?, paused?}]}`.
pub(super) async fn set<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let SetArgs { things } = parse(args)?;
    let items = check(things)?;
    let value = calls::write(host, auth, move |cx| {
        if !cx.facts.contributions.contains(things::CONTRIBUTION) {
            return Err(ModError::new(
                Code::NotGranted,
                "This mod hasn't declared things for PM's assistant.",
            ));
        }
        let mod_id = cx.auth.ticket.mod_id.as_str();
        let listed = things::put(cx.conn, mod_id, &items).map_err(ModError::internal)?;
        crate::assistant::changes::settle_carried(cx.conn, &listed.settled)
            .map_err(ModError::internal)?;
        let answer = json!({"orders": listed.orders.iter().map(told).collect::<Vec<_>>()});
        Ok(if listed.settled.is_empty() {
            quiet(answer)
        } else {
            log_changed(answer)
        })
    })
    .await?;
    Ok(Reply::value(value))
}

/// Tell `mod_id`'s frames that the person said yes to a change of one of its things.
pub fn assistant_asked<H: Host>(host: &H, mod_id: ModId) -> Emitted {
    emit_with(host, ASSISTANT_ASKED, &Audience::Mod(mod_id), |_| {
        Ok(vec![json!({})])
    })
}
