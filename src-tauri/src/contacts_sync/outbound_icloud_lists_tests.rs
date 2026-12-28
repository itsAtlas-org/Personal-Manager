// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's labels sent as iCloud's lists: what a list's card says after each change, what stays as it was, and
//! what happens when the list moves, an answer is lost or the user changes their mind in between. Every
//! person and list is invented.

use super::super::super::super::choices;
use super::*;
use crate::people::outbox::label_ops;

/// A deleted label put back.
#[path = "label_undo_tests.rs"]
mod undo;

/// Someone on the list whose card PM never linked, and lines PM has no word for.
const STRANGER: &str = "ffffffff-0000-1111-2222-333333333333";

/// [`sending`], with Cy too, and a book club whose card says more than PM reads.
async fn clubs() -> (Env, Apple) {
    let (env, apple) = sending().await;
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    let card = list("list-1", "Book Club", &[STRANGER, RAMIT, DEE]);
    apple.put("book", &card.replace("UID:", &format!("{ODD}UID:")));
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);
    (env, apple)
}

/// A list's line for one member.
fn member(uid: &str) -> String {
    format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{uid}\r\n")
}

/// Put someone on Apple's list, as a phone would, or take them off.
fn on_list(book: &mut Book, name: &str, uid: &str, on: bool) {
    let path = path_of(name);
    let card = book.cards[&path].data.clone();
    let without = card.replace(&member(uid), "");
    book.set(
        &path,
        &if on {
            without.replace("UID:", &format!("{}UID:", member(uid)))
        } else {
            without
        },
    );
}

impl Env {
    /// Passes until there is nothing left to do.
    pub(super) async fn settled(&self, apple: &Apple) {
        for _ in 0..8 {
            let end = self.pass(apple).await;
            assert_eq!(end.stop, None);
            if !end.report.changed {
                return;
            }
        }
        panic!("never settled");
    }

    fn label(&self, name: &str) -> i64 {
        self.store.read(|c| people::ensure_label(c, name).unwrap())
    }

    pub(super) fn put_on(&self, name: &str, who: &[i64]) {
        let label = self.label(name);
        self.store
            .read(|c| people::label_people(c, who, label).unwrap());
    }

    pub(super) fn take_off(&self, name: &str, who: &[i64]) {
        let label = self.label(name);
        self.store
            .read(|c| people::unlabel_people(c, who, label).unwrap());
    }

    pub(super) fn rename(&self, was: &str, name: &str) {
        let label = self.label(was);
        self.store
            .read(|c| people::rename_label(c, label, name).unwrap());
    }

    pub(super) fn delete(&self, name: &str) {
        let label = self.label(name);
        self.store.read(|c| people::delete_label(c, label).unwrap());
    }

    fn keep_lists(&self, mode: ListsMode) {
        self.tx(|tx| {
            choices::set_lists(tx, ACCOUNT, mode, false).unwrap();
        });
    }

    /// The labels PM has, by name.
    pub(super) fn labels(&self) -> Vec<String> {
        self.names("SELECT name FROM contact_labels ORDER BY name_key")
    }

    /// The path of the list a label is.
    pub(super) fn list_of(&self, label: &str) -> String {
        self.names(&format!(
            "SELECT external_id FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
              WHERE s.provider = 'icloud' AND l.name = '{label}'"
        ))
        .remove(0)
    }

    /// The open question about a list's delete: the list, and the name it is asked by.
    pub(super) fn list_asked(&self) -> Option<(String, String)> {
        self.questions().into_iter().find_map(|q| match q {
            ChangeItem::ListDeleteChanged {
                list, label_name, ..
            } => Some((list, label_name)),
            _ => None,
        })
    }

    pub(super) fn answer_list(&self, list: &str, answer: ChangedDeleteAnswer) {
        self.tx(|tx| answers::answer_changed_list_delete(tx, ACCOUNT, list, answer).unwrap());
    }

    fn owed_ops(&self) -> usize {
        self.store.read(|c| label_ops(c, ACCOUNT).unwrap()).len()
    }
}

impl Apple {
    fn on_list(&self, name: &str, uid: &str, on: bool) {
        self.with(|b| on_list(b, name, uid, on));
    }

    /// The names of the lists there, and who is on each.
    pub(super) fn lists(&self) -> Vec<(String, Vec<String>)> {
        self.with(|b| {
            let cards = b.cards.iter();
            let lists = cards.filter_map(|(path, c)| card_map::read_group(path, None, &c.data));
            let mut lists: Vec<_> = lists.map(|l| (l.name, l.members)).collect();
            lists.sort();
            lists
        })
    }

    /// Nothing is left to do: a pass asks for the change list, and nothing else.
    pub(super) async fn quiet(&self, env: &Env) {
        self.clear_log();
        assert!(env.pass(self).await.stop.is_none());
        assert_eq!(self.log().len(), 1, "{:?}", self.log());
        assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    }
}

fn puts(sent: &[Req], path: &str) -> usize {
    let about = |r: &&Req| matches!(r, Req::Put(p, _) if p == path);
    sent.iter().filter(about).count()
}

// --- a new list ------------------------------------------------------------------------------------------

/// A label put on someone in iCloud is a list there: one new card, named after the label, of whoever
/// carries it. Nobody's own card is written, and what PM reads back is its own.
#[tokio::test]
async fn a_label_made_in_pm_is_a_new_list_of_whoever_carries_it() {
    let (env, apple) = clubs().await;
    let (ramit, cy) = (env.who("ramit"), env.who("cy"));
    let alone = pm_person(&env, "Eve").0;
    env.put_on("Tea; mostly", &[ramit, cy, alone]);
    assert_eq!(env.waiting().changes, 2);
    env.pass(&apple).await;
    let path = env.list_of("Tea; mostly");
    assert_eq!(apple.sent(), [Req::Put(path.clone(), None)]);
    let card = apple.with(|b| b.cards[&path].data.clone());
    assert!(card.contains("\r\nFN:Tea\\; mostly\r\n"));
    assert!(card.contains(&member(RAMIT)) && card.contains(&member(CY)));
    assert_eq!(card.matches("MEMBER").count(), 2, "nobody who isn't there");
    apple.quiet(&env).await;
    env.pass_full(&apple).await;
    assert_eq!(apple.sent(), []);
    assert_eq!(env.labels(), ["Book Club", "Tea; mostly"]);
    assert_eq!(env.labels_of("Cy Example"), ["Tea; mostly"]);
    assert!(env.questions().is_empty());
}

