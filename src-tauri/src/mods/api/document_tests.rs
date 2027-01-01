// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A pick of documents, end to end through the dispatcher over a real store: what the call says, that the mod is
//! told of the ticked ones by key and title alone, how one is opened, and who isn't told at all. Every document
//! here is invented.

use std::sync::atomic::Ordering;

use rusqlite::params;
use serde_json::json;

use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::document_calls::{hand_document_text, hand_documents, DOCUMENTS_MAX};
use super::test_support::{live_session, TestHost};
use super::*;
use crate::document_picks::key_of;
use crate::mods::outbox::testing::Recorder;

const MOD: &str = "atlas.travel";
const MAY: &[&str] = &["storage", "documents.pick"];

/// Text that stands in every column a mod must not be told.
const MARKER: &str = "zz-marker";

fn path(n: usize) -> String {
    format!("{MARKER}/{n}.md")
}

fn plant(host: &TestHost, titles: &[&str]) {
    host.sql(|c| {
        for (n, title) in titles.iter().enumerate() {
            c.execute(
                "INSERT INTO documents(id, vault_path, title, content_hash, project, source_path, external_ref, \
                                       source_id, source_parent_folder_name, source_account, stored_summary) \
                 VALUES (?1 + 1, ?2, ?3, ?2, ?4, ?4, ?4, ?4 || ?1, ?4, ?4, ?4)",
                params![n as i64, path(n), title, MARKER],
            )
            .unwrap();
        }
    });
}

