// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's own data on its way to a file: what the call lets through to PM's page, and what it refuses.

use serde_json::json;

use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::file_calls::{data, file_name};
use super::*;

const MOD: &str = "atlas.travel";
const MAY: &[&str] = &["storage", "files.save"];

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_goes_to_the_page_as_it_was_written_under_a_plain_name() {
    let (host, session) = first(MOD, MAY);
    let text = "{\n  \"trips\": [],\n  \"about\": \"\u{65c5}\"\n}\n";
    let said = call(
        &host,
        &session,
        "ui.saveFile",
        json!({"name": "Trips: all/of them", "json": text}),
    )
    .await;
    assert_eq!(
        page(said),
        (
            PageAction::UiSaveFile,
            json!({"name": "Trips_ all_of them.json", "json": text})
        )
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_no_json_or_has_no_name_is_refused() {
    let (host, session) = first(MOD, MAY);
    for bad in [
        json!({"name": "", "json": "{}"}),
        json!({"name": "two\nlines", "json": "{}"}),
        json!({"name": "x", "json": "#!/bin/sh"}),
        json!({"name": "x", "json": "{} and more"}),
        json!({"name": "x", "json": "{"}),
        json!({"name": "x", "json": {}}),
        json!({"name": "x", "json": "{}", "folder": "/tmp"}),
    ] {
        let said = call(&host, &session, "ui.saveFile", bad.clone()).await;
        assert_eq!(code(said), Code::BadArgs, "{bad}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_mod_of_atlas_that_asks_for_it_may_save_one() {
    let args = json!({"name": "x", "json": "{}"});
    let (host, session) = first(MOD, &["storage", "pictures.save"]);
    let said = call(&host, &session, "ui.saveFile", args.clone()).await;
    assert_eq!(code(said), Code::NotGranted);
    for (host, session) in [
        second("acme.tool", MAY),
        unsigned("acme.free", "third", MAY),
    ] {
        let said = call(&host, &session, "ui.saveFile", args.clone()).await;
        assert_eq!(code(said), Code::NotGranted);
    }
}

#[test]
fn a_file_is_one_object_or_list() {
    for good in ["{}", "[1, 2]\n", "{\"a\": {\"b\": null}}"] {
        assert_eq!(data(good.into()).as_deref(), Some(good));
    }
    for bad in ["", "1", "\"text\"", " {}", "{}{}", "{a: 1}", "[1,]"] {
        assert_eq!(data(bad.into()), None, "{bad}");
    }
}

#[test]
fn the_name_ends_in_json_whatever_it_was() {
    let named = |name: &str| file_name(name).unwrap();
    assert_eq!(named("trips.json"), "trips.json");
    assert_eq!(named("run.exe"), "run.exe.json");
    assert_eq!(file_name(".json"), None);
}
