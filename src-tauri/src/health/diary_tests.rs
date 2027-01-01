// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Made-up days, entered in PM and brought in from another app.

use super::*;
use crate::health::moods;
use crate::health::store_testing::{day, empty_store};

const TODAY: &str = "2026-05-20";

fn days() -> Days {
    Days {
        from: day("2026-05-01"),
        to: day("2026-06-01"),
    }
}

fn on(at: &str, step: u8, picked: &[&str]) -> Draft {
    let (on, time) = at.split_once(' ').unwrap_or((at, ""));
    Draft {
        id: None,
        day: day(on),
        time: (!time.is_empty()).then(|| time.into()),
        step,
        activities: picked.iter().map(|id| (*id).into()).collect(),
        note: String::new(),
    }
}

fn keep(conn: &Connection, draft: &Draft) -> Result<String> {
    let tx = conn.unchecked_transaction().unwrap();
    let id = save(&tx, draft, day(TODAY), 7)?;
    tx.commit().unwrap();
    Ok(id)
}

fn does(conn: &Connection, what: serde_json::Value) -> Result<()> {
    let tx = conn.unchecked_transaction().unwrap();
    change(&tx, serde_json::from_value(what).unwrap())?;
    tx.commit().unwrap();
    Ok(())
}

/// What is offered, as `group: one, two`.
fn offered(conn: &Connection) -> Vec<String> {
    let all = choices(conn).unwrap().groups;
    let seen = all.into_iter().filter(|g| !g.hidden);
    seen.map(|g| {
        let names = g.activities.into_iter().filter(|a| !a.hidden);
        let names: Vec<_> = names.map(|a| a.name).collect();
        format!("{}: {}", g.name, names.join(", "))
    })
    .collect()
}

fn id_of(conn: &Connection, name: &str) -> String {
    namesake(&choices(conn).unwrap(), name, None).unwrap().id
}

/// Entries of a Daylio file, each `day step word` and what was done.
fn from_daylio(conn: &Connection, all: &[(&str, u8, &str, &[&str])]) {
    let entries: Vec<_> = all
        .iter()
        .map(|(on, _, name, did)| moods::Entry {
            day: day(on),
            time: None,
            name: (*name).into(),
            activities: did.iter().map(|d| (*d).into()).collect(),
            title: None,
            note: None,
        })
        .collect();
    let steps: Vec<_> = all
        .iter()
        .map(|(_, step, name, _)| moods::Step {
            name: (*name).into(),
            step: *step,
        })
        .collect();
    let tx = conn.unchecked_transaction().unwrap();
    moods::take_in(&tx, &Source::only(SourceKind::Daylio), &entries, &steps, 1).unwrap();
    tx.commit().unwrap();
}

#[test]
fn an_entry_is_kept_changed_and_deleted() {
    let (_dir, conn) = empty_store();
    let mut draft = on(
        "2026-05-20 21:30",
        4,
        &["did.reading", "weather.rain", "did.reading"],
    );
    draft.note = "  Rain all day. \n".into();
    let id = keep(&conn, &draft).unwrap();
    let all = read(&conn, days()).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!((all[0].name.as_str(), all[0].step), ("Good", 4));
    assert_eq!(all[0].activities, ["Reading", "Rain"]);
    assert_eq!(all[0].note.as_deref(), Some("Rain all day."));
    assert_eq!(
        (all[0].time.as_deref(), all[0].from),
        (Some("21:30"), SourceKind::Pm)
    );

    let changed = Draft {
        id: Some(id.clone()),
        ..on("2026-05-19", 2, &[])
    };
    assert_eq!(keep(&conn, &changed).unwrap(), id);
    let all = read(&conn, days()).unwrap();
    assert_eq!(
        (all.len(), all[0].day.as_str(), all[0].step),
        (1, "2026-05-19", 2)
    );
    assert_eq!((&all[0].time, &all[0].note), (&None, &None));
    assert!(has(&conn, day("2026-05-19")).unwrap() && !has(&conn, day(TODAY)).unwrap());

    delete(&conn, &id).unwrap();
    assert!(read(&conn, days()).unwrap().is_empty());
    assert!(delete(&conn, &id).is_err() && keep(&conn, &changed).is_err());
}

