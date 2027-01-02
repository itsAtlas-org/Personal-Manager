// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A scripted iCloud calendar server for tests: discovery, the calendar list, sync-collection with a
//! change log, calendar-multiget, GET, and PUT, DELETE and MOVE under their conditions, with iCloud's quirks
//! (a calendar lists itself among its own items) and the ways a server can let PM down, as knobs.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use chrono::{Duration, Utc};
use reqwest::Url;

use crate::dav::client::fake::{client, reply, ScriptedHops, Seen};
use crate::dav::client::{Client, DavError, HopReply};

const HOST: &str = "https://p07-caldav.icloud.com";
/// Where the calendars are once they [`Knobs::moved`]: another host, the paths as they were.
const NEW_HOST: &str = "https://p09-caldav.icloud.com";
pub const HOME: &str = "/1234/calendars/";
/// In place of a status: no answer at all.
pub const SILENT: u16 = 0;

#[derive(Default)]
pub struct Cal {
    pub name: String,
    pub components: Vec<&'static str>,
    /// Name → (version, text).
    pub objects: BTreeMap<String, (u64, String)>,
    /// (sequence, name) of every change, deletions included.
    changes: Vec<(u64, String)>,
    /// As iCloud writes one; empty for the usual.
    pub colour: String,
}

/// What the next change meets instead of a plain answer.
#[derive(Clone, Copy)]
pub enum Fault {
    /// Made, and then this status, or no answer when [`SILENT`].
    MadeThen(u16),
    /// This status, or no answer, and nothing done.
    Refuse(u16),
}

#[derive(Default)]
pub struct Knobs {
    /// For the next changes, in order.
    pub faults: VecDeque<Fault>,
    /// Calendars the user may only read.
    pub read_only: Vec<&'static str>,
    /// A change that was made isn't told its new version, as when a server changed the file.
    pub untold_versions: bool,

    /// The next token is refused.
    pub refuse_token: bool,
    /// A change list carries at most this many entries and says it was cut short.
    pub page: Option<usize>,
    /// Objects a multiget leaves out, and the status a GET of each answers. A multiget naming a
    /// [`SILENT`] one gets no answer either.
    pub broken: BTreeMap<String, u16>,
    /// Every request answers this status.
    pub down: Option<u16>,
    /// The calendar list answers this status; the calendars themselves are well.
    pub no_home: Option<u16>,
    /// Calendars that answer every request with a status.
    pub failing: BTreeMap<String, u16>,
    /// Every multiget after this many answers 503.
    pub multigets: Option<usize>,
    /// Every sync-collection answers this status: no change list is to be had.
    pub no_lists: Option<u16>,
    /// A change list names nothing at all, not even the calendar, and has a token.
    pub empty_lists: bool,
    /// The calendars are served from [`NEW_HOST`] now, and the old host answers this status.
    pub moved: Option<u16>,
    /// One more address that is you.
    pub alias: Option<&'static str>,
    /// An object is given with its version written without quotes.
    pub bare_versions: bool,
    /// A calendar's new colour is answered like one that was taken, and isn't.
    pub keeps_colours: bool,
}

#[derive(Default)]
pub struct State {
    pub calendars: BTreeMap<String, Cal>,
    pub knobs: Knobs,
    seq: u64,
    /// The method and path of every request, and the body of each REPORT.
    pub log: Vec<(String, String, String)>,
}

#[derive(Default, Clone)]
pub struct Server {
    pub state: Arc<Mutex<State>>,
}

/// An event file as iCloud keeps one: a `VCALENDAR` around the given `VEVENT` blocks.
pub fn file(events: &[String]) -> String {
    format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//Test//EN\r\n{}END:VCALENDAR\r\n",
        events.concat()
    )
}

/// One `VEVENT`: `start` is a UTC time or a date, `extra` further whole lines.
pub fn vevent(uid: &str, summary: &str, start: &str, extra: &[&str]) -> String {
    let start = if start.len() == 8 {
        format!("DTSTART;VALUE=DATE:{start}")
    } else {
        format!("DTSTART:{start}")
    };
    let extra: String = extra.iter().map(|l| format!("{l}\r\n")).collect();
    format!("BEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{summary}\r\n{start}\r\n{extra}END:VEVENT\r\n")
}

