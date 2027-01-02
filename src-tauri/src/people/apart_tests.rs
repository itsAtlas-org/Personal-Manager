// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for taking a merge apart later. Every person is invented: example.com addresses and Ofcom
//! drama-range numbers.

use rusqlite::{params, Connection};
use serde_json::Value;

use super::{of, purge, separate, TOO_LATE};
use crate::error::Result;
use crate::people::merge::{merge_identical_pairs, undo_steps};
use crate::people::merge_tests::{
    as_json, create_on, creates_of, job, labelled, merge_ab, pairs_on_disk, rich_pair,
    sources_on_disk, with,
};
use crate::people::tests::{add_meeting, add_source, count, detail, person, store, text};
use crate::people::*;

/// The one merge that `person`'s record offers to take apart.
fn the_merge(conn: &Connection, person: i64) -> i64 {
    let merged = get_person(conn, person).unwrap().merged;
    assert_eq!(merged.len(), 1);
    merged[0].id
}

/// A record but for when it was last written.
fn record(conn: &Connection, id: i64) -> Value {
    let mut json = as_json(conn, id);
    json.as_object_mut().unwrap().remove("updated_at");
    json
}

fn refused(result: Result<i64>) {
    assert_eq!(result.unwrap_err().to_string(), TOO_LATE);
}

fn edit(conn: &Connection, id: i64, change: impl FnOnce(&mut PersonDraft)) {
    let p = get_person(conn, id).unwrap();
    let details = p.details.iter().map(|d| DetailDraft {
        id: Some(d.id),
        kind: d.kind.clone(),
        label: d.label.clone(),
        value: d.value.clone(),
        parts: d.parts.clone(),
        from_date: d.from_date.clone(),
        to_date: d.to_date.clone(),
        is_current: d.is_current,
        linked: d.linked.as_ref().map(|l| l.id),
    });
    let mut draft = PersonDraft {
        display_name: p.display_name.clone(),
        given_name: p.given_name.clone(),
        family_name: p.family_name.clone(),
        notes: p.notes.clone(),
        born_on: p.born_on.clone(),
        starred: p.starred,
        details: details.collect(),
        ..PersonDraft::default()
    };
    change(&mut draft);
    update_person(conn, id, &draft, &p.updated_at).unwrap();
}

fn values(conn: &Connection, id: i64, kind: &str) -> Vec<String> {
    let details = get_person(conn, id).unwrap().details.into_iter();
    details
        .filter(|d| d.kind == kind)
        .map(|d| d.value)
        .collect()
}

#[test]
fn two_people_nobody_touched_since_are_as_they_were() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    edit(&conn, b, |d| {
        d.born_on = Some("1990-05-01".into());
        d.starred = true;
    });
    let (a_before, b_before) = (record(&conn, a), record(&conn, b));
    let (pairs, sources) = (pairs_on_disk(&conn), sources_on_disk(&conn));
    merge_ab(&conn, a, b);
    let offered = of(&conn, a).unwrap();
    assert_eq!(offered[0].name, "Sam Reed");
    assert_eq!(separate(&conn, a, offered[0].id).unwrap(), b);
    assert_eq!(record(&conn, a), a_before);
    assert_eq!(record(&conn, b), b_before);
    assert_eq!(sources_on_disk(&conn), sources);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM interaction_people"), 3);
    // The finder doesn't offer them again: one more "not the same person".
    let now = pairs_on_disk(&conn);
    assert_eq!(now.len(), pairs.len() + 1);
    assert!(pairs.iter().all(|p| now.contains(p)));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 0);
    // Their contact had the merged record: it is owed its own again.
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"
        ),
        1
    );
}

/// What PM remembers about somebody goes back with them (`preferences.person_id`).
#[test]
fn a_memory_goes_back_to_whom_it_is_about() {
    use crate::preferences::{add_preference, describe};
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    let about = |id: i64| {
        let m = add_preference(&conn, "global", None, None, "Likes tea", "user", 1.0, true);
        let m = m.unwrap();
        describe(&conn, m, "fact", Some(id), None).unwrap();
        m
    };
    let (of_a, of_b) = (about(a), about(b));
    merge_ab(&conn, a, b);
    separate(&conn, a, of(&conn, a).unwrap()[0].id).unwrap();
    let whom = |m: i64| -> Option<i64> {
        let sql = "SELECT person_id FROM preferences WHERE id = ?1";
        conn.query_row(sql, [m], |r| r.get(0)).unwrap()
    };
    assert_eq!((whom(of_a), whom(of_b)), (Some(a), Some(b)));
}

