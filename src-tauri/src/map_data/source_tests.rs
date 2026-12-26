// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The one way out, over a scripted network: what is asked for, of whom, and what of the answer is
//! believed. The squares are made up, and nothing here reaches a real site.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use flate2::write::GzEncoder;
use flate2::Compression;

use super::*;
use crate::map_data::testing::{gz, site, square_of, SHEET_URL, WEB};
use crate::mods::netfetch::fake::{reply, ScriptedHops};
use crate::mods::netfetch::HopReply;

fn at(z: u32, x: u32, y: u32) -> Square {
    Square::new(z, x, y).unwrap()
}

/// The site, answering with one good square.
fn source() -> Source<ScriptedHops> {
    Source::new(site(gz(&square_of(100))))
}

fn urls(source: &Source<ScriptedHops>) -> Vec<String> {
    source.net().seen().into_iter().map(|s| s.url).collect()
}

fn sheet(tiles: &str, credit: &str) -> Vec<u8> {
    serde_json::json!({
        "tilejson": "3.0.0",
        "tiles": [tiles],
        "attribution": credit,
        "minzoom": 0,
        "maxzoom": 14,
    })
    .to_string()
    .into_bytes()
}

/// The site with `sheet` for its description and a good square everywhere else.
fn with_sheet(body: Vec<u8>) -> Source<ScriptedHops> {
    let net = ScriptedHops::new();
    net.dns(HOST, &[WEB]).answer(move |seen| {
        Ok(match seen.url.as_str() {
            SHEET_URL => reply(200, &[], &body),
            _ => reply(200, &[], &gz(&square_of(100))),
        })
    });
    Source::new(net)
}

#[test]
fn a_square_is_three_numbers_inside_the_world() {
    for (z, x, y) in [(0, 0, 0), (1, 1, 1), (10, 477, 356), (14, 16383, 16383)] {
        assert!(Square::new(z, x, y).is_some(), "{z}/{x}/{y}");
    }
    for (z, x, y) in [
        (0, 1, 0),
        (0, 0, 1),
        (1, 2, 0),
        (14, 16384, 0),
        (14, 0, 16384),
        (15, 0, 0),
        (u32::MAX, 0, 0),
    ] {
        assert!(Square::new(z, x, y).is_none(), "{z}/{x}/{y}");
    }
}

#[tokio::test]
async fn a_square_comes_from_the_build_the_site_names_and_the_request_says_nothing_else() {
    let source = source();
    let got = source.square(at(14, 8001, 5002)).await.ok().unwrap();
    assert_eq!(got.data, square_of(100));
    assert_eq!(got.packed, gz(&square_of(100)));
    assert_eq!(
        urls(&source),
        [
            SHEET_URL,
            "https://tiles.openfreemap.org/planet/20261216_001001_pt/14/8001/5002.pbf",
        ]
    );
    for seen in source.net().seen() {
        assert_eq!(seen.method, Method::Get);
        assert_eq!(
            seen.headers,
            [("accept-encoding".to_owned(), "gzip".to_owned())]
        );
        assert_eq!(seen.body, None);
        assert_eq!(seen.pinned, [format!("{WEB}:443").parse().unwrap()]);
    }
    // The description is read once, and the site looked up and screened for every request.
    source.square(at(3, 1, 2)).await.ok().unwrap();
    assert_eq!(urls(&source).len(), 3);
    assert_eq!(source.net().looked_up().len(), 3);
}

/// The bytes on the wire, through the real edge to a server of the test's own.
#[tokio::test]
async fn the_real_request_names_the_program_and_carries_nothing_of_the_person() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = std::thread::spawn(move || {
        let mut heads = Vec::new();
        for body in [
            sheet(
                "https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf",
                CREDIT,
            ),
            gz(&square_of(10)),
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            let mut head = Vec::new();
            let mut byte = [0u8];
            while !head.ends_with(b"\r\n\r\n") && socket.read(&mut byte).unwrap_or(0) == 1 {
                head.push(byte[0]);
            }
            let start = format!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                body.len()
            );
            socket.write_all(start.as_bytes()).unwrap();
            socket.write_all(&body).unwrap();
            heads.push(String::from_utf8(head).unwrap());
        }
        heads
    });
    let source = source();
    source.net().forward_to(port);
    let got = source.square(at(2, 3, 1)).await.ok().unwrap();
    assert_eq!(got.data, square_of(10));
    let heads = server.join().unwrap();
    for (head, first) in heads
        .iter()
        .zip(["GET /planet HTTP/1.1", "GET /planet/a_1/2/3/1.pbf HTTP/1.1"])
    {
        let mut lines: Vec<String> = head.trim().lines().map(str::to_owned).collect();
        assert_eq!(lines.remove(0), first);
        let mut names: Vec<String> = lines
            .iter()
            .map(|l| l.split(':').next().unwrap().to_lowercase())
            .collect();
        names.sort_unstable();
        assert_eq!(names, ["accept", "accept-encoding", "host", "user-agent"]);
        assert!(
            head.contains("PM-map/1 (+https://github.com/itsAtlas-org/Personal-Manager)"),
            "{head}"
        );
        assert!(!head.contains(env!("CARGO_PKG_VERSION")), "{head}");
    }
}

