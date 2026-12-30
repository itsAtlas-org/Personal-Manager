// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Rules at a provider that is a list.

use super::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

const OFFLINE: MailError = MailError::Offline;

/// A provider's rules, what goes wrong there, and what happened, in order.
#[derive(Default, Clone)]
struct There {
    rules: Rc<RefCell<Vec<String>>>,
    no_make: bool,
    no_drop: bool,
    log: Rc<RefCell<Vec<String>>>,
}

impl Keeper for There {
    async fn make(&mut self, spec: &Spec) -> Answer<String> {
        if self.no_make {
            return Err(OFFLINE);
        }
        self.log.borrow_mut().push(format!("made {}", spec.name));
        self.rules.borrow_mut().push(spec.name.clone());
        Ok(spec.name.clone())
    }
    async fn drop(&mut self, id: &str) -> Answer<()> {
        if self.no_drop {
            return Err(OFFLINE);
        }
        self.log.borrow_mut().push(format!("deleted {id}"));
        self.rules.borrow_mut().retain(|r| r != id);
        Ok(())
    }
}

#[derive(Default)]
struct Row {
    there: RefCell<Option<String>>,
    says: RefCell<String>,
    full: Cell<bool>,
    log: Rc<RefCell<Vec<String>>>,
}

impl Book for Row {
    fn keep(&self, there: Option<&str>) -> Result<i64> {
        if self.full.get() {
            return Err(Error::Other("full".into()));
        }
        self.log
            .borrow_mut()
            .push(format!("kept {}", there.unwrap_or("none")));
        *self.there.borrow_mut() = there.map(str::to_string);
        Ok(1)
    }
    fn say(&self, _: i64, trouble: &str) -> Result<()> {
        *self.says.borrow_mut() = trouble.to_string();
        Ok(())
    }
}

fn named(name: &str) -> Spec {
    Spec {
        when: When::default(),
        folder: None,
        read: true,
        name: name.into(),
    }
}

/// A provider with the rule `old`, and PM's row for it.
fn begin() -> (There, Row) {
    let there = There::default();
    there.rules.borrow_mut().push("old".into());
    let row = Row {
        there: RefCell::new(Some("old".into())),
        log: there.log.clone(),
        ..Row::default()
    };
    (there, row)
}

async fn change(there: &There, row: &Row) -> Result<i64> {
    let (mut old, mut new) = (there.clone(), there.clone());
    settle(
        row,
        Some((&mut old, "old")),
        Some((&mut new, &named("new"))),
    )
    .await
}

#[tokio::test]
async fn the_old_rule_goes_only_when_the_new_one_is_there_and_kept() {
    let (there, row) = begin();
    change(&there, &row).await.unwrap();
    assert_eq!(*there.log.borrow(), ["made new", "kept new", "deleted old"]);
    assert_eq!(*there.rules.borrow(), ["new"]);
}

#[tokio::test]
async fn a_new_rule_that_is_refused_leaves_the_old_one() {
    let (mut there, row) = begin();
    there.no_make = true;
    assert!(change(&there, &row).await.is_err());
    assert_eq!(*there.rules.borrow(), ["old"]);
    assert_eq!(row.there.borrow().as_deref(), Some("old"));
}

#[tokio::test]
async fn a_rule_pm_cannot_keep_does_not_stay_at_the_provider() {
    let (there, row) = begin();
    row.full.set(true);
    assert!(change(&there, &row).await.is_err());
    assert_eq!(*there.rules.borrow(), ["old"]);
}

#[tokio::test]
async fn an_old_rule_that_will_not_go_is_said() {
    let (mut there, row) = begin();
    there.no_drop = true;
    change(&there, &row).await.unwrap();
    assert_eq!(*there.rules.borrow(), ["old", "new"]);
    assert_eq!(row.there.borrow().as_deref(), Some("new"));
    assert_eq!(*row.says.borrow(), STILL_THERE);
}

/// Switched off, deleted, or moved to PM: PM keeps the id until the rule is gone there.
#[tokio::test]
async fn pm_forgets_a_rule_only_once_it_is_gone_there() {
    let (mut there, row) = begin();
    there.no_drop = true;
    let none: Option<(&mut There, &Spec)> = None;
    assert!(settle(&row, Some((&mut there.clone(), "old")), none)
        .await
        .is_err());
    assert_eq!(row.there.borrow().as_deref(), Some("old"));
    there.no_drop = false;
    let none: Option<(&mut There, &Spec)> = None;
    settle(&row, Some((&mut there.clone(), "old")), none)
        .await
        .unwrap();
    assert!(there.rules.borrow().is_empty() && row.there.borrow().is_none());
}

fn draft(when: When, tag: Option<i64>) -> RuleDraft {
    RuleDraft {
        source_id: "gmail:ann@example.org".into(),
        when,
        does: store::Does {
            folder: Some(2),
            read: true,
            tag,
        },
        at_provider: true,
        ..RuleDraft::default()
    }
}

#[test]
fn what_a_provider_cannot_do_runs_in_pm() {
    let shop = When {
        from: vec!["shop".into()],
        ..When::default()
    };
    let letters = When {
        newsletters: true,
        ..When::default()
    };
    let can = |provider, d: &RuleDraft| only_in_pm(provider, d).is_none();
    for provider in [Provider::Gmail, Provider::Outlook] {
        assert!(can(provider, &draft(shop.clone(), None)));
        assert!(!can(provider, &draft(shop.clone(), Some(1))), "a tag");
    }
    assert!(!can(Provider::Icloud, &draft(shop, None)));
    assert!(!can(Provider::Gmail, &draft(letters.clone(), None)));
    assert!(can(Provider::Outlook, &draft(letters, None)));
}

#[test]
fn a_provider_gets_the_folders_own_id_and_a_name_to_know_the_rule_by() {
    let dir = tempfile::tempdir().unwrap();
    let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), key).unwrap();
    store::link_gmail(&conn, "ann@example.org", false, false).unwrap();
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) VALUES \
             (1, 'gmail:ann@example.org', '', 'All mail', 'all'), \
             (2, 'gmail:ann@example.org', 'Label_7', 'Boat', 'other'), \
             (3, 'gmail:ann@example.org', 'TRASH', 'Bin', 'trash');",
    )
    .unwrap();
    let account = store::account(&conn, "gmail:ann@example.org")
        .unwrap()
        .unwrap();
    let mut rule = draft(
        When {
            from: vec!["pier 4".into()],
            subject: vec!["berth".into()],
            ..When::default()
        },
        None,
    );
    let told = spec(&conn, &account, &rule).unwrap();
    assert_eq!(told.folder.as_deref(), Some("Label_7"));
    assert_eq!(told.name, "PM: pier 4, berth");
    rule.does.folder = Some(1);
    assert_eq!(
        spec(&conn, &account, &rule).unwrap().folder.as_deref(),
        Some("")
    );
    rule.does.folder = Some(3);
    assert!(spec(&conn, &account, &rule).is_err(), "not to the bin");
    // Not before the person allowed it.
    assert!(account_that_may(&conn, "gmail:ann@example.org").is_err());
    store::let_rules(&conn, "gmail:ann@example.org", true).unwrap();
    assert!(account_that_may(&conn, "gmail:ann@example.org").is_ok());
}
