// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The three-way merge, rule by rule (spec 7.3, 7.4, 12.2). Every contact here is invented. Cards
//! hold contact values and have no `Debug`, so the checks compare with `assert!` and name the case
//! in the message.

use super::*;
use serde_json::json;

const NOW: &str = "2026-11-27T10:00:00.000Z";

fn d(kind: &str, label: &str, value: &str) -> CardDetail {
    CardDetail {
        kind: kind.into(),
        label: label.into(),
        value: value.into(),
        ..Default::default()
    }
}

fn job(name: &str, title: &str, dept: &str) -> CardDetail {
    let mut parts = serde_json::Map::new();
    if !title.is_empty() {
        parts.insert("title".into(), json!(title));
    }
    if !dept.is_empty() {
        parts.insert("department".into(), json!(dept));
    }
    CardDetail {
        parts: (!parts.is_empty()).then_some(Value::Object(parts)),
        ..d("work", "", name)
    }
}

fn card(details: &[CardDetail]) -> Card {
    Card {
        display_name: "Sam Example".into(),
        given_name: "Sam".into(),
        family_name: "Example".into(),
        details: details.to_vec(),
        ..Default::default()
    }
}

fn run(base: &Card, pm: &Card, src: &[&str], google: &Card, open: &[Conflict]) -> Outcome {
    let src: Vec<String> = src.iter().map(|s| s.to_string()).collect();
    merge(
        Some(&Side {
            card: base,
            starred: false,
            src_keys: &[],
        }),
        &Side {
            card: pm,
            starred: false,
            src_keys: &src,
        },
        &Side {
            card: google,
            starred: false,
            src_keys: &[],
        },
        open,
        NOW,
    )
}

fn quiet(o: &Outcome, case: &str) {
    assert!(o.apply.is_empty(), "{case}: nothing to apply");
    assert!(o.send.is_empty(), "{case}: nothing to send");
    assert!(o.conflicts.is_empty(), "{case}: no conflict");
}

// --- single values --------------------------------------------------------------------------------------

// --- items that share a key -------------------------------------------------------------------------

#[test]
fn a_send_names_which_of_several_same_key_items_it_is_about() {
    let a = job("Acme", "Engineer", "");
    let b = job("Acme", "Manager", "");
    let base = card(&[a.clone(), b.clone()]);
    // PM removed its second stint: Google's second is the one to remove.
    let o = run(
        &base,
        &card(std::slice::from_ref(&a)),
        &["acme"],
        &base,
        &[],
    );
    assert!(
        matches!(o.send.as_slice(), [Send::RemoveItem { google_key, nth: 1, .. }]
        if google_key == "acme"),
        "remove the second"
    );
    // PM edited its second stint's title: Google's second is the one to edit.
    let edited = card(&[a.clone(), job("Acme", "Director", "")]);
    let o = run(&base, &edited, &["acme", "acme"], &base, &[]);
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { google_key, nth: 1, row: 1, .. }]
        if google_key == "acme"),
        "edit the second"
    );
    // The first stint's edit is place 0.
    let first = card(&[job("Acme", "Director", ""), b.clone()]);
    let o = run(&base, &first, &["acme", "acme"], &base, &[]);
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { nth: 0, row: 0, .. }]),
        "edit the first"
    );
    // Same e-mail under two labels, and two custom fields with one value.
    let work = d("email", "work", "sam@example.com");
    let home = d("email", "home", "Sam@Example.com");
    let base = card(&[work.clone(), home.clone()]);
    let mut other = home.clone();
    other.label = "other".into();
    let o = run(
        &base,
        &card(&[work.clone(), other]),
        &["sam@example.com", "sam@example.com"],
        &base,
        &[],
    );
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { nth: 1, attrs, .. }]
        if attrs.as_slice() == ["label"]),
        "relabel the second e-mail"
    );
    let pet = d("custom", "Pet", "yes");
    let car = d("custom", "Car", "yes");
    let base = card(&[pet.clone(), car.clone()]);
    let o = run(&base, &card(&[pet]), &["yes"], &base, &[]);
    assert!(matches!(
        o.send.as_slice(),
        [Send::RemoveItem { nth: 1, .. }]
    ));
}

#[test]
fn a_birthday_held_as_written_is_google_to_pm_only() {
    let written = d(
        "custom",
        crate::people_google::map::BIRTHDAY_AS_WRITTEN,
        "May 1st",
    );
    let base = card(std::slice::from_ref(&written));
    // PM deletes it: nothing to send, nothing to ask.
    quiet(&run(&base, &card(&[]), &[], &base, &[]), "deleted in PM");
    // PM edits its text: PM keeps its text, nothing to send.
    let mut edited = written.clone();
    edited.value = "the first of May".into();
    let o = run(&base, &card(&[edited.clone()]), &["may 1st"], &base, &[]);
    assert!(o.send.is_empty() && o.conflicts.is_empty() && o.apply.is_empty());
    // PM adds one Google doesn't have: it stays PM's.
    let o = run(
        &card(&[]),
        &card(std::slice::from_ref(&written)),
        &[],
        &card(&[]),
        &[],
    );
    assert!(o.send.is_empty(), "never added to Google");
    // Google gains one: PM gets it.
    let o = run(&card(&[]), &card(&[]), &[], &card(&[written]), &[]);
    assert!(matches!(o.apply.as_slice(), [Apply::AddItem { .. }]));
}

#[test]
fn a_birthday_google_holds_as_written_is_kept_unless_pm_fills_it_in() {
    let written = d(
        "custom",
        crate::people_google::map::BIRTHDAY_AS_WRITTEN,
        "1990",
    );
    let google = card(std::slice::from_ref(&written));
    let with_born = |born: &str| {
        let mut c = google.clone();
        c.born_on = Some(born.to_string());
        c
    };
    for kept in ["1985-05-01", "--05-01"] {
        quiet(
            &run(&google, &with_born(kept), &[""], &google, &[]),
            "PM's birthday stays PM's",
        );
    }
    let o = run(&google, &with_born("1990-05-01"), &[""], &google, &[]);
    assert!(matches!(
        o.send.as_slice(),
        [Send::Set(Single::BornOn, Some(d))] if d == "1990-05-01"
    ));
    // Text that isn't a date prefix is never replaced either.
    let text = card(&[d(
        "custom",
        crate::people_google::map::BIRTHDAY_AS_WRITTEN,
        "May 1st",
    )]);
    let mut pm = text.clone();
    pm.born_on = Some("1990-05-01".into());
    quiet(&run(&text, &pm, &[""], &text, &[]), "text is kept");
}

#[test]
fn a_fill_in_takes_pms_copy_of_the_partial_birthday_with_it() {
    let label = crate::people_google::map::BIRTHDAY_AS_WRITTEN;
    let written = d("custom", label, "1990");
    let pet = d("custom", "Pet", "cat");
    let google = card(&[pet.clone(), written.clone()]);
    let mut pm = google.clone();
    pm.born_on = Some("1990-05-01".into());
    let o = run(&google, &pm, &["", ""], &google, &[]);
    assert!(
        matches!(o.send.as_slice(), [Send::Set(Single::BornOn, Some(d))] if d == "1990-05-01"),
        "the date goes to Google"
    );
    assert!(
        matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 1 }]),
        "and PM's copy of the partial one (not the Pet row) goes in the same merge"
    );

    // Google's reply: the date, no as-written text. PM has dropped the copy: the next merge is quiet.
    let mut replied = card(std::slice::from_ref(&pet));
    replied.born_on = Some("1990-05-01".into());
    let pm_after = replied.clone();
    quiet(
        &run(&replied, &pm_after, &[""], &replied, &[]),
        "after the reply",
    );

    // An as-written row the user added by hand stays when nothing is filled in: Google holds no
    // as-written text, or PM's date is not a fill-in of it.
    let hand = d("custom", label, "May 1st");
    let bare = card(&[]);
    let mut pm = card(std::slice::from_ref(&hand));
    pm.born_on = Some("1990-05-01".into());
    let o = run(&bare, &pm, &[""], &bare, &[]);
    assert!(
        o.apply.is_empty(),
        "no partial birthday in Google: the row stays"
    );
    let mut pm = google.clone();
    pm.born_on = Some("1985-05-01".into());
    quiet(
        &run(&google, &pm, &["", ""], &google, &[]),
        "a different year is no fill-in: nothing is removed or sent",
    );
    // A hand-added row with other text stays beside a real fill-in.
    let mut pm = card(&[written, hand]);
    pm.born_on = Some("1990-05-01".into());
    let google = card(&[d("custom", label, "1990")]);
    let o = run(&google, &pm, &["", ""], &google, &[]);
    assert!(
        matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 0 }]),
        "only the copy of Google's text goes"
    );
}

