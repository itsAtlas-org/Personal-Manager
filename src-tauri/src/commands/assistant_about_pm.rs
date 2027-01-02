// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A line in the Focus box about PM itself, answered under it (#1478): [`crate::assistant::about_pm`] says
//! what is asked, and this asks. It works with the assistant off too, because it reads none of the
//! person's things. All it reads of theirs is whether they make PM, and of their files only while the
//! assistant is on.
//!
//! It takes its turn with the other questions of the box (`assistant_focus::in_turn`), and asks the same model
//! they do ([`Role::Assistant`]). A wish may be the one time PM looks at its public list
//! ([`crate::pm_public`]), which sends nothing anybody typed.
//!
//! A question why something went wrong (#151) is asked with PM's own record
//! ([`crate::assistant::pm_troubles`]). Where it is about something PM doesn't find, and the assistant is on,
//! PM searches the files for it as an answer would and asks once more with what came of that
//! ([`crate::retrieval_diag`]).

use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::assistant::about_pm::{
    self, Asked, Before, Guide, Here, How, Offer, Public, Request, Wish,
};
use crate::assistant::focus::{self, Exchange};
use crate::assistant::pm_troubles::{self, Troubles};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::kept_text::Choices;
use crate::llm_gateway::{self, LlmOutcome, Plan, Provider, Role};
use crate::location::commands::this_device;
use crate::openrouter::ChatMessage;
use crate::readers::Describing;
use crate::reply_shape::ReplyShape;
use crate::retrieval_config::RetrievalConfig;
use crate::sidecar::SidecarStatus;
use crate::{clock, db, local_ai_switch, own_record, pm_public, retrieval_diag, route, AppState};

use super::assistant_changes::require_changes_window;
use super::assistant_focus::in_turn;
use super::shared::resolve_zone;
use super::spend::log_usage;
use super::web_search::web_switches;

/// Answer one line about PM. `guide` is what PM says about itself, from the page, and `idea` whether the router
/// took the line for a wish. `None` when the person stopped it.
#[tauri::command]
pub async fn ask_about_pm(
    window: tauri::Window,
    text: String,
    guide: Guide,
    idea: bool,
) -> Result<Option<Exchange>> {
    require_changes_window(&window)?;
    let app = window.app_handle().clone();
    let typed = focus::typed(&text)?;
    in_turn(&app, &typed, answer(&app, &typed, &guide, idea)).await
}

/// What is read from the store before the model is asked.
struct Read {
    before: Vec<Before>,
    here: Here,
    maker: Vec<String>,
    /// What went wrong lately, when the line asks about that.
    troubles: Option<Troubles>,
    /// The assistant may read the files.
    files: bool,
    today: chrono::NaiveDate,
}

async fn answer(app: &AppHandle, typed: &str, guide: &Guide, idea: bool) -> Result<Exchange> {
    let asked_at = Utc::now();
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let ceiling = llm_gateway::prompt_ceiling_for(app, &plan);
    let read = {
        let (app, typed) = (app.clone(), typed.to_owned());
        spawn_blocking_result("the Focus box", move || read(&app, &typed)).await?
    };
    let asked = Asked {
        typed,
        before: &read.before,
        guide,
        here: &read.here,
        today: read.today,
    };
    let keep = |answer: String, offer: Offer, by: Reply| {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        focus::keep(
            &conn,
            &focus::New {
                question: typed,
                answer: &answer,
                model: &by.model,
                local: by.local,
                asked_at,
                about_pm: Some(&offer),
                web: None,
                health: false,
                typed: false,
            },
            Utc::now(),
        )
    };

    if !idea {
        let (Request { messages, refs }, shape) = match &read.troubles {
            Some(troubles) => (asked.why(troubles, ceiling), about_pm::why_shape()),
            None => (asked.how(ceiling), about_pm::how_shape()),
        };
        let reply = ask(app, &plan, &messages, &shape).await?;
        let missing = about_pm::read_missing(&reply.text).filter(|_| read.files);
        if let (Some(missing), Some(_)) = (missing, &read.troubles) {
            // What the first reply says is an answer too, so a search that fails takes nothing away.
            if let Some((said, by)) = look_for(app, &plan, typed, missing).await {
                return keep(said, Offer::default(), by);
            }
        }
        if let How::Answer(said) = about_pm::read_how(&reply.text, &refs).ok_or_else(unreadable)? {
            return keep(said, Offer::default(), reply);
        }
        // PM has no such thing: then it is something they'd like, or something that is on its way.
    }

    let list = pm_public::list().await;
    let public = Public {
        entries: list.as_deref().unwrap_or_default(),
        missing: list.is_none().then_some(pm_public::UNREACHABLE),
    };
    let Request { messages, refs } = asked.idea(&public, &read.maker, ceiling);
    let reply = ask(app, &plan, &messages, &about_pm::idea_shape()).await?;
    let found = about_pm::read_idea(&reply.text, &refs).ok_or_else(unreadable)?;
    let mut offer = Offer {
        looked_online: list.is_some(),
        ..Offer::default()
    };
    if let Some(wish) = &found.wish {
        offer.wish = true;
        offer.a_mod = found.a_mod;
        if found.makes_pm {
            let written = Wish {
                asked: &asked,
                goes_on: found.goes_on,
                public: &public,
                a_mod: found.a_mod,
                version: &this_pm(app),
            };
            let messages = written.messages(ceiling);
            // The idea is there already, so a model that fails now costs the prompt its polish and no more.
            let polished = ask(app, &plan, &messages, &about_pm::prompt_shape()).await;
            let polished = polished.map(|r| r.text).unwrap_or_default();
            let listed = about_pm::listed_in(&reply.text, &refs);
            offer.prompt = Some(written.prompt(&polished, wish, &listed));
        }
    }
    keep(found.answer, offer, reply)
}