/// Someone new gets a card and their place on the lists in one pass, in that order.
#[tokio::test]
async fn somebody_new_is_on_the_lists_as_soon_as_they_have_a_card() {
    let (env, apple) = clubs().await;
    let (eve, uid) = pm_person(&env, "Eve");
    env.put_on("Book Club", &[eve]);
    env.put_on("Tea", &[eve]);
    env.add(eve);
    env.pass(&apple).await;
    let sent = apple.sent();
    assert_eq!(sent[0], made(&uid));
    assert_eq!(sent.len(), 3);
    assert!(apple.text("book").contains(&member(&uid)));
    let (_, tea) = apple.lists().remove(1);
    assert_eq!(tea, [uid]);
    env.settled(&apple).await;
    assert_eq!(env.labels_of("Eve Example"), ["Book Club", "Tea"]);
    assert_eq!(apple.sent(), []);
}

/// A label with nobody on it, or nobody iCloud has, is no list; and a list everyone is taken off stays.
#[tokio::test]
async fn a_label_nobody_in_icloud_carries_has_no_list() {
    let (env, apple) = clubs().await;
    let (dee, cy) = (env.who("dee"), env.who("cy"));
    env.label("Nobody");
    env.put_on("Elsewhere", &[pm_person(&env, "Eve").0]);
    env.tx(|tx| answers::switch_person(tx, cy, ACCOUNT, false, false).unwrap());
    env.put_on("Switched off", &[cy]);
    env.store
        .read(|c| people::trash_people(c, &[dee], &[]).unwrap());
    env.put_on("In Trash", &[dee]);
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);
    env.take_off("Book Club", &[env.who("ramit")]);
    env.pass(&apple).await;
    assert_eq!(puts(&apple.sent(), &path_of("book")), 1);
    // Dee, in Trash, and whoever PM doesn't know keep their places.
    let kept = vec![DEE.to_string(), STRANGER.to_string()];
    assert_eq!(apple.lists(), [("Book Club".to_string(), kept)]);
}

/// Sending turned on for someone with many labels: each is one list, once.
#[tokio::test]
async fn the_first_pass_of_many_labels_makes_each_list_once() {
    let (env, apple) = clubs().await;
    env.choose_sending(None);
    let who = [env.who("ramit"), env.who("dee"), env.who("cy")];
    for n in 0..20 {
        env.put_on(&format!("L{n:02}"), &who[..1 + n % 3]);
    }
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);
    assert_eq!(env.waiting().changes, 3);
    env.choose_sending(Some(Choice::On));
    // The network goes half way through; the rest go the next time.
    apple.once("PUT", 9, |b| b.offline = true);
    assert!(env.pass(&apple).await.stop.is_some());
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    env.settled(&apple).await;
    let lists = apple.lists();
    assert_eq!(lists.len(), 21);
    for (n, (name, members)) in lists[1..].iter().enumerate() {
        assert_eq!(
            (name.as_str(), members.len()),
            (&*format!("L{n:02}"), 1 + n % 3)
        );
    }
    apple.sent();
    apple.quiet(&env).await;
    env.pass_full(&apple).await;
    assert_eq!(apple.sent(), []);
}

/// A list sent to be made and never heard of: it is there, or it never was, or it was there and has been
/// deleted since. It is never made twice, nor made again after someone deleted it.
#[tokio::test]
async fn a_new_list_never_heard_of_is_looked_for() {
    for (fate, then_deleted) in [
        (Fate::Lost, false),
        (Fate::Dropped, false),
        (Fate::Lost, true),
    ] {
        let (env, apple) = clubs().await;
        env.put_on("Tea", &[env.who("cy")]);
        // No answer, and nothing to be had when PM looks for it right away.
        apple.fates(&[fate]);
        apple.once("PUT", 1, |b| b.silent = vec![".vcf".into()]);
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
        let path = env.list_of("Tea");
        assert_eq!(apple.sent().len(), 1);
        if then_deleted {
            // The change list says it went, so it was there.
            apple.with(|b| b.drop_card(&path));
            env.settled(&apple).await;
            env.pass_full(&apple).await;
            assert_eq!(apple.sent(), []);
            let asked = env.questions();
            assert!(matches!(&asked[..], [ChangeItem::LabelDeleted { .. }]));
            continue;
        }
        env.settled(&apple).await;
        // Sent again it is the same card, so that one that turns up late after all is no second list.
        let again = apple.sent();
        assert_eq!(again.len(), usize::from(fate == Fate::Dropped));
        assert_eq!(puts(&again, &path), again.len());
        assert_eq!(env.owed_ops(), 0);
        assert_eq!(apple.lists()[1], ("Tea".to_string(), vec![CY.to_string()]));
        assert_eq!(apple.lists().len(), 2, "{fate:?}");
        assert_eq!(env.labels_of("Cy Example"), ["Tea"]);
        apple.quiet(&env).await;
    }
}

/// The first of two tries turns up as the second is on its way, or has been given another name on a phone by
/// then: there is one list of the label either way, and nothing keeps failing.
#[tokio::test]
async fn a_new_list_that_turns_up_late_is_no_second_one() {
    for renamed in [false, true] {
        let (env, apple) = clubs().await;
        env.put_on("Tea", &[env.who("cy")]);
        apple.fates(&[Fate::Dropped]);
        let late = Arc::new(Mutex::new(String::new()));
        let kept = late.clone();
        apple.when(move |_, seen| {
            if seen.method == "PUT" {
                *kept.lock().unwrap() = seen.body.clone().unwrap();
            }
        });
        env.pass(&apple).await;
        let path = match &apple.sent()[..] {
            [Req::Put(path, None)] => path.clone(),
            sent => panic!("one new list: {sent:?}"),
        };
        let mut card = late.lock().unwrap().clone();
        if renamed {
            card = card.replace("Tea", "Cocoa");
        }
        apple.once("PUT", 1, move |b| b.set(&path, &card));
        env.pass(&apple).await;
        apple.with(|b| b.meanwhile = None);
        env.settled(&apple).await;
        let names: Vec<String> = apple.lists().into_iter().map(|(name, _)| name).collect();
        if renamed {
            assert_eq!(names, ["Book Club", "Cocoa", "Tea"]);
        } else {
            assert_eq!(names, ["Book Club", "Tea"]);
        }
        assert_eq!(names, env.labels());
        assert!(env.labels_of("Cy Example").contains(&"Tea".to_string()));
        assert_eq!(env.owed_ops(), 0);
        apple.sent();
        apple.quiet(&env).await;
    }
}

// --- a list changed --------------------------------------------------------------------------------------

