// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's picture on its way to a file: what the call lets through to PM's page, and what it refuses.

use base64::Engine;
use serde_json::json;

use super::call_fixtures::{call, code, first, page, second, unsigned};
use super::picture_calls::{file_name, picture};
use super::*;

const MOD: &str = "atlas.travel";
const MAY: &[&str] = &["storage", "pictures.save"];

fn part(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend(kind);
    out.extend(data);
    out.extend([0; 4]);
    out
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut head = width.to_be_bytes().to_vec();
    head.extend(height.to_be_bytes());
    head.extend([8, 6, 0, 0, 0]);
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    out.extend(part(b"IHDR", &head));
    out.extend(part(b"IDAT", b"points"));
    out.extend(part(b"IEND", b""));
    out
}

fn text(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_picture_goes_to_the_page_under_a_plain_name() {
    let (host, session) = first(MOD, MAY);
    let png = text(&png(1080, 1350));
    let said = call(
        &host,
        &session,
        "ui.savePicture",
        json!({"name": "2026: north/south", "png": png}),
    )
    .await;
    assert_eq!(
        page(said),
        (
            PageAction::UiSavePicture,
            json!({"name": "2026_ north_south.png", "png": png})
        )
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_is_no_picture_or_has_no_name_is_refused() {
    let (host, session) = first(MOD, MAY);
    let good = text(&png(10, 10));
    for bad in [
        json!({"name": "", "png": good}),
        json!({"name": "two\nlines", "png": good}),
        json!({"name": "x".repeat(101), "png": good}),
        json!({"name": "x", "png": "not base64"}),
        json!({"name": "x", "png": text(b"#!/bin/sh")}),
        json!({"name": "x", "png": good, "folder": "/tmp"}),
        json!({"name": "x"}),
    ] {
        let said = call(&host, &session, "ui.savePicture", bad.clone()).await;
        assert_eq!(code(said), Code::BadArgs, "{bad}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_mod_of_atlas_that_asks_for_it_may_save_one() {
    let args = json!({"name": "x", "png": text(&png(10, 10))});
    let (host, session) = first(MOD, &["storage"]);
    let said = call(&host, &session, "ui.savePicture", args.clone()).await;
    assert_eq!(code(said), Code::NotGranted);
    for (host, session) in [
        second("acme.tool", MAY),
        unsigned("acme.free", "third", MAY),
    ] {
        let said = call(&host, &session, "ui.savePicture", args.clone()).await;
        assert_eq!(code(said), Code::NotGranted);
    }
}

#[test]
fn a_picture_is_a_png_from_its_first_part_to_its_last() {
    let good = png(4096, 1);
    assert_eq!(picture(&text(&good)), Some(good.clone()));
    let mut longer = good.clone();
    longer.extend(b"more");
    let cut = &good[..good.len() - 1];
    for bad in [&longer[..], cut, &good[..8], &good[8..], b""] {
        assert_eq!(picture(&text(bad)), None);
    }
    for (width, height) in [(0, 1), (1, 0), (4097, 1), (1, u32::MAX)] {
        assert_eq!(picture(&text(&png(width, height))), None);
    }
    // A part that says it is longer than the file.
    let mut lying = png(1, 1);
    lying[33..37].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_eq!(picture(&text(&lying)), None);
}

#[test]
fn the_name_ends_in_png_whatever_it_was() {
    let named = |name: &str| file_name(name).unwrap();
    assert_eq!(
        named("Where I've been in 2026"),
        "Where I've been in 2026.png"
    );
    assert_eq!(named(" 2026.png "), "2026.png");
    assert_eq!(named("run.exe"), "run.exe.png");
    assert_eq!(named("../../2026"), "_.._2026.png");
    assert_eq!(file_name(".png"), None);
}
