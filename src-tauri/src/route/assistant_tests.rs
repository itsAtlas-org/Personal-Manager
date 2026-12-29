// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The assistant's own list (#1440): it follows Background until it is given one, and nothing but the
//! person ever puts a cloud model in reach of an assistant that may only use this computer.

use super::*;
use crate::llm_gateway::{
    local_model_keys, routing_prefs, ASSISTANT_MODEL_EMPTIED_KEY, BACKGROUND_ROUTING_KEY,
    LOCAL_ASSISTANT_MODEL_KEY, LOCAL_BACKGROUND_MODEL_KEY,
};

fn temp_db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let conn = db::open(&dir.path().join("t.sqlite"), key).unwrap();
    (dir, conn)
}

fn or(model: &str) -> Entry {
    Entry::Cloud {
        provider: CloudProvider::OpenRouter,
        model: model.into(),
        effort: None,
    }
}

fn claude() -> Entry {
    let p = CloudProvider::Anthropic;
    let m = direct_models::default_for(p, Role::Background).unwrap();
    Entry::Cloud {
        provider: p,
        model: m.id.clone(),
        effort: direct_providers::default_effort(Role::Background, m),
    }
}

fn store(conn: &Connection, role: Role, entries: &[Entry]) {
    db::set_setting(conn, route_key(role), &to_json(entries).unwrap()).unwrap();
}

fn list(conn: &Connection, role: Role) -> Vec<Entry> {
    entries_for(conn, role).unwrap().entries
}

fn owns(conn: &Connection) -> bool {
    serving_role(conn, Role::Assistant).unwrap() == Role::Assistant
}

fn setting(conn: &Connection, key: &str) -> Option<String> {
    db::get_setting(conn, key).unwrap()
}

/// Local AI on, a model for Background, and Background on this computer first, Claude after it.
fn background_is_local_first(conn: &Connection) {
    db::set_bool(conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, true).unwrap();
    db::set_setting(conn, LOCAL_BACKGROUND_MODEL_KEY, "qwen3:8b").unwrap();
    store(conn, Role::Background, &[Entry::Local, claude()]);
}

#[test]
fn it_follows_background_and_never_chat_until_it_has_a_list() {
    let (_d, conn) = temp_db();
    store(&conn, Role::Chat, &[or("v/chat")]);
    // Background never edited, on the older rows.
    db::set_setting(&conn, BACKGROUND_ROUTING_KEY, "local").unwrap();
    assert!(!owns(&conn));
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local]);
    assert_eq!(
        routing_prefs(&conn).unwrap().for_role(Role::Assistant),
        ProviderPref::Local
    );
    // And on a list of its own: the assistant moves with it.
    store(&conn, Role::Background, &[or("v/a"), or("v/b")]);
    assert_eq!(
        entries_for(&conn, Role::Assistant).unwrap(),
        entries_for(&conn, Role::Background).unwrap()
    );
    let prefs = routing_prefs(&conn).unwrap();
    assert_eq!(prefs.for_role(Role::Assistant), ProviderPref::Cloud);
    assert!(!prefs.assistant_own);
}

#[test]
fn its_first_own_list_is_what_it_was_running_on() {
    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    edit::assistant_own(&conn, true).unwrap();
    assert!(owns(&conn));
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local, claude()]);
    assert_eq!(
        setting(&conn, LOCAL_ASSISTANT_MODEL_KEY).as_deref(),
        Some("qwen3:8b"),
        "this computer's row names the model it had"
    );
    // From here the two are apart, both ways.
    edit::remove(&conn, Role::Assistant, 1).unwrap();
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local]);
    assert_eq!(list(&conn, Role::Background), vec![Entry::Local, claude()]);
    edit::remove(&conn, Role::Background, 0).unwrap();
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local]);
}

#[test]
fn a_model_already_picked_for_it_is_kept_and_so_is_backgrounds_wait() {
    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    db::set_setting(&conn, LOCAL_ASSISTANT_MODEL_KEY, "gemma3:4b").unwrap();
    edit::assistant_own(&conn, true).unwrap();
    assert_eq!(
        setting(&conn, LOCAL_ASSISTANT_MODEL_KEY).as_deref(),
        Some("gemma3:4b")
    );

    // Background waits for a model (Local AI was switched off and on): so does the copy, which would
    // otherwise walk past this computer to Claude.
    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    db::delete_setting(&conn, LOCAL_BACKGROUND_MODEL_KEY).unwrap();
    db::set_bool(&conn, local_model_keys(Role::Background).1, true).unwrap();
    edit::assistant_own(&conn, true).unwrap();
    assert!(routing_prefs(&conn).unwrap().emptied(Role::Assistant));
}

