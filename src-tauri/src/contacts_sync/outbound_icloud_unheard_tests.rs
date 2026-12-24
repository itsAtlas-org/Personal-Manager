// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What happens to a write whose answer PM never hears, or that Apple turns away, when the user carries on
//! meanwhile: people merged, things put back as they were, cards that were there before. Everything runs
//! whole passes on the scripted address book, like [`super`]. Every person is invented.

use super::*;

/// Two people merged into one, by the name of the one who stays.
fn merge(store: &TestStore, into: i64, from: i64) {
    store.read(|c| {
        let choices = people::merge::MergeChoices {
            name: Some(people::merge::Side::Survivor),
            ..Default::default()
        };
        people::merge::merge_people(c, into, from, &choices).unwrap();
    });
}

/// A create sent and never heard about: `landed` or not, PM couldn't look.
async fn unheard_create(env: &Env, apple: &Apple, person: i64, landed: bool) {
    env.add(person);
    apple.fates(&[if landed { Fate::Lost } else { Fate::Dropped }]);
    // The first request after the write that nobody answers.
    let put = Mutex::new(false);
    apple.when(move |book, seen| {
        let mut put = put.lock().unwrap();
        book.offline |= *put;
        *put |= seen.method == "PUT";
    });
    assert!(env.pass(apple).await.stop == Some(Stop::Offline));
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
}

/// Someone whose create was never heard about is merged into someone else. The card is named after the one
/// who went, and it is that card that is looked for: there, it is the survivor's; not there, one is made,
/// and none for a survivor who has a card already.
#[tokio::test]
async fn merging_someone_whose_create_is_unanswered_makes_no_second_card() {
    for (landed, has_one) in [(true, false), (false, false), (true, true), (false, true)] {
        let what = format!("landed {landed}, has one {has_one}");
        let (env, apple) = sending().await;
        let (cy, uid) = pm_person(&env, "Cy");
        env.note(cy, "From Cy");
        unheard_create(&env, &apple, cy, landed).await;
        let into = if has_one {
            env.who("dee")
        } else {
            pm_person(&env, "Ann").0
        };
        merge(&env.store, into, cy);
        apple.sent();
        for full in [false, false, true, false] {
            noted_pass(&env, &apple, full).await;
        }
        let cards = usize::from(landed || !has_one);
        assert_eq!(apple.with(|b| b.cards.len()), 3 + cards, "{what}");
        assert_eq!(apple.has(&uid), cards == 1, "{what}");
        let links = "SELECT COUNT(*) FROM person_sources WHERE state = 'linked' AND person_id = ";
        let links = env.n(&format!("{links}{into}"));
        assert_eq!(links as usize, cards + usize::from(has_one), "{what}");
        let people = 3 - i64::from(has_one);
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), people, "{what}");
        assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
        if cards == 1 {
            assert!(apple.text(&uid).contains("From Cy"), "{what}");
        }
        assert!(env.questions().is_empty(), "{what}");
    }
}

/// Merged while the create is on its way, with an answer that arrives: the card is the survivor's. Turned
/// away instead, no second one is sent for a survivor who has a card.
#[tokio::test]
async fn a_merge_while_a_create_is_out_loses_nothing_and_doubles_nobody() {
    for refused in [false, true] {
        let (env, apple) = sending().await;
        let (dee, (cy, uid)) = (env.who("dee"), pm_person(&env, "Cy"));
        env.add(cy);
        if refused {
            apple.fates(&[Fate::Refused(423)]);
        }
        let pm = env.store.clone();
        apple.once("PUT", 1, move |_| merge(&pm, dee, cy));
        let end = env.pass(&apple).await;
        assert_eq!(end.stop, None, "{refused}");
        apple.with(|b| b.meanwhile = None);
        for _ in 0..3 {
            assert_eq!(env.pass(&apple).await.stop, None);
        }
        assert_eq!(apple.has(&uid), !refused);
        let links = env.n("SELECT COUNT(*) FROM person_sources WHERE provider = 'icloud'");
        assert_eq!(links, if refused { 2 } else { 3 });
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
        assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
    }
}