#[tokio::test]
async fn an_address_that_isnt_the_sites_own_is_never_followed() {
    for tiles in [
        "https://tiles.example.org/planet/a_1/{z}/{x}/{y}.pbf",
        "http://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org.example.org/planet/a_1/{z}/{x}/{y}.pbf",
        "https://person@tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org:8443/planet/a_1/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/other/a_1/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet//{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet/../{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet/a/b/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet/a%2Fb/{z}/{x}/{y}.pbf",
        "https://tiles.openfreemap.org/planet/a_1/{z}/{y}/{x}.pbf",
        "https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf?who=me",
        "https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.png",
        "",
    ] {
        let source = with_sheet(sheet(tiles, CREDIT));
        let failed = source.square(at(1, 0, 0)).await.err();
        assert_eq!(failed, Some(FetchError::Unavailable), "{tiles}");
        assert_eq!(urls(&source), [SHEET_URL], "{tiles}");
    }
    let long = "a".repeat(65);
    assert_eq!(
        build_in(&format!(
            "https://tiles.openfreemap.org/planet/{long}/{{z}}/{{x}}/{{y}}.pbf"
        )),
        None
    );
    // Nor one numbered from the bottom, or a description that is none.
    for body in [
        &br#"{"tiles":["https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf"],"scheme":"tms"}"#[..],
        br#"{"tiles":[]}"#,
        br#"{"tiles":"https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf"}"#,
        b"<html>",
        b"",
    ] {
        let source = with_sheet(body.to_vec());
        assert!(source.square(at(1, 0, 0)).await.is_err());
        assert_eq!(urls(&source), [SHEET_URL]);
    }
}

/// The rule on what is dialled, which the addresses made here always pass.
#[test]
fn only_the_sites_own_https_address_is_dialled() {
    let ok = |url: &str| allowed(&Url::parse(url).unwrap(), HOST).is_ok();
    assert!(ok("https://tiles.openfreemap.org/planet"));
    for url in [
        "http://tiles.openfreemap.org/planet",
        "https://openfreemap.org/planet",
        "https://a.tiles.openfreemap.org/planet",
        "https://tiles.openfreemap.org:444/planet",
        "https://me@tiles.openfreemap.org/planet",
        "https://tiles.openfreemap.org/planet?a=1",
    ] {
        assert!(!ok(url), "{url}");
    }
}

#[tokio::test]
async fn a_redirect_is_not_followed_whoever_it_points_at() {
    for to in [
        "https://tiles.example.org/planet",
        "https://tiles.openfreemap.org/planet/b_2/1/0/0.pbf",
        "/elsewhere",
    ] {
        for redirects_the_sheet in [true, false] {
            let net = ScriptedHops::new();
            net.dns(HOST, &[WEB])
                .dns("tiles.example.org", &[WEB])
                .answer(move |seen| {
                    let is_sheet = seen.url == SHEET_URL;
                    if is_sheet == redirects_the_sheet {
                        return Ok(reply(302, &[("Location", to)], b""));
                    }
                    Ok(reply(
                        200,
                        &[],
                        &sheet(
                            "https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf",
                            CREDIT,
                        ),
                    ))
                });
            let source = Source::new(net);
            let failed = source.square(at(1, 0, 0)).await.err();
            assert_eq!(failed, Some(FetchError::TooManyRedirects), "{to}");
            let asked = if redirects_the_sheet { 1 } else { 2 };
            assert_eq!(urls(&source).len(), asked, "{to}");
        }
    }
}

#[tokio::test]
async fn a_site_that_resolves_inside_is_never_dialled() {
    for ips in [
        &["127.0.0.1"][..],
        &["192.168.1.10"],
        &["fd00::1"],
        &[WEB, "10.0.0.7"],
    ] {
        let source = source();
        source.net().dns(HOST, ips);
        let failed = source.square(at(1, 0, 0)).await.err();
        assert_eq!(failed, Some(FetchError::NotPublic), "{ips:?}");
        assert!(source.net().seen().is_empty(), "{ips:?}");
    }
    let nowhere = source();
    nowhere.net().dns(HOST, &[]);
    let failed = nowhere.square(at(1, 0, 0)).await.err();
    assert_eq!(failed, Some(FetchError::Unresolved));
}

