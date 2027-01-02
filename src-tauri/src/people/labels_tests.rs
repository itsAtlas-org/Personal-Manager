// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Labels under labels, in PM alone: what each change makes of the labels below, what is refused with nothing
//! done, who is in a label, and what its Undo puts back. (What the accounts hear is in
//! `contacts_sync/sublabels_tests.rs`.) Every person here is invented.

use rusqlite::{params, Connection};

use super::labels::{
    add_from_below, count_below, move_label, preview, set_inherit, Change, Preview, RenamedLists,
};
use super::tests::{count, names, person, store, text};
use super::*;
use crate::contacts_accounts::{self, Acct, AcctKey, ListsMode, SyncMode};
use crate::contacts_sync::{choices, label_undo};

const TAKEN: &str = "A label with that name already exists.";
const TAKEN_BELOW: &str =
    "A label below this one would get the name of a label that already exists.";
const NO_SLASH: &str = "The name of a label under another one can't have a / in it.";

/// The labels one after another, each as "name", or "parent > own name" for one under another.
fn tree(conn: &Connection) -> Vec<String> {
    let labels = list_labels(conn).unwrap();
    let name = |id: i64| &labels.iter().find(|l| l.id == id).unwrap().name;
    let shown = labels.iter().map(|l| match l.parent_id {
        Some(up) => {
            let whole = format!("{}/{}", name(up), l.short);
            assert_eq!(l.name, whole, "a sublabel's name is its whole path");
            format!("{} > {}", name(up), l.short)
        }
        None => {
            assert_eq!(l.short, l.name);
            l.name.clone()
        }
    });
    let shown = shown.collect();
    let stale = "SELECT COUNT(*) FROM contact_labels WHERE name_key LIKE char(31) || '%'";
    assert_eq!(count(conn, stale), 0);
    shown
}

fn id(conn: &Connection, name: &str) -> i64 {
    let sql = "SELECT id FROM contact_labels WHERE name = ?1";
    conn.query_row(sql, [name], |r| r.get(0))
        .unwrap_or_else(|_| panic!("no label {name}"))
}

/// Labels by their whole names, each made as it is typed.
fn labelled(all: &[&str]) -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    for name in all {
        create_label(&conn, name).unwrap();
    }
    (dir, conn)
}