/// A card that was there before PM's create is nobody's answer to it: what it says and PM doesn't is asked
/// about, however little PM got to hear.
#[tokio::test]
async fn a_card_there_before_the_create_is_never_taken_for_pms_own() {
    #[derive(Debug, PartialEq)]
    enum How {
        /// PM's create is turned away, and the network goes before the card can be read.
        Refused,
        /// It never arrives, and the card deleted before is put back on icloud.com.
        PutBack,
        /// A card of the person's id that PM never made a link for.
        Stranger,
    }
    for how in [How::Refused, How::PutBack, How::Stranger] {
        let (env, apple) = sending().await;
        let (cy, uid) = pm_person(&env, "Cy");
        env.note(cy, "First");
        let old = if how == How::Stranger {
            person(&uid, "Cy", "cy@example.org").replace("END:", "NOTE:First\r\nEND:")
        } else {
            env.add(cy);
            env.pass(&apple).await;
            let old = apple.text(&uid);
            apple.remove(&uid);
            env.pass(&apple).await;
            let source = env.source(cy);
            env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::KeepInPmOnly).unwrap());
            old
        };
        env.note(cy, "Second");
        if how != How::PutBack {
            apple.put(&uid, &old);
            // Read by no pass until PM has sent.
            env.add(cy);
            apple.once("GET", 1, |book| book.offline = true);
            assert!(
                env.pass(&apple).await.stop == Some(Stop::Offline),
                "{how:?}"
            );
            apple.with(|b| (b.offline, b.meanwhile) = (false, None));
        } else {
            unheard_create(&env, &apple, cy, false).await;
            apple.put(&uid, &old);
        }
        for _ in 0..3 {
            env.pass(&apple).await;
        }
        assert_eq!(env.notes_in_pm(cy), "Second", "{how:?}");
        assert!(apple.text(&uid) == old, "{how:?}");
        assert_eq!(env.questions().len(), 1, "{how:?}");
    }
}

/// What was about to go stays noted only while PM can't know whether it went. Turned away, it never
/// did: an email PM then puts back as it was is no change of PM's, and Apple's new one is the one there is.
/// Unheard of, nobody can tell, and the user is asked. Either way it is one email.
#[tokio::test]
async fn an_email_put_back_after_a_write_that_failed_is_still_one_email() {
    for fate in [
        Fate::Refused(412),
        Fate::Refused(403),
        Fate::Refused(423),
        Fate::Dropped,
    ] {
        let (env, apple) = sending().await;
        let dee = env.who("dee");
        let mail = |to: &str| env.save(dee, |d| d.details[0].value = to.into());
        mail("d@example.org");
        // (A 412 is tried once more in the same pass.)
        apple.fates(&[fate, fate]);
        if fate == Fate::Dropped {
            apple.once("PUT", 1, |b| b.silent = vec!["/dee.vcf".into()]);
        }
        env.pass(&apple).await;
        apple.with(|b| (b.meanwhile = None, b.silent.clear(), b.fates.clear()));
        mail("dee@example.org");
        let theirs = apple
            .text("dee")
            .replace("dee@example.org", "x@example.org");
        apple.put("dee", &theirs);
        for _ in 0..3 {
            env.pass(&apple).await;
        }
        let mails = env.names(
            "SELECT value FROM person_details WHERE kind = 'email' AND person_id IN \
                                (SELECT id FROM people WHERE given_name = 'Dee')",
        );
        assert_eq!(mails.len(), 1, "{fate:?}: {mails:?}");
        assert!(apple.text("dee") == theirs, "{fate:?}");
        if fate == Fate::Dropped {
            assert_eq!(
                (mails[0].as_str(), env.questions().len()),
                ("dee@example.org", 1)
            );
        } else {
            assert_eq!(
                (mails[0].as_str(), env.questions().len()),
                ("x@example.org", 0)
            );
        }
    }
}

