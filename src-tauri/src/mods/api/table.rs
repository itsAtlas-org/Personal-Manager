// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The dispatch table (Mods spec §1.5): one row for every method and every event the API has ever
//! had, with the permission it needs, its class, and when it was added, deprecated or removed. It
//! drives the dispatcher (an unknown or removed name is refused here, and the permission checked is
//! the row's) and the Developer tab (slice 6), and a test fails on a handler or event without a
//! row, or a row without a handler.
//!
//! A row is never deleted: a removed method keeps its row with `removed` set, so a mod built for an
//! older API gets [`super::Code::RemovedMethod`] rather than "unknown".
//!
//! `experimental` rows (D13) are outside the API freeze and may change in a minor: the four calls no
//! pilot uses yet (`ai.complete`, `net.fetch`, `secrets.set`, `notify`, PR B) land marked so, PR C3
//! adds three (`documents.search`, `calendar.agenda`, and the event `calendar.synced`), and API 1.2 the
//! map's four (`map.status`, `map.tile`, `ui.openMapData`, and the event `map.changed`), and API 1.3 the
//! four of the people on it (`people.places`, `people.done`, `ui.openPerson`, and the event
//! `people.changed`), API 1.4 the event that says which of their places to show (`map.showPlace`), and API
//! 1.5 the lines a mod has on Focus (`focus.panel.set`). API 1.6 adds the person's own pick of their
//! calendar's repeating events (`ui.pickCalendarEvents`, and the event `calendar.picked`), and the list a mod
//! keeps in their Google Calendar through PM (`calendar.sync.set`, `.get` and `.keep`,
//! `ui.openCalendarSync`, and the event `calendar.syncChanged`). API 1.9 adds the words the person speaks into
//! a mod's own text box (`voice.status`, `voice.start` and `voice.stop`, and the events `voice.heard` and
//! `voice.changed`). API 1.10 adds the answer that waited for its mod (`ai.kept`),
//! and API 1.14 who is related to whom in the address book (`people.relations`, `ui.openContact`, and the event
//! `people.relationsChanged`). API 1.18 adds how the person walked, slept and trained (`health.read` and the event
//! `health.changed`). API 1.21 adds that what a mod keeps was changed from another device (`storage.changed`), and API 1.22 the trips one mod of Atlas's leaves for
//! another (`trips.set` and `trips.read`). API 1.23 adds the things of a mod that PM's assistant may suggest to
//! change (`assistant.things.set` and the event `assistant.asked`), API 1.25 the person's
//! own places (`places.read`, `places.done` and the event `places.changed`), and API 1.26 the ones a mod offers for
//! them (`places.offer`).

use super::limits::Family;
use super::permissions::Class;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A frame calls it and gets an answer.
    Call,
    /// PM posts it to a frame that holds the permission (or to any session, without one).
    Event,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Row {
    pub name: &'static str,
    pub kind: Kind,
    /// The permission it needs; `None` for what any session has (a session's own lifecycle).
    pub permission: Option<&'static str>,
    /// The permission's class (`Local` for a session-only row). Held equal to the policy table's by
    /// a test, so the Developer tab can show it without a second lookup.
    pub class: Class,
    /// The API version (major, minor) it arrived in.
    pub added: (u16, u16),
    pub deprecated: Option<(u16, u16)>,
    pub removed: Option<(u16, u16)>,
    pub experimental: bool,
    /// The bucket and concurrency cap, beyond the generic ones, the dispatcher admits it under
    /// (`limits::Family`). `General` for everything that waits only on PM's own database.
    pub family: Family,
}

const fn call(name: &'static str, permission: &'static str, class: Class) -> Row {
    Row {
        name,
        kind: Kind::Call,
        permission: Some(permission),
        class,
        added: (1, 0),
        deprecated: None,
        removed: None,
        experimental: false,
        family: Family::General,
    }
}

/// One of the experimental calls (D13: outside the API freeze: PR B's `ai.complete`, `net.fetch`,
/// `secrets.set`, `notify`, and PR C3's `documents.search` and `calendar.agenda`): a call row marked
/// so, which the Developer tab and ERROR_CODES show as experimental. It needs a `family` because each
/// of them waits on something outside PM (or, for `secrets.set` and `notify`, on the person), and a
/// handler slice must say which limits it lives under rather than inherit "none" by default.
const fn experimental_call(
    name: &'static str,
    permission: &'static str,
    class: Class,
    family: Family,
) -> Row {
    Row {
        experimental: true,
        family,
        ..call(name, permission, class)
    }
}

/// A call row under a family of limits that is not experimental: one of PR C's (K2), whose call waits
/// on something outside the DB (a launcher, an embed) or writes the user's lists (the gifts). Like
/// [`experimental_call`], it must say which family it lives under.
const fn family_call(
    name: &'static str,
    permission: &'static str,
    class: Class,
    family: Family,
) -> Row {
    Row {
        family,
        ..call(name, permission, class)
    }
}

/// An event a frame needs `permission` to be told (or any session, with `None`: PM's word about the
/// session itself, which carries no data).
const fn event(name: &'static str, permission: Option<&'static str>, class: Class) -> Row {
    Row {
        name,
        kind: Kind::Event,
        permission,
        class,
        added: (1, 0),
        deprecated: None,
        removed: None,
        experimental: false,
        family: Family::General,
    }
}

/// An event row that is experimental (PR C3's `calendar.synced`): like [`experimental_call`], outside
/// the API freeze, and shown so by the Developer tab. An event is never admitted, so it has no family.
const fn experimental_event(
    name: &'static str,
    permission: Option<&'static str>,
    class: Class,
) -> Row {
    Row {
        experimental: true,
        ..event(name, permission, class)
    }
}

/// A row that came with a later API than the first (additive, so a minor of the same major).
const fn since(added: (u16, u16), row: Row) -> Row {
    Row { added, ..row }
}