fn world() -> (TestHost, Recorder, String) {
    let (host, _) = first(MOD, MAY);
    plant(&host, &["Boarding\n pass", "Rent"]);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    (host, heard, session)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn asking_opens_pms_list_and_says_nothing_of_what_is_in_it() {
    let (host, session) = first(MOD, MAY);
    plant(&host, &["QX7RTZ"]);
    let wanted = json!({"sure": ["QX7RTZ"], "words": ["Lisbon"]});
    let said = call(&host, &session, "ui.pickDocuments", wanted.clone()).await;
    assert_eq!(page(said), (PageAction::UiPickDocuments, wanted));
    let said = call(&host, &session, "ui.pickDocuments", json!({})).await;
    assert_eq!(
        page(said),
        (
            PageAction::UiPickDocuments,
            json!({"sure": [], "words": []})
        )
    );
    for bad in [
        json!({"all": true}),
        json!([["QX7RTZ"], []]),
        json!({"sure": ["x".repeat(101)]}),
        json!({"words": vec!["x"; 61]}),
    ] {
        let said = call(&host, &session, "ui.pickDocuments", bad).await;
        assert_eq!(code(said), Code::BadArgs);
    }
    // To read about all of them is another thing, and the one doesn't bring the other.
    let (host, session) = first(MOD, &["storage", "documents.meta"]);
    let said = call(&host, &session, "ui.pickDocuments", json!({})).await;
    assert_eq!(code(said), Code::NotGranted);
    let (host, session) = first(MOD, MAY);
    let said = call(
        &host,
        &session,
        "documents.list",
        json!({"fields": ["title"]}),
    )
    .await;
    assert_eq!(code(said), Code::NotGranted);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_mod_is_told_of_the_ticked_ones_and_of_nothing_else() {
    let (host, heard, session) = world();
    let ticked = [key_of(&path(0)), key_of("gone.md")];
    assert_eq!(hand_documents(&host, &session, &ticked).sent, 1);
    let said = serde_json::to_value(&heard.all()[0]).unwrap();
    assert_eq!(said["name"], json!("documents.picked"));
    assert_eq!(
        said["payload"],
        json!({"documents": [{"key": key_of(&path(0)), "title": "Boarding pass"}]})
    );
    let text = said.to_string();
    assert!(!text.contains(MARKER) && !text.contains("Rent"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_picked_document_opens_in_pms_reader_by_its_key() {
    let (host, session) = first(MOD, MAY);
    plant(&host, &["Boarding pass", "Rent"]);
    let open = |key: String| {
        call(
            &host,
            &session,
            "ui.openPickedDocument",
            json!({"key": key}),
        )
    };
    let said = open(key_of(&path(1))).await;
    assert_eq!(page(said), (PageAction::UiOpenDocument, json!({"id": 2})));
    assert_eq!(code(open(key_of("gone.md")).await), Code::NotFound);
    let said = call(&host, &session, "ui.openPickedDocument", json!({"id": 1})).await;
    assert_eq!(code(said), Code::BadArgs);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_pick_arrives_whole_and_a_longer_one_not_at_all() {
    let (host, _) = first(MOD, MAY);
    let long = "\u{1F600}".repeat(600);
    plant(&host, &vec![long.as_str(); DOCUMENTS_MAX + 1]);
    let heard = Recorder::default();
    let session = live_session(&host, MOD, heard.outbox());
    let many: Vec<String> = (0..=DOCUMENTS_MAX).map(|n| key_of(&path(n))).collect();
    let told = hand_documents(&host, &session, &many[1..]);
    assert_eq!((told.sent, told.dropped), (1, 0));
    let said = serde_json::to_value(&heard.all()[0]).unwrap();
    let documents = said["payload"]["documents"].as_array().unwrap();
    assert_eq!(documents.len(), DOCUMENTS_MAX);
    assert_eq!(hand_documents(&host, &session, &many).sent, 0);
    assert_eq!(hand_documents(&host, &session, &[]).sent, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_may_not_pick_is_told_nothing_nor_is_anybody_behind_the_lock() {
    let some = [key_of(&path(0))];
    for (id, (host, _)) in [
        (MOD, first(MOD, &["storage", "documents.meta"])),
        // First party's alone.
        ("acme.trips", second("acme.trips", MAY)),
        ("acme.trips", unsigned("acme.trips", "third", &["storage"])),
    ] {
        plant(&host, &["Boarding pass"]);
        let heard = Recorder::default();
        let session = live_session(&host, id, heard.outbox());
        assert_eq!(hand_documents(&host, &session, &some).sent, 0);
        assert!(heard.all().is_empty());
    }
    let (host, heard, session) = world();
    host.0.locked.store(true, Ordering::SeqCst);
    assert_eq!(hand_documents(&host, &session, &some).sent, 0);
    assert!(heard.all().is_empty());
}

/// PM's page can't tick more than one press hands over.
#[test]
fn the_pages_limit_is_this_one() {
    let page = include_str!("../../../../src/components/mods/modPageHooks.ts");
    assert!(page.contains(&format!("export const DOCUMENTS_MAX = {DOCUMENTS_MAX};")));
}

/// The text of one document: a permission and a list of its own, and nothing stays open after it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_text_of_the_one_document_that_was_chosen_goes_to_the_frame_that_asked() {
    const READER: &str = "atlas.remember";
    let (host, session) = first(READER, &["storage", "documents.words"]);
    plant(&host, &["Talk\n notes", "Rent"]);
    let said = call(&host, &session, "ui.pickDocumentText", json!({})).await;
    assert_eq!(
        page(said),
        (
            PageAction::UiPickDocumentText,
            json!({"sure": [], "words": []})
        )
    );
    let said = call(&host, &session, "ui.pickDocuments", json!({})).await;
    assert_eq!(code(said), Code::NotGranted);

    let heard = Recorder::default();
    let session = live_session(&host, READER, heard.outbox());
    let key = key_of(&path(0));
    let told = hand_document_text(&host, &session, &key, "# Point one\n\"Why\"");
    assert_eq!(told.sent, 1);
    let said = serde_json::to_value(&heard.all()[0]).unwrap();
    assert_eq!(said["name"], json!("document.text"));
    assert_eq!(
        said["payload"],
        json!({"key": key, "title": "Talk notes", "text": "# Point one\n\"Why\"", "cut": false})
    );
    assert!(!said.to_string().contains(MARKER));
    // A long one is cut, and arrives.
    for long in ["\"\u{1}".repeat(90_000), "\u{1F600}".repeat(90_000)] {
        let told = hand_document_text(&host, &session, &key, &long);
        assert_eq!((told.sent, told.dropped), (1, 0));
        let said = serde_json::to_value(heard.all().last().unwrap()).unwrap();
        assert_eq!(said["payload"]["cut"], json!(true));
        assert!(long.starts_with(said["payload"]["text"].as_str().unwrap()));
    }
    // One that is gone says nothing.
    let gone = key_of("gone.md");
    assert_eq!(hand_document_text(&host, &session, &gone, "x").sent, 0);
    // Nor is a mod told that may only learn a document's title.
    let (host, heard, session) = world();
    assert_eq!(hand_document_text(&host, &session, &key, "x").sent, 0);
    assert!(heard.all().is_empty());
}
