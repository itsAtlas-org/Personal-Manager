// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The list of sources is complete, and no place reads more or less than it did when the list was made.

use std::collections::BTreeSet;

use super::*;
use crate::assistant::bundle::Item;

/// The names of the kinds in `bundle.rs`, as they are written there.
fn kinds_in_the_code() -> Vec<String> {
    let source = include_str!("bundle.rs");
    let from = source.split_once("pub enum Kind {").unwrap().1;
    let body = from.split_once("\n}").unwrap().0;
    let lines = body.lines().map(str::trim);
    lines
        .filter(|l| !l.is_empty() && !l.starts_with("//"))
        .map(|l| l.trim_end_matches(',').to_owned())
        .collect()
}

#[test]
fn every_kind_is_on_the_list_once() {
    let listed: Vec<String> = EVERY.iter().map(|k| format!("{k:?}")).collect();
    let once: BTreeSet<&String> = listed.iter().collect();
    assert_eq!(once.len(), listed.len(), "one is there twice");
    let in_the_code = kinds_in_the_code();
    assert_eq!(
        in_the_code.iter().collect::<BTreeSet<_>>(),
        once,
        "a kind isn't in `EVERY`, so nothing would ever read it"
    );
    for kind in EVERY {
        assert!(!of(kind).places.is_empty(), "{kind:?} is used nowhere");
    }
}

/// What each place read on the day the list was made, before there was one (3.459.0), by what the reads then
/// were. To change a line here is to let a place see more or less: say so in the pull request, and ask first.
#[test]
fn each_place_reads_what_it_did() {
    use Kind::*;
    let work = [Flags, Calendar, Tasks, Milestones, Projects];
    let files = [Chats, Documents];
    let each: [(Place, Vec<Kind>); 5] = [
        (
            Place::Focus,
            [
                &work[..],
                &files,
                &[
                    Passages,
                    People,
                    Pinboard,
                    Mods,
                    Preferences,
                    Mail,
                    Health,
                    Mood,
                ],
                &[Watched, Plan, Guide, Here, Troubles, Public, Maker],
            ]
            .concat(),
        ),
        (
            Place::Plan,
            [
                &work[..],
                &files,
                &[
                    People,
                    Pinboard,
                    Mods,
                    Preferences,
                    Mail,
                    Work,
                    Notes,
                    PutAway,
                ],
            ]
            .concat(),
        ),
        (
            Place::Chat,
            [
                &work[..],
                &files,
                &[Passages, People, Pinboard, Mods, Preferences, Mail],
            ]
            .concat(),
        ),
        (
            Place::ProjectChat,
            [&work[..], &files, &[Passages, People, Preferences]].concat(),
        ),
        (
            Place::App,
            vec![Calendar, Tasks, Milestones, Projects, Passages],
        ),
    ];
    for (place, mut before) in each {
        let mut now: Vec<Kind> = EVERY.into_iter().filter(|k| is_for(*k, place)).collect();
        now.sort_unstable();
        before.sort_unstable();
        assert_eq!(now, before, "{place:?}");
    }
}

#[test]
fn each_kind_needs_the_yes_it_did() {
    let of_area = |area: Option<Area>| -> Vec<Kind> {
        let mut kinds: Vec<Kind> = EVERY.into_iter().filter(|k| of(*k).yes == area).collect();
        kinds.sort_unstable();
        kinds
    };
    use Kind::*;
    assert_eq!(of_area(Some(Area::Calendar)), [Calendar]);
    assert_eq!(
        of_area(Some(Area::Work)),
        [Flags, Tasks, Milestones, Projects]
    );
    assert_eq!(of_area(Some(Area::Files)), [Passages, Chats, Documents]);
    assert_eq!(of_area(Some(Area::People)), [People]);
    assert_eq!(of_area(Some(Area::Notes)), [Pinboard, Mods]);
    assert_eq!(of_area(Some(Area::Learned)), [Preferences]);
    assert_eq!(of_area(Some(Area::Mail)), [Mail]);
    assert_eq!(of_area(Some(Area::Health)), [Health]);
    assert_eq!(of_area(Some(Area::Mood)), [Mood]);
    // What has no yes of its own is for the assistant alone.
    for kind in of_area(None) {
        for place in [Place::Chat, Place::ProjectChat, Place::App] {
            assert!(!is_for(kind, place), "{kind:?} in {place:?}");
        }
    }
}