fn switch(env: &Env, person: i64, on: bool) {
    env.tx(|tx| answers::switch_person(tx, person, ACCOUNT, on, false).unwrap());
}

/// Someone is switched off and on again, by their record or by adding them, while nobody has heard what
/// became of their create. It is that create PM goes on waiting for, whatever happens to them meanwhile:
/// there is one card, and what the user wrote since stands.
#[tokio::test]
async fn someone_off_and_on_while_their_create_is_unanswered_is_still_awaited() {
    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Meanwhile {
        Nothing,
        Merged,
        Edited,
        /// A pass finds the card while they are off.
        Found,
    }
    for landed in [true, false] {
        for how in [
            Meanwhile::Nothing,
            Meanwhile::Merged,
            Meanwhile::Edited,
            Meanwhile::Found,
        ] {
            for added in [false, true] {
                let what = format!("landed {landed}, {how:?}, added {added}");
                let (env, apple) = sending().await;
                let (cy, uid) = pm_person(&env, "Cy");
                env.note(cy, "First");
                unheard_create(&env, &apple, cy, landed).await;
                switch(&env, cy, false);
                let mut who = cy;
                match how {
                    Meanwhile::Nothing => {}
                    Meanwhile::Merged => {
                        who = pm_person(&env, "Ann").0;
                        merge(&env.store, who, cy);
                    }
                    Meanwhile::Edited => env.note(cy, "Second"),
                    Meanwhile::Found => assert_eq!(env.pass(&apple).await.stop, None),
                }
                if added {
                    env.add(who);
                } else {
                    switch(&env, who, true);
                }
                // Nor is the next write heard, or what is asked after it.
                apple.fates(&[Fate::Lost]);
                let put = Mutex::new(false);
                apple.when(move |book, seen| {
                    let mut put = put.lock().unwrap();
                    book.offline |= *put;
                    *put |= seen.method == "PUT";
                });
                env.pass(&apple).await;
                apple.with(|b| (b.offline, b.meanwhile) = (false, None));
                apple.with(|b| b.fates.clear());
                for full in [false, true, false] {
                    noted_pass(&env, &apple, full).await;
                }
                assert_eq!(apple.with(|b| b.cards.len()), 4, "{what}");
                assert!(apple.has(&uid), "{what}");
                assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3, "{what}");
                let note = if how == Meanwhile::Edited {
                    "Second"
                } else {
                    "First"
                };
                assert!(env.notes_in_pm(who).contains(note), "{what}");
                let line = format!("NOTE:{}\r\n", env.notes_in_pm(who));
                assert!(apple.text(&uid).contains(&line), "{what}");
                assert!(env.questions().is_empty(), "{what}");
                assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
            }
        }
    }
}

/// A create that is waiting to go, though PM still knows where one of theirs went: whatever put it back in
/// line, the card there may be that first one. So what is sent now is noted as only sent, and an older
/// note on the card is asked about, not taken for news.
#[tokio::test]
async fn a_create_in_line_again_after_one_that_went_is_sent_as_a_second() {
    let (env, apple) = sending().await;
    let (cy, uid) = pm_person(&env, "Cy");
    env.note(cy, "First");
    unheard_create(&env, &apple, cy, true).await;
    env.tx(|tx| {
        let sql =
            "UPDATE person_sources SET dirty_at = 'now', synced_at = NULL WHERE person_id = ?1";
        assert_eq!(tx.execute(sql, [cy]).unwrap(), 1);
    });
    env.note(cy, "Second");
    apple.fates(&[Fate::Dropped]);
    apple.once("GET", 1, |b| b.offline = true);
    assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
    for _ in 0..2 {
        assert_eq!(env.pass(&apple).await.stop, None);
    }
    assert_eq!(env.notes_in_pm(cy), "Second");
    assert!(apple.text(&uid).contains("NOTE:First\r\n"));
    assert_eq!(env.questions().len(), 1);
}