#[test]
fn what_cannot_be_is_refused() {
    let (_dir, conn) = empty_store();
    assert!(keep(&conn, &on("2026-05-21", 3, &[])).is_err(), "tomorrow");
    for step in [0, 6] {
        assert!(keep(&conn, &on(TODAY, step, &[])).is_err());
    }
    for time in ["24:00", "9:30", "21:30:00", "noon"] {
        assert!(keep(&conn, &on(&format!("{TODAY} {time}"), 3, &[])).is_err());
    }
    // An activity nobody knows is left out, and the day is kept.
    keep(&conn, &on(TODAY, 3, &["did.nothing", "did.work"])).unwrap();
    let all = read(&conn, days()).unwrap();
    assert_eq!(
        all[0].picked.as_deref(),
        Some(&["did.work".to_string()][..])
    );
}

/// An id that is used twice, or that changed its place in the code, would change what old days say.
#[test]
fn every_id_of_pms_own_is_one_and_says_its_group() {
    let mut met = HashSet::new();
    for (group, name, own) in GROUPS {
        assert!(met.insert(group) && !name().is_empty());
        for (id, name) in own {
            assert!(met.insert(id) && !name().is_empty());
            assert_eq!(id.split_once('.').unwrap().0, group);
        }
    }
    let names: HashSet<_> = GROUPS.iter().flat_map(|g| g.2).map(|(_, n)| n()).collect();
    assert_eq!(names.len(), GROUPS.iter().map(|g| g.2.len()).sum::<usize>());
}

#[test]
fn a_new_name_is_said_on_every_day_that_has_it() {
    let (_dir, conn) = empty_store();
    keep(&conn, &on("2026-05-02", 5, &["did.walk"])).unwrap();
    does(
        &conn,
        serde_json::json!({"kind": "rename_activity", "id": "did.walk", "name": " A  long walk "}),
    )
    .unwrap();
    does(
        &conn,
        serde_json::json!({"kind": "word", "step": 5, "name": "Brilliant"}),
    )
    .unwrap();
    let felt = &moods::read(&conn, days(), 0).unwrap()[0];
    assert_eq!(
        (felt.name.as_str(), &felt.activities[..]),
        ("Brilliant", &["A long walk".to_string()][..])
    );
    let called = moods::called(&conn).unwrap();
    assert_eq!((called.len(), called[0].name.as_str()), (5, "Brilliant"));
    // Without a name it is PM's own again.
    does(
        &conn,
        serde_json::json!({"kind": "word", "step": 5, "name": ""}),
    )
    .unwrap();
    assert_eq!(choices(&conn).unwrap().words[4], "Great");
    assert!(does(
        &conn,
        serde_json::json!({"kind": "rename_activity", "id": "did.walk", "name": "work"})
    )
    .is_err());
}

#[test]
fn what_was_picked_is_hidden_and_not_deleted() {
    let (_dir, conn) = empty_store();
    for name in ["Chess", "Juggling"] {
        does(
            &conn,
            serde_json::json!({"kind": "add_activity", "group": "did", "name": name}),
        )
        .unwrap();
    }
    let chess = id_of(&conn, "chess");
    keep(&conn, &on("2026-05-02", 4, &[&chess])).unwrap();
    for name in ["Chess", "Juggling", "Work"] {
        let id = id_of(&conn, name);
        does(
            &conn,
            serde_json::json!({"kind": "remove_activity", "id": id}),
        )
        .unwrap();
    }
    let did = &offered(&conn)[1];
    assert!(!did.contains("Chess") && !did.contains("Juggling") && !did.contains("Work"));
    assert_eq!(read(&conn, days()).unwrap()[0].activities, ["Chess"]);
    let left: i64 = conn
        .query_row("SELECT count(*) FROM mood_activities", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, 2, "what nobody picked is gone, PM's own is hidden");
    // Adding it again is the same one.
    does(
        &conn,
        serde_json::json!({"kind": "add_activity", "group": "people", "name": "chess"}),
    )
    .unwrap();
    assert_eq!(id_of(&conn, "Chess"), chess);
    assert!(offered(&conn)[2].ends_with(", Chess"));
}

