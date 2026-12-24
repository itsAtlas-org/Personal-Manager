// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Labels under labels, on two accounts at once: a label's group at Google and its list at Apple are called by
//! its whole path, so a change of one label is a rename of every group and list below it, on either side, and
//! a group's name says where its label goes. (What a change makes of the labels in PM alone is in
//! `people/labels_tests.rs`.) Every person is invented.

use super::*;
use crate::contacts_sync::groups::GroupEntry;
use crate::contacts_sync::label_undo;
use crate::people::outbox::label_ops;

const UNI: [&str; 3] = ["Friends", "Friends/Uni", "Friends/Uni/Film"];

/// Dee on three labels, each under the one before.
async fn friends() -> Two {
    let two = both().await;
    for name in UNI {
        two.env.put_on(name, &[two.dee()]);
    }
    two.quiet().await;
    two.all_called(&UNI);
    two
}

impl Two {
    /// The labels in PM: "name", or "parent > own name".
    fn tree(&self) -> Vec<String> {
        let labels = self.env.store.read(|c| people::list_labels(c).unwrap());
        let shown = labels.iter().map(|l| match l.parent_id {
            Some(up) => {
                let up = &labels.iter().find(|p| p.id == up).unwrap().name;
                let whole = format!("{up}/{}", l.short);
                assert_eq!(l.name, whole, "a sublabel's name is its whole path");
                format!("{up} > {}", l.short)
            }
            None => l.name.clone(),
        });
        shown.collect()
    }

    fn at_google(&self) -> Vec<String> {
        let mut names: Vec<String> = self.google.with(|w| {
            let live = w.groups.iter().filter(|g| !g.deleted);
            live.map(|g| g.name.clone()).collect()
        });
        names.sort();
        names
    }

    fn at_apple(&self) -> Vec<String> {
        self.apple
            .lists()
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    }

    /// All three sides have these, and Dee is on every one of them.
    fn all_called(&self, want: &[&str]) {
        assert_eq!(self.env.labels(), want, "in PM");
        assert_eq!((self.at_google(), self.at_apple()), (own(want), own(want)));
        assert_eq!(self.env.labels_of("Dee Example"), want);
        for name in want {
            let there = self.google.members(name).unwrap();
            assert!(there.contains(&DEE_THERE), "{name} at Google");
        }
        let lists = self.apple.lists().into_iter();
        for (name, who) in lists {
            assert!(who.contains(&DEE.to_string()), "{name} at Apple");
        }
    }

    /// Someone gives a list another name in one of the two accounts.
    fn rename_at(&self, google: bool, was: &str, name: &str) {
        if google {
            let group = self.google_group(was);
            self.google.with(|w| w.put_group(&group, name));
            return;
        }
        self.apple.with(|b| {
            let mut cards = b.cards.iter();
            let (path, card) = cards
                .find(|(path, c)| {
                    card_map::read_group(path, None, &c.data).is_some_and(|l| l.name == was)
                })
                .unwrap_or_else(|| panic!("no list {was}"));
            let new = card
                .data
                .replace(&format!("\r\nN:{was};"), &format!("\r\nN:{name};"))
                .replace(&format!("\r\nFN:{was}\r\n"), &format!("\r\nFN:{name}\r\n"));
            let path = path.clone();
            b.set(&path, &new);
        });
    }

    /// Somebody makes a list there. `at`: what it is known by, which says where in a listing it comes.
    fn make_at(&self, google: bool, at: &str, name: &str) {
        if google {
            self.google.with(|w| w.put_group(at, name));
        } else {
            self.apple.put(at, &list(at, name, &["stranger"]));
        }
    }

    /// How many lists PM has renamed at Google, and at Apple, since this was last asked; and it did
    /// nothing else there.
    fn renames(&self) -> (usize, usize) {
        let google = self.google.writes();
        assert!(google.iter().all(|w| w.starts_with("PUT contactGroups/")));
        let apple = self.apple.sent();
        assert!(apple.iter().all(|r| matches!(r, Req::Put(_, Some(_)))));
        (google.len(), apple.len())
    }

    fn go_under(&self, name: &str, parent: Option<&str>) {
        let (label, up) = (
            self.env.label_id(name),
            parent.map(|p| self.env.label_id(p)),
        );
        let moved = |c: &Connection| people::labels::move_label(c, label, up);
        self.env.store.read(moved).unwrap();
    }

    fn undo_delete(&self, was: &label_undo::DeletedLabel) {
        self.env.tx(|tx| label_undo::undo(tx, was).unwrap());
    }

    fn delete_for_undo(&self, name: &str) -> label_undo::DeletedLabel {
        let label = self.env.label_id(name);
        let mut was = None;
        self.env
            .tx(|tx| was = label_undo::delete(tx, label).unwrap());
        was.unwrap()
    }
}