#[test]
fn a_kind_needs_both_its_place_and_its_yes() {
    let all = Access::of(Area::ALL.into_iter().chain([Area::Health]));
    assert!(may_read(Kind::Health, Place::Focus, &all));
    assert!(
        !may_read(Kind::Health, Place::Chat, &all),
        "whatever is stored for a chat"
    );
    assert!(!may_read(
        Kind::Health,
        Place::Focus,
        &Access::of(Area::ALL)
    ));
    assert!(!may_read(Kind::Tasks, Place::Chat, &Access::default()));
    assert!(
        !may_read(Kind::Watched, Place::Focus, &all),
        "it isn't looked up by an access"
    );
    assert!(!has_any(Area::Notes, Place::ProjectChat));
    assert!(has_any(Area::People, Place::ProjectChat));
}

fn part(kind: Kind, lines: usize) -> Gathered {
    Gathered::new(kind, vec![Item::new(0, "a line"); lines])
}

#[test]
fn a_part_with_no_lines_keeps_its_word_on_why() {
    let kept = only(Place::Plan, vec![part(Kind::Mail, 0), part(Kind::Tasks, 1)]);
    let kinds: Vec<Kind> = kept.iter().map(|s| s.kind).collect();
    assert_eq!(kinds, [Kind::Mail, Kind::Tasks]);
}

#[test]
#[should_panic(expected = "Health isn't on the list for Plan")]
fn a_part_that_is_read_for_the_wrong_place_is_noticed() {
    only(Place::Plan, vec![part(Kind::Health, 1)]);
}

