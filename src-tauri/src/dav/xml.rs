// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The XML of WebDAV, CardDAV and CalDAV: the request bodies PM sends and the multistatus it reads.
//!
//! Requests are written by hand and every value put into one is escaped ([`escape`]). A reply is
//! read with `quick-xml`'s namespace-aware reader, so a server's choice of prefix (`D:`, `d:`, a
//! default namespace) never matters. The reader refuses what a hostile or broken server could use to
//! make PM do work: a DOCTYPE, an entity PM doesn't know (there is no expansion at all), nesting past
//! [`MAX_DEPTH`], more than [`MAX_ELEMENTS`] elements.
//!
//! What a reply holds are contact values (names, numbers), so none of these types derives `Debug`,
//! and no error from here says anything about the text it was reading.

use std::fmt::Write as _;

use quick_xml::events::Event;
use quick_xml::name::ResolveResult;
use quick_xml::reader::NsReader;
use quick_xml::XmlVersion;

const DAV: &str = "DAV:";
const CARDDAV: &str = "urn:ietf:params:xml:ns:carddav";
const CALDAV: &str = "urn:ietf:params:xml:ns:caldav";
/// calendarserver.org's `getctag`, a calendar's version.
const CALSERVER: &str = "http://calendarserver.org/ns/";
/// Apple's own `calendar-color`.
const APPLE_ICAL: &str = "http://apple.com/ns/ical/";

/// The deepest nesting PM reads. A multistatus is five or six deep; a vCard is text, not elements.
pub const MAX_DEPTH: usize = 32;
/// The most elements PM reads from one reply: a listing of tens of thousands of cards is a few
/// elements each, so this is well past anything real.
pub const MAX_ELEMENTS: usize = 500_000;

/// Why a reply couldn't be read. A fixed word, never the text that was being read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XmlError {
    /// Not XML PM can read: not UTF-8, ill-formed, a DOCTYPE or an entity it doesn't resolve.
    Malformed,
    /// Past [`MAX_DEPTH`] or [`MAX_ELEMENTS`].
    TooBig,
    /// XML, but not a multistatus.
    NotMultistatus,
}

// --- request bodies ---------------------------------------------------------------------------------------

/// `text` as element content or an attribute value.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Control characters other than tab, newline and carriage return are not XML at all.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

const PROLOG: &str = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n";

fn propfind(props: &str) -> String {
    format!(
        "{PROLOG}<D:propfind xmlns:D=\"DAV:\" xmlns:C=\"{CARDDAV}\"><D:prop>{props}</D:prop></D:propfind>"
    )
}

/// PROPFIND for the account's own principal (on the service's root).
pub fn principal_request() -> String {
    propfind("<D:current-user-principal/>")
}

/// PROPFIND for where the account's address books live (on the principal).
pub fn home_set_request() -> String {
    propfind("<C:addressbook-home-set/>")
}

/// PROPFIND, Depth 1, for the address books in the home: which entries are books, and their names.
pub fn books_request() -> String {
    propfind("<D:resourcetype/><D:displayname/>")
}

/// PROPFIND, Depth 1, for every item's version in a book: a listing with no card in it. The cards pass
/// asks it when iCloud won't give a change list at all.
pub fn versions_request() -> String {
    propfind("<D:getetag/><D:resourcetype/>")
}

/// The sync-collection REPORT (RFC 6578) for one book: what changed since `token`, or everything
/// when there is none yet. Only versions come back, never a card.
pub fn sync_request(token: Option<&str>) -> String {
    format!(
        "{PROLOG}<D:sync-collection xmlns:D=\"DAV:\"><D:sync-token>{}</D:sync-token>\
         <D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>",
        escape(token.unwrap_or_default())
    )
}

/// The addressbook-multiget REPORT for `paths`: each card's version and its text.
pub fn multiget_request(paths: &[String]) -> String {
    let mut out = format!(
        "{PROLOG}<C:addressbook-multiget xmlns:D=\"DAV:\" xmlns:C=\"{CARDDAV}\">\
         <D:prop><D:getetag/><C:address-data/></D:prop>"
    );
    for path in paths {
        let _ = write!(out, "<D:href>{}</D:href>", escape(path));
    }
    out.push_str("</C:addressbook-multiget>");
    out
}