/// One change of who is on a list is one line of its card. Whoever PM doesn't know stays, and so does
/// every line PM has no word for.
#[tokio::test]
async fn putting_someone_on_a_list_or_off_it_is_their_line_alone() {
    let (env, apple) = clubs().await;
    let (dee, cy) = (env.who("dee"), env.who("cy"));
    let (card, version) = (apple.text("book"), apple.version("book"));
    env.take_off("Book Club", &[dee]);
    env.put_on("Book Club", &[cy]);
    assert_eq!(env.waiting().changes, 2);
    env.pass(&apple).await;
    assert_eq!(apple.sent(), [put("book", &version)]);
    let new = card
        .replace(&member(DEE), "")
        .replace(&member(RAMIT), &(member(RAMIT) + &member(CY)));
    assert_eq!(apple.text("book"), new);
    apple.quiet(&env).await;
    env.pass_full(&apple).await;
    assert!(env.labels_of("Dee Example").is_empty() && apple.sent().is_empty());
    // On and off again before a pass is nothing to send.
    env.take_off("Book Club", &[cy]);
    env.put_on("Book Club", &[cy]);
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);
}

/// A rename changes the list's name and nothing else, and no reading of the list undoes it. A list that is
/// renamed on a phone as well keeps the phone's name.
#[tokio::test]
async fn a_label_renamed_in_pm_renames_its_list() {
    let (env, apple) = clubs().await;
    let card = apple.text("book");
    env.rename("Book Club", "Readers");
    env.rename("Readers", "readers");
    let renamed = |name: &str| card.replace("Book Club", name);
    env.pass(&apple).await;
    assert_eq!(apple.sent().len(), 1);
    assert_eq!(apple.text("book"), renamed("readers"));
    assert_eq!(env.owed_ops(), 0);
    apple.quiet(&env).await;

    env.rename("readers", "Book Worms");
    apple.on_list("book", CY, true);
    env.settled(&apple).await;
    assert_eq!(env.labels(), ["Book Worms"]);
    assert_eq!(apple.lists()[0].0, "Book Worms");
    assert_eq!(env.labels_of("Cy Example"), ["Book Worms"]);

    env.rename("Book Worms", "From PM");
    let card = apple.text("book");
    apple.put("book", &card.replace("Book Worms", "From the phone"));
    apple.sent();
    env.settled(&apple).await;
    assert_eq!(env.labels(), ["From the phone"]);
    assert_eq!((apple.sent(), env.owed_ops()), (vec![], 0));

    // The same when the phone does it in the very moment before PM would.
    env.rename("From the phone", "From PM");
    apple.once("GET", 1, |b| {
        let card = b.cards[&path_of("book")].data.clone();
        b.set(&path_of("book"), &card.replace("From the phone", "Again"));
    });
    env.settled(&apple).await;
    assert_eq!((env.labels(), apple.sent()), (vec!["Again".into()], vec![]));
}

/// The list is changed on an iPhone between PM's read of it and its write: the write is refused, PM reads
/// it once more and makes its own change to what is there now. When it moves again, it waits.
#[tokio::test]
async fn a_list_changed_on_a_phone_meanwhile_is_read_again_once() {
    let (env, apple) = clubs().await;
    env.put_on("Book Club", &[env.who("cy")]);
    apple.once("PUT", 1, |b| on_list(b, "book", DEE, false));
    let end = env.pass(&apple).await;
    assert_eq!((apple.sent().len(), end.report.send_failed), (2, 0));
    let mut members = apple.lists().remove(0).1;
    assert_eq!(members, [RAMIT, CY, STRANGER]);
    // What the phone did is news to PM, and PM's own change isn't.
    env.settled(&apple).await;
    assert!(env.labels_of("Dee Example").is_empty());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert_eq!(apple.sent(), []);

    env.put_on("Book Club", &[env.who("dee")]);
    let turn = Mutex::new(false);
    apple.when(move |b, seen| {
        if seen.method == "PUT" {
            let mut on = turn.lock().unwrap();
            on_list(b, "book", RAMIT, *on);
            *on = !*on;
        }
    });
    let end = env.pass(&apple).await;
    assert_eq!((apple.sent().len(), end.report.send_failed), (2, 1));
    assert!(env.questions().is_empty(), "nothing to choose between");
    apple.with(|b| b.meanwhile = None);
    env.settled(&apple).await;
    members = apple.lists().remove(0).1;
    assert_eq!(members, [RAMIT, DEE, CY, STRANGER]);
}

/// Something the phone changes in the moment after PM's write is the phone's change.
#[tokio::test]
async fn what_changes_right_after_pms_write_is_news() {
    let (env, apple) = clubs().await;
    env.put_on("Book Club", &[env.who("cy")]);
    // The list is read to be changed, and read again once it has been.
    let gets = Mutex::new(0);
    let book = path_of("book");
    apple.when(move |b, seen| {
        if seen.method == "GET" && seen.path() == book {
            let mut n = gets.lock().unwrap();
            *n += 1;
            if *n == 2 {
                on_list(b, "book", CY, false);
                on_list(b, "book", RAMIT, false);
            }
        }
    });
    env.pass(&apple).await;
    apple.with(|b| b.meanwhile = None);
    env.settled(&apple).await;
    assert!(env.labels_of("Cy Example").is_empty() && env.labels_of("Ramit Example").is_empty());
    assert_eq!(apple.lists()[0].1, [DEE, STRANGER]);
    assert_eq!(puts(&apple.sent(), &path_of("book")), 1);
}

/// A write whose answer never came, with an edit in PM and one at Apple before the next pass: what is there
/// of PM's is PM's own, whatever has been done since.
#[tokio::test]
async fn a_list_write_never_heard_of_is_known_for_pms_own() {
    for fate in [Fate::Lost, Fate::Dropped] {
        let (env, apple) = clubs().await;
        let (dee, cy) = (env.who("dee"), env.who("cy"));
        env.put_on("Book Club", &[cy]);
        env.take_off("Book Club", &[dee]);
        env.rename("Book Club", "Readers");
        apple.fates(&[fate]);
        apple.once("PUT", 1, |b| b.silent = vec!["/book.vcf".into()]);
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
        assert_eq!(puts(&apple.sent(), &path_of("book")), 1);
        // PM changes its mind about all three, and the phone takes Ramit off.
        env.take_off("Readers", &[cy]);
        env.put_on("Readers", &[dee]);
        env.rename("Readers", "Bookish");
        apple.on_list("book", RAMIT, false);
        env.settled(&apple).await;
        assert_eq!(env.labels(), ["Bookish"], "{fate:?}");
        let there = vec![DEE.to_string(), STRANGER.to_string()];
        assert_eq!(apple.lists(), [("Bookish".to_string(), there)], "{fate:?}");
        assert!(env.labels_of("Cy Example").is_empty());
        assert!(env.labels_of("Ramit Example").is_empty());
        assert_eq!(env.labels_of("Dee Example"), ["Bookish"]);
        assert!(env.questions().is_empty());
        apple.sent();
        apple.quiet(&env).await;
    }
}