/// A label with a "/" from before labels could go under others.
fn from_before(conn: &Connection, name: &str) -> i64 {
    conn.execute(
        "INSERT INTO contact_labels(uid, name, name_key) VALUES (?1, ?2, ?3)",
        params![new_ident().unwrap(), name, fold_key(name)],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn said<T>(refused: Result<T>) -> String {
    refused.err().expect("refused").to_string()
}

fn put_under(conn: &Connection, name: &str, parent: Option<&str>) -> Result<()> {
    move_label(conn, id(conn, name), parent.map(|p| id(conn, p)))
}

fn undo_delete(conn: &Connection, name: &str, meanwhile: impl FnOnce(&Connection)) -> Result<()> {
    let label = id(conn, name);
    let was = in_tx(conn, |tx| label_undo::delete(tx, label)).unwrap();
    meanwhile(conn);
    in_tx(conn, |tx| label_undo::undo(tx, &was.unwrap()))
}

// --- names -----------------------------------------------------------------------------------------------

/// A name typed at the top goes under the label it names, however deep; one that names no label is an
/// ordinary label, and a "/" with nothing on one side of it is only a "/".
#[test]
fn a_name_puts_a_new_label_under_the_one_it_names() {
    let (_d, conn) = labelled(&[
        "Friends",
        "Friends/University",
        "Friends/University/Photography",
        "friends / Hiking",
        "AC/DC",
        "Friends/",
        "/Friends",
        "Friends/Alps/2026",
    ]);
    assert_eq!(
        tree(&conn),
        [
            "/Friends",
            "AC/DC",
            "Friends",
            "Friends/",
            "Friends/Alps/2026",
            "Friends > Hiking",
            "Friends > University",
            "Friends/University > Photography",
        ]
    );
    assert_eq!(said(create_label(&conn, "FRIENDS/hiking")), TAKEN);
    assert_eq!(said(create_label(&conn, "Friends / Hiking")), TAKEN);
    // Its parent is made after it: it isn't the parent's.
    create_label(&conn, "AC").unwrap();
    create_label(&conn, "Friends/Alps").unwrap();
    assert!(tree(&conn).contains(&"AC/DC".to_string()));
    assert!(tree(&conn).contains(&"Friends/Alps/2026".to_string()));
}

#[test]
fn a_label_made_under_another_is_given_its_own_name() {
    let (_d, conn) = labelled(&["Friends"]);
    let friends = id(&conn, "Friends");
    let tea = create_label_under(&conn, " Tea ", Some(friends)).unwrap();
    create_label_under(&conn, "Green", Some(tea)).unwrap();
    assert_eq!(
        tree(&conn),
        ["Friends", "Friends > Tea", "Friends/Tea > Green"]
    );
    let under = |name: &str| create_label_under(&conn, name, Some(friends));
    assert_eq!(said(under("a/b")), NO_SLASH);
    assert_eq!(said(under("TEA")), TAKEN);
    assert_eq!(said(under("  ")), "A label needs a name.");
    let gone = create_label_under(&conn, "Tea", Some(99));
    assert_eq!(said(gone), "That label isn't in PM any more.");
    // The whole path is held to the length of a name.
    let long = "x".repeat(VALUE_MAX - "Friends/".len());
    under(&long).unwrap();
    assert!(said(under(&format!("{long}x"))).contains("too long"));
}

/// Folded and accented names: a parent is found by its folded name, a sublabel is written as its parent is,
/// and two paths that fold alike are one.
#[test]
fn a_path_is_compared_folded_and_written_as_its_parent_is() {
    let (_d, conn) = labelled(&[
        "Élodie",
        "elodie/Été",
        "ELODIE/été/Σίσυφος",
        "友達",
        "友達/大学",
    ]);
    assert_eq!(
        tree(&conn),
        [
            "Élodie",
            "Élodie > Été",
            "Élodie/Été > Σίσυφος",
            "友達",
            "友達 > 大学"
        ]
    );
    // Written decomposed, it is the same label still.
    rename_label(&conn, id(&conn, "Élodie"), "E\u{301}LODIE").unwrap();
    let below = "SELECT name FROM contact_labels WHERE name_key = 'elodie/ete/σισυφος'";
    assert_eq!(text(&conn, below), "E\u{301}LODIE/Été/Σίσυφος");
    assert_eq!(said(create_label(&conn, "Elodie/Ete")), TAKEN);
    // A name longer once folded, and one with a sign that folds into a "/" (which puts it under nothing).
    create_label(&conn, "ŉ").unwrap();
    create_label(&conn, "ŉ/ǰ").unwrap();
    assert!(tree(&conn).contains(&"ŉ > ǰ".to_string()));
    create_label(&conn, "℀").unwrap();
    assert!(tree(&conn).contains(&"℀".to_string()));
}

// --- renaming and moving -----------------------------------------------------------------------------------

/// A rename carries down to every label below, however deep, and to nobody else's.
#[test]
fn renaming_a_label_renames_every_label_below_it() {
    let (_d, conn) = labelled(&[
        "Friends",
        "Friends/University",
        "Friends/University/Photography",
        "Friends of friends",
    ]);
    from_before(&conn, "Friends/Old");
    let ada = person(&conn, "Ada", "Example");
    label_people(&conn, &[ada], id(&conn, "Friends/University/Photography")).unwrap();
    let stamp = || text(&conn, "SELECT updated_at FROM people");
    let before = stamp();
    rename_label(&conn, id(&conn, "Friends"), "Mates").unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Friends of friends",
            "Friends/Old",
            "Mates",
            "Mates > University",
            "Mates/University > Photography",
        ]
    );
    assert_ne!(stamp(), before, "her record says the label's name");

    // A sublabel is given its own name. Its whole name, as a page that doesn't know better sends it, will do.
    let uni = id(&conn, "Mates/University");
    rename_label(&conn, uni, "Uni").unwrap();
    assert_eq!(id(&conn, "Mates/Uni"), uni);
    rename_label(&conn, uni, "mates/College").unwrap();
    assert_eq!(id(&conn, "Mates/College"), uni);
    assert_eq!(said(rename_label(&conn, uni, "Work/College")), NO_SLASH);
    rename_label(&conn, uni, "COLLEGE").unwrap();
    assert_eq!(id(&conn, "Mates/COLLEGE/Photography"), {
        id(&conn, "Mates/COLLEGE") + 1
    });
}