/// Search the files for what PM didn't find, and ask what came of it. `None` where that says nothing.
async fn look_for(
    app: &AppHandle,
    plan: &Plan,
    typed: &str,
    missing: String,
) -> Option<(String, Reply)> {
    let found = {
        let app = app.clone();
        spawn_blocking_result("the Focus box", move || {
            let k = db::retrieval_k(&*app.state::<AppState>().conn()?);
            let found = crate::commands_dev::run_retrieval_explain(&app, &missing, None, k, None)?;
            Ok((missing, found))
        })
        .await
    };
    let (missing, found) = found.ok()?;
    let messages = retrieval_diag::build_messages(typed, &missing, &found);
    let reply = ask(app, plan, &messages, &retrieval_diag::shape())
        .await
        .ok()?;
    Some((retrieval_diag::read(&reply.text)?, reply))
}

fn unreadable() -> Error {
    Error::Other("The assistant's reply can't be used. Try again, or ask it another way.".into())
}

struct Reply {
    text: String,
    model: String,
    local: bool,
}

async fn ask(
    app: &AppHandle,
    plan: &Plan,
    messages: &[ChatMessage],
    shape: &ReplyShape,
) -> Result<Reply> {
    let LlmOutcome { completion, meta } =
        llm_gateway::complete(app, plan, messages, false, Some(shape)).await?;
    let model = completion
        .model
        .clone()
        .unwrap_or_else(|| plan.primary_model_id().to_owned());
    {
        let state = app.state::<AppState>();
        let _hold = state.hold_vault_async().await?;
        let conn = state.conn()?;
        log_usage(&conn, "background", Some(&model), &completion.usage, &meta);
    }
    let Some(text) = completion.usable_text() else {
        return Err(Error::Other(format!(
            "The assistant's reply can't be used: {}.",
            completion.unusable_reason().unwrap_or("it came back empty")
        )));
    };
    Ok(Reply {
        text: text.to_owned(),
        model,
        local: meta.provider == Provider::Local,
    })
}