/// A small thing that unpacks to a huge one is refused at the limit, without being unpacked whole.
#[tokio::test]
async fn a_packed_bomb_is_refused_at_the_limit() {
    let bomb = {
        let mut out = GzEncoder::new(Vec::new(), Compression::best());
        let block = vec![0u8; 1 << 20];
        for _ in 0..64 {
            out.write_all(&block).unwrap();
        }
        out.finish().unwrap()
    };
    assert!(bomb.len() < MAX_PACKED, "{} bytes packed", bomb.len());
    // By its error alone, so that a failure doesn't print the bomb.
    assert_eq!(unpack(&bomb).err(), Some(FetchError::TooLarge));
    let source = Source::new(site(bomb.clone()));
    let failed = source.square(at(1, 0, 0)).await.err();
    assert_eq!(failed, Some(FetchError::TooLarge));
    // The site's own description is held to the same.
    let source = with_sheet(bomb);
    assert!(source.square(at(1, 0, 0)).await.is_err());

    let most = vec![7u8; MAX_UNPACKED];
    assert_eq!(unpack(&gz(&most)).unwrap().len(), MAX_UNPACKED);
    let mut more = most;
    more.push(7);
    assert_eq!(unpack(&gz(&more)).err(), Some(FetchError::TooLarge));
}

#[tokio::test]
async fn an_answer_larger_than_a_square_is_refused_before_it_is_unpacked() {
    let source = Source::new(site(vec![0x1a; MAX_PACKED + 1]));
    let failed = source.square(at(1, 0, 0)).await.err();
    assert_eq!(failed, Some(FetchError::TooLarge));
}

#[tokio::test]
async fn bare_land_is_an_empty_square_however_it_is_sent() {
    for body in [Vec::new(), gz(&[])] {
        let source = Source::new(site(body));
        let got = source.square(at(9, 300, 200)).await.ok().unwrap();
        assert!(got.packed.is_empty() && got.data.is_empty());
    }
}

#[tokio::test]
async fn what_isnt_a_square_is_no_answer() {
    let mut cut = square_of(500);
    cut.truncate(300);
    let mut damaged = gz(&square_of(500));
    let half = damaged.len() / 2;
    damaged.truncate(half);
    for (why, body) in [
        ("a page", b"<!doctype html><p>Sorry".to_vec()),
        ("a packed page", gz(b"<!doctype html><p>Sorry")),
        ("cut short", gz(&cut)),
        ("half a file", damaged),
    ] {
        let source = Source::new(site(body));
        let failed = source.square(at(1, 0, 0)).await.err();
        assert_eq!(failed, Some(FetchError::Unavailable), "{why}");
    }
    for status in [400, 403, 429, 500, 503] {
        let net = ScriptedHops::new();
        net.dns(HOST, &[WEB]).answer(move |seen| {
            Ok(match seen.url.as_str() {
                SHEET_URL => good_sheet("a_1"),
                _ => reply(status, &[], &square_of(5)),
            })
        });
        let source = Source::new(net);
        assert!(source.square(at(1, 0, 0)).await.is_err(), "{status}");
    }
    // A square that isn't packed is still a square.
    let source = Source::new(site(square_of(40)));
    assert_eq!(
        source.square(at(1, 0, 0)).await.ok().unwrap().data,
        square_of(40)
    );
}

fn good_sheet(build: &str) -> HopReply {
    let tiles = format!("https://tiles.openfreemap.org/planet/{build}/{{z}}/{{x}}/{{y}}.pbf");
    reply(200, &[], &sheet(&tiles, CREDIT))
}