/// A label at the top renamed to a path goes under the label it names; its own name written another way, one
/// from before with a "/" goes nowhere.
#[test]
fn a_label_at_the_top_may_go_under_another_by_its_new_name() {
    let (_d, conn) = labelled(&["Friends", "Hiking", "Hiking/Alps"]);
    rename_label(&conn, id(&conn, "Hiking"), "friends/ Hiking").unwrap();
    let under = ["Friends", "Friends > Hiking", "Friends/Hiking > Alps"];
    assert_eq!(tree(&conn), under);
    let old = from_before(&conn, "Friends/Old");
    rename_label(&conn, old, "Friends/OLD").unwrap();
    assert!(tree(&conn).contains(&"Friends/OLD".to_string()));
    rename_label(&conn, old, "Friends/Older").unwrap();
    assert!(tree(&conn).contains(&"Friends > Older".to_string()));
    // Not under itself, nor under one below it: then it is a name like any other.
    rename_label(&conn, id(&conn, "Friends"), "Friends/Ours").unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Friends/Ours",
            "Friends/Ours > Hiking",
            "Friends/Ours/Hiking > Alps",
            "Friends/Ours > Older",
        ]
    );
}

#[test]
fn a_label_is_put_under_another_and_moved_out_again() {
    let (_d, conn) = labelled(&["Friends", "Uni", "Uni/Photography", "Work"]);
    put_under(&conn, "Uni", Some("Friends")).unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Friends",
            "Friends > Uni",
            "Friends/Uni > Photography",
            "Work"
        ]
    );
    put_under(&conn, "Friends/Uni", Some("Work")).unwrap();
    put_under(&conn, "Friends", Some("Work/Uni/Photography")).unwrap();
    let deep = "Work/Uni/Photography > Friends".to_string();
    assert!(tree(&conn).contains(&deep));
    let ring = "A label can't go under itself, or under a label below it.";
    for under in ["Work", "Work/Uni", "Work/Uni/Photography/Friends"] {
        assert_eq!(said(put_under(&conn, "Work", Some(under))), ring);
    }
    put_under(&conn, "Work/Uni/Photography", None).unwrap();
    assert_eq!(
        tree(&conn),
        ["Photography", "Photography > Friends", "Work", "Work > Uni"]
    );
    // Where it is already is nothing to do.
    put_under(&conn, "Work/Uni", Some("Work")).unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM contact_labels"), 4);
}

/// "Friends/Hiking" from before is what it would be called under "Friends": put there, it isn't renamed.
/// Put under another, its whole name is its own.
#[test]
fn a_label_from_before_goes_under_the_one_its_name_says_as_it_is() {
    let (_d, conn) = labelled(&["Friends", "Work"]);
    for name in ["Friends/Hiking", "Friends/Uni/Photography", "Friends / Tea"] {
        from_before(&conn, name);
        assert!(tree(&conn).contains(&name.to_string()));
    }
    put_under(&conn, "Friends/Hiking", Some("Friends")).unwrap();
    put_under(&conn, "Friends/Uni/Photography", Some("Friends")).unwrap();
    put_under(&conn, "Friends / Tea", Some("Work")).unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Friends",
            "Friends > Hiking",
            "Friends > Uni/Photography",
            "Work",
            "Work > Friends / Tea",
        ]
    );
    // Its own name has a "/", which it may keep and no other may have.
    let photos = id(&conn, "Friends/Uni/Photography");
    rename_label(&conn, photos, "Uni/Photography").unwrap();
    assert_eq!(said(rename_label(&conn, photos, "Uni/Photos")), NO_SLASH);
    put_under(&conn, "Friends/Uni/Photography", None).unwrap();
    assert!(tree(&conn).contains(&"Uni/Photography".to_string()));
}