#[test]
fn a_key_edited_in_google_is_the_same_row_edited_in_pm() {
    let mut old = d("email", "work", "sam@example.com");
    old.from_date = Some("2019-01-01".into());
    let base = card(&[old.clone()]);
    let new = d("email", "work", "sam.new@example.com");
    let o = run(&base, &base, &["sam@example.com"], &card(&[new]), &[]);
    assert!(o.conflicts.is_empty() && o.send.is_empty());
    match o.apply.as_slice() {
        [Apply::EditItem {
            row: 0, to, attrs, ..
        }] => {
            assert_eq!(attrs.as_slice(), ["value"]);
            assert_eq!(to.value, "sam.new@example.com");
            assert_eq!(
                to.from_date.as_deref(),
                Some("2019-01-01"),
                "PM's own date stays"
            );
        }
        _ => panic!("one edit, not a removal and an addition"),
    }
    // An unrelated new item beside a removed one stays a removal and an addition.
    let other = d("email", "home", "other@example.com");
    let o = run(&base, &base, &["sam@example.com"], &card(&[other]), &[]);
    assert!(
        o.apply.len() == 2
            && o.apply
                .iter()
                .any(|a| matches!(a, Apply::RemoveItem { row: 0 }))
    );
    // Labels have no attributes: a renamed label is a removal and an addition.
    let lbase = Card {
        labels: vec!["Climbing".into()],
        ..card(&[])
    };
    let lg = Card {
        labels: vec!["Bouldering".into()],
        ..card(&[])
    };
    let o = run(&lbase, &lbase, &[], &lg, &[]);
    assert!(o.apply.iter().any(|a| matches!(a, Apply::RemoveLabel(_))));
    assert!(o.apply.iter().any(|a| matches!(a, Apply::AddLabel(_))));
}

#[test]
fn a_label_google_has_no_place_for_is_not_an_edit() {
    for kind in ["nickname", "former_name"] {
        let g = d(kind, "", "Sammy");
        let mut mine = g.clone();
        mine.label = "pet name".into();
        let base = card(std::slice::from_ref(&g));
        // PM's label on a nickname never reads as a change to send...
        quiet(
            &run(&base, &card(&[mine.clone()]), &["sammy"], &base, &[]),
            "label ignored",
        );
        // ...so Google removing the nickname is a plain removal, not a question.
        let o = run(&base, &card(&[mine]), &["sammy"], &card(&[]), &[]);
        assert!(o.conflicts.is_empty());
        assert!(matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 0 }]));
    }
}

/// PM's editor once saved "Mobile", where Google's own type is `mobile`: after a send the two sides
/// hold the same label in different case, and that is no change, no send and no question, whichever
/// side the old spelling is on. The merge compares labels folded, so an old capitalised label stays
/// until it is edited and never loops.
#[test]
fn a_label_in_another_case_is_the_same_label() {
    let number = "+44 7700 900101";
    let old = card(&[d("phone", "Mobile", number)]);
    let new = card(&[d("phone", "mobile", number)]);
    // PM still holds the old spelling, Google (and the snapshot taken from it) the lowercase one.
    quiet(&run(&new, &old, &["x"], &new, &[]), "old PM label");
    // The snapshot holds the old spelling PM sent, and Google answers with its own word.
    quiet(&run(&old, &old, &["x"], &new, &[]), "Google's own word");
    quiet(&run(&old, &new, &["x"], &old, &[]), "PM saved it lowercase");
    // A real change to the label is still one: PM moves a number from Mobile to Work.
    let work = card(&[d("phone", "work", number)]);
    let o = run(&new, &work, &["x"], &new, &[]);
    assert!(o.conflicts.is_empty());
    assert_eq!(o.send.len(), 1, "a different label is a change to send");
}

#[test]
fn a_single_value_follows_whoever_changed_it() {
    let base = card(&[]);
    let mut changed = base.clone();
    changed.given_name = "Samuel".into();
    changed.notes = "Met at the fair".into();
    changed.born_on = Some("1990-04-15".into());

    // Google changed, PM didn't: apply.
    let o = run(&base, &base, &[], &changed, &[]);
    assert!(o.send.is_empty() && o.conflicts.is_empty());
    let words: Vec<&str> = o
        .apply
        .iter()
        .map(|a| match a {
            Apply::Set(f, _) => f.word(),
            _ => "other",
        })
        .collect();
    assert_eq!(words, ["given_name", "birthday", "notes"]);

    // PM changed, Google didn't: send, and say which fields.
    let o = run(&base, &changed, &[], &base, &[]);
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    assert_eq!(o.changed_fields(), ["birthday", "given_name", "notes"]);

    // Both changed to the same thing: nothing.
    quiet(&run(&base, &changed, &[], &changed, &[]), "agree");
}

#[test]
fn both_changing_a_value_differently_is_a_conflict() {
    let base = card(&[]);
    let (mut pm, mut google) = (base.clone(), base.clone());
    pm.given_name = "Samuel".into();
    google.given_name = "Sammy".into();
    let o = run(&base, &pm, &[], &google, &[]);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    let c = &o.conflicts[0];
    assert_eq!(c.field, "given_name");
    assert!(c.item_key.is_none() && c.attribute.is_none());
    assert!(c.pm == json!("Samuel") && c.google == json!("Sammy"));
    assert_eq!(c.seen_at, NOW);
}

#[test]
fn the_star_is_a_single_value_too() {
    let base = card(&[]);
    let side = |starred| Side {
        card: &base,
        starred,
        src_keys: &[],
    };
    let o = merge(Some(&side(false)), &side(true), &side(false), &[], NOW);
    assert!(matches!(
        o.send.as_slice(),
        [Send::Set(Single::Starred, Some(_))]
    ));
    let o = merge(Some(&side(false)), &side(false), &side(true), &[], NOW);
    assert!(matches!(
        o.apply.as_slice(),
        [Apply::Set(Single::Starred, Some(_))]
    ));
    assert!(o.snapshot_starred);
    // PM unstarred what Google still has starred.
    let o = merge(Some(&side(true)), &side(false), &side(true), &[], NOW);
    assert!(matches!(
        o.send.as_slice(),
        [Send::Set(Single::Starred, None)]
    ));
}

// --- lists: pairing -----------------------------------------------------------------------------------------

#[test]
fn items_pair_as_a_multiset_in_order_of_appearance() {
    let a = d("email", "", "twin@example.com");
    // Two identical items; Google drops one: the second of PM's goes.
    let base = card(&[a.clone(), a.clone()]);
    let google = card(std::slice::from_ref(&a));
    let o = run(&base, &base, &[], &google, &[]);
    assert!(o.send.is_empty() && o.conflicts.is_empty());
    assert!(matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 1 }]));

    // PM adds a duplicate of what both already hold: sent as an addition, once.
    let pm = card(&[a.clone(), a.clone()]);
    let base = card(std::slice::from_ref(&a));
    let o = run(&base, &pm, &[], &base, &[]);
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    assert!(matches!(o.send.as_slice(), [Send::AddItem { row: 1, .. }]));
}