/// What PM noted of a write that never arrived says nothing of what somebody does later: put on the list by
/// hand, they are on it.
#[tokio::test]
async fn a_write_that_never_arrived_is_not_remembered_against_the_phone() {
    let (env, apple) = clubs().await;
    let cy = env.who("cy");
    env.put_on("Book Club", &[cy]);
    apple.fates(&[Fate::Dropped]);
    apple.once("PUT", 1, |b| b.silent = vec!["/book.vcf".into()]);
    env.pass(&apple).await;
    apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
    env.take_off("Book Club", &[cy]);
    env.pass(&apple).await;
    apple.on_list("book", CY, true);
    env.settled(&apple).await;
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(apple.text("book").contains(&member(CY)));
    assert_eq!(
        puts(&apple.sent(), &path_of("book")),
        1,
        "the one that was lost"
    );
}

/// Nor is one Apple turned away, whatever for: that never happened, and PM knows it at once.
#[tokio::test]
async fn a_write_apple_turned_away_is_nothing_pm_sent() {
    for how in 0..3 {
        let (env, apple) = clubs().await;
        let cy = env.who("cy");
        env.put_on("Book Club", &[cy]);
        apple.when(move |b, seen| {
            if seen.method == "PUT" {
                match how {
                    0 => b.fates = VecDeque::from([Fate::Refused(403)]),
                    1 => on_list(b, "book", RAMIT, false),
                    _ => b.busy = Some("1"),
                }
            }
        });
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile, b.busy) = (None, None));
        env.take_off("Book Club", &[cy]);
        apple.on_list("book", CY, true);
        apple.sent();
        env.settled(&apple).await;
        assert_eq!(env.labels_of("Cy Example"), ["Book Club"], "{how}");
        assert_eq!(apple.sent(), []);
    }
}

/// Of two lists whose names read the same, one is the label, and PM changes that one alone.
#[tokio::test]
async fn a_second_list_of_the_name_is_left_alone() {
    let (env, apple) = clubs().await;
    apple.put("twin", &list("list-2", "BOOK CLUB", &[CY]));
    env.settled(&apple).await;
    assert_eq!(env.labels(), ["Book Club"]);
    let twin = apple.text("twin");
    env.put_on("Book Club", &[env.who("cy")]);
    env.rename("Book Club", "Readers");
    env.pass(&apple).await;
    assert_eq!(puts(&apple.sent(), &path_of("book")), 1);
    assert_eq!(apple.text("twin"), twin);
    assert!(apple.text("book").contains(&member(CY)));
}

// --- what is left alone ----------------------------------------------------------------------------------

/// A list PM couldn't read and went on without is not written to. What it is owed goes when it reads again.
#[tokio::test]
async fn a_list_pm_went_on_without_is_not_written_to() {
    let (env, apple) = clubs().await;
    let (dee, cy) = (env.who("dee"), env.who("cy"));
    apple.with(|b| b.broken = vec!["/book.vcf".into()]);
    apple.notes("ramit", "News");
    for _ in 0..GIVE_UP_AFTER {
        env.pass(&apple).await;
    }
    env.take_off("Book Club", &[dee]);
    env.put_on("Book Club", &[cy]);
    env.put_on("Tea", &[cy]);
    apple.sent();
    let end = env.pass(&apple).await;
    assert_eq!((end.stop, end.report.send_failed), (None, 0));
    assert_eq!(apple.sent().len(), 1, "Tea is a list, and Book Club waits");
    env.rename("Book Club", "Readers");
    // A rename is owed at every minute's look, so an account that can't send it backs off.
    assert_eq!(env.pass(&apple).await.report.send_failed, 1);
    assert_eq!((apple.sent(), env.waiting().changes), (vec![], 2));
    apple.with(|b| b.broken.clear());
    env.pass_full(&apple).await;
    env.settled(&apple).await;
    let there = vec![RAMIT.to_string(), CY.to_string(), STRANGER.to_string()];
    assert_eq!(apple.lists()[0], ("Readers".to_string(), there));
    apple.sent();
    apple.quiet(&env).await;
}

/// A card PM doesn't edit, and one Apple won't have changed, are left as they are, and hold nobody else up.
#[tokio::test]
async fn a_list_that_cannot_be_changed_holds_no_other_up() {
    for odd in [true, false] {
        let (env, apple) = clubs().await;
        if odd {
            let card = apple.text("book");
            apple.put("book", &card.replace("VERSION:3.0", "VERSION:4.0"));
            env.settled(&apple).await;
        } else {
            apple.fates(&[Fate::Refused(403)]);
        }
        let card = apple.text("book");
        let cy = env.who("cy");
        env.put_on("Book Club", &[cy]);
        env.put_on("Tea", &[cy]);
        env.note(cy, "From PM");
        if !odd {
            // The refusal is the list's, not Cy's own card's.
            apple.with(|b| b.fates.clear());
            let book = path_of("book");
            apple.when(move |b, seen| {
                if seen.method == "PUT" && seen.path() == book {
                    b.fates = VecDeque::from([Fate::Refused(403)]);
                }
            });
        }
        let end = env.pass(&apple).await;
        // Apple's refusal is tried again; what PM can't do is said, and isn't.
        assert_eq!(
            (end.stop, end.report.send_failed),
            (None, usize::from(!odd))
        );
        assert_eq!(env.questions().len(), usize::from(odd));
        assert_eq!(apple.text("book"), card);
        assert!(apple.text("cy").contains("From PM") && apple.lists().len() == 2);
        assert_eq!(
            env.labels_of("Cy Example"),
            ["Book Club", "Tea"],
            "PM's stands"
        );
    }
}

/// A list PM can't change is said to the user once, and holds nothing up: no pass is run for it, nothing is
/// counted as waiting, and what Apple changes of it still comes in. A later version of it is tried
/// without a word, and the change goes when it can.
#[tokio::test]
async fn a_list_pm_cannot_change_is_said_once_and_owes_nothing() {
    let (env, apple) = clubs().await;
    let (ramit, cy) = (env.who("ramit"), env.who("cy"));
    let odd = |card: &str| card.replace("VERSION:3.0", "VERSION:4.0");
    apple.put("book", &odd(&apple.text("book")));
    env.settled(&apple).await;
    let asked = || match &env.questions()[..] {
        [] => None,
        [ChangeItem::ListUnwritable {
            label_id,
            label_name,
            ..
        }] => Some((*label_id, label_name.clone())),
        _ => panic!("another question"),
    };
    let idle = || {
        assert_eq!(env.waiting(), Waiting::default());
        let owes = env.store.read(|c| {
            let ctl = ctl(false);
            super::super::super::super::outbound_icloud::owes(c, ACCOUNT, &ctl).unwrap()
        });
        assert!(!owes, "no pass is run for it");
    };
    env.put_on("Book Club", &[cy]);
    env.rename("Book Club", "Readers");
    env.settled(&apple).await;
    let label = env.label("Readers");
    assert_eq!(asked(), Some((label, "Readers".into())));
    assert_eq!(apple.sent(), []);
    idle();

    // What was done is undone: there is nothing to say. Done again, it is said again.
    env.take_off("Readers", &[cy]);
    env.rename("Readers", "Book Club");
    env.settled(&apple).await;
    env.pass(&apple).await;
    assert_eq!((asked(), apple.sent()), (None, vec![]));
    env.put_on("Book Club", &[cy]);
    env.settled(&apple).await;
    assert!(asked().is_some());
    env.tx(|tx| answers::answer_unwritable_list(tx, ACCOUNT, label).unwrap());
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        assert!(answers::answer_unwritable_list(&tx, ACCOUNT, label).is_err());
    });

    // It changes at Apple, and is no better.
    apple.on_list("book", RAMIT, false);
    env.settled(&apple).await;
    env.put_on("Tea", &[ramit]);
    env.settled(&apple).await;
    assert_eq!(env.labels_of("Ramit Example"), ["Tea"]);
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"], "PM's stands");
    assert_eq!((asked(), apple.sent().len()), (None, 1), "Tea alone");
    idle();

    // It is one PM can change now.
    let card = apple.text("book");
    apple.put("book", &card.replace("VERSION:4.0", "VERSION:3.0"));
    env.pass(&apple).await;
    env.settled(&apple).await;
    assert!(apple.text("book").contains(&member(CY)));
    apple.sent();
    apple.quiet(&env).await;
}