/// A UTC time `days` from now, as iCalendar writes it.
pub fn at(days: i64) -> String {
    (Utc::now() + Duration::days(days))
        .format("%Y%m%dT100000Z")
        .to_string()
}

/// An event file with one event, `days` from now.
pub fn event(uid: &str, summary: &str, days: i64) -> String {
    file(&[vevent(uid, summary, &at(days), &[])])
}

fn status_only(status: u16) -> Result<HopReply, DavError> {
    match status {
        SILENT => Err(DavError::Offline),
        status => Ok(reply(status, &[], "")),
    }
}

impl State {
    /// What a listing says of one calendar.
    fn listed(&self, id: &str) -> String {
        let cal = &self.calendars[id];
        let comps: String = cal
            .components
            .iter()
            .map(|c| format!("<C:comp name=\"{c}\"/>"))
            .collect();
        let at = cal.changes.last().map_or(0, |(seq, _)| *seq);
        let colour = match cal.colour.as_str() {
            "" => "#FF2968FF",
            colour => colour,
        };
        let write = match self.knobs.read_only.contains(&id) {
            true => "",
            false => "<D:privilege><D:write/></D:privilege>",
        };
        response(
            &format!("{HOME}{id}/"),
            &format!(
                "<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>\
                 <D:displayname>{}</D:displayname>\
                 <D:sync-token>t{at}</D:sync-token><CS:getctag>c{at}</CS:getctag>\
                 <C:supported-calendar-component-set>{comps}\
                 </C:supported-calendar-component-set>\
                 <A:calendar-color>{colour}</A:calendar-color>\
                 <D:current-user-privilege-set><D:privilege><D:read/></D:privilege>{write}\
                 </D:current-user-privilege-set>",
                cal.name,
            ),
        )
    }

    /// PROPPATCH: a calendar's colour, the one thing of it PM changes.
    fn recolour(&mut self, calendar: &str, body: &str) -> Result<HopReply, DavError> {
        let fault = self.knobs.faults.pop_front();
        if let Some(Fault::Refuse(status)) = fault {
            return status_only(status);
        }
        let (_, rest) = body.split_once("<A:calendar-color").expect("a colour");
        let (_, rest) = rest.split_once('>').unwrap();
        let (colour, rest) = rest.split_once('<').unwrap();
        assert_eq!(
            rest,
            "/A:calendar-color></D:prop></D:set></D:propertyupdate>"
        );
        if !self.knobs.keeps_colours {
            self.calendars.get_mut(calendar).expect("a calendar").colour = colour.to_string();
        }
        if let Some(Fault::MadeThen(status)) = fault {
            return status_only(status);
        }
        Ok(multistatus(&response(
            &format!("{HOME}{calendar}/"),
            "<A:calendar-color/>",
        )))
    }

    fn set(&mut self, seq: u64, calendar: &str, name: &str, text: Option<&str>) {
        let cal = self.calendars.get_mut(calendar).expect("a calendar");
        match text {
            Some(text) => cal
                .objects
                .insert(name.to_string(), (seq, text.to_string())),
            None => cal.objects.remove(name),
        };
        cal.changes.push((seq, name.to_string()));
    }

    /// A PUT or DELETE of `name`, as iCloud answers one: only under its condition.
    fn change(&mut self, seen: &Seen, calendar: &str, name: &str) -> Result<HopReply, DavError> {
        let fault = self.knobs.faults.pop_front();
        if let Some(Fault::Refuse(status)) = fault {
            return status_only(status);
        }
        if self.knobs.read_only.contains(&calendar) {
            return status_only(403);
        }
        let held = self.calendars[calendar].objects.get(name).map(|o| o.0);
        let fits = match (seen.header("if-match"), seen.header("if-none-match")) {
            (Some(tag), None) => held.is_some_and(|v| tag == format!("\"{v}\"")),
            (None, Some("*")) => held.is_none(),
            other => panic!("a change under {other:?}"),
        };
        if !fits {
            return status_only(412);
        }
        self.seq += 1;
        let (seq, delete) = (self.seq, seen.method == "DELETE");
        self.set(
            seq,
            calendar,
            name,
            seen.body.as_deref().filter(|_| !delete),
        );
        if let Some(Fault::MadeThen(status)) = fault {
            return status_only(status);
        }
        let tag = format!("\"{seq}\"");
        let told = [("ETag", tag.as_str())];
        let headers = if delete || self.knobs.untold_versions {
            &[][..]
        } else {
            &told[..]
        };
        Ok(reply(if held.is_some() { 204 } else { 201 }, headers, ""))
    }
}