#[test]
fn an_item_added_on_one_side_is_added_and_one_removed_is_removed() {
    let a = d("email", "work", "a@example.com");
    let b = d("phone", "", "+44 7700 900104");
    let base = card(std::slice::from_ref(&a));

    // Google added a phone.
    let o = run(&base, &base, &[], &card(&[a.clone(), b.clone()]), &[]);
    assert!(o.send.is_empty() && o.conflicts.is_empty());
    assert!(
        matches!(o.apply.as_slice(), [Apply::AddItem { detail, .. }] if detail.value == b.value)
    );

    // PM added it.
    let o = run(&base, &card(&[a.clone(), b.clone()]), &[], &base, &[]);
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    assert!(matches!(o.send.as_slice(), [Send::AddItem { detail, .. }] if detail.value == b.value));
    assert_eq!(o.changed_fields(), ["phone"]);

    // Both added the same phone: agreed, nothing to do.
    quiet(
        &run(
            &base,
            &card(&[a.clone(), b.clone()]),
            &[],
            &card(&[a.clone(), b.clone()]),
            &[],
        ),
        "same addition",
    );

    // Google removed the email PM left alone: removed in PM.
    let o = run(&base, &base, &[], &card(&[]), &[]);
    assert!(matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 0 }]));
    // PM removed what Google left alone: removed in Google, by the key of Google's item.
    let o = run(&base, &card(&[]), &[], &base, &[]);
    assert!(
        matches!(o.send.as_slice(), [Send::RemoveItem { kind, google_key, .. }]
        if kind == "email" && google_key == "a@example.com")
    );
    // Both removed it: nothing.
    quiet(
        &run(&base, &card(&[]), &[], &card(&[]), &[]),
        "both removed",
    );
}

#[test]
fn position_matters_only_as_primary_or_not() {
    let (a, b, c) = (
        d("email", "", "a@example.com"),
        d("email", "", "b@example.com"),
        d("email", "", "c@example.com"),
    );
    let base = card(&[a.clone(), b.clone(), c.clone()]);
    // Swapping two non-primary items is no change at all.
    quiet(
        &run(
            &base,
            &card(&[a.clone(), c.clone(), b.clone()]),
            &[],
            &base,
            &[],
        ),
        "swap of the non-primary",
    );
    // Google reordering what PM left alone is no change either.
    quiet(
        &run(
            &base,
            &base,
            &[],
            &card(&[a.clone(), c.clone(), b.clone()]),
            &[],
        ),
        "google reorder",
    );
    // Making another item the primary one is: exactly the two primary flags move.
    let o = run(
        &base,
        &card(&[b.clone(), a.clone(), c.clone()]),
        &[],
        &base,
        &[],
    );
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    assert_eq!(o.send.len(), 2);
    for s in &o.send {
        match s {
            Send::EditItem {
                attrs,
                google_key,
                primary,
                ..
            } => {
                assert_eq!(attrs.as_slice(), ["primary"]);
                assert_eq!(*primary, google_key == "b@example.com");
            }
            _ => panic!("only primary edits"),
        }
    }
}

#[test]
fn removing_the_primary_item_does_not_look_like_an_edit_of_the_next() {
    let (a, b) = (
        d("email", "", "a@example.com"),
        d("email", "", "b@example.com"),
    );
    let base = card(&[a.clone(), b.clone()]);
    // PM removes the first (b becomes the only one): only the removal goes out.
    let o = run(&base, &card(std::slice::from_ref(&b)), &[], &base, &[]);
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    assert!(
        matches!(o.send.as_slice(), [Send::RemoveItem { google_key, .. }] if google_key == "a@example.com")
    );
}

// --- lists: attributes ---------------------------------------------------------------------------------------

#[test]
fn a_paired_item_is_compared_attribute_by_attribute() {
    let base = card(&[job("Example Works", "Engineer", "Tools")]);
    // PM changes the title, Google the department: both go through, no conflict.
    let pm = card(&[job("Example Works", "Lead", "Tools")]);
    let google = card(&[job("Example Works", "Engineer", "Build")]);
    let o = run(&base, &pm, &[], &google, &[]);
    assert!(o.conflicts.is_empty());
    match o.send.as_slice() {
        [Send::EditItem {
            attrs,
            kind,
            google_key,
            ..
        }] => {
            assert_eq!(attrs.as_slice(), ["parts.title"]);
            assert_eq!(kind, "work");
            assert_eq!(google_key, "example works");
        }
        _ => panic!("one send"),
    }
    match o.apply.as_slice() {
        [Apply::EditItem { attrs, to, row, .. }] => {
            assert_eq!(attrs.as_slice(), ["parts.department"]);
            assert_eq!(*row, 0);
            // The applied row keeps PM's own title and takes Google's department.
            let p = to.parts.as_ref().unwrap();
            assert_eq!(
                (p["title"].as_str(), p["department"].as_str()),
                (Some("Lead"), Some("Build"))
            );
        }
        _ => panic!("one apply"),
    }
}

#[test]
fn the_same_attribute_changed_two_ways_is_a_conflict_on_that_attribute() {
    let base = card(&[d("email", "work", "a@example.com")]);
    let pm = card(&[d("email", "home", "a@example.com")]);
    let google = card(&[d("email", "other", "a@example.com")]);
    let o = run(&base, &pm, &[], &google, &[]);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    let c = &o.conflicts[0];
    assert_eq!(c.field, "email");
    assert_eq!(c.item_key.as_deref(), Some("a@example.com"));
    assert_eq!(c.attribute.as_deref(), Some("label"));
    assert!(c.pm == json!("home") && c.google == json!("other"));
    // The label compares folded: a retyped case is no change.
    let same = card(&[d("email", "WORK", "a@example.com")]);
    quiet(&run(&base, &same, &[], &base, &[]), "case of a label");
}

#[test]
fn a_job_compares_its_dates_and_current_flag() {
    let mut a = job("Example Works", "Engineer", "");
    a.from_date = Some("2019-03".into());
    let base = card(&[a.clone()]);
    let mut pm_job = a.clone();
    pm_job.is_current = true;
    let mut g_job = a.clone();
    g_job.to_date = Some("2022".into());
    let o = run(&base, &card(&[pm_job]), &[], &card(&[g_job]), &[]);
    assert!(o.conflicts.is_empty());
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { attrs, .. }] if attrs.as_slice() == ["current"])
    );
    assert!(
        matches!(o.apply.as_slice(), [Apply::EditItem { attrs, .. }] if attrs.as_slice() == ["to"])
    );
    // PM-only dates on an email are not Google's: never compared.
    let mut e = d("email", "", "a@example.com");
    let base = card(&[e.clone()]);
    e.from_date = Some("2020".into());
    quiet(
        &run(&base, &card(&[e]), &[], &base, &[]),
        "dates on an email",
    );
}

/// Google keeps a month as its first day. Neither side is asked, told or taken to have edited it.
#[test]
fn a_month_and_its_first_day_are_one_date() {
    let dated = |from: &str, title: &str| {
        let mut j = job("Example Works", title, "");
        j.from_date = Some(from.into());
        card(&[j])
    };
    let (month, first) = (dated("2026-09", "Baker"), dated("2026-09-01", "Baker"));
    quiet(&run(&first, &month, &[], &first, &[]), "Google's answer");
    quiet(&run(&month, &month, &[], &first, &[]), "a later read");
    // Gone from Google and untouched in PM: a removal, and no question.
    let o = run(&first, &month, &[], &card(&[]), &[]);
    assert!(matches!(o.apply.as_slice(), [Apply::RemoveItem { row: 0 }]));
    assert!(o.conflicts.is_empty() && o.send.is_empty());
    // Any other day of it, or a year alone, is another date.
    for other in ["2026-09-02", "2026", "2026-10"] {
        let o = run(&first, &dated(other, "Baker"), &[], &first, &[]);
        assert!(
            matches!(o.send.as_slice(), [Send::EditItem { attrs, .. }] if attrs.as_slice() == ["from"]),
            "{other}"
        );
        assert_eq!(o.send[0].is_a_date_google_lacks(), other == "2026");
    }
    // A title that changed as well is a change Google can take.
    let o = run(&first, &dated("2026", "Cook"), &[], &first, &[]);
    assert!(!o.send.is_empty() && o.send.iter().all(|s| !s.is_a_date_google_lacks()));
}