/// PROPFIND on the principal for where the calendars live, and the addresses that are you on a
/// guest list.
pub fn calendar_home_request() -> String {
    format!(
        "{PROLOG}<D:propfind xmlns:D=\"DAV:\" xmlns:C=\"{CALDAV}\"><D:prop>\
         <C:calendar-home-set/><C:calendar-user-address-set/></D:prop></D:propfind>"
    )
}

/// PROPFIND, Depth 1, on the calendar home: which entries are calendars, what they hold, their names,
/// colours and versions. The change check asks the same one and reads only the versions.
pub fn calendars_request() -> String {
    format!(
        "{PROLOG}<D:propfind xmlns:D=\"DAV:\" xmlns:C=\"{CALDAV}\" xmlns:CS=\"{CALSERVER}\" \
         xmlns:A=\"{APPLE_ICAL}\"><D:prop><D:resourcetype/><D:displayname/><D:sync-token/>\
         <D:current-user-privilege-set/><CS:getctag/><C:supported-calendar-component-set/>\
         <A:calendar-color/></D:prop></D:propfind>"
    )
}

/// PROPPATCH on a calendar: another colour, `#rrggbb`, which Apple keeps with its opacity.
pub fn colour_request(colour: &str) -> String {
    format!(
        "{PROLOG}<D:propertyupdate xmlns:D=\"DAV:\" xmlns:A=\"{APPLE_ICAL}\"><D:set><D:prop>\
         <A:calendar-color symbolic-color=\"custom\">{}FF</A:calendar-color></D:prop></D:set>\
         </D:propertyupdate>",
        escape(&colour.to_uppercase())
    )
}

/// The calendar-multiget REPORT for `paths`: each object's version and its text.
pub fn calendar_multiget_request(paths: &[String]) -> String {
    let mut out = format!(
        "{PROLOG}<C:calendar-multiget xmlns:D=\"DAV:\" xmlns:C=\"{CALDAV}\">\
         <D:prop><D:getetag/><C:calendar-data/></D:prop>"
    );
    for path in paths {
        let _ = write!(out, "<D:href>{}</D:href>", escape(path));
    }
    out.push_str("</C:calendar-multiget>");
    out
}

// --- the multistatus --------------------------------------------------------------------------------------

/// What a `prop` held, for the properties PM asks about. Holds card text, so no `Debug`.
#[derive(Default, Clone)]
pub struct Props {
    pub etag: Option<String>,
    pub display_name: Option<String>,
    /// The entry is an address book (its `resourcetype` says so).
    pub is_address_book: bool,
    /// The card, as the server sent it.
    pub address_data: Option<String>,
    pub current_user_principal: Option<String>,
    pub addressbook_home_set: Option<String>,
    /// A `sync-token` asked for as a property of a book or a calendar.
    pub sync_token: Option<String>,
    /// The entry says what it is (a `resourcetype` the server found).
    pub has_resource_type: bool,
    /// The entry is a calendar.
    pub is_calendar: bool,
    /// What a calendar holds (`VEVENT`, `VTODO`), upper-cased; empty when the server didn't say.
    pub components: Vec<String>,
    pub calendar_home_set: Option<String>,
    /// The addresses that are you (`mailto:…` among other forms).
    pub user_addresses: Vec<String>,
    /// Whether the account may change what the entry holds; `None` when the server didn't say.
    pub may_write: Option<bool>,
    pub ctag: Option<String>,
    pub color: Option<String>,
    /// The calendar object, as the server sent it.
    pub calendar_data: Option<String>,
}

/// One `response`: an entry's href, a status of its own (404 for an entry removed since a sync
/// token) and the properties the server found.
#[derive(Clone)]
pub struct Response {
    pub href: String,
    /// The response's own status, when it has one, as the number (`HTTP/1.1 404 Not Found` is 404).
    pub status: Option<u16>,
    /// The properties of the `propstat`s that succeeded; those that failed are left out.
    pub props: Props,
}

/// A parsed multistatus.
pub struct Multistatus {
    pub responses: Vec<Response>,
    /// The `sync-token` of a sync-collection reply: where the next one starts.
    pub sync_token: Option<String>,
}