/// A MOVE of one file, as RFC 4918 says it: this version of it, and never over another.
fn take(s: &mut State, seen: &Seen, calendar: &str, name: &str) -> Result<HopReply, DavError> {
    let fault = s.knobs.faults.pop_front();
    if let Some(Fault::Refuse(status)) = fault {
        return status_only(status);
    }
    assert_eq!(seen.header("overwrite"), Some("F"));
    let to = seen.header("destination").expect("a place to go");
    let to = Url::parse(to).expect("a whole address");
    let to = to.path().strip_prefix(HOME).expect("the same home");
    let (to, as_name) = to.split_once('/').expect("a file");
    let (to, as_name) = (to.to_string(), as_name.to_string());
    if s.knobs
        .read_only
        .iter()
        .any(|id| *id == to || *id == calendar)
    {
        return status_only(403);
    }
    let held = s.calendars[calendar].objects.get(name).cloned();
    let Some((version, text)) = held else {
        return status_only(404);
    };
    let this = seen.header("if-match") == Some(format!("\"{version}\"").as_str());
    let free = s
        .calendars
        .get(&to)
        .map(|cal| !cal.objects.contains_key(&as_name));
    match (this, free) {
        (_, None) => return status_only(409),
        (true, Some(true)) => {}
        _ => return status_only(412),
    }
    s.seq += 2;
    let seq = s.seq;
    s.set(seq - 1, calendar, name, None);
    s.set(seq, &to, &as_name, Some(&text));
    if let Some(Fault::MadeThen(status)) = fault {
        return status_only(status);
    }
    Ok(reply(201, &[], ""))
}

impl Server {
    /// A server with one event calendar, "Home", and a list of reminders.
    pub fn usual() -> Server {
        let server = Server::default();
        server.add_calendar("home", "Home", &["VEVENT"]);
        server.add_calendar("todo", "Reminders", &["VTODO"]);
        server
    }

