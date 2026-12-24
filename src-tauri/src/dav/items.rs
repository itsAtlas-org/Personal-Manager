// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Reading the cards a listing named.
//!
//! A sync-collection (or a PROPFIND) says which paths exist; this reads them. What iCloud taught
//! (probed on 18-12-2026):
//!
//! - **An address book lists itself among its own items**, written without its closing `/`: a short
//!   name that isn't a card, outside the book's folder. A GET of it, or a multiget naming it, answers
//!   400, and one such href made every multiget answer 400 as a whole. [`items_in`] drops it (compared
//!   with the trailing `/` removed), any path that ends in `/`, and any path that isn't directly
//!   inside the collection, before anything is counted or read.
//! - **A multiget is sent with `Depth: 0`** (RFC 6352 section 8.7), in batches of [`BATCH`].
//! - **When a multiget fails as a whole**, or leaves out a path it was asked for, each of those
//!   paths is read with a GET, one at a time, whatever the cause: cards are read either way and only
//!   speed depends on it. A GET's 404 means the card went after the listing; any other failure is
//!   reported and leaves the pass incomplete.
//! - **A 503 or 504 to one card's GET** is that card's failure, marked [`Items::busy`] because only
//!   the caller knows whether Apple is giving other cards. More than [`FEW`] of them, a 429, or a 503
//!   to a multiget is Apple asking PM to wait, and ends the call.
//! - **An event file that gets no answer at all** is that file's failure too, up to [`SILENT_FEW`]:
//!   one Apple's servers hang on would otherwise read as no connection in every pass. A multiget that
//!   gets none (one of its files may be the one) is read file by file, as when it fails. Any more,
//!   and any card, is the connection's.
//! - **`%40` and `@`**: a path naming an address may be listed in one form and served in the other,
//!   so a GET that answers 404 is tried once more in the other form.
//!
//! Nothing here keeps a reply's text in an error; a card is returned to the caller in an [`Item`],
//! which holds contact values and has no `Debug`.

use std::collections::{BTreeMap, BTreeSet};

use reqwest::Url;

use super::client::{Client, DavError, Depth, Read, Transport};
use super::{href, xml};

/// Paths per multiget.
pub const BATCH: usize = 50;
/// How many cards may fail in one go and still be those cards' own trouble. More is Apple's.
pub const FEW: usize = 10;
/// How many event files may get no answer in one go and still be those files' own trouble, and how
/// many multigets may go unanswered before that. Each costs a whole request timeout, so few.
const SILENT_FEW: usize = 3;

/// One card that was read.
pub struct Item {
    /// The path as the listing gave it (not the form the server answered in).
    pub path: String,
    pub etag: Option<String>,
    /// The card's text.
    pub data: String,
}

/// What a call read. Every listed path (after [`items_in`]) is in exactly one of the three.
#[derive(Default)]
pub struct Items {
    pub read: Vec<Item>,
    /// 404: the card went after it was listed.
    pub gone: Vec<String>,
    /// Neither read nor known to be gone. A pass with any of these is incomplete, and keeps no
    /// token that would skip them next time, until the pass gives up on them.
    pub failed: Vec<String>,
    /// How many of `failed` answered 503 or 504: a throttle, unless other cards are being given.
    pub busy: usize,
}

#[cfg(test)]
impl Items {
    /// Every listed path was read or reported gone.
    fn complete(&self) -> bool {
        self.failed.is_empty()
    }
}

/// The paths of a listing that are cards in `collection`: as paths on the collection's host, without the
/// collection itself (compared with any trailing `/` removed), without anything ending in `/`, and without
/// anything that isn't directly inside the collection. Order kept, repeats dropped.
pub fn items_in(collection: &Url, hrefs: &[String]) -> Vec<String> {
    let own = href::comparable(collection.path());
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for raw in hrefs {
        let Some(path) = href::path_on(collection, raw) else {
            continue;
        };
        if path.ends_with('/') {
            continue;
        }
        let key = href::comparable(&path);
        if key == own {
            continue;
        }
        let directly_inside = key
            .strip_prefix(&own)
            .and_then(|rest| rest.strip_prefix('/'))
            .is_some_and(|name| !name.is_empty() && !name.contains('/'));
        if directly_inside && seen.insert(key) {
            out.push(path);
        }
    }
    out
}