/// The elements PM tells apart; everything else is `Other`, and its text is never kept.
#[derive(Clone, Copy, PartialEq, Eq)]
enum El {
    Multistatus,
    Response,
    Href,
    Status,
    Propstat,
    Prop,
    SyncToken,
    Etag,
    DisplayName,
    ResourceType,
    AddressBook,
    Principal,
    HomeSet,
    AddressData,
    Calendar,
    CalendarHomeSet,
    UserAddressSet,
    PrivilegeSet,
    Privilege,
    /// A privilege that lets an entry's items be changed: `write` itself, or `all`.
    MayWrite,
    ComponentSet,
    Component,
    Ctag,
    Color,
    CalendarData,
    Other,
}

fn classify(ns: &ResolveResult<'_>, local: &str) -> El {
    let ResolveResult::Bound(ns) = ns else {
        return El::Other;
    };
    match (ns.0, local) {
        (DAV, "multistatus") => El::Multistatus,
        (DAV, "response") => El::Response,
        (DAV, "href") => El::Href,
        (DAV, "status") => El::Status,
        (DAV, "propstat") => El::Propstat,
        (DAV, "prop") => El::Prop,
        (DAV, "sync-token") => El::SyncToken,
        (DAV, "getetag") => El::Etag,
        (DAV, "displayname") => El::DisplayName,
        (DAV, "resourcetype") => El::ResourceType,
        (DAV, "current-user-principal") => El::Principal,
        (DAV, "current-user-privilege-set") => El::PrivilegeSet,
        (DAV, "privilege") => El::Privilege,
        (DAV, "write" | "all") => El::MayWrite,
        (CARDDAV, "addressbook") => El::AddressBook,
        (CARDDAV, "addressbook-home-set") => El::HomeSet,
        (CARDDAV, "address-data") => El::AddressData,
        (CALDAV, "calendar") => El::Calendar,
        (CALDAV, "calendar-home-set") => El::CalendarHomeSet,
        (CALDAV, "calendar-user-address-set") => El::UserAddressSet,
        (CALDAV, "supported-calendar-component-set") => El::ComponentSet,
        (CALDAV, "comp") => El::Component,
        (CALSERVER, "getctag") => El::Ctag,
        (APPLE_ICAL, "calendar-color") => El::Color,
        (CALDAV, "calendar-data") => El::CalendarData,
        _ => El::Other,
    }
}

/// Whether the text inside an element is kept.
fn keeps_text(el: El) -> bool {
    matches!(
        el,
        El::Href
            | El::Status
            | El::SyncToken
            | El::Etag
            | El::DisplayName
            | El::AddressData
            | El::Ctag
            | El::Color
            | El::CalendarData
    )
}

/// `HTTP/1.1 404 Not Found` as 404.
fn status_number(line: &str) -> Option<u16> {
    line.split_whitespace().nth(1)?.parse().ok()
}

fn succeeded(status: Option<u16>) -> bool {
    status.is_none_or(|s| (200..300).contains(&s))
}