#[test]
fn what_was_changed_since_stays_with_whoever_stayed() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    let b_before = record(&conn, b);
    merge_ab(&conn, a, b);
    edit(&conn, a, |d| {
        d.notes = "written since".into();
        // The other's job, changed; one's own phone, deleted; an email, added.
        let job = d.details.iter_mut().find(|d| d.kind == "work").unwrap();
        job.value = "Another Ltd".into();
        d.details
            .retain(|d| !(d.kind == "phone" && d.label == "home"));
        d.details.push(detail("email", "new@example.com"));
    });
    let since = create_label(&conn, "Since").unwrap();
    label_people(&conn, &[a], since).unwrap();
    let walk = add_meeting(&conn, "2026-11-01", "later", &[a]);

    separate(&conn, a, the_merge(&conn, a)).unwrap();
    assert_eq!(record(&conn, b), {
        // The row that was changed is the survivor's now, so this one has another id.
        let mut before = b_before.clone();
        let id = |v: &Value| {
            v["details"]
                .as_array()
                .unwrap()
                .iter()
                .position(|d| d["kind"] == "work")
        };
        let now = record(&conn, b);
        let (i, j) = (id(&before).unwrap(), id(&now).unwrap());
        assert_ne!(before["details"][i]["id"], now["details"][j]["id"]);
        before["details"][i]["id"] = now["details"][j]["id"].clone();
        before
    });
    let p = get_person(&conn, a).unwrap();
    assert_eq!(p.notes, "written since");
    assert_eq!(values(&conn, a, "work"), ["Another Ltd"]);
    assert!(values(&conn, a, "phone").is_empty());
    assert_eq!(
        values(&conn, a, "email"),
        ["sam@example.com", "new@example.com"]
    );
    let labels: Vec<_> = p.labels.iter().map(|l| l.name.as_str()).collect();
    assert_eq!(labels, ["Since"]);
    assert!(p.projects.is_empty());
    assert!(p.timeline.entries.iter().any(|e| e.id == walk));
    assert_eq!(p.timeline.entries.len(), 2);
}

/// A name chosen in the merge goes back to each, unless it was changed since.
#[test]
fn a_name_goes_back_whole_or_not_at_all() {
    for changed in [false, true] {
        let (_d, conn) = store();
        let (a, b) = (
            person(&conn, "Sam", "Reed"),
            person(&conn, "Samuel", "Reed"),
        );
        let choices = merge::MergeChoices {
            name: Some(merge::Side::Folded),
            ..Default::default()
        };
        merge::merge_people(&conn, a, b, &choices).unwrap();
        if changed {
            edit(&conn, a, |d| {
                d.family_name = "Reed-Chen".into();
                d.display_name = "Samuel Reed-Chen".into();
            });
        }
        separate(&conn, a, the_merge(&conn, a)).unwrap();
        let name = |id| {
            let p = get_person(&conn, id).unwrap();
            format!("{}/{} {}", p.display_name, p.given_name, p.family_name)
        };
        let stayed = if changed {
            "Samuel Reed-Chen/Samuel Reed-Chen"
        } else {
            "Sam Reed/Sam Reed"
        };
        assert_eq!(name(a), stayed);
        assert_eq!(name(b), "Samuel Reed/Samuel Reed");
    }
}

/// While they were one, their contact agreed with the merged record. Each of the details that come back is
/// the item of it that it was last, so the next send changes the items and doesn't add them anew.
#[test]
fn details_keep_which_item_of_the_contact_they_are() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    let link = conn
        .query_row("SELECT id FROM person_sources", [], |r| r.get(0))
        .unwrap();
    merge_ab(&conn, a, b);
    in_tx(&conn, |tx| pairs::agree(tx, a, link, &[])).unwrap();
    separate(&conn, a, the_merge(&conn, a)).unwrap();
    let keys = pairs::keys_of(&conn, b, link).unwrap();
    assert_eq!(keys.len(), 3, "the email the two shared among them");
    in_tx(&conn, |tx| pairs::name_links(tx, b)).unwrap();
}

