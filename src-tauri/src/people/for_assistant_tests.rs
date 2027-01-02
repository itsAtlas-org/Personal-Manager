// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who the assistant is told of, and what. Every person is invented: example.com addresses.

use super::super::tests::{person, store};
use super::super::timeline::{add_interaction, InteractionDraft};
use super::*;

const TODAY: &str = "2026-12-29";

struct Asked {
    guests: Vec<String>,
    titles: Vec<String>,
    projects: Vec<String>,
    tasks: Vec<(i64, String)>,
    since: Option<&'static str>,
}

fn asked() -> Asked {
    Asked {
        guests: Vec::new(),
        titles: Vec::new(),
        projects: Vec::new(),
        tasks: Vec::new(),
        since: None,
    }
}

fn who(conn: &Connection, of: &Asked) -> People {
    let now = Now {
        today: TODAY.parse().unwrap(),
        guests: &of.guests,
        titles: &of.titles,
        projects: &of.projects,
        tasks: &of.tasks,
        since: of.since,
        last_mail: &|_| Ok(Default::default()),
    };
    who_matters(conn, &now).unwrap()
}

fn lines(people: &People) -> Vec<&str> {
    people.known.iter().map(|k| k.line.as_str()).collect()
}

fn detail(conn: &Connection, person: i64, kind: &str, value: &str) {
    conn.execute(
        "INSERT INTO person_details(person_id, kind, value, value_key) VALUES (?1, ?2, ?3, ?4)",
        params![person, kind, value, email_key(value)],
    )
    .unwrap();
}

fn born(conn: &Connection, person: i64, on: &str) {
    conn.execute(
        "UPDATE people SET birthday = ?2 WHERE id = ?1",
        params![person, on],
    )
    .unwrap();
}

#[test]
fn nobody_matters_in_an_empty_address_book_and_the_rest_are_only_counted() {
    let (_d, conn) = store();
    let none = who(&conn, &asked());
    assert_eq!((none.known.len(), none.others), (0, 0));
    person(&conn, "Mia", "Moore");
    person(&conn, "Kay", "Kept");
    let quiet = who(&conn, &asked());
    assert_eq!((quiet.known.len(), quiet.others), (0, 2));
}

#[test]
fn a_guest_comes_first_with_everything_pm_knows() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    detail(&conn, mia, KIND_EMAIL, "mia@example.com");
    detail(&conn, mia, "phone", "+44 20 7946 0000");
    conn.execute(
        "UPDATE people SET notes = 'Prefers mornings', met_where = 'Choir' WHERE id = ?1",
        [mia],
    )
    .unwrap();
    add_interaction(
        &conn,
        &InteractionDraft {
            kind: "met".into(),
            on_date: "2026-12-01".into(),
            people: vec![mia],
            note: "Talked about the tour".into(),
            ..Default::default()
        },
    )
    .unwrap();
    person(&conn, "Kay", "Kept");
    let of = Asked {
        guests: vec!["MIA@example.com".into(), "nobody@example.com".into()],
        ..asked()
    };
    let people = who(&conn, &of);
    assert_eq!(
        (people.known.len(), people.others, people.known[0].rank),
        (1, 1, 0)
    );
    let line = &people.known[0].line;
    assert!(line.starts_with("Mia Moore: "), "{line}");
    for part in [
        "guest",
        "mia@example.com",
        "+44 20 7946 0000",
        "Prefers mornings",
        "Choir",
        "2026-12-01 met Talked about the tour",
    ] {
        assert!(line.contains(part), "{part} in {line}");
    }
}