fn read(app: &AppHandle, typed: &str) -> Result<Read> {
    // Files, so before the store is taken. A computer that can't be named has no assistant.
    let device = this_device(app).ok();
    let mods = crate::mods::tab::commands::told(app);
    let version = this_pm(app);
    let state = app.state::<AppState>();
    let photos = state.sidecar.optional_ocr_ready();
    let describer = state.sidecar.describer_ready();
    let why = pm_troubles::asks_about(typed);
    let mut now_running = Vec::new();
    if why {
        // What happened a moment ago is the likeliest to be asked about.
        own_record::catch_up(&state);
        now_running = running(&state);
    }
    let conn = state.conn()?;
    let switches = match &device {
        Some(device) => Some(Switches::read(&conn, device)?),
        None => None,
    };
    let assistant_on = switches.is_some_and(|s| s.on);
    let now = Utc::now();
    let zone = resolve_zone(&conn);
    let before = focus::earlier(&conn, now)?
        .into_iter()
        .filter_map(|e| {
            Some(Before {
                a_wish: e.about_pm?.wish,
                question: e.question,
                answer: e.answer,
            })
        })
        .collect();

    let on = |yes: bool| if yes { "on" } else { "off" };
    let mut here = vec![format!("This is {version}")];
    here.push(match switches {
        Some(s) if s.on => format!(
            "The assistant is on, and its reading of contacts is {}",
            on(s.contacts)
        ),
        _ => "The assistant is off".into(),
    });
    here.push(format!("Local AI is {}", on(local_ai_switch::read(&conn)?)));
    for (role, name) in [
        (Role::Chat, "Chat"),
        (Role::Background, "Background work"),
        (Role::Assistant, "The assistant"),
    ] {
        let first = route::entries_for(&conn, role)?.entries.into_iter().next();
        here.push(match first {
            Some(route::Entry::Local) => format!("{name} uses a model on this computer"),
            Some(route::Entry::Cloud { model, .. }) => format!("{name} uses {model}, in the cloud"),
            None => format!("{name} has no AI model yet"),
        });
    }
    here.extend(connected(&conn, zone)?);
    here.extend(files(&conn, &state.sidecar.status())?);
    let (web_on, web_auto) = web_switches(&conn, device.as_deref())?;
    here.push(format!(
        "Web search in chats is {}, and \"Let PM decide when to search\" is {}",
        on(web_on),
        on(web_auto)
    ));
    let backups = db::get_setting(&conn, crate::backup::schedule::BACKUP_FREQUENCY_KEY)?;
    here.push(match backups.as_deref() {
        None | Some("off" | "") => "Automatic backups are off".into(),
        Some(often) => format!("Automatic backups run {often}"),
    });
    here.push(format!(
        "Reading the text in photos is {}",
        if photos { "installed" } else { "not installed" }
    ));
    let describes = Choices::read(&conn)?.describe != Describing::Off;
    here.push(format!(
        "Describing what photos show is {}",
        on(describer && describes)
    ));
    if why {
        here.push(format!(
            "An answer in a chat is made from the {} best passages PM finds, and sorting them once more \
             (reranking) is {}",
            db::retrieval_k(&conn),
            on(db::reranking_enabled(&conn)?)
        ));
        here.extend(now_running);
    }
    here.extend(mods);
    let troubles = why
        .then(|| pm_troubles::lately(&conn, own_record::install(), own_record::is_on(), zone, now));
    Ok(Read {
        before,
        here: Here(here),
        maker: about_pm::about_the_maker(&conn, assistant_on)?,
        troubles: troubles.transpose()?,
        files: assistant_on,
        today: clock::today_in_at(zone, now),
    })
}

/// What PM is busy with, and the last backup that failed.
fn running(state: &AppState) -> Vec<String> {
    let mut lines = Vec::new();
    let mut busy = |what: &str, running: bool, processed: usize, total: Option<usize>| {
        if running {
            let of = total.map_or_else(String::new, |t| format!(" of {t}"));
            lines.push(format!("{what} now: {processed}{of} files done"));
        }
    };
    if let Ok(s) = state.drive_sync.lock() {
        busy("Syncing Google Drive", s.running, s.processed, s.total);
    }
    if let Ok(s) = state.onedrive_sync.lock() {
        busy("Syncing OneDrive", s.running, s.processed, s.total);
    }
    if let Ok(s) = state.local_sync.lock() {
        busy(
            "Reading folders on this computer",
            s.running,
            s.processed,
            s.total,
        );
    }
    if let Ok(s) = state.ingest_job.lock() {
        busy("Rebuilding the search", s.running, s.processed, s.total);
    }
    if let Ok(s) = state.backup_state.lock() {
        if let Some(said) = &s.last_error {
            let said = pm_troubles::own_words(said);
            let said = said.map_or_else(String::new, |said| format!(": {said}"));
            lines.push(format!("The last backup failed{said}"));
        }
    }
    lines
}