/// Two lists of one name: the second is no label's. A label made later under that name is that list, with
/// whoever is on it, and not a third.
#[tokio::test]
async fn a_new_label_takes_the_list_of_its_name_that_was_no_labels() {
    for gone in [false, true] {
        let (env, apple) = clubs().await;
        apple.put("twin", &list("list-2", "BOOK CLUB", &[RAMIT]));
        env.settled(&apple).await;
        env.rename("Book Club", "Readers");
        env.settled(&apple).await;
        assert_eq!(env.labels(), ["Readers"]);
        env.put_on("Book Club", &[env.who("cy")]);
        if gone {
            // Deleted, and no listing tells PM so in time.
            apple.with(|b| b.cards.remove(&path_of("twin")));
        }
        env.settled(&apple).await;
        env.settled(&apple).await;
        let mut there = vec![CY.to_string()];
        if !gone {
            there.push(RAMIT.into());
            assert!(apple.text("twin").contains(&member(CY)));
            assert_eq!(env.labels_of("Ramit Example"), ["BOOK CLUB", "Readers"]);
        }
        there.sort();
        let lists = apple.lists();
        assert_eq!(lists.len(), 2, "{lists:?}");
        let mut found = lists.into_iter().find(|(n, _)| fold_key(n) == "book club");
        let found = found.as_mut().unwrap();
        found.1.sort();
        assert_eq!(found.1, there);
        assert!(env.questions().is_empty());
        apple.sent();
        apple.quiet(&env).await;
    }
}

/// Someone whose card has no id can't be named on a list, and someone whose merge can still be undone isn't
/// moved, even when its strip came up while the pass ran.
#[tokio::test]
async fn who_a_list_cannot_name_or_who_may_be_undone_is_left_out() {
    let (env, apple) = clubs().await;
    let card = person("x", "Fay", "fay@example.org").replace("UID:x\r\n", "");
    apple.put("fay", &card);
    env.settled(&apple).await;
    let (fay, cy) = (env.who("fay"), env.who("cy"));
    env.put_on("Book Club", &[fay]);
    env.settled(&apple).await;
    assert_eq!((apple.sent(), env.waiting()), (vec![], Waiting::default()));
    assert_eq!(env.labels_of("Fay Example"), ["Book Club"]);

    env.put_on("Book Club", &[cy]);
    env.put_on("Tea", &[cy]);
    let store = env.store.clone();
    apple.once("GET", 1, move |_| store.hold_now(vec![cy]));
    env.pass(&apple).await;
    env.pass(&apple).await;
    assert_eq!(apple.sent(), []);
    env.store.hold_now(Vec::new());
    env.settled(&apple).await;
    assert_eq!(apple.sent().len(), 2);
}

/// Only Keep in sync sends anything about lists; and the choice changed while a list is being read stops
/// the write that would have followed.
#[tokio::test]
async fn lists_are_sent_only_while_they_are_kept_in_sync() {
    for mode in [ListsMode::Off, ListsMode::Once] {
        let (env, apple) = clubs().await;
        env.keep_lists(mode);
        env.settled(&apple).await;
        env.put_on("Book Club", &[env.who("cy")]);
        env.put_on("Tea", &[env.who("dee")]);
        env.note(env.who("dee"), "From PM");
        env.settled(&apple).await;
        assert_eq!(apple.sent().len(), 1, "her note alone");
        assert_eq!(env.waiting(), Waiting::default());
        // Kept again, what PM changed meanwhile is counted first, and then goes.
        let would = env
            .store
            .read(|c| choices::waiting_if_kept(c, ACCOUNT).unwrap());
        assert_eq!(would.changes, 2);
        env.keep_lists(ListsMode::Keep);
        env.settled(&apple).await;
        assert_eq!(apple.sent().len(), 2);
        assert_eq!(apple.lists().len(), 2);
    }
    type Turn = fn(&Connection);
    let turns: [Turn; 3] = [
        |c| {
            contacts_accounts::set_lists_for(
                c,
                ACCOUNT,
                Some(ListsChoice {
                    mode: ListsMode::Off,
                    copied: None,
                }),
            )
            .unwrap()
        },
        |c| {
            contacts_accounts::set_writing_choice_for(c, ACCOUNT, Some(Choice::Paused)).unwrap();
        },
        |c| {
            contacts_accounts::remove_source_for(c, ACCOUNT).unwrap();
        },
    ];
    for turn in turns {
        for change in [true, false] {
            let (env, apple) = clubs().await;
            if change {
                env.put_on("Book Club", &[env.who("cy")]);
                env.put_on("Tea", &[env.who("cy")]);
            } else {
                env.delete("Book Club");
            }
            let pm = env.store.clone();
            apple.once("GET", 1, move |_| pm.read(turn));
            env.pass(&apple).await;
            assert_eq!(apple.sent(), []);
        }
    }
}

/// Each address book's lists are of its own people.
#[tokio::test]
async fn a_list_is_of_the_people_of_its_own_book() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.second_book = true);
    apple.put_work("cy", &person(CY, "Cy", "cy@example.org"));
    env.settled(&apple).await;
    env.choose_sending(Some(Choice::On));
    let cy = env.n("SELECT person_id FROM person_sources WHERE external_id LIKE '%/work/cy.vcf'");
    env.put_on("Book Club", &[cy]);
    env.put_on("Tea", &[cy]);
    env.settled(&apple).await;
    let sent = apple.sent();
    let tea = env.list_of("Tea");
    assert!(tea.starts_with(WORK));
    assert_eq!(sent, [Req::Put(tea, None)], "the club is in the other book");
    assert_eq!(env.waiting(), Waiting::default());
}