/// What the assistant has of a table.
enum Table {
    /// These kinds are made from it.
    Of(&'static [Kind]),
    /// It is left alone, and why.
    Left(&'static str),
}

use Table::{Left, Of};

/// Every table of PM's database. **Yours is new?** Say here which kind reads it, or why the assistant has no
/// use for it or mustn't have it.
const TABLES: &[(Table, &[&str])] = &[
    (
        Of(&[Kind::Calendar]),
        &[
            "calendars",
            "calendar_events",
            "event_projects",
            "event_people",
        ],
    ),
    (Of(&[Kind::Tasks]), &["tasks"]),
    (Of(&[Kind::Tasks, Kind::People]), &["task_people"]),
    (
        Of(&[Kind::Projects]),
        &["projects", "project_activity", "project_activity_daily"],
    ),
    (Of(&[Kind::Milestones]), &["project_milestones"]),
    (Of(&[Kind::Flags]), &["flags"]),
    (
        Of(&[Kind::Documents, Kind::Passages]),
        &["documents", "document_shapes"],
    ),
    (
        Of(&[Kind::Passages]),
        &[
            "chunks",
            "chunk_vec",
            "chunks_fts",
            "chunk_words",
            "document_texts",
        ],
    ),
    (
        Of(&[Kind::Chats]),
        &["conversations", "messages", "chat_sessions"],
    ),
    (
        Of(&[Kind::People]),
        &[
            "people",
            "person_details",
            "contact_labels",
            "person_labels",
            "interactions",
            "interaction_people",
            "person_projects",
        ],
    ),
    (Of(&[Kind::Pinboard, Kind::Mods]), &["mods", "mod_kv"]),
    (Of(&[Kind::Mods]), &["mod_overlay", "mod_things"]),
    (Of(&[Kind::Mail]), &["mail_folders", "mail_messages"]),
    (
        Of(&[Kind::Health]),
        &["health_days", "health_records", "health_sources"],
    ),
    (Of(&[Kind::Preferences]), &["preferences"]),
    (
        Of(&[Kind::Work, Kind::Watched]),
        &["watches", "watched_documents", "watched_entries"],
    ),
    (
        Of(&[Kind::Plan, Kind::PutAway, Kind::Here]),
        &["settings", "mcp_clients", "connector_sources"],
    ),
    (
        Left("how PM files and finds things; what comes of it is on the documents"),
        &[
            "document_locations",
            "tags",
            "document_tags",
            "entities",
            "entity_aliases",
            "entry_filings",
            "work_names",
            "photos",
            "spreadsheets",
            "duplicate_dismissals",
            "document_proposals",
            "tag_proposals",
            "corrections",
            "filing_answers",
            "retrieval_feedback",
        ],
    ),
    (
        Left("which document has which saved link; what the link says is in the document"),
        &["saved_links"],
    ),
    (
        Left("the person's own places, which the assistant may see only after a yes of its own (#1707, I-60)"),
        &["own_places"],
    ),
    (
        Left("copies and edits of connected files, on their way to where the file lives"),
        &["file_copies", "document_edits", "document_versions"],
    ),
    (
        Left("the assistant's own suggestions, changes and answers, which it reads by themselves"),
        &[
            "assistant_batches",
            "assistant_changes",
            "assistant_exchanges",
            "focus_shown",
        ],
    ),
    (
        Left("how a screen is arranged or reminded"),
        &[
            "task_stacks",
            "event_reminders",
            "meet_prompt_answers",
            "mod_focus_lines",
        ],
    ),
    (
        Left("where contacts come from, and which are not the same person"),
        &["label_sources", "person_sources", "person_distinct_pairs", "person_merges", "person_photos"],
    ),
    (
        Left("a calendar's own state at its service"),
        &["icloud_calendar_objects", "icloud_calendar_state"],
    ),
    (
        Left("how mail is filed, tagged and tidied, and drafts that weren't sent"),
        &[
            "mail_labels",
            "mail_filings",
            "mail_drafts",
            "mail_draft_files",
            "mail_not_waiting",
            "mail_tags",
            "mail_tagged",
            "mail_rules",
            "mail_ruled",
            "mail_tidying",
            "mail_tidying_mails",
            "mail_tidy_left",
        ],
    ),
    (
        Left("PM's record of what it did, for finding faults"),
        &[
            "record_runs",
            "record_events",
            "record_days",
            "record_asked",
            "record_asked_steps",
        ],
    ),
    (
        Left("who may reach what, what was spent, and the bookkeeping of syncing"),
        &[
            "shared_drive_access",
            "shared_with_me_access",
            "sync_ids",
            "sync_marks",
            "usage_log",
            "model_pricing",
            "ai_reservations",
            "mod_grants",
            "mod_ledger",
            "mod_secrets",
        ],
    ),
    (
        Left("how the person's linked devices tell each other of changes"),
        &[
            "sync_aliases",
            "sync_clashes",
            "link_me",
            "link_peers",
            "link_kinds",
            "link_asks",
        ],
    ),
    (
        Left("calendar changes made offline until they are sent (I-62): the event itself is read"),
        &["calendar_waiting"],
    ),
    (
        Left("the calendar saves of the last ten minutes, in the events already"),
        &["calendar_just_saved"],
    ),
    (
        Left("what was typed in the document editor and not saved (I-43): the document itself is read"),
        &["document_drafts"],
    ),
    (
        Left("the files of pictures in documents: names and two dates"),
        &["pictures"],
    ),
    (
        Left("what two texts of a linked document said when they were last in step (I-63): the document itself is read"),
        &["document_links"],
    ),
    (
        Left("which lists elsewhere PM follows, and what each row said; the rows are milestones here"),
        &["tracked_sources", "tracked_rows"],
    ),
    (
        Left("photos that were looked at and have no words: hashes only"),
        &["looks_without_text"],
    ),
    (
        Left("a mod's own notes on a document, which no other mod sees either"),
        &["mod_doc_data"],
    ),
    (
        Left("the files the person's health figures came from, as they were"),
        &["health_files"],
    ),
    (
        Of(&[Kind::Mood]),
        &[
            "mood_entries",
            "mood_names",
            "mood_groups",
            "mood_activities",
            "mood_words",
        ],
    ),
];

#[test]
fn every_table_says_whether_the_assistant_reads_it() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), &"00".repeat(32)).unwrap();
    // Without the tables that a search index keeps for itself.
    let mut there = conn
        .prepare(
            "SELECT name FROM pragma_table_list \
              WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite_%' \
                AND name NOT GLOB 'chunk_vec_*'",
        )
        .unwrap();
    let there: BTreeSet<String> = there
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let mut listed = BTreeSet::new();
    for (what, names) in TABLES {
        match what {
            Of(kinds) => assert!(!kinds.is_empty()),
            Left(why) => assert!(!why.is_empty()),
        }
        for name in *names {
            assert!(listed.insert((*name).to_owned()), "{name} is there twice");
        }
    }
    let new: Vec<&String> = there.difference(&listed).collect();
    assert!(
        new.is_empty(),
        "{new:?}: say in `TABLES` which kind of the assistant's reads it, or why it is left alone"
    );
    let gone: Vec<&String> = listed.difference(&there).collect();
    assert!(gone.is_empty(), "no such table: {gone:?}");
}
