// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Finding an Apple ID's address books: the principal, then the address-book home, then the books in
//! it (RFC 6764 / RFC 6352 section 7.1.1, as iCloud serves them). Linking runs this before anything
//! is saved, so a wrong password stores nothing, and the sync starts from what it returns.
//!
//! The home is named on a host of its own (`pNN-contacts.icloud.com`); a book's URL is resolved on it,
//! and only hosts [`href::credentials_allowed`] approves are followed.
//! Calendars are found the same way from `caldav.icloud.com` ([`calendar_home`]); the principal
//! there also names the addresses that are you on a guest list.

use reqwest::Url;

use super::client::{Client, DavError, Depth, Read, Transport};
use super::{href, xml};

/// Where iCloud Contacts discovery starts.
pub const CONTACTS_ROOT: &str = "https://contacts.icloud.com/";

/// Where iCloud Calendar discovery starts.
pub const CALENDAR_ROOT: &str = "https://caldav.icloud.com/";

/// An account's calendar home and its own addresses.
pub struct CalendarHome {
    /// On the host that serves it (`pNN-caldav.icloud.com`).
    pub url: Url,
    /// The `mailto:` addresses of `calendar-user-address-set`, lowercased, without the scheme.
    pub addresses: Vec<String>,
}

/// Find the account's calendar home, signing in on the way.
pub async fn calendar_home<T: Transport>(client: &Client<T>) -> Result<CalendarHome, DavError> {
    let root = Url::parse(CALENDAR_ROOT).map_err(|_| DavError::Unreadable)?;
    let (found, at) = propfind(client, &root, Depth::Zero, &xml::principal_request()).await?;
    let principal = found
        .responses
        .into_iter()
        .find_map(|r| r.props.current_user_principal)
        .and_then(|h| href::resolve(&at, &h))
        .ok_or(DavError::Unreadable)?;
    let (found, at) = propfind(
        client,
        &principal,
        Depth::Zero,
        &xml::calendar_home_request(),
    )
    .await?;
    let mut home = None;
    let mut addresses = Vec::new();
    for r in found.responses {
        home = home.or(r.props.calendar_home_set);
        addresses.extend(r.props.user_addresses.iter().filter_map(|a| {
            let a = a.trim();
            a.get(..7)
                .filter(|scheme| scheme.eq_ignore_ascii_case("mailto:"))
                .map(|_| a[7..].to_lowercase())
        }));
    }
    let url = home
        .and_then(|h| href::resolve(&at, &h))
        .ok_or(DavError::Unreadable)?;
    Ok(CalendarHome { url, addresses })
}

/// One PROPFIND whose 207 is the answer; any other status is an error PM can only name by number.
/// Returns the URL that answered (after any redirect) beside it: the reply's relative hrefs are
/// that URL's, not the one asked.
pub(crate) async fn propfind<T: Transport>(
    client: &Client<T>,
    url: &Url,
    depth: Depth,
    body: &str,
) -> Result<(xml::Multistatus, Url), DavError> {
    let answer = client.read(Read::Propfind(depth), url, Some(body)).await?;
    if !answer.is_multistatus() {
        return Err(DavError::Status(answer.status));
    }
    let ms = xml::parse_multistatus(&answer.body).map_err(|_| DavError::Unreadable)?;
    Ok((ms, answer.url))
}

/// Find the account's address books on iCloud (iCloud has one), as their addresses on the host that
/// serves them, signing in on the way: a 401 is [`DavError::SignedOut`]. Linking only needs this to
/// succeed; the cards pass reads the books it finds.
pub async fn contacts<T: Transport>(client: &Client<T>) -> Result<Vec<Url>, DavError> {
    let root = Url::parse(CONTACTS_ROOT).map_err(|_| DavError::Unreadable)?;
    let (found, at) = propfind(client, &root, Depth::Zero, &xml::principal_request()).await?;
    let principal = found
        .responses
        .into_iter()
        .find_map(|r| r.props.current_user_principal)
        .and_then(|h| href::resolve(&at, &h))
        .ok_or(DavError::Unreadable)?;
    let (found, at) = propfind(client, &principal, Depth::Zero, &xml::home_set_request()).await?;
    let home = found
        .responses
        .into_iter()
        .find_map(|r| r.props.addressbook_home_set)
        .and_then(|h| href::resolve(&at, &h))
        .ok_or(DavError::Unreadable)?;
    let (found, at) = propfind(client, &home, Depth::One, &xml::books_request()).await?;
    let books: Vec<Url> = found
        .responses
        .into_iter()
        .filter(|r| r.props.is_address_book)
        .filter_map(|r| href::resolve(&at, &r.href))
        .collect();
    if books.is_empty() {
        return Err(DavError::Unreadable);
    }
    Ok(books)
}

#[cfg(test)]
mod tests {
    use super::super::client::fake::{client, reply, ScriptedHops, Seen};
    use super::*;