// --- a list deleted --------------------------------------------------------------------------------------

/// A label deleted in PM takes its list, and nobody on it. What was agreed about the list goes with it.
#[tokio::test]
async fn a_label_deleted_in_pm_takes_an_unchanged_list() {
    let (env, apple) = clubs().await;
    env.put_on("Book Club", &[env.who("cy")]);
    env.pass(&apple).await;
    apple.sent();
    env.delete("Book Club");
    assert_eq!(env.waiting().labels_deleted, 1);
    // While its Undo is offered, the list stays where it is.
    env.store.offer_undo(crate::contacts_sync::pass::UndoOpen {
        people: Vec::new(),
        groups: vec![path_of("book")],
    });
    env.pass(&apple).await;
    assert_eq!(apple.sent(), []);
    env.store.offer_undo(Default::default());
    env.pass(&apple).await;
    assert_eq!(apple.sent(), [Req::Delete(path_of("book"))]);
    env.settled(&apple).await;
    assert!(env.labels().is_empty() && env.questions().is_empty());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    assert!(apple.has("ramit") && apple.has("dee") && apple.has("cy"));
    apple.quiet(&env).await;
    // The name used again is another list.
    env.put_on("Book Club", &[env.who("dee")]);
    env.settled(&apple).await;
    assert_eq!(
        apple.lists(),
        [("Book Club".to_string(), vec![DEE.to_string()])]
    );
}

/// A list whose bytes aren't text PM could give back is never written to, and still goes with its label:
/// a delete needs the card's version, not its words.
#[tokio::test]
async fn a_list_that_is_not_text_is_not_written_to_and_goes_with_its_label() {
    let (env, apple) = clubs().await;
    let odd = apple
        .text("book")
        .replace("UID:", "X-ODD2:a\u{E000}b\r\nUID:");
    apple.put("book", &odd);
    env.settled(&apple).await;
    env.put_on("Book Club", &[env.who("cy")]);
    env.pass(&apple).await;
    assert_eq!((apple.sent(), apple.text("book")), (vec![], odd));
    env.delete("Book Club");
    env.settled(&apple).await;
    assert_eq!(apple.sent(), [Req::Delete(path_of("book"))]);
    assert!(env.labels().is_empty() && env.questions().is_empty());
}

/// The list has changed since: nothing is deleted, and the user is asked, once. Their yes is for the list as
/// it was then. Until they have said, a new label of the name gets no second list.
#[tokio::test]
async fn a_list_changed_since_its_label_was_deleted_is_asked_about() {
    let (env, apple) = clubs().await;
    env.delete("Book Club");
    apple.on_list("book", CY, true);
    env.pass(&apple).await;
    let asked = Some((path_of("book"), "Book Club".to_string()));
    assert_eq!((apple.sent(), env.list_asked()), (vec![], asked.clone()));
    assert!(env.labels().is_empty(), "it isn't a label again");
    assert_eq!(env.waiting(), Waiting::default(), "nothing goes unanswered");
    env.pass_full(&apple).await;
    assert_eq!((env.labels().len(), env.list_asked()), (0, asked.clone()));

    env.put_on("Book Club", &[env.who("dee")]);
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);

    // Anyway, but it has changed once more: asked again. Anyway: it goes, and the new label is a list.
    env.answer_list(&path_of("book"), ChangedDeleteAnswer::DeleteAnyway);
    assert_eq!((env.list_asked(), env.waiting().labels_deleted), (None, 1));
    apple.on_list("book", CY, false);
    env.pass(&apple).await;
    assert_eq!((apple.sent(), env.list_asked()), (vec![], asked));
    env.answer_list(&path_of("book"), ChangedDeleteAnswer::DeleteAnyway);
    env.settled(&apple).await;
    assert_eq!(apple.sent()[0], Req::Delete(path_of("book")));
    assert_eq!(
        apple.lists(),
        [("Book Club".to_string(), vec![DEE.to_string()])]
    );
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        let again = answers::answer_changed_list_delete(
            &tx,
            ACCOUNT,
            &path_of("book"),
            ChangedDeleteAnswer::KeepThere,
        );
        assert!(again.is_err(), "answered already");
    });
}

/// Kept, the list is a label again, with everyone on it; a new label of the name becomes it.
#[tokio::test]
async fn a_list_the_user_keeps_is_a_label_again() {
    for made_anew in [false, true] {
        let (env, apple) = clubs().await;
        env.delete("Book Club");
        apple.on_list("book", CY, true);
        apple.on_list("book", DEE, false);
        env.pass(&apple).await;
        if made_anew {
            env.put_on("Book Club", &[env.who("dee")]);
        }
        env.answer_list(&path_of("book"), ChangedDeleteAnswer::KeepThere);
        env.settled(&apple).await;
        assert_eq!(env.labels(), ["Book Club"]);
        assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
        assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
        assert_eq!(env.labels_of("Dee Example").len(), usize::from(made_anew));
        assert_eq!(env.list_of("Book Club"), path_of("book"));
        assert_eq!(apple.lists().len(), 1);
        assert_eq!((env.owed_ops(), env.questions().len()), (0, 0));
        assert_eq!(apple.sent().len(), usize::from(made_anew));
        apple.quiet(&env).await;
    }
}

/// PM's own change of a list, a moment before its label is deleted, is no change to ask about, whether or not
/// PM got to read it back; and a delete with no answer is looked up.
#[tokio::test]
async fn pms_own_write_is_no_reason_to_ask_before_a_delete() {
    let (env, apple) = clubs().await;
    env.put_on("Book Club", &[env.who("cy")]);
    env.put_on("Tea", &[env.who("cy")]);
    apple.once("PUT", 1, |b| b.silent = vec![".vcf".into()]);
    env.pass(&apple).await;
    apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
    env.delete("Book Club");
    env.delete("Tea");
    env.settled(&apple).await;
    assert!(apple.lists().is_empty() && env.questions().is_empty());

    let (env, apple) = clubs().await;
    env.put_on("Book Club", &[env.who("cy")]);
    let pm = env.store.clone();
    apple.once("PUT", 1, move |_| {
        pm.read(|c| {
            let label = people::ensure_label(c, "Book Club").unwrap();
            people::delete_label(c, label).unwrap();
        });
    });
    env.pass(&apple).await;
    apple.with(|b| b.meanwhile = None);
    apple.fates(&[Fate::Lost]);
    env.pass(&apple).await;
    assert!(!apple.has("book") && env.questions().is_empty());
    assert_eq!(env.owed_ops(), 0);
    env.settled(&apple).await;
    assert!(env.labels().is_empty());
}

