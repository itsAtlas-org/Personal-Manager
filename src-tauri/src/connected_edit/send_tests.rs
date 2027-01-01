// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What becomes of an edit and of what was changed where the document lives, on a place that only pretends.

use std::sync::Mutex;

use super::*;
use crate::ingest::hex_digest;

fn at(minute: i64) -> DateTime<Utc> {
    Utc::now() + TimeDelta::minutes(minute)
}

/// A text file where it lives. What is in `meanwhile` arrives while PM is at it.
struct There {
    text: Mutex<String>,
    changed_at: Option<DateTime<Utc>>,
    meanwhile: Mutex<Vec<&'static str>>,
    ahead: Option<i64>,
}

impl There {
    fn new(text: &str, minute: i64) -> Self {
        Self {
            text: Mutex::new(text.into()),
            changed_at: Some(at(minute)),
            meanwhile: Mutex::default(),
            ahead: Some(0),
        }
    }
    fn says(&self) -> String {
        self.text.lock().unwrap().clone()
    }
    fn opened(&self) -> Opened {
        let text = self.says();
        Opened {
            kind: Kind::Text,
            mark: hex_digest(text.as_bytes()),
            raw: Raw::File(text.clone().into_bytes()),
            body: Some(text),
            page: None,
            edited: None,
            changed_at: self.changed_at,
        }
    }
}

impl Place for There {
    fn home(&self) -> Home {
        Home::GoogleDrive
    }
    async fn open(&self) -> Result<Answer<Opened>> {
        Ok(Ok(self.opened()))
    }
    async fn save(&self, mark: &str, change: Change) -> Result<Answer<Saved>> {
        if let Some(text) = self.meanwhile.lock().unwrap().pop() {
            *self.text.lock().unwrap() = text.into();
        }
        if self.opened().mark != mark {
            return Ok(Err(super::super::stale(Home::GoogleDrive)));
        }
        let Change::Text { text } = change else {
            unreachable!()
        };
        let changed = self.says() != text;
        *self.text.lock().unwrap() = text;
        Ok(Ok(Saved {
            opened: self.opened(),
            changed,
            came_back_different: false,
        }))
    }
    fn ahead(&self) -> Option<i64> {
        self.ahead
    }
}

/// Text needs no engine.
struct None_;
impl Engine for None_ {
    async fn ask(&self, method: &'static str, _: Value, _: Option<Vec<u8>>) -> Result<Value> {
        unreachable!("{method}")
    }
}

const BASE: &str = "The plan for spring\nWe meet on Monday at nine\nBring the long list";

fn edit(text: &str, typed: i64) -> Edit {
    Edit {
        kind: Kind::Text,
        mark: hex_digest(BASE.as_bytes()),
        base: Raw::File(BASE.into()),
        base_at: at(-600),
        change: Change::Text { text: text.into() },
        typed_at: at(typed),
        ahead: Some(0),
    }
}

async fn sent(there: &There, edit: &Edit, rule: BothChanged) -> Sent {
    match deliver(there, &None_, edit, rule, None)
        .await
        .unwrap()
        .unwrap()
    {
        Outcome::Sent(sent) => *sent,
        Outcome::Ask(clashes) => panic!("{clashes:?}"),
    }
}

fn file(text: &str) -> Version {
    Version::File(text.into())
}

fn tuesday() -> String {
    BASE.replace("Monday", "Tuesday")
}
fn at_ten() -> String {
    BASE.replace("nine", "ten")
}

#[tokio::test]
async fn an_edit_nobody_else_met_is_written_and_what_was_there_is_handed_back() {
    let there = There::new(BASE, -300);
    let done = sent(&there, &edit(&tuesday(), -1), BothChanged::Join).await;
    assert_eq!(there.says(), tuesday());
    assert_eq!((done.before, done.lost), (Some(file(BASE)), vec![]));
}

#[tokio::test]
async fn changes_in_two_places_both_go_in_whatever_the_clocks_say() {
    for rule in [BothChanged::Join, BothChanged::Ask] {
        let there = There::new(&BASE.replace("long", "short"), -1);
        let done = sent(&there, &edit(&tuesday(), -1), rule).await;
        assert_eq!(there.says(), tuesday().replace("long", "short"));
        assert!(done.lost.is_empty() && done.clashes.is_empty());
    }
}

#[tokio::test]
async fn in_one_place_the_later_one_stands_and_the_other_is_kept_whole() {
    let (mine, theirs) = (tuesday(), at_ten().replace("long", "short"));
    for (typed, changed, stands, lost) in [
        (-5, -60, Side::Here, (Side::There, &theirs)),
        (-60, -5, Side::There, (Side::Here, &mine)),
        // Too close to tell.
        (-5, -6, Side::There, (Side::Here, &mine)),
    ] {
        let there = There::new(&theirs, changed);
        let done = sent(&there, &edit(&mine, typed), BothChanged::Join).await;
        assert_eq!(done.clashes.len(), 1);
        assert_eq!(done.clashes[0].taken, stands);
        assert_eq!(done.lost, [(lost.0, file(lost.1))]);
        let line = if stands == Side::Here {
            "Tuesday at nine"
        } else {
            "Monday at ten"
        };
        assert!(there.says().contains(line) && there.says().contains("short"));
    }
}