/// A name that is taken, or too long, anywhere among the labels a change would rename: nothing at all is done.
#[test]
fn a_change_that_can_not_be_done_whole_is_not_done() {
    let (_d, conn) = labelled(&["Friends", "Friends/Hiking", "Friends/Tea", "Work"]);
    from_before(&conn, "Mates/Tea");
    from_before(&conn, "Work/Friends/Tea");
    label_people(
        &conn,
        &[person(&conn, "Ada", "Example")],
        id(&conn, "Friends/Hiking"),
    )
    .unwrap();
    let rows = |sql: &str| -> Vec<String> {
        let mut stmt = conn.prepare(sql).unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    let all = || {
        let mut all = rows(
            "SELECT id || name || name_key || COALESCE(parent_id, '') FROM contact_labels ORDER BY id",
        );
        all.extend(rows("SELECT updated_at FROM people"));
        all
    };
    let before = all();
    let friends = id(&conn, "Friends");
    assert_eq!(said(rename_label(&conn, friends, "Mates")), TAKEN_BELOW);
    assert_eq!(said(rename_label(&conn, friends, "work")), TAKEN);
    let moved = put_under(&conn, "Friends", Some("Work"));
    assert_eq!(said(moved), TAKEN_BELOW);
    let long = "x".repeat(VALUE_MAX - "/Hiking".len() + 1);
    assert!(said(rename_label(&conn, friends, &long)).contains("too long"));
    assert_eq!(all(), before);
    let shorter = &long[1..];
    rename_label(&conn, friends, shorter).unwrap();
    assert_eq!(
        count(&conn, "SELECT MAX(LENGTH(name)) FROM contact_labels"),
        1_024
    );
}

// --- deleting ----------------------------------------------------------------------------------------------

#[test]
fn deleting_a_label_moves_those_under_it_up() {
    let (_d, conn) = labelled(&[
        "Friends",
        "Friends/Uni",
        "Friends/Uni/Photography",
        "Friends/Uni/Photography/Film",
        "Friends/Uni/Tea",
    ]);
    let ada = person(&conn, "Ada", "Example");
    label_people(&conn, &[ada], id(&conn, "Friends/Uni/Tea")).unwrap();
    assert_eq!(delete_label(&conn, id(&conn, "Friends/Uni")).unwrap(), 1);
    assert_eq!(
        tree(&conn),
        [
            "Friends",
            "Friends > Photography",
            "Friends/Photography > Film",
            "Friends > Tea",
        ]
    );
    delete_label(&conn, id(&conn, "Friends")).unwrap();
    assert_eq!(tree(&conn), ["Photography", "Photography > Film", "Tea"]);
    assert_eq!(names_of(&conn, ada), ["Tea"], "nobody is off anything else");
}

fn names_of(conn: &Connection, person: i64) -> Vec<String> {
    let labels = get_person(conn, person).unwrap().labels;
    labels.into_iter().map(|l| l.name).collect()
}

/// One that would take a name another has keeps its whole name at the top, with every label below it, and the
/// rest go up all the same. One may take the name of the label that went.
#[test]
fn a_sublabel_with_nowhere_to_go_keeps_its_whole_name() {
    let (_d, conn) = labelled(&[
        "Friends",
        "Friends/Hiking",
        "Friends/Hiking/Alps",
        "Friends/Tea",
        "Friends/Tea/Green",
        "Friends/Friends",
        "Friends/Friends/Friends",
        "Tea",
    ]);
    from_before(&conn, "Hiking/Alps");
    delete_label(&conn, id(&conn, "Friends")).unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Friends",
            "Friends > Friends",
            "Friends/Hiking",
            "Friends/Hiking > Alps",
            "Friends/Tea",
            "Friends/Tea > Green",
            "Hiking/Alps",
            "Tea",
        ]
    );
}