/// Every row. PR B adds the experimental calls; PR C the Pinboard's calls and events, and PR C3 two
/// more experimental calls and an experimental event; API 1.2 the map's four, 1.3 its people's four and
/// 1.4 one event more, 1.5 `focus.panel.set`, 1.6 a call and an event for a pick from the calendar and
/// five rows for a list kept in one, 1.9 three calls and two events for spoken words, 1.10 `ai.kept`, 1.12
/// three calls for what one mod puts on the map of another, and 1.13 a call and an event for a pick of bookings
/// two calls and an event for one of documents, 1.14 two calls and an event for who is related to whom, and
/// 1.18 a call and an event for the person's health, and 1.23 a call and an event for a mod's things that the assistant
/// may suggest to change, all experimental.
pub const ROWS: &[Row] = &[
    // The spec's table gives `theme.get` to `storage` and `ui.tab` alike, and its events table
    // gives `theme.changed` to `storage`; the call takes the event's permission, so a mod that may
    // be told the theme changed may also ask for it.
    call("theme.get", "storage", Class::Local),
    // Where the frame stands: the mod's own tab or its own panel, which says nothing of the person.
    since((1, 20), call("ui.where", "storage", Class::Local)),
    call("storage.get", "storage", Class::Local),
    call("storage.set", "storage", Class::Local),
    // Per-document storage is `documents.meta`'s (spec §1.5's table), not `storage`'s: it is keyed to
    // the user's documents, and a mod that may not know they exist has no use for rows on them.
    call("storage.doc.get", "documents.meta", Class::Read),
    call("storage.doc.set", "documents.meta", Class::Read),
    call("storage.doc.list", "documents.meta", Class::Read),
    call("storage.doc.delete", "documents.meta", Class::Read),
    call("documents.list", "documents.meta", Class::Read),
    call("ui.openDocument", "documents.meta", Class::Read),
    // A vector can be inverted toward its text, so these have a permission of their own.
    call(
        "embeddings.documentVectors",
        "documents.vectors",
        Class::Read,
    ),
    call("embeddings.signature", "documents.vectors", Class::Read),
    // PR B's experimental calls (D13: outside the API freeze), each under its limits' family.
    // Asks a model PM routes, books its worst-case price against the mod's monthly cap first.
    experimental_call("ai.complete", "ai", Class::Money, Family::Ai),
    // The answer of an `ai.complete` whose frame closed first. Asks no model, so it is only counted
    // among the general calls: a page asks now and then while the answer is still being written.
    since(
        (1, 10),
        experimental_call("ai.kept", "ai", Class::Money, Family::General),
    ),
    // Fetches an https URL on a host the manifest lists, through PM's pinned, screened client; the
    // `internet` permission is egress class, so D3 judges it like any other egress call.
    experimental_call("net.fetch", "internet", Class::Egress, Family::Net),
    // Asks PM's page to show the key field for one of the mod's declared slots. `internet`, not a
    // permission of its own: a key is only ever for a host the mod may reach, and a mod without
    // `internet` has no slots.
    experimental_call("secrets.set", "internet", Class::Egress, Family::General),
    // An in-app notice strip with the mod's name, capped per day.
    experimental_call("notify", "notify", Class::Local, Family::General),
    // PR C's calls (K2): what the Pinboard uses. Every one is stable (API 1.0). A call that writes the
    // user's lists names a second read (`second_read::WRITE_RULES`); the ones that wait on something
    // outside the DB (a launcher, an embed) or add to the lists live under a family of limits.
    call("tasks.list", "tasks.read", Class::Read),
    family_call("tasks.add", "tasks.write", Class::Write, Family::Gifts),
    call("tasks.setStatus", "tasks.write", Class::Write),
    call("tasks.reorder", "tasks.write", Class::Write),
    family_call(
        "tasks.importChecklist",
        "tasks.write",
        Class::Write,
        Family::Gifts,
    ),
    // Milestones belong to projects, so reading them is `projects.read` (spec §1.5).
    call("milestones.list", "projects.read", Class::Read),
    family_call(
        "milestones.add",
        "milestones.write",
        Class::Write,
        Family::Gifts,
    ),
    call("milestones.update", "milestones.write", Class::Write),
    call("milestones.setStatus", "milestones.write", Class::Write),
    // A milestone the caller did not make goes through PM's own question first.
    call("milestones.delete", "milestones.write", Class::Write),
    call("projects.list", "projects.read", Class::Read),
    // Embeds, so the engine must be set up (MOD-5007); family `Embed`.
    family_call(
        "documents.saveNote",
        "documents.write",
        Class::Write,
        Family::Embed,
    ),
    call("documents.statusOf", "documents.meta", Class::Read),
    // PR C3's experimental `documents.search`: PM's own hybrid retrieval over the user's documents
    // (never chats or the archived), excerpts only. It embeds the query, so the engine must be set up
    // (MOD-5007) and it lives under the embed family's limits.
    experimental_call(
        "documents.search",
        "documents.text",
        Class::Read,
        Family::Embed,
    ),
    call("ui.openTaskEditor", "tasks.write", Class::Write),
    // A link in the person's browser: `links` is egress, so D3 judges it like `internet`.
    family_call("shell.openLink", "links", Class::Egress, Family::Links),
    // The caller's own calendar overlay, drawn by PM without running its code: `storage`, and the
    // handler requires the manifest to declare `contributions['calendar.overlay']`.
    call("calendar.overlay.set", "storage", Class::Local),
    // PR C3's experimental `calendar.agenda`: what is coming up (not ended, not declined, no quiet
    // calendar) as seven plain fields; it waits on PM's own database only.
    experimental_call(
        "calendar.agenda",
        "calendar.read",
        Class::Read,
        Family::General,
    ),
    // The map (#1269): what there is to draw from, one square of it, and PM's own "Map data" window.
    // `map.tile` names a square by three numbers and waits for a website, so it has limits of its own.
    since(
        (1, 2),
        experimental_call("map.status", "map.tiles", Class::Egress, Family::General),
    ),
    since(
        (1, 2),
        experimental_call("map.tile", "map.tiles", Class::Egress, Family::Map),
    ),
    since(
        (1, 2),
        experimental_call(
            "ui.openMapData",
            "map.tiles",
            Class::Egress,
            Family::General,
        ),
    ),
    // The people on it (#1269): names, addresses and where they are now, for a map of Atlas's own. What
    // may stand beside the permission is a short list, and the calls that opens are pinned below.
    since(
        (1, 3),
        experimental_call(
            "people.places",
            "people.places",
            Class::Read,
            Family::General,
        ),
    ),
    // The page shows nobody any more: it says so, and is told of nobody.
    since(
        (1, 3),
        experimental_call("people.done", "people.places", Class::Read, Family::General),
    ),
    since(
        (1, 3),
        experimental_call(
            "ui.openPerson",
            "people.places",
            Class::Read,
            Family::General,
        ),
    ),
    // PM shows its own list of a calendar's repeating events, and the mod is told of the ticked ones only.
    since(
        (1, 6),
        experimental_call(
            "ui.pickCalendarEvents",
            "calendar.pick",
            Class::Read,
            Family::General,
        ),
    ),
    // A list a mod leaves with PM, which keeps it in the person's Google Calendar once they said so.
    since(
        (1, 6),
        experimental_call(
            "calendar.sync.set",
            "calendar.sync",
            Class::Write,
            Family::General,
        ),
    ),
    since(
        (1, 6),
        experimental_call(
            "calendar.sync.get",
            "calendar.sync",
            Class::Write,
            Family::General,
        ),
    ),
    since(
        (1, 6),
        experimental_call(
            "calendar.sync.keep",
            "calendar.sync",
            Class::Write,
            Family::General,
        ),
    ),
    since(
        (1, 6),
        experimental_call(
            "ui.openCalendarSync",
            "calendar.sync",
            Class::Write,
            Family::General,
        ),
    ),
    // Words the person speaks into the mod's own text box. PM listens, the mod gets the text.
    since(
        (1, 9),
        experimental_call("voice.status", "voice.words", Class::Local, Family::General),
    ),
    since(
        (1, 9),
        experimental_call("voice.start", "voice.words", Class::Local, Family::General),
    ),
    since(
        (1, 9),
        experimental_call("voice.stop", "voice.words", Class::Local, Family::General),
    ),
    // What one mod of Atlas's leaves for the map of another: where the person was, and which way they flew.
    since(
        (1, 12),
        experimental_call("map.layer.set", "map.share", Class::Local, Family::General),
    ),
    since(
        (1, 12),
        experimental_call("map.layers", "map.layers", Class::Read, Family::General),
    ),
    // The page shows nobody and no layer any more, as `people.done`.
    since(
        (1, 12),
        experimental_call("map.layersDone", "map.layers", Class::Read, Family::General),
    ),
    // PM shows its own list of the flights, trains and stays it finds, and the mod is told of the ticked ones only.
    since(
        (1, 13),
        experimental_call(
            "ui.pickBookings",
            "bookings.pick",
            Class::Read,
            Family::General,
        ),
    ),
    // The same for documents, and PM's own reader on one that was ticked.
    since(
        (1, 13),
        experimental_call(
            "ui.pickDocuments",
            "documents.pick",
            Class::Read,
            Family::General,
        ),
    ),
    since(
        (1, 13),
        experimental_call(
            "ui.openPickedDocument",
            "documents.pick",
            Class::Read,
            Family::General,
        ),
    ),
    // Who is related to whom, for a map of Atlas's own. What may stand beside the permission is a short list, and
    // the calls that opens are pinned below.
    since(
        (1, 14),
        experimental_call(
            "people.relations",
            "people.relations",
            Class::Read,
            Family::General,
        ),
    ),
    // `ui.openPerson` for a mod that knows people by their relations and not by where they live.
    since(
        (1, 14),
        experimental_call(
            "ui.openContact",
            "people.relations",
            Class::Read,
            Family::General,
        ),
    ),
    // The system's own window for saving a picture the mod drew.
    since(
        (1, 15),
        experimental_call(
            "ui.savePicture",
            "pictures.save",
            Class::Local,
            Family::General,
        ),
    ),
    // The same for a file of the mod's own data.
    since(
        (1, 17),
        experimental_call("ui.saveFile", "files.save", Class::Local, Family::General),
    ),
    // How the person walked, slept and trained, for the Health tab. What may stand beside the permission is a short
    // list too.
    since(
        (1, 18),
        experimental_call("health.read", "health.read", Class::Read, Family::General),
    ),
    // One document of the person's choice, whose text the mod gets.
    since(
        (1, 20),
        experimental_call(
            "ui.pickDocumentText",
            "documents.words",
            Class::Read,
            Family::General,
        ),
    ),
    // PM's own list of people, and the mod is told what was ticked of them. What may stand beside the permission is a
    // list, and the calls that opens are pinned below.
    since(
        (1, 20),
        experimental_call("ui.pickPeople", "people.pick", Class::Read, Family::General),
    ),
    // When the person was away and in which town: Travel leaves it, Health puts their days beside it.
    since(
        (1, 22),
        experimental_call("trips.set", "trips.share", Class::Local, Family::General),
    ),
    since(
        (1, 22),
        experimental_call("trips.read", "trips.read", Class::Read, Family::General),
    ),
    // The person's own places, by name and position, and that the page shows none of them any more, as `people.done`.
    since(
        (1, 25),
        experimental_call("places.read", "places.read", Class::Read, Family::General),
    ),
    since(
        (1, 25),
        experimental_call("places.done", "places.read", Class::Read, Family::General),
    ),
    // Places a mod says may be the person's own: PM's window lists them, and the mod learns no more than that it opened.
    since(
        (1, 26),
        experimental_call(
            "places.offer",
            "places.offer",
            Class::Local,
            Family::General,
        ),
    ),
    // Events. Each carries the same narrow shape as the call it matches, or ids only (events.rs).
    // A document that landed, as `documents.list`'s DTO with every field.
    event("documents.added", Some("documents.meta"), Class::Read),
    // Ids only, after the delete committed.
    event("documents.deleted", Some("documents.meta"), Class::Read),
    // The page's snapshot of PM's theme, the shape `theme.get` answers with.
    event("theme.changed", Some("storage"), Class::Local),
    // Lifecycle: no permission, no data. The mod's answers to "may I?" may now differ (re-ask)...
    event("grants.changed", None, Class::Local),
    // ...it was paused, and its session ended. These two are PM's goodbye (outbox.rs).
    event("mod.paused", None, Class::Local),
    event("session.closed", None, Class::Local),
    // PR C's events (K3). A bare signal, no ids: the frame lists again (events.rs).
    event("tasks.changed", Some("tasks.read"), Class::Read),
    // The names are the project's own, after the mutation committed.
    event("projects.renamed", Some("projects.read"), Class::Read),
    event("projects.merged", Some("projects.read"), Class::Read),
    event("projects.deleted", Some("projects.read"), Class::Read),
    // PR C3's experimental event: events were written by a sync or a change check, or a calendar was
    // ticked or unticked. A bare signal, no ids: the frame asks `calendar.agenda` again (events.rs).
    experimental_event("calendar.synced", Some("calendar.read"), Class::Read),
    // The person turned streaming the map on or off. A bare signal: the frame asks `map.status` again.
    since(
        (1, 2),
        experimental_event("map.changed", Some("map.tiles"), Class::Egress),
    ),
    // Something in the address book changed. A bare signal that never says whose record, or that somebody
    // was deleted: the frame asks `people.places` again.
    since(
        (1, 3),
        experimental_event("people.changed", Some("people.places"), Class::Read),
    ),
    // The person pressed "Show on map" on somebody's record. It carries the three keys `people.places`
    // gives a row, and nothing that says who or where.
    since(
        (1, 4),
        experimental_event("map.showPlace", Some("people.places"), Class::Read),
    ),
    // The caller's own panel on Focus, drawn by PM without running its code: `storage`, as the overlay's is,
    // and the handler requires the manifest to declare `contributions['focus.panel']`.
    since(
        (1, 5),
        experimental_call("focus.panel.set", "storage", Class::Local, Family::General),
    ),
    // What the caller has that PM's assistant may suggest to move or to pause: likewise, and the handler
    // requires `contributions['assistant.things']`. It answers what the person said yes to.
    since(
        (1, 23),
        experimental_call(
            "assistant.things.set",
            "storage",
            Class::Local,
            Family::General,
        ),
    ),
    // The repeating events the person ticked, to the frame that asked for the list.
    since(
        (1, 6),
        experimental_event("calendar.picked", Some("calendar.pick"), Class::Read),
    ),
    // What `calendar.sync.get` answers changed.
    since(
        (1, 6),
        experimental_event("calendar.syncChanged", Some("calendar.sync"), Class::Write),
    ),
    // What came of the listening a frame asked for: the words, how loud it is, and that it is over.
    since(
        (1, 9),
        experimental_event("voice.heard", Some("voice.words"), Class::Local),
    ),
    // What `voice.status` answers may have changed.
    since(
        (1, 9),
        experimental_event("voice.changed", Some("voice.words"), Class::Local),
    ),
    // The flights, trains and stays the person ticked, to the frame that asked for the list.
    since(
        (1, 13),
        experimental_event("bookings.picked", Some("bookings.pick"), Class::Read),
    ),
    // The documents the person ticked, likewise.
    since(
        (1, 13),
        experimental_event("documents.picked", Some("documents.pick"), Class::Read),
    ),
    // `people.changed` for that mod, as bare: the frame asks `people.relations` again.
    since(
        (1, 14),
        experimental_event(
            "people.relationsChanged",
            Some("people.relations"),
            Class::Read,
        ),
    ),
    // Something of it changed: the frame asks `health.read` again.
    since(
        (1, 18),
        experimental_event("health.changed", Some("health.read"), Class::Read),
    ),
    // The text of the document the person chose, and what they ticked about people, to the frame that asked.
    since(
        (1, 20),
        experimental_event("document.text", Some("documents.words"), Class::Read),
    ),
    since(
        (1, 20),
        experimental_event("people.picked", Some("people.pick"), Class::Read),
    ),
    // What the mod keeps was changed from another device of the person's: it reads it again.
    since(
        (1, 21),
        experimental_event("storage.changed", Some("storage"), Class::Local),
    ),
    // The person said yes to a change of one of the mod's things: the frame lists them again. It carries nothing,
    // so it needs no permission.
    since(
        (1, 23),
        experimental_event("assistant.asked", None, Class::Local),
    ),
    // The person changed the list of their own places: the frame asks `places.read` again.
    since(
        (1, 25),
        experimental_event("places.changed", Some("places.read"), Class::Read),
    ),
    // PM's word to one frame before it takes it down: no permission, `{reason}`, answered `{flushed}`.
    event("lifecycle.suspend", None, Class::Local),
];

