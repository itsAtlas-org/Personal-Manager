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

use chrono::Utc;
use tauri::{AppHandle, Manager};

use crate::assistant::about_pm::{
    self, Asked, Before, Guide, Here, How, Offer, Public, Request, Wish,
};
use crate::assistant::focus::{self, Exchange};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::kept_text::Choices;
use crate::llm_gateway::{self, LlmOutcome, Plan, Provider, Role};
use crate::location::commands::this_device;
use crate::openrouter::ChatMessage;
use crate::readers::Describing;
use crate::reply_shape::ReplyShape;
use crate::{clock, db, local_ai_switch, pm_public, route, AppState};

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
    today: chrono::NaiveDate,
}

async fn answer(app: &AppHandle, typed: &str, guide: &Guide, idea: bool) -> Result<Exchange> {
    let asked_at = Utc::now();
    let plan = llm_gateway::resolve_plan(app, Role::Assistant)?
        .ok_or_else(|| Error::Other(llm_gateway::no_provider_message_for(app, Role::Assistant)))?
        .while_somebody_waits();
    let ceiling = llm_gateway::prompt_ceiling_for(app, &plan);
    let read = {
        let app = app.clone();
        spawn_blocking_result("the Focus box", move || read(&app)).await?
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
        let Request { messages, refs } = asked.how(ceiling);
        let reply = ask(app, &plan, &messages, &about_pm::how_shape()).await?;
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

fn read(app: &AppHandle) -> Result<Read> {
    // Files, so before the store is taken. A computer that can't be named has no assistant.
    let device = this_device(app).ok();
    let mods = crate::mods::tab::commands::told(app);
    let version = this_pm(app);
    let state = app.state::<AppState>();
    let photos = state.sidecar.optional_ocr_ready();
    let describer = state.sidecar.describer_ready();
    let conn = state.conn()?;
    let switches = match &device {
        Some(device) => Some(Switches::read(&conn, device)?),
        None => None,
    };
    let assistant_on = switches.is_some_and(|s| s.on);
    let now = Utc::now();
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
    here.extend(connected(&conn)?);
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
    here.extend(mods);
    Ok(Read {
        before,
        here: Here(here),
        maker: about_pm::about_the_maker(&conn, assistant_on)?,
        today: clock::today_in_at(resolve_zone(&conn), now),
    })
}

/// What is connected, by kind and number: never an account's name.
fn connected(conn: &rusqlite::Connection) -> Result<Vec<String>> {
    let mut read = conn.prepare(
        "SELECT provider, service, count(*), sum(state <> 'ok') FROM connector_sources \
          GROUP BY 1, 2 ORDER BY 1, 2",
    )?;
    let rows = read.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
        ))
    })?;
    let mut lines = Vec::new();
    for row in rows {
        let (provider, service, n, failing) = row?;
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
        lines.push(format!("Connected: {what} ({n}{failing})"));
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
            connected(&conn).unwrap(),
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
        assert_eq!(
            connected(&conn).unwrap(),
            [
                "Connected: Google Drive (2, 1 of them can't be reached now)",
                "Connected: Apple Calendar (1)",
            ]
        );
    }
}
