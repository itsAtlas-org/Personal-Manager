// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A deleted label put back: what becomes of its iCloud list, before the delete has gone, while it is out
//! and after. (Google's half is with its other label tests, in `write_tests.rs`.) Every person and list is
//! invented.

use super::*;
use crate::contacts_sync::label_undo::{self, DeletedLabel, LabelShelf};

impl Env {
    /// Delete a label as the page does.
    fn drop_label(&self, name: &str) -> DeletedLabel {
        let label = self.label(name);
        let mut was = None;
        self.tx(|tx| was = label_undo::delete(tx, label).unwrap());
        was.expect("it was there")
    }

    fn undo(&self, was: &DeletedLabel) {
        undo(&self.store, was);
    }
}

fn undo(store: &TestStore, was: &DeletedLabel) {
    in_tx(store, |tx| label_undo::undo(tx, was).unwrap());
}

fn club(who: &[&str]) -> Vec<(String, Vec<String>)> {
    vec![(
        "Book Club".to_string(),
        who.iter().map(|w| w.to_string()).collect(),
    )]
}

/// Undone before the delete goes, or after Apple turned it away, the list is the label's again and nothing
/// was ever sent: somebody PM doesn't know and somebody switched off for the account are still on it.
#[tokio::test]
async fn undone_before_the_delete_goes_the_list_is_as_it_was() {
    for turned_away in [false, true] {
        let (env, apple) = clubs().await;
        let cy = env.who("cy");
        env.put_on("Book Club", &[cy]);
        env.settled(&apple).await;
        env.tx(|tx| answers::switch_person(tx, cy, ACCOUNT, false, false).unwrap());
        apple.sent();
        let (card, version) = (apple.text("book"), apple.version("book"));
        let label = env.label("Book Club");

        let was = env.drop_label("Book Club");
        assert_eq!((env.labels().len(), env.owed_ops()), (0, 1));
        if turned_away {
            apple.fates(&[Fate::Refused(403)]);
            env.pass(&apple).await;
            assert_eq!(apple.sent(), [Req::Delete(path_of("book"))]);
        }
        env.undo(&was);
        assert_eq!((env.label("Book Club"), env.owed_ops()), (label, 0));
        assert_eq!(env.waiting(), Waiting::default(), "nobody waits to be sent");
        env.settled(&apple).await;
        env.pass_full(&apple).await;
        assert_eq!(apple.sent(), []);
        assert_eq!((apple.text("book"), apple.version("book")), (card, version));
        for who in ["Ramit Example", "Dee Example", "Cy Example"] {
            assert_eq!(env.labels_of(who), ["Book Club"]);
        }
        assert!(env.questions().is_empty());
        apple.quiet(&env).await;
    }
}

/// What PM still had to say of the list when its label went is still to be said, and what a phone did to
/// it meanwhile is still to be read.
#[tokio::test]
async fn an_undone_delete_loses_no_edit_of_either_side() {
    let (env, apple) = clubs().await;
    env.take_off("Book Club", &[env.who("dee")]);
    env.rename("Book Club", "Readers");
    let was = env.drop_label("Readers");
    env.undo(&was);
    env.pass(&apple).await;
    assert_eq!(puts(&apple.sent(), &path_of("book")), 1);
    let there = [STRANGER, RAMIT].map(str::to_string);
    assert_eq!(apple.lists().remove(0).0, "Readers");
    assert!(there
        .iter()
        .all(|uid| apple.text("book").contains(&member(uid))));
    assert!(!apple.text("book").contains(&member(DEE)));
    env.settled(&apple).await;
    assert!(env.labels_of("Dee Example").is_empty());

    let (env, apple) = clubs().await;
    let was = env.drop_label("Book Club");
    apple.on_list("book", CY, true);
    apple.on_list("book", DEE, false);
    // This pass reads the change, and asks: there is no label for it to be a change of.
    env.pass(&apple).await;
    assert!(env.list_asked().is_some());
    env.undo(&was);
    assert_eq!(env.list_asked(), None, "there is nothing left to answer");
    env.settled(&apple).await;
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(env.labels_of("Dee Example").is_empty());
    assert_eq!((apple.sent(), env.questions().len()), (vec![], 0));
    apple.quiet(&env).await;
}

/// Once the delete has gone, the label is given a new list, of the people PM has in iCloud; nobody is asked
/// about the one PM deleted itself. Whether Undo comes after, while the request is out, or before its lost
/// answer is known makes no difference. One that never arrived leaves the list as it was.
#[tokio::test]
async fn undone_once_the_delete_is_out_the_label_has_a_list_either_way() {
    // What became of the request, and whether Undo came while it was out.
    for (fate, while_out) in [
        (None, false),
        (None, true),
        (Some(Fate::Lost), false),
        (Some(Fate::Lost), true),
        (Some(Fate::Dropped), false),
        (Some(Fate::Dropped), true),
        (Some(Fate::Refused(403)), true),
        (Some(Fate::Refused(412)), true),
    ] {
        let (env, apple) = clubs().await;
        let was = Arc::new(env.drop_label("Book Club"));
        apple.fates(&Vec::from_iter(fate));
        let (store, held) = (env.store.clone(), was.clone());
        apple.once("DELETE", 1, move |b| {
            if while_out {
                undo(&store, &held);
            }
            if matches!(fate, Some(Fate::Lost | Fate::Dropped)) {
                b.silent = vec!["book.vcf".into()];
            }
        });
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
        if !while_out {
            env.undo(&was);
        }
        env.settled(&apple).await;
        env.pass_full(&apple).await;
        let deletes = apple.sent();
        let deletes = deletes.iter().filter(|r| matches!(r, Req::Delete(_)));
        assert_eq!(deletes.count(), 1, "{fate:?} {while_out}");
        let stands = matches!(fate, Some(Fate::Dropped | Fate::Refused(_)));
        assert_eq!(apple.has("book"), stands, "{fate:?} {while_out}");
        let mut there = vec![DEE, RAMIT];
        there.extend(stands.then_some(STRANGER));
        there.sort_unstable();
        let mut lists = apple.lists();
        lists[0].1.sort();
        assert_eq!(lists, club(&there), "{fate:?} {while_out}");
        assert_eq!(env.labels(), ["Book Club"]);
        assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
        assert!(env.questions().is_empty(), "{fate:?} {while_out}");
        assert_eq!(env.owed_ops(), 0);
        apple.quiet(&env).await;
    }
}