#[test]
fn those_it_is_time_to_be_in_touch_with_matter_a_few_at_most() {
    let (_d, conn) = store();
    let mut ids = Vec::new();
    for n in 0..REACH_OUT_MOST + 3 {
        ids.push(person(&conn, &format!("Mia{n:02}"), "Moore"));
    }
    in_touch::keep(&conn, &ids, in_touch::Every::from_word("P6W")).unwrap();
    conn.execute("UPDATE people SET touch_since = '2026-10-01'", [])
        .unwrap();
    // The one seen lately isn't due; she still says so where she is told of.
    add_interaction(
        &conn,
        &InteractionDraft {
            kind: "call".into(),
            on_date: "2026-12-20".into(),
            people: vec![ids[0]],
            ..Default::default()
        },
    )
    .unwrap();
    let people = who(&conn, &asked());
    assert_eq!((people.known.len(), people.others), (REACH_OUT_MOST, 3));
    let line = &people.known[0].line;
    assert!(line.starts_with("Mia01 Moore: it is time to be in touch with them"));
    assert!(line.contains(
        "the user wants to be in touch every 6 weeks, nothing logged yet, next by 2026-11-12"
    ));

    // A mail where that may be known, and she isn't due any more.
    detail(&conn, ids[1], "email", "mia@example.com");
    let now = Now {
        today: TODAY.parse().unwrap(),
        guests: &["mia@example.com".into()],
        titles: &[],
        projects: &[],
        tasks: &[],
        since: None,
        last_mail: &|who| {
            assert_eq!(who, ["mia@example.com"]);
            Ok([(who[0].to_owned(), "2026-12-21T10:00:00Z".to_owned())].into())
        },
    };
    let people = who_matters(&conn, &now).unwrap();
    let line = &people.known[0].line;
    assert!(line.starts_with("Mia01 Moore: a guest"), "{line}");
    assert!(!line.contains("it is time to be in touch"), "{line}");
    assert!(line.contains("last time 2026-12-21 by mail"), "{line}");

    // "Who should I reach out to?": they come first, then who was seen longest ago.
    let asked = super::Asked {
        today: TODAY.parse().unwrap(),
        typed: "who should I reach out to",
        before: None,
        about_people: true,
        words: &[],
        guests: &[],
        days: None,
        list: Some(Order::LongestAgo),
        project: None,
        projects: &[],
        tasks: &[],
        last_mail: &|_| Ok(Default::default()),
    };
    let listed = asked_about(&conn, &asked).unwrap();
    assert_eq!(listed.known.len(), ids.len());
    assert!(listed.known[0].line.contains("next by 2026-11-12"));
    assert!(listed.known[ids.len() - 1]
        .line
        .ends_with("last seen or spoken to 2026-12-20"));
}

#[test]
fn a_name_in_an_events_title_counts_as_a_whole_word_only() {
    let (_d, conn) = store();
    person(&conn, "Mia", "Moore");
    let of = |title: &str| Asked {
        titles: vec![title.into()],
        ..asked()
    };
    assert_eq!(who(&conn, &of("Lunch with Mia")).known.len(), 1);
    assert_eq!(who(&conn, &of("Miami trip")).known.len(), 0);
}

#[test]
fn a_birthday_counts_when_it_is_soon_across_the_new_year() {
    let (_d, conn) = store();
    for (name, on) in [
        ("Today", "1990-12-29"),
        ("January", "--01-05"),
        ("Gone", "1990-12-28"),
        ("Later", "1990-02-20"),
    ] {
        let id = person(&conn, name, "Born");
        born(&conn, id, on);
    }
    let people = who(&conn, &asked());
    let said = lines(&people).join("\n");
    assert_eq!((people.known.len(), people.others), (2, 2), "{said}");
    assert!(said.contains("birthday on 2026-12-29") && said.contains("birthday on 2027-01-05"));
}

#[test]
fn a_project_that_is_going_on_brings_its_people_and_an_archived_one_does_not() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    conn.execute("INSERT INTO projects(name) VALUES ('Thesis')", [])
        .unwrap();
    conn.execute(
        "INSERT INTO person_projects(person_id, project_name) VALUES (?1, 'Thesis')",
        [mia],
    )
    .unwrap();
    assert!(who(&conn, &asked()).known.is_empty());
    let of = Asked {
        projects: vec!["Thesis".into()],
        ..asked()
    };
    let people = who(&conn, &of);
    assert_eq!(people.known[0].project.as_deref(), Some("Thesis"));
}

#[test]
fn who_was_added_or_seen_since_the_last_look_counts() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    conn.execute(
        "UPDATE people SET created_at = '2026-12-28T09:00:00.000Z' WHERE id = ?1",
        [mia],
    )
    .unwrap();
    let of = |since| Asked { since, ..asked() };
    assert_eq!(
        who(&conn, &of(Some("2026-12-28T00:00:00.000Z")))
            .known
            .len(),
        1
    );
    assert_eq!(
        who(&conn, &of(Some("2026-12-29T00:00:00.000Z")))
            .known
            .len(),
        0
    );
    conn.execute(
        "INSERT INTO interactions(id, kind, on_date, created_at) \
         VALUES (9, 'call', '2026-12-29', '2026-12-29T08:00:00.000Z')",
        [],
    )
    .unwrap();
    conn.execute("INSERT INTO interaction_people VALUES (9, ?1)", [mia])
        .unwrap();
    assert_eq!(
        who(&conn, &of(Some("2026-12-29T00:00:00.000Z")))
            .known
            .len(),
        1
    );
}

