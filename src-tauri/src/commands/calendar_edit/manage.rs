// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Making, naming, colouring and sharing a Google calendar (#1724): the I/O around
//! [`crate::calendar_write::manage`]. Each needs the account's own yes for it beside editing
//! ([`calendar_editing::may_manage`]), and a calendar the account owns. Deleting one is left to Google.
//!
//! What is on screen afterwards is what Google says it holds: every change ends with a read. Where no
//! answer came, that read decides whether it was made, and nothing is sent a second time.

use serde_json::Value;

use super::google_io::NoAnswer;
use super::service::Service;
use super::{
    failure_message, CalendarTarget, Host, Sent, Unsent, Wire, OFFLINE, QUOTA, SERVER_TROUBLE,
};
use crate::calendar::{self, RawCalendarInput};
use crate::calendar_colours;
use crate::calendar_editing::{self, EditingStatus};
use crate::calendar_write::classify::Verdict;
use crate::calendar_write::manage::{self, Access, Shared};
use crate::calendar_write::plan::{is_plain_segment, RequestPlan};
use crate::error::{Error, Result};

pub(super) const NOT_ALLOWED: &str =
    "PM needs Google's permission for this first. Ask for it, then try again.";
pub(super) const ONLY_GOOGLE: &str = "PM can only do this for Google calendars.";
const NOT_YOURS: &str = "Only a calendar's owner can change its name or who sees it.";
const NO_NAME: &str = "Give the calendar a name of up to 200 characters.";
pub(super) const NO_COLOUR: &str = "PM couldn't read that colour.";
const NO_ADDRESS: &str = "That isn't an email address.";
const SIGN_IN: &str = "Google wants you to sign in again. Reconnect the account in Settings › \
                       Connectors › Google Calendar.";
const BUSY: &str = "Google is busy right now. Nothing was changed; try again in a moment.";
const REFUSED: &str = "Google doesn't let this account do that.";
pub(super) const GONE: &str = "Google no longer has this calendar. Refresh, then look again.";
pub(super) const UNREADABLE: &str = "Google sent an answer PM couldn't read.";
/// Nothing tells whether it was made.
const MAYBE_MADE: &str =
    "PM lost touch with Google and doesn't know if the calendar was made. Look in \
                          Google Calendar before you try again.";
pub(super) const NOT_MADE: &str =
    "PM lost touch with Google, and nothing was changed. Try again in a moment.";
const CHANGED_MEANWHILE: &str =
    "Who sees this calendar was changed somewhere else meanwhile, so PM left it. Look again, then decide.";
const FIXED: &str = "PM doesn't change what an owner may do. You can in Google Calendar.";

/// Pages of a list PM reads at most, 250 entries each.
const PAGES: usize = 8;

pub(super) fn told<T>(words: &str) -> Result<T> {
    Err(Error::Other(words.into()))
}

/// Why `target`'s calendar can't be changed itself, if it can't. `only_colour`: that is the account's own, so
/// a calendar somebody shared with it may have another one too.
pub(super) fn refused(
    target: &CalendarTarget,
    may: bool,
    only_colour: bool,
) -> Option<&'static str> {
    if target.service != Service::Google {
        return Some(ONLY_GOOGLE);
    }
    if !may {
        return Some(NOT_ALLOWED);
    }
    let owner = target.facts.access_role.as_deref() == Some("owner");
    (!owner && !only_colour).then_some(NOT_YOURS)
}

/// Whether PM may do any of this on `email`'s account: a keychain read, with no lock held.
pub(super) fn may<H: Host>(host: &H, email: &str, token_key: &str) -> Result<bool> {
    let (choice, chosen) = host.with_conn(|conn| {
        Ok((
            calendar_editing::choice(conn, email)?,
            calendar_editing::managing(conn, email)?,
        ))
    })?;
    if !chosen {
        return Ok(false);
    }
    let scope = crate::google::token_scope(token_key).ok().flatten();
    let editing: EditingStatus = calendar_editing::status(choice, scope.as_deref());
    Ok(calendar_editing::may_manage(
        editing,
        chosen,
        scope.as_deref(),
    ))
}