/// A date only PM can hold comes first in PM: that is no word on which of Google's comes first.
#[test]
fn a_year_listed_first_moves_none_of_googles_dates() {
    let dates = |all: &[&str]| card(&all.iter().map(|v| d("date", "", v)).collect::<Vec<_>>());
    let google = dates(&["2019-06-10", "2020-01-01"]);
    let pm = dates(&["2021", "2019-06-10", "2020-01-01"]);
    let o = run(&google, &pm, &[], &google, &[]);
    assert!(o.send.iter().all(Send::is_a_date_google_lacks));
    assert!(o.send.len() == 1 && o.apply.is_empty() && o.conflicts.is_empty());
}

/// An address moved to another street is that address, like an email that reads otherwise: PM's row takes
/// the change, and one changed on both sides is one question.
#[test]
fn an_address_whose_street_changed_is_the_same_address() {
    let at = |street: &str| CardDetail {
        parts: Some(json!({ "street": street, "city": "Sampleton" })),
        ..d("address", "home", &format!("{street}\nSampleton"))
    };
    let one = |street: &str| card(&[at(street)]);
    let base = one("1 Example Road");
    let key = value_key("address", "", at("1 Example Road").parts.as_ref());
    let theirs = one("2 Example Road");
    let o = run(&base, &base, &[&key], &theirs, &[]);
    assert!(matches!(
        o.apply.as_slice(),
        [Apply::EditItem { row: 0, .. }]
    ));
    let o = run(&base, &one("3 Example Road"), &[&key], &theirs, &[]);
    assert!(o.apply.is_empty() && o.send.is_empty());
    let [asked] = o.conflicts.as_slice() else {
        panic!("one question")
    };
    assert_eq!(asked.google["parts"]["street"], "2 Example Road");
}

#[test]
fn an_address_compares_by_part_and_a_flat_street_is_the_street_part() {
    let full = |country: &str, region: &str| CardDetail {
        parts: Some(
            json!({ "street": "1 Example Road", "city": "Sampleton", "country": country, "region": region }),
        ),
        ..d("address", "home", "1 Example Road\nSampleton")
    };
    // Country and region are not in the matching key, so edits keep the pairing.
    let base = card(&[full("Exland", "")]);
    let o = run(
        &base,
        &card(&[full("Exland", "Exshire")]),
        &[],
        &card(&[full("Elsewhere", "")]),
        &[],
    );
    assert!(o.conflicts.is_empty());
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { attrs, .. }] if attrs.as_slice() == ["parts.region"])
    );
    assert!(
        matches!(o.apply.as_slice(), [Apply::EditItem { attrs, to, .. }]
        if attrs.as_slice() == ["parts.country"] && to.parts.as_ref().unwrap()["country"] == "Elsewhere"
            // The applied row keeps PM's own region.
            && to.parts.as_ref().unwrap()["region"] == "Exshire")
    );
}

// --- both replaced, removed vs edited, src_key -----------------------------------------------------------------

#[test]
fn both_sides_replacing_an_item_keeps_both_new_values() {
    let base = card(&[d("email", "", "old@example.com")]);
    let pm = card(&[d("email", "", "mine@example.com")]);
    let google = card(&[d("email", "", "theirs@example.com")]);
    // PM's row has no src_key: it is a removal plus an addition on each side.
    let o = run(&base, &pm, &[""], &google, &[]);
    assert!(o.conflicts.is_empty());
    assert!(
        matches!(o.apply.as_slice(), [Apply::AddItem { detail, .. }] if detail.value == "theirs@example.com")
    );
    assert!(o
        .send
        .iter()
        .any(|s| matches!(s, Send::AddItem { detail, .. } if detail.value == "mine@example.com")));
    assert!(
        !o.send.iter().any(
            |s| matches!(s, Send::RemoveItem { google_key, .. } if google_key == "old@example.com")
        ),
        "Google already lost the old one, so there is nothing to remove there"
    );
}

#[test]
fn removed_on_one_side_and_edited_on_the_other_is_a_conflict() {
    let base = card(&[d("email", "work", "a@example.com")]);

    // PM removed it, Google edited its label.
    let google = card(&[d("email", "home", "a@example.com")]);
    let o = run(&base, &card(&[]), &[], &google, &[]);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    let c = &o.conflicts[0];
    assert_eq!(
        (
            c.field.as_str(),
            c.item_key.as_deref(),
            c.attribute.as_deref()
        ),
        ("email", Some("a@example.com"), None)
    );
    assert!(c.pm.is_null() && !c.google.is_null());

    // Google removed it, PM edited its label: the row is held.
    let pm = card(&[d("email", "home", "a@example.com")]);
    let o = run(&base, &pm, &[], &card(&[]), &[]);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    assert!(!o.conflicts[0].pm.is_null() && o.conflicts[0].google.is_null());
    assert_eq!(o.frozen_rows, [0]);
}

#[test]
fn an_edited_value_pairs_with_its_google_item_through_src_key() {
    let base = card(&[d("email", "work", "a@example.com")]);
    // PM edited a@ to b@ (its row still remembers a@); Google didn't touch it: sent as an edit
    // of Google's own item, not as a removal and an addition.
    let pm = card(&[d("email", "work", "b@example.com")]);
    let o = run(&base, &pm, &["a@example.com"], &base, &[]);
    assert!(o.apply.is_empty() && o.conflicts.is_empty());
    match o.send.as_slice() {
        [Send::EditItem {
            attrs,
            google_key,
            to,
            row,
            ..
        }] => {
            assert_eq!(attrs.as_slice(), ["value"]);
            assert_eq!(google_key, "a@example.com");
            assert_eq!(to.value, "b@example.com");
            assert_eq!(*row, 0);
        }
        _ => panic!("one edit in place"),
    }
    // Without the src_key the same edit is a removal plus an addition.
    let o = run(&base, &pm, &[""], &base, &[]);
    assert_eq!(o.send.len(), 2);

    // Google edited a@ to the same b@: agreed.
    let google = card(&[d("email", "work", "b@example.com")]);
    quiet(
        &run(&base, &pm, &["a@example.com"], &google, &[]),
        "same edit",
    );
}

#[test]
fn pm_editing_a_to_b_while_google_edits_a_to_c_offers_all_three_answers() {
    let base = card(&[d("email", "work", "a@example.com")]);
    let pm = card(&[d("email", "work", "b@example.com")]);
    let google = card(&[d("email", "work", "c@example.com")]);
    let o = run(&base, &pm, &["a@example.com"], &google, &[]);
    assert!(
        o.apply.is_empty() && o.send.is_empty(),
        "frozen: neither side moves"
    );
    assert_eq!(o.conflicts.len(), 1);
    let c = &o.conflicts[0];
    assert_eq!(c.item_key.as_deref(), Some("a@example.com"));
    assert!(c.attribute.is_none());
    assert_eq!(c.pm["value"], "b@example.com");
    assert_eq!(c.google["value"], "c@example.com");
    // PM's row keeps its src_key until answered.
    assert_eq!(o.frozen_rows, [0]);
    // The snapshot is a pure copy of Google's.
    assert!(o.snapshot == google);
}