#[test]
fn nobody_in_trash_is_told_of_or_counted() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    detail(&conn, mia, KIND_EMAIL, "mia@example.com");
    conn.execute(
        "UPDATE people SET trashed_at = '2026-12-01T00:00:00.000Z' WHERE id = ?1",
        [mia],
    )
    .unwrap();
    let of = Asked {
        guests: vec!["mia@example.com".into()],
        ..asked()
    };
    let people = who(&conn, &of);
    assert_eq!((people.known.len(), people.others), (0, 0));
}

#[test]
fn a_crowd_is_cut_to_the_most_that_one_bundle_reads() {
    let (_d, conn) = store();
    let guests: Vec<String> = (0..PEOPLE_MOST + 5)
        .map(|i| {
            let id = person(&conn, &format!("Guest{i}"), "Crowd");
            let address = format!("guest{i}@example.com");
            detail(&conn, id, KIND_EMAIL, &address);
            address
        })
        .collect();
    let people = who(&conn, &Asked { guests, ..asked() });
    assert_eq!((people.known.len(), people.others), (PEOPLE_MOST, 5));
}

/// Code finds whom a line that is remembered is about. It never picks between two of the same name.
#[test]
fn a_line_is_about_the_first_who_is_named_and_two_of_one_name_are_both_given() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    let ben = person(&conn, "Ben", "Hale");
    detail(&conn, ben, KIND_TO_YOU, "brother");
    let about = |text: &str| about_whom(&conn, text).unwrap();
    assert_eq!(about("I like tea"), About::Nobody);
    assert_eq!(about("Mia likes tea"), About::One(mia));
    assert_eq!(about("My brother is allergic to nuts"), About::One(ben));
    assert_eq!(about("Mia met Ben at school"), About::One(mia));

    let other = person(&conn, "Mia", "Stone");
    match about("Mia likes tea") {
        About::Which(mut ids) => {
            ids.sort_unstable();
            assert_eq!(ids, [mia, other]);
        }
        one => panic!("{one:?}"),
    }
    assert_eq!(about("Mia Stone likes tea"), About::One(other));
    assert_eq!(about("My brother likes Mia's cooking"), About::One(ben));
    detail(&conn, other, KIND_TO_YOU, "brother");
    assert!(matches!(about("My brother likes tea"), About::Which(ids) if ids.len() == 2));
}

#[test]
fn reading_writes_nothing() {
    let (_d, conn) = store();
    let mia = person(&conn, "Mia", "Moore");
    born(&conn, mia, "1990-12-30");
    let before = conn.total_changes();
    assert_eq!(who(&conn, &asked()).known.len(), 1);
    assert_eq!(conn.total_changes(), before);
}

#[test]
fn a_persons_line_names_their_open_tasks_and_a_task_who_it_is_for() {
    let (_d, conn) = store();
    let (sam, noor) = (
        person(&conn, "Sam", "Okafor"),
        person(&conn, "Noor", "Haddad"),
    );
    let mut tasks = Vec::new();
    for n in 1..=8 {
        conn.execute("INSERT INTO tasks(title) VALUES (?1)", [format!("Job {n}")])
            .unwrap();
        tasks.push((conn.last_insert_rowid(), format!("Job {n}")));
    }
    for (task, _) in &tasks {
        crate::task_people::change(&conn, *task, &[sam], &[]).unwrap();
    }
    crate::task_people::change(&conn, tasks[0].0, &[noor], &[]).unwrap();

    let of = Asked {
        tasks: tasks.clone(),
        ..asked()
    };
    let people = who(&conn, &of);
    assert_eq!(people.known.len(), 2);
    let sams = people.known.iter().find(|k| k.name == "Sam Okafor");
    let line = &sams.unwrap().line;
    let says = "on an open task; open tasks for or about them: Job 1; Job 2; Job 3; Job 4; Job 5; Job 6; 2 more";
    assert!(line.contains(says), "{line}");
    let on = |n: usize| named_on_tasks(&conn).unwrap()[&tasks[n].0].clone();
    assert_eq!(on(0), "Sam Okafor and Noor Haddad");

    // Where the tasks may not be told of, none is, and it is no reason to speak of somebody.
    assert!(who(&conn, &asked()).known.is_empty());
    // Nobody in Trash is named.
    super::super::trash_people(&conn, &[noor], &[]).unwrap();
    assert_eq!(on(0), "Sam Okafor");
    assert_eq!(who(&conn, &of).known.len(), 1);
}