/// Read a multistatus (a 207 body). Namespaces are resolved, so the prefixes the server chose don't
/// matter; unknown elements are skipped.
pub fn parse_multistatus(body: &[u8]) -> Result<Multistatus, XmlError> {
    let text = std::str::from_utf8(body).map_err(|_| XmlError::Malformed)?;
    let mut reader = NsReader::from_str(text);
    {
        let config = reader.config_mut();
        config.expand_empty_elements = true;
        config.trim_text(false);
    }
    let mut stack: Vec<El> = Vec::new();
    let mut elements = 0usize;
    let mut saw_root = false;
    // The text of the element on top, when it keeps its text.
    let mut buf = String::new();

    let mut out = Multistatus {
        responses: Vec::new(),
        sync_token: None,
    };
    let mut hrefs: Vec<String> = Vec::new();
    let mut response_status: Option<u16> = None;
    let mut response_props = Props::default();
    let mut propstat_status: Option<u16> = None;
    let mut propstat_props = Props::default();

    loop {
        let (ns, event) = reader
            .read_resolved_event()
            .map_err(|_| XmlError::Malformed)?;
        match event {
            Event::Start(start) => {
                elements += 1;
                if elements > MAX_ELEMENTS || stack.len() >= MAX_DEPTH {
                    return Err(XmlError::TooBig);
                }
                let local = start.local_name();
                let el = classify(&ns, local.into_inner());
                if stack.is_empty() {
                    if el != El::Multistatus {
                        return Err(XmlError::NotMultistatus);
                    }
                    saw_root = true;
                }
                // An entry in a book's `resourcetype` says what the entry is.
                if el == El::AddressBook && stack.last() == Some(&El::ResourceType) {
                    propstat_props.is_address_book = true;
                }
                if el == El::Calendar && stack.last() == Some(&El::ResourceType) {
                    propstat_props.is_calendar = true;
                }
                if el == El::ResourceType {
                    propstat_props.has_resource_type = true;
                }
                if el == El::PrivilegeSet {
                    propstat_props.may_write = Some(false);
                }
                if el == El::MayWrite && stack.ends_with(&[El::PrivilegeSet, El::Privilege]) {
                    propstat_props.may_write = Some(true);
                }
                // `<C:comp name="VEVENT"/>`: the component is in an attribute, not in text.
                if el == El::Component && stack.last() == Some(&El::ComponentSet) {
                    for attribute in start.attributes().flatten() {
                        if attribute.key.local_name().into_inner() == "name" {
                            propstat_props
                                .components
                                .push(attribute.value.to_ascii_uppercase());
                        }
                    }
                }
                match el {
                    El::Response => {
                        hrefs.clear();
                        response_status = None;
                        response_props = Props::default();
                    }
                    El::Propstat => {
                        propstat_status = None;
                        propstat_props = Props::default();
                    }
                    _ => {}
                }
                if keeps_text(el) {
                    buf.clear();
                }
                stack.push(el);
            }
            Event::End(_) => {
                let Some(el) = stack.pop() else {
                    return Err(XmlError::Malformed);
                };
                let parent = stack.last().copied();
                let value = || buf.trim().to_string();
                match (el, parent) {
                    (El::Href, Some(El::Response)) => hrefs.push(value()),
                    (El::Href, Some(El::Principal)) => {
                        propstat_props.current_user_principal = Some(value());
                    }
                    (El::Href, Some(El::HomeSet)) => {
                        propstat_props.addressbook_home_set = Some(value());
                    }
                    (El::Href, Some(El::CalendarHomeSet)) => {
                        propstat_props.calendar_home_set = Some(value());
                    }
                    (El::Href, Some(El::UserAddressSet)) => {
                        propstat_props.user_addresses.push(value());
                    }
                    (El::Ctag, Some(El::Prop)) => propstat_props.ctag = Some(value()),
                    (El::Color, Some(El::Prop)) => propstat_props.color = Some(value()),
                    (El::CalendarData, Some(El::Prop)) => {
                        propstat_props.calendar_data = Some(std::mem::take(&mut buf));
                    }
                    (El::Status, Some(El::Response)) => response_status = status_number(&buf),
                    (El::Status, Some(El::Propstat)) => propstat_status = status_number(&buf),
                    (El::SyncToken, Some(El::Multistatus)) => out.sync_token = Some(value()),
                    (El::SyncToken, Some(El::Prop)) => {
                        propstat_props.sync_token = Some(value());
                    }
                    (El::Etag, Some(El::Prop)) => propstat_props.etag = Some(value()),
                    (El::DisplayName, Some(El::Prop)) => {
                        propstat_props.display_name = Some(value());
                    }
                    // A card's text is kept exactly as sent: no trimming.
                    (El::AddressData, Some(El::Prop)) => {
                        propstat_props.address_data = Some(std::mem::take(&mut buf));
                    }
                    (El::Propstat, Some(El::Response)) => {
                        if succeeded(propstat_status) {
                            merge(&mut response_props, std::mem::take(&mut propstat_props));
                        }
                    }
                    (El::Response, Some(El::Multistatus)) => {
                        // Several hrefs in one response are RFC 4918's status form, which has no
                        // propstat: only the first is given the props, so a hostile reply can't have
                        // one large prop copied once per href.
                        let mut props = Some(std::mem::take(&mut response_props));
                        for href in hrefs.drain(..) {
                            out.responses.push(Response {
                                href,
                                status: response_status,
                                props: props.take().unwrap_or_default(),
                            });
                        }
                    }
                    _ => {}
                }
                if keeps_text(el) {
                    buf.clear();
                }
            }
            Event::Text(text) => {
                if stack.last().is_some_and(|el| keeps_text(*el)) {
                    buf.push_str(&text.xml_content(XmlVersion::Implicit1_0));
                }
            }
            Event::CData(data) => {
                if stack.last().is_some_and(|el| keeps_text(*el)) {
                    buf.push_str(&data.xml_content(XmlVersion::Implicit1_0));
                }
            }
            Event::GeneralRef(reference) => {
                if stack.last().is_some_and(|el| keeps_text(*el)) {
                    if let Some(c) = reference
                        .resolve_char_ref()
                        .map_err(|_| XmlError::Malformed)?
                    {
                        buf.push(c);
                    } else if let Some(s) = quick_xml::escape::resolve_predefined_entity(&reference)
                    {
                        buf.push_str(s);
                    } else {
                        // An entity PM can't resolve: there are no DTDs here, so it is an attack or a bug.
                        return Err(XmlError::Malformed);
                    }
                }
            }
            // No DTD, ever: nothing that could define an entity or fetch anything.
            Event::DocType(_) => return Err(XmlError::Malformed),
            Event::Eof => break,
            Event::Empty(_) | Event::Comment(_) | Event::Decl(_) | Event::PI(_) => {}
        }
    }
    if !stack.is_empty() {
        return Err(XmlError::Malformed);
    }
    if !saw_root {
        return Err(XmlError::NotMultistatus);
    }
    Ok(out)
}