#[test]
fn giving_the_list_up_follows_background_again() {
    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    edit::assistant_own(&conn, true).unwrap();
    edit::add(&conn, Role::Assistant, or("v/a"), None).unwrap();
    edit::assistant_own(&conn, false).unwrap();
    assert!(!owns(&conn));
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local, claude()]);
    assert_eq!(setting(&conn, ASSISTANT_MODEL_EMPTIED_KEY), None);
}

/// A row PM can't read was still a choice: this computer alone, never Background's cloud list.
#[test]
fn a_damaged_list_reads_as_this_computer_alone() {
    let (_d, conn) = temp_db();
    store(&conn, Role::Background, &[or("v/a")]);
    for bad in [
        "",
        "junk",
        r#"{"v":2,"entries":[]}"#,
        r#"{"v":1,"entries":[]}"#,
    ] {
        db::set_setting(&conn, ASSISTANT_ROUTE_KEY, bad).unwrap();
        assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local], "{bad}");
        assert_eq!(
            routing_prefs(&conn).unwrap().for_role(Role::Assistant),
            ProviderPref::Local
        );
    }
}

/// Neither reset gives an assistant that may only use this computer a cloud model.
#[test]
fn no_reset_sends_a_local_only_assistant_to_the_cloud() {
    let (_d, conn) = temp_db();
    store(&conn, Role::Background, &[or("v/a")]);
    store(&conn, Role::Assistant, &[Entry::Local]);
    edit::reset(&conn, Role::Assistant).unwrap();
    edit::local_reset(&conn).unwrap();
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local]);

    // One with a cloud row of its own loses this computer's row like the others.
    store(&conn, Role::Assistant, &[Entry::Local, or("v/b")]);
    edit::local_reset(&conn).unwrap();
    assert_eq!(list(&conn, Role::Assistant), vec![or("v/b")]);
    // And an all-cloud one goes back to following Background.
    edit::reset(&conn, Role::Assistant).unwrap();
    assert!(!owns(&conn));
}

#[test]
fn a_provider_turned_off_leaves_its_list_and_is_reported_only_for_a_list_of_its_own() {
    let (_d, conn) = temp_db();
    store(&conn, Role::Background, &[or("v/a"), claude()]);
    let roles = |r: Vec<edit::Retired>| r.iter().map(|r| r.role).collect::<Vec<_>>();
    let at = CloudProvider::Anthropic;
    assert_eq!(
        roles(edit::retire_provider(&conn, at).unwrap()),
        vec![Role::Background]
    );
    assert!(!owns(&conn));
    store(&conn, Role::Assistant, &[Entry::Local, claude()]);
    assert_eq!(
        roles(edit::retire_provider(&conn, at).unwrap()),
        vec![Role::Assistant]
    );
    assert_eq!(list(&conn, Role::Assistant), vec![Entry::Local]);
}

/// Switching Local AI off empties the assistant's model, and only an assistant that used it waits.
#[test]
fn local_ai_off_makes_only_an_assistant_that_used_its_model_wait() {
    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    db::set_setting(&conn, LOCAL_ASSISTANT_MODEL_KEY, "gemma3:4b").unwrap();
    crate::local_ai_switch::write_off(&conn).unwrap();
    assert_eq!(setting(&conn, LOCAL_ASSISTANT_MODEL_KEY), None);
    assert_eq!(
        setting(&conn, ASSISTANT_MODEL_EMPTIED_KEY),
        None,
        "it was following Background, not using a model of its own"
    );

    let (_d, conn) = temp_db();
    background_is_local_first(&conn);
    edit::assistant_own(&conn, true).unwrap();
    crate::local_ai_switch::write_off(&conn).unwrap();
    assert!(db::get_bool(&conn, ASSISTANT_MODEL_EMPTIED_KEY, false).unwrap());
}