#[tokio::test]
async fn a_clock_that_cant_be_trusted_decides_nothing() {
    let doubtful = |change: &dyn Fn(&mut Edit, &mut There)| {
        let mut edit = edit(&tuesday(), -5);
        let mut there = There::new(&at_ten(), -60);
        change(&mut edit, &mut there);
        edit.came_after(there.changed_at, there.ahead, Utc::now())
    };
    assert_eq!(doubtful(&|_, _| {}), Some(true));
    // Set while PM was offline.
    assert_eq!(doubtful(&|edit, _| edit.ahead = Some(3_600_000)), None);
    assert_eq!(doubtful(&|edit, _| edit.ahead = None), None);
    assert_eq!(doubtful(&|_, there| there.ahead = None), None);
    assert_eq!(doubtful(&|_, there| there.changed_at = None), None);
    // Wrong by three hours all along, and known to be: 5 minutes ago there is 5 minutes ago here.
    let three_hours = 3 * 3_600_000;
    assert_eq!(
        doubtful(&|edit, there| {
            (edit.ahead, there.ahead) = (Some(three_hours), Some(three_hours));
            there.changed_at = Some(at(180 - 60));
        }),
        Some(true)
    );
    // An app that dates a file into next year changed it now at the latest.
    assert_eq!(
        doubtful(&|_, there| there.changed_at = Some(at(99_999))),
        Some(false)
    );
}

#[tokio::test]
async fn the_later_file_stands_as_a_whole_when_that_was_chosen() {
    let theirs = BASE.replace("long", "short");
    let there = There::new(&theirs, -60);
    let done = sent(&there, &edit(&tuesday(), -5), BothChanged::Latest).await;
    assert_eq!(
        (there.says(), done.lost),
        (tuesday(), vec![(Side::There, file(&theirs))])
    );

    let there = There::new(&theirs, -5);
    let done = sent(&there, &edit(&tuesday(), -60), BothChanged::Latest).await;
    assert_eq!(
        (there.says(), done.lost),
        (theirs, vec![(Side::Here, file(&tuesday()))])
    );
    assert!(!done.saved.changed);
}

#[tokio::test]
async fn keeping_both_leaves_the_document_alone() {
    let there = There::new(&at_ten(), -60);
    let done = sent(&there, &edit(&tuesday(), -5), BothChanged::Apart).await;
    assert!(done.apart && !done.saved.changed);
    assert_eq!(there.says(), at_ten());
}

#[tokio::test]
async fn the_person_is_asked_and_the_answer_counts_for_what_was_asked() {
    let there = There::new(&at_ten(), -60);
    let edit = edit(&tuesday(), -5);
    let ask = |chosen: Option<Chosen>| {
        let (there, edit) = (&there, &edit);
        async move {
            let out = deliver(there, &None_, edit, BothChanged::Ask, chosen.as_ref()).await;
            out.unwrap().unwrap()
        }
    };
    let Outcome::Ask(clashes) = ask(None).await else {
        panic!()
    };
    assert_eq!(there.says(), at_ten());
    assert!(clashes[0].here.contains("Tuesday") && clashes[0].there.contains("ten"));
    let chosen = Chosen {
        clashes,
        sides: vec![Side::Here],
    };
    *there.text.lock().unwrap() = at_ten().replace("ten", "eleven");
    assert!(matches!(ask(Some(chosen.clone())).await, Outcome::Ask(_)));
    *there.text.lock().unwrap() = at_ten();
    let Outcome::Sent(done) = ask(Some(chosen)).await else {
        panic!()
    };
    assert_eq!((there.says(), done.lost[0].0), (tuesday(), Side::There));
}

#[tokio::test]
async fn one_that_arrived_although_no_answer_did_isnt_written_twice() {
    let mine = format!("{}\nAnd the keys", tuesday());
    let there = There::new(&mine, -1);
    let done = sent(&there, &edit(&mine, -5), BothChanged::Join).await;
    assert!(!done.saved.changed && done.lost.is_empty() && done.clashes.is_empty());
}

#[tokio::test]
async fn a_change_while_pm_writes_is_met_again() {
    let there = There::new(BASE, -300);
    // Before the first save, and before the second.
    let (one, two) = (
        "News\nThe plan for spring\nWe meet on Monday at nine\nBring the long list",
        "More news\nThe plan for spring\nWe meet on Monday at nine\nBring the long list",
    );
    *there.meanwhile.lock().unwrap() = vec![two, one];
    sent(&there, &edit(&tuesday(), -5), BothChanged::Join).await;
    assert_eq!(there.says(), format!("More news\n{}", tuesday()));
}

#[tokio::test]
async fn an_edit_that_changed_nothing_writes_nothing_over() {
    for rule in [
        BothChanged::Join,
        BothChanged::Latest,
        BothChanged::Apart,
        BothChanged::Ask,
    ] {
        let there = There::new(&at_ten(), -60);
        let done = sent(&there, &edit(BASE, -5), rule).await;
        assert!(!done.saved.changed && !done.apart && done.lost.is_empty());
    }
}