#[test]
fn a_merge_can_be_taken_apart_for_thirty_days() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    merge_ab(&conn, a, b);
    let merge = the_merge(&conn, a);
    let aged = |days: i64| {
        conn.execute(
            "UPDATE person_merges SET merged_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?1)",
            [format!("-{days} days")],
        )
        .unwrap();
        in_tx(&conn, |tx| purge(tx, &now(tx)?)).unwrap()
    };
    assert_eq!(aged(29), 0);
    assert_eq!(the_merge(&conn, a), merge);
    conn.execute(
        "UPDATE person_merges SET merged_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days')",
        [],
    )
    .unwrap();
    assert!(get_person(&conn, a).unwrap().merged.is_empty());
    refused(separate(&conn, a, merge));
    assert_eq!(aged(31), 1);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 0);
    refused(separate(&conn, a, merge));
}

#[test]
fn the_undo_of_a_merge_leaves_nothing_to_take_apart() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    let step = merge_ab(&conn, a, b);
    undo_steps(&conn, &[step]).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 0);

    // And once two people are separated, the merge's Undo is over.
    let step = merge_ab(&conn, a, b);
    separate(&conn, a, the_merge(&conn, a)).unwrap();
    let apart = [a, b].map(|id| as_json(&conn, id));
    assert!(undo_steps(&conn, &[step]).is_err());
    assert_eq!([a, b].map(|id| as_json(&conn, id)), apart);

    // Two merges of a batch, the second of somebody who had just taken one in.
    let all: Vec<i64> = ["1", "2", "3"]
        .map(|_| create_person(&conn, &with("Ada", "Park", vec![])).unwrap())
        .to_vec();
    let (_, steps) = merge_identical_pairs(&conn, &[(all[1], all[2]), (all[0], all[1])]).unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(get_person(&conn, all[0]).unwrap().merged.len(), 1);
    undo_steps(&conn, &steps).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 0);
}

/// B went into A and A into C. C can be parted from A, and then A from B, each for its own thirty days.
#[test]
fn a_merge_inside_a_merge_comes_back_with_its_person() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    let c = create_person(
        &conn,
        &with("Sam", "Reed", vec![detail("email", "c@example.com")]),
    );
    let c = c.unwrap();
    let before = [a, b, c].map(|id| record(&conn, id));
    merge_ab(&conn, a, b);
    let first = the_merge(&conn, a);
    merge_ab(&conn, c, a);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 1);
    assert_eq!(separate(&conn, c, the_merge(&conn, c)).unwrap(), a);
    assert!(get_person(&conn, c).unwrap().merged.is_empty());
    assert_eq!(the_merge(&conn, a), first);
    assert_eq!(separate(&conn, a, first).unwrap(), b);
    assert_eq!([a, b, c].map(|id| record(&conn, id)), before);

    // The inner one's time is up first: it goes from the copy it is in.
    merge_ab(&conn, a, b);
    conn.execute(
        "UPDATE person_merges SET merged_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days')",
        [],
    )
    .unwrap();
    merge_ab(&conn, c, a);
    assert!(text(&conn, "SELECT step FROM person_merges").contains("Chair"));
    assert_eq!(in_tx(&conn, |tx| purge(tx, &now(tx)?)).unwrap(), 1);
    separate(&conn, c, the_merge(&conn, c)).unwrap();
    assert!(get_person(&conn, a).unwrap().merged.is_empty());
}

/// Two people merged into one, and the first of them taken out while the second stays.
#[test]
fn either_of_two_merges_can_be_taken_apart_first() {
    for first in [0, 1] {
        let (_d, conn) = store();
        let a = person(&conn, "Ada", "Park");
        let [b, c] = ["b@example.com", "c@example.com"]
            .map(|m| create_person(&conn, &with("Ada", "Park", vec![detail("email", m)])).unwrap());
        merge_ab(&conn, a, b);
        merge_ab(&conn, a, c);
        let mut merged = of(&conn, a).unwrap();
        // The newest is offered first.
        let one = merged.remove(first);
        let (out, left) = if first == 0 { (c, "b") } else { (b, "c") };
        assert_eq!(separate(&conn, a, one.id).unwrap(), out);
        assert_eq!(values(&conn, a, "email"), [format!("{left}@example.com")]);
        assert_eq!(get_person(&conn, a).unwrap().folded_idents.len(), 1);
        separate(&conn, a, merged[0].id).unwrap();
        assert!(values(&conn, a, "email").is_empty());
        assert!(get_person(&conn, a).unwrap().folded_idents.is_empty());
    }
}