/// What sending came to.
pub(super) enum Came {
    Done(Value),
    /// It may have been made, or not.
    Unsure,
    /// There is no such calendar, or no such line of its sharing.
    Gone,
}

async fn send<W: Wire>(wire: &W, plan: &RequestPlan) -> Result<Came> {
    came(wire.send(plan).await)
}

/// What an answer says, in words for the person where it is a no.
pub(super) fn came(sent: Sent) -> Result<Came> {
    let reply = match sent {
        Ok(reply) => reply,
        Err(NoAnswer::Lost { .. }) => return Ok(Came::Unsure),
        Err(NoAnswer::Unsent { why, error }) => {
            return match why {
                Unsent::Offline => told(OFFLINE),
                Unsent::SignIn => told(SIGN_IN),
                _ => Err(error),
            }
        }
    };
    match reply.verdict {
        Verdict::Ok if reply.body.trim().is_empty() => Ok(Came::Done(Value::Null)),
        Verdict::Ok => Ok(serde_json::from_str(&reply.body).map_or(Came::Unsure, Came::Done)),
        _ if reply.maybe_applied => Ok(Came::Unsure),
        Verdict::ServerError => told(SERVER_TROUBLE),
        Verdict::Gone => Ok(Came::Gone),
        Verdict::Reauth => told(SIGN_IN),
        Verdict::RateLimited => told(BUSY),
        Verdict::QuotaExceeded => told(QUOTA),
        Verdict::ReadOnly | Verdict::NotOrganizer => told(REFUSED),
        Verdict::InsufficientScope => told(NOT_ALLOWED),
        other => told(&failure_message(&other)),
    }
}

async fn read<W: Wire>(wire: &W, plan: &RequestPlan) -> Result<Value> {
    match send(wire, plan).await? {
        Came::Done(value) => Ok(value),
        Came::Unsure => told(UNREADABLE),
        Came::Gone => told(GONE),
    }
}

/// Every page of a list, its bodies.
async fn pages<W: Wire>(
    wire: &W,
    plan: impl Fn(Option<&str>) -> RequestPlan,
) -> Result<Vec<Value>> {
    let mut out: Vec<Value> = Vec::new();
    let mut page: Option<String> = None;
    for _ in 0..PAGES {
        let body = read(wire, &plan(page.as_deref())).await?;
        page = body
            .get("nextPageToken")
            .and_then(Value::as_str)
            .map(str::to_string);
        out.push(body);
        if page.is_none() {
            return Ok(out);
        }
    }
    // Half a list would hide somebody who sees the calendar.
    told(UNREADABLE)
}

/// Put what Google's list says of one calendar into PM's. An account disconnected meanwhile keeps nothing.
pub(super) fn keep<H: Host>(host: &H, source: &str, item: &RawCalendarInput) -> Result<String> {
    host.with_conn(|conn| {
        let there = calendar::list_sources(conn, Some("google"))?;
        if !there.iter().any(|a| a.id == source) {
            return told("That calendar is no longer connected.");
        }
        let item = std::slice::from_ref(item);
        // One calendar says nothing of the others, so none is taken away.
        calendar::register_calendars(conn, source, "google", item, false, |_| true)?;
        Ok(())
    })?;
    Ok(format!("{source}:{}", item.remote_id))
}

fn parsed(body: &Value) -> Option<RawCalendarInput> {
    let raw = calendar::listed_calendar(body)?;
    is_plain_segment(&raw.id).then(|| raw.to_input())
}

/// Read one calendar of the account's list and keep it.
pub(super) async fn look<W: Wire, H: Host>(
    wire: &W,
    host: &H,
    source: &str,
    remote: &str,
) -> Result<RawCalendarInput> {
    let body = read(wire, &manage::listed(remote)).await?;
    let Some(item) = parsed(&body) else {
        return told(UNREADABLE);
    };
    keep(host, source, &item)?;
    Ok(item)
}