    pub fn add_calendar(&self, id: &str, name: &str, components: &[&'static str]) {
        self.state.lock().unwrap().calendars.insert(
            id.to_string(),
            Cal {
                name: name.to_string(),
                components: components.to_vec(),
                ..Cal::default()
            },
        );
    }

    pub fn put(&self, calendar: &str, name: &str, text: &str) {
        let mut s = self.state.lock().unwrap();
        s.seq += 1;
        let seq = s.seq;
        s.set(seq, calendar, name, Some(text));
    }

    pub fn delete(&self, calendar: &str, name: &str) {
        let mut s = self.state.lock().unwrap();
        s.seq += 1;
        let seq = s.seq;
        s.set(seq, calendar, name, None);
    }

    /// The file `name` as it is now.
    pub fn text(&self, calendar: &str, name: &str) -> Option<String> {
        let s = self.state.lock().unwrap();
        let (_, text) = s.calendars[calendar].objects.get(name)?;
        Some(text.clone())
    }

    pub fn knob(&self, f: impl FnOnce(&mut Knobs)) {
        f(&mut self.state.lock().unwrap().knobs);
    }

    /// The requests since the last call: (method, path, body).
    pub fn take_log(&self) -> Vec<(String, String, String)> {
        std::mem::take(&mut self.state.lock().unwrap().log)
    }

    pub fn client(&self) -> Client<ScriptedHops> {
        let server = self.clone();
        client(ScriptedHops::new(move |seen| server.answer(seen)))
    }

    fn answer(&self, seen: &Seen) -> Result<HopReply, DavError> {
        let path = seen.path();
        let moved = {
            let mut s = self.state.lock().unwrap();
            let body = seen.body.clone().unwrap_or_default();
            s.log.push((seen.method.to_string(), path.clone(), body));
            if let Some(status) = s.knobs.down {
                return status_only(status);
            }
            s.knobs.moved
        };
        match moved {
            Some(old) if seen.url.starts_with(HOST) => status_only(old),
            _ => self.answer_at(seen, path),
        }
    }

    fn answer_at(&self, seen: &Seen, path: String) -> Result<HopReply, DavError> {
        let mut s = self.state.lock().unwrap();
        let body = seen.body.clone().unwrap_or_default();
        let alias = s
            .knobs
            .alias
            .map_or_else(String::new, |a| format!("<D:href>mailto:{a}</D:href>"));
        Ok(match (seen.method, path.as_str()) {
            ("PROPFIND", "/") => multistatus(&response(
                "/",
                "<D:current-user-principal><D:href>/1234/principal/</D:href>\
                 </D:current-user-principal>",
            )),
            ("PROPFIND", "/1234/principal/") => multistatus(&response(
                "/1234/principal/",
                &format!(
                    "<C:calendar-home-set><D:href>{}:443{HOME}</D:href></C:calendar-home-set>\
                     <C:calendar-user-address-set>\
                     <D:href>mailto:Alias@Example.org</D:href>{alias}\
                     <D:href>/1234/principal/</D:href></C:calendar-user-address-set>",
                    s.knobs.moved.map_or(HOST, |_| NEW_HOST)
                ),
            )),
            ("PROPFIND", HOME) => {
                if let Some(status) = s.knobs.no_home {
                    return status_only(status);
                }
                let mut out = response(HOME, "<D:resourcetype><D:collection/></D:resourcetype>");
                for id in s.calendars.keys() {
                    out.push_str(&s.listed(id));
                }
                out.push_str(&response(
                    &format!("{HOME}inbox/"),
                    "<D:resourcetype><D:collection/><C:schedule-inbox/></D:resourcetype>",
                ));
                multistatus(&out)
            }
            (method, _) => {
                let refuse = s.knobs.refuse_token;
                let page = s.knobs.page;
                let broken = s.knobs.broken.clone();
                let (no_lists, empty_lists) = (s.knobs.no_lists, s.knobs.empty_lists);
                let quote = if s.knobs.bare_versions { "" } else { "\"" };
                let rest = path.strip_prefix(HOME).unwrap_or_default();
                let (id, name) = rest.split_once('/').unwrap_or((rest, ""));
                if let Some(status) = s.knobs.failing.get(id) {
                    return status_only(*status);
                }
                if matches!(method, "PUT" | "DELETE") {
                    let (id, name) = (id.to_string(), name.to_string());
                    return s.change(seen, &id, &name);
                }
                if method == "PROPFIND" && body.contains("calendar-color") {
                    return Ok(multistatus(&s.listed(id)));
                }
                if method == "PROPPATCH" {
                    assert!(name.is_empty(), "only a calendar has a colour");
                    let id = id.to_string();
                    return s.recolour(&id, &body);
                }
                if method == "MOVE" {
                    let (id, name) = (id.to_string(), name.to_string());
                    return take(&mut s, seen, &id, &name);
                }
                if body.contains("calendar-multiget") {
                    match &mut s.knobs.multigets {
                        Some(0) => return status_only(503),
                        Some(left) => *left -= 1,
                        None => {}
                    }
                }
                let Some(cal) = s.calendars.get(id) else {
                    return Ok(reply(404, &[], ""));
                };
                match method {
                    "GET" => match cal.objects.get(name) {
                        Some(_) if broken.contains_key(name) => return status_only(broken[name]),
                        Some((v, text)) => {
                            reply(200, &[("ETag", &format!("{quote}{v}{quote}"))], text)
                        }
                        None => reply(404, &[], ""),
                    },
                    "PROPFIND" => {
                        let mut out = response(&path, "<D:getetag>\"self\"</D:getetag>");
                        for (name, (v, _)) in &cal.objects {
                            out.push_str(&response(
                                &format!("{path}{name}"),
                                &format!("<D:getetag>\"{v}\"</D:getetag>"),
                            ));
                        }
                        multistatus(&out)
                    }
                    "REPORT" if body.contains("sync-collection") => {
                        if let Some(status) = no_lists {
                            return status_only(status);
                        }
                        if empty_lists {
                            return Ok(multistatus("<D:sync-token>t99</D:sync-token>"));
                        }
                        let token = body
                            .split("<D:sync-token>")
                            .nth(1)
                            .and_then(|t| t.split("</D:sync-token>").next())
                            .unwrap_or_default();
                        if !token.is_empty() && refuse {
                            s.knobs.refuse_token = false;
                            return Ok(reply(
                                403,
                                &[],
                                "<D:error xmlns:D=\"DAV:\"><D:valid-sync-token/></D:error>",
                            ));
                        }
                        let since: u64 = token.trim_start_matches('t').parse().unwrap_or(0);
                        // Each name once, at its latest change, oldest first.
                        let mut latest: BTreeMap<&String, u64> = BTreeMap::new();
                        for (seq, name) in &cal.changes {
                            if *seq > since {
                                latest.insert(name, *seq);
                            }
                        }
                        // A list from nothing names only what is there.
                        latest.retain(|name, _| since > 0 || cal.objects.contains_key(*name));
                        let mut changed: Vec<(u64, &String)> =
                            latest.into_iter().map(|(n, s)| (s, n)).collect();
                        changed.sort_unstable();
                        let cut = page.is_some_and(|p| changed.len() > p);
                        changed.truncate(page.unwrap_or(usize::MAX));
                        let end = if cut {
                            changed.last().map_or(since, |(seq, _)| *seq)
                        } else {
                            cal.changes.last().map_or(0, |(seq, _)| *seq)
                        };
                        // iCloud lists the calendar among its own items.
                        let mut out = response(&path, "<D:getetag>\"self\"</D:getetag>");
                        for (_, name) in changed {
                            out.push_str(&match cal.objects.get(name) {
                                Some((v, _)) => response(
                                    &format!("{path}{name}"),
                                    &format!("<D:getetag>\"{v}\"</D:getetag>"),
                                ),
                                None => not_found(&format!("{path}{name}")),
                            });
                        }
                        if cut {
                            out.push_str(&format!(
                                "<D:response><D:href>{path}</D:href>\
                                 <D:status>HTTP/1.1 507 Insufficient Storage</D:status></D:response>"
                            ));
                        }
                        out.push_str(&format!("<D:sync-token>t{end}</D:sync-token>"));
                        multistatus(&out)
                    }
                    "REPORT" => {
                        assert!(body.contains("calendar-multiget"), "{body}");
                        assert_eq!(
                            seen.header("depth"),
                            None,
                            "no Depth on a calendar-multiget"
                        );
                        let mut out = String::new();
                        for href in body.split("<D:href>").skip(1) {
                            let href = href.split("</D:href>").next().unwrap_or_default();
                            let name = href.rsplit('/').next().unwrap_or_default();
                            match cal.objects.get(name) {
                                Some(_) if broken.get(name) == Some(&SILENT) => {
                                    return status_only(SILENT);
                                }
                                Some(_) if broken.contains_key(name) => {}
                                Some((v, text)) => out.push_str(&response(
                                    href,
                                    &format!(
                                        "<D:getetag>{quote}{v}{quote}</D:getetag>\
                                         <C:calendar-data>{}</C:calendar-data>",
                                        crate::dav::xml::escape(text).replace('\r', "&#13;")
                                    ),
                                )),
                                None => out.push_str(&not_found(href)),
                            }
                        }
                        multistatus(&out)
                    }
                    other => panic!("unexpected {other}"),
                }
            }
        })
    }
}

fn not_found(href: &str) -> String {
    format!(
        "<D:response><D:href>{href}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>"
    )
}

fn response(href: &str, props: &str) -> String {
    format!(
        "<D:response><D:href>{href}</D:href><D:propstat><D:prop>{props}</D:prop>\
         <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
    )
}

fn multistatus(inner: &str) -> HopReply {
    reply(
        207,
        &[],
        &format!(
            "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:caldav\" \
             xmlns:CS=\"http://calendarserver.org/ns/\" xmlns:A=\"http://apple.com/ns/ical/\">\
             {inner}</D:multistatus>"
        ),
    )
}