#[test]
fn a_project_that_was_renamed_or_merged_meanwhile_is_still_theirs() {
    let (_d, conn) = store();
    let (a, b, _x) = rich_pair(&conn);
    conn.execute_batch("INSERT INTO projects(name) VALUES ('Park'), ('Meadow')")
        .unwrap();
    link_person_project(&conn, a, "Meadow").unwrap();
    link_person_project(&conn, b, "Park").unwrap();
    merge_ab(&conn, a, b);
    // One renamed, one merged into a project that whoever stayed was on already.
    crate::projects::rename_project_satellites(&conn, "Garden", "Orchard").unwrap();
    crate::projects::rename_project_satellites(&conn, "Park", "Meadow").unwrap();
    separate(&conn, a, the_merge(&conn, a)).unwrap();
    let projects = |id| get_person(&conn, id).unwrap().projects;
    assert_eq!(projects(a), ["Meadow"]);
    assert_eq!(projects(b), ["Meadow", "Orchard"]);
}

/// What can't come back is left out: a label, a project or a relation's person that was deleted since.
/// Somebody renamed has their new name on the relation.
#[test]
fn what_is_gone_since_is_left_out() {
    let (_d, conn) = store();
    let (a, b, x) = rich_pair(&conn);
    let y = person(&conn, "Yan", "Moss");
    edit(&conn, b, |d| {
        for other in [x, y] {
            d.details.push(DetailDraft {
                linked: Some(other),
                ..labelled("relation", "A friend", "friend")
            });
        }
    });
    merge_ab(&conn, a, b);
    let label = conn
        .query_row("SELECT id FROM contact_labels", [], |r| r.get(0))
        .unwrap();
    delete_label(&conn, label).unwrap();
    conn.execute("DELETE FROM projects", []).unwrap();
    edit(&conn, y, |d| {
        d.family_name = "Fern".into();
        d.display_name = "Yan Fern".into();
    });
    trash_people(&conn, &[x], &[]).unwrap();
    delete_people_now(&conn, &[x]).unwrap();
    separate(&conn, a, the_merge(&conn, a)).unwrap();
    let p = get_person(&conn, b).unwrap();
    assert!(p.labels.is_empty() && p.projects.is_empty());
    assert_eq!(values(&conn, b, "relation"), ["Xia Chen", "Yan Fern"]);
    let linked: Vec<_> = p.details.iter().filter_map(|d| d.linked.as_ref()).collect();
    assert_eq!(linked.len(), 1);
}

#[test]
fn a_create_the_merge_dropped_waits_again() {
    let (_d, conn) = store();
    let (a, b) = (person(&conn, "Sam", "Reed"), person(&conn, "Sam", "Reed"));
    add_source(&conn, a, "google", Some("people/c1"), "linked", None);
    let acct = text(&conn, "SELECT account FROM person_sources");
    create_on(&conn, b, &acct, false);
    merge_ab(&conn, a, b);
    assert!(creates_of(&conn, a, &acct).is_empty());
    separate(&conn, a, the_merge(&conn, a)).unwrap();
    assert_eq!(creates_of(&conn, b, &acct).len(), 1);
    assert!(creates_of(&conn, a, &acct).is_empty());
}

/// Not for somebody in Trash, and the copy goes with them for good.
#[test]
fn the_copy_goes_with_whoever_stayed() {
    let (_d, conn) = store();
    let (a, b) = (
        create_person(&conn, &with("Sam", "Reed", vec![])).unwrap(),
        create_person(
            &conn,
            &with("Sam", "Reed", vec![job("Example Ltd", "Chair")]),
        )
        .unwrap(),
    );
    merge_ab(&conn, a, b);
    let merge = the_merge(&conn, a);
    trash_people(&conn, &[a], &[]).unwrap();
    assert!(separate(&conn, a, merge).is_err());
    assert!(conn
        .query_row("SELECT 1 FROM people WHERE id = ?1", params![b], |_| Ok(()))
        .is_err());
    delete_people_now(&conn, &[a]).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_merges"), 0);
}
