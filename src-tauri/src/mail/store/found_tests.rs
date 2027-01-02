// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The accounts that may be read; what fits a question is tested in `assistant/mail_found_tests.rs`.

use super::*;
use crate::mail::store::{let_assistant, link_gmail, link_outlook};

#[test]
fn nothing_is_read_before_a_yes_and_nothing_after_it_is_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    link_gmail(&conn, "sam@example.org", false, false).unwrap();
    link_outlook(&conn, "work@example.org", false, false).unwrap();
    let who = || {
        let now = readable(&conn).unwrap();
        (now.addresses, now.kept)
    };
    assert_eq!(who(), (Vec::new(), 2));
    let_assistant(&conn, "gmail:sam@example.org", true).unwrap();
    assert_eq!(who(), (vec!["sam@example.org".to_string()], 1));
    let_assistant(&conn, "gmail:sam@example.org", false).unwrap();
    assert_eq!(who(), (Vec::new(), 2));
    let none = readable(&conn).unwrap();
    let (found, all) = look_through(&conn, &none, &Sought::default(), Utc::now()).unwrap();
    assert!(found.is_empty() && all == 0);
}