/// Undo puts the label back where it was, and back under it those that are still where its going left them,
/// whatever became of their names; the others are where the user has put them since.
#[test]
fn an_undone_delete_puts_the_labels_back_as_they_were() {
    let all = [
        "Friends",
        "Friends/Friends",
        "Friends/Uni",
        "Friends/Uni/Photography",
        "Friends/Uni/Photography/Film",
        "Friends/Uni/Tea",
        "Friends/Uni/Uni",
    ];
    for deleted in all {
        for extra in [None, Some("Tea"), Some("Friends/Tea")] {
            let (_d, conn) = labelled(&all);
            if let Some(extra) = extra {
                create_label(&conn, extra).unwrap();
            }
            let ada = person(&conn, "Ada", "Example");
            let label = id(&conn, deleted);
            set_inherit(&conn, label, false).unwrap();
            conn.execute("INSERT INTO person_labels VALUES (?1, ?2)", [ada, label])
                .unwrap();
            let shown = || {
                let held = "SELECT GROUP_CONCAT(id || name || name_key || inherit) FROM \
                              (SELECT * FROM contact_labels ORDER BY id)";
                (tree(&conn), text(&conn, held), names_of(&conn, ada))
            };
            let before = shown();
            undo_delete(&conn, deleted, |c| assert_ne!(tree(c), before.0)).unwrap();
            assert_eq!(shown(), before, "{deleted}, beside {extra:?}");
        }
    }

    // Things have moved on: its parent has another name, one of its labels has gone elsewhere, one has a name
    // of its own, and there is a new one where the third was.
    let (_d, conn) = labelled(&all);
    undo_delete(&conn, "Friends/Uni", |c| {
        rename_label(c, id(c, "Friends"), "Mates").unwrap();
        put_under(c, "Mates/Photography", None).unwrap();
        rename_label(c, id(c, "Mates/Tea"), "Coffee").unwrap();
    })
    .unwrap();
    assert_eq!(
        tree(&conn),
        [
            "Mates",
            "Mates > Coffee",
            "Mates > Friends",
            "Mates > Uni",
            "Mates/Uni > Uni",
            "Photography",
            "Photography > Film",
        ]
    );
    // Its parent is gone: it is a label of its own, by its whole name.
    let (_d, conn) = labelled(&["Friends", "Friends/Uni", "Friends/Uni/Tea"]);
    undo_delete(&conn, "Friends/Uni", |c| {
        delete_label(c, id(c, "Friends")).unwrap();
    })
    .unwrap();
    assert_eq!(tree(&conn), ["Friends/Uni", "Tea"]);
    // It was made anew meanwhile, and is that one.
    let (_d, conn) = labelled(&["Friends", "Friends/Uni", "Friends/Uni/Tea"]);
    undo_delete(&conn, "Friends/Uni", |c| {
        from_before(c, "friends/uni");
    })
    .unwrap();
    assert_eq!(
        tree(&conn),
        ["Friends", "Friends > Uni", "Friends/Uni > Tea"]
    );
}

// --- who is in a label ---------------------------------------------------------------------------------------

/// Someone put on a label is put on those above it, up to the first that doesn't ask for them. Someone who was
/// on it already is left as they are, and taking them out takes them out of that one alone.
#[test]
fn adding_someone_to_a_label_adds_them_above_it() {
    let (_d, conn) = labelled(&["A", "A/B", "A/B/C", "A/B/C/D"]);
    let (ada, bea) = (
        person(&conn, "Ada", "Example"),
        person(&conn, "Bea", "Example"),
    );
    let d = id(&conn, "A/B/C/D");
    assert_eq!(label_people(&conn, &[ada], d).unwrap(), 1);
    assert_eq!(names_of(&conn, ada), ["A", "A/B", "A/B/C", "A/B/C/D"]);
    assert_eq!(unlabel_people(&conn, &[ada], d).unwrap(), 1);
    assert_eq!(names_of(&conn, ada), ["A", "A/B", "A/B/C"]);

    set_inherit(&conn, id(&conn, "A/B"), false).unwrap();
    assert_eq!(label_people(&conn, &[ada, bea], d).unwrap(), 2);
    assert_eq!(names_of(&conn, bea), ["A/B/C", "A/B/C/D"]);
    unlabel_people(&conn, &[bea], id(&conn, "A/B/C")).unwrap();
    assert_eq!(label_people(&conn, &[bea], d).unwrap(), 0);
    assert_eq!(names_of(&conn, bea), ["A/B/C/D"], "she was on it already");
    // Whoever is on one above but one goes on the rest.
    set_inherit(&conn, id(&conn, "A/B"), true).unwrap();
    unlabel_people(&conn, &[ada], id(&conn, "A/B/C/D")).unwrap();
    unlabel_people(&conn, &[ada], id(&conn, "A")).unwrap();
    label_people(&conn, &[ada], d).unwrap();
    assert_eq!(names_of(&conn, ada), ["A", "A/B", "A/B/C", "A/B/C/D"]);
    assert!(set_inherit(&conn, 99, true).is_err());
}

/// No room for all of them is no room: nothing is written.
#[test]
fn someone_with_no_room_for_the_labels_above_is_put_on_none() {
    let (_d, conn) = labelled(&["Friends", "Friends/Tea"]);
    let (ada, bea) = (
        person(&conn, "Ada", "Example"),
        person(&conn, "Bea", "Example"),
    );
    for n in 1..LABELS_PER_PERSON_MAX {
        let label = create_label(&conn, &format!("L{n}")).unwrap();
        label_people(&conn, &[ada], label).unwrap();
    }
    let tea = id(&conn, "Friends/Tea");
    assert!(said(label_people(&conn, &[bea, ada], tea)).contains("up to 64"));
    assert!(names_of(&conn, bea).is_empty());
    set_inherit(&conn, id(&conn, "Friends"), false).unwrap();
    assert_eq!(label_people(&conn, &[bea, ada], tea).unwrap(), 2);
}