// --- labels --------------------------------------------------------------------------------------------------

#[test]
fn labels_are_a_set_by_folded_name() {
    let with = |names: &[&str]| {
        let mut c = card(&[]);
        c.labels = names.iter().map(|s| s.to_string()).collect();
        c
    };
    let base = with(&["Friends"]);
    // PM adds one, Google drops another.
    let o = run(&base, &with(&["Friends", "Climbing"]), &[], &with(&[]), &[]);
    assert!(o.conflicts.is_empty());
    assert!(matches!(o.send.as_slice(), [Send::AddLabel(n)] if n == "Climbing"));
    assert!(matches!(o.apply.as_slice(), [Apply::RemoveLabel(n)] if n == "Friends"));
    assert_eq!(o.changed_fields(), ["label"]);
    // A retyped case is the same label.
    quiet(
        &run(&base, &with(&["friends"]), &[], &base, &[]),
        "case of a label name",
    );
    // Google adds one, PM removes one.
    let o = run(&base, &with(&[]), &[], &with(&["Friends", "Family"]), &[]);
    assert!(matches!(o.send.as_slice(), [Send::RemoveLabel(n)] if n == "Friends"));
    assert!(matches!(o.apply.as_slice(), [Apply::AddLabel(n)] if n == "Family"));
}

#[test]
fn a_kind_pm_does_not_send_is_never_merged() {
    // Where they are now is PM's own: a change to it is neither sent nor asked about.
    let base = card(&[]);
    let pm = card(&[d("location", "", "Lisbon")]);
    quiet(&run(&base, &pm, &[], &base, &[]), "a PM-only detail");
}

// --- open conflicts freeze their field --------------------------------------------------------------------------

#[test]
fn an_open_conflict_survives_a_later_write_and_pull_unchanged() {
    // The conflict: both changed the given name.
    let base = card(&[]);
    let (mut pm, mut google) = (base.clone(), base.clone());
    pm.given_name = "Samuel".into();
    google.given_name = "Sammy".into();
    let first = run(&base, &pm, &[], &google, &[]);
    assert_eq!(first.conflicts.len(), 1);
    let stored = first.conflicts.clone();

    // A later write: PM adds a phone and sends it. The reply makes Google's copy the new base
    // (given name Sammy, plus the phone). Then a pull finds Google changed the name again.
    let phone = d("phone", "", "+44 7700 900105");
    pm.details.push(phone.clone());
    let mut new_base = google.clone();
    new_base.details.push(phone.clone());
    let mut pulled = new_base.clone();
    pulled.given_name = "Sam-Sam".into();

    let second = run(&new_base, &pm, &["+447700900105"], &pulled, &stored);
    // Neither side of the frozen field moves, and it is not in what PM changed.
    assert!(second.apply.is_empty(), "nothing applied to PM");
    assert!(
        second.send.is_empty(),
        "PM's name is still unsent, and nothing else is pending"
    );
    assert!(!second.changed_fields().iter().any(|f| f == "given_name"));
    // The entry is carried over, only its google value refreshed; PM's value and date untouched.
    assert_eq!(second.conflicts.len(), 1);
    let c = &second.conflicts[0];
    assert_eq!(c.field, "given_name");
    assert!(c.pm == json!("Samuel"));
    assert!(c.google == json!("Sam-Sam"));
    assert_eq!(c.seen_at, NOW);
    // PM's own value is still PM's: the merge never writes it, and the snapshot is Google's.
    assert_eq!(pm.given_name, "Samuel");
    assert_eq!(second.snapshot.given_name, "Sam-Sam");
}

#[test]
fn a_frozen_field_does_not_stop_the_rest_of_the_person_syncing() {
    let base = card(&[]);
    let (mut pm, mut google) = (base.clone(), base.clone());
    pm.given_name = "Samuel".into();
    google.given_name = "Sammy".into();
    let stored = run(&base, &pm, &[], &google, &[]).conflicts;
    // Google now also adds a phone, and PM changes notes.
    google.details.push(d("phone", "", "+44 7700 900106"));
    pm.notes = "Likes tea".into();
    let o = run(&google_without_phone(&google), &pm, &[], &google, &stored);
    assert!(
        matches!(o.apply.as_slice(), [Apply::AddItem { detail, .. }] if detail.kind == "phone")
    );
    assert_eq!(o.changed_fields(), ["notes"]);
    assert_eq!(o.conflicts.len(), 1);
}

fn google_without_phone(c: &Card) -> Card {
    let mut c = c.clone();
    c.details.retain(|d| d.kind != "phone");
    c
}

#[test]
fn an_open_item_conflict_holds_pms_row_and_follows_googles_replacement() {
    let base = card(&[d("email", "work", "a@example.com")]);
    let pm = card(&[d("email", "work", "b@example.com")]);
    let google = card(&[d("email", "work", "c@example.com")]);
    let stored = run(&base, &pm, &["a@example.com"], &google, &[]).conflicts;

    // A pull later, with the snapshot advanced to Google's copy and Google unchanged: still held.
    let o = run(&google, &pm, &["a@example.com"], &google, &stored);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    assert_eq!(o.conflicts[0].google["value"], "c@example.com");
    assert_eq!(o.frozen_rows, [0]);

    // Google then edits c@ to d@: the entry follows it, PM's row is still held.
    let newer = card(&[d("email", "work", "d@example.com")]);
    let o = run(&google, &pm, &["a@example.com"], &newer, &stored);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert_eq!(o.conflicts.len(), 1);
    assert_eq!(o.conflicts[0].google["value"], "d@example.com");
    assert_eq!(o.conflicts[0].pm["value"], "b@example.com");

    // Google removing it leaves the question open, with nothing on Google's side.
    let o = run(&google, &pm, &["a@example.com"], &card(&[]), &stored);
    assert!(o.apply.is_empty() && o.send.is_empty());
    assert!(o.conflicts[0].google.is_null());
}

#[test]
fn an_open_attribute_conflict_freezes_only_that_attribute() {
    let base = card(&[job("Example Works", "Engineer", "Tools")]);
    let pm = card(&[job("Example Works", "Lead", "Tools")]);
    let google = card(&[job("Example Works", "Manager", "Tools")]);
    let stored = run(&base, &pm, &[], &google, &[]).conflicts;
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].attribute.as_deref(), Some("parts.title"));

    // Google changes the title again and PM adds a department: the title stays frozen, the
    // department goes out, the entry's google value follows.
    let google2 = card(&[job("Example Works", "Director", "Tools")]);
    let pm2 = card(&[job("Example Works", "Lead", "Platform")]);
    let o = run(&google, &pm2, &[], &google2, &stored);
    assert!(o.apply.is_empty());
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { attrs, .. }] if attrs.as_slice() == ["parts.department"])
    );
    assert_eq!(o.conflicts.len(), 1);
    assert!(o.conflicts[0].google == json!("Director") && o.conflicts[0].pm == json!("Lead"));
}

#[test]
fn a_conflict_round_trips_through_its_stored_json() {
    let c = Conflict {
        field: "email".into(),
        item_key: Some("a@example.com".into()),
        attribute: Some("label".into()),
        pm: json!("home"),
        google: json!("other"),
        seen_at: NOW.into(),
        unwritable: false,
    };
    let text = serde_json::to_string(&vec![c.clone()]).unwrap();
    let back: Vec<Conflict> = serde_json::from_str(&text).unwrap();
    assert!(back == vec![c]);
    // The optional keys are left out of a field's conflict.
    let single = Conflict {
        field: "notes".into(),
        item_key: None,
        attribute: None,
        pm: json!("a"),
        google: json!("b"),
        seen_at: NOW.into(),
        unwritable: false,
    };
    let v = serde_json::to_value(&single).unwrap();
    assert!(v.get("item_key").is_none() && v.get("attribute").is_none());
    assert_eq!(
        Single::from_word("birthday").map(Single::word),
        Some("birthday")
    );
    assert!(Single::from_word("nope").is_none());
}

