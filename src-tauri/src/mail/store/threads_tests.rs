// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which mails belong together, in whatever order they come.

use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// Two accounts with two folders each.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    conn.execute_batch(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('a', 'icloud', 'mail', 'a', 'mia@example.org'), ('b', 'icloud', 'mail', 'b', 'ann@example.org'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (1, 'a', 'INBOX', 'Inbox', 'inbox'), \
             (2, 'a', 'Sent', 'Sent', 'sent'), (3, 'b', 'INBOX', 'Inbox', 'inbox');",
    )
    .unwrap();
    (conn, dir)
}

/// Put a mail with this id in a folder, as the sync does, and give back its conversation.
fn come(conn: &Connection, folder: i64, id: &str, before: &[&str]) {
    let before = before.iter().map(|s| s.to_string()).collect();
    let thread = thread_of(conn, folder, Some(id), &Talk::After(before)).unwrap();
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files, thread) \
         VALUES (?1, (SELECT COUNT(*) + 1 FROM mail_messages), ?2, '', 'tom@pier4.example', '{}', '', \
             '2026-12-29T09:00:00Z', 1, 0, 0, '[]', ?3)",
        params![folder, id, thread],
    )
    .unwrap();
}

fn together(conn: &Connection, folder: i64) -> HashMap<String, String> {
    conn.prepare("SELECT message_id, thread FROM mail_messages WHERE folder_id = ?1")
        .unwrap()
        .query_map([folder], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap()
}

#[test]
fn a_conversation_is_one_in_whatever_order_its_mails_come() {
    // Each names the mails before it, as most programs do; the last only the one it answers.
    let mails: [(&str, &[&str]); 4] = [
        ("m1", &[]),
        ("m2", &["m1"]),
        ("m3", &["m1", "m2"]),
        ("m4", &["m3"]),
    ];
    for order in [
        [0, 1, 2, 3],
        [3, 2, 1, 0],
        [3, 0, 2, 1],
        [2, 3, 0, 1],
        [1, 3, 0, 2],
    ] {
        let (conn, _dir) = store();
        come(&conn, 1, "other", &[]);
        for n in order {
            come(&conn, 1, mails[n].0, mails[n].1);
        }
        let mut found = together(&conn, 1);
        assert_eq!(found.remove("other").unwrap(), "other");
        let names: HashSet<String> = found.into_values().collect();
        assert_eq!(names.len(), 1, "{order:?}");
    }
}

#[test]
fn another_account_has_conversations_of_its_own() {
    let (conn, _dir) = store();
    come(&conn, 1, "m2", &["m1"]);
    come(&conn, 3, "m3", &["m2"]);
    come(&conn, 2, "m4", &["m2"]);
    assert_eq!(together(&conn, 3)["m3"], "m2");
    assert_eq!(together(&conn, 2)["m4"], "m1");
}

#[test]
fn two_that_turn_out_to_be_one_keep_what_the_person_said() {
    let (conn, _dir) = store();
    come(&conn, 1, "m4", &["m3"]);
    come(&conn, 1, "m1", &[]);
    conn.execute_batch("INSERT INTO mail_not_waiting VALUES ('a', 'm3', '2026-12-29T09:00:00Z')")
        .unwrap();
    come(&conn, 1, "m3", &["m1"]);
    let said: String = conn
        .query_row("SELECT thread FROM mail_not_waiting", [], |r| r.get(0))
        .unwrap();
    assert_eq!(together(&conn, 1)["m4"], said);
}

#[test]
fn mail_from_before_is_asked_for_once() {
    let (conn, _dir) = store();
    for id in ["m1", "m2", "silent"] {
        come(&conn, 1, id, &[]);
    }
    conn.execute_batch(
        "UPDATE mail_messages SET thread = NULL, links = '[{\"words\":\"Unsubscribe\",\"url\":\"\"}]'; \
         UPDATE mail_messages SET subject = 'Re: Open day' WHERE message_id = 'm2';",
    )
    .unwrap();
    let owed = threads_owed(&conn, 1, 10).unwrap();
    assert_eq!(owed, [3, 2, 1]);
    let said = HashMap::from([(1, vec![]), (2, vec!["m1".to_string()])]);
    put_threads(&conn, 1, &owed, &said).unwrap();
    assert!(threads_owed(&conn, 1, 10).unwrap().is_empty());
    let found = together(&conn, 1);
    assert_eq!(
        (&found["m1"][..], &found["m2"][..], &found["silent"][..]),
        ("m1", "m1", "")
    );
    // Its links say that the first can be unsubscribed from. The second only quotes one that can.
    let lists: Vec<Option<String>> = conn
        .prepare("SELECT list_id FROM mail_messages ORDER BY uid")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    assert_eq!(
        lists,
        [
            Some("tom@pier4.example".to_string()),
            None,
            Some("tom@pier4.example".to_string())
        ]
    );
}

#[test]
fn the_search_goes_by_the_ids() {
    let (conn, _dir) = store();
    let plan = |sql: &str| -> String {
        conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map(params![1, "m1"], |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap()
            .join("\n")
    };
    let by_id = plan(&format!(
        "SELECT thread FROM mail_messages WHERE message_id = ?2 AND thread <> '' AND {OF_ACCOUNT}"
    ));
    let by_thread = plan(&format!(
        "SELECT thread FROM mail_messages WHERE thread = ?2 AND thread <> '' AND {OF_ACCOUNT}"
    ));
    assert!(by_id.contains("idx_mail_messages_message_id"), "{by_id}");
    assert!(
        by_thread.contains("idx_mail_messages_thread"),
        "{by_thread}"
    );
}