/// Someone kept at Apple when they were to be deleted is switched off, with their card. Adding them again
/// switches them back on, as their record would: the card they have, and no second one.
#[tokio::test]
async fn adding_someone_who_was_kept_gives_them_their_card_back() {
    let (env, apple) = sending().await;
    let dee = env.who("dee");
    env.delete_both(dee);
    apple.notes("dee", "Changed");
    env.pass(&apple).await;
    let source = env.source(dee);
    let keep = ChangedDeleteAnswer::KeepThere;
    env.tx(|tx| answers::answer_changed_delete(tx, source, keep).unwrap());
    // Not while they are in Trash.
    env.tx(|tx| assert_eq!(answers::add_people(tx, &[dee], ACCOUNT).unwrap(), 0));
    env.store
        .read(|c| people::restore_people(c, &[dee]).unwrap());
    env.tx(|tx| assert_eq!(answers::add_people(tx, &[dee, dee], ACCOUNT).unwrap(), 1));
    env.settled(&apple).await;
    assert!(env.state_of("dee") == "linked" && apple.sent().is_empty());
    assert_eq!(env.notes_in_pm(dee), "Changed");
    assert_eq!(apple.with(|b| b.cards.len()), 3);
}

/// Sent twice, or sent where an old card of theirs is back, and the email on the card then changed on a
/// phone. Nobody can tell whether that is PM's own changed or an older one, so it is one email with a
/// question, like a note would be, and not two on both sides.
#[tokio::test]
async fn an_email_changed_there_while_a_create_is_unheard_is_asked_about() {
    #[derive(Clone, Copy, Debug, PartialEq)]
    enum How {
        /// The first create is lost on its way; the second lands, and nobody hears so.
        SentTwice,
        /// Deleted at Apple and added back; the create is lost, and the old card put back.
        PutBack,
        /// The same, and the old card is there before the create goes.
        ThereFirst,
    }
    let answers = [
        ConflictAnswer::KeepPm,
        ConflictAnswer::UseGoogle,
        ConflictAnswer::KeepBoth,
    ];
    for how in [How::SentTwice, How::PutBack, How::ThereFirst] {
        for (edited, answer) in [(false, answers[0]), (true, answers[1]), (true, answers[2])] {
            let what = format!("{how:?}, edited {edited}");
            let (env, apple) = sending().await;
            let (cy, uid) = pm_person(&env, "Cy");
            let mail = |to: &str| {
                env.save(cy, |d| {
                    if d.details.is_empty() {
                        d.details.push(people::DetailDraft {
                            kind: "email".into(),
                            label: "home".into(),
                            ..Default::default()
                        });
                    }
                    d.details[0].value = to.into();
                });
            };
            mail("cy@example.org");
            let theirs = |card: &str| card.replace("cy@example.org", "there@example.org");
            match how {
                How::SentTwice => {
                    unheard_create(&env, &apple, cy, false).await;
                    apple.fates(&[Fate::Lost]);
                    apple.once("GET", 2, |b| b.offline = true);
                    assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
                    apple.with(|b| (b.offline, b.meanwhile) = (false, None));
                    apple.put(&uid, &theirs(&apple.text(&uid)));
                }
                _ => {
                    env.add(cy);
                    env.pass(&apple).await;
                    let old = apple.text(&uid);
                    apple.remove(&uid);
                    env.pass(&apple).await;
                    let source = env.source(cy);
                    let back = DeletedAnswer::AddBack;
                    env.tx(|tx| answers::answer_deleted(tx, source, back).unwrap());
                    if how == How::PutBack {
                        apple.fates(&[Fate::Dropped]);
                        apple.once("GET", 1, |b| b.offline = true);
                        assert!(env.pass(&apple).await.stop == Some(Stop::Offline));
                        apple.with(|b| (b.offline, b.meanwhile) = (false, None));
                    }
                    apple.put(&uid, &theirs(&old));
                }
            }
            if edited {
                mail("mine@example.org");
            }
            for _ in 0..3 {
                assert_eq!(env.pass(&apple).await.stop, None, "{what}");
            }
            let here = if edited { "mine" } else { "cy" };
            let sql = "SELECT value FROM person_details WHERE kind = 'email' AND person_id = ";
            let mails = || {
                let mut all = env.names(&format!("{sql}{cy}"));
                all.sort();
                all
            };
            assert_eq!(mails(), [format!("{here}@example.org")], "{what}");
            let [ChangeItem::Conflicts {
                source_id,
                conflicts,
                ..
            }] = &env.questions()[..]
            else {
                panic!("{what}: not asked once");
            };
            let [asked] = &conflicts[..] else {
                panic!("{what}: not one question");
            };
            assert_eq!(asked.google["value"], "there@example.org", "{what}");
            let which = ConflictRef {
                field: asked.field.clone(),
                item_key: asked.item_key.clone(),
                attribute: None,
            };
            env.tx(|tx| answers::answer_conflict(tx, *source_id, &which, answer).unwrap());
            for _ in 0..2 {
                env.pass(&apple).await;
            }
            let want: Vec<String> = match answer {
                ConflictAnswer::KeepPm => vec![here],
                ConflictAnswer::UseGoogle => vec!["there"],
                ConflictAnswer::KeepBoth => vec!["mine", "there"],
            }
            .into_iter()
            .map(|name| format!("{name}@example.org"))
            .collect();
            assert_eq!(mails(), want, "{what}");
            let card = apple.text(&uid);
            let mut there: Vec<&str> = card
                .split("\r\n")
                .filter(|l| l.contains("EMAIL"))
                .map(|l| l.rsplit(':').next().unwrap())
                .collect();
            there.sort_unstable();
            assert_eq!(there, want, "{what}");
            assert!(env.questions().is_empty() && env.marked() == 0, "{what}");
        }
    }
}