/// `into` takes every property `from` has and `into` doesn't.
fn merge(into: &mut Props, from: Props) {
    into.etag = into.etag.take().or(from.etag);
    into.display_name = into.display_name.take().or(from.display_name);
    into.is_address_book |= from.is_address_book;
    into.address_data = into.address_data.take().or(from.address_data);
    into.current_user_principal = into
        .current_user_principal
        .take()
        .or(from.current_user_principal);
    into.addressbook_home_set = into
        .addressbook_home_set
        .take()
        .or(from.addressbook_home_set);
    into.sync_token = into.sync_token.take().or(from.sync_token);
    into.has_resource_type |= from.has_resource_type;
    into.is_calendar |= from.is_calendar;
    if into.components.is_empty() {
        into.components = from.components;
    }
    into.calendar_home_set = into.calendar_home_set.take().or(from.calendar_home_set);
    if into.user_addresses.is_empty() {
        into.user_addresses = from.user_addresses;
    }
    into.may_write = into.may_write.or(from.may_write);
    into.ctag = into.ctag.take().or(from.ctag);
    into.color = into.color.take().or(from.color);
    into.calendar_data = into.calendar_data.take().or(from.calendar_data);
}

/// Whether an error reply (a `DAV:error`) names the precondition `name` in the DAV namespace: the way
/// a server says a sync token is no good (`valid-sync-token`, RFC 6578). Nothing of the body is kept,
/// only whether the element is there.
pub fn names_precondition(body: &[u8], name: &str) -> bool {
    let Ok(text) = std::str::from_utf8(body) else {
        return false;
    };
    let mut reader = NsReader::from_str(text);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut inside_error = false;
    let mut elements = 0usize;
    loop {
        let Ok((ns, event)) = reader.read_resolved_event() else {
            return false;
        };
        match event {
            Event::Start(start) => {
                elements += 1;
                depth += 1;
                if elements > 1000 || depth > MAX_DEPTH {
                    return false;
                }
                let local = start.local_name();
                let local = local.into_inner();
                let in_dav = matches!(&ns, ResolveResult::Bound(n) if n.0 == DAV);
                if in_dav && local == "error" && depth == 1 {
                    inside_error = true;
                } else if inside_error && in_dav && local == name {
                    return true;
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) | Event::Eof => return false,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_calendar_says_whether_it_may_be_changed() {
        let read = |set: &str| {
            let body = format!(
                "<D:multistatus xmlns:D=\"DAV:\"><D:response><D:href>/1/calendars/a/</D:href>\
                 <D:propstat><D:prop>{set}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>\
                 </D:response></D:multistatus>"
            );
            parse_multistatus(body.as_bytes()).unwrap().responses[0]
                .props
                .may_write
        };
        let set = |names: &[&str]| {
            let held: String = names
                .iter()
                .map(|n| format!("<D:privilege><D:{n}/></D:privilege>"))
                .collect();
            format!("<D:current-user-privilege-set>{held}</D:current-user-privilege-set>")
        };
        assert!(calendars_request().contains("<D:current-user-privilege-set/>"));
        assert_eq!(read(&set(&["read", "write"])), Some(true));
        assert_eq!(read(&set(&["all"])), Some(true));
        assert_eq!(read(&set(&["read"])), Some(false));
        assert_eq!(read(&set(&[])), Some(false));
        assert_eq!(read(""), None);
        // Only inside the calendar's own list of privileges.
        assert_eq!(read("<D:write/>"), None);
    }

    fn parse(body: &str) -> Multistatus {
        parse_multistatus(body.as_bytes()).unwrap_or_else(|_| panic!("a multistatus"))
    }

    #[test]
    fn requests_name_what_they_ask_for_and_escape_what_they_carry() {
        assert!(principal_request().contains("<D:current-user-principal/>"));
        assert!(home_set_request().contains("<C:addressbook-home-set/>"));
        assert!(books_request().contains("<D:resourcetype/>"));
        assert!(versions_request().contains("<D:getetag/>"));
        assert!(!versions_request().contains("address-data"));
        let sync = sync_request(Some("tok&<1>"));
        assert!(sync.contains("<D:sync-token>tok&amp;&lt;1&gt;</D:sync-token>"));
        assert!(sync.contains("<D:sync-level>1</D:sync-level>"));
        assert!(sync_request(None).contains("<D:sync-token></D:sync-token>"));
        let multiget = multiget_request(&["/1/a&b.vcf".to_string(), "/1/c.vcf".to_string()]);
        assert!(multiget.contains("<D:href>/1/a&amp;b.vcf</D:href><D:href>/1/c.vcf</D:href>"));
        assert!(multiget.contains("<C:address-data/>"));
        // Every body is well-formed XML its own reader accepts as a document.
        for body in [
            principal_request(),
            home_set_request(),
            books_request(),
            versions_request(),
            sync_request(None),
            multiget,
        ] {
            let mut reader = NsReader::from_str(&body);
            while !matches!(reader.read_event().unwrap(), Event::Eof) {}
        }
    }

    #[test]
    fn escaping_covers_the_five_and_drops_control_characters() {
        assert_eq!(escape("a&b<c>d\"e'f"), "a&amp;b&lt;c&gt;d&quot;e&apos;f");
        assert_eq!(escape("tab\tnl\ncr\r"), "tab\tnl\ncr\r");
        assert_eq!(escape("a\u{0}b\u{1b}c"), "abc");
    }

    #[test]
    fn a_listing_is_read_whatever_prefix_the_server_chose() {
        for (d, c) in [("D", "C"), ("d", "card"), ("x", "y")] {
            let body = format!(
                r#"<?xml version="1.0"?>
<{d}:multistatus xmlns:{d}="DAV:" xmlns:{c}="urn:ietf:params:xml:ns:carddav">
 <{d}:response><{d}:href>/1/card/a.vcf</{d}:href>
  <{d}:propstat><{d}:prop><{d}:getetag>"e1"</{d}:getetag></{d}:prop>
  <{d}:status>HTTP/1.1 200 OK</{d}:status></{d}:propstat></{d}:response>
 <{d}:response><{d}:href>/1/card/gone.vcf</{d}:href>
  <{d}:status>HTTP/1.1 404 Not Found</{d}:status></{d}:response>
 <{d}:sync-token>https://example.invalid/sync/42</{d}:sync-token>
</{d}:multistatus>"#
            );
            let ms = parse(&body);
            assert_eq!(
                ms.sync_token.as_deref(),
                Some("https://example.invalid/sync/42")
            );
            assert_eq!(ms.responses.len(), 2);
            assert_eq!(ms.responses[0].href, "/1/card/a.vcf");
            assert_eq!(ms.responses[0].status, None);
            assert_eq!(ms.responses[0].props.etag.as_deref(), Some("\"e1\""));
            assert_eq!(ms.responses[1].href, "/1/card/gone.vcf");
            assert_eq!(ms.responses[1].status, Some(404));
            assert!(ms.responses[1].props.etag.is_none());
        }
    }

    #[test]
    fn a_default_namespace_works_too() {
        let ms = parse(
            r#"<multistatus xmlns="DAV:"><response><href>/1/a.vcf</href>
               <propstat><prop><getetag>"x"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat>
               </response></multistatus>"#,
        );
        assert_eq!(ms.responses[0].props.etag.as_deref(), Some("\"x\""));
    }

    #[test]
    fn cards_come_back_exactly_as_sent_with_entities_and_cdata_resolved() {
        let ms = parse(
            "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\">\
             <D:response><D:href>/1/a.vcf</D:href><D:propstat><D:prop>\
             <D:getetag>\"e\"</D:getetag>\
             <C:address-data>BEGIN:VCARD\r\nFN:Sam &amp; Co &#233; &#x41;\r\nNOTE:<![CDATA[a<b]]>\r\nEND:VCARD\r\n</C:address-data>\
             </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>",
        );
        let data = ms.responses[0].props.address_data.as_deref().unwrap();
        // Line ends are normalised by XML itself; spacing and the rest are untouched.
        assert_eq!(
            data,
            "BEGIN:VCARD\nFN:Sam & Co \u{e9} A\nNOTE:a<b\nEND:VCARD\n"
        );
    }

    #[test]
    fn a_failed_propstat_is_left_out_and_a_good_one_kept() {
        let ms = parse(
            r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/1/a.vcf</D:href>
             <D:propstat><D:prop><D:getetag>"ok"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
             <D:propstat><D:prop><D:displayname>never</D:displayname></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>
             </D:response></D:multistatus>"#,
        );
        assert_eq!(ms.responses[0].props.etag.as_deref(), Some("\"ok\""));
        assert!(ms.responses[0].props.display_name.is_none());
    }

    #[test]
    fn discovery_answers_are_read() {
        let principal = parse(
            r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/</D:href><D:propstat><D:prop>
               <D:current-user-principal><D:href>/1234567/principal/</D:href></D:current-user-principal>
               </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#,
        );
        assert_eq!(
            principal.responses[0]
                .props
                .current_user_principal
                .as_deref(),
            Some("/1234567/principal/")
        );
        let home = parse(
            r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:response>
               <D:href>/1234567/principal/</D:href><D:propstat><D:prop><C:addressbook-home-set>
               <D:href>https://p12-contacts.icloud.com:443/1234567/carddavhome/</D:href></C:addressbook-home-set>
               </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#,
        );
        assert_eq!(
            home.responses[0].props.addressbook_home_set.as_deref(),
            Some("https://p12-contacts.icloud.com:443/1234567/carddavhome/")
        );
        let books = parse(
            r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
               <D:response><D:href>/1234567/carddavhome/</D:href><D:propstat><D:prop>
                <D:resourcetype><D:collection/></D:resourcetype></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
               <D:response><D:href>/1234567/carddavhome/card/</D:href><D:propstat><D:prop>
                <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
                <D:displayname>Contacts</D:displayname></D:prop>
                <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#,
        );
        assert!(!books.responses[0].props.is_address_book);
        assert!(books.responses[1].props.is_address_book);
        assert_eq!(
            books.responses[1].props.display_name.as_deref(),
            Some("Contacts")
        );
    }

    #[test]
    fn one_response_with_several_hrefs_is_one_entry_per_href() {
        let ms = parse(
            r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/1/a.vcf</D:href><D:href>/1/b.vcf</D:href>
               <D:status>HTTP/1.1 404 Not Found</D:status></D:response></D:multistatus>"#,
        );
        assert_eq!(ms.responses.len(), 2);
        assert!(ms.responses.iter().all(|r| r.status == Some(404)));
    }

    /// Several hrefs with a propstat isn't a shape RFC 4918 allows: the props go to the first href
    /// only, never copied once per href (a large prop times many hrefs would be unbounded memory).
    #[test]
    fn props_are_never_copied_to_a_second_href() {
        let ms = parse(
            r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:response>
               <D:href>/1/a.vcf</D:href><D:href>/1/b.vcf</D:href><D:href>/1/c.vcf</D:href>
               <D:propstat><D:prop><D:getetag>"big"</D:getetag><C:address-data>BEGIN:VCARD</C:address-data>
               </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#,
        );
        assert_eq!(ms.responses.len(), 3);
        assert_eq!(ms.responses[0].props.etag.as_deref(), Some("\"big\""));
        assert_eq!(
            ms.responses[0].props.address_data.as_deref(),
            Some("BEGIN:VCARD")
        );
        for r in &ms.responses[1..] {
            assert!(r.props.etag.is_none() && r.props.address_data.is_none());
        }
    }

    #[test]
    fn what_a_hostile_server_could_send_is_refused() {
        // A DOCTYPE, an entity nobody defined, a root that isn't a multistatus, a text that isn't UTF-8,
        // a tag left open.
        let cases: [(&[u8], XmlError); 6] = [
            (
                br#"<!DOCTYPE x [<!ENTITY a "b">]><D:multistatus xmlns:D="DAV:"/>"#,
                XmlError::Malformed,
            ),
            (
                br#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>&nope;</D:href></D:response></D:multistatus>"#,
                XmlError::Malformed,
            ),
            (br#"<html/>"#, XmlError::NotMultistatus),
            (b"<D:multistatus xmlns:D=\"DAV:\">\xff</D:multistatus>", XmlError::Malformed),
            (br#"<D:multistatus xmlns:D="DAV:"><D:response>"#, XmlError::Malformed),
            (b"", XmlError::NotMultistatus),
        ];
        for (body, want) in cases {
            assert_eq!(parse_multistatus(body).err(), Some(want), "{body:?}");
        }
    }

    #[test]
    fn nesting_and_size_are_capped() {
        let deep = format!(
            r#"<D:multistatus xmlns:D="DAV:">{}{}</D:multistatus>"#,
            "<x>".repeat(MAX_DEPTH + 1),
            "</x>".repeat(MAX_DEPTH + 1)
        );
        assert_eq!(
            parse_multistatus(deep.as_bytes()).err(),
            Some(XmlError::TooBig)
        );
        let ok = format!(
            r#"<D:multistatus xmlns:D="DAV:">{}{}</D:multistatus>"#,
            "<x>".repeat(MAX_DEPTH - 2),
            "</x>".repeat(MAX_DEPTH - 2)
        );
        assert!(parse_multistatus(ok.as_bytes()).is_ok());
        let wide = format!(
            r#"<D:multistatus xmlns:D="DAV:">{}</D:multistatus>"#,
            "<x/>".repeat(MAX_ELEMENTS + 1)
        );
        assert_eq!(
            parse_multistatus(wide.as_bytes()).err(),
            Some(XmlError::TooBig)
        );
    }

    #[test]
    fn an_error_names_a_precondition_only_in_the_dav_namespace() {
        let valid = br#"<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>"#;
        assert!(names_precondition(valid, "valid-sync-token"));
        assert!(names_precondition(
            br#"<error xmlns="DAV:"><valid-sync-token>text</valid-sync-token></error>"#,
            "valid-sync-token"
        ));
        assert!(!names_precondition(
            valid,
            "number-of-matches-within-limits"
        ));
        // Another namespace, another root, not XML, and a DOCTYPE all read as no.
        assert!(!names_precondition(
            br#"<D:error xmlns:D="urn:x"><D:valid-sync-token/></D:error>"#,
            "valid-sync-token"
        ));
        assert!(!names_precondition(
            br#"<html><valid-sync-token/></html>"#,
            "valid-sync-token"
        ));
        assert!(!names_precondition(b"nope", "valid-sync-token"));
        assert!(!names_precondition(
            br#"<!DOCTYPE e []><D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>"#,
            "valid-sync-token"
        ));
    }
}