#[test]
fn groups_and_activities_can_be_put_in_order() {
    let (_dir, conn) = empty_store();
    does(
        &conn,
        serde_json::json!({"kind": "add_group", "name": "Food"}),
    )
    .unwrap();
    let food = choices(&conn).unwrap().groups.last().unwrap().id.clone();
    does(
        &conn,
        serde_json::json!({"kind": "move_activity", "id": "did.cooking", "group": food, "at": 0}),
    )
    .unwrap();
    does(
        &conn,
        serde_json::json!({"kind": "add_activity", "group": food, "name": "Ate out"}),
    )
    .unwrap();
    let out = id_of(&conn, "Ate out");
    does(
        &conn,
        serde_json::json!({"kind": "move_activity", "id": out, "group": food, "at": 0}),
    )
    .unwrap();
    assert_eq!(offered(&conn)[6], "Food: Ate out, Cooking");
    does(
        &conn,
        serde_json::json!({"kind": "remove_group", "id": "weather"}),
    )
    .unwrap();
    // Past the hidden one.
    does(
        &conn,
        serde_json::json!({"kind": "move_group", "id": food, "up": true}),
    )
    .unwrap();
    let names: Vec<_> = offered(&conn)
        .into_iter()
        .map(|g| g[..4].to_string())
        .collect();
    assert_eq!(names, ["Slee", "What", "Who ", "How ", "Food", "How "]);
    // A group comes back with what comes back into it.
    does(
        &conn,
        serde_json::json!({"kind": "bring_back", "id": "weather.snow"}),
    )
    .unwrap();
    assert!(offered(&conn).contains(&"Weather: Snow".to_string()));
    // Its activities were picked by nobody, but one is PM's, so the group is hidden and not deleted.
    does(
        &conn,
        serde_json::json!({"kind": "remove_group", "id": food}),
    )
    .unwrap();
    assert!(!offered(&conn).iter().any(|g| g.starts_with("Food")));
    does(
        &conn,
        serde_json::json!({"kind": "bring_back", "id": "did.cooking"}),
    )
    .unwrap();
    assert!(offered(&conn).contains(&"Food: Cooking".to_string()));
}

#[test]
fn what_somebody_had_in_daylio_goes_on_in_pm() {
    let (_dir, conn) = empty_store();
    from_daylio(
        &conn,
        &[
            ("2026-05-01", 5, "rad", &["reading", "pottery"]),
            ("2026-05-02", 4, "fine", &["pottery"]),
            ("2026-05-03", 4, "fine", &["pottery"]),
            ("2026-05-04", 4, "good", &[]),
        ],
    );
    assert_eq!(elsewhere(&conn).unwrap().activities, ["pottery", "reading"]);
    keep(&conn, &on("2026-05-10", 3, &["did.sport"])).unwrap();
    let tx = conn.unchecked_transaction().unwrap();
    take_over(&tx, true).unwrap();
    tx.commit().unwrap();
    assert!(elsewhere(&conn).unwrap().activities.is_empty());
    let words = choices(&conn).unwrap().words;
    assert_eq!(words, ["Awful", "Low", "Okay", "fine", "rad"]);
    // Theirs first. Of PM's own, what they had too and what they have picked since.
    let all: Vec<_> = offered(&conn)
        .into_iter()
        .filter(|g| !g.ends_with(": "))
        .collect();
    assert_eq!(
        all,
        [
            "From your other app: pottery",
            "What you did: Sport, Reading"
        ]
    );

    // One name for the days before and the days to come.
    let id = id_of(&conn, "pottery");
    does(
        &conn,
        serde_json::json!({"kind": "rename_activity", "id": id, "name": "Ceramics"}),
    )
    .unwrap();
    keep(&conn, &on("2026-05-11", 4, &[&id])).unwrap();
    let all = moods::read(&conn, days(), 0).unwrap();
    let has = all
        .iter()
        .filter(|f| f.activities.contains(&"Ceramics".to_string()));
    assert_eq!(has.count(), 4);
    // And the next file still finds its own words.
    from_daylio(&conn, &[("2026-05-01", 5, "rad", &["reading", "pottery"])]);
    assert!(elsewhere(&conn).unwrap().activities.is_empty());
    // Nobody can change or delete what came from a file here.
    let theirs = &read(&conn, days()).unwrap()[0];
    assert_eq!((theirs.from, &theirs.picked), (SourceKind::Daylio, &None));
    assert!(delete(&conn, &theirs.id).is_err());
}