impl Env {
    fn label_id(&self, name: &str) -> i64 {
        let key = fold_key(name);
        let label = self.store.read(|c| groups::label_by_key(c, &key).unwrap());
        label.unwrap_or_else(|| panic!("no label {name}"))
    }
}

fn own(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

// --- changed in PM -----------------------------------------------------------------------------------------

/// Renamed, put under another or moved out in PM, a label and each one below it is renamed once in each
/// account, and nobody is on or off anything.
#[tokio::test]
async fn a_change_in_pm_renames_each_list_once_in_each_account() {
    let two = friends().await;
    two.env.put_on("Work", &[two.dee()]);
    two.quiet().await;
    two.renames();

    two.env.rename("Friends", "Mates");
    two.settled().await;
    assert_eq!(two.renames(), (3, 3));
    two.all_called(&["Mates", "Mates/Uni", "Mates/Uni/Film", "Work"]);

    two.go_under("Mates/Uni", Some("Work"));
    two.settled().await;
    assert_eq!(two.renames(), (2, 2));
    two.all_called(&["Mates", "Work", "Work/Uni", "Work/Uni/Film"]);

    two.go_under("Work/Uni/Film", None);
    // Twice before anything is sent is still once there.
    two.env.rename("Film", "Cinema");
    two.settled().await;
    assert_eq!(two.renames(), (1, 1));
    two.all_called(&["Cinema", "Mates", "Work", "Work/Uni"]);
    two.quiet().await;
}

/// A label deleted in PM goes from both, and those under it are renamed there. Undone before anything is sent,
/// nothing is; undone after, all is as it was, on a new list for the one that went.
#[tokio::test]
async fn a_deleted_label_and_its_undo_reach_both_accounts() {
    let two = friends().await;
    let was = two.delete_for_undo("Friends/Uni");
    assert_eq!(two.tree(), ["Friends", "Friends > Film"]);
    two.undo_delete(&was);
    two.settled().await;
    let deleted = |r: &Req| matches!(r, Req::Delete(_));
    assert!(!two.apple.sent().iter().any(deleted));
    assert!(two.google.writes().iter().all(|w| !w.starts_with("DELETE")));
    two.all_called(&UNI);

    let was = two.delete_for_undo("Friends/Uni");
    two.settled().await;
    two.all_called(&["Friends", "Friends/Film"]);
    // Its parent has another name by now, and so has it once it is back.
    two.env.rename("Friends", "Mates");
    two.undo_delete(&was);
    assert_eq!(two.tree(), ["Mates", "Mates > Uni", "Mates/Uni > Film"]);
    two.settled().await;
    two.all_called(&["Mates", "Mates/Uni", "Mates/Uni/Film"]);
    two.quiet().await;

    // Back before its delete was sent, but under another name: its own group is given that one.
    let groups = two.google_group("Mates/Uni");
    let was = two.delete_for_undo("Mates/Uni");
    two.env.rename("Mates", "Pals");
    two.undo_delete(&was);
    two.settled().await;
    two.all_called(&["Pals", "Pals/Uni", "Pals/Uni/Film"]);
    assert_eq!(two.google_group("Pals/Uni"), groups);
    two.quiet().await;
}

/// While PM isn't sending to an account, or it is paused, nothing is written there, whatever is read; and what
/// is owed goes once it is on again.
#[tokio::test]
async fn nothing_is_renamed_where_pm_is_not_sending() {
    for paused in [false, true] {
        for in_pm in [false, true] {
            let two = friends().await;
            two.renames();
            if in_pm {
                two.env.rename("Friends", "Mates");
            } else {
                two.rename_at(true, "Friends", "Mates");
                assert_eq!(two.google_pass().await.stop, None);
                two.google.writes();
                // (Read back as it was, for the sublabels to be owed again.)
                let film = two.google_group("Mates/Uni/Film");
                two.google.with(|w| w.put_group(&film, "Mates/Uni/Film"));
            }
            let there = two.at_google();
            let on = |on: bool| {
                let since = (!on).then(|| "2026-12-18T10:00:00Z".to_string());
                if paused {
                    let set = |c: &Connection| {
                        contacts_accounts::set_paused_for(c, GOOGLE, since).unwrap()
                    };
                    two.env.store.read(set);
                } else {
                    two.sending(GOOGLE, if on { Choice::On } else { Choice::Paused });
                }
            };
            on(false);
            two.env.rename("Mates/Uni", "College");
            for _ in 0..3 {
                let _ = two.google_pass().await;
                assert_eq!(two.env.pass(&two.apple).await.stop, None);
            }
            assert_eq!(two.google.writes(), [""; 0]);
            assert_eq!(two.at_google(), there);
            let now = ["Mates", "Mates/College", "Mates/College/Film"];
            assert_eq!(two.env.labels(), now);
            assert_eq!(two.at_apple(), now);
            on(true);
            two.settled().await;
            two.all_called(&now);
            two.quiet().await;
        }
    }
}

/// A list PM can't change keeps its name at Apple; the label has its new one in PM and at Google, and a change
/// made to that list on a phone doesn't bring the old name back.
#[tokio::test]
async fn a_list_pm_can_not_rename_holds_nothing_up() {
    let two = friends().await;
    let path = two.env.list_of("Friends/Uni");
    two.apple.with(|b| {
        let card = b.cards[&path].data.replace("VERSION:3.0", "VERSION:4.0");
        b.set(&path, &card);
    });
    two.settled().await;
    two.env.rename("Friends", "Mates");
    two.settled().await;
    let now = ["Mates", "Mates/Uni", "Mates/Uni/Film"];
    assert_eq!(two.env.labels(), now);
    assert_eq!(two.at_google(), now);
    assert_eq!(two.at_apple(), ["Friends/Uni", "Mates", "Mates/Uni/Film"]);
    assert_eq!(two.env.questions().len(), 1, "said once");
    two.apple.with(|b| {
        let more = "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:somebody\r\nEND:VCARD";
        let card = b.cards[&path].data.replace("END:VCARD", more);
        b.set(&path, &card);
    });
    two.settled().await;
    let tree = ["Mates", "Mates > Uni", "Mates/Uni > Film"];
    assert_eq!(two.tree(), tree);
    // Told how many of its lists there will be renamed, the user isn't told of that one (once PM has tried
    // it as it is now).
    two.settled().await;
    let change = people::labels::Change::Rename {
        name: "Pals".into(),
    };
    let label = two.env.label_id("Mates");
    let said = two
        .env
        .store
        .read(|c| people::labels::preview(c, label, &change, &[ACCOUNT.key()]).unwrap());
    let lists: Vec<_> = said
        .accounts
        .iter()
        .map(|a| (a.provider.as_str(), a.lists, a.sending))
        .collect();
    let want = [(PROVIDER_GOOGLE, 3, false), ("icloud", 2, true)];
    assert_eq!(lists, want);
}

// --- made there ----------------------------------------------------------------------------------------------

/// A list made on a phone, or a label at Google, by a path goes under the label it names, whichever of them is
/// read first. One read in an earlier pass than its parent is an ordinary label, and stays one.
#[tokio::test]
async fn a_new_list_goes_under_the_label_it_names() {
    for google in [true, false] {
        for at in [["a", "b", "c"], ["c", "b", "a"], ["b", "a", "c"]] {
            let two = both().await;
            for (at, name) in at.iter().zip(UNI) {
                two.make_at(google, at, name);
            }
            two.settled().await;
            let tree = ["Friends", "Friends > Uni", "Friends/Uni > Film"];
            assert_eq!(two.tree(), tree, "{at:?}");
        }
        let two = both().await;
        two.make_at(google, "a", "friends/Hiking");
        two.settled().await;
        two.make_at(google, "b", "Friends");
        two.settled().await;
        assert_eq!(two.tree(), ["Friends", "friends/Hiking"]);
        // Spelled as its parent is in PM; its list keeps the name somebody gave it.
        two.make_at(google, "c", "FRIENDS/Tea");
        two.settled().await;
        let tree = ["Friends", "friends/Hiking", "Friends > Tea"];
        assert_eq!(two.tree(), tree);
        let there = if google {
            two.at_google()
        } else {
            two.at_apple()
        };
        assert!(there.contains(&"FRIENDS/Tea".to_string()));
        two.settled().await;
        two.nothing_sent();
        // Not what a sync brings: nobody is put on the label above.
        if google {
            two.google.flip(DEE_THERE, "c");
            two.settled().await;
            assert_eq!(two.env.labels_of("Dee Example"), ["Friends/Tea"]);
        }
    }
}

/// Google's groups are read again in the middle of a pass when a contact names one PM doesn't know. A label
/// from the first reading goes under one from the second.
#[tokio::test]
async fn a_parent_read_later_in_the_same_pass_is_found() {
    let two = both().await;
    two.google.with(|w| w.put_group("h", "Friends/Hiking"));
    let act = || {
        two.google.with(|w| w.put_group("f", "Friends"));
        two.google.flip(DEE_THERE, "f");
    };
    let mut ctl = ctl(false);
    ctl.scope = Some(CONTACTS_SCOPE.to_string());
    // As the contacts are asked for, once the groups have been.
    let wire = two.google.wire_at(Some((1, &act)));
    let end = sync_google(&two.env.store, &wire, GOOGLE, &ctl).await;
    assert_eq!(end.stop, None);
    assert_eq!(two.tree(), ["Friends", "Friends > Hiking"]);

    // Given another name between the two readings, one that had found its parent comes out again.
    let two = both().await;
    two.google.with(|w| {
        w.put_group("f", "Friends");
        w.put_group("h", "Friends/Hiking");
    });
    let act = || {
        two.google.with(|w| {
            w.put_group("h", "Walks");
            w.put_group("t", "Tea");
        });
        two.google.flip(DEE_THERE, "t");
    };
    let wire = two.google.wire_at(Some((1, &act)));
    let end = sync_google(&two.env.store, &wire, GOOGLE, &ctl).await;
    assert_eq!(end.stop, None);
    assert_eq!(two.tree(), ["Friends", "Tea", "Walks"]);
}

/// A label that was in PM with a "/" in its name before is what the user made it, whatever is read.
#[tokio::test]
async fn a_label_from_before_is_never_put_under_another_by_a_sync() {
    let two = both().await;
    two.env.put_on("Friends/Hiking", &[two.dee()]);
    two.quiet().await;
    for google in [true, false] {
        two.make_at(google, "f", "Friends");
        two.settled().await;
        assert_eq!(two.tree(), ["Friends", "Friends/Hiking"]);
    }
    // Written another way there, it is the same label; given another name there, it goes where that says.
    two.rename_at(true, "Friends/Hiking", "Friends/HIKING");
    two.settled().await;
    assert_eq!(two.tree(), ["Friends", "Friends/HIKING"]);
    two.rename_at(true, "Friends/HIKING", "Friends/Walks");
    two.settled().await;
    assert_eq!(two.tree(), ["Friends", "Friends > Walks"]);
}

// --- renamed there -------------------------------------------------------------------------------------------

/// A label renamed in one account takes those below it along: they are renamed there, once each, and all of
/// them in the other; and then there is nothing left to say, in either. Another account of the same provider
/// hears of neither, as it hears of no rename that came from one of its kind.
#[tokio::test]
async fn a_parent_renamed_in_one_account_takes_its_sublabels_along_in_both() {
    for google in [true, false] {
        let two = friends().await;
        two.renames();
        let other = Acct {
            email: "second@example.org",
            ..if google { GOOGLE } else { ACCOUNT }
        };
        two.env.tx(|tx| {
            let sql = "INSERT INTO label_sources(label_id, provider, account, external_id) \
                       SELECT id, ?1, ?2, 'contactGroups/x' || id FROM contact_labels";
            tx.execute(sql, [other.provider, other.email]).unwrap();
        });
        two.rename_at(google, "Friends", "Mates");
        two.settled().await;
        let sent = if google { (2, 3) } else { (3, 2) };
        assert_eq!(two.renames(), sent, "Google {google}");
        two.all_called(&["Mates", "Mates/Uni", "Mates/Uni/Film"]);
        assert_eq!(two.tree(), ["Mates", "Mates > Uni", "Mates/Uni > Film"]);
        let owed = two.env.store.read(|c| label_ops(c, other).unwrap());
        assert!(owed.is_empty());
        two.quiet().await;
        // Only written another way, they are written so too.
        two.rename_at(google, "Mates", "MATES");
        two.settled().await;
        two.all_called(&["MATES", "MATES/Uni", "MATES/Uni/Film"]);
        two.quiet().await;
    }
}

/// A sublabel given another name there: still under its parent, under another, or a label of its own; and
/// the one below it follows it wherever it goes.
#[tokio::test]
async fn a_sublabel_renamed_there_goes_where_its_name_says() {
    for google in [true, false] {
        for (name, tree) in [
            (
                "Friends/College",
                [
                    "Friends",
                    "Friends > College",
                    "Friends/College > Film",
                    "Tea",
                ],
            ),
            (
                "Friends/New/Uni",
                [
                    "Friends",
                    "Friends > New/Uni",
                    "Friends/New/Uni > Film",
                    "Tea",
                ],
            ),
            ("Tea/Uni", ["Friends", "Tea", "Tea > Uni", "Tea/Uni > Film"]),
            ("Uni", ["Friends", "Tea", "Uni", "Uni > Film"]),
            (
                "Nobody/Uni",
                ["Friends", "Nobody/Uni", "Nobody/Uni > Film", "Tea"],
            ),
        ] {
            let two = friends().await;
            two.env.put_on("Tea", &[two.dee()]);
            two.quiet().await;
            two.rename_at(google, "Friends/Uni", name);
            two.settled().await;
            assert_eq!(two.tree(), tree, "{name}");
            let film = format!("{name}/Film");
            let mut all = ["Friends", "Tea", name, &film];
            all.sort_unstable();
            two.all_called(&all);
            two.quiet().await;
        }
    }
}

/// Written with another script's slash, or in other letters than its parent, a sublabel's name is no other name:
/// it stays where it is, and what it is called.
#[tokio::test]
async fn a_name_that_only_reads_the_same_moves_nothing() {
    for google in [true, false] {
        for name in ["Friends\u{ff0f}Uni", "FRIENDS/Uni"] {
            let two = friends().await;
            two.rename_at(google, "Friends/Uni", name);
            two.settled().await;
            let tree = ["Friends", "Friends > Uni", "Friends/Uni > Film"];
            assert_eq!(two.tree(), tree, "{name}, Google {google}");
            two.env.rename("Friends", "Mates");
            two.settled().await;
            two.all_called(&["Mates", "Mates/Uni", "Mates/Uni/Film"]);
        }
    }
}

/// A list deleted with no answer, and the label put back once the one above it has another name. Should the
/// list be there after all, it is that label's, and gets its name: not a label of its own beside it.
#[tokio::test]
async fn a_list_whose_delete_was_taken_back_is_its_labels_by_any_name() {
    for fate in [Fate::Lost, Fate::Dropped] {
        let two = friends().await;
        let path = two.env.list_of("Friends/Uni");
        let was = two.delete_for_undo("Friends/Uni");
        two.apple.fates(&[fate]);
        let silent = path.rsplit('/').next().unwrap().to_string();
        let gone = silent.clone();
        two.apple
            .once("DELETE", 1, move |b| b.silent = vec![gone.clone()]);
        two.env.pass(&two.apple).await;
        two.apple.with(|b| b.meanwhile = None);
        two.env.rename("Friends", "Mates");
        two.undo_delete(&was);
        // PM still can't read it: the label is given no list meanwhile, or it would have two.
        two.env.pass(&two.apple).await;
        two.apple.with(|b| b.silent = Vec::new());
        two.settled().await;
        two.all_called(&["Mates", "Mates/Uni", "Mates/Uni/Film"]);
        assert_eq!(two.tree(), ["Mates", "Mates > Uni", "Mates/Uni > Film"]);
        let same = two.env.list_of("Mates/Uni") == path;
        assert_eq!(same, matches!(fate, Fate::Dropped));
        two.quiet().await;
    }
}

/// Google's labels renamed there one by one, a parent and those below it, and read in any order: each is what
/// it was named, nothing more is owed to Google, and Apple is owed each once.
#[tokio::test]
async fn labels_renamed_there_one_by_one_are_read_in_any_order() {
    let two = friends().await;
    two.env.put_on("Tea", &[two.dee()]);
    two.quiet().await;
    let ids = UNI.map(|name| format!("contactGroups/{}", two.google_group(name)));
    let orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    let cases = [
        (
            ["Mates", "Mates/Uni", "Mates/Uni/Film"],
            ["Mates", "Mates > Uni", "Mates/Uni > Film", "Tea"],
            0,
        ),
        // The last kept its name there, and follows the one it is under.
        (
            ["Mates", "Tea/College", "Friends/Uni/Film"],
            ["Mates", "Tea", "Tea > College", "Tea/College > Film"],
            1,
        ),
        (
            ["Mates", "Friends/Uni", "Mates/Film"],
            ["Mates", "Mates > Film", "Mates > Uni", "Tea"],
            1,
        ),
        // Only written another way there, it is still under the one it was under.
        (
            ["Mates", "Friends/UNI", "Friends/Uni/Film"],
            ["Mates", "Mates > UNI", "Mates/UNI > Film", "Tea"],
            2,
        ),
    ];
    for (names, tree, owed) in cases {
        for order in orders {
            two.env.store.read(|c| {
                // Never committed, so each order starts from the same labels.
                let tx = c.unchecked_transaction().unwrap();
                let entries = order.map(|i| GroupEntry {
                    resource_name: ids[i].clone(),
                    name: names[i].into(),
                    etag: Some("another".into()),
                    user_group: true,
                    deleted: false,
                });
                let mut arrived = HashSet::new();
                groups::apply_groups(&tx, GOOGLE, &entries, true, &mut arrived).unwrap();
                let labels = people::list_labels(&tx).unwrap();
                let shown: Vec<String> = labels
                    .iter()
                    .map(|l| match l.parent_id {
                        Some(up) => {
                            let up = labels.iter().find(|p| p.id == up).unwrap();
                            format!("{} > {}", up.name, l.short)
                        }
                        None => l.name.clone(),
                    })
                    .collect();
                assert_eq!(shown, tree, "{names:?} {order:?}");
                let ops = |acct| label_ops(&tx, acct).unwrap().len();
                assert_eq!(
                    (ops(GOOGLE), ops(ACCOUNT)),
                    (owed, 3),
                    "{names:?} {order:?}"
                );
            });
        }
    }
}

/// A sublabel that would take the name of a label there is already when its parent is renamed in an account can't
/// follow: it stays what it is called, with those below it, and the other is left alone.
#[tokio::test]
async fn a_sublabel_that_can_not_follow_its_parent_stays() {
    let two = friends().await;
    two.env.put_on("Mates/Uni", &[two.dee()]);
    two.quiet().await;
    two.renames();
    two.rename_at(true, "Friends", "Mates");
    two.settled().await;
    let tree = ["Friends/Uni", "Friends/Uni > Film", "Mates", "Mates/Uni"];
    assert_eq!(two.tree(), tree);
    assert_eq!(two.renames(), (0, 1));
    two.all_called(&["Friends/Uni", "Friends/Uni/Film", "Mates", "Mates/Uni"]);
    two.quiet().await;
}

// --- merged, or deleted there ----------------------------------------------------------------------------------

/// Two labels merged because Google gave one the other's name: those under the one that goes are under the one
/// that stays. If that one was itself under the one that goes, it keeps the name the user was asked about.
#[tokio::test]
async fn the_labels_under_a_merged_one_go_under_the_other() {
    for (kept, tree) in [
        ("Tea", ["Tea", "Tea > Uni", "Tea/Uni > Film"]),
        (
            "Friends/Ann",
            ["Friends/Ann", "Friends/Ann > Uni", "Friends/Ann/Uni > Film"],
        ),
    ] {
        let two = friends().await;
        two.apple
            .put("ann", &person("ann-1", "Ann", "ann@example.org"));
        two.settled().await;
        // Nobody at Google is on it, so it is no label there.
        two.env.put_on(kept, &[two.env.who("ann")]);
        two.quiet().await;
        two.rename_at(true, "Friends", kept);
        two.settled().await;
        let label = two.env.label_id("Friends");
        let merge = answers::CollisionAnswer::MergeThem;
        two.env
            .tx(|tx| answers::answer_label_collision(tx, GOOGLE, label, merge).unwrap());
        assert_eq!(two.tree(), tree);
        two.settled().await;
        let all = [
            kept.to_string(),
            format!("{kept}/Uni"),
            format!("{kept}/Uni/Film"),
        ];
        two.all_called(&all.each_ref().map(|n| n.as_str()));
        two.quiet().await;
    }
}

/// A label deleted at Google, and then in PM when asked: those under it go up, there too.
#[tokio::test]
async fn a_label_deleted_there_and_here_moves_those_under_it_up() {
    let two = both().await;
    two.env.tx(|tx| {
        crate::contacts_sync::choices::set_lists(tx, ACCOUNT, ListsMode::Off, false).unwrap();
    });
    for name in UNI {
        two.env.put_on(name, &[two.dee()]);
    }
    two.settled().await;
    let group = two.google_group("Friends");
    two.google.with(|w| w.drop_group(&group));
    two.settled().await;
    let label = two.env.label_id("Friends");
    let answer = answers::LabelDeletedAnswer::DeleteInPm;
    two.env
        .tx(|tx| answers::answer_label_deleted(tx, GOOGLE, label, answer).unwrap());
    assert_eq!(two.tree(), ["Uni", "Uni > Film"]);
    two.settled().await;
    assert_eq!(two.at_google(), ["Uni", "Uni/Film"]);
    assert_eq!(two.env.labels_of("Dee Example"), ["Uni", "Uni/Film"]);
}

// --- a story ---------------------------------------------------------------------------------------------------

/// Labels made, renamed, moved, deleted and put back on any of the three sides, at random, while passes are cut
/// off and either account's sending is switched. Every label's own name is one nothing else ever had.
struct Story {
    seed: u64,
    r: Rng,
    two: Two,
    said: usize,
    /// Whether Dee was last put on each label or taken off it, by the label's id.
    on: BTreeMap<i64, bool>,
    /// The labels a pass has made this chapter, and nobody has put her on or off since.
    came: HashSet<i64>,
    undo: Option<label_undo::DeletedLabel>,
}

/// Whether someone is on each label, by its id.
fn on_what(c: &Connection, person: i64) -> BTreeMap<i64, bool> {
    let sql = "SELECT l.id, EXISTS(SELECT 1 FROM person_labels WHERE label_id = l.id \
                 AND person_id = ?1) FROM contact_labels l";
    let mut stmt = c.prepare(sql).unwrap();
    let rows = stmt.query_map([person], |r| Ok((r.get(0)?, r.get(1)?)));
    rows.unwrap().map(|r| r.unwrap()).collect()
}

impl Story {
    fn new_name(&mut self) -> String {
        self.said += 1;
        format!("S{}", self.said)
    }

    fn pick(&mut self, from: Vec<String>) -> Option<String> {
        (!from.is_empty()).then(|| from[self.r.below(from.len())].clone())
    }

    /// A path for a list there: a name of its own (`own`, or a new one), at the top or under one that is there.
    fn a_path(&mut self, there: &[String], own: Option<&str>) -> String {
        let own = match own.filter(|_| self.r.below(2) == 0) {
            Some(own) => own.to_string(),
            None => self.new_name(),
        };
        match self.r.below(3) {
            0 => own,
            _ => match self.pick(there.to_vec()) {
                Some(up) => format!("{up}/{own}"),
                None => own,
            },
        }
    }

    /// Who is on what is only ever changed in PM here: note how it stands.
    fn note(&mut self) {
        let dee = self.two.dee();
        self.on = self.two.env.store.read(|c| on_what(c, dee));
    }

    /// Put Dee on a label, or take her off it, as often as the user changes their mind: an answer lost in
    /// between makes no difference.
    fn put(&mut self, label: i64, on: bool) {
        let dee = self.two.dee();
        trace(|| format!("Dee on {label}: {on}"));
        self.two.env.store.read(|c| {
            if on {
                people::label_people(c, &[dee], label).unwrap();
            } else {
                people::unlabel_people(c, &[dee], label).unwrap();
            }
        });
        let was = std::mem::take(&mut self.on);
        self.note();
        let moved = |label: &i64| was.get(label) != self.on.get(label);
        self.came.retain(|label| !moved(label));
    }

    /// Every sublabel's name is its path, and Dee is on what she was on.
    fn holds(&mut self) {
        self.two.tree();
        let was = std::mem::take(&mut self.on);
        self.note();
        for (label, on) in &was {
            if let Some(now) = self.on.get(label) {
                // (Of a list that is a label again, a pass cut off may have read the name and not yet who is
                // on it.)
                let heard = *now && !on && self.came.remove(label);
                assert!(now == on || heard, "seed {}: label {label}", self.seed);
            }
        }
        let new = self.on.keys().filter(|label| !was.contains_key(label));
        self.came.extend(new);
    }

    fn act(&mut self) {
        let labels = self.two.env.labels();
        let store = self.two.env.store.clone();
        let what = self.r.below(12);
        let one = self.pick(labels.clone());
        match (what, one) {
            (0..=1, up) => {
                let name = self.new_name();
                let up = up.filter(|_| what == 1).map(|n| self.two.env.label_id(&n));
                trace(|| format!("{name} made under {up:?} in PM"));
                let label = store.read(|c| people::create_label_under(c, &name, up).unwrap());
                self.put(label, true);
            }
            (2, Some(name)) => {
                let new = self.new_name();
                trace(|| format!("{name} is now called {new} in PM"));
                self.two.env.rename(&name, &new);
            }
            (3 | 4, Some(name)) => {
                let up = self.pick(labels).filter(|_| what == 4);
                trace(|| format!("{name} goes under {up:?} in PM"));
                let up = up.map(|n| self.two.env.label_id(&n));
                let label = self.two.env.label_id(&name);
                // (Not under one below it.)
                let _ = store.read(|c| people::labels::move_label(c, label, up));
            }
            (5, Some(name)) => {
                trace(|| format!("{name} deleted in PM"));
                self.undo = Some(self.two.delete_for_undo(&name));
            }
            (6, _) => {
                if let Some(was) = self.undo.take() {
                    trace(|| "and put back".into());
                    self.two.undo_delete(&was);
                    self.note();
                }
            }
            (7, Some(name)) => {
                let label = self.two.env.label_id(&name);
                let on = self.r.below(2) == 0;
                self.put(label, on);
            }
            (8 | 9, _) => {
                let google = what == 8;
                let there = if google {
                    self.two.at_google()
                } else {
                    self.two.at_apple()
                };
                let Some(was) = self.pick(there.clone()) else {
                    return;
                };
                let own = was.rsplit('/').next().unwrap().to_string();
                let name = self.a_path(&there, Some(&own));
                // (Its own name is still nobody else's.)
                if there.contains(&name) || name.matches(&own).count() > 1 {
                    return;
                }
                trace(|| format!("{was} is now called {name}, Google {google}"));
                self.two.rename_at(google, &was, &name);
            }
            (10, _) => {
                let google = self.r.below(2) == 0;
                let there = if google {
                    self.two.at_google()
                } else {
                    self.two.at_apple()
                };
                let name = self.a_path(&there, None);
                trace(|| format!("{name} made, Google {google}"));
                let at = format!("n{}", self.said);
                self.two.make_at(google, &at, &name);
            }
            (11, _) => {
                let acct = [ACCOUNT, GOOGLE][self.r.below(2)];
                let on = self.r.below(3) > 0;
                trace(|| format!("{} sends: {on}", acct.provider));
                self.two
                    .sending(acct, if on { Choice::On } else { Choice::Paused });
            }
            _ => {}
        }
        self.two.tree();
    }

    async fn pass(&mut self) {
        let google = self.r.below(2) == 0;
        let cut = (self.r.below(3) == 0).then(|| (self.r.below(9), self.r.below(2) == 0));
        trace(|| format!("a pass, Google {google}, cut {cut:?}"));
        if google {
            self.two.google.cut(cut);
            self.two.google_pass().await;
            self.two.google.cut(None);
        } else {
            if let Some((at, _)) = cut {
                let asked = Mutex::new(0);
                self.two.apple.when(move |b, _| {
                    let mut asked = asked.lock().unwrap();
                    b.offline |= *asked == at;
                    *asked += 1;
                });
            }
            self.two.env.pass(&self.two.apple).await;
            self.two
                .apple
                .with(|b| (b.offline, b.meanwhile) = (false, None));
        }
        self.holds();
    }

    /// Everything on again, until there is nothing left to do: the lists of both accounts are the labels of PM,
    /// name for name (but for how a name is written), and each has whoever is on it.
    async fn settle(&mut self) {
        let seed = self.seed;
        trace(|| "everything is well again".into());
        for acct in [ACCOUNT, GOOGLE] {
            self.two.sending(acct, Choice::On);
        }
        for round in 0.. {
            assert!(round < 20, "seed {seed}: never done");
            // (A group Google may have made and never told PM of is waited for a while.)
            let minutes = if round < 4 { 0 } else { 20 };
            let g = self.two.google_pass_in(minutes).await;
            let a = self.two.env.pass(&self.two.apple).await;
            assert_eq!((g.stop, a.stop), (None, None), "seed {seed}");
            self.holds();
            let open = self.two.env.questions();
            for question in &open {
                self.answer(question);
            }
            let changed = g.report.changed || a.report.changed;
            if open.is_empty() && !changed && self.two.env.marked() == 0 {
                break;
            }
        }
        let tree = self.two.tree();
        trace(|| format!("{tree:?}"));
        let labels = self.two.env.labels();
        for name in &labels {
            let on = self.on[&self.two.env.label_id(name)];
            let google = self.two.google.members(name);
            let dee = DEE.to_string();
            let mut lists = self.two.apple.lists().into_iter();
            let apple = lists.find(|(there, _)| there == name).map(|(_, who)| who);
            let what = format!("seed {seed}: {name} of {tree:?}, on {on}: {google:?} {apple:?}");
            // A label nobody there is on may have no list there.
            assert_eq!(google.is_some_and(|w| w.contains(&DEE_THERE)), on, "{what}");
            assert_eq!(apple.is_some_and(|w| w.contains(&dee)), on, "{what}");
        }
        for there in self.two.at_google().iter().chain(&self.two.at_apple()) {
            assert!(labels.contains(there), "seed {seed}: {there} is no label");
        }
        self.two.google.writes();
        self.two.apple.sent();
        self.two.quiet().await;
    }

    fn answer(&mut self, question: &ChangeItem) {
        match question {
            ChangeItem::ListDeleteChanged { list, .. } => {
                let answer = ChangedDeleteAnswer::DeleteAnyway;
                self.two.env.answer_list(list, answer);
            }
            // A list that came back while PM wasn't sending has the name of one that is there again.
            ChangeItem::LabelCollides {
                provider, label_id, ..
            } => {
                let acct = if provider == PROVIDER_GOOGLE {
                    GOOGLE
                } else {
                    ACCOUNT
                };
                let answer = answers::CollisionAnswer::KeepPmName;
                self.two
                    .env
                    .tx(|tx| answers::answer_label_collision(tx, acct, *label_id, answer).unwrap());
            }
            _ => panic!("seed {}: another kind of question", self.seed),
        }
    }
}

/// See [`Story`]. `PM_SIM_SEEDS`, `PM_SIM_SEED` and `PM_SIM_TRACE` as for the other stories.
#[tokio::test]
async fn whatever_happens_to_labels_under_labels_all_three_sides_end_up_agreeing() {
    let of = |name: &str| std::env::var(name).ok().map(|n| n.parse::<u64>().unwrap());
    let seeds = match of("PM_SIM_SEED") {
        Some(one) => one..=one,
        None => 1..=of("PM_SIM_SEEDS").unwrap_or(25),
    };
    for seed in seeds {
        eprintln!("seed {seed}");
        let mut story = Story {
            seed,
            r: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1),
            two: friends().await,
            said: 0,
            on: BTreeMap::new(),
            came: HashSet::new(),
            undo: None,
        };
        story.note();
        for _ in 0..3 {
            for _ in 0..12 {
                story.act();
                if story.r.below(3) == 0 {
                    story.pass().await;
                }
            }
            story.settle().await;
            story.undo = None;
            story.came.clear();
        }
    }
}
