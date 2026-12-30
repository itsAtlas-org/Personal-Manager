// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A picture from the web, for a page that must not fetch it itself.
//!
//! The app's window may load nothing from the web (the CSP's `img-src`), so a picture somebody wants to
//! see is fetched here and handed over as letters. The fetch goes to the public internet only, over
//! https, every hop screened and pinned ([`crate::mods::netfetch`]), and says nothing of the person: no
//! cookie, no referrer, no PM version. What comes back is a picture by its own first bytes, or nothing;
//! an SVG is a document and never one. An error never names the address.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Url;

use crate::mods::netfetch::{self, FetchRequest, HopFetcher, Method, Policy};

/// The most one picture may weigh.
pub const MAX_BYTES: usize = 6 * 1024 * 1024;
/// The most points it may have. A small file can hold a picture that fills the memory.
const MAX_POINTS: u64 = 60_000_000;

const POLICY: Policy = Policy {
    max_redirects: 5,
    total: Duration::from_secs(20),
    connect: Duration::from_secs(8),
    idle: None,
    max_body: MAX_BYTES,
    // Some servers answer nobody who says nothing. This says as little as they take.
    user_agent: Some("Mozilla/5.0"),
    system_proxy: false,
};

/// The picture at `address`, as a `data:` address. `None` when there is none to show.
pub async fn fetch<F: HopFetcher>(hops: &F, address: &str) -> Option<String> {
    let mut url = Url::parse(address).ok()?;
    // Many senders still write http. PM asks over https or not at all.
    if url.scheme() == "http" {
        url.set_scheme("https").ok()?;
    }
    let request = FetchRequest {
        method: Method::Get,
        url,
        headers: vec![(
            "accept".into(),
            "image/png,image/jpeg,image/gif,image/webp".into(),
        )],
        first_hop_headers: Vec::new(),
        body: None,
    };
    let plain = |u: &Url| {
        let ok = u.scheme() == "https" && u.username().is_empty() && u.password().is_none();
        ok.then_some(()).ok_or(())
    };
    let reply = netfetch::fetch(hops, request, &POLICY, plain).await.ok()?;
    (reply.status == 200)
        .then(|| as_address(&reply.body))
        .flatten()
}

/// A picture's bytes as a `data:` address, when they are one that PM shows.
pub fn as_address(bytes: &[u8]) -> Option<String> {
    let (kind, wide, high) = read_head(bytes)?;
    let fits = bytes.len() <= MAX_BYTES
        && wide > 0
        && high > 0
        && u64::from(wide) * u64::from(high) <= MAX_POINTS;
    fits.then(|| format!("data:{kind};base64,{}", STANDARD.encode(bytes)))
}

/// What kind of picture it is and how large, by its own first bytes.
fn read_head(b: &[u8]) -> Option<(&'static str, u32, u32)> {
    let at = |i: usize| b.get(i).copied().map(u32::from);
    let big = |i: usize| Some((at(i)? << 8) | at(i + 1)?);
    let little = |i: usize| Some((at(i + 1)? << 8) | at(i)?);
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        let long = |i: usize| Some((big(i)? << 16) | big(i + 2)?);
        return Some(("image/png", long(16)?, long(20)?));
    }
    if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        return Some(("image/gif", little(6)?, little(8)?));
    }
    if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        let three = |i: usize| Some((at(i + 2)? << 16) | little(i)?);
        let (wide, high) = match b.get(12..16)? {
            b"VP8X" => (three(24)? + 1, three(27)? + 1),
            b"VP8L" => {
                let bits = (little(23)? << 16) | little(21)?;
                ((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
            }
            b"VP8 " => (little(26)? & 0x3fff, little(28)? & 0x3fff),
            _ => return None,
        };
        return Some(("image/webp", wide, high));
    }
    if b.starts_with(&[0xff, 0xd8, 0xff]) {
        // Marker by marker to the one that says how large it is.
        let mut i = 2;
        loop {
            if at(i)? != 0xff {
                return None;
            }
            match at(i + 1)? {
                0xff => i += 1,
                0x01 | 0xd0..=0xd7 => i += 2,
                0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                    return Some(("image/jpeg", big(i + 7)?, big(i + 5)?));
                }
                _ => i += 2 + (big(i + 2)?.max(2) as usize),
            }
        }
    }
    None
}