// --- the edges ---------------------------------------------------------------------------------------------------

#[test]
fn no_base_treats_both_sides_as_having_added_everything() {
    let mut pm = card(&[d("email", "", "a@example.com")]);
    pm.notes = "Mine".into();
    let google = card(&[
        d("email", "", "a@example.com"),
        d("phone", "", "+44 7700 900107"),
    ]);
    let none = Side {
        card: &pm,
        starred: false,
        src_keys: &[],
    };
    let g = Side {
        card: &google,
        starred: false,
        src_keys: &[],
    };
    let o = merge(None, &none, &g, &[], NOW);
    assert!(o.conflicts.is_empty());
    // The email both have agrees; the phone comes in; PM's notes go out.
    assert!(
        matches!(o.apply.as_slice(), [Apply::AddItem { detail, .. }] if detail.kind == "phone")
    );
    assert_eq!(o.changed_fields(), ["notes"]);
}

#[test]
fn an_unrelated_new_google_item_is_not_swallowed_by_an_edited_vs_removed_conflict() {
    // PM edited a to b; Google removed a and, separately, added a home address of its own.
    let base = card(&[d("email", "work", "a@example.com")]);
    let pm = card(&[d("email", "work", "b@example.com")]);
    let google = card(&[d("email", "home", "x@example.com")]);
    let o = run(&base, &pm, &["a@example.com"], &google, &[]);
    assert_eq!(o.conflicts.len(), 1);
    assert!(
        o.conflicts[0].google.is_null(),
        "x is not a plausible replacement for a: it is a different kind of address"
    );
    assert_eq!(o.conflicts[0].pm["value"], "b@example.com");
    // x reaches PM as a plain addition, and is never offered for deletion.
    assert!(
        matches!(o.apply.as_slice(), [Apply::AddItem { detail, .. }] if detail.value == "x@example.com")
    );
    assert!(o.send.is_empty());
    assert_eq!(o.frozen_rows, [0]);

    // Once PM has x and the conflict is answered "Keep PM's" (the entry gone, PM's row on b),
    // the next merge does not send x back as a removal: PM has it.
    let pm_after = card(&[
        d("email", "work", "b@example.com"),
        d("email", "home", "x@example.com"),
    ]);
    let o = run(&google, &pm_after, &["", ""], &google, &[]);
    assert!(
        !o.send.iter().any(
            |s| matches!(s, Send::RemoveItem { google_key, .. } if google_key == "x@example.com")
        ),
        "x must stay on Google"
    );

    // Two PM edits lost and one new Google item: nothing says which it replaces, so none is offered.
    let base = card(&[
        d("email", "work", "a@example.com"),
        d("email", "work", "c@example.com"),
    ]);
    let pm = card(&[
        d("email", "work", "b@example.com"),
        d("email", "work", "d@example.com"),
    ]);
    let google = card(&[d("email", "work", "z@example.com")]);
    let o = run(
        &base,
        &pm,
        &["a@example.com", "c@example.com"],
        &google,
        &[],
    );
    assert_eq!(o.conflicts.len(), 2);
    assert!(o.conflicts.iter().all(|c| c.google.is_null()));

    // PM edited a; Google removed a and edited c (which PM left alone) into z. z may be c's edit,
    // so it is not offered as a's replacement: a's conflict stays "PM's value vs removed", and z
    // arrives as an addition (c goes with Google's change).
    let base = card(&[
        d("email", "work", "a@example.com"),
        d("email", "work", "c@example.com"),
    ]);
    let pm = card(&[
        d("email", "work", "b@example.com"),
        d("email", "work", "c@example.com"),
    ]);
    let google = card(&[d("email", "work", "z@example.com")]);
    let o = run(
        &base,
        &pm,
        &["a@example.com", "c@example.com"],
        &google,
        &[],
    );
    assert_eq!(o.conflicts.len(), 1);
    assert!(o.conflicts[0].google.is_null());
    assert_eq!(o.conflicts[0].pm["value"], "b@example.com");
    assert!(o
        .apply
        .iter()
        .any(|a| matches!(a, Apply::AddItem { detail, .. } if detail.value == "z@example.com")));
}

/// Several items edited there at once are each edited in place where their labels tell them apart. Where they
/// don't, or something else has gone too, which became which is a guess: removed and added, as ever.
#[test]
fn several_items_edited_at_once_are_paired_only_when_that_is_plain() {
    let mail = |label: &str, name: &str| d("email", label, &format!("{name}@example.com"));
    let edits = |was: &[(&str, &str)], is: &[(&str, &str)], pm: Option<&[(&str, &str)]>| {
        let of = |items: &[(&str, &str)]| {
            let items = items.iter().map(|(label, name)| mail(label, name));
            card(&items.collect::<Vec<_>>())
        };
        let base = of(was);
        let mine = pm.map_or(base.clone(), of);
        let o = run(&base, &mine, &[], &of(is), &[]);
        assert!(o.conflicts.is_empty() && o.send.is_empty());
        let edited = |a: &&Apply| matches!(a, Apply::EditItem { .. });
        let edits = o.apply.iter().filter(edited);
        let edits = edits.map(|a| match a {
            Apply::EditItem { row, to, .. } => format!("{row} {}", &to.value[..1]),
            _ => unreachable!(),
        });
        (edits.collect::<Vec<_>>(), o.apply.len())
    };
    let was = [("home", "a"), ("work", "b"), ("other", "c")];
    // In whatever order they come (but for the first, which is the main one).
    let (paired, all) = edits(&was, &[("home", "x"), ("other", "c"), ("work", "y")], None);
    assert_eq!((paired, all), (vec!["0 x".into(), "1 y".into()], 2));
    // One label for both; one of the two gone; relabelled as well; and one PM has taken out.
    let alike = [("home", "a"), ("home", "b")];
    assert_eq!(
        edits(&alike, &[("home", "x"), ("home", "y")], None).0.len(),
        0
    );
    assert_eq!(edits(&was[..2], &[("home", "x")], None).0.len(), 0);
    let moved = [("home", "x"), ("mobile", "y")];
    assert_eq!(edits(&was[..2], &moved, None).0.len(), 0);
    let (was, is) = (
        [("home", "a"), ("work", "b"), ("work", "e")],
        [("home", "x"), ("work", "y")],
    );
    assert_eq!(edits(&was, &is, Some(&was[..2])).0.len(), 0);
}

/// Something PM sent, unheard, that says something else there: asked about when it is one of a kind and
/// label, never when it could be news of its own.
#[test]
fn what_pm_sent_and_was_changed_there_is_told_from_what_is_new() {
    let mail = |label: &str, name: &str| d("email", label, &format!("{name}@example.com"));
    let none = Card::default();
    let asked = |agreed: &Card, sent: &[CardDetail], now: &[CardDetail], pm: &[CardDetail]| {
        let found = changed_unheard(agreed, &card(sent), &card(now), &card(pm));
        let found = found
            .iter()
            .map(|i| format!("{}>{}", &i.key[..1], &i.theirs.value[..1]));
        found.collect::<Vec<_>>()
    };
    let (a, x) = (mail("home", "a"), mail("home", "x"));
    let one = std::slice::from_ref;
    assert_eq!(asked(&none, one(&a), one(&x), one(&a)), ["a>x"]);
    // PM has edited it since, or taken it out.
    assert_eq!(
        asked(&none, one(&a), one(&x), &[mail("home", "b")]),
        ["a>x"]
    );
    assert_eq!(asked(&none, one(&a), one(&x), &[]), ["a>x"]);
    // It is there, whatever else is; PM says the same by now; it has another label; or it could be two.
    assert!(asked(&none, one(&a), &[a.clone(), x.clone()], one(&a)).is_empty());
    assert!(asked(&none, one(&a), one(&x), one(&x)).is_empty());
    assert!(asked(&none, one(&a), &[mail("work", "x")], one(&a)).is_empty());
    let two = [x.clone(), mail("home", "y")];
    assert!(asked(&none, one(&a), &two, one(&a)).is_empty());
    // Beside something agreed: while that is there, the new one can only be PM's.
    let agreed = card(&[mail("home", "o")]);
    let sent = [mail("home", "o"), a.clone()];
    assert_eq!(
        asked(&agreed, &sent, &[mail("home", "o"), x.clone()], &sent),
        ["a>x"]
    );
    assert!(asked(&agreed, &sent, one(&x), &sent).is_empty());
}