/// With sending off the list comes back as the label, which the user was told when they deleted it; and one
/// that Apple won't delete stays owed, and is no label meanwhile.
#[tokio::test]
async fn a_list_that_is_not_deleted_yet() {
    let (env, apple) = clubs().await;
    env.choose_sending(Some(Choice::Paused));
    env.delete("Book Club");
    env.pass_full(&apple).await;
    env.settled(&apple).await;
    assert_eq!(
        (env.labels(), env.owed_ops()),
        (vec!["Book Club".into()], 0)
    );
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    env.choose_sending(Some(Choice::On));
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);

    env.delete("Book Club");
    apple.fates(&[Fate::Refused(403), Fate::Refused(403)]);
    for _ in 0..2 {
        let end = env.pass_full(&apple).await;
        assert_eq!((end.report.send_failed, env.owed_ops()), (1, 1));
        assert!(env.labels().is_empty() && apple.has("book"));
    }
    env.settled(&apple).await;
    assert!(!apple.has("book") && env.labels().is_empty());
}

/// A list whose making PM never heard of is looked for at the next pass. A label deleted as that pass reads
/// it still takes the list with it: only a delete the user called off is done with once its list is read.
#[tokio::test]
async fn a_label_deleted_while_its_list_is_looked_for_still_takes_it() {
    for at in 0.. {
        let (env, apple) = clubs().await;
        env.put_on("Tea", &[env.who("cy")]);
        apple.fates(&[Fate::Lost]);
        apple.once("PUT", 1, |b| b.silent = vec![".vcf".into()]);
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile, b.silent) = (None, Vec::new()));
        let asked = Arc::new(Mutex::new(0));
        let (store, so_far) = (env.store.clone(), asked.clone());
        apple.when(move |_, _| {
            let mut asked = so_far.lock().unwrap();
            if *asked == at {
                store.read(|c| {
                    let label = groups::label_by_key(c, "tea").unwrap().unwrap();
                    people::delete_label(c, label).unwrap();
                });
            }
            *asked += 1;
        });
        env.pass(&apple).await;
        apple.with(|b| b.meanwhile = None);
        if *asked.lock().unwrap() <= at {
            assert!(at > 1, "at each request of the pass");
            break;
        }
        assert_eq!(env.owed_ops(), 1, "the delete is owed, at {at}");
        env.settled(&apple).await;
        // (PM never heard what it made, so it asks before it deletes it.)
        if let Some((list, _)) = env.list_asked() {
            env.answer_list(&list, ChangedDeleteAnswer::DeleteAnyway);
        }
        env.settled(&apple).await;
        env.pass_full(&apple).await;
        assert_eq!(env.labels(), ["Book Club"], "at {at}");
        assert_eq!(apple.lists().len(), 1, "at {at}");
    }
}

/// Deleted on a phone, a list is a question about its label, whatever PM still had to say of it.
#[tokio::test]
async fn a_list_deleted_on_a_phone_takes_no_label_and_is_not_made_again() {
    for before_the_pass in [true, false] {
        let (env, apple) = clubs().await;
        env.put_on("Book Club", &[env.who("cy")]);
        env.rename("Book Club", "Readers");
        if before_the_pass {
            apple.remove("book");
        } else {
            apple.once("GET", 1, |b| b.drop_card(&path_of("book")));
        }
        env.settled(&apple).await;
        apple.with(|b| b.meanwhile = None);
        env.settled(&apple).await;
        assert_eq!((apple.sent(), env.owed_ops()), (vec![], 0));
        let asked = env.questions();
        let label = match &asked[..] {
            [ChangeItem::LabelDeleted { label_id, .. }] => *label_id,
            _ => panic!("one question"),
        };
        assert_eq!(env.labels_of("Cy Example"), ["Readers"]);
        let answer = answers::LabelDeletedAnswer::KeepInPmOnly;
        env.tx(|tx| answers::answer_label_deleted(tx, ACCOUNT, label, answer).unwrap());
        env.take_off("Readers", &[env.who("dee")]);
        env.settled(&apple).await;
        assert_eq!((apple.sent(), apple.lists()), (vec![], vec![]));
        assert_eq!(env.labels_of("Cy Example"), ["Readers"]);
    }
}

/// A list given another label's name on a phone is a question; nothing is sent of it until it is answered,
/// and then what the answer says is.
#[tokio::test]
async fn a_list_renamed_onto_another_label_waits_for_the_answer() {
    for merge_them in [false, true] {
        let (env, apple) = clubs().await;
        env.label("Tea");
        let card = apple.text("book");
        apple.put("book", &card.replace("Book Club", "Tea"));
        env.put_on("Book Club", &[env.who("cy")]);
        env.settled(&apple).await;
        assert_eq!(apple.sent(), []);
        let label = env.label("Book Club");
        let answer = if merge_them {
            answers::CollisionAnswer::MergeThem
        } else {
            answers::CollisionAnswer::KeepPmName
        };
        env.tx(|tx| answers::answer_label_collision(tx, ACCOUNT, label, answer).unwrap());
        env.settled(&apple).await;
        assert_eq!(apple.sent().len(), 1);
        let name = if merge_them { "Tea" } else { "Book Club" };
        let there = [RAMIT, DEE, CY, STRANGER].map(str::to_string).to_vec();
        assert_eq!(apple.lists(), [(name.to_string(), there)]);
        assert_eq!(env.labels_of("Cy Example"), [name]);
        apple.quiet(&env).await;
    }
}

/// While that question is open, someone put on the other label makes no second list of the name: the
/// question would lose the answer it is for. Whatever is said, they are on a list in the end.
#[tokio::test]
async fn an_open_question_about_a_name_makes_no_second_list_of_it() {
    for merge_them in [false, true] {
        let (env, apple) = clubs().await;
        env.label("Tea");
        let card = apple.text("book");
        apple.put("book", &card.replace("Book Club", "Tea"));
        env.settled(&apple).await;
        env.put_on("Tea", &[env.who("cy")]);
        env.settled(&apple).await;
        assert_eq!((apple.sent(), apple.lists().len()), (vec![], 1));
        let to_make = env
            .store
            .read(|c| choices::lists_to_make(c, ACCOUNT, false).unwrap());
        assert_eq!(to_make, 0);
        let owes = env.store.read(|c| {
            super::super::super::super::outbound_icloud::owes(c, ACCOUNT, &ctl(false)).unwrap()
        });
        assert!(!owes, "no pass is run for it");
        assert!(matches!(
            &env.questions()[..],
            [ChangeItem::LabelCollides {
                can_merge: true,
                ..
            }]
        ));
        let label = env.label("Book Club");
        let answer = if merge_them {
            answers::CollisionAnswer::MergeThem
        } else {
            answers::CollisionAnswer::KeepPmName
        };
        env.tx(|tx| answers::answer_label_collision(tx, ACCOUNT, label, answer).unwrap());
        env.settled(&apple).await;
        let cy = CY.to_string();
        let lists = apple.lists();
        if merge_them {
            assert_eq!(lists.len(), 1);
            assert!(lists[0].0 == "Tea" && lists[0].1.contains(&cy));
        } else {
            assert_eq!(lists[0].0, "Book Club");
            assert_eq!(lists[1], ("Tea".to_string(), vec![cy]));
        }
        apple.sent();
        apple.quiet(&env).await;
    }
}