/// A click on a label shows everyone on it and on those below, the count beside it is of the same people, and
/// an export of it writes them. Moving a label under another adds nobody to it by itself.
#[test]
fn a_label_is_everyone_in_it_and_below() {
    let (_d, conn) = labelled(&["Friends", "Uni", "Uni/Tea", "Work"]);
    let [ada, bea, cy, dee, eve] =
        ["Ada", "Bea", "Cy", "Dee", "Eve"].map(|n| person(&conn, n, "Example"));
    for name in ["Uni", "Uni/Tea"] {
        set_inherit(&conn, id(&conn, name), false).unwrap();
    }
    let on = |people: &[i64], name: &str| label_people(&conn, people, id(&conn, name)).unwrap();
    on(&[ada, bea], "Friends");
    on(&[bea, cy], "Uni");
    on(&[cy, dee, eve], "Uni/Tea");
    trash_people(&conn, &[eve], &[]).unwrap();
    put_under(&conn, "Uni", Some("Friends")).unwrap();
    let seen: Vec<(String, i64, i64)> = list_labels(&conn)
        .unwrap()
        .into_iter()
        .map(|l| (l.name, l.people, l.own))
        .collect();
    let row = |name: &str, people, own| (name.to_string(), people, own);
    assert_eq!(
        seen,
        [
            row("Friends", 4, 2),
            row("Friends/Uni", 3, 2),
            row("Friends/Uni/Tea", 2, 2),
            row("Work", 0, 0),
        ]
    );
    for (name, people, _) in &seen {
        let label = id(&conn, name);
        let all = ListFilter::Label(label);
        let shown = names(&list_people(&conn, all, None, ListSort::First).unwrap());
        assert_eq!(shown.len() as i64, *people, "{name}: once each");
        let scope = export::ExportScope::Label(label);
        let written = export::build(&conn, &scope, false, true).map_or(0, |file| file.people);
        assert_eq!(written as i64, *people, "{name}");
    }
    let friends = id(&conn, "Friends");
    let some = list_people(
        &conn,
        ListFilter::Label(friends),
        Some("dee"),
        ListSort::First,
    );
    assert_eq!(names(&some.unwrap()), ["Dee Example"]);
    assert_eq!(names_of(&conn, cy), ["Friends/Uni", "Friends/Uni/Tea"]);

    // Offered, and asked for: those below who aren't on it.
    assert_eq!(count_below(&conn, friends).unwrap(), 2);
    let gained = add_from_below(&conn, friends).unwrap();
    assert_eq!(gained.len(), 1);
    assert_eq!(gained[0].label_id, friends);
    assert_eq!(gained[0].people, [cy, dee]);
    assert_eq!(count_below(&conn, friends).unwrap(), 0);
    assert_eq!(
        names_of(&conn, cy),
        ["Friends", "Friends/Uni", "Friends/Uni/Tea"]
    );
    assert_eq!(names_of(&conn, eve), ["Friends/Uni/Tea"], "in Trash");
    // Its Undo takes off those it put on, and leaves whoever was there already.
    unlabel_people(&conn, &gained[0].people, friends).unwrap();
    assert_eq!(names_of(&conn, cy), ["Friends/Uni", "Friends/Uni/Tea"]);
    assert_eq!(names_of(&conn, bea), ["Friends", "Friends/Uni"]);

    // From a label that is under another, that one's too, but only those who weren't on it.
    let (uni, tea) = (id(&conn, "Friends/Uni"), id(&conn, "Friends/Uni/Tea"));
    unlabel_people(&conn, &[cy], uni).unwrap();
    label_people(&conn, &[cy], friends).unwrap();
    let gained = add_from_below(&conn, uni).unwrap();
    let who: Vec<_> = gained.iter().map(|g| (g.label_id, &*g.people)).collect();
    assert_eq!(who, [(uni, &[cy, dee][..]), (friends, &[dee][..])]);
    assert_eq!(count_below(&conn, tea).unwrap(), 0);
    assert!(count_below(&conn, 99).is_err());
}