/// A picture for the tests: a PNG's head, which is all PM reads of it.
#[cfg(test)]
pub(crate) fn a_png(wide: u32, high: u32) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
    out.extend(wide.to_be_bytes());
    out.extend(high.to_be_bytes());
    out.extend([8, 6, 0, 0, 0]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::netfetch::fake::{reply, ScriptedHops};

    const WEB: &str = "93.184.216.34";

    #[tokio::test]
    async fn a_fetch_says_nothing_of_the_person_and_takes_only_a_picture() {
        let hops = ScriptedHops::new();
        hops.dns("pics.example", &[WEB])
            .dns("home.example", &["192.168.1.1"]);
        hops.answer(|seen| {
            Ok(match seen.url.rsplit('/').next().unwrap() {
                "a.png" => reply(200, &[("content-type", "text/plain")], &a_png(30, 20)),
                "page" => reply(200, &[("content-type", "image/png")], b"<html>"),
                "gone" => reply(404, &[], &a_png(30, 20)),
                "in" => reply(302, &[("location", "https://home.example/a.png")], b""),
                "down" => reply(302, &[("location", "http://pics.example/a.png")], b""),
                _ => reply(302, &[("location", "/a.png")], b""),
            })
        });
        let got = |address: &'static str| fetch(&hops, address);
        // Written with http, asked with https.
        for good in ["http://pics.example/a.png", "https://pics.example/x"] {
            let picture = got(good).await.unwrap();
            assert!(picture.starts_with("data:image/png;base64,"));
        }
        for seen in hops.seen() {
            assert!(seen.url.starts_with("https://pics.example/"));
            let names: Vec<_> = seen.headers.iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(names, ["accept"]);
            assert_eq!(seen.body, None);
        }
        for bad in [
            "https://pics.example/page",
            "https://pics.example/gone",
            "https://pics.example/in",
            "https://pics.example/down",
            "https://home.example/a.png",
            "https://127.0.0.1/a.png",
            "https://ann:x@pics.example/a.png",
            "file:///a.png",
            "a.png",
        ] {
            assert_eq!(got(bad).await, None, "{bad}");
        }
    }

    #[test]
    fn a_picture_is_known_by_its_own_first_bytes() {
        let size = |b: &[u8]| read_head(b);
        assert_eq!(size(&a_png(600, 200)), Some(("image/png", 600, 200)));
        assert_eq!(
            size(b"GIF89a\x58\x02\xc8\x00rest"),
            Some(("image/gif", 600, 200))
        );
        let jpeg = [
            0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xff, 0xc2, 0, 11, 8, 0, 200, 2, 88, 3,
        ];
        assert_eq!(size(&jpeg), Some(("image/jpeg", 600, 200)));
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
        webp.extend([0x57, 2, 0, 199, 0, 0]);
        assert_eq!(size(&webp), Some(("image/webp", 600, 200)));

        for not_one in [
            &b"<svg xmlns=\"http://www.w3.org/2000/svg\">"[..],
            b"<html>",
            b"",
            b"\x89PNG\r\n\x1a\n",
            b"GIF89a",
            &[0xff, 0xd8, 0xff],
            &[0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0],
        ] {
            assert_eq!(as_address(not_one), None);
        }
    }

    #[test]
    fn a_picture_too_large_to_draw_is_none() {
        assert!(as_address(&a_png(4000, 4000))
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR"));
        assert_eq!(as_address(&a_png(60_000, 60_000)), None);
        assert_eq!(as_address(&a_png(0, 10)), None);
        let mut heavy = a_png(10, 10);
        heavy.resize(MAX_BYTES + 1, 0);
        assert_eq!(as_address(&heavy), None);
    }
}