/// Every question about an account's lists goes with its links: linked again, a list of the name that is
/// there is no deleted one, and one PM can't change is told of again.
#[tokio::test]
async fn forgetting_an_accounts_links_forgets_what_was_asked_of_its_lists() {
    let (env, apple) = clubs().await;
    let old = apple.take("book");
    apple.remove("book");
    env.settled(&apple).await;
    assert_eq!(env.questions().len(), 1);
    let again = || {
        env.tx(|tx| {
            people::sources::forget_account_links_in(tx, ACCOUNT).unwrap();
            contacts_accounts::remove_source_for(tx, ACCOUNT).unwrap();
            contacts_accounts::upsert_source_for(tx, ACCOUNT).unwrap();
        })
    };
    again();
    apple.restore("book", old);
    env.pass(&apple).await;
    assert!(env.questions().is_empty());
    env.settled(&apple).await;
    assert_eq!(
        (env.labels(), env.questions().len()),
        (vec!["Book Club".into()], 0)
    );

    let odd = apple.text("book").replace("VERSION:3.0", "VERSION:4.0");
    apple.put("book", &odd);
    env.settled(&apple).await;
    env.put_on("Book Club", &[env.who("cy")]);
    env.settled(&apple).await;
    let label = env.label("Book Club");
    env.tx(|tx| answers::answer_unwritable_list(tx, ACCOUNT, label).unwrap());
    again();
    env.settled(&apple).await;
    assert!(env.questions().is_empty(), "nothing is owed to it");
    env.rename("Book Club", "Readers");
    env.settled(&apple).await;
    assert!(matches!(
        &env.questions()[..],
        [ChangeItem::ListUnwritable { .. }]
    ));
}

/// Two labels made one reach a second Apple account that has a list for the one that goes: a rename made on
/// a phone is that account's alone, but the merge is the user's own.
#[tokio::test]
async fn two_labels_merged_rename_the_list_in_a_second_apple_account() {
    const OTHER: Acct<'static> = Acct {
        provider: ACCOUNT.provider,
        email: "other@example.org",
    };
    let (env, apple) = clubs().await;
    env.store.read(|c| {
        contacts_accounts::upsert_source_for(c, OTHER).unwrap();
        contacts_accounts::set_sync_mode_for(c, OTHER, Some(SyncMode::Live)).unwrap();
        contacts_accounts::set_writing_choice_for(c, OTHER, Some(Choice::On)).unwrap();
    });
    let other = Apple::default();
    other.put("eve", &person("eve-1", "Eve", "eve@example.org"));
    other.put("theirs", &list("list-9", "Book Club", &["eve-1"]));
    let both = || async {
        for _ in 0..3 {
            let end = sync_account(&env.store, &other.client(), OTHER, &ctl(false)).await;
            assert_eq!(end.stop, None);
            env.settled(&apple).await;
        }
    };
    both().await;
    assert_eq!(env.labels(), ["Book Club"]);
    env.label("Tea");
    let card = apple.text("book");
    apple.put("book", &card.replace("Book Club", "Tea"));
    both().await;
    assert_eq!((apple.sent(), other.sent()), (vec![], vec![]));
    let label = env.label("Book Club");
    let merge = answers::CollisionAnswer::MergeThem;
    env.tx(|tx| answers::answer_label_collision(tx, ACCOUNT, label, merge).unwrap());
    both().await;
    assert_eq!(env.labels(), ["Tea"]);
    assert_eq!(apple.lists()[0].0, "Tea");
    assert_eq!(other.lists(), [("Tea".into(), vec!["eve-1".into()])]);
    // Their own list is written once, with its name alone, and the other not at all.
    assert_eq!((apple.sent(), other.sent().len()), (vec![], 1));
    both().await;
    assert_eq!((apple.sent(), other.sent()), (vec![], vec![]));
    assert!(env.questions().is_empty());
}

// --- how many lists there would be ------------------------------------------------------------------------

/// The count the question before sending gives is the number of lists the send then makes: not one that is
/// there already, nor a label nobody in iCloud carries, and one for someone still to be added.
#[tokio::test]
async fn the_question_before_sending_counts_the_lists_it_would_make() {
    let (env, apple) = clubs().await;
    env.choose_sending(Some(Choice::Paused));
    let (ramit, cy) = (env.who("ramit"), env.who("cy"));
    let alone = pm_person(&env, "Eve").0;
    let new = pm_person(&env, "Fay").0;
    env.put_on("Book Club", &[cy]);
    env.put_on("Tea", &[ramit, cy]);
    env.put_on("Alone", &[alone]);
    env.put_on("Choir", &[new]);
    env.add(new);
    let count = |kept| {
        env.store
            .read(|c| choices::lists_to_make(c, ACCOUNT, kept).unwrap())
    };
    assert_eq!(count(false), 2);

    // Asked about the choice before it is made, it counts as if it were.
    env.keep_lists(ListsMode::Off);
    assert_eq!((count(false), count(true)), (0, 2));
    env.keep_lists(ListsMode::Keep);
    let google = Acct::google("me@example.com");
    let of_google = env
        .store
        .read(|c| choices::lists_to_make(c, google, true).unwrap());
    assert_eq!(of_google, 0, "Google's question doesn't say");

    let before = apple.lists().len();
    env.choose_sending(Some(Choice::On));
    env.settled(&apple).await;
    assert_eq!(apple.lists().len() - before, 2);
    assert_eq!(count(false), 0);
}

/// A label deleted and made again while nothing was sent: its old list goes first and a new one is made,
/// so it counts; while the user is being asked about the old list, it doesn't.
#[tokio::test]
async fn a_label_made_again_counts_unless_its_old_list_waits_for_an_answer() {
    for changed in [false, true] {
        let (env, apple) = clubs().await;
        env.choose_sending(Some(Choice::Paused));
        env.delete("Book Club");
        env.put_on("Book Club", &[env.who("cy")]);
        let count = || {
            env.store
                .read(|c| choices::lists_to_make(c, ACCOUNT, false).unwrap())
        };
        if changed {
            apple.on_list("book", CY, true);
        }
        env.choose_sending(Some(Choice::On));
        assert_eq!(count(), 1);
        env.pass(&apple).await;
        assert_eq!(env.list_asked().is_some(), changed);
        assert_eq!(count(), 0);
    }
}