/// A failure that ends the whole pass (the next tick tries again) rather than one card.
fn ends_the_pass(e: DavError) -> bool {
    matches!(
        e,
        DavError::Offline | DavError::SignedOut | DavError::Busy(_)
    )
}

/// Read the cards of `listed` in `collection`: multigets of [`BATCH`], then a GET each for whatever a
/// multiget didn't give. Returns `Err` only for what ends the pass: offline, signed out, busy.
pub async fn read_items<T: Transport>(
    client: &Client<T>,
    collection: &Url,
    listed: &[String],
) -> Result<Items, DavError> {
    read(client, Kind::Card, collection, listed).await
}

/// [`read_items`] for a calendar's event files: calendar-multiget, sent with no `Depth` header
/// (RFC 4791 section 7.9).
pub async fn read_objects<T: Transport>(
    client: &Client<T>,
    collection: &Url,
    listed: &[String],
) -> Result<Items, DavError> {
    read(client, Kind::Object, collection, listed).await
}

/// Which multiget reads a collection's items.
#[derive(Clone, Copy)]
enum Kind {
    Card,
    Object,
}

async fn read<T: Transport>(
    client: &Client<T>,
    kind: Kind,
    collection: &Url,
    listed: &[String],
) -> Result<Items, DavError> {
    let wanted = items_in(collection, listed);
    let mut out = Items::default();
    let mut singles: Vec<String> = Vec::new();
    // Whether one more request without an answer is still an event file's own trouble.
    let files_own = |silent: &mut usize| {
        *silent += 1;
        matches!(kind, Kind::Object) && *silent <= SILENT_FEW
    };
    let mut silent = 0;
    for batch in wanted.chunks(BATCH) {
        let mut left: BTreeMap<String, &String> = batch
            .iter()
            .map(|path| (href::comparable(path), path))
            .collect();
        let answer = match multiget(client, kind, collection, batch).await {
            Err(DavError::Offline) if files_own(&mut silent) => None,
            other => other?,
        };
        if let Some(answer) = answer {
            for r in answer.responses {
                let Some(path) = href::path_on(collection, &r.href) else {
                    continue;
                };
                let key = href::comparable(&path);
                let Some(asked) = left.get(&key).copied() else {
                    // Something the batch didn't ask for (the book itself, say): not a card to keep.
                    continue;
                };
                if r.status == Some(404) {
                    // A path with a `%40` is read again in its other form before it is called gone.
                    if href::at_sign_form(asked).is_none() {
                        out.gone.push(asked.clone());
                        left.remove(&key);
                    }
                } else if let Some(data) = match kind {
                    Kind::Card => r.props.address_data,
                    Kind::Object => r.props.calendar_data,
                } {
                    out.read.push(Item {
                        path: asked.clone(),
                        etag: r.props.etag,
                        data,
                    });
                    left.remove(&key);
                }
            }
        }
        // Whatever the multiget didn't settle (all of it, when it failed as a whole).
        singles.extend(
            batch
                .iter()
                .filter(|p| left.contains_key(&href::comparable(p)))
                .cloned(),
        );
    }
    let mut silent = 0;
    for path in singles {
        let one = match single(client, collection, &path).await {
            Err(DavError::Offline) if files_own(&mut silent) => Single::Failed,
            other => other?,
        };
        match one {
            Single::Read(item) => out.read.push(item),
            Single::Gone => out.gone.push(path),
            Single::Failed => out.failed.push(path),
            Single::Busy => {
                out.failed.push(path);
                out.busy += 1;
                if out.busy > FEW {
                    return Err(DavError::Busy(client.asked_to_wait()));
                }
            }
        }
    }
    Ok(out)
}