    const PRINCIPAL: &str = r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/</D:href>
        <D:propstat><D:prop><D:current-user-principal><D:href>/1234567/principal/</D:href>
        </D:current-user-principal></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
        </D:response></D:multistatus>"#;
    const HOME: &str = r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
        <D:response><D:href>/1234567/principal/</D:href><D:propstat><D:prop><C:addressbook-home-set>
        <D:href>https://p12-contacts.icloud.com:443/1234567/carddavhome/</D:href>
        </C:addressbook-home-set></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
        </D:response></D:multistatus>"#;
    const BOOKS: &str = r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
        <D:response><D:href>/1234567/carddavhome/</D:href><D:propstat><D:prop>
        <D:resourcetype><D:collection/></D:resourcetype></D:prop>
        <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
        <D:response><D:href>/1234567/carddavhome/card/</D:href><D:propstat><D:prop>
        <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
        <D:displayname>Contacts</D:displayname></D:prop>
        <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#;

    /// The three steps, each answered by its own host the way iCloud does.
    fn icloud(seen: &Seen) -> Result<super::super::client::HopReply, DavError> {
        Ok(match (seen.url.as_str(), seen.header("depth")) {
            ("https://contacts.icloud.com/", Some("0")) => reply(207, &[], PRINCIPAL),
            ("https://contacts.icloud.com/1234567/principal/", Some("0")) => reply(207, &[], HOME),
            ("https://p12-contacts.icloud.com/1234567/carddavhome/", Some("1")) => {
                reply(207, &[], BOOKS)
            }
            other => panic!("unexpected {other:?}"),
        })
    }

    #[tokio::test]
    async fn the_books_are_found_through_the_principal_and_the_home() {
        let c = client(ScriptedHops::new(icloud));
        let books = contacts(&c).await.unwrap();
        assert_eq!(books.len(), 1);
        assert_eq!(
            books[0].as_str(),
            "https://p12-contacts.icloud.com/1234567/carddavhome/card/"
        );
        let seen = c.transport().seen();
        assert_eq!(seen.len(), 3);
        assert!(seen.iter().all(|s| s.method == "PROPFIND" && s.credentials));
    }

    /// A step that was redirected to another iCloud host: its relative hrefs are that host's, so the
    /// next step goes there and not to the host first asked.
    #[tokio::test]
    async fn a_relative_href_after_a_redirect_resolves_on_the_host_that_answered() {
        let relative_home = HOME.replace("https://p12-contacts.icloud.com:443", "");
        let c = client(ScriptedHops::new(move |seen| {
            Ok(match (seen.url.as_str(), seen.header("depth")) {
                ("https://contacts.icloud.com/", Some("0")) => reply(207, &[], PRINCIPAL),
                ("https://contacts.icloud.com/1234567/principal/", Some("0")) => reply(
                    307,
                    &[(
                        "Location",
                        "https://p12-contacts.icloud.com/1234567/principal/",
                    )],
                    "",
                ),
                ("https://p12-contacts.icloud.com/1234567/principal/", Some("0")) => {
                    reply(207, &[], &relative_home)
                }
                ("https://p12-contacts.icloud.com/1234567/carddavhome/", Some("1")) => {
                    reply(207, &[], BOOKS)
                }
                other => panic!("unexpected {other:?}"),
            })
        }));
        let books = contacts(&c).await.unwrap();
        assert_eq!(
            books[0].as_str(),
            "https://p12-contacts.icloud.com/1234567/carddavhome/card/"
        );
    }

    #[tokio::test]
    async fn a_refused_password_is_signed_out_and_other_statuses_are_named_by_number() {
        let c = client(ScriptedHops::new(|_| Ok(reply(401, &[], "words"))));
        assert_eq!(contacts(&c).await.err(), Some(DavError::SignedOut));
        let c = client(ScriptedHops::new(|_| Ok(reply(403, &[], "words"))));
        assert_eq!(contacts(&c).await.err(), Some(DavError::Status(403)));
        let c = client(ScriptedHops::new(|_| Err(DavError::Offline)));
        assert_eq!(contacts(&c).await.err(), Some(DavError::Offline));
    }

    #[tokio::test]
    async fn a_home_on_another_host_is_never_followed() {
        let hostile = HOME.replace("p12-contacts.icloud.com:443", "example.org");
        let c = client(ScriptedHops::new(move |seen| {
            Ok(if seen.path() == "/" {
                reply(207, &[], PRINCIPAL)
            } else {
                reply(207, &[], &hostile)
            })
        }));
        assert_eq!(contacts(&c).await.err(), Some(DavError::Unreadable));
        assert_eq!(c.transport().seen().len(), 2, "no request went to it");
    }

    #[tokio::test]
    async fn an_account_with_no_address_book_or_an_unreadable_answer_is_unreadable() {
        let no_books = BOOKS.replace("<C:addressbook/>", "");
        let c = client(ScriptedHops::new(move |seen| {
            Ok(match seen.url.as_str() {
                "https://contacts.icloud.com/" => reply(207, &[], PRINCIPAL),
                "https://contacts.icloud.com/1234567/principal/" => reply(207, &[], HOME),
                _ => reply(207, &[], &no_books),
            })
        }));
        assert_eq!(contacts(&c).await.err(), Some(DavError::Unreadable));
        let c = client(ScriptedHops::new(|_| Ok(reply(207, &[], "<html/>"))));
        assert_eq!(contacts(&c).await.err(), Some(DavError::Unreadable));
    }
}