/// How PM's files and its search stand, in numbers.
fn files(conn: &rusqlite::Connection, engine: &SidecarStatus) -> Result<Vec<String>> {
    let (all, away): (i64, i64) = conn.query_row(
        "SELECT count(*), coalesce(sum(source_state <> 'ok'), 0) FROM documents",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut lines = vec![match away {
        0 => format!("PM has {all} documents"),
        n => format!(
            "PM has {all} documents, and {n} of them are gone or can't be reached where they came from"
        ),
    }];
    match engine {
        SidecarStatus::Ready => {}
        SidecarStatus::NotInstalled => lines.push(
            "PM's document engine isn't set up yet, so no file can be read or searched".into(),
        ),
        SidecarStatus::Installing => {
            lines.push("PM's document engine is being set up right now".into());
        }
        SidecarStatus::Error { message, .. } => {
            let said = pm_troubles::own_words(message);
            let said = said.map_or_else(String::new, |said| format!(": {said}"));
            lines.push(format!("PM's document engine doesn't start{said}"));
        }
    }
    let wanted = RetrievalConfig::current_for(&db::selected_embedder(conn)?);
    if all > 0 && db::get_retrieval_stamp(conn)? != Some(wanted) {
        lines.push(
            "The search was made by an older PM or for another language, and needs a Rebuild"
                .into(),
        );
    }
    Ok(lines)
}

/// What is connected, by kind and number, and when it last synced: never an account's name.
fn connected(conn: &rusqlite::Connection, zone: chrono_tz::Tz) -> Result<Vec<String>> {
    let mut read = conn.prepare(
        "SELECT provider, service, count(*), sum(state <> 'ok'), min(last_synced_at) FROM connector_sources \
          GROUP BY 1, 2 ORDER BY 1, 2",
    )?;
    let rows = read.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, Option<String>>(4)?,
        ))
    })?;
    let mut lines = Vec::new();
    for row in rows {
        let (provider, service, n, failing, synced) = row?;
        let what = match (provider.as_str(), service.as_str()) {
            ("google", "drive") => "Google Drive",
            ("google", "calendar") => "Google Calendar",
            ("google", "contacts") => "Google Contacts",
            ("google", "mail") => "Gmail",
            ("microsoft", "onedrive") => "OneDrive",
            ("microsoft", "calendar") => "Outlook Calendar",
            ("microsoft", "contacts") => "Outlook Contacts",
            ("microsoft", "mail") => "Outlook Mail",
            ("icloud", "calendar") => "Apple Calendar",
            ("icloud", "contacts") => "Apple Contacts",
            ("icloud", "mail") => "iCloud Mail",
            ("local", _) => "Folders on this computer",
            ("apple", "calendar") => "Calendar links from Apple",
            ("outlook", "calendar") => "Calendar links from Outlook",
            ("other", "calendar") => "Calendar links from elsewhere",
            // One this list hasn't heard of says nothing wrong.
            _ => continue,
        };
        let failing = match failing {
            0 => String::new(),
            n => format!(", {n} of them can't be reached now"),
        };
        // Of several accounts the one that is furthest behind.
        let synced = synced
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(&at).ok())
            .map_or_else(String::new, |at| {
                let at = at.with_timezone(&zone);
                format!(", last synced {}", at.format("%-d %B at %H:%M"))
            });
        lines.push(format!("Connected: {what} ({n}{failing}){synced}"));
    }
    if lines.is_empty() {
        lines.push("No account or folder is connected".into());
    }
    Ok(lines)
}

/// "PM 3.289.0-alpha on Linux".
fn this_pm(app: &AppHandle) -> String {
    let system = match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    };
    format!("PM {} on {system}", app.package_info().version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_connected_is_told_by_kind_and_number() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let conn = state.conn().unwrap();
        assert_eq!(
            connected(&conn, chrono_tz::UTC).unwrap(),
            ["No account or folder is connected"]
        );
        for (id, provider, service, ok) in [
            ("a", "google", "drive", "ok"),
            ("b", "google", "drive", "error"),
            ("c", "icloud", "calendar", "ok"),
            ("d", "someone", "new", "ok"),
        ] {
            conn.execute(
                "INSERT INTO connector_sources(id, provider, service, label, account_email, state) \
                 VALUES (?1, ?2, ?3, 'mira@example.com', 'mira@example.com', ?4)",
                [id, provider, service, ok],
            )
            .unwrap();
        }
        conn.execute(
            "UPDATE connector_sources SET last_synced_at = '2026-12-' || CASE id WHEN 'a' THEN '30' ELSE '28' END \
             || 'T09:30:00.000Z' WHERE provider = 'google'",
            [],
        )
        .unwrap();
        assert_eq!(
            connected(&conn, chrono_tz::UTC).unwrap(),
            [
                "Connected: Google Drive (2, 1 of them can't be reached now), last synced 28 December at 09:30",
                "Connected: Apple Calendar (1)",
            ]
        );
    }
    #[test]
    fn how_the_files_stand_is_told_in_numbers() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"00".repeat(32));
        let conn = state.conn().unwrap();
        assert_eq!(
            files(&conn, &SidecarStatus::Ready).unwrap(),
            ["PM has 0 documents"]
        );
        for (n, source) in [(1, "ok"), (2, "source_missing")] {
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_state) \
                 VALUES (?1, 'Mira''s letter', ?1, ?2)",
                rusqlite::params![n.to_string(), source],
            )
            .unwrap();
        }
        let broken = SidecarStatus::Error {
            message: "no such file: /home/mira/python".into(),
            kind: crate::sidecar::SidecarErrorKind::PythonMissing,
        };
        assert_eq!(
            files(&conn, &broken).unwrap(),
            [
                "PM has 2 documents, and 1 of them are gone or can't be reached where they came from",
                "PM's document engine doesn't start",
                "The search was made by an older PM or for another language, and needs a Rebuild",
            ]
        );
    }
}
