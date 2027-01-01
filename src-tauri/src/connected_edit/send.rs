// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An edit made in PM, sent to where the document lives: at once, or whenever that can be reached.
//!
//! It was made on one version ([`Edit::base`]). When that is still the one there, the edit is written into
//! it. When it isn't, both were changed, and the account's own rule ([`BothChanged`]) says what becomes of
//! that. Whether something changed is seen in the text, never told by a clock; a clock only says which of
//! two changes in one place came later ([`Edit::came_after`]), and when it can't say, the document's own
//! stands. Whatever doesn't stand is handed back whole ([`Sent::lost`]), to be kept.
//!
//! A connection that broke tells nothing of what arrived. So an edit is kept until an answer came, and sent
//! again as if it were new: what is there already is found to be the same.

use std::future::Future;

use chrono::{DateTime, TimeDelta, Utc};
use serde_json::{json, Value};

use super::join::{self, Clash, Side};
use super::{
    changed_file, opened, page, refusal, Answer, Because, Change, Engine, Home, Kind, No, Opened,
    Raw, Saved,
};
use crate::error::{Error, Result};
use crate::file_copies::BothChanged;

/// Two changes closer than this, or a clock that was off by it, can't be told apart.
const CANT_TELL_WITHIN: TimeDelta = TimeDelta::minutes(2);

/// An edit of a document, and what it was made on.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Edit {
    pub kind: Kind,
    /// Names the version it was made on ([`Opened::mark`]).
    pub mark: String,
    pub base: Raw,
    /// When that one was read, by this computer's clock.
    pub base_at: DateTime<Utc>,
    pub change: Change,
    /// When the last word of it was typed, by this computer's clock.
    pub typed_at: DateTime<Utc>,
    /// How far the clock there was ahead of this one when PM last heard from it before that, in ms.
    pub ahead: Option<i64>,
}

/// What the person said to each [`Clash`], with the clashes they saw.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Chosen {
    pub clashes: Vec<Clash>,
    pub sides: Vec<Side>,
}

/// Where a document lives, as sending to it sees it.
pub(crate) trait Place: Sync {
    fn home(&self) -> Home;
    fn open(&self) -> impl Future<Output = Result<Answer<Opened>>> + Send;
    fn save(
        &self,
        mark: &str,
        change: Change,
    ) -> impl Future<Output = Result<Answer<Saved>>> + Send;
    /// How far its clock is ahead of this one now, in ms.
    fn ahead(&self) -> Option<i64>;
}

/// A whole version of a document, to keep.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Version {
    /// A Word or a text file.
    File(Vec<u8>),
    /// A Google Doc, as the editor has it: `{blocks, pictures, notes}`.
    Page(Value),
}

/// A document that has the edit now, as far as its rule lets it.
#[derive(Debug)]
pub(crate) struct Sent {
    pub saved: Saved,
    /// It was changed there since the version the edit was made on.
    pub joined: bool,
    /// Where both changed the same, and whose stands.
    pub clashes: Vec<Clash>,
    /// The versions something is only in now, and whose they are.
    pub lost: Vec<(Side, Version)>,
    /// What was there before, when it is something else now.
    pub before: Option<Version>,
    /// The edit has to become a document of its own ([`BothChanged::Apart`]).
    pub apart: bool,
}

impl Sent {
    /// Nobody else was there.
    pub(crate) fn alone(saved: Saved, before: Option<Version>) -> Self {
        Self {
            saved,
            joined: false,
            clashes: Vec::new(),
            lost: Vec::new(),
            before,
            apart: false,
        }
    }
}

#[derive(Debug)]
pub(crate) enum Outcome {
    Sent(Box<Sent>),
    /// The person decides, place by place. Nothing was written.
    Ask(Vec<Clash>),
}

/// The edit as a version of its own. `Err` when it can't be written into the document it was made on, and,
/// without `anyway`, when it would look different there.
pub(crate) async fn mine(
    edit: &Edit,
    home: Home,
    anyway: bool,
    engine: &impl Engine,
) -> Result<Answer<Version>> {
    match (&edit.base, &edit.change) {
        (Raw::Page(page), Change::Page { now, .. }) => Ok(Ok(Version::Page(with_edit(page, now)))),
        (Raw::File(bytes), change) => {
            let bytes = changed_file(
                Some(edit.kind),
                bytes,
                &edit.mark,
                change,
                anyway,
                home,
                engine,
            );
            Ok(bytes.await?.map(Version::File))
        }
        (Raw::Doc(doc), Change::Page { was, now }) => {
            let asked = json!({ "google": doc, "mark": edit.mark, "was": was, "now": now });
            let said = engine.ask("edit_save", asked, None).await?;
            if let Some(no) = refusal(&said) {
                return Ok(Err(no));
            }
            let said = engine
                .ask("edit_open", json!({ "google": doc }), None)
                .await?;
            Ok(Ok(Version::Page(with_edit(&said, now))))
        }
        _ => Err(no_sense()),
    }
}