/// A file's labels: each goes under the one its name says in whatever order the file names them, and whoever is
/// put on one is put on those above, as by hand. What was there before the file stays where it was.
#[test]
fn an_import_files_its_labels_under_each_other() {
    let card = |name: &str, labels: &str| {
        format!("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{name}\r\nN:{name};;;;\r\nCATEGORIES:{labels}\r\nEND:VCARD\r\n")
    };
    let run = |conn: &Connection, text: &str, label: Option<&str>| {
        let parsed = import::prepare(vcard::parse_vcf(text.as_bytes()));
        let options = import::ImportOptions {
            label: label.map(str::to_string),
        };
        in_tx(conn, |tx| import::commit_in(tx, &parsed.cards, &options)).unwrap()
    };
    let (_d, conn) = labelled(&["Work"]);
    from_before(&conn, "Friends/Old");
    set_inherit(&conn, id(&conn, "Work"), false).unwrap();
    let file =
        card("Ada", "Friends/Uni/Photography,Friends/Uni") + &card("Bea", "Friends,Work/Tea");
    let done = run(&conn, &file, Some("Work/Imported"));
    assert_eq!((done.added, done.updated), (2, 0));
    assert_eq!(
        tree(&conn),
        [
            "Friends",
            "Friends/Old",
            "Friends > Uni",
            "Friends/Uni > Photography",
            "Work",
            "Work > Imported",
            "Work > Tea",
        ]
    );
    let of = |name: &str| {
        let who = format!("SELECT id FROM people WHERE display_name = '{name}'");
        names_of(&conn, count(&conn, &who))
    };
    assert_eq!(
        of("Ada"),
        [
            "Friends",
            "Friends/Uni",
            "Friends/Uni/Photography",
            "Work/Imported"
        ]
    );
    assert_eq!(of("Bea"), ["Friends", "Work/Imported", "Work/Tea"]);

    // Someone with room for the label and none for the one above it is put on the label.
    let (_d, conn) = labelled(&["Friends"]);
    let many: Vec<String> = (1..LABELS_PER_PERSON_MAX)
        .map(|n| format!("L{n}"))
        .collect();
    run(
        &conn,
        &card("Cy", &format!("{},Friends/Tea", many.join(","))),
        None,
    );
    let sql = "SELECT COUNT(*) FROM person_labels";
    assert_eq!(count(&conn, sql), LABELS_PER_PERSON_MAX as i64);
    assert_eq!(count(&conn, &format!("{sql} WHERE label_id = 1")), 0);
}

// --- said before it is done ------------------------------------------------------------------------------------

/// The groups a label is, as a sync notes them.
fn link(conn: &Connection, label: &str, acct: Acct, group: &str) {
    conn.execute(
        "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
         VALUES (?1, ?2, ?3, ?4, 'e1')",
        params![id(conn, label), acct.provider, acct.email, group],
    )
    .unwrap();
}

