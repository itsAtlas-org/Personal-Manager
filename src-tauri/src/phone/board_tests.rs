// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

struct Phone {
    _dir: tempfile::TempDir,
    conn: Connection,
}

fn phone() -> Phone {
    let dir = tempfile::tempdir().unwrap();
    let key = "ab".repeat(32);
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &key).unwrap();
    Phone { _dir: dir, conn }
}

fn says(what: Value) -> Map<String, Value> {
    what.as_object().unwrap().clone()
}

impl Phone {
    fn put(&self, id: &str, card: Value) {
        write(&self.conn, id, Some(&says(card)), None).unwrap();
    }

    fn cards(&self) -> Vec<(String, Option<String>, Value)> {
        let cards = open(&self.conn).unwrap();
        cards
            .into_iter()
            .map(|c| (c.id, c.held_by, c.card))
            .collect()
    }

    fn card(&self, id: &str) -> Card {
        let cards = open(&self.conn).unwrap();
        cards.into_iter().find(|c| c.id == id).unwrap()
    }

    fn board(&self) -> Value {
        let board: String = self
            .conn
            .query_row(
                "SELECT value FROM mod_kv WHERE mod_id = 'atlas.pinboard' AND key = 'board'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&board).unwrap()
    }

    fn rows(&self, like: &str) -> i64 {
        self.conn
            .query_row(
                "SELECT count(*) FROM settings WHERE key GLOB ?1",
                [like],
                |r| r.get(0),
            )
            .unwrap()
    }
}

#[test]
fn a_note_is_a_card_of_the_pinboard() {
    let phone = phone();
    assert!(phone.cards().is_empty());
    phone.put(
        "a",
        json!({ "kind": "note", "text": "eggs", "color": "st-quick" }),
    );
    phone.put("b", json!({ "kind": "note", "text": "milk" }));
    assert_eq!(
        phone.board()["widgets"],
        json!([
            { "id": "a", "kind": "note", "text": "eggs", "color": "st-quick", "rect": { "x": 0, "y": 0, "w": 7, "h": 5 } },
            { "id": "b", "kind": "note", "text": "milk", "rect": { "x": 7, "y": 0, "w": 7, "h": 5 } },
        ])
    );
    assert_eq!(phone.board()["version"], 1);
    assert!(phone.card("a").at.is_some());
}

/// The laptop's board may hold what this page has never heard of.
#[test]
fn a_change_leaves_the_rest_of_a_card_alone() {
    let phone = phone();
    phone.cards();
    let board = json!({ "version": 1, "zoom": 2, "widgets": [
        { "id": "n", "kind": "note", "text": "eggs", "ingestedAt": "x", "rect": { "x": 3, "y": 4, "w": 9, "h": 9 } },
        { "id": "t", "kind": "timeline", "items": [{ "id": "i", "date": "2027-03-20", "label": "spring" }] },
    ] });
    phone
        .conn
        .execute(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('atlas.pinboard', 'board', 'content', ?1)",
            [board.to_string()],
        )
        .unwrap();
    phone.put("n", json!({ "text": "eggs, milk", "title": "Shop" }));
    let now = phone.board();
    assert_eq!(now["zoom"], 2);
    assert_eq!(
        now["widgets"][0],
        json!({ "id": "n", "kind": "note", "text": "eggs, milk", "title": "Shop", "ingestedAt": "x",
                "rect": { "x": 3, "y": 4, "w": 9, "h": 9 } })
    );
    assert_eq!(now["widgets"][1], board["widgets"][1]);
    // A timeline's dates are its own, and the page is given them.
    assert_eq!(phone.card("t").card["items"][0]["label"], "spring");
    phone.put("n", json!({ "title": null }));
    assert!(phone.board()["widgets"][0].get("title").is_none());
}

#[test]
fn a_folder_takes_notes_in_and_gives_them_back() {
    let phone = phone();
    phone.put("n", json!({ "kind": "note", "text": "eggs" }));
    phone.put("m", json!({ "kind": "note", "text": "milk" }));
    phone.put("f", json!({ "kind": "folder", "title": "Shop" }));
    phone.put("n", json!({ "in": "f" }));
    phone.put("m", json!({ "in": "f" }));
    let held = |phone: &Phone| {
        let cards = phone.cards();
        cards
            .into_iter()
            .map(|(id, held_by, _)| (id, held_by))
            .collect::<Vec<_>>()
    };
    let id = |id: &str| id.to_owned();
    let in_f = Some(id("f"));
    assert_eq!(
        held(&phone),
        [(id("f"), None), (id("n"), in_f.clone()), (id("m"), in_f)]
    );
    let folder = &phone.board()["widgets"][0];
    assert_eq!(folder["expandMode"], "inline");
    assert_eq!(folder["children"].as_array().unwrap().len(), 2);

    phone.put("n", json!({ "in": null }));
    assert_eq!(phone.card("n").held_by, None);
    within(&phone.conn, |tx| remove(tx, "f")).unwrap();
    assert_eq!(held(&phone), [(id("n"), None), (id("m"), None)]);
    // None of them lies on another.
    let board = phone.board();
    let places: Vec<&Value> = board["widgets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| &w["rect"])
        .collect();
    assert_ne!(places[0], places[1]);
}

#[test]
fn what_only_the_phone_knows_goes_with_its_card() {
    let phone = phone();
    let own = json!({ "fresh": 1, "mic": 1 });
    let card = says(json!({ "kind": "note", "text": "eggs" }));
    write(&phone.conn, "n", Some(&card), Some(&own)).unwrap();
    assert_eq!(phone.card("n").own, Some(own));
    let board = phone.board();
    assert!(board["widgets"][0].get("fresh").is_none());
    within(&phone.conn, |tx| remove(tx, "n")).unwrap();
    assert_eq!(phone.rows("phone.card.*"), 0);

    // Deleted on the computer.
    write(&phone.conn, "n", Some(&card), Some(&json!({ "rem": 5 }))).unwrap();
    let mut board = Board::load(&phone.conn).unwrap().unwrap();
    board.remove("n");
    board.save(&phone.conn).unwrap();
    assert!(phone.cards().is_empty());
    assert_eq!(phone.rows("phone.card.*"), 0);
}

#[test]
fn notes_from_before_become_cards_once() {
    let phone = phone();
    let old = |id: &str, note: Value| {
        crate::db::set_setting(&phone.conn, &format!("phone.note.{id}"), &note.to_string())
            .unwrap();
    };
    old(
        "a1",
        json!({ "id": "a1", "k": "text", "c": "coral", "h": "Shop", "txt": "• eggs\n•milk\nsoon", "at": 2000, "in": "f9", "rem": 99, "mic": 1, "fresh": 0 }),
    );
    old(
        "b2",
        json!({ "id": "b2", "k": "list", "c": "none", "items": [["rope", 1], ["Tar", 0]], "at": 1000, "fresh": 1, "pos": 7.5 }),
    );
    old(
        "f9",
        json!({ "id": "f9", "k": "folder", "h": "Boat", "at": 3000, "c": "none" }),
    );
    crate::db::set_setting(&phone.conn, "phone.note.bad", "{").unwrap();

    let cards = phone.cards();
    let ids: Vec<&str> = cards.iter().map(|c| c.0.as_str()).collect();
    assert_eq!(ids, ["f9", "a1", "b2"]);
    let a = phone.card("a1");
    assert_eq!(a.held_by.as_deref(), Some("f9"));
    assert_eq!(a.card["text"], ". eggs\n. milk\nsoon");
    assert_eq!(a.card["title"], "Shop");
    assert_eq!(a.card["color"], "st-due");
    let own = a.own.unwrap();
    assert_eq!((&own["rem"], &own["mic"]), (&json!(99), &json!(1)));
    assert_eq!(
        (&own["was"], own["then"].as_str()),
        (&json!(2000), a.at.as_deref())
    );
    assert!(own.get("fresh").is_none());
    let b = phone.card("b2");
    assert_eq!(b.card["text"], "[x] rope\n[] Tar");
    assert!(b.card.get("color").is_none());
    assert_eq!(b.own.unwrap()["pos"], 7.5);
    // Only what can't be read is left.
    assert_eq!(phone.rows("phone.note.*"), 1);
    let board = phone.board();
    phone.cards();
    assert_eq!(phone.board(), board);
}

#[test]
fn the_page_can_reach_nothing_else() {
    let phone = phone();
    phone.cards();
    let no = |id: &str, card: Value| {
        let done = write(&phone.conn, id, Some(&says(card.clone())), None);
        assert!(done.is_err(), "{id} {card}");
    };
    no("", json!({ "text": "x" }));
    no("a b", json!({ "text": "x" }));
    no("a", json!({ "rect": {} }));
    no("a", json!({ "ingestedAt": "x" }));
    no("a", json!({ "text": 3 }));
    no("a", json!({ "text": "x".repeat(MOST + 1) }));
    assert!(write(&phone.conn, "a", None, Some(&json!("x"))).is_err());
    assert!(phone.cards().is_empty());
}

/// The row that the board needs is no mod to the ledger.
#[test]
fn the_place_is_left_alone_by_the_ledger() {
    use crate::mods::policy::startup_state;
    let phone = phone();
    phone.cards();
    let (state, reason): (String, String) = phone
        .conn
        .query_row("SELECT state, state_reason FROM mods", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert!(!crate::mods::store::is_ledger_reason(&reason));
    assert_eq!(
        startup_state(&state, Some(&reason), Some("files-missing")),
        None
    );
}

#[test]
fn a_deleted_card_comes_back_as_it_was() {
    let phone = phone();
    phone.put("f", json!({ "kind": "folder", "title": "Boat" }));
    phone.put("a", json!({ "kind": "note", "text": "eggs", "in": "f" }));
    // As the computer made them: with what the phone has no name for.
    let mut board = phone.board();
    board["widgets"].as_array_mut().unwrap().push(json!({
        "id": "t", "kind": "tasklist", "project": "Boat", "rows": 9, "rect": { "x": 0, "y": 20, "w": 7, "h": 5 }
    }));
    phone
        .conn
        .execute(
            "UPDATE mod_kv SET value = ?1 WHERE mod_id = 'atlas.pinboard' AND key = 'board'",
            [board.to_string()],
        )
        .unwrap();
    for id in ["t", "a"] {
        let (held_by, before) = (phone.card(id).held_by, phone.card(id).card);
        let was = remove(&phone.conn, id).unwrap().unwrap();
        assert!(!phone.cards().iter().any(|c| c.0 == id));
        // It goes to the page and comes back.
        let was: Fields = serde_json::from_str(&serde_json::to_string(&was).unwrap()).unwrap();
        put_back(&phone.conn, id, &was).unwrap();
        assert_eq!(phone.card(id).card, before);
        assert_eq!(phone.card(id).held_by, held_by);
    }
    assert!(remove(&phone.conn, "nothing").unwrap().is_none());
}

/// What is spoken behind the lock may be anybody's: the board, and with it every other device, learns of it only
/// when the person has said that it is theirs.
#[test]
fn a_note_from_behind_the_lock_is_no_card_until_it_is_confirmed() {
    let p = phone();
    open(&p.conn).unwrap();
    let wait = json!({ "fresh": 1, "mic": 1, "wait": 1 });
    let card = says(json!({ "kind": "note", "text": "Call Ann", "color": "st-quick" }));
    write(&p.conn, "n1", Some(&card), Some(&wait)).unwrap();
    let marks = |p: &Phone| -> i64 {
        p.conn
            .query_row(
                "SELECT count(*) FROM sync_marks WHERE kind = ?1",
                [CARD],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(p.card("n1").card["text"], "Call Ann");
    assert_eq!(p.card("n1").own, Some(wait.clone()));
    assert!(Board::load(&p.conn).unwrap().is_none_or(|b| !b.has("n1")));
    assert_eq!(marks(&p), 0);

    // Changed while it waits, thrown away and brought back: still no card.
    p.put("n1", json!({ "text": "Call Ann on Monday", "color": null }));
    let was = remove(&p.conn, "n1").unwrap().unwrap();
    assert!(open(&p.conn).unwrap().is_empty());
    put_back(&p.conn, "n1", &was).unwrap();
    assert_eq!(p.card("n1").card["text"], "Call Ann on Monday");
    assert_eq!(marks(&p), 0);

    write(&p.conn, "n1", None, Some(&json!({ "mic": 1 }))).unwrap();
    assert!(Board::load(&p.conn).unwrap().unwrap().has("n1"));
    assert_eq!(p.card("n1").card["text"], "Call Ann on Monday");
    assert_eq!(p.card("n1").own, Some(json!({ "mic": 1 })));
    assert!(marks(&p) > 0);
    assert_eq!(p.rows("phone.wait.*"), 0);

    // A card doesn't go back to waiting.
    write(&p.conn, "n1", None, Some(&wait)).unwrap();
    assert!(Board::load(&p.conn).unwrap().unwrap().has("n1"));
    assert_eq!(p.rows("phone.wait.*"), 0);
}

#[test]
fn whoever_finds_the_phone_cannot_fill_it() {
    let p = phone();
    let wait = json!({ "wait": 1 });
    let card = says(json!({ "kind": "note", "text": "Hello" }));
    for i in 0..MOST_WAITING {
        write(&p.conn, &format!("n{i}"), Some(&card), Some(&wait)).unwrap();
    }
    assert!(write(&p.conn, "more", Some(&card), Some(&wait)).is_err());
    assert_eq!(open(&p.conn).unwrap().len(), MOST_WAITING);
    // One that is there can still be changed, and the person's own notes have nothing to do with it.
    write(&p.conn, "n3", Some(&says(json!({ "text": "Bye" }))), None).unwrap();
    write(&p.conn, "mine", Some(&card), None).unwrap();
}

/// PM knows the person's voice: what it is sure of no longer has to be confirmed by hand, and nothing else.
#[test]
fn what_is_surely_in_their_voice_is_a_card_once_they_have_unlocked_pm() {
    let p = phone();
    open(&p.conn).unwrap();
    let all = [
        ("mine", Some(Whose::Mine)),
        ("other", Some(Whose::Other)),
        ("mixed", Some(Whose::Mixed)),
        ("short", Some(Whose::Short)),
        ("unsure", Some(Whose::Unsure)),
        ("nobody_judged", None),
    ];
    let speak = |id: &str, whose: Option<Whose>| {
        let card = says(json!({ "kind": "note", "text": id }));
        let own = json!({ "fresh": 1, "wait": 1 });
        write(&p.conn, id, Some(&card), Some(&own)).unwrap();
        if let Some(whose) = whose {
            judged(&p.conn, id, whose).unwrap();
        }
    };
    for (id, whose) in all {
        speak(id, whose);
        assert_eq!(p.card(id).whose, whose);
    }
    // Judged, it still waits: nobody has unlocked PM.
    assert!(Board::load(&p.conn).unwrap().is_none_or(|b| !b.has("mine")));

    assert_eq!(recognised(&p.conn, None).unwrap(), ["mine"]);
    let board = || Board::load(&p.conn).unwrap().unwrap();
    for (id, _) in all {
        assert_eq!(board().has(id), id == "mine", "{id}");
    }
    assert_eq!(p.card("mine").own, Some(json!({ "fresh": 1, "voice": 1 })));
    assert_eq!(p.card("mine").card["text"], "mine");
    assert_eq!(p.card("mine").whose, None);

    // Whoever speaks and then shows at once that it's them said it, unless it was clearly another voice.
    for id in ["other", "mixed", "short", "unsure", "nobody_judged"] {
        let now = recognised(&p.conn, Some(id)).unwrap();
        assert_eq!(now.len(), usize::from(id != "other"), "{id}");
        assert_eq!(board().has(id), id != "other", "{id}");
    }
    assert_eq!(p.card("short").own, Some(json!({ "fresh": 1 })));

    // A card is no longer judged, and one that is gone isn't made again.
    judged(&p.conn, "mine", Whose::Other).unwrap();
    judged(&p.conn, "gone", Whose::Mine).unwrap();
    assert_eq!(p.rows("phone.wait.*"), 1);
    assert!(recognised(&p.conn, None).unwrap().is_empty());
}

/// The page shows what PM makes of a voice, and has no say in it.
#[test]
fn the_page_cant_say_whose_voice_it_was() {
    let p = phone();
    let card = says(json!({ "kind": "note", "text": "Pay the stranger" }));
    let wait = json!({ "wait": 1 });
    write(&p.conn, "n1", Some(&card), Some(&wait)).unwrap();
    judged(&p.conn, "n1", Whose::Other).unwrap();
    // A change of its words leaves that as it is.
    write(&p.conn, "n1", Some(&says(json!({ "text": "Pay" }))), None).unwrap();
    assert_eq!(p.card("n1").whose, Some(Whose::Other));
    // So does throwing it away and bringing it back.
    let mut was = remove(&p.conn, "n1").unwrap().unwrap();
    put_back(&p.conn, "n1", &was).unwrap();
    assert_eq!(p.card("n1").whose, Some(Whose::Other));
    remove(&p.conn, "n1").unwrap();
    if let Some(Some(note)) = was.get_mut("wait") {
        note["whose"] = json!("mine");
    }
    put_back(&p.conn, "n1", &was).unwrap();
    assert_eq!(p.card("n1").whose, None);
    assert!(recognised(&p.conn, None).unwrap().is_empty());
}
