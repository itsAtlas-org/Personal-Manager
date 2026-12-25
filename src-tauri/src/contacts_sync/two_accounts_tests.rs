// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Someone who is in Google and in iCloud, on the two scripted providers at once and with both accounts
//! at the same address: an edit goes to each, a change that comes from one goes on to the other, and each
//! asks its own questions. Every person is invented.

use serde_json::{json, Value};

use super::super::super::super::both_sides_tests::Google;
use super::super::super::super::pass::sync_account as sync_google;
use super::*;
use crate::google::CONTACTS_SCOPE;

#[path = "two_accounts_story_tests.rs"]
mod story;

/// Labels under labels.
#[path = "sublabels_tests.rs"]
mod sublabels;

const GOOGLE: Acct<'static> = Acct {
    provider: PROVIDER_GOOGLE,
    email: APPLE_ID,
};
/// Dee's number at Google.
const DEE_THERE: u32 = 1;

/// The two of them, and PM between.
struct Two {
    env: Env,
    apple: Apple,
    google: Google,
}

/// An email as each provider holds it, with something about it PM has no word for.
fn google_mails(address: &str) -> Value {
    json!([{ "value": address, "type": "home", "displayName": "Dee at home" }])
}

fn apple_mail(address: &str) -> String {
    format!("EMAIL;type=INTERNET;type=HOME;X-ODD=1:{address}\r\n")
}