/// An account whose lists are left alone is owed no delete, and has its link back; a label kept in PM only
/// is still kept in PM only, and is given no list.
#[tokio::test]
async fn an_undone_delete_keeps_the_links_nothing_was_owed_for() {
    let (env, apple) = clubs().await;
    env.keep_lists(ListsMode::Off);
    let was = env.drop_label("Book Club");
    assert_eq!(env.owed_ops(), 0);
    env.undo(&was);
    assert_eq!(env.list_of("Book Club"), path_of("book"));
    env.keep_lists(ListsMode::Keep);
    env.settled(&apple).await;
    assert_eq!((apple.sent(), env.labels().len()), (vec![], 1));

    let (env, apple) = clubs().await;
    apple.remove("book");
    env.settled(&apple).await;
    let label = env.label("Book Club");
    let answer = answers::LabelDeletedAnswer::KeepInPmOnly;
    env.tx(|tx| answers::answer_label_deleted(tx, ACCOUNT, label, answer).unwrap());
    let was = env.drop_label("Book Club");
    env.undo(&was);
    env.settled(&apple).await;
    assert_eq!((apple.sent(), apple.lists().len()), (vec![], 0));
    assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
}

/// The delete is called off for an account with nobody of PM's in it too: its list may hold others. One
/// that was forgotten meanwhile gets nothing back.
#[tokio::test]
async fn an_undone_delete_is_called_off_where_nobody_is_linked() {
    let (env, _apple) = clubs().await;
    let was = env.drop_label("Book Club");
    env.tx(|tx| assert!(tx.execute("DELETE FROM person_sources", []).unwrap() > 0));
    env.undo(&was);
    assert_eq!(env.owed_ops(), 0);
    assert_eq!(env.list_of("Book Club"), path_of("book"));

    let was = env.drop_label("Book Club");
    env.tx(|tx| outbox::drop_account_ops(tx, ACCOUNT).unwrap());
    env.undo(&was);
    let links = "SELECT COUNT(*) FROM label_sources WHERE external_id = ?1";
    env.tx(|tx| {
        let held: i64 = tx
            .query_row(links, [path_of("book")], |r| r.get(0))
            .unwrap();
        assert_eq!(held, 0);
    });
}

/// A label made anew under the name before Undo is pressed is the one it becomes, list and all.
#[tokio::test]
async fn undo_finds_a_label_made_anew_under_the_name() {
    let (env, apple) = clubs().await;
    let was = env.drop_label("Book Club");
    env.put_on("book club", &[env.who("cy")]);
    env.undo(&was);
    env.settled(&apple).await;
    assert_eq!(env.labels(), ["book club"]);
    assert_eq!(env.list_of("book club"), path_of("book"));
    assert_eq!(apple.lists().len(), 1);
    for uid in [RAMIT, DEE, CY, STRANGER] {
        assert!(apple.text("book").contains(&member(uid)));
    }
    assert_eq!(env.labels_of("Dee Example"), ["book club"]);
}

/// A token is good once, and only in the store the label was deleted from.
#[tokio::test]
async fn an_undo_is_offered_once_and_for_its_own_store() {
    let (env, _apple) = clubs().await;
    let mut shelf = LabelShelf::default();
    let token = shelf.put(1, env.drop_label("Book Club")).unwrap();
    assert!(shelf.take(&token, 2).is_err(), "another store");
    assert!(shelf.take(&token, 1).is_ok());
    assert!(shelf.take(&token, 1).is_err(), "taken");
    let gone = env.label("Tea");
    env.delete("Tea");
    env.tx(|tx| assert!(label_undo::delete(tx, gone).unwrap().is_none()));
}

#[tokio::test]
async fn a_deleted_labels_group_is_held_only_while_its_undo_is_offered() {
    let (env, _apple) = clubs().await;
    let mut shelf = LabelShelf::default();
    shelf.put(1, env.drop_label("Book Club")).unwrap();
    let offered = std::time::Duration::from_secs(15);
    let now = std::time::Instant::now();
    assert!(!shelf.held_groups(1, now, offered).is_empty());
    assert!(
        shelf.held_groups(2, now, offered).is_empty(),
        "another store"
    );
    assert!(shelf.held_groups(1, now + offered, offered).is_empty());
}