/// The page an edit was made on, with the edit in it.
pub(crate) fn with_edit(page: &Value, now: &Value) -> Value {
    json!({
        "blocks": page::dressed(blocks(&page["blocks"]), blocks(now)),
        "pictures": page["pictures"],
        "notes": page["notes"],
    })
}

fn blocks(of: &Value) -> &[Value] {
    of.as_array().map_or(&[], Vec::as_slice)
}

fn no_sense() -> Error {
    Error::Other("PM can't read the edit it kept of this document.".into())
}

fn version_of(opened: &Opened) -> Version {
    match (&opened.raw, &opened.page) {
        (Raw::File(bytes), _) => Version::File(bytes.clone()),
        (Raw::Doc(_) | Raw::Page(_), page) => Version::Page(page.clone().unwrap_or_default()),
    }
}

/// The four sides of a join, as blocks.
struct Sides {
    base: Vec<Value>,
    was: Vec<Value>,
    now: Vec<Value>,
}

impl Sides {
    fn of(edit: &Edit, base: &Opened) -> Result<Self> {
        match &edit.change {
            Change::Text { text } => {
                let base = join::lines(base.body.as_deref().ok_or_else(no_sense)?);
                Ok(Self {
                    was: base.clone(),
                    now: join::numbered(&base, join::lines(text)),
                    base,
                })
            }
            Change::Page { was, now } => {
                let base = blocks(&base.page.as_ref().ok_or_else(no_sense)?["blocks"]);
                Ok(Self {
                    base: base.to_vec(),
                    // The editor doesn't say what a kept thing is, and the join compares it.
                    was: page::dressed(base, blocks(was)),
                    now: page::dressed(base, blocks(now)),
                })
            }
        }
    }
}

fn blocks_of(opened: &Opened) -> Vec<Value> {
    match (&opened.body, &opened.page) {
        (Some(text), _) => join::lines(text),
        (None, Some(page)) => blocks(&page["blocks"]).to_vec(),
        _ => Vec::new(),
    }
}

fn change_of(kind: Kind, was: Vec<Value>, now: Vec<Value>) -> Change {
    match kind {
        Kind::Markdown | Kind::Text => Change::Text {
            text: join::text_of(&now),
        },
        Kind::Word | Kind::GoogleDoc => Change::Page {
            was: was.into(),
            now: now.into(),
        },
    }
}

impl Edit {
    /// Whether the edit was made after the document was last changed where it lives (`changed_at`, by the
    /// clock there, which is `ahead` of this one now). `None`: PM can't tell.
    fn came_after(
        &self,
        changed_at: Option<DateTime<Utc>>,
        ahead: Option<i64>,
        now: DateTime<Utc>,
    ) -> Option<bool> {
        let (before, ahead) = (
            TimeDelta::milliseconds(self.ahead?),
            TimeDelta::milliseconds(ahead?),
        );
        // This computer's clock was set in between, so nobody knows by which of the two the edit was made.
        if (before - ahead).abs() > CANT_TELL_WITHIN {
            return None;
        }
        // An app can write any time on a file. It can't have changed before PM read the older one, nor
        // after now.
        let changed_at = changed_at?.clamp((self.base_at + before).min(now + ahead), now + ahead);
        let apart = self.typed_at + before - changed_at;
        (apart.abs() >= CANT_TELL_WITHIN).then(|| apart > TimeDelta::zero())
    }
}

/// What to write over the document there, and what comes of it.
struct Plan {
    /// `None`: what is there stands as it is.
    change: Option<Change>,
    clashes: Vec<Clash>,
    lost: Vec<Side>,
    apart: bool,
}

impl Plan {
    fn stands(lost: bool) -> Self {
        Self {
            change: None,
            clashes: Vec::new(),
            lost: if lost { vec![Side::Here] } else { Vec::new() },
            apart: false,
        }
    }
}