/// What a change would rename, counted before it, is what it renames: the labels, and the lists of each
/// account PM changes lists in.
#[test]
fn what_a_change_would_do_is_what_it_does() {
    fn google(email: &str) -> Acct<'_> {
        Acct::google(email)
    }
    let changes: [(&str, Change); 5] = [
        (
            "Friends",
            Change::Rename {
                name: "Mates".into(),
            },
        ),
        (
            "Friends/Uni",
            Change::Rename {
                name: "College".into(),
            },
        ),
        ("Friends/Uni", Change::Move { parent_id: None }),
        ("Friends", Change::Delete),
        ("Tea", Change::Delete),
    ];
    for (n, (name, change)) in changes.iter().enumerate() {
        let (_d, conn) = labelled(&[
            "Friends",
            "Friends/Uni",
            "Friends/Uni/Photography",
            "Friends/Tea",
            "Tea",
        ]);
        let (a, b, off) = ("a@example.org", "b@example.org", "off@example.org");
        for (at, label) in ["Friends", "Friends/Uni", "Friends/Uni/Photography"]
            .iter()
            .enumerate()
        {
            link(&conn, label, google(a), &format!("contactGroups/a{at}"));
            link(&conn, label, google(off), &format!("contactGroups/o{at}"));
        }
        link(&conn, "Friends/Uni", google(b), "contactGroups/b1");
        conn.execute(
            "INSERT INTO label_sources(label_id, provider, account) \
             SELECT id, 'google', ?1 FROM contact_labels WHERE name <> 'Friends/Uni'",
            [b],
        )
        .unwrap();
        in_tx(&conn, |tx| {
            for email in [a, b, off] {
                contacts_accounts::upsert_source_for(tx, google(email))?;
                contacts_accounts::set_sync_mode_for(tx, google(email), Some(SyncMode::Live))?;
            }
            choices::set_lists(tx, google(off), ListsMode::Off, false)
        })
        .unwrap();
        let label = id(&conn, name);
        let sending: Vec<AcctKey> = vec![google(a).key()];
        let before = tree(&conn);
        let said = preview(&conn, label, change, &sending).unwrap();
        assert_eq!(tree(&conn), before, "it only says");
        let lists = |acct: &str, lists, sending| RenamedLists {
            provider: "google".into(),
            acct: acct.into(),
            lists,
            sending,
        };
        let both = |on_a| vec![lists(a, on_a, true), lists(b, 1, false)];
        let (whole, labels, sublabels, staying, accounts) = match n {
            0 => (Some("Mates"), 4, 2, 0, both(3)),
            1 => (Some("Friends/College"), 2, 1, 0, both(2)),
            2 => (Some("Uni"), 2, 1, 0, both(2)),
            // "Friends/Tea" can't be "Tea".
            3 => (None, 2, 2, 1, both(2)),
            _ => (None, 0, 0, 0, vec![]),
        };
        let what = |p: &Preview| (p.name.clone(), p.labels, p.sublabels, p.staying);
        let whole = whole.map(str::to_string);
        assert_eq!(what(&said), (whole, labels, sublabels, staying), "{name}");
        assert_eq!(said.accounts, accounts, "{name}");
        assert_eq!(said.clash, None);
        let old = list_labels(&conn).unwrap();
        match change {
            Change::Rename { name } => rename_label(&conn, label, name).unwrap(),
            Change::Move { parent_id } => move_label(&conn, label, *parent_id).unwrap(),
            Change::Delete => drop(delete_label(&conn, label).unwrap()),
        }
        let now = list_labels(&conn).unwrap();
        let renamed = now
            .iter()
            .filter(|l| old.iter().any(|o| o.id == l.id && o.name != l.name));
        assert_eq!(renamed.count(), labels, "{name}");
        for acct in &accounts {
            let ops = outbox::label_ops(&conn, google(&acct.acct)).unwrap();
            let renames = ops.iter().filter(|o| o.kind == outbox::OP_RENAME);
            assert_eq!(renames.count(), acct.lists, "{name}: one rename each");
        }
    }
}

/// A change that would be refused says so before it is made: by the name that is taken, which no error says.
#[test]
fn a_name_that_is_taken_is_said_and_not_in_an_error() {
    let (_d, conn) = labelled(&["Friends", "Friends/Sentinel", "Work"]);
    from_before(&conn, "Mates/Sentinel");
    let friends = id(&conn, "Friends");
    let ask = |change: Change| preview(&conn, friends, &change, &[]);
    let rename = |name: &str| ask(Change::Rename { name: name.into() });
    let said_so = rename("Mates").unwrap();
    assert_eq!(said_so.clash.as_deref(), Some("Mates/Sentinel"));
    assert_eq!((said_so.name, said_so.labels), (None, 0));
    // As the label that has it is written, not as this one was typed.
    assert_eq!(rename("WORK").unwrap().clash.as_deref(), Some("Work"));
    let mut refused = vec![
        said(rename("  ")),
        said(rename(&"Sentinel".repeat(200))),
        said(ask(Change::Move {
            parent_id: Some(friends),
        })),
        said(preview(&conn, 99, &Change::Delete, &[])),
        said(rename_label(&conn, friends, "Mates")),
        said(create_label(&conn, "Friends/Sentinel")),
        said(create_label_under(&conn, "sentinel", Some(friends))),
    ];
    refused.push(said(create_label_under(&conn, "a/sentinel", Some(friends))));
    for words in refused {
        assert!(!words.to_lowercase().contains("sentinel"), "{words}");
    }
}

/// The words the page sends for a change.
#[test]
fn the_changes_the_page_asks_about_parse() {
    let of = |json: &str| serde_json::from_str::<Change>(json).unwrap();
    assert!(matches!(
        of("{\"kind\":\"rename\",\"name\":\"Tea\"}"),
        Change::Rename { name } if name == "Tea"
    ));
    assert!(matches!(
        of("{\"kind\":\"move\",\"parent_id\":3}"),
        Change::Move { parent_id: Some(3) }
    ));
    assert!(matches!(
        of("{\"kind\":\"move\",\"parent_id\":null}"),
        Change::Move { parent_id: None }
    ));
    assert!(matches!(of("{\"kind\":\"delete\"}"), Change::Delete));
}