#[test]
fn the_same_item_written_two_ways_is_not_a_conflict_without_a_base() {
    let pm = card(&[d("email", "", "Sam@Example.com")]);
    let google = card(&[d("email", "", "sam@example.com")]);
    let pm_side = Side {
        card: &pm,
        starred: false,
        src_keys: &[],
    };
    let g_side = Side {
        card: &google,
        starred: false,
        src_keys: &[],
    };
    let o = merge(None, &pm_side, &g_side, &[], NOW);
    assert!(
        o.conflicts.is_empty(),
        "the key says they are the same address"
    );
    assert!(o.apply.is_empty() && o.send.is_empty());
}

#[test]
fn a_pending_edit_keeps_its_src_key_so_it_stays_an_edit_in_place() {
    let base = card(&[d("email", "work", "a@example.com")]);
    let pm = card(&[d("email", "work", "b@example.com")]);
    let o = run(&base, &pm, &["a@example.com"], &base, &[]);
    assert!(matches!(o.send.as_slice(), [Send::EditItem { .. }]));
    assert!(o.frozen_rows.is_empty());
    assert_eq!(
        o.keep_src_rows(),
        [0],
        "an unsent edit is not reset to its new value"
    );
    // A row that agrees with Google is free to be reset.
    let o = run(&base, &base, &["a@example.com"], &base, &[]);
    assert!(o.keep_src_rows().is_empty());
}

#[test]
fn a_school_compares_its_field_of_study_and_not_a_title() {
    let school = |field: &str| CardDetail {
        parts: Some(json!({ "field": field })),
        ..d("school", "", "Example College")
    };
    let base = card(&[school("Maths")]);
    let o = run(&base, &card(&[school("Physics")]), &[], &base, &[]);
    assert!(o.conflicts.is_empty() && o.apply.is_empty());
    assert!(
        matches!(o.send.as_slice(), [Send::EditItem { attrs, .. }] if attrs.as_slice() == ["parts.field"])
    );
    // Google changes it, PM doesn't: PM's `field` is what is updated.
    let o = run(&base, &base, &[], &card(&[school("Chemistry")]), &[]);
    match o.apply.as_slice() {
        [Apply::EditItem { to, .. }] => {
            assert_eq!(to.parts.as_ref().unwrap()["field"], "Chemistry")
        }
        _ => panic!("one edit to apply"),
    }
}

#[test]
fn the_new_snapshot_is_googles_copy_whatever_happened() {
    let base = card(&[d("email", "", "a@example.com")]);
    let mut pm = base.clone();
    pm.notes = "Mine".into();
    let google = card(&[
        d("email", "", "a@example.com"),
        d("phone", "", "+44 7700 900108"),
    ]);
    let o = run(&base, &pm, &[], &google, &[]);
    assert!(o.snapshot == google);
}

// --- a write nobody answered --------------------------------------------------------------------------

/// What each side does next when PM's last write (`was` to `put`) had no answer, the contact now says
/// `now` and PM says `mine`: PM's value after the merge, what is sent, and whether the user is asked.
fn after_a_silence(was: &Card, put: &Card, now: &Card, mine: &Card, src: &[&str]) -> Outcome {
    let (base, renamed) = base_after(was, put, now, mine);
    // As the caller pairs PM's rows anew.
    let kinds = mine.details.iter().map(|d| &d.kind);
    let anew = |(kind, src): (&String, &&str)| {
        let mut renamed = renamed.iter();
        let item = renamed.find(|r| r.kind == *kind && r.was == *src);
        item.map_or(src.to_string(), |r| r.now.clone())
    };
    let src: Vec<String> = kinds.zip(src).map(anew).collect();
    let src: Vec<&str> = src.iter().map(String::as_str).collect();
    run(&base, mine, &src, now, &[])
}

#[test]
fn a_field_that_says_what_pm_sent_is_agreed_on_whatever_else_changed() {
    let notes = |text: &str| Card {
        notes: text.into(),
        ..card(&[])
    };
    let moved = |text: &str| Card {
        born_on: Some("--04-15".into()),
        ..notes(text)
    };
    // (was, sent, says now, PM now): (applied to PM, sent, asked)
    for (case, [was, put, now, mine], want) in [
        ("it arrived", ["a", "b", "b", "b"], (0, 0, 0)),
        ("arrived, and edited since", ["a", "b", "b", "c"], (0, 1, 0)),
        ("arrived, and undone since", ["a", "b", "b", "a"], (0, 1, 0)),
        ("arrived, and cleared since", ["", "b", "b", ""], (0, 1, 0)),
        ("it never arrived", ["a", "b", "a", "b"], (0, 1, 0)),
        ("never arrived, and undone", ["a", "b", "a", "a"], (0, 0, 0)),
        // Either it never arrived or it did and was changed: both sides spoke.
        ("something else there", ["a", "b", "d", "b"], (0, 0, 1)),
        ("and edited in PM", ["a", "b", "d", "c"], (0, 0, 1)),
        ("and undone in PM", ["a", "b", "d", "a"], (0, 0, 1)),
        ("the same in both", ["a", "b", "d", "d"], (0, 0, 0)),
        // PM's write was about something else.
        ("not sent, changed there", ["a", "a", "d", "a"], (1, 0, 0)),
        ("not sent, changed in PM", ["a", "a", "a", "c"], (0, 1, 0)),
    ] {
        // The birthday came in there meanwhile, so the contact as a whole isn't what PM sent.
        let o = after_a_silence(&notes(was), &notes(put), &moved(now), &notes(mine), &[]);
        let born = |a: &&Apply| matches!(a, Apply::Set(Single::BornOn, Some(_)));
        assert_eq!(o.apply.iter().filter(born).count(), 1, "{case}");
        let did = (o.apply.len() - 1, o.send.len(), o.conflicts.len());
        assert_eq!(did, want, "{case}");
    }
}

#[test]
fn a_detail_that_says_what_pm_sent_is_agreed_on_too() {
    let mail = |name: &str| d("email", "home", &format!("{name}@example.org"));
    let phone = d("phone", "", "+44 7700 900108");
    let of = |names: &str| -> Vec<CardDetail> {
        let names = names.split_terminator(' ');
        names.map(mail).collect()
    };
    for (case, [was, put, now, mine], src, want) in [
        ("edited, arrived", ["a", "b", "b", "b"], "a", (0, 0, 0)),
        // The line that arrived is PM's own, and the one PM has edited again.
        ("and edited again", ["a", "b", "b", "c"], "a", (0, 1, 0)),
        ("and put back", ["a", "b", "b", "a"], "a", (0, 1, 0)),
        ("never arrived", ["a", "b", "a", "b"], "a", (0, 1, 0)),
        ("something else there", ["a", "b", "d", "b"], "a", (0, 0, 1)),
        (
            "added, arrived, removed",
            ["a", "a b", "a b", "a"],
            "a",
            (0, 1, 0),
        ),
        (
            "removed, arrived, back",
            ["a b", "a", "a", "a b"],
            "a",
            (0, 1, 0),
        ),
        (
            "removed, never arrived",
            ["a b", "a", "a b", "a"],
            "a",
            (0, 1, 0),
        ),
        // Undone in PM with something else there: both spoke, like a value of its own.
        (
            "put back, another there",
            ["a", "b", "d", "a"],
            "a",
            (0, 0, 1),
        ),
    ] {
        let there: Vec<CardDetail> = of(now).into_iter().chain([phone.clone()]).collect();
        let key = format!("{src}@example.org");
        let (was, put, now, mine) = (
            card(&of(was)),
            card(&of(put)),
            card(&there),
            card(&of(mine)),
        );
        let o = after_a_silence(&was, &put, &now, &mine, &[&key]);
        let phones =
            |a: &&Apply| matches!(a, Apply::AddItem { detail, .. } if detail.kind == "phone");
        assert_eq!(o.apply.iter().filter(phones).count(), 1, "{case}");
        let did = (o.apply.len() - 1, o.send.len(), o.conflicts.len());
        assert_eq!(did, want, "{case}");
    }
}