/// A new calendar on the account `source` (`gcal:<address>`). Comes back as PM's id of it.
pub(super) async fn create<W: Wire, H: Host>(
    wire: &W,
    host: &H,
    source: &str,
    name: &str,
    colour: Option<&str>,
    zone: &str,
) -> Result<String> {
    let Some(name) = manage::name_of(name) else {
        return told(NO_NAME);
    };
    let colour = settled(colour)?;
    let remote = match send(wire, &manage::create(&name, zone)).await? {
        Came::Done(made) => made.get("id").and_then(Value::as_str).map(str::to_string),
        Came::Gone => return told(REFUSED),
        Came::Unsure => None,
    };
    let remote = match remote.filter(|id| is_plain_segment(id)) {
        Some(remote) => remote,
        None => found(wire, host, source, &name).await?,
    };
    // It is there: what goes wrong from here on is no reason to say it isn't.
    if let Some(colour) = colour {
        let _ = send(wire, &manage::colour(&remote, &colour)).await;
    }
    match look(wire, host, source, &remote).await {
        Ok(_) => Ok(format!("{source}:{remote}")),
        Err(_) => {
            let facts = calendar::CalendarFacts {
                access_role: Some("owner".into()),
                time_zone: Some(zone.into()),
                ..Default::default()
            };
            let item = RawCalendarInput {
                remote_id: remote,
                name,
                color: None,
                is_primary: false,
                facts,
            };
            keep(host, source, &item)
        }
    }
}

/// The calendar a request made whose answer never came, by a look at the account's list.
async fn found<W: Wire, H: Host>(wire: &W, host: &H, source: &str, name: &str) -> Result<String> {
    let known: Vec<String> = host.with_conn(|conn| {
        let all = calendar::list_calendars(conn)?;
        let own = all.into_iter().filter(|c| c.source_id == source);
        Ok(own.filter_map(|c| c.remote_id).collect())
    })?;
    let Ok(bodies) = pages(wire, manage::list).await else {
        return told(MAYBE_MADE);
    };
    let items: Vec<Value> = bodies
        .iter()
        .filter_map(|b| b.get("items").and_then(Value::as_array))
        .flatten()
        .cloned()
        .collect();
    let id = manage::made(&items, name, &known)
        .and_then(|it| it.get("id").and_then(Value::as_str))
        .filter(|id| is_plain_segment(id));
    // Google's list can lag behind, so not seeing it proves nothing.
    id.map_or_else(|| told(MAYBE_MADE), |id| Ok(id.to_string()))
}

fn settled(colour: Option<&str>) -> Result<Option<String>> {
    match colour {
        None => Ok(None),
        Some(typed) => match calendar_colours::hex(typed) {
            Some(colour) => Ok(Some(colour)),
            None => told(NO_COLOUR),
        },
    }
}

/// Another name, another colour, or both. The name is everybody's who sees the calendar; the colour is the
/// account's own.
pub(super) async fn change<W: Wire, H: Host>(
    wire: &W,
    host: &H,
    source: &str,
    remote: &str,
    name: Option<&str>,
    colour: Option<&str>,
) -> Result<()> {
    let name = match name {
        None => None,
        Some(typed) => match manage::name_of(typed) {
            Some(name) => Some(name),
            None => return told(NO_NAME),
        },
    };
    let colour = settled(colour)?;
    let plans = [
        name.as_deref().map(|n| manage::rename(remote, n)),
        colour.as_deref().map(|c| manage::colour(remote, c)),
    ];
    let mut unsure = false;
    for plan in plans.iter().flatten() {
        match send(wire, plan).await {
            Ok(Came::Done(_)) => {}
            Ok(Came::Unsure) => unsure = true,
            Ok(Came::Gone) => return told(GONE),
            Err(e) => {
                // The name may be changed already: PM shows what is there, and says what went wrong.
                let _ = look(wire, host, source, remote).await;
                return Err(e);
            }
        }
    }
    let now = look(wire, host, source, remote).await;
    if !unsure {
        // Made, whether or not PM could read it back: the next sync does.
        return Ok(());
    }
    let same = now.is_ok_and(|now| {
        name.is_none_or(|n| now.name == n) && colour.is_none_or(|c| now.color == Some(c))
    });
    match same {
        true => Ok(()),
        false => told(NOT_MADE),
    }
}