/// Six on the wire; the others wait their turn and get their square, and none is refused.
#[tokio::test(start_paused = true)]
async fn six_requests_are_out_at_once_and_the_rest_wait_their_turn() {
    let source = Arc::new(source());
    source.square(at(0, 0, 0)).await.ok().unwrap(); // the description, out of the way
    source.net().send_takes(Duration::from_secs(1));
    let before = urls(&source).len();
    let squares: Vec<_> = (0..20)
        .map(|x| {
            let source = Arc::clone(&source);
            tokio::spawn(async move { source.square(at(14, x, 0)).await.is_ok() })
        })
        .collect();
    for sent in [6, 12, 18, 20] {
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(urls(&source).len() - before, sent);
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    for square in squares {
        assert!(square.await.unwrap());
    }
}

/// A turn is given back when the square is no longer wanted, waiting or on the wire.
#[tokio::test(start_paused = true)]
async fn a_square_nobody_wants_gives_its_turn_back() {
    let source = Arc::new(source());
    source.square(at(0, 0, 0)).await.ok().unwrap();
    source.net().send_takes(Duration::from_secs(10));
    let before = urls(&source).len();
    let ask = |x| {
        let source = Arc::clone(&source);
        tokio::spawn(async move { source.square(at(14, x, 0)).await.is_ok() })
    };
    let first: Vec<_> = (0..12).map(ask).collect();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(urls(&source).len() - before, 6);
    for task in &first {
        task.abort();
    }
    tokio::time::sleep(Duration::from_secs(1)).await;
    let last = ask(100);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(urls(&source).len() - before, 7, "it didn't have to wait");
    assert!(last.await.unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_square_takes_fifteen_seconds_at_the_most() {
    let source = source();
    source.square(at(0, 0, 0)).await.ok().unwrap();
    source.net().send_takes(Duration::from_secs(60));
    let began = Instant::now();
    let failed = source.square(at(1, 0, 0)).await.err();
    assert_eq!(failed, Some(FetchError::Timeout));
    assert_eq!(began.elapsed().as_secs(), 15);
}

/// The description of a site that is away is asked for by one square at a time, and soon again.
#[tokio::test(start_paused = true)]
async fn squares_wait_for_one_description_and_a_failed_one_isnt_asked_for_by_each() {
    let net = ScriptedHops::new();
    let up = Arc::new(AtomicUsize::new(0));
    let says = Arc::clone(&up);
    net.dns(HOST, &[WEB])
        .send_takes(Duration::from_secs(1))
        .answer(move |seen| match says.load(Ordering::SeqCst) {
            0 => Err(FetchError::Unavailable),
            _ if seen.url == SHEET_URL => Ok(good_sheet("a_1")),
            _ => Ok(reply(200, &[], &square_of(5))),
        });
    let source = Arc::new(Source::new(net));
    let ask = || {
        let source = Arc::clone(&source);
        async move {
            let four = (0..4).map(|x| {
                let source = Arc::clone(&source);
                tokio::spawn(async move { source.square(at(5, x, 0)).await.is_ok() })
            });
            let mut good = 0;
            for task in four.collect::<Vec<_>>() {
                good += usize::from(task.await.unwrap());
            }
            good
        }
    };
    assert_eq!(ask().await, 0);
    assert_eq!(urls(&source), [SHEET_URL], "asked once for the four");
    assert_eq!(ask().await, 0);
    assert_eq!(urls(&source).len(), 1, "and not again straight away");
    up.store(1, Ordering::SeqCst);
    tokio::time::sleep(SHEET_RETRY_WITHOUT).await;
    assert_eq!(ask().await, 4);
    assert_eq!(urls(&source).len(), 2 + 4);
}

#[tokio::test(start_paused = true)]
async fn the_last_good_build_serves_on_when_the_description_goes_bad() {
    let net = ScriptedHops::new();
    let turn = Arc::new(AtomicUsize::new(0));
    let says = Arc::clone(&turn);
    net.dns(HOST, &[WEB]).answer(move |seen| {
        Ok(match (seen.url.as_str(), says.load(Ordering::SeqCst)) {
            (SHEET_URL, 0) => good_sheet("a_1"),
            (SHEET_URL, 1) => reply(
                200,
                &[],
                &sheet("https://tiles.example.org/planet/b_2/{z}/{x}/{y}.pbf", "x"),
            ),
            (SHEET_URL, _) => good_sheet("c_3"),
            _ => reply(200, &[], &square_of(5)),
        })
    });
    let source = Source::new(net);
    let last_url = |source: &Source<ScriptedHops>| urls(source).pop().unwrap();
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert!(last_url(&source).contains("/planet/a_1/"));
    // A day on, the site names somewhere else: PM stays with what it knew, and with its credit.
    turn.store(1, Ordering::SeqCst);
    tokio::time::sleep(SHEET_LASTS).await;
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert!(last_url(&source).contains("//tiles.openfreemap.org/planet/a_1/"));
    assert_eq!(source.credit(), CREDIT);
    turn.store(2, Ordering::SeqCst);
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert!(
        last_url(&source).contains("/planet/a_1/"),
        "too soon to ask"
    );
    tokio::time::sleep(SHEET_RETRY).await;
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert!(last_url(&source).contains("/planet/c_3/"));
}

#[tokio::test(start_paused = true)]
async fn a_missing_square_has_the_description_read_again_but_not_every_time() {
    let net = ScriptedHops::new();
    net.dns(HOST, &[WEB]).answer(|seen| {
        Ok(match seen.url.as_str() {
            SHEET_URL => good_sheet("a_1"),
            _ => reply(404, &[], b""),
        })
    });
    let source = Source::new(net);
    let sheets =
        |source: &Source<ScriptedHops>| urls(source).iter().filter(|u| *u == SHEET_URL).count();
    for _ in 0..5 {
        assert!(source.square(at(1, 0, 0)).await.is_err());
    }
    assert_eq!(sheets(&source), 1, "it was only just read");
    tokio::time::sleep(SHEET_DOUBTED_AFTER).await;
    for _ in 0..5 {
        assert!(source.square(at(1, 0, 0)).await.is_err());
    }
    assert_eq!(sheets(&source), 2);
}

/// Squares that are missing while the description fails as well: it isn't asked for by each of them.
#[tokio::test(start_paused = true)]
async fn missing_squares_dont_ask_for_a_failing_description_each_time() {
    let net = ScriptedHops::new();
    let away = Arc::new(AtomicUsize::new(0));
    let says = Arc::clone(&away);
    net.dns(HOST, &[WEB]).answer(move |seen| {
        Ok(match (seen.url.as_str(), says.load(Ordering::SeqCst)) {
            (SHEET_URL, 0) => good_sheet("a_1"),
            (SHEET_URL, _) => reply(503, &[], b""),
            _ => reply(404, &[], b""),
        })
    });
    let source = Source::new(net);
    let sheets =
        |source: &Source<ScriptedHops>| urls(source).iter().filter(|u| *u == SHEET_URL).count();
    assert!(source.square(at(1, 0, 0)).await.is_err());
    away.store(1, Ordering::SeqCst);
    tokio::time::sleep(SHEET_DOUBTED_AFTER).await;
    // The first finds the square gone, the second asks for the description, and the rest wait.
    for _ in 0..20 {
        assert!(source.square(at(1, 0, 0)).await.is_err());
    }
    assert_eq!(sheets(&source), 2);
    assert_eq!(urls(&source).len(), 2 + 21);
    tokio::time::sleep(SHEET_DOUBTED_AFTER).await;
    for _ in 0..20 {
        assert!(source.square(at(1, 0, 0)).await.is_err());
    }
    assert_eq!(sheets(&source), 3, "once a minute at the most");
}

#[tokio::test]
async fn the_sites_credit_is_shown_as_plain_text_and_said_when_it_changes() {
    let source = source();
    assert_eq!(source.credit(), CREDIT, "before anything is asked");
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert_eq!(source.credit(), CREDIT, "the site's own links, made plain");
    assert!(!source.credit_news());
    let tiles = "https://tiles.openfreemap.org/planet/a_1/{z}/{x}/{y}.pbf";
    let source = with_sheet(sheet(tiles, "<b>Somebody</b> &amp; OpenStreetMap"));
    source.square(at(1, 0, 0)).await.ok().unwrap();
    assert_eq!(source.credit(), "Somebody & OpenStreetMap");
    assert!(source.credit_news());
    assert!(!source.credit_news(), "once");
}

#[test]
fn a_credit_is_one_line_of_text_and_never_a_tag() {
    assert_eq!(
        credit_text(
            "<a href=\"https://openfreemap.org\" target=\"_blank\">OpenFreeMap</a> \
             <a href=\"https://www.openmaptiles.org/\" target=\"_blank\">&copy; OpenMapTiles</a> Data from \
             <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\">OpenStreetMap</a>"
        )
        .as_deref(),
        Some(CREDIT)
    );
    for (html, text) in [
        ("OpenStreetMap", "OpenStreetMap"),
        (
            "  OpenStreetMap\n &nbsp; and\tfriends ",
            "OpenStreetMap and friends",
        ),
        ("OpenStreetMap <script", "OpenStreetMap"),
        ("OpenStreetMap &lt;script&gt;", "OpenStreetMap script"),
        ("OpenStreetMap &amp;lt;b&amp;gt;", "OpenStreetMap &lt;b&gt;"),
        ("a > b OpenStreetMap", "a b OpenStreetMap"),
    ] {
        assert_eq!(credit_text(html).as_deref(), Some(text), "{html}");
    }
    let long = format!("OpenStreetMap {}", "x".repeat(200));
    for html in ["", "<b></b>", "Somebody", "<!-- OpenStreetMap -->", &long] {
        assert_eq!(credit_text(html), None, "{html}");
    }
}