/// The live event row named `name` in `rows` at API `version`.
pub fn event_row(rows: &'static [Row], name: &str, version: (u16, u16)) -> Option<&'static Row> {
    rows.iter().find(|r| {
        r.kind == Kind::Event
            && r.name == name
            && r.added <= version
            && !r.removed.is_some_and(|v| v <= version)
    })
}

/// What a name resolves to for a caller of this PM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lookup {
    Found(&'static Row),
    Removed(&'static Row),
    Unknown,
}

/// The call named `name` in `rows` at API `version`: unknown when there is no such call row (or it
/// arrives in a later API, which no row in this PM's own table can), removed once `version` reaches
/// its `removed`.
pub fn lookup_call(rows: &'static [Row], name: &str, version: (u16, u16)) -> Lookup {
    match rows.iter().find(|r| r.kind == Kind::Call && r.name == name) {
        Some(row) if row.added > version => Lookup::Unknown,
        Some(row) if row.removed.is_some_and(|v| v <= version) => Lookup::Removed(row),
        Some(row) => Lookup::Found(row),
        None => Lookup::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::api::handlers::Method;
    use crate::mods::api::permissions;
    use crate::mods::package::{
        BESIDE_HEALTH_READ, BESIDE_PEOPLE_PICK, BESIDE_PEOPLE_PLACES, BESIDE_PEOPLE_RELATIONS,
        BESIDE_PLACES_READ, HEALTH_READ, PEOPLE_PICK, PEOPLE_PLACES, PEOPLE_RELATIONS, PLACES_READ,
    };
    use crate::mods::policy::MOD_API_VERSION;
    use std::collections::BTreeSet;

    /// [`lookup_call`] in this PM's table, at its API.
    fn lookup(name: &str) -> Lookup {
        lookup_call(ROWS, name, MOD_API_VERSION)
    }

    /// The class a row should carry: its permission's, or `Local` without one.
    fn class_of(permission: Option<&str>) -> Option<Class> {
        match permission {
            None => Some(Class::Local),
            Some(p) => permissions::policy(p).map(|p| p.class),
        }
    }

    #[test]
    fn every_row_is_well_formed() {
        let mut names = BTreeSet::new();
        for row in ROWS {
            assert!(names.insert(row.name), "{} has two rows", row.name);
            let shaped = !row.name.is_empty()
                && row.name.len() <= 128
                && row.name.split('.').all(|part| {
                    part.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
                        && part.bytes().all(|b| b.is_ascii_alphanumeric())
                });
            assert!(shaped, "{} isn't a dotted camelCase name", row.name);
            assert_eq!(
                class_of(row.permission),
                Some(row.class),
                "{}: its class isn't its permission's",
                row.name
            );
            assert!(
                row.added <= MOD_API_VERSION,
                "{} arrives after this PM",
                row.name
            );
            // A family's limits are for a call that waits on something outside the DB (a model, a
            // website, a launcher, an embed) or that writes the user's lists; an event is never
            // admitted at all.
            if row.family != Family::General {
                assert!(
                    row.kind == Kind::Call,
                    "{}: a family is for a call, and an event is never admitted",
                    row.name
                );
            }
            if let Some(d) = row.deprecated {
                assert!(d >= row.added, "{}", row.name);
            }
            if let Some(r) = row.removed {
                assert!(r > row.added, "{}", row.name);
                assert!(
                    row.deprecated.is_some_and(|d| d < r),
                    "{}: removed unannounced",
                    row.name
                );
            }
        }
    }

    /// Every live call a mod that knows where people live can reach: what `people.places` may stand beside
    /// opens these and nothing more, so an address the mod has read can go wherever one of them takes
    /// what it is given. Before a call is added here, ask where that is. `storage.*` keeps it in the
    /// mod's own rows on this computer; `calendar.overlay.set` would put it in PM's Calendar, and is
    /// answered only to a mod with a `calendar.overlay`, which such a mod may not have
    /// (`package::CONTRIBUTIONS_BESIDE_PEOPLE`), and so it is with `focus.panel.set` and Focus, and with `assistant.things.set` and PM's assistant. `map.tile` takes three whole numbers inside the
    /// world and asks one website for that square, so what it can carry is where on Earth, and no words;
    /// `ui.openMapData` opens PM's own window, and the name it is given of an area is dropped for a mod that
    /// shows people. `people.done`, `map.layers`, `map.layersDone`, `places.read` and `places.done` take nothing; `map.layer.set` would hand a
    /// place to another mod, and its permission is not on the short list; `places.offer` shows places to the person, in
    /// PM's own window, and to nobody else. `ui.openPerson` hands PM a uid PM gave it, for PM's own tab.
    #[test]
    fn the_calls_beside_people_places_are_these() {
        let mut reachable: Vec<&str> = ROWS
            .iter()
            .filter(|r| r.kind == Kind::Call && r.removed.is_none())
            .filter(|r| {
                r.permission
                    .is_none_or(|p| p == PEOPLE_PLACES || BESIDE_PEOPLE_PLACES.contains(&p))
            })
            .map(|r| r.name)
            .collect();
        reachable.sort_unstable();
        assert_eq!(
            reachable,
            [
                "assistant.things.set",
                "calendar.overlay.set",
                "focus.panel.set",
                "map.layers",
                "map.layersDone",
                "map.status",
                "map.tile",
                "people.done",
                "people.places",
                "places.done",
                "places.offer",
                "places.read",
                "storage.get",
                "storage.set",
                "theme.get",
                "ui.openMapData",
                "ui.openPerson",
                "ui.where",
            ]
        );
        assert_eq!(
            BESIDE_PEOPLE_PLACES,
            [
                "storage",
                "ui.tab",
                "map.tiles",
                "map.layers",
                "places.read",
                "places.offer"
            ]
        );
    }

    /// The same for a mod that knows the person's own places: no call that `people.places` doesn't open beside itself.
    #[test]
    fn the_calls_beside_places_read_are_those_beside_people_places() {
        let reachable = |about: &str, beside: &[&str]| -> Vec<&str> {
            ROWS.iter()
                .filter(|r| r.kind == Kind::Call && r.removed.is_none())
                .filter(|r| {
                    r.permission
                        .is_none_or(|p| p == about || beside.contains(&p))
                })
                .map(|r| r.name)
                .collect()
        };
        assert_eq!(
            reachable(PLACES_READ, BESIDE_PLACES_READ),
            reachable(PEOPLE_PLACES, BESIDE_PEOPLE_PLACES)
        );
    }

    /// The same for a mod that knows who is related to whom. `ui.openContact` hands PM a uid PM gave it, for
    /// PM's own tab, and what PM draws for a mod is answered only to one with a contribution this one may not have.
    #[test]
    fn the_calls_beside_people_relations_are_these() {
        let mut reachable: Vec<&str> = ROWS
            .iter()
            .filter(|r| r.kind == Kind::Call && r.removed.is_none())
            .filter(|r| {
                r.permission
                    .is_none_or(|p| p == PEOPLE_RELATIONS || BESIDE_PEOPLE_RELATIONS.contains(&p))
            })
            .map(|r| r.name)
            .collect();
        reachable.sort_unstable();
        assert_eq!(
            reachable,
            [
                "assistant.things.set",
                "calendar.overlay.set",
                "focus.panel.set",
                "people.relations",
                "storage.get",
                "storage.set",
                "theme.get",
                "ui.openContact",
                "ui.where",
            ]
        );
        assert_eq!(BESIDE_PEOPLE_RELATIONS, ["storage", "ui.tab"]);
    }

    /// The same for a mod that knows the person's health: two reads, and nothing that takes it further. `trips.read`
    /// brings the person's trips to it and takes nothing.
    #[test]
    fn the_calls_beside_health_are_these() {
        let mut reachable: Vec<&str> = ROWS
            .iter()
            .filter(|r| r.kind == Kind::Call && r.removed.is_none())
            .filter(|r| {
                r.permission
                    .is_none_or(|p| p == HEALTH_READ || BESIDE_HEALTH_READ.contains(&p))
            })
            .map(|r| r.name)
            .collect();
        reachable.sort_unstable();
        assert_eq!(
            reachable,
            [
                "assistant.things.set",
                "calendar.overlay.set",
                "focus.panel.set",
                "health.read",
                "storage.get",
                "storage.set",
                "theme.get",
                "trips.read",
                "ui.where",
            ]
        );
        assert_eq!(BESIDE_HEALTH_READ, ["storage", "ui.tab", "trips.read"]);
    }

    /// The same for a mod that was handed something about people. `calendar.agenda` gives and takes nothing of them.
    /// `ai.complete` takes what the mod writes, to the model the person chose for PM and no other address; a mod that
    /// must not say who somebody is there has to hold to that itself, and Remember has a test for it. What stands on
    /// Focus stands in PM's own window, and opens no address without `links`. `assistant.things.set` is as `ai.complete`.
    #[test]
    fn the_calls_beside_picked_people_are_these() {
        let mut reachable: Vec<&str> = ROWS
            .iter()
            .filter(|r| r.kind == Kind::Call && r.removed.is_none())
            .filter(|r| {
                r.permission
                    .is_none_or(|p| p == PEOPLE_PICK || BESIDE_PEOPLE_PICK.contains(&p))
            })
            .map(|r| r.name)
            .collect();
        reachable.sort_unstable();
        assert_eq!(
            reachable,
            [
                "ai.complete",
                "ai.kept",
                "assistant.things.set",
                "calendar.agenda",
                "calendar.overlay.set",
                "focus.panel.set",
                "storage.get",
                "storage.set",
                "theme.get",
                "ui.pickDocumentText",
                "ui.pickPeople",
                "ui.where",
            ]
        );
    }

    /// The coverage gate (spec §1.5): every handler has a call row, every call row a handler (but a
    /// removed one, which is answered by its row), and every event row a registered event and the
    /// reverse.
    #[test]
    fn every_handler_and_event_has_a_row_and_every_row_its_handler() {
        for method in Method::ALL {
            assert!(
                matches!(lookup(method.name()), Lookup::Found(_)),
                "the handler {} has no live call row",
                method.name()
            );
        }
        for row in ROWS {
            match row.kind {
                Kind::Call if row.removed.is_none() => assert!(
                    Method::from_name(row.name).is_some(),
                    "the call row {} has no handler",
                    row.name
                ),
                Kind::Call => assert!(Method::from_name(row.name).is_none(), "{}", row.name),
                Kind::Event => assert!(
                    crate::mods::api::EVENTS.contains(&row.name),
                    "the event row {} isn't a registered event",
                    row.name
                ),
            }
        }
        for event in crate::mods::api::EVENTS {
            assert!(
                ROWS.iter()
                    .any(|r| r.kind == Kind::Event && r.name == *event),
                "the event {event} has no row"
            );
        }
    }

    /// A table made for the test: one live call, one removed in 2.0, one added in 1.2, one event.
    const TEST_ROWS: &[Row] = &[
        call("a.live", "storage", Class::Local),
        Row {
            deprecated: Some((1, 3)),
            removed: Some((2, 0)),
            ..call("a.gone", "storage", Class::Local)
        },
        Row {
            added: (1, 2),
            ..call("a.later", "storage", Class::Local)
        },
        Row {
            kind: Kind::Event,
            ..call("a.event", "storage", Class::Local)
        },
    ];

    /// The helper PR B's rows are made with: a call row, in API 1.0, marked experimental, under the
    /// family it is given; and it differs from a plain `call` in exactly those two fields.
    #[test]
    fn an_experimental_call_is_a_call_row_marked_so_under_its_family() {
        let row = experimental_call("a.b", "ai", Class::Money, Family::Ai);
        assert_eq!(
            row,
            Row {
                experimental: true,
                family: Family::Ai,
                ..call("a.b", "ai", Class::Money)
            }
        );
        assert!(row.experimental && row.kind == Kind::Call);
        assert_eq!((row.permission, row.class), (Some("ai"), Class::Money));
        assert_eq!(
            (row.added, row.deprecated, row.removed),
            ((1, 0), None, None)
        );
        // A plain call and an event are neither experimental nor limited beyond the generic.
        for plain in [
            call("a.c", "storage", Class::Local),
            event("a.d", None, Class::Local),
        ] {
            assert!(!plain.experimental && plain.family == Family::General);
        }
        // It is found like any call row, and `kit.rs` lists it by `experimental`.
        const NET_ROWS: &[Row] = &[experimental_call(
            "net.x",
            "internet",
            Class::Egress,
            Family::Net,
        )];
        assert!(matches!(
            lookup_call(NET_ROWS, "net.x", MOD_API_VERSION),
            Lookup::Found(r) if r.experimental && r.family == Family::Net
        ));
    }

    /// The only experimental rows the live table may ever carry are PR B's four calls and `ai.kept`, PR C3's two
    /// calls and one event, the map's three calls and one event, the three calls and two events of the
    /// people on it, the call and the event of a pick from the calendar, the four calls and the event of a
    /// list kept in one, the three calls and two events of spoken words, the three calls of a map's layers, the call and the event of a pick of bookings, the two calls and the event of one of documents, the two
    /// calls and the event of who is related to whom, the call and the event of the person's health, and the two picks of 1.20 with their events, the call and the event of a mod's things for the assistant, each under the family its limits are written for; every other row is
    /// general, or (a call only) under one of PR C's families, the ones a call that writes the lists
    /// or waits on the outside uses.
    #[test]
    fn the_live_tables_experimental_rows_are_held_to_their_families() {
        let mut seen = Vec::new();
        for row in ROWS {
            if row.experimental {
                seen.push(row.name);
                let (want, kind) = match row.name {
                    "ai.complete" => (Family::Ai, Kind::Call),
                    "ai.kept" => (Family::General, Kind::Call),
                    "net.fetch" => (Family::Net, Kind::Call),
                    "secrets.set" | "notify" => (Family::General, Kind::Call),
                    "documents.search" => (Family::Embed, Kind::Call),
                    "calendar.agenda" => (Family::General, Kind::Call),
                    "calendar.synced" => (Family::General, Kind::Event),
                    "map.status" | "ui.openMapData" => (Family::General, Kind::Call),
                    "map.tile" => (Family::Map, Kind::Call),
                    "map.changed" => (Family::General, Kind::Event),
                    "people.places" | "people.done" | "ui.openPerson" => {
                        (Family::General, Kind::Call)
                    }
                    "people.changed" | "map.showPlace" => (Family::General, Kind::Event),
                    "focus.panel.set" | "assistant.things.set" => (Family::General, Kind::Call),
                    "assistant.asked" => (Family::General, Kind::Event),
                    "ui.pickCalendarEvents" => (Family::General, Kind::Call),
                    "calendar.picked" | "calendar.syncChanged" => (Family::General, Kind::Event),
                    "calendar.sync.set"
                    | "calendar.sync.get"
                    | "calendar.sync.keep"
                    | "ui.openCalendarSync" => (Family::General, Kind::Call),
                    "voice.status" | "voice.start" | "voice.stop" => (Family::General, Kind::Call),
                    "voice.heard" | "voice.changed" => (Family::General, Kind::Event),
                    "map.layer.set"
                    | "map.layers"
                    | "map.layersDone"
                    | "ui.pickBookings"
                    | "ui.pickDocuments"
                    | "ui.openPickedDocument"
                    | "people.relations"
                    | "ui.openContact"
                    | "ui.savePicture"
                    | "ui.saveFile"
                    | "health.read"
                    | "ui.pickDocumentText"
                    | "ui.pickPeople"
                    | "trips.set"
                    | "trips.read"
                    | "places.read"
                    | "places.done"
                    | "places.offer" => (Family::General, Kind::Call),
                    "bookings.picked"
                    | "documents.picked"
                    | "people.relationsChanged"
                    | "health.changed"
                    | "document.text"
                    | "people.picked"
                    | "storage.changed"
                    | "places.changed" => (Family::General, Kind::Event),
                    other => panic!("{other} is experimental but isn't one of the fifty-eight"),
                };
                // The map came with API 1.2, the people on it with 1.3 and the way to one of their pins with
                // 1.4, the panel on Focus with 1.5, the pick from the calendar with 1.6, spoken words with 1.9,
                // `ai.kept` with 1.10, a map's layers with 1.12, the picks of bookings and documents with 1.13, who
                // is related to whom with 1.14, the saving of a picture with 1.15, of a file with 1.17, health with 1.18,
                // the picks of people and of a document's text with 1.20, `storage.changed` with 1.21, trips with 1.22 and a mod's things for the assistant with 1.23,
                // the person's own places with 1.25 and the offer of some with 1.26; the others
                // were there from the first.
                let came = match (row.name, row.permission) {
                    ("ai.kept", _) => (1, 10),
                    ("storage.changed", _) => (1, 21),
                    ("map.showPlace", _) => (1, 4),
                    ("focus.panel.set", _) => (1, 5),
                    ("assistant.things.set" | "assistant.asked", _) => (1, 23),
                    (_, Some("map.tiles")) => (1, 2),
                    (_, Some("people.places")) => (1, 3),
                    (_, Some("calendar.pick" | "calendar.sync")) => (1, 6),
                    (_, Some("voice.words")) => (1, 9),
                    (_, Some("map.share" | "map.layers")) => (1, 12),
                    (_, Some("bookings.pick" | "documents.pick")) => (1, 13),
                    (_, Some("people.relations")) => (1, 14),
                    (_, Some("pictures.save")) => (1, 15),
                    (_, Some("files.save")) => (1, 17),
                    (_, Some("health.read")) => (1, 18),
                    (_, Some("people.pick" | "documents.words")) => (1, 20),
                    (_, Some("trips.share" | "trips.read")) => (1, 22),
                    (_, Some("places.read")) => (1, 25),
                    (_, Some("places.offer")) => (1, 26),
                    _ => (1, 0),
                };
                assert_eq!(row.added, came, "{}", row.name);
                assert_eq!(row.family, want, "{}", row.name);
                assert_eq!(row.kind, kind, "{}", row.name);
            } else {
                // Never one of the experimental families (`ai`, `net`, `map`): each is its one call's.
                assert!(
                    !matches!(row.family, Family::Ai | Family::Net | Family::Map),
                    "{}: only an experimental call is under the AI, network or map family",
                    row.name
                );
            }
        }
        // Exactly these fifty-eight, in table order (the Developer tab lists them so).
        assert_eq!(
            seen,
            [
                "ai.complete",
                "ai.kept",
                "net.fetch",
                "secrets.set",
                "notify",
                "documents.search",
                "calendar.agenda",
                "map.status",
                "map.tile",
                "ui.openMapData",
                "people.places",
                "people.done",
                "ui.openPerson",
                "ui.pickCalendarEvents",
                "calendar.sync.set",
                "calendar.sync.get",
                "calendar.sync.keep",
                "ui.openCalendarSync",
                "voice.status",
                "voice.start",
                "voice.stop",
                "map.layer.set",
                "map.layers",
                "map.layersDone",
                "ui.pickBookings",
                "ui.pickDocuments",
                "ui.openPickedDocument",
                "people.relations",
                "ui.openContact",
                "ui.savePicture",
                "ui.saveFile",
                "health.read",
                "ui.pickDocumentText",
                "ui.pickPeople",
                "trips.set",
                "trips.read",
                "places.read",
                "places.done",
                "places.offer",
                "calendar.synced",
                "map.changed",
                "people.changed",
                "map.showPlace",
                "focus.panel.set",
                "assistant.things.set",
                "calendar.picked",
                "calendar.syncChanged",
                "voice.heard",
                "voice.changed",
                "bookings.picked",
                "documents.picked",
                "people.relationsChanged",
                "health.changed",
                "document.text",
                "people.picked",
                "storage.changed",
                "assistant.asked",
                "places.changed"
            ]
        );
    }

    /// The helper an experimental event is made with differs from a plain event in that flag alone.
    #[test]
    fn an_experimental_event_is_an_event_row_marked_so() {
        let row = experimental_event("a.synced", Some("calendar.read"), Class::Read);
        assert_eq!(
            row,
            Row {
                experimental: true,
                ..event("a.synced", Some("calendar.read"), Class::Read)
            }
        );
        assert!(row.kind == Kind::Event && row.family == Family::General);
    }

    /// The family each of K2's calls must be admitted under, by name. A row left on `General` would
    /// run with no family bucket and no in-flight cap, and nothing else reads this wiring: the family
    /// tests in `limits.rs` call `admit_family` directly (see [`family_wiring_faults`]). C3's
    /// `documents.search` is experimental, and named here all the same: it embeds.
    const FAMILY_OF: &[(&str, Family)] = &[
        ("tasks.add", Family::Gifts),
        ("tasks.importChecklist", Family::Gifts),
        ("milestones.add", Family::Gifts),
        ("documents.saveNote", Family::Embed),
        ("documents.search", Family::Embed),
        ("shell.openLink", Family::Links),
    ];

    /// What is wrong with `rows`' family wiring: a row named in [`FAMILY_OF`] not under its family, or a
    /// stable (non-experimental) row under a PR C family that [`FAMILY_OF`] doesn't name.
    fn family_wiring_faults(rows: &[Row]) -> Vec<String> {
        let mut faults = Vec::new();
        for row in rows.iter().filter(|r| r.kind == Kind::Call) {
            let want = FAMILY_OF.iter().find(|(n, _)| *n == row.name).map(|f| f.1);
            match (want, row.experimental) {
                (Some(f), _) if row.family != f => {
                    faults.push(format!("{} is under {:?}, not {f:?}", row.name, row.family))
                }
                (None, false) if row.family != Family::General => faults.push(format!(
                    "{} is under {:?} but FAMILY_OF doesn't name it",
                    row.name, row.family
                )),
                _ => {}
            }
        }
        faults
    }

    #[test]
    fn the_live_tables_gift_embed_and_link_rows_carry_their_family() {
        assert_eq!(family_wiring_faults(ROWS), Vec::<String>::new());
    }

    /// The check itself bites: a gift row left on `General`, a link row under the wrong family, and a
    /// family on an unnamed row are each reported, and a correctly wired set reports nothing.
    #[test]
    fn the_family_wiring_check_names_a_row_left_on_general() {
        let w = Class::Write;
        let right = [
            family_call("tasks.add", "tasks.write", w, Family::Gifts),
            family_call("shell.openLink", "links", Class::Egress, Family::Links),
        ];
        assert!(family_wiring_faults(&right).is_empty());
        let general = [call("tasks.add", "tasks.write", w)];
        assert_eq!(family_wiring_faults(&general).len(), 1);
        let wrong = [family_call(
            "shell.openLink",
            "links",
            Class::Egress,
            Family::Embed,
        )];
        assert_eq!(family_wiring_faults(&wrong).len(), 1);
        let unnamed = [family_call("tasks.other", "tasks.write", w, Family::Gifts)];
        assert_eq!(family_wiring_faults(&unnamed).len(), 1);
    }

    /// The helper PR C's rows are made with: a plain call row (stable, API 1.0) under the family it
    /// is given; it differs from `call` in that one field only.
    #[test]
    fn a_family_call_is_a_plain_call_row_under_its_family() {
        for family in [Family::Gifts, Family::Embed, Family::Links] {
            let row = family_call("a.b", "tasks.write", Class::Write, family);
            assert_eq!(
                row,
                Row {
                    family,
                    ..call("a.b", "tasks.write", Class::Write)
                }
            );
            assert!(!row.experimental && row.kind == Kind::Call);
        }
    }

    #[test]
    fn a_name_is_found_removed_or_unknown_by_the_callers_api() {
        assert!(matches!(lookup("storage.get"), Lookup::Found(r) if r.name == "storage.get"));
        for name in [
            "",
            "storage",
            "storage.get.x",
            "Storage.get",
            "nope.never",
            "storage.get ",
        ] {
            assert_eq!(lookup(name), Lookup::Unknown, "{name:?}");
        }
        let at = |name, version| lookup_call(TEST_ROWS, name, version);
        assert!(matches!(at("a.live", (1, 0)), Lookup::Found(_)));
        assert!(
            matches!(at("a.gone", (1, 9)), Lookup::Found(_)),
            "deprecated, still served"
        );
        assert!(matches!(at("a.gone", (2, 0)), Lookup::Removed(r) if r.name == "a.gone"));
        assert!(matches!(at("a.gone", (3, 1)), Lookup::Removed(_)));
        assert_eq!(at("a.later", (1, 1)), Lookup::Unknown);
        assert!(matches!(at("a.later", (1, 2)), Lookup::Found(_)));
        // An event's name is no call.
        assert_eq!(at("a.event", (1, 0)), Lookup::Unknown);
    }
}