/// Who sees the calendar, as Google has it now.
pub(super) async fn sharing<W: Wire>(wire: &W, account: &str, remote: &str) -> Result<Vec<Shared>> {
    let bodies = pages(wire, |page| manage::sharing(remote, page)).await?;
    Ok(bodies
        .iter()
        .flat_map(|b| manage::shared_in(b, account, remote))
        .collect())
}

/// Let `who` see the calendar, or see it differently. `seen` is the role the person was shown for them
/// (`None`: nobody of that address was in the list): what they said yes to has to be what happens.
pub(super) async fn share<W: Wire>(
    wire: &W,
    account: &str,
    remote: &str,
    who: &str,
    access: Access,
    seen: Option<&str>,
) -> Result<Vec<Shared>> {
    let who = who.trim();
    let Some(new) = manage::share(remote, who, access) else {
        return told(NO_ADDRESS);
    };
    let mut before = sharing(wire, account, remote).await?;
    let line = before.iter().find(|s| s.who.eq_ignore_ascii_case(who));
    if line.is_some_and(|l| l.fixed) {
        return told(FIXED);
    }
    if line.map(|l| l.role.as_str()) != seen {
        return told(CHANGED_MEANWHILE);
    }
    if seen == Some(access.role()) {
        return Ok(before);
    }
    let plan = match line {
        Some(line) => manage::share_as(remote, &line.id, access),
        None => new,
    };
    let came = send(wire, &plan).await?;
    let after = sharing(wire, account, remote).await;
    let there = |list: &[Shared]| {
        list.iter()
            .any(|s| s.who.eq_ignore_ascii_case(who) && s.role == access.role())
    };
    match (came, after) {
        (Came::Done(_), Ok(after)) => Ok(after),
        // Made, and the look after it failed: what was there, with this in it.
        (Came::Done(made), Err(_)) => {
            before.retain(|s| !s.who.eq_ignore_ascii_case(who));
            let made = serde_json::json!({ "items": [made] });
            before.extend(manage::shared_in(&made, account, remote));
            Ok(before)
        }
        (Came::Unsure, Ok(after)) if there(&after) => Ok(after),
        (Came::Gone, _) => told(CHANGED_MEANWHILE),
        (Came::Unsure, _) => told(NOT_KNOWN),
    }
}

/// Somebody may or may not have been let in: the person has to look.
const NOT_KNOWN: &str =
    "PM lost touch with Google and doesn't know if that was changed. Open this \
                         calendar's settings again to see who can see it.";

/// Take a line away: `rule` is Google's id of it, `seen` the role it was shown with.
pub(super) async fn stop<W: Wire>(
    wire: &W,
    account: &str,
    remote: &str,
    rule: &str,
    seen: &str,
) -> Result<Vec<Shared>> {
    let mut before = sharing(wire, account, remote).await?;
    let Some(line) = before.iter().find(|s| s.id == rule) else {
        // Gone already, which is what was asked for.
        return Ok(before);
    };
    if line.fixed {
        return told(FIXED);
    }
    if line.role != seen {
        return told(CHANGED_MEANWHILE);
    }
    let came = send(wire, &manage::stop_sharing(remote, rule)).await?;
    let after = sharing(wire, account, remote).await;
    match (came, after) {
        (Came::Unsure, Ok(after)) if after.iter().any(|s| s.id == rule) => told(NOT_KNOWN),
        (Came::Unsure, Err(_)) => told(NOT_KNOWN),
        (_, Ok(after)) => Ok(after),
        (_, Err(_)) => {
            before.retain(|s| s.id != rule);
            Ok(before)
        }
    }
}