/// What becomes of an edit (`sides`) and of `theirs`, which isn't what it was made on any more. `Err`: the
/// person has to choose first.
fn plan(
    kind: Kind,
    sides: &Sides,
    theirs: &[Value],
    rule: BothChanged,
    later: Option<bool>,
    chosen: Option<&Chosen>,
) -> std::result::Result<Plan, Vec<Clash>> {
    let Sides { base, was, now } = sides;
    if join::same(now, theirs) || join::same(was, now) {
        return Ok(Plan::stands(false));
    }
    // Only looks PM doesn't know are new there.
    let only_here = join::same(base, theirs);
    let side = if later == Some(true) {
        Side::Here
    } else {
        Side::There
    };
    let joined = |takes: &mut dyn FnMut(usize, &Clash) -> Side| {
        join::join(base, was, now, theirs, takes).map(|joined| Plan {
            lost: [Side::Here, Side::There]
                .into_iter()
                .filter(|lost| joined.clashes.iter().any(|clash| clash.taken != *lost))
                .collect(),
            change: Some(change_of(kind, joined.was, joined.now)),
            clashes: joined.clashes,
            apart: false,
        })
    };
    // All of one side, where there is no joining them.
    let whole = |side: Side| match join::over(base, was, now, theirs).filter(|_| side == Side::Here)
    {
        Some((was, now)) => Plan {
            change: Some(change_of(kind, was, now)),
            clashes: Vec::new(),
            lost: if only_here {
                Vec::new()
            } else {
                vec![Side::There]
            },
            apart: false,
        },
        None => Plan::stands(true),
    };
    if only_here {
        return Ok(joined(&mut |_, _| Side::Here).unwrap_or_else(|| whole(Side::Here)));
    }
    match rule {
        BothChanged::Join => Ok(joined(&mut |_, _| side).unwrap_or_else(|| whole(side))),
        BothChanged::Latest => Ok(whole(side)),
        BothChanged::Apart => Ok(Plan {
            apart: true,
            ..Plan::stands(false)
        }),
        BothChanged::Ask => {
            let all = |blocks: &[Value]| {
                let lines: Vec<String> = blocks.iter().map(join::words).collect();
                lines.join("\n")
            };
            let asked = joined(&mut |_, _| Side::There);
            let clashes = asked.as_ref().map_or_else(
                || {
                    vec![Clash {
                        base: all(base),
                        here: all(now),
                        there: all(theirs),
                        taken: Side::There,
                    }]
                },
                |plan| plan.clashes.clone(),
            );
            if let Some(plan) = asked.filter(|_| clashes.is_empty()) {
                return Ok(plan);
            }
            // An answer counts for what was asked. If it changed since, it is asked again.
            let Some(sides) = chosen
                .filter(|chosen| chosen.clashes == clashes && chosen.sides.len() == clashes.len())
                .map(|chosen| &chosen.sides)
            else {
                return Err(clashes);
            };
            Ok(joined(&mut |n, _| sides[n]).unwrap_or_else(|| whole(sides[0])))
        }
    }
}

/// How often PM starts again when the document changes while it is at it.
const TRIES: usize = 4;

/// Bring an edit to where its document lives. An error leaves everything as it was, or says nothing of it
/// when the connection broke on the way: the edit is to be kept and sent again.
pub(crate) async fn deliver(
    place: &impl Place,
    engine: &impl Engine,
    edit: &Edit,
    rule: BothChanged,
    chosen: Option<&Chosen>,
) -> Result<Answer<Outcome>> {
    let mut made_on: Option<Opened> = None;
    for turn in 0..TRIES {
        // The usual case: nobody else was there.
        if turn == 0 {
            match place.save(&edit.mark, edit.change.clone()).await? {
                Err(no) if no.because == Because::Stale => {}
                Err(no) => return Ok(Err(no)),
                Ok(saved) => {
                    let before = if saved.changed {
                        let base = opened(edit.kind, edit.base.clone(), None, engine).await?;
                        base.ok().map(|base| version_of(&base))
                    } else {
                        None
                    };
                    return Ok(Ok(Outcome::Sent(Box::new(Sent::alone(saved, before)))));
                }
            }
        }
        if made_on.is_none() {
            made_on = match opened(edit.kind, edit.base.clone(), None, engine).await? {
                Ok(base) => Some(base),
                Err(no) => return Ok(Err(no)),
            };
        }
        let base = made_on.as_ref().ok_or_else(no_sense)?;
        let theirs =
            match place.open().await? {
                Ok(theirs) if theirs.kind == edit.kind => theirs,
                Ok(_) => return Ok(Err(super::no(
                    Because::NotEditable,
                    "This document is another kind of file now, so your edit doesn't fit in it.",
                ))),
                Err(no) => return Ok(Err(no)),
            };
        let later = edit.came_after(theirs.changed_at, place.ahead(), Utc::now());
        let sides = Sides::of(edit, base)?;
        let there = blocks_of(&theirs);
        let plan = match plan(edit.kind, &sides, &there, rule, later, chosen) {
            Ok(plan) => plan,
            Err(clashes) => return Ok(Ok(Outcome::Ask(clashes))),
        };
        let before = version_of(&theirs);
        let saved = match plan.change {
            None => Saved {
                opened: theirs,
                changed: false,
                came_back_different: false,
            },
            Some(change) => match place.save(&theirs.mark, change).await? {
                Ok(saved) => saved,
                Err(No {
                    because: Because::Stale,
                    ..
                }) => continue,
                Err(no) => return Ok(Err(no)),
            },
        };
        let mut lost = Vec::new();
        for side in plan.lost {
            match side {
                Side::There => lost.push((side, before.clone())),
                Side::Here => match mine(edit, place.home(), true, engine).await? {
                    Ok(version) => lost.push((side, version)),
                    Err(no) => return Err(Error::Other(no.message)),
                },
            }
        }
        return Ok(Ok(Outcome::Sent(Box::new(Sent {
            before: saved.changed.then_some(before),
            saved,
            joined: true,
            clashes: plan.clashes,
            lost,
            apart: plan.apart,
        }))));
    }
    Err(Error::Other(
        "This document keeps changing where it lives, so PM will try again in a while.".into(),
    ))
}

#[cfg(test)]
#[path = "send_tests.rs"]
mod tests;