/// Dee in both, one person in PM, with both accounts sending.
async fn both() -> Two {
    let env = env();
    let (apple, google) = (Apple::default(), Google::default());
    let card = person(DEE, "Dee", "dee@example.org");
    let plain = "EMAIL;type=INTERNET;type=HOME:dee@example.org\r\n";
    apple.put("dee", &card.replace(plain, &apple_mail("dee@example.org")));
    assert!(env.pass(&apple).await.stop.is_none());
    env.store.read(|c| {
        contacts_accounts::upsert_source_for(c, GOOGLE).unwrap();
        contacts_accounts::set_sync_mode_for(c, GOOGLE, Some(SyncMode::Live)).unwrap();
        contacts_accounts::mark_write_granted_for(c, GOOGLE).unwrap();
    });
    // Google's contact names PM's person, so the two are one.
    let ident = env.names("SELECT uid FROM people").remove(0);
    google.person(DEE_THERE, "Dee", &[]);
    google.with(|w| {
        let dee = w.contact(DEE_THERE);
        (dee.uid, dee.mails) = (Some(ident), Some(google_mails("dee@example.org")));
    });
    let two = Two { env, apple, google };
    two.settled().await;
    for acct in [ACCOUNT, GOOGLE] {
        two.sending(acct, Choice::On);
    }
    assert_eq!(two.env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(
        two.env
            .n("SELECT COUNT(*) FROM person_sources WHERE state = 'linked'"),
        2
    );
    two.nothing_sent();
    two
}

impl Two {
    fn sending(&self, acct: Acct, choice: Choice) {
        self.env
            .store
            .read(|c| contacts_accounts::set_writing_choice_for(c, acct, Some(choice)).unwrap());
    }

    async fn google_pass(&self) -> End {
        self.google_pass_in(0).await
    }

    /// The same, so many minutes from now.
    async fn google_pass_in(&self, minutes: i64) -> End {
        let mut ctl = ctl(false);
        ctl.now = Utc::now() + chrono::Duration::minutes(minutes);
        ctl.scope = Some(CONTACTS_SCOPE.to_string());
        sync_google(&self.env.store, &self.google.wire(), GOOGLE, &ctl).await
    }

    /// A pass of each account, in this order; and what each is owed after.
    async fn pass(&self, google_first: bool) {
        for google in [google_first, !google_first] {
            let end = if google {
                self.google_pass().await
            } else {
                self.env.pass(&self.apple).await
            };
            assert_eq!(end.stop, None);
        }
    }

    /// Passes until neither has anything left to do.
    async fn settled(&self) {
        for _ in 0..8 {
            let (a, g) = (self.env.pass(&self.apple).await, self.google_pass().await);
            assert_eq!((a.stop, g.stop), (None, None));
            if !a.report.changed && !g.report.changed {
                return;
            }
        }
        panic!("never settled");
    }

    fn nothing_sent(&self) {
        assert_eq!(self.google.writes(), [""; 0]);
        assert_eq!(self.apple.sent(), []);
    }

    fn dee(&self) -> i64 {
        self.env.who("dee")
    }

    /// Dee's email in PM, changed as the page saves it.
    fn mail_in_pm(&self, address: &str) {
        let dee = self.dee();
        self.env.tx(|tx| {
            let watch = people::outbox::Watch::begin(tx, &[dee]).unwrap();
            tx.execute(
                "UPDATE person_details SET value = ?2, value_key = ?2 \
                  WHERE kind = 'email' AND person_id = ?1",
                params![dee, address],
            )
            .unwrap();
            watch.finish(tx).unwrap();
        });
    }

    fn mail_at_google(&self, address: &str) {
        self.google
            .with(|w| w.change(DEE_THERE, |c| c.mails = Some(google_mails(address))));
    }

    fn mail_at_apple(&self, was: &str, address: &str) {
        let card = self.apple.text("dee");
        let new = card.replace(&apple_mail(was), &apple_mail(address));
        assert_ne!(new, card);
        self.apple.put("dee", &new);
    }

    /// The one email all three say, with each provider's own details of it kept.
    fn all_say(&self, address: &str) {
        let mails = self
            .env
            .names("SELECT value FROM person_details WHERE kind = 'email'");
        assert_eq!(mails, [address], "in PM");
        let there = self.google.with(|w| w.contact(DEE_THERE).mails.clone());
        assert_eq!(there, Some(google_mails(address)), "at Google");
        let card = self.apple.text("dee");
        assert!(card.contains(&apple_mail(address)), "at Apple: {card}");
        assert_eq!(card.matches("EMAIL").count(), 1);
    }

    /// The open questions, as the account asking and its link.
    fn asking(&self) -> Vec<(String, i64)> {
        let asked = self.env.questions().into_iter().map(|q| match q {
            ChangeItem::Conflicts {
                provider,
                source_id,
                conflicts,
                ..
            } => {
                assert_eq!(conflicts.len(), 1);
                (provider, source_id)
            }
            _ => panic!("another kind of question"),
        });
        asked.collect()
    }

    fn answer(&self, source: i64, answer: ConflictAnswer) {
        let open = self.env.store.read(|c| {
            let row = c.query_row(
                "SELECT conflicts FROM person_sources WHERE id = ?1",
                [source],
                |r| r.get::<_, String>(0),
            );
            serde_json::from_str::<Vec<Value>>(&row.unwrap()).unwrap()
        });
        let text = |key: &str| open[0][key].as_str().map(str::to_string);
        let which = ConflictRef {
            field: text("field").unwrap(),
            item_key: text("item_key"),
            attribute: text("attribute"),
        };
        self.env
            .tx(|tx| answers::answer_conflict(tx, source, &which, answer).unwrap());
    }
}

/// Whichever is sent to first, the other still hears of one email edited: both keep what PM has no word
/// for about it, and neither has it twice.
#[tokio::test]
async fn an_edit_goes_to_each_account_as_the_same_edit() {
    for google_first in [true, false] {
        let two = both().await;
        for address in ["d@example.org", "dd@example.org"] {
            two.mail_in_pm(address);
            two.pass(google_first).await;
            assert_eq!(two.google.writes().len(), 1);
            assert_eq!(two.apple.sent().len(), 1);
            two.all_say(address);
        }
        two.settled().await;
        two.nothing_sent();
    }
}

#[tokio::test]
async fn a_change_from_one_account_goes_on_to_the_other() {
    for from_google in [true, false] {
        let two = both().await;
        if from_google {
            two.mail_at_google("d@example.org");
        } else {
            two.mail_at_apple("dee@example.org", "d@example.org");
        }
        two.pass(from_google).await;
        two.all_say("d@example.org");
        assert_eq!(two.google.writes().len(), usize::from(!from_google));
        assert_eq!(two.apple.sent().len(), usize::from(from_google));
        assert!(two.asking().is_empty());
        two.settled().await;
        two.nothing_sent();
    }
}

/// Someone whose name is one text, with no parts, renamed at Google: the merge compares parts, so the new
/// name goes on only because PM noted what it had called them.
#[tokio::test]
async fn a_rename_of_someone_with_no_name_parts_goes_on_to_the_other_account() {
    let two = both().await;
    let whole = |name: &str| {
        let shown = Some(name.to_string());
        two.google
            .with(|w| w.change(DEE_THERE, |c| c.shown = shown.clone()));
        let card = two.apple.text("dee");
        let mut lines: Vec<&str> = card.split_inclusive("\r\n").collect();
        lines.retain(|l| !l.starts_with("N:") && !l.starts_with("FN:"));
        let line = format!("N:;;;;\r\nFN:{name}\r\n");
        lines.insert(lines.len() - 1, &line);
        two.apple.put("dee", &lines.concat());
    };
    // (Her name was in parts until now: losing them, PM doesn't call her by her email.)
    whole("Dee");
    two.settled().await;
    assert_eq!(two.env.names("SELECT display_name FROM people"), ["Dee"]);
    assert_eq!((two.google.writes().len(), two.apple.sent().len()), (0, 0));
    let called = |name: &str| {
        two.google
            .with(|w| w.change(DEE_THERE, |c| c.shown = Some(name.into())))
    };
    for name in ["The plumber", "Bo the plumber", "The plumber"] {
        called(name);
        two.settled().await;
        assert_eq!(two.env.names("SELECT display_name FROM people"), [name]);
        let card = two.apple.text("dee");
        assert!(card.contains(&format!("FN:{name}\r\n")), "{card}");
        assert_eq!((two.google.writes().len(), two.apple.sent().len()), (0, 1));
    }
    // Renamed on the phone after that, the phone's name stands.
    let card = two.apple.text("dee");
    let renamed = card.replace("FN:The plumber", "FN:Bo the plumber");
    two.apple.put("dee", &renamed);
    two.settled().await;
    assert!(two.apple.text("dee").contains("FN:Bo the plumber\r\n"));
    assert_eq!(
        two.env.names("SELECT display_name FROM people"),
        ["Bo the plumber"]
    );
}

impl Two {
    /// Dee, called this and nothing else at Google and at Apple, with no name parts.
    fn is_called(&self, name: &str) {
        self.google
            .with(|w| w.change(DEE_THERE, |c| c.shown = Some(name.to_string())));
        let card = self.apple.text("dee");
        let mut lines: Vec<&str> = card.split_inclusive("\r\n").collect();
        lines.retain(|l| !l.starts_with("N:") && !l.starts_with("FN:"));
        let line = format!("N:;;;;\r\nFN:{name}\r\n");
        lines.insert(lines.len() - 1, &line);
        self.apple.put("dee", &lines.concat());
    }

    /// What she is called in PM and at Google.
    fn called(&self) -> (String, String) {
        let here = self.env.names("SELECT display_name FROM people").remove(0);
        let there = self.google.with(|w| w.contact(DEE_THERE).shown.clone());
        (here, there.expect("one text"))
    }
}

/// Renamed in PM, or on the phone, someone whose name is one text has the new one at Google too: each time,
/// once, with an answer lost or not.
#[tokio::test]
async fn a_rename_of_someone_with_no_name_parts_reaches_google() {
    for lost in [false, true] {
        let two = both().await;
        two.is_called("The plumber");
        two.settled().await;
        two.nothing_sent();
        let dee = two.dee();
        for name in ["Bo the plumber", "bo the Plumber", "Jo", "The plumber"] {
            two.env.save(dee, |d| d.display_name = name.into());
            if lost {
                // The groups, the contact, and the change.
                two.google.cut(Some((2, true)));
                two.google_pass().await;
                two.google.cut(None);
            }
            two.settled().await;
            assert_eq!(two.called(), (name.to_string(), name.to_string()));
            assert!(two.apple.text("dee").contains(&format!("FN:{name}\r\n")));
            assert_eq!(two.google.writes(), ["PATCH people/c1:updateContact"]);
            two.apple.sent();
        }
        let card = two.apple.text("dee");
        two.apple
            .put("dee", &card.replace("FN:The plumber", "FN:Al"));
        two.settled().await;
        assert_eq!(two.called(), ("Al".to_string(), "Al".to_string()));
        assert_eq!(two.google.writes().len(), 1);
        assert_eq!(two.apple.sent(), []);
        // An earlier name somebody gives them at Google is theirs to give.
        two.google
            .with(|w| w.change(DEE_THERE, |c| c.shown = Some("The plumber".into())));
        two.settled().await;
        assert_eq!(
            two.called(),
            ("The plumber".to_string(), "The plumber".to_string())
        );
        assert_eq!(two.google.writes(), [""; 0]);
    }
}

/// A name that only differs is nobody's rename: whatever else is sent, none that was different before PM
/// noted renames is written or asked about, whether Google has it in parts or as one text. And someone PM
/// is left with no name for keeps the one Google has.
#[tokio::test]
async fn a_name_that_merely_differs_is_never_sent_to_google() {
    for parts in [true, false] {
        let two = both().await;
        two.sending(ACCOUNT, Choice::Paused);
        if !parts {
            two.is_called("The plumber");
            two.settled().await;
        }
        let dee = two.dee();
        two.env.save(dee, |d| d.display_name = "Auntie".into());
        // As a store has it from before renames were noted for Google.
        two.env
            .store
            .read(|c| {
                c.execute(
                    "DELETE FROM settings WHERE key = 'contacts_former_names'",
                    [],
                )
            })
            .unwrap();
        two.env.note(dee, "Sings");
        two.settled().await;
        assert_eq!(two.google.writes().len(), 1, "her note");
        two.google.with(|w| {
            let c = w.contact(DEE_THERE);
            assert_eq!(c.notes, "Sings");
            let shown = (!parts).then(|| "The plumber".to_string());
            assert_eq!((c.shown.clone(), &*c.given), (shown, "Dee"));
        });
        assert!(two.env.questions().is_empty());
        two.settled().await;
        assert_eq!(two.google.writes(), [""; 0]);
    }
    let two = both().await;
    two.is_called("The plumber");
    two.settled().await;
    two.env.save(two.dee(), |d| d.display_name = String::new());
    two.settled().await;
    let here = "dee@example.org".to_string();
    assert_eq!(two.called(), (here, "The plumber".to_string()));
    assert_eq!(two.google.writes(), [""; 0]);
}

/// It goes on only where PM sends. Until then it waits, and is counted before sending is turned on.
#[tokio::test]
async fn a_change_from_one_account_waits_where_pm_does_not_send() {
    let two = both().await;
    two.sending(ACCOUNT, Choice::Paused);
    two.mail_at_google("d@example.org");
    two.pass(true).await;
    two.settled().await;
    two.nothing_sent();
    assert_eq!(two.env.waiting().changes, 1);
    two.sending(ACCOUNT, Choice::On);
    two.settled().await;
    two.all_say("d@example.org");

    // The same the other way round.
    two.apple.sent();
    two.sending(GOOGLE, Choice::Paused);
    two.mail_at_apple("d@example.org", "dd@example.org");
    two.settled().await;
    two.nothing_sent();
    let waiting = two.env.store.read(|c| waiting_counts(c, GOOGLE).unwrap());
    assert_eq!(waiting.changes, 1);
    two.sending(GOOGLE, Choice::On);
    two.settled().await;
    two.all_say("dd@example.org");
}

/// What the record says of an edit as it goes round, with real passes: on its way to each, then there; and
/// with an answer lost, neither. Each thing, by its field, as it stands at Google and at Apple.
#[tokio::test]
async fn the_record_follows_an_edit_to_each_account() {
    use crate::contacts_sync::stored_where::{stored_where, State};
    let two = both().await;
    let dee = two.dee();
    let said = |sending: &[Acct]| -> Vec<(&'static str, Vec<State>)> {
        let sending: Vec<_> = sending.iter().map(|a| a.key()).collect();
        let stored = two
            .env
            .store
            .read(|c| stored_where(c, Some(dee), &sending).unwrap());
        assert_eq!(stored.places.len(), 2);
        let things = stored.things.into_iter();
        things
            .map(|t| (t.field, t.at.into_iter().map(|at| at.state).collect()))
            .collect()
    };
    // The accounts are listed in the order of their providers: Google's, then Apple's.
    let on = [GOOGLE, ACCOUNT];
    assert_eq!(said(&on), []);
    two.mail_in_pm("d@example.org");
    let both_wait = [("detail", vec![State::Waiting, State::Waiting])];
    assert_eq!(said(&on), both_wait);
    assert_eq!(two.google_pass().await.stop, None);
    assert_eq!(said(&on), [("detail", vec![State::Same, State::Waiting])]);
    // Sent to Apple, and the network goes with the answer.
    two.apple.fates(&[Fate::Lost]);
    two.apple.once("GET", 2, |book| book.offline = true);
    two.env.pass(&two.apple).await;
    two.apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    assert_eq!(
        said(&[GOOGLE]),
        [("detail", vec![State::Same, State::Unheard])]
    );
    two.settled().await;
    assert_eq!(said(&on), []);
    two.all_say("d@example.org");

    // Changed on both sides, it is asked about; and a star is Google's alone.
    two.mail_in_pm("dd@example.org");
    two.mail_at_google("g@example.org");
    two.env
        .store
        .read(|c| people::star_people(c, &[dee], true).unwrap());
    two.pass(true).await;
    let asked = [
        ("star", vec![State::Same, State::NotThere]),
        ("detail", vec![State::Asked, State::Same]),
    ];
    assert_eq!(said(&on), asked);
}

/// A field changed in all three is a question for each account. An answer to one is no answer to the
/// other; what it puts in PM is news to it.
#[tokio::test]
async fn a_field_changed_in_both_accounts_is_one_question_for_each() {
    for (first, second, end) in [
        (
            ConflictAnswer::KeepPm,
            ConflictAnswer::KeepPm,
            "pm@example.org",
        ),
        (
            ConflictAnswer::UseGoogle,
            ConflictAnswer::KeepPm,
            "g@example.org",
        ),
        (
            ConflictAnswer::KeepPm,
            ConflictAnswer::UseGoogle,
            "a@example.org",
        ),
        (
            ConflictAnswer::UseGoogle,
            ConflictAnswer::UseGoogle,
            "a@example.org",
        ),
    ] {
        let two = both().await;
        two.mail_in_pm("pm@example.org");
        two.mail_at_google("g@example.org");
        two.mail_at_apple("dee@example.org", "a@example.org");
        two.pass(true).await;
        two.nothing_sent();
        let asked = two.asking();
        assert_eq!(asked.len(), 2);
        let link = |provider: &str| asked.iter().find(|(p, _)| p == provider).unwrap().1;
        two.answer(link(PROVIDER_GOOGLE), first);
        two.settled().await;
        assert_eq!(
            two.asking(),
            [(ACCOUNT.provider.to_string(), link("icloud"))]
        );
        assert_eq!(two.apple.sent(), [], "its own question is still open");
        two.answer(link("icloud"), second);
        two.settled().await;
        assert!(two.asking().is_empty());
        two.all_say(end);
        two.google.writes();
        two.apple.sent();
        two.settled().await;
        two.nothing_sent();
    }
}

/// One account paused hears nothing until it is on again, and the other is not held up by it.
#[tokio::test]
async fn a_paused_account_catches_up_when_it_is_on_again() {
    let two = both().await;
    let pause = |since: Option<&str>| {
        let since = since.map(str::to_string);
        two.env
            .store
            .read(|c| contacts_accounts::set_paused_for(c, ACCOUNT, since).unwrap());
    };
    pause(Some("2026-12-18T10:00:00Z"));
    two.mail_in_pm("d@example.org");
    assert_eq!(two.google_pass().await.stop, None);
    assert_eq!(two.env.pass(&two.apple).await.stop, Some(Stop::Stopped));
    assert_eq!((two.google.writes().len(), two.apple.sent().len()), (1, 0));
    pause(None);
    assert_eq!(two.env.waiting().changes, 1);
    two.settled().await;
    two.all_say("d@example.org");
}

// --- labels in both ----------------------------------------------------------------------------------------

impl Two {
    /// The label's name and whether Dee is on it, in PM, at Google and at Apple: all three the same.
    fn clubs(&self, want: &[(&str, bool)]) {
        let want: Vec<(String, bool)> = want.iter().map(|(n, on)| (n.to_string(), *on)).collect();
        let on = self.env.labels_of("Dee Example");
        let here = self.env.labels().into_iter();
        let here: Vec<_> = here.map(|l| (l.clone(), on.contains(&l))).collect();
        assert_eq!(here, want, "in PM");
        let mut there = self.google.with(|w| {
            let names = w.groups.iter().filter(|g| !g.deleted);
            names.map(|g| g.name.clone()).collect::<Vec<_>>()
        });
        there.sort();
        let there = there.into_iter().map(|name| {
            let on = self.google.members(&name).unwrap().contains(&DEE_THERE);
            (name, on)
        });
        assert_eq!(there.collect::<Vec<_>>(), want, "at Google");
        let lists = self.apple.lists().into_iter();
        let lists: Vec<_> = lists
            .map(|(name, who)| (name, who.contains(&DEE.into())))
            .collect();
        assert_eq!(lists, want, "at Apple");
    }

    async fn quiet(&self) {
        self.settled().await;
        self.google.writes();
        self.apple.sent();
        self.settled().await;
        self.nothing_sent();
        assert!(self.env.questions().is_empty());
        for acct in [ACCOUNT, GOOGLE] {
            let waiting = self.env.store.read(|c| waiting_counts(c, acct).unwrap());
            assert_eq!(waiting, Waiting::default());
        }
    }

    fn google_group(&self, name: &str) -> String {
        self.google.with(|w| {
            let mut groups = w.groups.iter();
            let found = groups.find(|g| g.name == name && !g.deleted);
            found.unwrap().id.clone()
        })
    }
}

/// A label put on someone in both is a group in one and a list in the other, wherever it was made; so is
/// each change of it, wherever that came from.
#[tokio::test]
async fn a_label_goes_round_both_accounts() {
    let two = both().await;
    let dee = two.dee();
    two.env.put_on("From PM", &[dee]);
    two.settled().await;
    two.clubs(&[("From PM", true)]);

    // Made at one, and at the other.
    two.google.with(|w| w.put_group("g1", "At Google"));
    two.google.flip(DEE_THERE, "g1");
    two.settled().await;
    two.apple.put("l1", &list("list-1", "At Apple", &[DEE]));
    two.settled().await;
    let all = |on| [("At Apple", on), ("At Google", on), ("From PM", on)];
    two.clubs(&all(true));
    two.quiet().await;

    // Taken off each where it wasn't made.
    let from_pm = two.google_group("From PM");
    two.google.flip(DEE_THERE, &from_pm);
    two.google.flip(DEE_THERE, &two.google_group("At Apple"));
    let at_google = two.env.names(
        "SELECT external_id FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
          WHERE s.provider = 'icloud' AND l.name = 'At Google'",
    );
    two.apple.with(|b| {
        let card = b.cards[&at_google[0]].data.clone();
        let line = format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{DEE}\r\n");
        assert!(card.contains(&line));
        b.set(&at_google[0], &card.replace(&line, ""));
    });
    two.settled().await;
    two.clubs(&all(false));
    two.quiet().await;
}

/// Renamed in one account, a label's list in the other gets the name too: whichever it was, and whatever
/// order the two are read in.
#[tokio::test]
async fn a_label_renamed_in_one_account_is_renamed_in_the_other() {
    for google_first in [true, false] {
        let two = both().await;
        two.env.put_on("Tea", &[two.dee()]);
        two.quiet().await;
        let group = two.google_group("Tea");
        two.google.with(|w| w.put_group(&group, "Coffee"));
        two.pass(google_first).await;
        two.pass(google_first).await;
        two.clubs(&[("Coffee", true)]);
        two.quiet().await;
        let (path, card) = two.apple.with(|b| {
            let mut lists = b.cards.iter().filter(|(_, c)| c.data.contains("FN:Coffee"));
            let (path, card) = lists.next().unwrap();
            (path.clone(), card.data.clone())
        });
        two.apple
            .with(|b| b.set(&path, &card.replace("Coffee", "Cocoa")));
        two.pass(google_first).await;
        two.pass(google_first).await;
        two.clubs(&[("Cocoa", true)]);
        two.env.rename("Cocoa", "Water");
        two.settled().await;
        two.clubs(&[("Water", true)]);
        two.quiet().await;
    }
}

/// A label renamed or deleted in PM as any one request of an Apple pass arrives, with people to be read for
/// a list that changed: it ends with its new name, or gone, in all three, and never comes back by
/// the name it had when the pass began.
#[tokio::test]
async fn a_label_changed_while_an_apple_pass_reads_never_comes_back() {
    for deleted in [false, true] {
        for at in 0.. {
            let two = both().await;
            two.apple
                .put("ann", &person("ann-1", "Ann", "ann@example.org"));
            two.google.person(7, "Bob", &[]);
            two.settled().await;
            let sql = "SELECT person_id FROM person_sources WHERE external_id = 'people/c7'";
            two.env.put_on("Tea", &[two.dee(), two.env.n(sql)]);
            two.quiet().await;
            // Ann goes on the list on a phone, so everyone is read again, and Dee's card changes too.
            let tea = two.env.list_of("Tea");
            two.apple.with(|b| {
                let line = "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:ann-1\r\nEND:VCARD";
                let card = b.cards[&tea].data.replace("END:VCARD", line);
                b.set(&tea, &card);
            });
            two.apple.notes("dee", "Sings");
            two.env.note(two.env.who("ann"), "Plays");
            let asked = Arc::new(Mutex::new(0));
            let (store, so_far) = (two.env.store.clone(), asked.clone());
            two.apple.when(move |_, _| {
                let mut asked = so_far.lock().unwrap();
                if *asked == at {
                    store.read(|c| {
                        let label = groups::label_by_key(c, "tea").unwrap().unwrap();
                        if deleted {
                            people::delete_label(c, label).unwrap();
                        } else {
                            people::rename_label(c, label, "Cocoa").unwrap();
                        }
                    });
                }
                *asked += 1;
            });
            assert_eq!(two.env.pass(&two.apple).await.stop, None);
            two.apple.with(|b| b.meanwhile = None);
            if *asked.lock().unwrap() <= at {
                assert!(at > 5, "at each request of the pass");
                break;
            }
            two.settled().await;
            // Deleted before PM had read who is on it now, it is asked about first.
            if let Some((list, _)) = two.env.list_asked() {
                assert!(deleted, "at {at}");
                two.env
                    .answer_list(&list, ChangedDeleteAnswer::DeleteAnyway);
                two.settled().await;
            }
            let google = two.google.with(|w| {
                let live = w.groups.iter().filter(|g| !g.deleted);
                live.map(|g| g.name.clone()).collect::<Vec<_>>()
            });
            if deleted {
                assert_eq!(two.env.labels(), [""; 0], "at {at}");
                assert_eq!((google, two.apple.lists()), (vec![], vec![]), "at {at}");
            } else {
                assert_eq!(two.env.labels(), ["Cocoa"], "at {at}");
                assert_eq!(google, ["Cocoa"], "at {at}");
                let there = vec![DEE.to_string(), "ann-1".to_string()];
                assert_eq!(two.apple.lists(), [("Cocoa".into(), there)], "at {at}");
                assert_eq!(two.google.members("Cocoa"), Some(vec![DEE_THERE, 7]));
                assert_eq!(two.env.n("SELECT COUNT(*) FROM person_labels"), 3);
            }
            two.quiet().await;
        }
    }
}

/// A label deleted in PM goes from both; and when one of the two has changed since, that one is asked about
/// alone. Deleted in one account, it is that account's question, and the other goes on as it was.
#[tokio::test]
async fn a_label_deleted_on_one_side_is_each_accounts_own_business() {
    let two = both().await;
    let dee = two.dee();
    two.env.put_on("Tea", &[dee]);
    two.quiet().await;
    two.env.delete("Tea");
    two.settled().await;
    two.clubs(&[]);
    two.quiet().await;

    two.env.put_on("Tea", &[dee]);
    two.quiet().await;
    let path = two
        .env
        .names("SELECT external_id FROM label_sources WHERE provider = 'icloud'");
    two.env.delete("Tea");
    two.apple.with(|b| {
        let card = b.cards[&path[0]].data.clone();
        let more = "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:somebody\r\nEND:VCARD";
        b.set(&path[0], &card.replace("END:VCARD", more));
    });
    two.settled().await;
    assert_eq!(two.google.members("Tea"), None);
    assert_eq!(two.env.list_asked(), Some((path[0].clone(), "Tea".into())));
    assert_eq!(two.env.questions().len(), 1);
    assert!(two.env.labels().is_empty());
    // Kept, it is a label, and so a list in both.
    two.env
        .answer_list(&path[0], ChangedDeleteAnswer::KeepThere);
    two.settled().await;
    two.clubs(&[("Tea", true)]);
    two.quiet().await;

    // Google's group goes. PM keeps the label, to itself as far as Google goes; Apple hears no word of it.
    let group = two.google_group("Tea");
    two.google.with(|w| w.drop_group(&group));
    two.settled().await;
    let label = match &two.env.questions()[..] {
        [ChangeItem::LabelDeleted {
            provider, label_id, ..
        }] => {
            assert_eq!(provider, PROVIDER_GOOGLE);
            *label_id
        }
        _ => panic!("one question"),
    };
    let answer = |answer| {
        let mut done = Ok(());
        two.env
            .tx(|tx| done = answers::answer_label_deleted(tx, GOOGLE, label, answer));
        done
    };
    assert!(
        answer(answers::LabelDeletedAnswer::DeleteInPm).is_err(),
        "it is a list at Apple still"
    );
    answer(answers::LabelDeletedAnswer::KeepInPmOnly).unwrap();
    two.quiet().await;
    assert_eq!(two.apple.lists()[0].1.len(), 2);
    two.env.take_off("Tea", &[dee]);
    two.env.rename("Tea", "Coffee");
    two.settled().await;
    assert_eq!(
        two.apple.lists(),
        [("Coffee".into(), vec!["somebody".into()])]
    );
    assert_eq!(two.google.writes(), [""; 0]);
}

/// Two labels made one because Google gave one the other's name, each with a list of its own at Apple:
/// the list of the one that goes is deleted there like any deleted label's, and nobody is off anything.
#[tokio::test]
async fn two_labels_merged_leave_one_list_at_apple() {
    for changed in [false, true] {
        let two = both().await;
        two.apple
            .put("ann", &person("ann-1", "Ann", "ann@example.org"));
        two.settled().await;
        two.env.put_on("Tea", &[two.dee()]);
        two.env.put_on("Coffee", &[two.env.who("ann")]);
        two.settled().await;
        assert_eq!(two.google.members("Coffee"), None, "nobody there has it");
        let tea = two.google_group("Tea");
        two.google.with(|w| w.put_group(&tea, "Coffee"));
        two.settled().await;
        let label = match &two.env.questions()[..] {
            [ChangeItem::LabelCollides {
                label_id,
                can_merge: true,
                also_deletes,
                ..
            }] => {
                // Apple has a list for each of the two, so the question says its spare one goes.
                let apple = answers::ListAt {
                    provider: ACCOUNT.provider.into(),
                    acct: ACCOUNT.email.into(),
                };
                assert_eq!(also_deletes, &[apple]);
                *label_id
            }
            _ => panic!("one question"),
        };
        let tea = two.env.list_of("Tea");
        if changed {
            two.apple.with(|b| {
                let card = b.cards[&tea]
                    .data
                    .replace("END:VCARD", "X-ODD:1\r\nEND:VCARD");
                b.set(&tea, &card);
            });
        }
        two.env.tx(|tx| {
            answers::answer_label_collision(tx, GOOGLE, label, answers::CollisionAnswer::MergeThem)
                .unwrap()
        });
        two.settled().await;
        if changed {
            // Not without asking, when it has changed since.
            assert_eq!(two.env.list_asked(), Some((tea.clone(), "Tea".into())));
            two.env.answer_list(&tea, ChangedDeleteAnswer::DeleteAnyway);
            two.settled().await;
        }
        assert_eq!(two.env.labels(), ["Coffee"]);
        assert_eq!(two.google.members("Coffee"), Some(vec![DEE_THERE]));
        let mut there = vec![DEE.to_string(), "ann-1".to_string()];
        there.sort();
        let mut lists = two.apple.lists();
        lists.iter_mut().for_each(|(_, who)| who.sort());
        assert_eq!(lists, [("Coffee".to_string(), there)]);
        two.quiet().await;
    }
}

/// Two labels made one, where the other account has a list for the label that goes and none for the one that
/// stays: kept in PM only there, or deleted there with the question still open. Its one list is not
/// deleted: it becomes the list of the label that stays, whichever account asked.
#[tokio::test]
async fn two_labels_merged_leave_the_one_list_an_account_has() {
    for google_asks in [true, false] {
        for answered in [true, false] {
            let what = format!("Google asks {google_asks}, answered {answered}");
            let two = both().await;
            two.apple
                .put("ann", &person("ann-1", "Ann", "ann@example.org"));
            two.google.person(7, "Bob", &[]);
            two.settled().await;
            two.env.put_on("Tea", &[two.dee()]);
            // Coffee is on somebody only the other account has.
            let bob = "SELECT person_id FROM person_sources WHERE external_id = 'people/c7'";
            let (other, theirs) = if google_asks {
                (ACCOUNT, two.env.who("ann"))
            } else {
                (GOOGLE, two.env.n(bob))
            };
            two.env.put_on("Coffee", &[theirs]);
            two.settled().await;
            if google_asks {
                let list = two.env.list_of("Coffee");
                two.apple.with(|b| b.drop_card(&list));
            } else {
                let group = two.google_group("Coffee");
                two.google.with(|w| w.drop_group(&group));
            }
            two.settled().await;
            if answered {
                let label = two
                    .env
                    .n("SELECT id FROM contact_labels WHERE name = 'Coffee'");
                let answer = answers::LabelDeletedAnswer::KeepInPmOnly;
                two.env
                    .tx(|tx| answers::answer_label_deleted(tx, other, label, answer).unwrap());
            }
            // The account that asks gives Tea the name.
            if google_asks {
                let tea = two.google_group("Tea");
                two.google.with(|w| w.put_group(&tea, "Coffee"));
            } else {
                let tea = two.env.list_of("Tea");
                two.apple.with(|b| {
                    let card = b.cards[&tea].data.replace("Tea", "Coffee");
                    b.set(&tea, &card);
                });
            }
            two.settled().await;
            let asked = two.env.questions().into_iter().find_map(|q| match q {
                ChangeItem::LabelCollides {
                    label_id,
                    can_merge,
                    also_deletes,
                    ..
                } => {
                    assert!(can_merge, "{what}");
                    assert_eq!(also_deletes, [], "{what}: nothing is said to go");
                    Some(label_id)
                }
                _ => None,
            });
            let asks = if google_asks { GOOGLE } else { ACCOUNT };
            let merge = answers::CollisionAnswer::MergeThem;
            two.env
                .tx(|tx| answers::answer_label_collision(tx, asks, asked.unwrap(), merge).unwrap());
            two.settled().await;
            assert_eq!(two.env.labels(), ["Coffee"], "{what}");
            let (mut google, mut apple) = (vec![DEE_THERE], vec![DEE.to_string()]);
            if google_asks {
                apple.push("ann-1".into());
            } else {
                google.push(7);
            }
            assert_eq!(two.google.members("Coffee"), Some(google), "{what}");
            assert_eq!(two.google.members("Tea"), None, "{what}");
            assert_eq!(two.apple.lists(), [("Coffee".into(), apple)], "{what}");
            two.quiet().await;
        }
    }
}

/// Each account's own Lists choice: a label is sent only to the one that keeps its lists in sync.
#[tokio::test]
async fn a_label_goes_only_where_the_lists_are_kept() {
    let two = both().await;
    let choose = |acct, mode| {
        two.env.tx(|tx| {
            super::super::super::super::choices::set_lists(tx, acct, mode, false).unwrap();
        })
    };
    choose(GOOGLE, ListsMode::Off);
    two.env.put_on("Tea", &[two.dee()]);
    two.settled().await;
    assert_eq!(two.google.members("Tea"), None);
    assert_eq!(
        two.apple.lists(),
        [("Tea".to_string(), vec![DEE.to_string()])]
    );
    choose(ACCOUNT, ListsMode::Off);
    choose(GOOGLE, ListsMode::Keep);
    two.env.rename("Tea", "Coffee");
    two.settled().await;
    assert_eq!(two.google.members("Coffee"), Some(vec![DEE_THERE]));
    assert_eq!(two.apple.lists()[0].0, "Tea");
    choose(ACCOUNT, ListsMode::Keep);
    two.settled().await;
    two.clubs(&[("Coffee", true)]);
    two.quiet().await;
}

// --- two contacts of one person on one account ---------------------------------------------------------------

/// Two cards of one Apple account that are one person in PM, once the user has merged them.
async fn merged_cards() -> (Env, Apple) {
    let (env, apple) = (env(), Apple::default());
    let plain = "EMAIL;type=INTERNET;type=HOME:dee@example.org\r\n";
    for (name, uid) in [("dee", DEE), ("twin", CY)] {
        let card = person(uid, "Dee", "dee@example.org");
        apple.put(name, &card.replace(plain, &apple_mail("dee@example.org")));
    }
    assert!(env.pass(&apple).await.stop.is_none());
    env.choose_sending(Some(Choice::On));
    let (dee, twin) = (env.who("dee"), env.who("twin"));
    env.store.read(|c| {
        people::merge::merge_people(c, dee, twin, &people::merge::MergeChoices::default()).unwrap();
    });
    env.settled(&apple).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!((env.who("dee"), env.who("twin")), (dee, dee));
    apple.sent();
    (env, apple)
}

/// Each of the two is a link of its own: an edit goes to both as the same edit, a change of one goes on to
/// the other, and what is agreed with one says nothing of what the other still has to hear.
#[tokio::test]
async fn two_cards_of_one_person_on_one_account_are_two_links() {
    let (env, apple) = merged_cards().await;
    let dee = env.who("dee");
    let both_say = |address: &str| {
        for name in ["dee", "twin"] {
            let card = apple.text(name);
            assert!(card.contains(&apple_mail(address)), "{name}: {card}");
            assert_eq!(card.matches("EMAIL").count(), 1, "{name}");
        }
        let mails = env.names("SELECT value FROM person_details WHERE kind = 'email'");
        assert_eq!(mails, [address]);
    };
    both_say("dee@example.org");
    // Edited twice while one card is out of reach: the other settles alone, each time.
    env.save(dee, |d| d.details[0].value = "d@example.org".into());
    apple.with(|b| b.broken = vec!["/twin.vcf".into()]);
    env.pass(&apple).await;
    env.save(dee, |d| d.details[0].value = "dd@example.org".into());
    env.pass(&apple).await;
    apple.with(|b| b.broken.clear());
    env.settled(&apple).await;
    both_say("dd@example.org");

    for (name, was, address) in [
        ("dee", "dd@example.org", "one@example.org"),
        ("twin", "one@example.org", "two@example.org"),
    ] {
        apple.sent();
        let card = apple.text(name);
        apple.put(name, &card.replace(&apple_mail(was), &apple_mail(address)));
        env.settled(&apple).await;
        both_say(address);
        assert_eq!(apple.sent().len(), 1, "the other alone");
    }
    apple.quiet(&env).await;

    // Both changed at once, each its own way, is a question, and its answer goes to both.
    for (name, address) in [("dee", "a@example.org"), ("twin", "b@example.org")] {
        let card = apple.text(name);
        apple.put(
            name,
            &card.replace(&apple_mail("two@example.org"), &apple_mail(address)),
        );
    }
    env.settled(&apple).await;
    assert_eq!(apple.sent(), []);
    let (source, which) = match &env.questions()[..] {
        [ChangeItem::Conflicts {
            source_id,
            conflicts,
            ..
        }] => {
            let c = &conflicts[0];
            let which = ConflictRef {
                field: c.field.clone(),
                item_key: c.item_key.clone(),
                attribute: c.attribute.clone(),
            };
            (*source_id, which)
        }
        _ => panic!("one question"),
    };
    env.tx(|tx| {
        answers::answer_conflict(tx, source, &which, ConflictAnswer::UseGoogle).unwrap();
    });
    env.settled(&apple).await;
    let mails = env.names("SELECT value FROM person_details WHERE kind = 'email'");
    both_say(&mails[0]);
    assert_eq!(apple.sent().len(), 1);
    apple.quiet(&env).await;
}

/// Two emails changed at once on one card, each told by its label, are two emails edited: the other card and
/// Google keep what PM has no word for about each. Two with one label could be either way round, so they
/// stay two removed and two added, and nothing the user sees is lost.
#[tokio::test]
async fn two_emails_changed_at_once_stay_the_emails_they_are() {
    for alike in [false, true] {
        let two = both().await;
        let second = if alike { "HOME" } else { "WORK" };
        let kind = second.to_lowercase();
        let line =
            |address: &str| format!("EMAIL;type=INTERNET;type={second};X-ODD=2:{address}\r\n");
        let card = two.apple.text("dee");
        let one = apple_mail("dee@example.org");
        let with_both = card.replace(&one, &format!("{one}{}", line("w@example.org")));
        two.apple.put("dee", &with_both);
        two.settled().await;
        two.google.with(|w| {
            w.change(DEE_THERE, |c| {
                let mut mails = google_mails("dee@example.org");
                let more =
                    json!({ "value": "w@example.org", "type": kind, "displayName": "Dee two" });
                mails.as_array_mut().unwrap().push(more);
                c.mails = Some(mails);
            })
        });
        two.settled().await;
        two.google.writes();
        two.apple.sent();

        let new = two.apple.text("dee");
        let new = new.replace(":dee@example.org\r\n", ":dee2@example.org\r\n");
        two.apple
            .put("dee", &new.replace(":w@example.org", ":w2@example.org"));
        two.settled().await;
        let mut mails = two
            .env
            .names("SELECT value FROM person_details WHERE kind = 'email'");
        mails.sort();
        assert_eq!(mails, ["dee2@example.org", "w2@example.org"], "{alike}");
        let there = two.google.with(|w| w.contact(DEE_THERE).mails.clone());
        let there = there.unwrap();
        let named = |at: usize| (there[at]["value"].clone(), there[at]["displayName"].clone());
        assert_eq!(there.as_array().unwrap().len(), 2, "{alike}");
        if !alike {
            assert_eq!(named(0), (json!("dee2@example.org"), json!("Dee at home")));
            assert_eq!(named(1), (json!("w2@example.org"), json!("Dee two")));
        }
        assert_eq!((two.google.writes().len(), two.apple.sent().len()), (1, 0));
        assert!(two.asking().is_empty(), "{alike}");
    }
}

/// Their labels too: a label is a place on the list for each card, and either card taken off the list on a
/// phone takes the person, and so the other card, off it.
#[tokio::test]
async fn a_label_of_someone_with_two_cards_names_both() {
    let (env, apple) = merged_cards().await;
    env.put_on("Tea", &[env.who("dee")]);
    env.settled(&apple).await;
    let mut both = vec![DEE.to_string(), CY.to_string()];
    both.sort();
    assert_eq!(apple.lists(), [("Tea".to_string(), both)]);
    apple.quiet(&env).await;
    let path = env.names("SELECT external_id FROM label_sources").remove(0);
    apple.with(|b| {
        let card = b.cards[&path].data.clone();
        let line = format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{CY}\r\n");
        b.set(&path, &card.replace(&line, ""));
    });
    env.settled(&apple).await;
    assert!(env.labels_of("Dee Example").is_empty());
    assert_eq!(apple.lists(), [("Tea".to_string(), vec![])]);
    apple.sent();
    apple.quiet(&env).await;
}

/// Each of the two has a switch of its own, and the delete that goes with it is of that contact alone,
/// whichever of the two it is. A switch is only ever of the person's own link on the account named.
#[tokio::test]
async fn the_switch_of_one_of_two_contacts_leaves_the_other_alone() {
    let of = |env: &Env, at: &str| {
        env.n(&format!(
            "SELECT id FROM person_sources WHERE external_id = '{at}'"
        ))
    };
    let state = |env: &Env, link: i64| {
        env.names(&format!(
            "SELECT state FROM person_sources WHERE id = {link}"
        ))
        .remove(0)
    };
    let switch = |env: &Env, person, acct, link, on, delete| {
        env.tx(|tx| answers::switch_link(tx, person, acct, Some(link), on, delete).unwrap());
    };
    for (gone, stays) in [("dee", "twin"), ("twin", "dee")] {
        let (env, apple) = merged_cards().await;
        let dee = env.who("dee");
        let (one, other) = (of(&env, &path_of(gone)), of(&env, &path_of(stays)));
        switch(&env, dee, ACCOUNT, one, false, true);
        assert_eq!(state(&env, one), "pending_delete", "{gone}");
        assert_eq!(state(&env, other), "linked", "{gone}");
        // Back on, and off without the tick, it is the same one.
        switch(&env, dee, ACCOUNT, one, true, false);
        switch(&env, dee, ACCOUNT, one, false, false);
        assert_eq!(state(&env, one), "local_only", "{gone}");
        switch(&env, dee, ACCOUNT, one, true, false);
        switch(&env, dee, ACCOUNT, one, false, true);
        env.settled(&apple).await;
        assert_eq!(apple.sent(), [Req::Delete(path_of(gone))]);
        // The other still hears of PM's edits.
        env.note(dee, "Still here");
        env.settled(&apple).await;
        assert!(apple.text(stays).contains("NOTE:Still here\r\n"), "{gone}");
    }

    let two = both().await;
    two.google.person(2, "Dee", &[]);
    two.settled().await;
    let (env, dee) = (&two.env, two.dee());
    let twin = env.n("SELECT person_id FROM person_sources WHERE external_id = 'people/c2'");
    let links = [of(env, "people/c1"), of(env, "people/c2")];
    let refused = |link, acct| {
        env.tx(|tx| {
            assert!(answers::switch_link(tx, dee, acct, Some(link), false, true).is_err());
        });
    };
    refused(links[1], GOOGLE); // Somebody else's, for now.
    refused(links[0], ACCOUNT); // Hers, on another account.
    env.store.read(|c| {
        people::merge::merge_people(c, dee, twin, &people::merge::MergeChoices::default()).unwrap();
    });
    switch(env, dee, GOOGLE, links[1], false, false);
    assert_eq!(state(env, links[0]), "linked");
    assert_eq!(state(env, links[1]), "local_only");
}

/// The same on Google: a change of one of someone's two contacts goes on to the other.
#[tokio::test]
async fn two_contacts_of_one_person_at_google_hear_of_each_other() {
    let two = both().await;
    two.google.person(2, "Dee", &[]);
    two.settled().await;
    let twin = two
        .env
        .n("SELECT person_id FROM person_sources WHERE external_id = 'people/c2'");
    let (dee, choices) = (two.dee(), people::merge::MergeChoices::default());
    two.env.store.read(|c| {
        people::merge::merge_people(c, dee, twin, &choices).unwrap();
    });
    two.settled().await;
    two.google.writes();
    two.apple.sent();
    two.google
        .with(|w| w.change(2, |c| c.notes = "From the twin".into()));
    two.settled().await;
    let notes = |n| two.google.with(|w| w.contact(n).notes.clone());
    assert_eq!([notes(1), notes(2)], ["From the twin", "From the twin"]);
    assert!(two.apple.text("dee").contains("NOTE:From the twin\r\n"));
    assert_eq!((two.google.writes().len(), two.apple.sent().len()), (1, 1));
}

const OLD_LINK: &str = "x-apple:dee";
const LINK: &str = "https://www.instagram.com/dee/";
/// A line that reads as written, and the iPhone's own, which PM 3.235.1 read the same way.
const URL_LINE: &str = "item1.URL:x-apple:dee\r\nitem1.X-ABLabel:Instagram\r\n";
const SOCIAL_LINE: &str = "X-SOCIALPROFILE;type=Instagram;x-user=dee:x-apple:dee\r\n";

fn links_in_pm(env: &Env) -> Vec<String> {
    env.names("SELECT value FROM person_details WHERE kind = 'web'")
}

/// The stored copies as PM 3.235.1 left them over the iPhone's line: the card's version doesn't
/// move, so nothing reads it again by itself.
fn to_the_iphone_s_line(apple: &Apple) {
    apple.with(|b| {
        let card = b.cards.get_mut(&path_of("dee")).unwrap();
        assert!(card.data.contains(URL_LINE), "{}", card.data);
        card.data = card.data.replace(URL_LINE, SOCIAL_LINE);
    });
}

fn with_url_line(apple: &Apple) {
    let card = apple.text("dee");
    let end = format!("{URL_LINE}END:VCARD");
    apple.put("dee", &card.replace("END:VCARD", &end));
}

fn copies(env: &Env, provider: &str) -> String {
    let sql = format!("SELECT snapshot FROM person_sources WHERE provider = '{provider}'");
    env.names(&sql).remove(0)
}

fn repair(env: &Env) -> usize {
    env.store
        .read(|c| people::social::repair_stored(c).unwrap())
}

/// Someone in both, whose iPhone line PM 3.235.1 kept as written and sent on to Google.
#[tokio::test]
async fn putting_an_old_social_line_right_sends_nothing_and_asks_nothing() {
    let two = both().await;
    with_url_line(&two.apple);
    two.google.with(|w| {
        let urls = json!([{ "value": OLD_LINK, "type": "Instagram" }]);
        w.change(DEE_THERE, |c| c.urls = Some(urls));
    });
    two.settled().await;
    two.google.writes();
    two.apple.sent();
    to_the_iphone_s_line(&two.apple);
    assert_eq!(links_in_pm(&two.env), [OLD_LINK]);
    let google_holds = copies(&two.env, "google");
    let quiet = |two: &Two| {
        two.nothing_sent();
        assert!(two.asking().is_empty());
        assert_eq!(links_in_pm(&two.env), [LINK]);
    };

    assert_eq!(repair(&two.env), 1, "the row alone");
    assert_eq!(copies(&two.env, "google"), google_holds);
    assert_eq!(
        two.env
            .n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0
    );
    two.settled().await;
    quiet(&two);

    // The card is read again: the same link there as in PM.
    let card = two.apple.text("dee");
    two.apple.put("dee", &card);
    two.settled().await;
    quiet(&two);
    assert!(copies(&two.env, "icloud").contains(LINK));
    assert!(copies(&two.env, "google").contains(OLD_LINK));

    // So is Google's contact, after something else of theirs changed.
    two.google
        .with(|w| w.change(DEE_THERE, |c| c.notes = "Met at the fair".into()));
    two.settled().await;
    assert_eq!(two.google.writes(), [""; 0]);
    assert!(two.asking().is_empty());
    assert_eq!(links_in_pm(&two.env), [LINK]);
    two.apple.sent();
    assert!(two.apple.text("dee").contains(SOCIAL_LINE));

    // PM's next send for another reason takes the link to Google, with nothing to ask.
    two.mail_in_pm("d@example.org");
    two.pass(true).await;
    two.settled().await;
    let urls = two.google.with(|w| w.contact(DEE_THERE).urls.clone());
    assert_eq!(urls.unwrap()[0]["value"], LINK);
    assert!(two.asking().is_empty());
    assert_eq!(links_in_pm(&two.env), [LINK]);
    assert!(two.apple.text("dee").contains(SOCIAL_LINE));
}

/// Someone in iCloud alone: the copy is put right too, so deleting the link takes it off the card
/// and it does not come back.
#[tokio::test]
async fn an_old_social_line_put_right_can_be_deleted_for_good() {
    let env = env();
    let apple = Apple::default();
    apple.put("dee", &person(DEE, "Dee", "dee@example.org"));
    with_url_line(&apple);
    assert!(env.pass(&apple).await.stop.is_none());
    env.store
        .read(|c| contacts_accounts::set_writing_choice_for(c, ACCOUNT, Some(Choice::On)).unwrap());
    assert!(env.pass(&apple).await.stop.is_none());
    to_the_iphone_s_line(&apple);
    apple.sent();

    assert_eq!(repair(&env), 2, "the row and the copy");
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.sent(), []);
    assert_eq!(links_in_pm(&env), [LINK]);

    let dee = env.who("dee");
    env.tx(|tx| {
        let watch = people::outbox::Watch::begin(tx, &[dee]).unwrap();
        tx.execute("DELETE FROM person_details WHERE kind = 'web'", [])
            .unwrap();
        watch.finish(tx).unwrap();
    });
    for _ in 0..2 {
        assert!(env.pass(&apple).await.stop.is_none());
    }
    assert_eq!(apple.sent().len(), 1);
    assert!(!apple.text("dee").contains("x-apple:"));
    assert_eq!(links_in_pm(&env), [""; 0]);
    assert!(env.questions().is_empty());
}