/// Someone PM has no room for a detail of is one card's trouble: counted, tried again, and everybody else
/// is sent and read.
#[tokio::test]
async fn someone_with_no_room_for_more_holds_nobody_up() {
    let (env, apple) = sending().await;
    let (ramit, dee) = (env.who("ramit"), env.who("dee"));
    env.save(ramit, |d| {
        let more = (d.details.len()..people::DETAILS_MAX).map(|n| people::DetailDraft {
            kind: "location".into(),
            value: format!("Place {n}"),
            ..Default::default()
        });
        d.details.extend(more);
    });
    env.note(ramit, "Full");
    env.note(dee, "Sent");
    let more = apple
        .text("ramit")
        .replace("END:VCARD", "TEL:07700 900001\r\nEND:VCARD");
    apple.put("ramit", &more);
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    for _ in 0..2 {
        let end = env.pass(&apple).await;
        assert_eq!((end.stop, end.report.send_failed), (None, 1));
        assert!(apple.text("ramit") == more);
    }
    assert!(apple.text("dee").contains("NOTE:Sent"));
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3, "Cy came in");
    assert_eq!(env.marked(), 1);
    env.save(ramit, |d| d.details.truncate(5));
    env.pass(&apple).await;
    assert!(apple.text("ramit").contains("NOTE:Full"));
    assert_eq!(env.marked(), 0);
}

/// The lists left alone and kept again drop everyone's version and leave a mark on whoever was labelled
/// meanwhile. None of it is on their cards, so no card is asked for on its own: the reading half reads
/// them all together.
#[tokio::test]
async fn marks_that_are_about_no_card_cost_no_request_each() {
    let (env, apple) = sending().await;
    let both = [env.who("ramit"), env.who("dee")];
    choose_lists(&env, ListsMode::Off);
    env.pass(&apple).await;
    env.put_on("Tea", &both);
    choose_lists(&env, ListsMode::Keep);
    assert_eq!(env.waiting().changes, 2);
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert_eq!((end.stop, end.report.send_failed), (None, 0));
    let cards = ["ramit", "dee"].map(|name| Req::Get(path_of(name)));
    let log = apple.log();
    assert!(!log.iter().any(|r| cards.contains(r)), "{log:?}");
    env.settled(&apple).await;
    assert_eq!(apple.lists().len(), 2);
    assert_eq!((env.marked(), env.waiting()), (0, Waiting::default()));
}