/// A label PM changed, with another there by the time it looks: whether PM still means its own or has put
/// the old one back, both sides have spoken.
#[test]
fn a_relabelled_detail_with_another_label_there_is_asked_about() {
    let mail = |label: &str| card(&[d("email", label, "a@example.org")]);
    for mine in ["work", "home", "school"] {
        let mine = mail(mine);
        let o = after_a_silence(
            &mail("home"),
            &mail("work"),
            &mail("other"),
            &mine,
            &["a@example.org"],
        );
        let did = (o.apply.len(), o.send.len(), o.conflicts.len());
        assert_eq!(did, (0, 0, 1));
    }
}

/// Which of a kind comes first is part of what a write says, and nothing PM lost sight of is made up:
/// what it didn't send stays as it was agreed.
#[test]
fn an_order_pm_sent_is_agreed_on_only_when_it_is_there() {
    let (a, b) = (
        d("email", "", "a@example.org"),
        d("email", "", "b@example.org"),
    );
    let (ab, ba) = (card(&[a.clone(), b.clone()]), card(&[b, a]));
    let mut there = ba.clone();
    there.notes = "New".into();
    assert!(base_after(&ab, &ba, &there, &ba).0.details == ba.details);
    there.details = ab.details.clone();
    assert!(base_after(&ab, &ba, &there, &ba).0.details == ab.details);
    // Exactly what was sent: all of it is agreed, but for the labels, which no write says.
    let was = Card {
        labels: vec!["Walks".into()],
        ..card(&[])
    };
    let mut put = card(&[d("phone", "", "1")]);
    put.display_name = "S. Example".into();
    let (base, _) = base_after(&was, &put, &put, &put);
    let labelled = Card {
        labels: was.labels,
        ..put
    };
    assert!(base == labelled);
}

/// What a provider lost of a write it took is told from what a person did there: a value PM had just put
/// that is missing, cut or what it was before. Anything else there is somebody's word, and read as such.
#[test]
fn what_a_provider_lost_of_a_write_is_told_from_a_change() {
    let noted = |notes: &str, details: &[CardDetail]| Card {
        notes: notes.into(),
        ..card(details)
    };
    let (one, two) = (d("phone", "", "0111"), d("phone", "", "0222"));
    let was = noted("Old", std::slice::from_ref(&one));
    let sent = noted("A new note", &[one.clone(), two.clone()]);
    let lost = |now: &Card| not_kept(&was, &sent, now).map(|(_, fields)| fields);
    assert_eq!(lost(&sent), None);
    for (left, told) in [
        ("", true),
        ("A new", true),
        ("Old", true),
        ("A newer note", false),
        ("Theirs", false),
    ] {
        let there = noted(left, &sent.details);
        let want = told.then(|| vec!["notes".to_string()]);
        assert_eq!(lost(&there), want, "{left:?}");
    }
    // The number PM added is gone; or it is, with another there that is somebody's.
    let gone = noted("A new note", std::slice::from_ref(&one));
    let (agreed, fields) = not_kept(&was, &sent, &gone).unwrap();
    assert_eq!(fields, ["phone"]);
    assert!(agreed == gone);
    let other = noted("A new note", &[one.clone(), d("phone", "", "0333")]);
    assert_eq!(lost(&other), None);
    // One that was there before PM wrote was not PM's to lose: somebody took it off.
    let without = noted("A new note", std::slice::from_ref(&two));
    assert_eq!(lost(&without), None);
    // One of two PM added is gone, and the other is there in another form.
    let three = noted(
        "A new note",
        &[one.clone(), two.clone(), d("phone", "", "0444")],
    );
    assert_eq!(
        not_kept(&was, &three, &other).map(|(_, fields)| fields),
        Some(vec!["phone".to_string()])
    );
    // Where another came as well, that one is not part of the agreed copy: PM has yet to hear of it.
    let (agreed, _) = not_kept(&was, &three, &other).unwrap();
    assert!(agreed.details == [one.clone()]);
    // One PM sent and one PM left alone are gone: the second is somebody's doing, and stays a removal.
    let (agreed, _) = not_kept(
        &was,
        &three,
        &noted("A new note", std::slice::from_ref(&two)),
    )
    .unwrap();
    assert!(agreed.details == [two.clone(), one.clone()]);
    // A label PM put on it that isn't kept.
    let labelled = card(&[d("phone", "Boat", "0111")]);
    let bare = card(&[one]);
    let (agreed, fields) = not_kept(&card(&[]), &labelled, &bare).unwrap();
    assert!(agreed == bare && fields == ["phone"]);
}

/// Apple giving back what was there before PM's write is no change made there either: a label or a title, a
/// value cut short, something PM took off, the one name of somebody without parts.
#[test]
fn a_change_the_provider_undid_is_not_followed() {
    let lost = |was: &[CardDetail], sent: &[CardDetail], now: &[CardDetail]| {
        let kept = not_kept(&card(was), &card(sent), &card(now));
        kept.map(|(agreed, fields)| {
            assert!(agreed == card(now));
            fields
        })
    };
    let mail = |label: &str| [d("email", label, "a@example.org")];
    let told = |kind: &str| Some(vec![kind.to_string()]);
    assert_eq!(
        lost(&mail("home"), &mail("work"), &mail("home")),
        told("email")
    );
    assert_eq!(lost(&mail("home"), &mail("work"), &mail("school")), None);
    let at = |title: &str| [job("Acme", title, "")];
    assert_eq!(lost(&at("Clerk"), &at("Boss"), &at("Clerk")), told("work"));
    assert_eq!(
        lost(&at("Clerk"), &at("Kite maker"), &at("Kite")),
        told("work")
    );
    assert_eq!(lost(&at("Clerk"), &at("Boss"), &at("Chair")), None);
    let web = |url: &str| [d("web", "", url)];
    let (long, short) = ("https://example.org/a/long/one", "https://example.org/a/lo");
    assert_eq!(lost(&[], &web(long), &web(short)), told("web"));
    // Taken off in PM, and still there; and gone, as it should be.
    assert_eq!(lost(&mail("home"), &[], &mail("home")), told("email"));
    assert_eq!(lost(&mail("home"), &[], &[]), None);

    let named = |name: &str| Card {
        display_name: name.into(),
        ..Card::default()
    };
    let (was, sent) = (named("The plumber"), named("The roofer"));
    let (agreed, fields) = not_kept(&was, &sent, &was).unwrap();
    assert!(agreed == was && fields.is_empty());
    assert!(not_kept(&was, &sent, &named("Bob the roofer")).is_none());
    let cleared = Card {
        notes: "Old".into(),
        ..Card::default()
    };
    let (_, fields) = not_kept(&cleared, &Card::default(), &cleared).unwrap();
    assert_eq!(fields, ["notes"]);
}