/// One multiget. `None` when it failed as a whole: any answer but a readable 207, or an error that
/// leaves the others worth trying one by one. `Err` for what ends the pass.
async fn multiget<T: Transport>(
    client: &Client<T>,
    kind: Kind,
    collection: &Url,
    batch: &[String],
) -> Result<Option<xml::Multistatus>, DavError> {
    let (body, depth) = match kind {
        Kind::Card => (xml::multiget_request(batch), Some(Depth::Zero)),
        Kind::Object => (xml::calendar_multiget_request(batch), None),
    };
    let read = Read::Report { depth, items: true };
    match client.read(read, collection, Some(&body)).await {
        Ok(answer) if answer.is_multistatus() => Ok(xml::parse_multistatus(&answer.body).ok()),
        Ok(_) => Ok(None),
        Err(e) if ends_the_pass(e) => Err(e),
        Err(_) => Ok(None),
    }
}

enum Single {
    Read(Item),
    Gone,
    Failed,
    /// 503 or 504.
    Busy,
}

/// One card by GET, in the other `%40`/`@` form too if the first says 404.
async fn single<T: Transport>(
    client: &Client<T>,
    collection: &Url,
    path: &str,
) -> Result<Single, DavError> {
    let forms = std::iter::once(path.to_string()).chain(href::at_sign_form(path));
    let mut gone = false;
    for form in forms {
        let Some(url) = href::url_on(collection, &form) else {
            return Ok(Single::Failed);
        };
        match client.read_card(&url).await {
            Ok(answer) if answer.is_success() => {
                let data = match String::from_utf8(answer.body) {
                    Ok(text) => text,
                    Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
                };
                return Ok(Single::Read(Item {
                    path: path.to_string(),
                    etag: answer.etag,
                    data,
                }));
            }
            Ok(answer) if answer.status == 404 => gone = true,
            Ok(answer) if matches!(answer.status, 503 | 504) => return Ok(Single::Busy),
            Ok(_) => return Ok(Single::Failed),
            Err(e) if ends_the_pass(e) => return Err(e),
            Err(_) => return Ok(Single::Failed),
        }
    }
    Ok(if gone { Single::Gone } else { Single::Failed })
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};

    use super::super::client::fake::{client, reply, ScriptedHops, Seen};
    use super::*;

    const BOOK: &str = "https://p12-contacts.icloud.com/1/carddavhome/card/";

    fn book() -> Url {
        Url::parse(BOOK).unwrap()
    }

    fn card(name: &str) -> String {
        format!("BEGIN:VCARD\r\nVERSION:3.0\r\nUID:{name}\r\nFN:{name}\r\nEND:VCARD\r\n")
    }

    /// How a fake address book misbehaves.
    #[derive(Clone, Copy, Default)]
    struct Quirks {
        /// The book answers 400 to a multiget (or a GET) that names it, as iCloud does.
        rejects_its_own_href: bool,
        /// Every multiget answers 400, whatever it names.
        multiget_always_400: bool,
        /// A GET of this card answers 500.
        broken: Option<&'static str>,
    }

    /// A scripted address book: cards by path, and what it does to requests.
    struct Server {
        cards: BTreeMap<String, String>,
        quirks: Quirks,
        log: Mutex<Vec<(String, String)>>,
    }

    const OWN_NO_SLASH: &str = "/1/carddavhome/card";

    impl Server {
        fn answer(&self, seen: &Seen) -> Result<super::super::client::HopReply, DavError> {
            self.log
                .lock()
                .unwrap()
                .push((seen.method.to_string(), seen.path()));
            let path = seen.path();
            Ok(match seen.method {
                "GET" => {
                    if path == OWN_NO_SLASH && self.quirks.rejects_its_own_href {
                        reply(400, &[], "")
                    } else if self.quirks.broken.is_some_and(|b| path.ends_with(b)) {
                        reply(500, &[], "")
                    } else if let Some(card) = self.cards.get(&path) {
                        reply(200, &[("ETag", "\"g\"")], card)
                    } else {
                        reply(404, &[], "")
                    }
                }
                "REPORT" => {
                    let body = seen.body.clone().unwrap_or_default();
                    assert_eq!(seen.header("depth"), Some("0"), "a multiget is Depth 0");
                    let names_book = body.contains(&format!("<D:href>{OWN_NO_SLASH}</D:href>"));
                    if self.quirks.multiget_always_400
                        || (names_book && self.quirks.rejects_its_own_href)
                    {
                        return Ok(reply(400, &[], ""));
                    }
                    let mut out = String::from(
                        "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\">",
                    );
                    for href in body.split("<D:href>").skip(1) {
                        let href = href.split("</D:href>").next().unwrap();
                        match self.cards.get(href) {
                            Some(card) => out.push_str(&format!(
                                "<D:response><D:href>{href}</D:href><D:propstat><D:prop>\
                                 <D:getetag>\"m\"</D:getetag><C:address-data>{card}</C:address-data>\
                                 </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                            )),
                            None => out.push_str(&format!(
                                "<D:response><D:href>{href}</D:href>\
                                 <D:status>HTTP/1.1 404 Not Found</D:status></D:response>"
                            )),
                        }
                    }
                    out.push_str("</D:multistatus>");
                    reply(207, &[], &out)
                }
                other => panic!("unexpected {other}"),
            })
        }
    }

    fn server(names: &[&str], quirks: Quirks) -> (Arc<Server>, Client<ScriptedHops>) {
        let cards = names
            .iter()
            .map(|n| (format!("/1/carddavhome/card/{n}.vcf"), card(n)))
            .collect();
        let server = Arc::new(Server {
            cards,
            quirks,
            log: Mutex::default(),
        });
        let handler = server.clone();
        (
            server,
            client(ScriptedHops::new(move |seen| handler.answer(seen))),
        )
    }

    fn paths(names: &[&str]) -> Vec<String> {
        names
            .iter()
            .map(|n| format!("/1/carddavhome/card/{n}.vcf"))
            .collect()
    }

    #[test]
    fn a_listing_is_cut_down_to_the_cards_directly_in_the_book() {
        let listed: Vec<String> = [
            // The book itself, with and without its closing slash, and by its full URL.
            "/1/carddavhome/card/",
            OWN_NO_SLASH,
            "https://p12-contacts.icloud.com:443/1/carddavhome/card",
            // Cards.
            "/1/carddavhome/card/a.vcf",
            "/1/carddavhome/card/b%40example.org.vcf",
            // Not directly inside, not a card, outside the book, off the hosts, empty.
            "/1/carddavhome/card/sub/c.vcf",
            "/1/carddavhome/card/folder/",
            "/1/carddavhome/other.vcf",
            "/2/carddavhome/card/x.vcf",
            "https://example.org/1/carddavhome/card/z.vcf",
            "",
            // A repeat, in the other `%40` form.
            "/1/carddavhome/card/a.vcf",
            "/1/carddavhome/card/b@example.org.vcf",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(
            items_in(&book(), &listed),
            vec![
                "/1/carddavhome/card/a.vcf".to_string(),
                "/1/carddavhome/card/b%40example.org.vcf".to_string()
            ]
        );
    }

    #[tokio::test]
    async fn an_address_book_that_lists_itself_is_read_without_it() {
        let (server, client) = server(
            &["a", "b"],
            Quirks {
                rejects_its_own_href: true,
                ..Quirks::default()
            },
        );
        let mut listed = paths(&["a", "b"]);
        listed.insert(1, OWN_NO_SLASH.to_string());
        listed.push("/1/carddavhome/card/".to_string());
        let items = read_items(&client, &book(), &listed).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 2);
        assert!(items.gone.is_empty());
        // One multiget and nothing else: the book was never named, so there was nothing to fall back from.
        let log = server.log.lock().unwrap();
        assert_eq!(log.len(), 1, "{log:?}");
        assert_eq!(log[0].0, "REPORT");
        assert_eq!(items.read[0].etag.as_deref(), Some("\"m\""));
        assert!(
            items.read[0].data.starts_with("BEGIN:VCARD\n"),
            "XML's own line ends"
        );
    }

    #[tokio::test]
    async fn a_multiget_that_fails_as_a_whole_is_read_card_by_card() {
        let (server, client) = server(
            &["a", "b", "c"],
            Quirks {
                multiget_always_400: true,
                ..Quirks::default()
            },
        );
        let listed = paths(&["a", "b", "c"]);
        let items = read_items(&client, &book(), &listed).await.unwrap();
        assert!(items.complete());
        let mut got: Vec<&str> = items.read.iter().map(|i| i.path.as_str()).collect();
        got.sort_unstable();
        assert_eq!(got, listed.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(items.read[0].etag.as_deref(), Some("\"g\""));
        let methods: Vec<String> = server
            .log
            .lock()
            .unwrap()
            .iter()
            .map(|l| l.0.clone())
            .collect();
        assert_eq!(methods, ["REPORT", "GET", "GET", "GET"]);
    }

    #[tokio::test]
    async fn what_a_multiget_leaves_out_is_read_one_by_one_and_a_404_is_gone() {
        // `gone` is listed but the book no longer has it.
        let (server, client) = server(&["a", "b"], Quirks::default());
        let mut listed = paths(&["a", "b"]);
        listed.push("/1/carddavhome/card/gone.vcf".to_string());
        let items = read_items(&client, &book(), &listed).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 2);
        // The multiget answered 404 for it inside its 207, which settles it: no GET follows.
        assert_eq!(items.gone, vec!["/1/carddavhome/card/gone.vcf".to_string()]);
        assert_eq!(server.log.lock().unwrap().len(), 1);

        // A multiget that simply omits one: that one is read by GET, and its 404 means gone.
        let omit = client_omitting("/1/carddavhome/card/b.vcf");
        let items = read_items(&omit.1, &book(), &paths(&["a", "b"]))
            .await
            .unwrap();
        assert_eq!(items.read.len(), 1);
        assert_eq!(items.gone, vec!["/1/carddavhome/card/b.vcf".to_string()]);
        let methods: Vec<String> = omit.0.lock().unwrap().iter().map(|l| l.0.clone()).collect();
        assert_eq!(methods, ["REPORT", "GET"]);
    }

    /// (method, path) of each request a scripted book saw.
    type RequestLog = Arc<Mutex<Vec<(String, String)>>>;

    /// A book that answers a multiget without one card and then 404s a GET of it.
    fn client_omitting(omitted: &'static str) -> (RequestLog, Client<ScriptedHops>) {
        let log: RequestLog = Arc::default();
        let seen_log = log.clone();
        let c = client(ScriptedHops::new(move |seen| {
            seen_log
                .lock()
                .unwrap()
                .push((seen.method.to_string(), seen.path()));
            Ok(match seen.method {
                "REPORT" => reply(
                    207,
                    &[],
                    &format!(
                        "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\">\
                         <D:response><D:href>/1/carddavhome/card/a.vcf</D:href><D:propstat><D:prop>\
                         <C:address-data>{}</C:address-data></D:prop>\
                         <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>\
                         </D:multistatus>",
                        card("a")
                    ),
                ),
                _ if seen.path() == omitted => reply(404, &[], ""),
                other => panic!("unexpected {other}"),
            })
        }));
        (log, c)
    }

    #[tokio::test]
    async fn a_card_that_fails_to_read_leaves_the_call_incomplete() {
        let (_, client) = server(
            &["a", "b"],
            Quirks {
                multiget_always_400: true,
                broken: Some("b.vcf"),
                ..Quirks::default()
            },
        );
        let items = read_items(&client, &book(), &paths(&["a", "b"]))
            .await
            .unwrap();
        assert!(!items.complete());
        assert_eq!(items.read.len(), 1);
        assert_eq!(items.failed, vec!["/1/carddavhome/card/b.vcf".to_string()]);
        assert!(items.gone.is_empty());
    }

    #[tokio::test]
    async fn batches_are_fifty_and_every_listed_path_lands_in_one_list() {
        let names: Vec<String> = (0..120).map(|i| format!("c{i:03}")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        let (server, client) = server(&refs, Quirks::default());
        let items = read_items(&client, &book(), &paths(&refs)).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 120);
        assert_eq!(
            items.read.len() + items.gone.len() + items.failed.len(),
            120
        );
        let reports = server
            .log
            .lock()
            .unwrap()
            .iter()
            .filter(|l| l.0 == "REPORT")
            .count();
        assert_eq!(reports, 3, "50 + 50 + 20");
    }

    #[tokio::test]
    async fn a_card_named_by_an_address_is_found_in_either_form() {
        // Listed as `%40`, served only as `@`.
        let served = "/1/carddavhome/card/sam@example.org.vcf";
        let c = client(ScriptedHops::new(move |seen| {
            Ok(match (seen.method, seen.path().as_str()) {
                ("REPORT", _) => reply(400, &[], ""),
                ("GET", p) if p == served => reply(200, &[], &card("sam")),
                _ => reply(404, &[], ""),
            })
        }));
        let listed = vec!["/1/carddavhome/card/sam%40example.org.vcf".to_string()];
        let items = read_items(&c, &book(), &listed).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 1);
        assert_eq!(items.read[0].path, listed[0]);
        // And gone only when both forms say 404.
        let none = client(ScriptedHops::new(|seen| {
            Ok(if seen.method == "REPORT" {
                reply(400, &[], "")
            } else {
                reply(404, &[], "")
            })
        }));
        let items = read_items(&none, &book(), &listed).await.unwrap();
        assert_eq!(items.gone, listed);
        let gets = none
            .transport()
            .seen()
            .iter()
            .filter(|s| s.method == "GET")
            .count();
        assert_eq!(gets, 2);
    }

    /// A multiget that answers 404 inside its 207 for a path with a `%40` doesn't settle it: the card is
    /// read by GET in both forms before it is called gone.
    #[tokio::test]
    async fn a_multiget_404_for_an_address_path_is_tried_by_get_in_both_forms() {
        let listed = vec!["/1/carddavhome/card/sam%40example.org.vcf".to_string()];
        let served = "/1/carddavhome/card/sam@example.org.vcf";
        let not_found = format!(
            "<D:multistatus xmlns:D=\"DAV:\"><D:response><D:href>{}</D:href>\
             <D:status>HTTP/1.1 404 Not Found</D:status></D:response></D:multistatus>",
            listed[0]
        );
        let answers = not_found.clone();
        let c = client(ScriptedHops::new(move |seen| {
            Ok(match (seen.method, seen.path().as_str()) {
                ("REPORT", _) => reply(207, &[], &answers),
                ("GET", p) if p == served => reply(200, &[], &card("sam")),
                _ => reply(404, &[], ""),
            })
        }));
        let items = read_items(&c, &book(), &listed).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 1);
        assert_eq!(items.read[0].path, listed[0]);
        assert!(items.gone.is_empty());
        let gets: Vec<String> = c
            .transport()
            .seen()
            .iter()
            .filter(|s| s.method == "GET")
            .map(|s| s.path())
            .collect();
        assert_eq!(gets, [listed[0].clone(), served.to_string()]);
        // Both forms 404: gone.
        let none = client(ScriptedHops::new(move |seen| {
            Ok(if seen.method == "REPORT" {
                reply(207, &[], &not_found)
            } else {
                reply(404, &[], "")
            })
        }));
        let items = read_items(&none, &book(), &listed).await.unwrap();
        assert_eq!(items.gone, listed);
        assert!(items.read.is_empty() && items.failed.is_empty());
    }

    #[tokio::test]
    async fn what_ends_a_pass_ends_the_call() {
        for (status, want) in [(401, DavError::SignedOut), (429, DavError::Busy(None))] {
            let c = client(ScriptedHops::new(move |_| Ok(reply(status, &[], ""))));
            assert_eq!(
                read_items(&c, &book(), &paths(&["a"])).await.err(),
                Some(want)
            );
        }
        let offline = client(ScriptedHops::new(|_| Err(DavError::Offline)));
        assert_eq!(
            read_items(&offline, &book(), &paths(&["a"])).await.err(),
            Some(DavError::Offline)
        );
        // An unreadable 207 is a failure of that multiget, not of the pass.
        let junk = client(ScriptedHops::new(|seen| {
            Ok(if seen.method == "REPORT" {
                reply(207, &[], "<not-a-multistatus/>")
            } else {
                reply(200, &[], &card("a"))
            })
        }));
        let items = read_items(&junk, &book(), &paths(&["a"])).await.unwrap();
        assert!(items.complete());
        assert_eq!(items.read.len(), 1);
    }

    /// A 503 to one card's GET is that card's; more than a few are Apple asking PM to wait, and so is
    /// one to a multiget.
    #[tokio::test]
    async fn a_503_to_a_card_is_the_cards_until_there_are_more_than_a_few() {
        let names: Vec<String> = (0..FEW + 1).map(|i| format!("c{i:02}")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        // `busy` cards answer 503 (or 504); the rest are read.
        let book_with = |busy: usize, multiget: u16| {
            client(ScriptedHops::new(move |seen| {
                let path = seen.path();
                Ok(match seen.method {
                    "REPORT" => reply(multiget, &[("Retry-After", "20")], ""),
                    _ if (0..busy).any(|i| path.ends_with(&format!("/c{i:02}.vcf"))) => {
                        reply(503 + u16::from(path.ends_with("/c00.vcf")), &[], "")
                    }
                    _ => reply(200, &[], &card("any")),
                })
            }))
        };
        let items = read_items(&book_with(FEW, 400), &book(), &paths(&refs))
            .await
            .unwrap();
        assert_eq!(
            (items.busy, items.failed.len(), items.read.len()),
            (FEW, FEW, 1)
        );
        let too_many = read_items(&book_with(FEW + 1, 400), &book(), &paths(&refs)).await;
        assert_eq!(too_many.err(), Some(DavError::Busy(None)));
        let c = book_with(0, 503);
        assert_eq!(
            read_items(&c, &book(), &paths(&refs)).await.err(),
            Some(DavError::Busy(Some(std::time::Duration::from_secs(20))))
        );
        assert_eq!(c.transport().seen().len(), 1);
    }

    /// An event file that never answers, by GET or in a multiget naming it, is that file's trouble
    /// while there are only a few; more are the connection's, and so is a card's.
    #[tokio::test]
    async fn a_silent_event_file_is_its_own_trouble_until_there_are_more_than_a_few() {
        let names: Vec<String> = (0..SILENT_FEW + 2).map(|i| format!("e{i}")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        // The first `silent` files never answer, nor does a multiget with one; the rest are read.
        let calendar_with = |silent: usize| {
            client(ScriptedHops::new(move |seen| {
                let asked = seen.path() + seen.body.as_deref().unwrap_or_default();
                if (0..silent).any(|i| asked.contains(&format!("/e{i}.vcf"))) {
                    return Err(DavError::Offline);
                }
                Ok(if seen.method == "REPORT" {
                    reply(400, &[], "")
                } else {
                    reply(200, &[], &card("any"))
                })
            }))
        };
        let read = read_objects(&calendar_with(SILENT_FEW), &book(), &paths(&refs))
            .await
            .unwrap();
        assert_eq!((read.failed.len(), read.read.len()), (SILENT_FEW, 2));
        assert_eq!(read.busy, 0);
        let gone = read_objects(&calendar_with(SILENT_FEW + 1), &book(), &paths(&refs)).await;
        assert_eq!(gone.err(), Some(DavError::Offline));
        // With no connection at all, the multigets alone say so.
        let many: Vec<String> = (0..BATCH * 10).map(|i| format!("m{i}")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        let offline = client(ScriptedHops::new(|_| Err(DavError::Offline)));
        let none = read_objects(&offline, &book(), &paths(&many)).await;
        assert_eq!(none.err(), Some(DavError::Offline));
        assert_eq!(offline.transport().seen().len(), SILENT_FEW + 1);
        let card = read_items(&calendar_with(1), &book(), &paths(&refs)).await;
        assert_eq!(card.err(), Some(DavError::Offline));
    }

    #[tokio::test]
    async fn nothing_listed_sends_nothing() {
        let c = client(ScriptedHops::new(|_| panic!("no request is needed")));
        let items = read_items(&c, &book(), &[OWN_NO_SLASH.to_string()])
            .await
            .unwrap();
        assert!(items.complete() && items.read.is_empty() && items.gone.is_empty());
        assert!(c.transport().seen().is_empty());
    }
}
