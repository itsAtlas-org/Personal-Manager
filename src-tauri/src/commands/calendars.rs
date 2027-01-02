// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The calendar mirror: Google, Outlook and iCal accounts, their calendars, and the shared sync
//! pass over every provider. Read-only, except that a Google account can have editing turned on
//! ([`enable_calendar_editing`], #884), an Outlook one ([`enable_outlook_editing`], #1490)
//! and an Apple one ([`set_icloud_calendar_editing`], #1491).
//!
//! `set_google_client` / `clear_google_client` live here because that is where they sit in
//! the Google Calendar flow and `clear_google_client` reads calendar rows — but the BYO
//! OAuth client they manage is ONE client serving Calendar *and* Drive, so a change here
//! reaches `connectors` and `backup::schedule` too.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::blocking::spawn_blocking_result;
use crate::calendar::{self, CalendarEvent, IcsFeedInfo};
use crate::calendar_ask::{self, AskOwner};
use crate::calendar_editing::{self, Choice, ConsentVerdict, EditingStatus};
use crate::calendar_fresh::{Freshness, Plan, Verdict};
use crate::calendar_history::RowVersions;
use crate::calendar_icloud;
use crate::calendar_labels::{self, Labels, ShownLabel, When};
use crate::calendar_write::dto::ListRights;
use crate::calendar_write::reconcile::Stamp;
use crate::contacts_accounts;
use crate::dav::DavError;
use crate::error::{Error, Result};
use crate::event_projects::{self, EventProject, ProjectMeetings, Reach};
use crate::google;
use crate::outlook_categories::{self, Category};
use crate::{
    briefing, drive, flags, icloud_editing, microsoft, outlook_calendar, outlook_editing, secrets,
    AppState,
};

use super::shared::own_client;
use super::shared::resolve_zone;
use super::shared::{
    caller_may_write, forget_write_grants, google_account_emails, google_grant_token_keys,
    google_grant_users, only_new, pin_existing_grants, release_plan, require_calendar_window,
    saved_project_account, store_unchanged, wrong_account, wrong_microsoft_account,
    GoogleDisconnect, GoogleUse, NewSignIn,
};
use super::vaults::require_vault_owner;

mod icloud_turn;
pub(super) use icloud_turn::icloud_answers_again;

/// What the Calendar draws for mods: one group for the Pinboard (its own rows, or the board PM still
/// holds) and one for each other installed mod that declares `calendar.overlay` and isn't paused.
/// Read from the stored rows, so no mod runs for it, and never fails on a bad row
/// (`mods::overlay::overlays`).
#[tauri::command]
pub fn calendar_overlays(state: State<'_, AppState>) -> Result<Vec<crate::mods::overlay::Overlay>> {
    let conn = state.conn()?;
    crate::mods::overlay::overlays(&conn)
}

// --- personal assistant: calendar (multi-provider, read-only — cards 6A/6B) ---
//
// The calendar surface is multi-PROVIDER and multi-ACCOUNT: Google (OAuth, per-account), Outlook
// (Microsoft Graph OAuth, per-account), and Apple/any iCal subscription all flow into one normalised
// account → calendar → event model (see `crate::calendar`). The new `calendar_overview`,
// per-provider connect/disconnect, and `set_calendar_selected` commands drive it; the older
// single-account commands further down are thin back-compat wrappers over the same model, kept
// working until the Settings UI is rewired (PR2).

/// The per-account Google Calendar keychain token key (`google_oauth_token_calendar::<email>`).
fn google_calendar_token_key(email: &str) -> String {
    secrets::token_key_for("google", "calendar", email)
        .expect("google/calendar is a token-bearing pair")
}

/// Everything the Connectors → Calendar UI needs in one read: which provider clients are configured,
/// every connected account/subscription, and every registered calendar (with its selection).
#[derive(Serialize)]
pub struct CalendarOverview {
    pub google_client_configured: bool,
    pub microsoft_client_configured: bool,
    pub accounts: Vec<calendar::CalendarAccount>,
    pub calendars: Vec<calendar::Calendar>,
    pub last_sync: Option<String>,
    pub window_days: i64,
    /// The live band `[start, end)` every sync fetches (RFC3339, from [`calendar::time_window`]).
    /// Before it is history, kept whole once downloaded (`history_ready`); after it, the view loads
    /// months as it scrolls to them ([`load_calendar_months`]).
    pub mirror_start: String,
    pub mirror_end: String,
    /// Every selected Google and Outlook calendar has had its history downloaded (iCal feeds come
    /// whole with every sync), so a month before `mirror_start` shows everything there is. While it's
    /// false the view says the older events are still on their way.
    pub history_ready: bool,
    /// Whether PM may edit each Google account's calendars, keyed by account id (`gcal:<email>`).
    /// Computed here only, from the stored choice and the account's calendar token.
    pub editing: BTreeMap<String, EditingStatus>,
    /// The Google accounts whose calendars PM may make, name, colour and share (#1724), by account id.
    pub managing: Vec<String>,
    /// Google's default length for a new event, in minutes, keyed by account id (`gcal:<email>`)
    /// like `editing`. An account with none stored is missing: the editor then uses an hour.
    pub default_length: BTreeMap<String, u32>,
    /// Each Google account's "Automatically add Google Meet video conferences to events I create",
    /// keyed by account id like `editing` (C18b). An account with none stored is missing: a new
    /// event then starts with no call.
    pub auto_meet: BTreeMap<String, bool>,
    /// Whom to ask for edit access, keyed by PM's calendar id: only calendars shared with you to view
    /// only, with an owner PM can name (`calendar_ask`, C20b). Computed here only, so the rule lives
    /// in Rust.
    pub ask_access: BTreeMap<String, AskOwner>,
    /// Each Outlook account's categories, keyed by account id (`outlook:<email>`): what an event there
    /// may be given for a colour ([`outlook_categories`]). An account whose list was never read is missing.
    pub categories: BTreeMap<String, Vec<Category>>,
}

/// Every Outlook account's categories, which each of its calendars keeps alike.
fn categories_of(
    conn: &rusqlite::Connection,
    calendars: &[calendar::Calendar],
) -> Result<BTreeMap<String, Vec<Category>>> {
    let mut out = BTreeMap::new();
    for cal in calendars
        .iter()
        .filter(|c| c.source_id.starts_with("outlook:"))
    {
        if out.contains_key(&cal.source_id) {
            continue;
        }
        if let Some(labels) = calendar_labels::stored(conn, &cal.id)? {
            out.insert(cal.source_id.clone(), outlook_categories::offered(labels));
        }
    }
    Ok(out)
}

/// `by_email`'s values (keyed by lowercased address) keyed by the id of each Google account in
/// `accounts` instead, as the overview's maps are; an account with none stored is left out.
fn by_account<T: Copy>(
    accounts: &[calendar::CalendarAccount],
    by_email: &BTreeMap<String, T>,
) -> BTreeMap<String, T> {
    accounts
        .iter()
        .filter(|a| a.provider == "google")
        .filter_map(|a| {
            let email = a.email.as_deref()?.trim().to_lowercase();
            Some((a.id.clone(), *by_email.get(&email)?))
        })
        .collect()
}

/// Whether every selected calendar that has a history to download holds it: none is owed a fetch
/// ([`crate::calendar_history::history_owed`]), so a marker with nothing behind it keeps the "older
/// events are still downloading" line up until the sync fills it again. `live_from` is the live
/// band's start (`mirror_start`, as the sync reads it); one that can't be read leaves the check to
/// the markers alone.
fn history_ready_of(
    conn: &rusqlite::Connection,
    calendars: &[calendar::Calendar],
    live_from: &str,
) -> Result<bool> {
    let live_from = crate::calendar_history::start_instant(live_from);
    // A whole listing brings its history with every sync, and a calendar PM can't fetch will never
    // download one: neither keeps the line up.
    let downloads_history = |c: &calendar::Calendar| !whole_listing(c) && fetch_of(c).is_ok();
    for cal in calendars
        .iter()
        .filter(|c| c.selected && downloads_history(c))
    {
        let state = calendar::history_state(conn, &cal.id)?;
        let owed = match live_from {
            Some(from) => calendar::history_owed_now(conn, &cal.id, state.as_ref(), from),
            None => crate::calendar_history::history_owed(state.as_ref(), || true),
        };
        if owed.is_owed() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// The unified calendar state across every provider. Runs the one-time legacy Google migration first
/// so an upgrading single-account user appears in the new model.
#[tauri::command]
pub async fn calendar_overview(app: AppHandle) -> Result<CalendarOverview> {
    let _ = migrate_legacy_google_calendar(&app).await;
    let state = app.state::<AppState>();
    let (
        accounts,
        calendars,
        last_sync,
        (mirror_start, mirror_end),
        (googles, outlooks, apples),
        lengths,
        meets,
    ) = {
        let conn = state.conn()?;
        (
            calendar::list_sources(&conn, None)?,
            calendar::list_calendars(&conn)?,
            calendar::last_sync(&conn)?,
            calendar::time_window(&conn)?,
            (
                calendar_editing::choices(&conn)?,
                outlook_editing::choices(&conn)?,
                icloud_editing::choices(&conn)?,
            ),
            calendar::default_lengths(&conn)?,
            calendar::auto_meets(&conn)?,
        )
    };
    let (history_ready, categories) = {
        let conn = state.conn()?;
        (
            history_ready_of(&conn, &calendars, &mirror_start)?,
            categories_of(&conn, &calendars)?,
        )
    };
    let default_length = by_account(&accounts, &lengths);
    let auto_meet = by_account(&accounts, &meets);
    // No fetch: Google's role and owner for each calendar are refreshed on every sync.
    let connected: Vec<&str> = accounts
        .iter()
        .filter(|a| a.provider == "google")
        .filter_map(|a| a.email.as_deref())
        .collect();
    let ask_access = calendar_ask::ask_map(&calendars, &connected);
    let chosen = calendar_editing::managing_accounts(&*state.conn()?)?;
    let mut managing = Vec::new();
    // Token scopes come from the keychain, read with the DB lock released. Only an account with a
    // stored choice needs one: without it, editing is off whatever the token holds.
    let editing = accounts
        .iter()
        .filter_map(|a| {
            let email = a.email.as_deref()?;
            let status = match a.provider.as_str() {
                "google" => {
                    let choice = calendar_editing::lookup(&googles, email);
                    let scope = choice
                        .and_then(|_| google::token_scope(&google_calendar_token_key(email)).ok())
                        .flatten();
                    let status = calendar_editing::status(choice, scope.as_deref());
                    let said = calendar_editing::is_in(&chosen, email);
                    if calendar_editing::may_manage(status, said, scope.as_deref()) {
                        managing.push(a.id.clone());
                    }
                    status
                }
                "microsoft" => outlook_editing::status_of(
                    calendar_editing::lookup(&outlooks, email),
                    &outlook_calendar::account_token_key(email),
                ),
                "icloud" => icloud_editing::status(calendar_editing::lookup(&apples, email)),
                _ => return None,
            };
            Some((a.id.clone(), status))
        })
        .collect();
    Ok(CalendarOverview {
        google_client_configured: google::has_client()?,
        microsoft_client_configured: microsoft::has_client()?,
        accounts,
        calendars,
        last_sync,
        window_days: calendar::AGENDA_DAYS,
        mirror_start,
        mirror_end,
        history_ready,
        editing,
        managing,
        default_length,
        auto_meet,
        ask_access,
        categories,
    })
}

/// What asking for edit access came to. The owner's address is the user's own data (their calendar
/// list), shown back to them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum AccessAsk {
    /// The system handed the email to the mail app.
    Opened { owner: String },
    /// The system couldn't start anything to open it.
    NoMailApp { owner: String },
    /// Nobody to ask now: the calendar is gone, its role changed, its owner is connected to PM, or PM
    /// doesn't know this account's address.
    NoOwner,
}

/// Open a new email in the system's mail app asking the owner of a calendar shared with you to view
/// only for edit access (plan Q10, A12). `calendar_id` is PM's calendar id; whom to ask and what the
/// email says come from the stored calendar list, never from the webview. Nothing is sent: the user
/// sends the email, or doesn't. Checked like a calendar write (a window that may edit, the vault's owner),
/// since the email names the owner's account. Not one: it changes nothing in Google.
#[tauri::command]
pub async fn request_calendar_access(
    app: AppHandle,
    window: tauri::Window,
    calendar_id: String,
) -> Result<AccessAsk> {
    if !caller_may_write(window.label()) {
        return Err(Error::Other(
            "PM can only open this email from its main window or the pop-out Calendar.".into(),
        ));
    }
    require_vault_owner(&app).map_err(|_| {
        Error::Other("On a shared vault, only its owner can ask for access from PM.".into())
    })?;
    let plan = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let calendars = calendar::list_calendars(&conn)?;
        let sources = calendar::list_sources(&conn, Some("google"))?;
        let addresses: Vec<(&str, &str)> = sources
            .iter()
            .filter_map(|s| Some((s.id.as_str(), s.email.as_deref()?)))
            .collect();
        calendar_ask::ask_plan(&calendars, &addresses, &calendar_id)
    };
    let Some((owner, link)) = plan else {
        return Ok(AccessAsk::NoOwner);
    };
    // Detached, and on the blocking pool all the same: a launcher that waits (macOS's `open`, or
    // xdg-open on a desktop it doesn't know) must never hold the main thread. Started is all PM can
    // know; whether a mail app then opened, it can't tell. The error is logged by its kind only: its
    // text repeats the link.
    let opened = spawn_blocking_result("ask for access", move || {
        Ok(open::that_detached(&link)
            .map_err(|e| eprintln!("ask for access: no mail app opened ({:?})", e.kind()))
            .is_ok())
    })
    .await?;
    Ok(if opened {
        AccessAsk::Opened { owner }
    } else {
        AccessAsk::NoMailApp { owner }
    })
}

/// Tick/untick one calendar (by its `calendars.id`) for syncing.
///
/// Unticking takes the calendar's events out of the mirror here and now instead of leaving them for
/// the next sync to prune, so nothing has to sync for the box to take effect: the Connectors tab used
/// to run a full sync of every account after each click, and wait for it. Ticking only records the
/// choice; the Connectors tab starts the sync that fetches the calendar. Either way the open views
/// are told to re-read (`calendar://synced`), so the Calendar tab's sidebar follows at once rather
/// than at the next tab switch.
#[tauri::command]
pub async fn set_calendar_selected(
    app: AppHandle,
    calendar_id: String,
    selected: bool,
) -> Result<()> {
    let worker = app.clone();
    let id = calendar_id.clone();
    spawn_blocking_result("calendar selection", move || -> Result<()> {
        let state = worker.state::<AppState>();
        let conn = state.conn()?;
        calendar::set_calendar_selected(&conn, &id, selected)?;
        if !selected {
            let active: Vec<String> = calendar::selected_calendars(&conn)?
                .into_iter()
                .map(|c| c.id)
                .collect();
            calendar::prune_unselected(&conn, &active)?;
            // Forget when it was last fetched: ticked again, it must be fetched whole, not checked
            // for changes since a fetch whose events are gone.
            let keep: HashSet<&str> = active.iter().map(String::as_str).collect();
            note_fresh(&worker, |f| f.keep_only(&keep));
            briefing::nudge(&state);
        }
        Ok(())
    })
    .await?;
    announce_synced(&app, vec![calendar_id]);
    Ok(())
}

/// Type one calendar as work or personal, or clear it with `None` (v45).
///
/// Per-calendar rather than per-event because the user has already drawn that line by connecting the
/// accounts separately. Nothing consumes the typing yet — the Work-context score and the
/// person-context flags are its first readers.
#[tauri::command]
pub fn set_calendar_kind(
    state: State<'_, AppState>,
    calendar_id: String,
    kind: Option<String>,
) -> Result<()> {
    let conn = state.conn()?;
    calendar::set_calendar_kind(&conn, &calendar_id, kind.as_deref())
}

/// Mark one calendar (by its `calendars.id`) quiet, or not: keep it on the Calendar tab but exclude
/// its events from the assistant (briefing, flags/reminders, chat agenda, focus upcoming).
/// No re-sync needed — the events stay mirrored; only the assistant query path filters them.
///
/// The views are told, so a subscription's "you don't need both" goes at once: it was said of a
/// calendar that wasn't quiet ([`calendar::feed_duplicates`]).
#[tauri::command]
pub fn set_calendar_quiet(
    app: AppHandle,
    state: State<'_, AppState>,
    calendar_id: String,
    quiet: bool,
) -> Result<()> {
    calendar::set_calendar_quiet(&*state.conn()?, &calendar_id, quiet)?;
    tell_views(&app, Vec::new());
    Ok(())
}

// --- Google Calendar (OAuth, per-account) ---

/// The core connect flow: run consent, learn the account from its primary calendar (id == email),
/// store the token under that account's key, and register the account + its calendars (all selected
/// by default). The sign-in uses `own` (a project pasted for this account), else the client already
/// saved for `saved_account` (an Advanced-Protection account connected to another Google service),
/// else the client `reconnect`, an account linked here, signed in through before, else the shared
/// client. `part` is this service's part of a page that asked for everything
/// (`commands::everything`): nobody is asked again, and editing is on if it holds the permission.
pub(super) async fn do_connect_google_calendar(
    app: &AppHandle,
    own: Option<(String, String)>,
    saved_account: Option<String>,
    reconnect: Option<String>,
    adding: bool,
    part: Option<google::Token>,
) -> Result<calendar::CalendarAccount> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let editing = part
        .as_ref()
        .and_then(|t| t.scope.as_deref())
        .is_some_and(|s| google::scope_set_has(s, google::CALENDAR_EVENTS_SCOPE));
    let managing = part
        .as_ref()
        .and_then(|t| t.scope.as_deref())
        .is_some_and(google::manages_calendars);
    let token = match (part, &own, &saved_account) {
        (Some(part), ..) => part,
        (None, Some((id, secret)), _) => {
            google::run_consent_with_client(
                app,
                google::CALENDAR_SCOPE,
                "Google Calendar",
                id.clone(),
                secret.clone(),
            )
            .await?
        }
        (None, None, Some(email)) => {
            google::run_consent_with_saved_project(
                app,
                email,
                google::CALENDAR_SCOPE,
                "Google Calendar",
            )
            .await?
        }
        (None, None, None) => match &reconnect {
            Some(email) => {
                let key = google_calendar_token_key(email);
                google::run_consent_for_key(
                    app,
                    &key,
                    email,
                    google::CALENDAR_SCOPE,
                    "Google Calendar",
                )
                .await?
            }
            None => google::run_consent(app, google::CALENDAR_SCOPE, "Google Calendar").await?,
        },
    };
    let raw = calendar::fetch_calendar_list_with_token(&token).await?;
    let email = raw
        .iter()
        .find(|c| c.primary)
        .map(|c| c.id.clone())
        .ok_or_else(|| {
            Error::Other("Google didn't return a primary calendar to identify the account.".into())
        })?;
    // Normalise the account identity (trim + lowercase) so a reconnect that returns a
    // differently-cased address updates the same source/token instead of duplicating it.
    let email = email.trim().to_lowercase();
    if let Some(expected) = saved_account.as_ref().or(reconnect.as_ref()) {
        if !expected.eq_ignore_ascii_case(&email) {
            return Err(wrong_account(expected, &email));
        }
    }
    let account = calendar::google_account_id(&email);
    store_unchanged(&state, epoch, "Google")?;
    only_new(
        adding,
        || calendar_linked(&*state.conn()?, "google", &account),
        &email,
        "Google",
    )?;
    if let Some((id, secret)) = &own {
        let keys = google_grant_token_keys(&*state.conn()?, &email)?;
        pin_existing_grants(&keys).await?;
        secrets::set_google_client_for_account(&email, id, secret)?;
    }
    let token_key = google_calendar_token_key(&email);
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_google_token_for,
        secrets::clear_google_token_for,
    )?;
    google::save_consented_token(&token_key, &token).await?;
    let written = async {
        // Google's default length for a new event, read now so a new account has it before its first
        // full sync (C10b); one that can't be read leaves any stored one, and the editor uses an hour.
        // The same for its Meet setting (C18b): unread, a new event starts with no call.
        let default_length = calendar::fetch_default_length(&token_key).await;
        let auto_meet = calendar::fetch_auto_meet(&token_key).await;
        // As `connect_onedrive`: the key's refresh lock, then the DB guard, so no Disconnect can land
        // between the check that the sign-in is still saved and the row.
        let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Google")?;
        google::require_sign_in(&token_key)?;
        calendar::upsert_source(&conn, &account, "google", Some(&email), &email)?;
        // A nicety, so a store that can't take it never fails the connect. The same guarded store as a
        // sync's (the source was registered just above, under this lock).
        let _ =
            calendar::remember_default_length_if_connected(&conn, &account, &email, default_length);
        let _ = calendar::remember_auto_meet_if_connected(&conn, &account, &email, auto_meet);
        // A read-only connect asked Google for reading only, so it turns editing off even when the
        // account had it: only the "Turn on editing" consent and the one for everything set the choice.
        calendar_editing::set_choice(&conn, &email, editing.then_some(Choice::On))?;
        calendar_editing::set_managing(&conn, &email, managing)?;
        if editing {
            calendar_editing::mark_write_granted(&conn, &email)?;
        }
        let inputs: Vec<_> = raw.iter().map(|c| c.to_input()).collect();
        // Connect UPSERTS the (in-hand, single-page) list but never prunes: a reconnect must not delete
        // page-two calendars a prior full sync registered. The first `sync_calendar` reconcile prunes off
        // a proper paginated, complete list.
        calendar::register_calendars(&conn, &account, "google", &inputs, false, |_| true)?;
        calendar::list_sources(&conn, Some("google"))?
            .into_iter()
            .find(|a| a.id == account)
            .ok_or_else(|| Error::Other("the account registration could not be read back".into()))
    }
    .await;
    sign_in.settle_locked(&state, written).await
}

/// Whether a calendar account has a row.
fn calendar_linked(conn: &rusqlite::Connection, provider: &str, account: &str) -> Result<bool> {
    Ok(calendar::list_sources(conn, Some(provider))?
        .iter()
        .any(|a| a.id == account))
}

/// Connect a Google Calendar account (multi-account). Optionally signs in with the account's OWN
/// Cloud project (`client_id`/`client_secret`) — the Advanced-Protection path, mirroring `connect_drive`
/// — or with the project already saved for `account` (from [`google_saved_projects`]). `adding` refuses an
/// account that is linked already; `reconnect` signs a linked one in again, and no other.
#[tauri::command]
pub async fn connect_google_calendar_account(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    account: Option<String>,
    reconnect: Option<String>,
    adding: Option<bool>,
) -> Result<calendar::CalendarAccount> {
    require_vault_owner(&app)?;
    let own = own_client(client_id, client_secret)?;
    do_connect_google_calendar(
        &app,
        own,
        saved_project_account(account),
        saved_project_account(reconnect),
        adding == Some(true),
        None,
    )
    .await
}

/// Disconnect one Google Calendar account: drop its registry source (cascading its calendars +
/// mirrored events) and forget its token. The grant at Google and any per-account
/// (Advanced-Protection) client are released only when no other PM feature still uses the account
/// ([`release_plan`]); the result names the features that kept them.
#[tauri::command]
pub async fn disconnect_google_calendar_account(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
) -> Result<GoogleDisconnect> {
    require_vault_owner(&app)?;
    // Read the account's users under a short lock, released before the revoke's await (rule #4).
    let epoch = state.store_epoch();
    let plan = {
        let conn = state.conn()?;
        release_plan(&google_grant_users(&conn, &email)?, GoogleUse::Calendar)
    };
    // L-3: sever the grant at Google's end BEFORE forgetting the local token (best-effort, like
    // wipe) — but only when Calendar is the account's last user. Google revokes the whole grant, so
    // revoking here while Drive or backup still sign in as this account would cut them off too.
    if plan.revoke {
        if let Ok(Some(blob)) = secrets::get_google_token_for(&google_calendar_token_key(&email)) {
            let _ = google::revoke(blob.expose()).await;
        }
    }
    // The key's refresh lock, taken before the DB guard and held through the delete: a refresh already
    // in flight would otherwise save its token back after the delete, leaving a live sign-in (one that
    // may carry the calendar write scope) with no account left to disconnect it.
    let _refresh = crate::oauth_loopback::refresh_lock(&google_calendar_token_key(&email)).await;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // Clear the OAuth token FIRST and propagate a real failure (a locked keychain): dropping the DB
    // source before an un-clearable token would orphan the token with no source left to re-clear it.
    // `secrets::delete` treats a missing entry as success, so a returned Err is a genuine failure.
    secrets::clear_google_token_for(&google_calendar_token_key(&email))?;
    if plan.forget_account_client {
        // Per-AP client; absent for shared-client accounts. Kept while Drive or backup still
        // refresh through it. Also before the row, and fatal: when Calendar was the account's last
        // user, nothing but this row names the account, so a client left behind once it's gone
        // outlives even Remove PM data (#893).
        secrets::clear_google_client_for_account(&email)?;
    }
    calendar::remove_source(&conn, &calendar::google_account_id(&email))?;
    calendar_editing::set_choice(&conn, &email, None)?;
    calendar::forget_account_settings(&conn, &email)?;
    // A grant Google keeps still carries the write scope if editing was ever granted; a revoke ends it.
    let calendar_write = !plan.revoke && calendar_editing::write_granted(&conn, &email)?;
    if plan.revoke {
        forget_write_grants(&conn, &email)?;
    }
    // The same for contacts: a kept grant carries the permission to change them if sending was ever on.
    let contacts_write = !plan.revoke
        && crate::contacts_accounts::write_granted(
            &conn,
            &crate::contacts_accounts::key_of(&email),
        )?;
    Ok(GoogleDisconnect {
        kept_for: plan.kept_for,
        calendar_write,
        contacts_write,
    })
}

/// Turn on editing for one connected Google Calendar account (`email` as the account list spells it):
/// a consent for reading AND writing, stated in full, through the client that minted the account's
/// calendar token, with Google's chooser starting on that account. Classified before anything is
/// saved ([`calendar_editing::classify_consent`]): another account signing in, or the read box
/// unticked, changes nothing; the write box unticked keeps the fresh (read-only) token and leaves
/// editing off, which is the status returned.
#[tauri::command]
pub async fn enable_calendar_editing(
    app: AppHandle,
    window: tauri::Window,
    email: String,
) -> Result<EditingStatus> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let email = email.trim().to_string();
    let account = calendar::google_account_id(&email);
    let connected = |conn: &rusqlite::Connection| -> Result<bool> {
        Ok(calendar::list_sources(conn, Some("google"))?
            .iter()
            .any(|a| a.id == account))
    };
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !connected(&*state.conn()?)? {
        return Err(Error::Other(
            "Connect this Google Calendar account first.".into(),
        ));
    }
    let token_key = google_calendar_token_key(&email);
    // A sign-in holds only what it asked for, so an account that let PM change its calendars themselves
    // is asked for that again, and nobody else is.
    let managing = calendar_editing::managing(&*state.conn()?, &email)?;
    let scopes = match managing {
        true => google::calendar_managing_scopes(),
        false => google::calendar_editing_scopes(),
    };
    let token =
        google::run_consent_for_key(&app, &token_key, &email, &scopes, "Google Calendar editing")
            .await?;
    let granted = token.scope.clone().unwrap_or_default();
    // Which account signed in is read through the calendar list, so only with the read scope.
    let signed_in_as = if google::scope_set_has(&granted, google::CALENDAR_SCOPE) {
        Some(calendar::fetch_primary_calendar_id_with_token(&token).await?)
    } else {
        None
    };
    let verdict = calendar_editing::classify_consent(&email, &granted, signed_in_as.as_deref());
    match verdict {
        ConsentVerdict::ReadonlyMissing => {
            return Err(Error::Other(
                "Google didn't give PM permission to see your calendars, so nothing changed. Try \
                 again and leave both boxes ticked: PM needs to see your calendars to keep them in \
                 sync, as well as to change events."
                    .into(),
            ))
        }
        ConsentVerdict::WrongAccount { signed_in_as } => {
            return Err(wrong_account(&email, &signed_in_as))
        }
        ConsentVerdict::Enabled | ConsentVerdict::WriteDeclined => {}
    }
    // Check, save and record as one step: the key's refresh lock (so a refresh in flight can't save the
    // old token over this one), then the DB guard, which a Disconnect or Clear client holds across its
    // own delete, so neither can land between the check and the save. Lock order matches
    // `disconnect_google_calendar_account`: refresh lock, then DB.
    let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
    let conn = state.conn()?;
    store_unchanged(&state, epoch, "Google")?;
    // Disconnected while Google's page was open: saving now would leave a token no account owns.
    if !connected(&conn)? {
        return Err(Error::Other(
            "This account was disconnected while Google was asking, so PM didn't keep the sign-in."
                .into(),
        ));
    }
    google::save_token(&token_key, &token)?;
    if verdict == ConsentVerdict::Enabled {
        calendar_editing::set_choice(&conn, &email, Some(Choice::On))?;
        calendar_editing::mark_write_granted(&conn, &email)?;
        Ok(EditingStatus::On)
    } else {
        calendar_editing::set_choice(&conn, &email, None)?;
        Ok(EditingStatus::Off)
    }
}

/// Ask Google for an account's calendars themselves (#1724): to make them, name them, colour them and share
/// them. Asked when the person first uses one of those, on an account whose editing is on. Anything short of
/// every box on Google's page changes nothing: the sign-in PM has stays, and editing goes on as it was.
#[tauri::command]
pub async fn allow_managing_calendars(
    app: AppHandle,
    window: tauri::Window,
    email: String,
) -> Result<()> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let email = email.trim().to_string();
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let editing_on = |conn: &rusqlite::Connection| -> Result<()> {
        if calendar_editing::choice(conn, &email)? == Some(Choice::On) {
            return Ok(());
        }
        Err(Error::Other(
            "Editing isn't turned on for this account.".into(),
        ))
    };
    editing_on(&*state.conn()?)?;
    let token_key = google_calendar_token_key(&email);
    let token = google::run_consent_for_key(
        &app,
        &token_key,
        &email,
        &google::calendar_managing_scopes(),
        "Google Calendar",
    )
    .await?;
    let granted = token.scope.clone().unwrap_or_default();
    if !google::scope_set_has(&granted, google::CALENDAR_SCOPE)
        || !google::manages_calendars(&granted)
    {
        return Err(Error::Other(
            "Google didn't give PM every permission for this, so nothing changed. Editing events works as \
             before. Try again and leave every box ticked."
                .into(),
        ));
    }
    let signed_in_as = calendar::fetch_primary_calendar_id_with_token(&token).await?;
    if !signed_in_as.eq_ignore_ascii_case(&email) {
        return Err(wrong_account(&email, &signed_in_as));
    }
    // As `enable_calendar_editing`: the key's refresh lock, then the DB guard, then the check again.
    let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
    let conn = state.conn()?;
    store_unchanged(&state, epoch, "Google")?;
    editing_on(&conn)?;
    google::save_token(&token_key, &token)?;
    calendar_editing::set_managing(&conn, &email, true)?;
    Ok(())
}

/// Switch editing off (`paused`) or back on for an account that has it turned on, without asking
/// Google: the permission stays granted, PM just stops using it. Returns the account's status.
#[tauri::command]
pub fn set_calendar_editing_paused(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    email: String,
    paused: bool,
) -> Result<EditingStatus> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let choice = if paused { Choice::Paused } else { Choice::On };
    {
        let conn = state.conn()?;
        if calendar_editing::choice(&conn, &email)?.is_none() {
            return Err(Error::Other(
                "Editing isn't turned on for this account.".into(),
            ));
        }
        calendar_editing::set_choice(&conn, &email, Some(choice))?;
    }
    let scope = google::token_scope(&google_calendar_token_key(&email))
        .ok()
        .flatten();
    Ok(calendar_editing::status(Some(choice), scope.as_deref()))
}

/// One-time, online: lift an existing single-account Google Calendar connection (the legacy fixed
/// keychain token + the old `google_calendar_ids` selection) into the new multi-account model. Learns
/// the account email from its primary calendar, re-keys the token to its per-account key, registers
/// the `gcal:<email>` source + calendars (preserving the old selection), and deletes the legacy key.
/// Idempotent + best-effort: a no-op once migrated, with no legacy token, or if the fetch fails (it
/// retries next time). Never holds the DB lock across the fetch (rule #4).
async fn migrate_legacy_google_calendar(app: &AppHandle) -> Result<()> {
    // Attempt the (network) fetch at most once per process: `calendar_overview` — a cheap read that
    // fires on every tab-mount/refresh — also calls this, and without the gate a transient fetch
    // failure would re-hit Google on every overview. The cheap keychain/DB checks below still run
    // each time; only the fetch is gated. `sync_calendar` also calls this, so a first-run failure
    // still retries on the next sync (and on the next app start).
    static FETCH_TRIED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    if secrets::get_google_token_for(secrets::GOOGLE_TOKEN_CALENDAR)?.is_none() {
        return Ok(());
    }
    // A Google calendar account already registered? Drop the redundant legacy key and stop.
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        if !calendar::list_sources(&conn, Some("google"))?.is_empty() {
            secrets::clear_google_token_for(secrets::GOOGLE_TOKEN_CALENDAR).ok();
            return Ok(());
        }
    }
    if FETCH_TRIED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        return Ok(());
    }
    let (raw, _) = calendar::fetch_calendar_list(secrets::GOOGLE_TOKEN_CALENDAR).await?;
    let Some(email) = raw.iter().find(|c| c.primary).map(|c| c.id.clone()) else {
        return Ok(()); // can't identify the account yet; try again next time
    };
    let account = calendar::google_account_id(&email);
    if let Some(blob) = secrets::get_google_token_for(secrets::GOOGLE_TOKEN_CALENDAR)? {
        secrets::set_google_token_for(&google_calendar_token_key(&email), blob.expose())?;
    }
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let old_selection = calendar::selected_calendar_ids(&conn)?; // legacy remote ids
        calendar::upsert_source(&conn, &account, "google", Some(&email), &email)?;
        let inputs: Vec<_> = raw.iter().map(|c| c.to_input()).collect();
        // A fresh `gcal:<email>` source, so there is nothing to prune yet; upsert-only (false).
        calendar::register_calendars(&conn, &account, "google", &inputs, false, |it| {
            old_selection.iter().any(|id| id == &it.remote_id)
        })?;
    }
    secrets::clear_google_token_for(secrets::GOOGLE_TOKEN_CALENDAR).ok();
    Ok(())
}

// --- Outlook Calendar (Microsoft Graph OAuth, per-account) ---

/// Connect an Outlook / Microsoft 365 calendar account: consent (Graph `Calendars.Read`), learn the
/// account via `/me`, store the token, and register the account + its calendars (all selected). `adding`
/// refuses an account that is linked already; `reconnect` signs a linked one in again, and no other.
#[tauri::command]
pub async fn connect_outlook_calendar(
    app: AppHandle,
    reconnect: Option<String>,
    adding: Option<bool>,
) -> Result<calendar::CalendarAccount> {
    require_vault_owner(&app)?;
    let reconnect = saved_project_account(reconnect);
    do_connect_outlook_calendar(&app, reconnect, adding == Some(true), None).await
}

/// `part` as for Google ([`do_connect_google_calendar`]).
pub(super) async fn do_connect_outlook_calendar(
    app: &AppHandle,
    reconnect: Option<String>,
    adding: bool,
    part: Option<microsoft::Token>,
) -> Result<calendar::CalendarAccount> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let editing = part
        .as_ref()
        .and_then(|t| t.scope.as_deref())
        .is_some_and(outlook_editing::can_write);
    let token = match part {
        Some(part) => part,
        None => microsoft::run_consent(app, microsoft::CALENDAR_SCOPE, "Outlook Calendar").await?,
    };
    let (email, name) = outlook_calendar::me_account(&token).await?;
    if let Some(expected) = reconnect.filter(|e| !e.eq_ignore_ascii_case(email.trim())) {
        return Err(wrong_microsoft_account(&expected, &email));
    }
    // Normalise the account identity so a differently-cased reconnect doesn't duplicate the account
    // (Graph's `mail`/`userPrincipalName` casing can vary); keep `name` for the human-readable label.
    let email = email.trim().to_lowercase();
    let token_key = outlook_calendar::account_token_key(&email);
    store_unchanged(&state, epoch, "Microsoft")?;
    let account = outlook_calendar::account_id(&email);
    only_new(
        adding,
        || calendar_linked(&*state.conn()?, "microsoft", &account),
        &email,
        "Microsoft",
    )?;
    let sign_in = NewSignIn::before_save(
        &*state.conn()?,
        &token_key,
        secrets::get_microsoft_token_for,
        secrets::clear_microsoft_token_for,
    )?;
    microsoft::save_consented_token(&token_key, &token).await?;
    let written = async {
        let (raw, _) = outlook_calendar::list_calendars(&token_key).await?;
        // As `connect_onedrive`: the key's refresh lock, then the DB guard, so no Disconnect can land
        // between the check that the sign-in is still saved and the row.
        let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Microsoft")?;
        microsoft::require_sign_in(&token_key)?;
        calendar::upsert_source(&conn, &account, "microsoft", Some(&email), &name)?;
        // A sign-in that asked for reading only turns editing off with it, as for Google.
        outlook_editing::set_choice(&conn, &email, editing.then_some(Choice::On))?;
        // Upsert-only on connect (never prune); the first `sync_calendar` reconcile prunes off a complete list.
        calendar::register_calendars(&conn, &account, "microsoft", &raw, false, |_| true)?;
        calendar::list_sources(&conn, Some("microsoft"))?
            .into_iter()
            .find(|a| a.id == account)
            .ok_or_else(|| Error::Other("the account registration could not be read back".into()))
    }
    .await;
    sign_in.settle_locked(&state, written).await
}

/// Turn on editing for one connected Outlook calendar account: Microsoft's own sign-in, asking for
/// reading and changing calendars together ([`microsoft::calendar_edit_scope`]), and with `shared` the
/// calendars others let the account change too. Nothing is saved
/// unless the account the user signed in with is this one. A sign-in that came back without the
/// permission to change events (a work account's administrator can hold it back) leaves the one PM had.
#[tauri::command]
pub async fn enable_outlook_editing(
    app: AppHandle,
    window: tauri::Window,
    email: String,
    shared: Option<bool>,
) -> Result<EditingStatus> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let email = email.trim().to_string();
    let account = outlook_calendar::account_id(&email);
    let connected = |conn: &rusqlite::Connection| -> Result<bool> {
        Ok(calendar::list_sources(conn, Some("microsoft"))?
            .iter()
            .any(|a| a.id == account))
    };
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    if !connected(&*state.conn()?)? {
        return Err(Error::Other(
            "Connect this Outlook calendar account first.".into(),
        ));
    }
    let token_key = outlook_calendar::account_token_key(&email);
    let asks_shared = shared == Some(true);
    // Asked again, a sign-in keeps what an earlier one let PM do.
    let had_shared = microsoft::token_scope(&token_key)?
        .is_some_and(|scope| outlook_editing::can_write_shared(&scope));
    let token = microsoft::run_consent(
        &app,
        &microsoft::calendar_edit_scope(asks_shared || had_shared),
        "Outlook Calendar editing",
    )
    .await?;
    let (signed_in_as, _) = outlook_calendar::me_account(&token).await?;
    if !outlook_editing::same_account(&email, &signed_in_as) {
        let signed_in_as = signed_in_as.trim();
        return Err(Error::Other(format!(
            "You chose {email} but signed in as {signed_in_as}, so nothing changed. Pick the same \
             account on Microsoft's page."
        )));
    }
    let granted = token.scope.as_deref().unwrap_or_default();
    if asks_shared && !outlook_editing::can_write_shared(granted) {
        return Err(Error::Other(
            "Microsoft didn't give PM permission to change calendars shared with this account, so \
             nothing changed. A work or school account may need its administrator to allow it."
                .into(),
        ));
    }
    if !outlook_editing::can_write(granted) {
        return Ok(EditingStatus::Off);
    }
    // One step, as `enable_calendar_editing`: the key's refresh lock, then the DB guard.
    {
        let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Microsoft")?;
        if !connected(&conn)? {
            return Err(Error::Other(
                "This account was disconnected while Microsoft was asking, so PM didn't keep the \
                 sign-in."
                    .into(),
            ));
        }
        microsoft::save_token(&token_key, &token)?;
        outlook_editing::set_choice(&conn, &email, Some(Choice::On))?;
    }
    if asks_shared {
        // What the account may do on each calendar changed with the permission.
        let (raw, _) = outlook_calendar::list_calendars(&token_key).await?;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Microsoft")?;
        calendar::register_calendars(&conn, &account, "microsoft", &raw, false, |_| true)?;
    }
    // For the editor the user opens next; a sync would read them later.
    refresh_categories(&app, BTreeSet::from([account.as_str()])).await;
    Ok(EditingStatus::On)
}

/// Switch editing off (`paused`) or back on for an Outlook account that has it turned on, without
/// asking Microsoft, as [`set_calendar_editing_paused`].
#[tauri::command]
pub fn set_outlook_editing_paused(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    email: String,
    paused: bool,
) -> Result<EditingStatus> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let choice = if paused { Choice::Paused } else { Choice::On };
    {
        let conn = state.conn()?;
        if outlook_editing::choice(&conn, &email)?.is_none() {
            return Err(Error::Other(
                "Editing isn't turned on for this account.".into(),
            ));
        }
        outlook_editing::set_choice(&conn, &email, Some(choice))?;
    }
    Ok(outlook_editing::status_of(
        Some(choice),
        &outlook_calendar::account_token_key(&email),
    ))
}

/// Turn editing on or off for an Apple account whose calendars PM has. Nothing is asked of Apple: the
/// app-specific password PM holds can change calendars already, so the choice is all there is
/// ([`icloud_editing`]).
#[tauri::command]
pub fn set_icloud_calendar_editing(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, AppState>,
    apple_id: String,
    on: bool,
) -> Result<EditingStatus> {
    require_calendar_window(&window)?;
    require_vault_owner(&app)?;
    let conn = state.conn()?;
    if !calendar_icloud::has_calendar(&conn, &apple_id)? {
        return Err(Error::Other(
            "Turn on Calendar for this Apple account first.".into(),
        ));
    }
    let choice = if on { Choice::On } else { Choice::Paused };
    icloud_editing::set_choice(&conn, &apple_id, Some(choice))?;
    Ok(icloud_editing::status(Some(choice)))
}

/// Disconnect one Outlook calendar account, its editing with it.
#[tauri::command]
pub async fn disconnect_outlook_calendar(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
) -> Result<()> {
    require_vault_owner(&app)?;
    let epoch = state.store_epoch();
    let token_key = outlook_calendar::account_token_key(&email);
    // As the Google sibling: a refresh in flight must not save a sign-in (one that may change
    // calendars) back after the delete.
    let _refresh = crate::oauth_loopback::refresh_lock(&token_key).await;
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    // Clear the token first and propagate a real failure, then drop the source: removing the DB row
    // before an un-clearable token would orphan the token.
    secrets::clear_microsoft_token_for(&token_key)?;
    calendar::remove_source(&conn, &outlook_calendar::account_id(&email))?;
    outlook_editing::set_choice(&conn, &email, None)?;
    Ok(())
}

// --- iCal subscriptions — the no-OAuth path (works under Advanced Protection) ---

/// Subscribed feeds without their secret URLs, for Settings.
#[tauri::command]
pub fn list_ics_feeds() -> Result<Vec<IcsFeedInfo>> {
    calendar::feed_infos()
}

/// The subscriptions that show the same events as a linked iCloud calendar, for Settings to point
/// out ([`calendar::feed_duplicates`]). Reads the feed list and PM's own tables: no network, and
/// nothing is removed.
#[tauri::command]
pub fn list_duplicate_feeds(state: State<'_, AppState>) -> Result<Vec<calendar::FeedDuplicate>> {
    // The keychain before the guard: it can wait on an unlock prompt.
    let feeds = calendar::icloud_feed_ids(&calendar::load_feeds()?);
    calendar::feed_duplicates(&*state.conn()?, &feeds)
}

/// Add an iCal subscription and sync it immediately. `provider` tags it (`apple`/`outlook`/`other`,
/// defaulting to `other` when omitted). Persists nothing until the feed fetches cleanly, so a broken
/// URL leaves nothing behind.
#[tauri::command]
pub async fn add_ics_feed(
    app: AppHandle,
    label: String,
    url: String,
    provider: Option<String>,
) -> Result<()> {
    let provider = provider.unwrap_or_else(|| "other".to_string());
    let feed = calendar::build_feed(&label, &url, &provider)?;
    // Resolve the user's zone (for floating/all-day ICS times) and the live band under a short lock,
    // then drop it before the network sync (rule #4). A feed is one download, so its whole history
    // comes with it.
    let epoch = app.state::<AppState>().store_epoch();
    let (tz, live) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        (resolve_zone(&conn), calendar::live_band(&conn)?)
    };
    let band = feed_band(&live);
    let (events, complete) = calendar::sync_feed(&feed, &band, tz).await?;
    let now = chrono::Utc::now();
    let band = band.of_feed_listing(
        feed_listing(&events),
        now,
        crate::clock::today_in_at(tz, now),
    );
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    state.check_same_vault(epoch)?;
    calendar::save_new_feed(&feed)?;
    calendar::register_feed_source(&conn, &feed)?;
    calendar::replace_band(&conn, &feed.id, &band, &events, complete)?;
    // "Last synced" means "last COMPLETE sync": a feed that parsed only partly is still added (the
    // events it gave are real), but stamping it clean would claim a picture we don't have.
    if complete {
        calendar::set_last_sync(&conn)?;
        calendar::set_source_synced(&conn, &feed.id)?;
    } else {
        calendar::set_source_state(&conn, &feed.id, "error")?;
    }
    Ok(())
}

/// Remove a feed, its registry rows, and its mirrored events.
#[tauri::command]
pub fn remove_ics_feed(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<()> {
    // Only a subscription: an account's calendars go by their own command, which lets go of its
    // password too.
    if !id.starts_with("ics:") {
        return Err(Error::Other("That isn't a calendar subscription.".into()));
    }
    calendar::remove_feed(&*state.conn()?, &id)?;
    // Its events left the mirror: open views, the pop-out Calendar among them, re-read.
    announce_synced(&app, vec![id]);
    Ok(())
}

/// Store the user's BYO Google "Desktop app" client credentials (keychain only).
#[tauri::command]
pub fn set_google_client(app: AppHandle, client_id: String, client_secret: String) -> Result<()> {
    require_vault_owner(&app)?;
    let id = client_id.trim();
    let secret = client_secret.trim();
    if id.is_empty() || secret.is_empty() {
        return Err(Error::Other(
            "Both the Client ID and Client secret are required.".into(),
        ));
    }
    secrets::set_google_client(id, secret)
}

/// The Google accounts PM already holds an own Cloud project for (Advanced Protection), so connecting
/// such an account to another Google service can reuse it instead of asking for the project again.
/// Emails only — never the client id or secret.
#[tauri::command]
pub fn google_saved_projects(state: State<'_, AppState>) -> Result<Vec<String>> {
    let emails = {
        let conn = state.conn()?;
        google_account_emails(&conn)?
    };
    // One entry per person, in the first spelling whose lookup resolves — that exact string is what
    // the connect passes back, so it must be one the lookup can find.
    let mut saved: Vec<String> = Vec::new();
    for email in emails {
        if saved.iter().any(|s| s.eq_ignore_ascii_case(&email)) {
            continue;
        }
        if secrets::get_google_client_for_account(&email)?.is_some() {
            saved.push(email);
        }
    }
    Ok(saved)
}

/// One stored Google token in the dev grant report.
#[cfg(debug_assertions)]
#[derive(Serialize)]
pub struct GrantReportRow {
    /// The keychain key: which service, and which account.
    pub token_key: String,
    /// Granted scopes, without Google's URL prefix (`calendar.readonly`, `drive.file`, …).
    pub scopes: Vec<String>,
    /// Which client minted it: `own`, `shared`, `gone` (no longer saved) or `unrecorded`.
    pub client: &'static str,
}

/// Dev builds only: what Google granted each stored Google token, for the live tests of how Google
/// merges an account's grants (#884's L-U: does a Drive or backup consent pick up the calendar write
/// scope?). Never a token, a client id or a secret. From the devtools console:
/// `await window.__TAURI_INTERNALS__.invoke("dev_google_grant_report")`.
#[cfg(debug_assertions)]
#[tauri::command]
pub fn dev_google_grant_report(state: State<'_, AppState>) -> Result<Vec<GrantReportRow>> {
    let keys = {
        let conn = state.conn()?;
        let mut keys = Vec::new();
        for email in google_account_emails(&conn)? {
            keys.extend(google_grant_token_keys(&conn, &email)?);
        }
        keys.sort();
        keys.dedup();
        keys
    };
    let mut rows = Vec::new();
    for token_key in keys {
        if let Some((scopes, client)) = google::grant_summary(&token_key)? {
            rows.push(GrantReportRow {
                token_key,
                scopes,
                client,
            });
        }
    }
    Ok(rows)
}

/// Forget the Google client credentials. The client is shared by every Google service, so this
/// invalidates them all: drop each Calendar account + every Drive account and the events/items they
/// mirror (ICS/Outlook events, which don't depend on this client, are kept), and every Contacts
/// sign-in and its settings (the people in PM and their links to Google stay), and every Gmail mailbox
/// with PM's copy of it.
///
/// Owner-only, like every connector removal: on a shared vault a joiner would drop the owner's rows
/// while the owner's tokens stayed live in the owner's keychain.
///
/// Each account's sign-in is cleared before its row, and a keychain failure stops the clear with
/// that account still listed. PM finds tokens only through these rows and the backup setting, so a
/// row dropped over a token that wouldn't clear stranded a live sign-in no disconnect, and not even
/// "Remove PM data", could reach (#893). Nothing is revoked at Google: this forgets the client on this
/// device, as before.
///
/// What PM indexed of Google Drive goes with the accounts, as when one is disconnected
/// ([`super::connectors::disconnect_drive`]), so this too is refused while Drive is being read and runs
/// off the main thread.
#[tauri::command]
pub async fn clear_google_client(app: AppHandle, state: State<'_, AppState>) -> Result<()> {
    require_vault_owner(&app)?;
    let _claim = super::connectors::claim_disconnect(&state).await?;
    let epoch = state.store_epoch();
    let worker = app.clone();
    spawn_blocking_result("google clear", move || {
        let state = worker.state::<AppState>();
        let hold = state.hold_same_vault(crate::vault::hold::HeldFor::AMoment, epoch)?;
        let conn = state.conn()?;
        state.manifest_io()?;
        let mut leftovers = Vec::new();
        let cleared = forget_every_google_account(&conn, &mut leftovers);
        drop(conn);
        // Also after a failure half-way: the accounts before it are out.
        if !leftovers.is_empty() {
            let forget = |id| crate::duplicates::forget_document(&worker, id);
            super::archivist::tidy_after_delete(&forget, &hold, leftovers);
        }
        state.sync_index_only();
        cleared
    })
    .await
}

/// The store's and the keychain's half of [`clear_google_client`]. What the deleted documents leave
/// outside the store goes to `leftovers`.
fn forget_every_google_account(
    conn: &rusqlite::Connection,
    leftovers: &mut Vec<super::archivist::Leftover>,
) -> Result<()> {
    for acc in calendar::list_sources(conn, Some("google"))? {
        if let Some(email) = &acc.email {
            secrets::clear_google_token_for(&google_calendar_token_key(email))?;
            // Also drop any per-account (Advanced-Protection) client secret, else it's orphaned in
            // the keychain with no UI path to remove it and a later reconnect reuses the stale creds.
            secrets::clear_google_client_for_account(email)?;
        }
        calendar::remove_source(conn, &acc.id)?;
    }
    // Any not-yet-migrated legacy token.
    secrets::clear_google_token_for(google::CALENDAR_TOKEN_KEY).ok();
    // Contacts: each linked account's sign-in goes before its row, as above. Never a person or a
    // link: the people stay in PM, linked and shown "Not syncing", and linking again matches by
    // Google's id.
    for email in contacts_accounts::linked_emails(conn)? {
        secrets::clear_google_token_for(&contacts_accounts::token_key(&email))?;
        secrets::clear_google_client_for_account(&email)?;
        contacts_accounts::remove_source(conn, &email)?;
    }
    contacts_accounts::clear_all(conn)?;
    // The mail: each mailbox's sign-in before its row, and PM's copy of it goes with the row.
    super::mail_google::forget_all(conn)?;
    super::health::forget_all(conn)?;
    calendar_editing::clear_all(conn)?;
    calendar::clear_account_settings(conn)?;
    for email in drive::account_emails(conn)? {
        // Every Drive account is going: nothing is left to keep a sign-in alive for.
        leftovers.extend(super::connectors::remove_drive_account(
            conn,
            &email,
            drive::Credentials::Forget,
        )?);
    }
    // A backup-only account has no Drive row, so the loop above never saw its sign-in. Clear it before
    // the destination below forgets which account it was.
    if let Some(backup) = crate::backup::schedule::gdrive_account(conn)? {
        secrets::clear_google_token_for(&drive::account_token_key(&backup))?;
        secrets::clear_google_client_for_account(&backup)?;
    }
    // F-38: the Google-Drive BACKUP destination rides on this same client, so tearing the client down
    // must also disable it — otherwise the schedule keeps `gdrive_enabled` pointed at a now-tokenless
    // account and every scheduled backup fails on it (eprintln-only, invisible on a GUI build).
    crate::backup::schedule::clear_gdrive_destination(conn)?;
    secrets::clear_google_client()?;
    // Drop events for the now-removed Google calendars; selected ICS/Outlook events are kept.
    let active: Vec<String> = calendar::selected_calendars(conn)?
        .into_iter()
        .map(|c| c.id)
        .collect();
    calendar::prune_unselected(conn, &active)
}

// --- shared sync over every provider ---

/// One calendar's pass, as [`sync_one_calendar`] reports it.
struct SyncedOne {
    /// How many events the fetch saw.
    count: usize,
    /// The fetch's own verdict on whether it saw the whole calendar; gates the mirror's delete half
    /// and the caller's state stamp.
    complete: bool,
    /// Google's clock when it answered (Google calendars only), for the change check.
    server_time: Option<chrono::DateTime<chrono::Utc>>,
}

/// An iCal feed's band for a sync: its whole history and the live band, as the feed is one download
/// whatever is asked of it ([`calendar::Band::through_live`]).
fn feed_band(live: &calendar::Band) -> calendar::Band {
    match live.to {
        Some(to) => calendar::Band::through_live(to),
        None => *live,
    }
}

/// How a calendar's events are fetched, by its provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fetch {
    /// Google's events API, a band at a time.
    Google,
    /// Microsoft Graph, a band at a time.
    Microsoft,
    /// An iCal subscription: one download of its URL from the keychain.
    Feed,
    /// iCloud: read whole from PM's copy of the calendar, which its account's turn keeps up to date
    /// ([`icloud_turn`]).
    Icloud,
}

/// The one provider dispatch, exhaustive: a provider PM doesn't know is an error, never taken for a
/// feed (it would only fail later, saying it has no stored URL).
fn fetch_of(cal: &calendar::Calendar) -> Result<Fetch> {
    match cal.provider.as_str() {
        "google" => Ok(Fetch::Google),
        "microsoft" => Ok(Fetch::Microsoft),
        calendar_icloud::PROVIDER => Ok(Fetch::Icloud),
        p if calendar::FEED_PROVIDERS.contains(&p) => Ok(Fetch::Feed),
        _ => Err(Error::Other(
            "PM can't read this kind of calendar. Remove it in Connectors, then add it again."
                .into(),
        )),
    }
}

/// Whether a calendar's events come as a whole listing at every sync, as a feed's do (and iCloud's,
/// read from PM's copy): it is read whole whatever band is asked, its listing says where its old
/// rows went, and it has no history of its own to download. A provider PM doesn't know is not one
/// (its fetch is refused, [`fetch_of`]).
fn whole_listing(cal: &calendar::Calendar) -> bool {
    cal.provider == calendar_icloud::PROVIDER
        || calendar::FEED_PROVIDERS.contains(&cal.provider.as_str())
}

/// A feed download's events as [`calendar::Band::of_feed_listing`] reads them.
fn feed_listing(events: &[CalendarEvent]) -> impl Iterator<Item = (&str, Option<&str>, bool)> {
    events
        .iter()
        .map(|e| (e.start.as_str(), e.end.as_deref(), e.recurring))
}

/// What a download of one band of a calendar listed, not yet written anywhere.
struct Listing {
    events: Vec<CalendarEvent>,
    /// The fetch's own verdict on whether it saw the whole band.
    complete: bool,
    /// Google's clock when it answered the first page (Google only).
    server_time: Option<chrono::DateTime<chrono::Utc>>,
}

/// Download one band of a Google or Outlook calendar: the network half alone, with nothing locked and
/// nothing written.
async fn fetch_listing(
    cal: &calendar::Calendar,
    band: &calendar::Band,
    max_pages: usize,
) -> Result<Listing> {
    let email = calendar::account_email_of(&cal.source_id)
        .ok_or_else(|| Error::Other(format!("bad calendar source id: {}", cal.source_id)))?;
    let remote = cal.remote_id.as_deref().unwrap_or(&cal.id);
    if cal.provider == "google" {
        let key = google_calendar_token_key(&email);
        let fetched = calendar::fetch_events(&key, &cal.id, remote, band, max_pages).await?;
        return Ok(Listing {
            events: fetched.events,
            complete: fetched.complete,
            server_time: fetched.server_time,
        });
    }
    let key = outlook_calendar::account_token_key(&email);
    let (events, complete) =
        outlook_calendar::fetch_events(&key, &cal.id, remote, &cal.facts, band, max_pages).await?;
    Ok(Listing {
        events,
        complete,
        server_time: None,
    })
}

/// Pull one band of a single selected calendar's events (provider-dispatched) and write them to the
/// mirror, comparing them with what it holds there ([`calendar::replace_band`]). At most `max_pages`
/// pages for Google and Outlook ([`calendar::MAX_PAGES`], [`calendar::HISTORY_PAGES`]). Never holds
/// the DB lock across the fetch (rule #4).
async fn sync_one_calendar(
    app: &AppHandle,
    cal: &calendar::Calendar,
    feed_by_id: &std::collections::HashMap<String, calendar::IcsFeed>,
    band: &calendar::Band,
    max_pages: usize,
    tz: chrono_tz::Tz,
) -> Result<SyncedOne> {
    // Taken before the fetch: only a fetch that began after a save may settle it (rule R4).
    let fetch_started = std::time::Instant::now();
    let Listing {
        events,
        complete,
        server_time,
    } = match fetch_of(cal)? {
        Fetch::Google | Fetch::Microsoft => fetch_listing(cal, band, max_pages).await?,
        // An iCal subscription: its source id is the feed id.
        Fetch::Feed => {
            let feed = feed_by_id.get(&cal.source_id).ok_or_else(|| {
                Error::Other(format!(
                    "calendar subscription {} has no stored URL",
                    cal.source_id
                ))
            })?;
            let (events, complete) = calendar::sync_feed(feed, band, tz).await?;
            Listing {
                events,
                complete,
                server_time: None,
            }
        }
        // iCloud: the months further ahead come from PM's copy alone, with no download. (A sync goes
        // by account: `icloud_turn`.)
        Fetch::Icloud => {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            let edit = &state.calendar_edit;
            let read = icloud_turn::mirror_copy(&conn, edit, cal, band, tz, fetch_started)?;
            let (count, complete) = read.unwrap_or_default();
            return Ok(SyncedOne {
                count,
                complete,
                server_time: None,
            });
        }
    };
    let count = events.len();
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    mirror_listing(
        &conn,
        &state.calendar_edit,
        cal,
        band,
        tz,
        events,
        complete,
        fetch_started,
    )?;
    Ok(SyncedOne {
        count,
        complete,
        server_time,
    })
}

/// Write what a fetch of `band` listed into the mirror. The caller holds the DB lock.
#[allow(clippy::too_many_arguments)]
pub(crate) fn mirror_listing(
    conn: &rusqlite::Connection,
    edit: &super::CalendarEditState,
    cal: &calendar::Calendar,
    band: &calendar::Band,
    tz: chrono_tz::Tz,
    events: Vec<CalendarEvent>,
    complete: bool,
    fetch_started: std::time::Instant,
) -> Result<()> {
    // A feed asked for its whole history speaks for what's to come, and back only as far as it
    // shows it keeps (`Band::of_feed_listing`): one that publishes a window mustn't take history
    // with it. The events it lists by UID say where their other rows went: a series is the whole of
    // itself at any date, and a one-off listed at another time was moved, from the start of today
    // (`clear_unlisted_uid_rows`). Neither reaches past `band.to`: the months loaded further ahead
    // aren't in this listing. (iCloud says which events changed or went, so its older rows leave
    // with its copy, `calendar_icloud::sync`.)
    let band = if whole_listing(cal) && band.from.is_none() {
        let now = chrono::Utc::now();
        let band = band.of_feed_listing(
            feed_listing(&events),
            now,
            crate::clock::today_in_at(tz, now),
        );
        if complete {
            calendar::clear_unlisted_uid_rows(conn, &cal.id, &events, band.day_from, band.to)?;
        }
        band
    } else {
        *band
    };
    write_fetched_events(conn, edit, cal, &band, events, complete, fetch_started)
}

// --- iCloud (read-only) ----------------------------------------------------------------------------------

/// The app's store for an iCloud pass: the DB guard for one call at a time, refused once the open
/// vault is no longer the one the pass started in.
struct OpenStore<'a> {
    app: &'a AppHandle,
    epoch: u64,
}

impl calendar_icloud::Db for OpenStore<'_> {
    fn with<R>(&self, f: impl FnOnce(&rusqlite::Connection) -> Result<R>) -> Result<R> {
        let state = self.app.state::<AppState>();
        let conn = state.conn()?;
        if state.store_epoch() != self.epoch {
            return Err(Error::Other(
                "The vault changed while iCloud was answering.".into(),
            ));
        }
        f(&conn)
    }
}

/// Look for changes in iCloud calendars, cheaply: one request per Apple account lists each
/// calendar's version, and only a calendar that moved since it was last applied is read
/// ([`icloud_turn::check_account`]). The webview calls this every two minutes while PM's window is on
/// screen, and on focus. Like Google's check it never waits behind a sync.
#[tauri::command]
pub async fn check_icloud_calendars(app: AppHandle) -> Result<CalendarCheck> {
    let state = app.state::<AppState>();
    let Ok(_single) = state.calendar_edit.sync_lock.try_lock() else {
        return Ok(CalendarCheck::default());
    };
    let mut go = false;
    note_fresh(&app, |f| go = f.icloud.begin_check(Instant::now()));
    if !go {
        return Ok(CalendarCheck::default());
    }
    let epoch = state.store_epoch();
    let store = OpenStore { app: &app, epoch };
    let (accounts_before, accounts, calendars, live, tz) = {
        let conn = state.conn()?;
        let mut calendars = calendar::selected_calendars(&conn)?;
        calendars.retain(|c| c.provider == calendar_icloud::PROVIDER);
        (
            icloud_states(&conn)?,
            calendar::list_sources(&conn, Some(calendar_icloud::PROVIDER))?,
            calendars,
            calendar::live_band(&conn)?,
            resolve_zone(&conn),
        )
    };
    let band = feed_band(&live);
    let mut report = CalendarCheck::default();
    let mut fresh_sources: Vec<String> = Vec::new();
    for account in accounts {
        let mine: Vec<&calendar::Calendar> = calendars
            .iter()
            .filter(|c| c.source_id == account.id)
            .collect();
        let client = || calendar_icloud::client_for(account.email.as_deref().unwrap_or_default());
        let edit = &state.calendar_edit;
        let checked =
            icloud_turn::check_account(&store, edit, epoch, &account, &mine, client, &band, tz)
                .await;
        if checked.asked {
            report.checked += mine.len();
        }
        if checked.whole && !checked.wrote.is_empty() {
            fresh_sources.push(account.id.clone());
        }
        report.fetched.extend(checked.wrote);
    }
    // `accounts_before` is as this check found them.
    let moved = icloud_states(&*state.conn()?)? != accounts_before;
    if !report.fetched.is_empty() {
        let conn = state.conn()?;
        // As after a sync: a calendar unticked or removed while it was read keeps none of it.
        let active: Vec<String> = calendar::selected_calendars(&conn)?
            .into_iter()
            .map(|c| c.id)
            .collect();
        calendar::prune_unselected(&conn, &active)?;
        report.fetched.retain(|id| active.contains(id));
        for source in &fresh_sources {
            calendar::touch_source_synced_if_ok(&conn, source)?;
        }
        briefing::nudge(&state);
    }
    if moved && report.fetched.is_empty() {
        tell_views(&app, Vec::new());
    }
    announce_synced(&app, report.fetched.clone());
    Ok(report)
}

/// Write one calendar's fetch of `band` into the mirror, through the saves of the last ten minutes: a
/// fetch that began before a save can't put the old version back (rule R4). The caller holds the DB
/// lock, and the recent writes are locked inside it (lock order: the DB, then the recent writes).
///
/// Every fetch but history's takes the sync lock, so they run one at a time (history's is written by
/// [`write_slow_listing`]). A save is settled only by a fetch of a band that holds it (seen there, or missing from a complete listing of it): a live fetch that
/// rightly doesn't list last year's saved event leaves the save's protection in place for history's
/// fetch, which may lag behind it. A deleted row's start isn't kept, so its entry settles only by
/// being seen restored, or expires.
fn write_fetched_events(
    conn: &rusqlite::Connection,
    edit: &super::CalendarEditState,
    cal: &calendar::Calendar,
    band: &calendar::Band,
    events: Vec<CalendarEvent>,
    complete: bool,
    fetch_started: std::time::Instant,
) -> Result<()> {
    let (rows, mut deletes) =
        lay_saves_over(conn, edit, cal, band, events, complete, fetch_started)?;
    let (rows, gone) = super::calendar_edit::lay_waiting_over(conn, &cal.id, band, rows)?;
    deletes.extend(gone);
    calendar::replace_band(conn, &cal.id, band, &rows, complete)?;
    if !deletes.is_empty() {
        calendar::apply_write_effect(conn, &cal.id, &[], &deletes)?;
    }
    Ok(())
}

/// Write what a history download listed. Unlike every other fetch it ran without the sync lock, for
/// minutes at a time, so the mirror may have moved on since it began: `before` is what the mirror held
/// then, and what changed there since is newer than the listing and stays
/// ([`crate::calendar_write::reconcile::keep_newer`]). The caller holds the sync lock, and the DB lock.
#[allow(clippy::too_many_arguments)]
fn write_slow_listing(
    conn: &rusqlite::Connection,
    edit: &super::CalendarEditState,
    cal: &calendar::Calendar,
    band: &calendar::Band,
    before: &RowVersions,
    events: Vec<CalendarEvent>,
    complete: bool,
    fetch_started: std::time::Instant,
) -> Result<()> {
    // The saves first: a save laid over the listing may itself be older than what the mirror holds.
    let (rows, mut deletes) =
        lay_saves_over(conn, edit, cal, band, events, complete, fetch_started)?;
    let now = calendar::row_versions(conn, &cal.id)?;
    let (rows, keep) = crate::calendar_write::reconcile::keep_newer(band, before, &now, rows);
    let (rows, gone) = super::calendar_edit::lay_waiting_over(conn, &cal.id, band, rows)?;
    deletes.extend(gone);
    calendar::replace_band_keeping(conn, &cal.id, band, &rows, complete, &keep)?;
    if !deletes.is_empty() {
        calendar::apply_write_effect(conn, &cal.id, &[], &deletes)?;
    }
    Ok(())
}

/// A fetch's rows with the recent saves laid over them, and the rows to delete by name.
fn lay_saves_over(
    conn: &rusqlite::Connection,
    edit: &super::CalendarEditState,
    cal: &calendar::Calendar,
    band: &calendar::Band,
    events: Vec<CalendarEvent>,
    complete: bool,
    fetch_started: std::time::Instant,
) -> Result<(Vec<CalendarEvent>, Vec<String>)> {
    let mut recent = edit
        .recent
        .lock()
        .map_err(|_| Error::Other("recent writes lock poisoned".into()))?;
    recent.read_back(conn, Stamp::now())?;
    if recent.is_empty() {
        return Ok((events, Vec::new()));
    }
    let holds = |start: Option<&str>| match start {
        Some(start) => band.holds(start),
        None => band.from.is_none() && band.to.is_none(),
    };
    let merged = recent.merge_band(
        &cal.id,
        events,
        complete,
        fetch_started,
        Stamp::now(),
        holds,
    );
    recent.write_down(conn)?;
    Ok((merged.rows, merged.deletes))
}

/// What a history pass did for one calendar.
#[derive(Debug, PartialEq, Eq)]
enum HistoryPass {
    /// Nothing to do (an iCal feed, whose history comes with every sync; or one already up to date).
    Unchanged,
    /// History was fetched and written.
    Fetched,
}

/// Whether what Google says changed reaches a calendar's history, so that it must be fetched again. More
/// than a page changed (`more`): rather than read every page, yes.
fn changes_reach_history(
    conn: &rusqlite::Connection,
    cal: &calendar::Calendar,
    live_from: chrono::DateTime<chrono::Utc>,
    changes: &[calendar::Changed],
    more: bool,
) -> bool {
    use crate::calendar_history as history;
    more || history::reaches_history(changes, |c| {
        calendar::held_of(conn, &cal.id, live_from, c).unwrap_or(history::Held {
            before: true,
            ..Default::default()
        })
    })
}

/// Download one band of a calendar's history and write it: the download with nothing locked, the
/// writing under the sync lock ([`write_slow_listing`]). `None` when the calendar was unticked or
/// removed meanwhile (also when it was ticked again since: `had_marker` says whether PM knew this
/// history when the pass began, and unticking forgets it). Nothing is written then, and the next sync
/// starts from what is there.
async fn write_history_band(
    app: &AppHandle,
    cal: &calendar::Calendar,
    band: &calendar::Band,
    had_marker: bool,
) -> Result<Option<SyncedOne>> {
    let state = app.state::<AppState>();
    let before = calendar::row_versions(&*state.conn()?, &cal.id)?;
    // After the rows were read: a save landing in between shows as a change to them.
    let fetch_started = Instant::now();
    let listing = fetch_listing(cal, band, calendar::HISTORY_PAGES).await?;
    let _single = state.calendar_edit.sync_lock.lock().await;
    let conn = state.conn()?;
    if !history_still_wanted(&conn, &cal.id, had_marker)? {
        return Ok(None);
    }
    let done = SyncedOne {
        count: listing.events.len(),
        complete: listing.complete,
        server_time: listing.server_time,
    };
    write_slow_listing(
        &conn,
        &state.calendar_edit,
        cal,
        band,
        &before,
        listing.events,
        listing.complete,
        fetch_started,
    )?;
    Ok(Some(done))
}

/// Whether a history download may still be written: the calendar is ticked, and wasn't unticked since
/// the pass began (which forgets a history PM knew).
fn history_still_wanted(
    conn: &rusqlite::Connection,
    calendar_id: &str,
    had_marker: bool,
) -> Result<bool> {
    let ticked = calendar::selected_calendars(conn)?
        .iter()
        .any(|c| c.id == calendar_id);
    Ok(ticked && (!had_marker || calendar::history_state(conn, calendar_id)?.is_some()))
}

/// Bring one calendar's history (everything before the live band) up to date, after its live band
/// has been fetched: download it whole the first time and when a save of PM's own left it behind;
/// for Google, otherwise ask Google what changed since it was last known whole and fetch it again only
/// when a change reaches it ([`crate::calendar_history::reaches_history`]); for Outlook, which has no
/// cheap check, fetch it again once a day, in slices ([`crate::calendar_history::outlook_slices`]).
///
/// The download can take minutes, so it runs without the sync lock, and changes from Google, a Refresh
/// and the months further ahead go on arriving meanwhile. Only writing what it listed takes the lock
/// ([`write_history_band`]). Runs under the history lock ([`sync_histories`]), so two downloads of one
/// history never meet; never called with the sync lock held.
async fn sync_history(
    app: &AppHandle,
    cal: &calendar::Calendar,
    live: &calendar::Band,
) -> Result<HistoryPass> {
    use crate::calendar_history::{self as history, Next};
    let Some(live_from) = live.from else {
        return Ok(HistoryPass::Unchanged);
    };
    if whole_listing(cal) {
        return Ok(HistoryPass::Unchanged);
    }
    let state_now = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        calendar::history_state(&conn, &cal.id)?
    };
    // The marks a save had left when this began: one landing while it runs keeps history stale.
    let seen_marks = state_now.as_ref().map_or(0, |s| s.marks);
    let google = cal.provider == "google";
    // A marker with no history behind it (an older PM on the same data wrote only its window back)
    // is fetched like a first download, whatever the marker says; at most once a day when that fetch
    // keeps failing ([`history::owed_fetch`]). One written before rows were counted, over history
    // that is held, costs no fetch: it's counted instead.
    let owed = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let owed = calendar::history_owed_now(&conn, &cal.id, state_now.as_ref(), live_from);
        if owed == history::Owed::No && state_now.as_ref().is_some_and(|s| s.rows_before.is_none())
        {
            calendar::set_history_counted(&conn, &cal.id, live_from)?;
        }
        owed
    };
    let owed_now = history::owed_fetch(owed, state_now.as_ref(), chrono::Utc::now());
    if owed.hollow_marker() && owed_now {
        eprintln!(
            "calendar: a calendar's history marker had nothing behind it ({}); downloading its history again",
            if owed == history::Owed::Vanished {
                "the rows were gone"
            } else {
                "written before PM counted"
            }
        );
    }
    // When a Google check found nothing reaching history: Google's time for it, to count from next.
    let mut checked_at = None;
    let fetch = if owed_now {
        true
    } else if owed.is_owed() {
        // Owed, but tried within the day: only a save of PM's own (stale) asks again before then.
        state_now.as_ref().is_some_and(|s| s.stale)
    } else if google {
        match history::next_step(state_now.as_ref()) {
            Next::Fetch => true,
            Next::Check(since) => {
                let Some(email) = calendar::account_email_of(&cal.source_id) else {
                    return Ok(HistoryPass::Unchanged);
                };
                let remote = cal.remote_id.as_deref().unwrap_or(&cal.id);
                match calendar::check_for_changes(&google_calendar_token_key(&email), remote, since)
                    .await?
                {
                    calendar::Changes::TooOld => true,
                    calendar::Changes::Listed {
                        items,
                        more,
                        server_time,
                    } => {
                        let state = app.state::<AppState>();
                        let conn = state.conn()?;
                        checked_at = server_time;
                        changes_reach_history(&conn, cal, live_from, &items, more)
                    }
                }
            }
        }
    } else {
        history::outlook_due(state_now.as_ref(), chrono::Utc::now())
    };
    if !fetch {
        if let Some(at) = checked_at {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            calendar::set_history_checked(&conn, &cal.id, at, seen_marks)?;
        }
        return Ok(HistoryPass::Unchanged);
    }
    // Google in one listing; Outlook in slices of a few years, as Graph's `calendarView` may not take
    // a century at once. A slice that fails stops the pass: what came in stays, and the pass runs
    // again at the next sync.
    let bands = if google {
        vec![calendar::Band::before(live_from)]
    } else {
        history::outlook_slices(live_from)
    };
    let mut server_time = None;
    if owed.hollow_marker() {
        // Noted before the first slice: a slice that fails below leaves the rest for the next day.
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        calendar::note_history_attempt(&conn, &cal.id, chrono::Utc::now())?;
    }
    for band in &bands {
        let Some(one) = write_history_band(app, cal, band, state_now.is_some()).await? else {
            return Ok(HistoryPass::Unchanged);
        };
        server_time = server_time.or(one.server_time);
        if !one.complete {
            eprintln!(
                "calendar: a calendar's history came back incomplete; what arrived is kept, nothing removed"
            );
        }
    }
    // Google counts its next check from Google's own time of this fetch (this computer's clock can run
    // hours off, and an `updatedMin` in Google's future would hide every change), falling back to an
    // earlier Google time, then to a day ago; Outlook counts from this computer's.
    let at = if google {
        server_time
            .or(checked_at)
            .or(state_now.map(|s| s.checked_at))
            .unwrap_or_else(|| chrono::Utc::now() - chrono::TimeDelta::days(1))
    } else {
        chrono::Utc::now()
    };
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    calendar::set_history_fetched(&conn, &cal.id, at, seen_marks, live_from)?;
    Ok(HistoryPass::Fetched)
}

/// Re-fetch each connected OAuth account's calendar LIST and reconcile the registry before events are
/// pulled: a calendar created upstream appears (selected, so it shows on the Calendar tab), and a
/// calendar deleted upstream is pruned — but ONLY when the list came back provably COMPLETE, so a
/// truncated page-run or an unreachable account can never delete a real calendar (its selected/quiet
/// choices and mirrored events). Best-effort per account: a failed list fetch is skipped here, and the
/// account's state is still settled by the event-sync pass. Never holds the DB lock across a fetch
/// (rule #4). ICS feeds carry no separate list to reconcile (one feed is one calendar). A Google
/// account whose list came back also has its default event length read again, for new events. iCloud
/// accounts have a turn of their own ([`list_icloud_calendars`]).
async fn reconcile_calendar_lists(app: &AppHandle, only: Option<&[String]>) {
    let accounts: Vec<calendar::CalendarAccount> = {
        let state = app.state::<AppState>();
        let Ok(conn) = state.conn() else {
            return;
        };
        let mut v = calendar::list_sources(&conn, Some("google")).unwrap_or_default();
        v.extend(calendar::list_sources(&conn, Some("microsoft")).unwrap_or_default());
        v.retain(|acc| asked_for(only, &acc.id));
        v
    };
    for acc in accounts {
        let Some(email) = acc.email.clone() else {
            continue;
        };
        let fetched: Result<(Vec<calendar::RawCalendarInput>, bool)> = match acc.provider.as_str() {
            "google" => calendar::fetch_calendar_list(&google_calendar_token_key(&email))
                .await
                .map(|(raw, complete)| (raw.iter().map(|c| c.to_input()).collect(), complete)),
            "microsoft" => {
                outlook_calendar::list_calendars(&outlook_calendar::account_token_key(&email)).await
            }
            _ => continue,
        };
        // An unreachable account (token/refresh/list failure) is skipped, NOT pruned — the event pass
        // marks it 'unreachable'. Only a successful AND complete list may delete a vanished calendar.
        let Ok((items, complete)) = fetched else {
            continue;
        };
        {
            let state = app.state::<AppState>();
            let Ok(conn) = state.conn() else {
                continue;
            };
            let _ = calendar::register_calendars(
                &conn,
                &acc.id,
                &acc.provider,
                &items,
                complete,
                // A newly-discovered calendar is shown by default (selected); the user can untick it.
                |_| true,
            );
        }
        if acc.provider == "google" {
            // Google's default length for a new event (A28, C10b) and its Meet setting (C18b): two
            // more GETs per account beside the list's, read with no lock held. A failed read keeps
            // the last good value.
            let key = google_calendar_token_key(&email);
            let read = calendar::fetch_default_length(&key).await;
            let meet = calendar::fetch_auto_meet(&key).await;
            let state = app.state::<AppState>();
            let Ok(conn) = state.conn() else {
                continue;
            };
            // Disconnected during the read: its settings went with it, and stay gone.
            let _ = calendar::remember_default_length_if_connected(&conn, &acc.id, &email, read);
            let _ = calendar::remember_auto_meet_if_connected(&conn, &acc.id, &email, meet);
        }
    }
}

/// The first half of every Apple account's turn in a full sync ([`icloud_turn::list_for_sync`]), by
/// source id. Best-effort like the other providers' lists.
async fn list_icloud_calendars<'a>(
    store: &'a OpenStore<'a>,
    edit: &'a super::CalendarEditState,
    only: Option<&[String]>,
) -> Vec<(
    String,
    icloud_turn::Listed<'a, OpenStore<'a>, crate::dav::client::ReqwestTransport>,
)> {
    use calendar_icloud::Db;
    let accounts = store
        .with(|conn| calendar::list_sources(conn, Some(calendar_icloud::PROVIDER)))
        .unwrap_or_default();
    let mut turns = Vec::new();
    for account in accounts {
        if !asked_for(only, &account.id) {
            continue;
        }
        let client = || calendar_icloud::client_for(account.email.as_deref().unwrap_or_default());
        let listed = icloud_turn::list_for_sync(store, edit, store.epoch, &account, client).await;
        turns.push((account.id.clone(), listed));
    }
    turns
}

/// Pull events from every selected calendar (all providers + ICS subscriptions) into the mirror.
/// Returns the total events synced. Best-effort per source and never holds the DB lock across a fetch
/// (rule #4); a source whose every calendar failed flips to `unreachable` while the rest keep their
/// last-good events. Surfaces an error only if at least one source failed (the successes are committed).
/// A source that fetched but couldn't see the whole calendar is stamped `error` ("the pass ran but
/// didn't finish") rather than returned as an error — the write genuinely succeeded, so the honest
/// signal is the state, not a toast.
///
/// With `sources`, only those accounts and calendar links are asked (their "Sync now"): the rest keep
/// their events and their states, and the time of the last complete sync doesn't move.
#[tauri::command]
pub async fn sync_calendar(app: AppHandle, sources: Option<Vec<String>>) -> Result<usize> {
    let sync = sync_calendars_of(app.clone(), sources);
    app.state::<AppState>().sync_in_one_vault(sync).await
}

/// Whether a sync asks this account or calendar link: all of them, where it names none.
fn asked_for(only: Option<&[String]>, source_id: &str) -> bool {
    only.is_none_or(|ids| ids.iter().any(|id| id == source_id))
}

async fn sync_calendars_of(app: AppHandle, sources: Option<Vec<String>>) -> Result<usize> {
    let only = sources.as_deref();
    // One sync at a time (the Refresh button, the poll): an older fetch finishing after a newer one
    // has settled a save would show the event as it was before the save (plan A23).
    let state = app.state::<AppState>();
    let _single = state.calendar_edit.sync_lock.lock().await;
    let _ = migrate_legacy_google_calendar(&app).await;
    // Pick up calendars created or deleted upstream before syncing events, so a new calendar shows up
    // and a deleted one stops pinning the account 'unreachable' every sync (deletions honoured only on
    // a provably complete list — see `reconcile_calendar_lists`).
    reconcile_calendar_lists(&app, only).await;
    let store = OpenStore {
        app: &app,
        epoch: state.store_epoch(),
    };
    let states_before = icloud_states(&*state.conn()?)?;
    let icloud_turns = list_icloud_calendars(&store, &state.calendar_edit, only).await;

    // Phase 1 (brief lock): snapshot what to sync.
    let (mut calendars, feeds, live, tz) = {
        let conn = state.conn()?;
        (
            calendar::selected_calendars(&conn)?,
            calendar::load_feeds()?,
            calendar::live_band(&conn)?,
            resolve_zone(&conn),
        )
    };

    // The set of calendar ids we intend to keep events for — anything else is pruned.
    let active: Vec<String> = calendars.iter().map(|c| c.id.clone()).collect();
    if active.is_empty() {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        calendar::clear_all_events(&conn)?;
        calendar::set_last_sync(&conn)?;
        return Ok(0);
    }
    // Naming every account there is asks them all (Settings' "Sync everything" does that).
    let whole = calendars.iter().all(|cal| asked_for(only, &cal.source_id));
    calendars.retain(|cal| asked_for(only, &cal.source_id));

    let feed_by_id: std::collections::HashMap<String, calendar::IcsFeed> =
        feeds.into_iter().map(|f| (f.id.clone(), f)).collect();

    let mut total = 0usize;
    let mut ok_sources: std::collections::HashSet<String> = std::collections::HashSet::new();
    // A source whose fetch SUCCEEDED but couldn't see the whole calendar. Its events were written
    // (merged, never reaped — see `calendar::replace_band`), so it is neither a failure nor a
    // clean sync; it gets its own bucket and the 'error' state, meaning "the pass ran but didn't
    // finish", exactly as Drive and the local folder already use it.
    let mut partial_sources: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut failed_sources: std::collections::HashSet<String> = std::collections::HashSet::new();
    // iCloud accounts Apple wants a new password for (the rest of their failures pass).
    let mut signed_out: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut last_err: Option<Error> = None;

    // Fetch a few calendars at a time (the fetch half holds no DB lock; each `replace_band`
    // write inside stays its own short lock). `buffered` keeps results in calendar order, so the
    // per-calendar accounting below matches the old sequential loop.
    use futures_util::stream::StreamExt;
    const CALENDAR_FETCH_CONCURRENCY: usize = 3;
    // The futures are collected eagerly (they're inert until polled) so the stream holds plain
    // future values — leaving the mapping closure inside the stream type trips a higher-ranked
    // `FnOnce` inference error in the generated command wrapper. The re-borrows keep each
    // `async move` block owning only references (`move` alone would swallow `app` whole).
    // iCloud's calendars go by account, one after another, after these.
    let fetches: Vec<_> = calendars
        .iter()
        .filter(|cal| cal.provider != calendar_icloud::PROVIDER)
        .map(|cal| {
            let (app, feed_by_id, live) = (&app, &feed_by_id, &live);
            async move {
                let band = if whole_listing(cal) {
                    feed_band(live)
                } else {
                    *live
                };
                let r = sync_one_calendar(app, cal, feed_by_id, &band, calendar::MAX_PAGES, tz);
                (cal, r.await)
            }
        })
        .collect();
    let mut results = futures_util::stream::iter(fetches).buffered(CALENDAR_FETCH_CONCURRENCY);
    // Every calendar whose events this pass wrote, for the views to re-read.
    let mut written: Vec<String> = Vec::new();
    // The calendars whose live band came in whole: their history is brought up to date after.
    let mut history_due: Vec<&calendar::Calendar> = Vec::new();
    while let Some((cal, result)) = results.next().await {
        let google = cal.provider == "google";
        match result {
            Ok(one) => {
                total += one.count;
                written.push(cal.id.clone());
                if one.complete {
                    if !whole_listing(cal) {
                        history_due.push(cal);
                    }
                    ok_sources.insert(cal.source_id.clone());
                    // The change check counts from this fetch on (and a sign-in pause is over).
                    if google {
                        note_fresh(&app, |f| {
                            f.fetched(&cal.id, one.server_time, &[], Instant::now())
                        });
                    }
                } else {
                    partial_sources.insert(cal.source_id.clone());
                }
            }
            Err(e) => {
                if google {
                    note_fresh_failure(&app, &cal.id, &e);
                }
                failed_sources.insert(cal.source_id.clone());
                last_err = Some(e);
            }
        }
    }

    // The Apple accounts, each through the second half of its turn: every ticked calendar, moved or
    // not, since the band the mirror holds moves too.
    let band = feed_band(&live);
    for (source_id, turn) in icloud_turns {
        let mine: Vec<&calendar::Calendar> = calendars
            .iter()
            .filter(|c| c.source_id == source_id)
            .collect();
        let (turn, listing) = match turn {
            Ok(listed) => listed,
            Err(e) => {
                if icloud_turn::is_signed_out(&e) {
                    signed_out.insert(source_id.clone());
                }
                let e = Error::from(e);
                eprintln!(
                    "calendar: an iCloud account couldn't be synced ({})",
                    failure_category(&e)
                );
                if !mine.is_empty() {
                    failed_sources.insert(source_id);
                    last_err = Some(e);
                }
                continue;
            }
        };
        for one in turn.read(&mine, listing.as_ref(), false, &band, tz).await {
            if one.wrote {
                written.push(one.calendar_id);
            }
            match one.ended {
                Ok(Some(read)) => {
                    total += read.count;
                    if read.complete && read.all_read {
                        ok_sources.insert(source_id.clone());
                    } else {
                        partial_sources.insert(source_id.clone());
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    if icloud_turn::is_signed_out(&e) {
                        signed_out.insert(source_id.clone());
                    }
                    let e = Error::from(e);
                    icloud_turn::log_calendar_failure(&e);
                    failed_sources.insert(source_id.clone());
                    last_err = Some(e);
                }
            }
        }
    }

    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // Reconcile deselected/removed calendars against the CURRENT selection, not the phase-1
        // snapshot — a calendar the user un-ticked/disconnected during the unlocked fetch is then
        // pruned this round instead of lingering until the next sync.
        let active_now: Vec<String> = calendar::selected_calendars(&conn)?
            .into_iter()
            .map(|c| c.id)
            .collect();
        calendar::prune_unselected(&conn, &active_now)?;
        let selected: HashSet<&str> = active_now.iter().map(String::as_str).collect();
        note_fresh(&app, |f| f.keep_only(&selected));
        // A source with ANY failed calendar this round is 'unreachable' — check failures FIRST, so
        // a partially-failed account (some calendars ok, some not) isn't stamped a clean 'ok' and
        // hidden from the Connectors warning. A source that failed keeps its last-good events.
        // Incompleteness is checked next, for the same reason one rung down: a source with one
        // truncated calendar must not be stamped 'ok' just because its other calendars finished.
        for acc in calendar::list_sources(&conn, None)? {
            if acc.provider == calendar_icloud::PROVIDER
                && (failed_sources.contains(&acc.id) || signed_out.contains(&acc.id))
            {
                if let Some(state) = icloud_failed_state(&acc.state, signed_out.contains(&acc.id)) {
                    calendar::set_source_state(&conn, &acc.id, state)?;
                }
            } else if failed_sources.contains(&acc.id) {
                calendar::set_source_state(&conn, &acc.id, "unreachable")?;
            } else if partial_sources.contains(&acc.id) {
                calendar::set_source_state(&conn, &acc.id, "error")?;
            } else if ok_sources.contains(&acc.id) {
                calendar::set_source_synced(&conn, &acc.id)?;
            }
        }
        // Only stamp a clean global sync when every selected source refreshed IN FULL — "last
        // synced" has to keep meaning "last complete sync", or a permanently-truncated calendar
        // would show a fresh timestamp over a mirror that is quietly missing its tail. A sync of
        // some of the accounts says nothing of the others.
        if whole && last_err.is_none() && partial_sources.is_empty() {
            calendar::set_last_sync(&conn)?;
        }
        // The mirror just moved, so what the briefing says about today may have moved with it (a
        // new meeting, a cancelled one, a time change). Flag it rather than regenerating here: the
        // scheduler coalesces, and re-briefs only if the facts genuinely differ — so the ordinary
        // case, a poll that pulled nothing new, costs nothing.
        briefing::nudge(&state);
        if written.is_empty() && icloud_states(&conn)? != states_before {
            tell_views(&app, Vec::new());
        }
    }
    let changed: Vec<&calendar::Calendar> = calendars
        .iter()
        .filter(|cal| written.contains(&cal.id))
        .collect();
    refresh_labels(&app, &changed, When::Labelled).await;
    let accounts = changed.iter().map(|c| c.source_id.as_str()).collect();
    refresh_categories(&app, accounts).await;
    announce_synced(&app, written);

    // History, once the live band is on screen, and after this sync has answered: the first sync of
    // a calendar downloads every event it has ever had, which can take minutes, and nothing waits on it.
    bring_histories_up_to_date(&app, history_due.into_iter().cloned().collect(), live);

    if let Some(e) = last_err {
        return Err(e);
    }
    Ok(total)
}

/// The state a failed sync leaves an iCloud account in. `unreachable` means Apple wants a new
/// password (the Apple block then offers Reconnect), so only a refusal sets it, and another failure
/// afterwards (offline, busy) doesn't take it away; only a sync that gets through does.
fn icloud_failed_state(current: &str, signed_out: bool) -> Option<&'static str> {
    if signed_out {
        Some("unreachable")
    } else if current == "unreachable" {
        None
    } else {
        Some("error")
    }
}

/// Note that these calendars' histories are due, and bring them up to date in the background.
///
/// One pass at a time, by a lock of its own: what falls due meanwhile is noted once per calendar and
/// waits for the next pass, however often it's asked for (the change check asks every half minute while
/// a save has left a history behind). A pass takes only what was noted for its own vault.
fn bring_histories_up_to_date(app: &AppHandle, due: Vec<calendar::Calendar>, live: calendar::Band) {
    if due.is_empty() {
        return;
    }
    let epoch = {
        let state = app.state::<AppState>();
        // The sync or check that found them may have outlived its vault.
        if state.check_begun_here().is_err() {
            return;
        }
        let epoch = state.store_epoch();
        let Ok(mut noted) = state.calendar_edit.history_due.lock() else {
            return;
        };
        note_history_due(&mut noted, epoch, due, live);
        epoch
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let pass = async {
            let _one_pass = state.calendar_edit.history_lock.lock().await;
            let due = match state.calendar_edit.history_due.lock() {
                Ok(mut noted) => take_history_due(&mut noted, epoch),
                Err(_) => return,
            };
            if !due.is_empty() && state.store_epoch() == epoch {
                sync_histories(&app, &due).await;
            }
        };
        state.in_one_vault(pass).await;
    });
}

/// Add `due` to what is noted, each calendar once, with the newest live band.
fn note_history_due(
    noted: &mut Vec<HistoryDue>,
    epoch: u64,
    due: Vec<calendar::Calendar>,
    live: calendar::Band,
) {
    for calendar in due {
        noted.retain(|d| d.calendar.id != calendar.id);
        noted.push(HistoryDue {
            epoch,
            calendar,
            live,
        });
    }
}

/// Take what is noted for the vault opened as `epoch`, and drop what was noted before it was.
fn take_history_due(noted: &mut Vec<HistoryDue>, epoch: u64) -> Vec<HistoryDue> {
    let (mine, rest): (Vec<_>, Vec<_>) = std::mem::take(noted)
        .into_iter()
        .filter(|d| d.epoch >= epoch)
        .partition(|d| d.epoch == epoch);
    *noted = rest;
    mine
}

/// A calendar whose history is to be brought up to date.
pub(crate) struct HistoryDue {
    /// The vault it was noted in ([`AppState::store_epoch`]).
    epoch: u64,
    calendar: calendar::Calendar,
    /// The live band its history ends at.
    live: calendar::Band,
}

/// Bring each calendar's history up to date ([`sync_history`]), a few at a time, then pack what has
/// aged past a year and tell the views. A failure is only logged: the live band is what the
/// account's state reports on, and history is tried again at the next sync.
///
/// Runs under the history lock ([`bring_histories_up_to_date`]). The sync lock is only taken to write,
/// so nothing else waits on a download. Lock order: history, then sync, then the DB.
async fn sync_histories(app: &AppHandle, due: &[HistoryDue]) {
    let state = app.state::<AppState>();
    use futures_util::stream::StreamExt;
    const HISTORY_CONCURRENCY: usize = 3;
    let passes: Vec<_> = due
        .iter()
        .map(|d| async move { (&d.calendar, sync_history(app, &d.calendar, &d.live).await) })
        .collect();
    let mut results = futures_util::stream::iter(passes).buffered(HISTORY_CONCURRENCY);
    let mut written: Vec<String> = Vec::new();
    while let Some((cal, result)) = results.next().await {
        match result {
            Ok(HistoryPass::Fetched) => written.push(cal.id.clone()),
            Ok(HistoryPass::Unchanged) => {}
            Err(e) => eprintln!("{}", history_failure_line(&failure_category(&e))),
        }
    }
    if let Ok(conn) = state.conn() {
        // As after the live pass: a calendar unticked while its history downloaded keeps none of it.
        if let Ok(active) = calendar::selected_calendars(&conn) {
            let keep: Vec<String> = active.into_iter().map(|c| c.id).collect();
            let _ = calendar::prune_unselected(&conn, &keep);
            written.retain(|id| keep.contains(id));
        }
        if let Err(e) = calendar::pack_aged(&conn, chrono::Utc::now(), PACK_BATCH) {
            eprintln!("calendar: packing events older than a year failed: {e}");
        }
    }
    let changed: Vec<&calendar::Calendar> = due
        .iter()
        .map(|d| &d.calendar)
        .filter(|cal| written.contains(&cal.id))
        .collect();
    refresh_labels(app, &changed, When::Unknown).await;
    announce_synced(app, written);
}

/// How many aged events one sync packs ([`calendar::pack_aged`]). History is packed as it's written,
/// so this only meets events crossing the one-year line as time passes — a handful a day — and the
/// cap just keeps the lock brief.
const PACK_BATCH: usize = 5_000;

/// Update the change check's bookkeeping (a short lock, never held across an await).
fn note_fresh(app: &AppHandle, update: impl FnOnce(&mut Freshness)) {
    let state = app.state::<AppState>();
    let lock = state.calendar_edit.fresh.lock();
    if let Ok(mut fresh) = lock {
        update(&mut fresh);
    }
}

/// A Google calendar's check or fetch failed: back off if Google refused it, or just try again with
/// the next check if the request never reached Google (offline: see `Freshness::unreachable`).
fn note_fresh_failure(app: &AppHandle, calendar_id: &str, e: &Error) {
    let now = Instant::now();
    if never_reached_google(e) {
        let mut wait = Duration::ZERO;
        note_fresh(app, |f| wait = f.unreachable(calendar_id, now));
        eprintln!("{}", failure_line(0, wait, &failure_category(e)));
    } else {
        let sign_in = matches!(e, Error::Reauth(_));
        let mut counted = (0, Duration::ZERO);
        note_fresh(app, |f| counted = f.failed(calendar_id, now, sign_in));
        eprintln!(
            "{}",
            failure_line(counted.0, counted.1, &failure_category(e))
        );
    }
}

/// A short, fixed-vocabulary name for why a change check failed: an HTTP status, or a kind. Never the
/// error's own text: calendar and source ids embed the account's email, and a provider's reply
/// can echo a URL or a token fragment, while this repo is public and people paste their logs.
fn failure_category(e: &Error) -> String {
    match e {
        Error::Reauth(_) => "sign-in needed".into(),
        Error::Http(h) if h.is_timeout() => "timed out".into(),
        Error::Http(h) if h.is_connect() => "no connection".into(),
        Error::Http(h) => h
            .status()
            .map_or_else(|| "network".into(), |s| format!("HTTP {}", s.as_u16())),
        Error::Other(m) if m == DavError::Offline.sentence() => "no connection".into(),
        Error::Other(m) if m == DavError::Busy(None).sentence() => "busy".into(),
        Error::Google(refusal) => format!("HTTP {}", refusal.status().as_u16()),
        // iCloud's refusals end "(HTTP 403)": keep only the three digits.
        Error::Other(m) => m
            .strip_prefix(DavError::Status(0).sentence())
            .and_then(|rest| rest.strip_prefix(" (HTTP "))
            .and_then(|rest| rest.get(..3))
            .filter(|code| code.bytes().all(|b| b.is_ascii_digit()))
            .map_or_else(|| "other".into(), |code| format!("HTTP {code}")),
        _ => "other".into(),
    }
}

/// The one log line for a failed Google check or fetch (the change check and the full sync both feed
/// the same count). `in_a_row` is 0 for one that never reached Google (offline: not counted, see
/// `Freshness::unreachable`). Carries no calendar id.
fn failure_line(in_a_row: u32, retry: Duration, category: &str) -> String {
    let secs = retry.as_secs();
    if in_a_row == 0 {
        format!(
            "calendar: Google calendar update failed ({category}), not counted; next try in {secs} s"
        )
    } else {
        format!(
            "calendar: Google calendar update failed ({category}), {in_a_row} in a row; next try in {secs} s"
        )
    }
}

/// The log line for a calendar whose history couldn't be brought up to date: a category, never the
/// calendar's id (it embeds the account's email) or the error's text.
fn history_failure_line(category: &str) -> String {
    format!("calendar: a calendar's history not brought up to date ({category}); tried again at the next sync")
}

/// Whether a request failed before Google could answer it: no connection, or no answer in time.
fn never_reached_google(e: &Error) -> bool {
    matches!(e, Error::Http(h) if h.is_connect() || h.is_timeout())
}

/// `calendar://synced`: these calendars' events were just written by a sync or a change check, or
/// the calendar was ticked or unticked, so an open Calendar or Focus view (and the sidebar's roster)
/// re-reads them without waiting for a focus change.
#[derive(Clone, Serialize)]
struct CalendarSynced {
    calendar_ids: Vec<String>,
}

/// `calendar://synced` on its own, to every window: the pop-out Calendar re-reads too (see
/// `Host::landed` for why this isn't `emit_to("main", …)`). With no ids it says an account's state
/// or a calendar's Quiet moved, so they are read again though no event was written.
fn tell_views(app: &AppHandle, calendar_ids: Vec<String>) {
    let _ = app.emit("calendar://synced", CalendarSynced { calendar_ids });
}

/// Each iCloud account's state. A refusal, or a sync that didn't finish, writes no event, so the
/// views are told of a change here ([`tell_views`]); else Settings shows it only at its next read.
fn icloud_states(conn: &rusqlite::Connection) -> Result<Vec<(String, String)>> {
    Ok(
        calendar::list_sources(conn, Some(calendar_icloud::PROVIDER))?
            .into_iter()
            .map(|a| (a.id, a.state))
            .collect(),
    )
}

/// Read the labels of each of these calendars again, where that is due ([`calendar_labels::due`]). Runs
/// before the views are told of the events, so a label and its event show together. A list that can't be
/// read leaves the last one, and its events their own colours.
async fn refresh_labels(app: &AppHandle, calendars: &[&calendar::Calendar], when: When) {
    let state = app.state::<AppState>();
    let due: Vec<&calendar::Calendar> = {
        let Ok(conn) = state.conn() else {
            return;
        };
        calendars
            .iter()
            .copied()
            .filter(|cal| calendar_labels::due(&conn, cal, when).unwrap_or(false))
            .collect()
    };
    for cal in due {
        let Some(email) = calendar::account_email_of(&cal.source_id) else {
            continue;
        };
        let remote = cal.remote_id.as_deref().unwrap_or(&cal.id);
        match calendar_labels::fetch(&google_calendar_token_key(&email), remote).await {
            Ok(labels) => {
                let Ok(conn) = state.conn() else {
                    return;
                };
                if let Err(e) = calendar_labels::store(&conn, &cal.id, &labels) {
                    eprintln!("calendar: a calendar's labels couldn't be kept: {e}");
                }
            }
            Err(e) => eprintln!(
                "calendar: a calendar's labels couldn't be read ({})",
                failure_category(&e)
            ),
        }
    }
}

/// Read the categories of each Outlook account among `accounts` again, where its sign-in lets PM
/// ([`outlook_categories::readable`]). A list that can't be read leaves the last one.
async fn refresh_categories(app: &AppHandle, accounts: BTreeSet<&str>) {
    let state = app.state::<AppState>();
    for account in accounts.into_iter().filter(|id| id.starts_with("outlook:")) {
        let Some(email) = calendar::account_email_of(account) else {
            continue;
        };
        let key = outlook_calendar::account_token_key(&email);
        if !outlook_categories::readable(&key) {
            continue;
        }
        let kept = match outlook_categories::fetch(&key).await {
            Ok(list) => state.conn().and_then(|conn| {
                let all = calendar::list_calendars(&conn)?;
                all.iter()
                    .filter(|c| c.source_id == account)
                    .try_for_each(|c| calendar_labels::store(&conn, &c.id, &list))
            }),
            Err(e) => Err(e),
        };
        if let Err(e) = kept {
            eprintln!(
                "calendar: an Outlook account's categories couldn't be read ({})",
                failure_category(&e)
            );
        }
    }
}

pub(super) fn announce_synced(app: &AppHandle, calendar_ids: Vec<String>) {
    if calendar_ids.is_empty() {
        return;
    }
    tell_views(app, calendar_ids);
    // A task whose deadline follows an event reads that event's date and title (PA-1), so the task
    // views (project page, pinboard list, Runway) re-read too.
    crate::tasks::announce_changed(app);
    // A mod holding `calendar.read` asks `calendar.agenda` again (the experimental `calendar.synced`).
    // Raised here and nowhere else, which is the event's meaning: a sync or a change check wrote
    // events, or a calendar was ticked or unticked (unticking prunes its events). The user's own
    // edits and the quiet toggle don't come through this seam.
    crate::mods::api::events::app_calendar_synced(app);
}

/// What a change check did.
#[derive(Debug, Default, Serialize)]
pub struct CalendarCheck {
    /// Google calendars asked about.
    pub checked: usize,
    /// Calendars fetched again because something in them changed (their ids).
    pub fetched: Vec<String>,
}

/// One calendar's part in a change check.
enum CheckOutcome {
    /// Nothing new in the live band.
    Unchanged,
    /// The live band was fetched again.
    Fetched,
    Failed,
}

/// What one calendar's change check did, and what it leaves to do.
struct Checked {
    outcome: CheckOutcome,
    /// The change (or a save of PM's own) reaches history, which is brought up to date after the check.
    history_due: bool,
}

impl From<CheckOutcome> for Checked {
    fn from(outcome: CheckOutcome) -> Self {
        Checked {
            outcome,
            history_due: false,
        }
    }
}

/// Bring PM's Google calendars up to date cheaply (#884, F3): ask Google, per calendar, what changed
/// since the last look ([`calendar::check_for_changes`]), and fetch again only the calendars where
/// something did ([`crate::calendar_fresh`] keeps the books). The webview calls this about every 30 s
/// while PM's window is on screen, and every 10 while it shows a calendar; iCal feeds and Outlook stay on the 15-minute full sync.
///
/// Never waits behind a sync: one already running is bringing the mirror up to date, so this returns
/// at once. Checks are at least [`crate::calendar_fresh::MIN_GAP`] apart however often they're asked
/// for. A calendar that fails waits a while before its next check; one whose account needs signing
/// in again waits for a full sync.
#[tauri::command]
pub async fn check_google_calendars(app: AppHandle) -> Result<CalendarCheck> {
    let check = check_every_google_calendar(app.clone());
    app.state::<AppState>().in_one_vault(check).await
}

async fn check_every_google_calendar(app: AppHandle) -> Result<CalendarCheck> {
    let state = app.state::<AppState>();
    let Ok(_single) = state.calendar_edit.sync_lock.try_lock() else {
        return Ok(CalendarCheck::default());
    };
    let mut go = false;
    note_fresh(&app, |f| go = f.begin_check(Instant::now()));
    if !go {
        return Ok(CalendarCheck::default());
    }
    let (calendars, live, tz) = {
        let conn = state.conn()?;
        let selected = calendar::selected_calendars(&conn)?;
        let ids: HashSet<&str> = selected.iter().map(|c| c.id.as_str()).collect();
        note_fresh(&app, |f| f.keep_only(&ids));
        let google: Vec<calendar::Calendar> = selected
            .into_iter()
            .filter(|c| c.provider == "google")
            .collect();
        (google, calendar::live_band(&conn)?, resolve_zone(&conn))
    };
    let no_feeds = std::collections::HashMap::new();

    use futures_util::stream::StreamExt;
    const CHECK_CONCURRENCY: usize = 3;
    let checks: Vec<_> = calendars
        .iter()
        .map(|cal| {
            let (app, no_feeds, live) = (&app, &no_feeds, &live);
            async move {
                let checked = check_one_calendar(app, cal, no_feeds, live, tz).await;
                (cal, checked)
            }
        })
        .collect();
    let mut results = futures_util::stream::iter(checks).buffered(CHECK_CONCURRENCY);
    let mut report = CalendarCheck {
        checked: calendars.len(),
        fetched: Vec::new(),
    };
    let mut fetched_sources: HashSet<String> = HashSet::new();
    let mut failed_sources: HashSet<String> = HashSet::new();
    let mut history_due: Vec<calendar::Calendar> = Vec::new();
    while let Some((cal, checked)) = results.next().await {
        if checked.history_due {
            history_due.push(cal.clone());
        }
        match checked.outcome {
            CheckOutcome::Unchanged => {}
            CheckOutcome::Fetched => {
                report.fetched.push(cal.id.clone());
                fetched_sources.insert(cal.source_id.clone());
            }
            CheckOutcome::Failed => {
                failed_sources.insert(cal.source_id.clone());
            }
        }
    }
    {
        let conn = state.conn()?;
        // As in `sync_calendar`: a calendar unticked or disconnected while this check fetched it
        // (neither takes the sync lock) mustn't keep what the fetch just wrote.
        let active_now: Vec<String> = calendar::selected_calendars(&conn)?
            .into_iter()
            .map(|c| c.id)
            .collect();
        calendar::prune_unselected(&conn, &active_now)?;
        let selected: HashSet<&str> = active_now.iter().map(String::as_str).collect();
        note_fresh(&app, |f| f.keep_only(&selected));
        report.fetched.retain(|id| selected.contains(id.as_str()));
        if !report.fetched.is_empty() {
            // An account whose changed calendars all came in whole has a fresh "last synced" time,
            // if it was fine already. Its state stays the full sync's to judge: a check skips a
            // calendar that is backing off, so it never sees the whole account.
            for source in fetched_sources.difference(&failed_sources) {
                calendar::touch_source_synced_if_ok(&conn, source)?;
            }
            briefing::nudge(&state);
        }
    }
    let changed: Vec<&calendar::Calendar> = calendars
        .iter()
        .filter(|cal| report.fetched.contains(&cal.id))
        .collect();
    refresh_labels(&app, &changed, When::Unknown).await;
    announce_synced(&app, report.fetched.clone());
    // After the check, so its own changes show at once and the next check isn't held up.
    bring_histories_up_to_date(&app, history_due, live);
    Ok(report)
}

/// A change listing as the change check's bookkeeping keeps it: (event id, `updated`) pairs.
fn changed_pairs(changes: &[calendar::Changed]) -> Vec<(String, String)> {
    changes
        .iter()
        .map(|c| (c.id.clone(), c.updated.clone()))
        .collect()
}

/// One Google calendar's part in [`check_google_calendars`]: check it (or fetch it, if nothing yet
/// says from when to check), and fetch its live band again when something changed. A change that
/// reaches history (an old event edited in Google, say), or a save of PM's own that left history
/// behind, has history fetched right after the check ([`sync_histories`]). A calendar whose history has
/// never been downloaded waits for the full sync.
async fn check_one_calendar(
    app: &AppHandle,
    cal: &calendar::Calendar,
    no_feeds: &std::collections::HashMap<String, calendar::IcsFeed>,
    live: &calendar::Band,
    tz: chrono_tz::Tz,
) -> Checked {
    let mut plan = Plan::Skip;
    note_fresh(app, |f| plan = f.plan(&cal.id, Instant::now()));
    let history = {
        let state = app.state::<AppState>();
        state
            .conn()
            .ok()
            .and_then(|conn| calendar::history_state(&conn, &cal.id).ok().flatten())
    };
    let stale = history.as_ref().is_some_and(|h| h.stale);
    // The listing's first page, and whether more pages followed it.
    let (changes, more): (Vec<calendar::Changed>, bool) = match plan {
        Plan::Skip => return CheckOutcome::Unchanged.into(),
        Plan::Fetch => (Vec::new(), false),
        Plan::Check(since) => {
            let Some(email) = calendar::account_email_of(&cal.source_id) else {
                return CheckOutcome::Unchanged.into();
            };
            let remote = cal.remote_id.as_deref().unwrap_or(&cal.id);
            match calendar::check_for_changes(&google_calendar_token_key(&email), remote, since)
                .await
            {
                // Too long ago to list: the full sync's own check (or fetch) of history judges it.
                Ok(calendar::Changes::TooOld) => (Vec::new(), false),
                Ok(calendar::Changes::Listed {
                    items,
                    more,
                    server_time,
                }) => {
                    let pairs = changed_pairs(&items);
                    let mut verdict = Verdict::Unchanged;
                    note_fresh(app, |f| {
                        verdict = f.checked(&cal.id, &pairs, more, server_time)
                    });
                    if verdict == Verdict::Unchanged {
                        // Nothing new in the live band, but a save of PM's own may still have left
                        // history behind.
                        return Checked {
                            outcome: CheckOutcome::Unchanged,
                            history_due: stale,
                        };
                    }
                    (items, more)
                }
                Err(e) => {
                    note_fresh_failure(app, &cal.id, &e);
                    return CheckOutcome::Failed.into();
                }
            }
        }
    };
    let absorb = changed_pairs(&changes);
    match sync_one_calendar(app, cal, no_feeds, live, calendar::MAX_PAGES, tz).await {
        Ok(one) if one.complete => {
            note_fresh(app, |f| {
                f.fetched(&cal.id, one.server_time, &absorb, Instant::now())
            });
            // Judged now the live band is in: what the change did there needs nothing of history.
            let reaches = || {
                let state = app.state::<AppState>();
                let conn = state.conn().ok()?;
                let from = live.from?;
                Some(changes_reach_history(&conn, cal, from, &changes, more))
            };
            Checked {
                outcome: CheckOutcome::Fetched,
                history_due: history.is_some() && (stale || reaches().unwrap_or(false)),
            }
        }
        // Written, but not all of it: the full sync will judge it; meanwhile back off.
        Ok(_) => {
            let mut counted = (0, Duration::ZERO);
            note_fresh(app, |f| counted = f.failed(&cal.id, Instant::now(), false));
            eprintln!("{}", failure_line(counted.0, counted.1, "incomplete fetch"));
            CheckOutcome::Failed.into()
        }
        Err(e) => {
            note_fresh_failure(app, &cal.id, &e);
            CheckOutcome::Failed.into()
        }
    }
}

/// The mirrored events touching `[from, to)` (RFC 3339; either may be left out) — the read backing
/// the unified calendar view (card 8), which asks for the months around what it shows now that the
/// mirror keeps every event (#1047) — and only `uid`'s when it's given (a task's linked event, however
/// old). The focus view keeps the narrow forward agenda ([`list_calendar_events`]).
///
/// Each row says whether PM could edit it (`edit_block`), delete it (`can_delete`) and reply to it
/// (`can_respond`), as far as the mirror can tell; the editor asks Google again when it opens, and
/// every write checks again on Google's copy.
///
/// `command(async)`: it goes over every kept event, and waits its turn for the store, which would
/// hold the window still while it does.
#[tauri::command(async)]
pub fn list_all_calendar_events(
    state: State<'_, AppState>,
    from: Option<String>,
    to: Option<String>,
    uid: Option<String>,
) -> Result<Vec<ListedEvent>> {
    let conn = state.conn()?;
    let rows =
        calendar::list_events_between(&conn, from.as_deref(), to.as_deref(), uid.as_deref())?;
    as_listed(&conn, rows)
}

/// One event by its row's id, as [`list_all_calendar_events`] gives it; `None` once it is gone. For a line
/// of the briefing that is about it.
#[tauri::command]
pub fn calendar_event(state: State<'_, AppState>, id: String) -> Result<Option<ListedEvent>> {
    let conn = state.conn()?;
    let Some(row) = calendar::event_by_id(&conn, &id)? else {
        return Ok(None);
    };
    Ok(as_listed(&conn, vec![row])?.pop())
}

/// The most hits one [`search_calendar_events`] call returns.
const SEARCH_MAX_HITS: u32 = 50;

/// The search palette's calendar hits: [`calendar::search_events`] over every kept event but the
/// `hidden` calendars' (the Calendar tab's hidden set, a per-device view pref the client holds), at
/// most `limit` (20 by default), each with its editing rights as [`list_all_calendar_events`] gives
/// them, so the event popover a hit opens can edit it. All-day events are judged by the user's own
/// date, in their chosen zone. `command(async)`, as [`list_all_calendar_events`]: it goes over every
/// kept event too, while the user types.
#[tauri::command(async)]
pub fn search_calendar_events(
    state: State<'_, AppState>,
    query: String,
    hidden: Option<Vec<String>>,
    limit: Option<u32>,
) -> Result<Vec<ListedEvent>> {
    let limit = limit.unwrap_or(20).clamp(1, SEARCH_MAX_HITS) as usize;
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let conn = state.conn()?;
    let today = crate::clock::today_sql_in(super::shared::resolve_zone(&conn));
    let hidden = hidden.unwrap_or_default();
    let rows = calendar::search_events(&conn, &query, &now, &today, &hidden, limit)?;
    as_listed(&conn, rows)
}

/// The longest stretch one [`load_calendar_months`] call fetches: four years, inside what one
/// Outlook `calendarView` may take with its margins. The view asks for a few months at a time; this
/// just bounds a bad request.
const LOAD_MAX_DAYS: i64 = 4 * 365;

/// Fetch every selected calendar's events in `[from, to)` (RFC 3339) and write them to the mirror:
/// how the calendar view loads the months after the live band as it scrolls to them (Bobby: "lazy
/// loading and only loading when we scroll to it is the best idea"). Each calendar's listing is a
/// complete one of that stretch, so an event deleted there in Google goes here too. Waits behind a
/// running sync, though not behind a download of history. Returns how many
/// events it read; the views re-read on `calendar://synced`.
#[tauri::command]
pub async fn load_calendar_months(app: AppHandle, from: String, to: String) -> Result<usize> {
    let load = load_every_calendars_months(app.clone(), from, to);
    app.state::<AppState>().in_one_vault(load).await
}

async fn load_every_calendars_months(app: AppHandle, from: String, to: String) -> Result<usize> {
    let at = |s: &str| {
        crate::calendar_history::start_instant(s)
            .ok_or_else(|| Error::Other(format!("bad calendar date {s:?}")))
    };
    let (from, to) = (at(&from)?, at(&to)?);
    if to <= from || to - from > chrono::TimeDelta::days(LOAD_MAX_DAYS) {
        return Err(Error::Other(
            "PM loads at most four years of a calendar at a time.".into(),
        ));
    }
    let state = app.state::<AppState>();
    let _single = state.calendar_edit.sync_lock.lock().await;
    let (calendars, feeds, tz) = {
        let conn = state.conn()?;
        (
            calendar::selected_calendars(&conn)?,
            calendar::load_feeds()?,
            resolve_zone(&conn),
        )
    };
    let feed_by_id: std::collections::HashMap<String, calendar::IcsFeed> =
        feeds.into_iter().map(|f| (f.id.clone(), f)).collect();
    let band = calendar::Band::between(from, to);
    use futures_util::stream::StreamExt;
    const LOAD_CONCURRENCY: usize = 3;
    let loads: Vec<_> = calendars
        .iter()
        .map(|cal| {
            let (app, feed_by_id, band) = (&app, &feed_by_id, &band);
            async move {
                let r =
                    sync_one_calendar(app, cal, feed_by_id, band, calendar::MAX_PAGES, tz).await;
                (cal, r)
            }
        })
        .collect();
    let mut results = futures_util::stream::iter(loads).buffered(LOAD_CONCURRENCY);
    let mut total = 0usize;
    let mut written: Vec<String> = Vec::new();
    let mut last_err = None;
    while let Some((cal, result)) = results.next().await {
        match result {
            Ok(one) => {
                total += one.count;
                written.push(cal.id.clone());
            }
            Err(e) => {
                // A category, never the id (it embeds the account's email) or the error's text.
                eprintln!(
                    "calendar: a calendar couldn't load those months ({})",
                    failure_category(&e)
                );
                last_err = Some(e);
            }
        }
    }
    {
        let conn = state.conn()?;
        let keep: Vec<String> = calendar::selected_calendars(&conn)?
            .into_iter()
            .map(|c| c.id)
            .collect();
        calendar::prune_unselected(&conn, &keep)?;
        written.retain(|id| keep.contains(id));
    }
    let none_loaded = written.is_empty();
    let changed: Vec<&calendar::Calendar> = calendars
        .iter()
        .filter(|cal| written.contains(&cal.id))
        .collect();
    refresh_labels(&app, &changed, When::Unknown).await;
    announce_synced(&app, written);
    match last_err {
        // Every calendar failed (offline, say): say so, so the view can offer to try again.
        Some(e) if none_loaded => Err(e),
        _ => Ok(total),
    }
}

/// A row of the unified calendar view.
#[derive(Serialize)]
pub struct ListedEvent {
    #[serde(flatten)]
    pub event: CalendarEvent,
    /// What the view may offer on it, assuming editing is on for its account (the view merges each
    /// account's real status from `calendar_overview`), beside the row's own fields.
    #[serde(flatten)]
    pub rights: ListRights,
    /// See [`calendar::description_cut`]. Left out when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub description_cut: bool,
    /// The event's Google label, when its calendar lists it ([`crate::calendar_labels`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<ShownLabel>,
}

impl ListedEvent {
    fn new(event: CalendarEvent, rights: ListRights, labels: &Labels) -> Self {
        let description_cut = calendar::description_cut(event.description.as_deref());
        let label = labels.of(&event);
        Self {
            event,
            rights,
            description_cut,
            label,
        }
    }
}

/// Mirrored rows as the calendar view takes them.
fn as_listed(conn: &rusqlite::Connection, rows: Vec<CalendarEvent>) -> Result<Vec<ListedEvent>> {
    let rights = super::calendar_edit::list_rights(conn, &rows)?;
    let labels = Labels::load(conn)?;
    Ok(rows
        .into_iter()
        .zip(rights)
        .map(|(event, rights)| ListedEvent::new(event, rights, &labels))
        .collect())
}

/// The active PM flags anchored on a calendar event's iCal UID — shown in the event detail popup so a
/// linked "prepare ahead" / "happening today" flag is visible where the event is. Empty when the event
/// has no UID or no flags. (A calendar flag's `anchor` IS the event's iCal UID — flags.rs.)
#[tauri::command]
pub fn event_flags(state: State<'_, AppState>, uid: String) -> Result<Vec<flags::Flag>> {
    if uid.trim().is_empty() {
        return Ok(Vec::new());
    }
    let conn = state.conn()?;
    Ok(flags::list_active(&conn, Some(flags::ANCHOR_CALENDAR))?
        .into_iter()
        .filter(|f| f.anchor == uid)
        .collect())
}

/// Which project the event in the open panel belongs to, or the one PM guesses. Kept in PM, never on
/// the calendar, so any event has it: a read-only one, an iCloud one, with editing on or off.
#[tauri::command]
pub fn event_project(state: State<'_, AppState>, event_id: String) -> Result<EventProject> {
    let conn = state.conn()?;
    event_projects::describe(&conn, &event_id)
}

/// Say which project an event belongs to (`None`: none), for every time it repeats or this one only.
/// Not a calendar write: nothing leaves PM. Resolves to how the panel reads now.
#[tauri::command]
pub fn set_event_project(
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
    project: Option<String>,
    reach: Reach,
) -> Result<EventProject> {
    let conn = state.conn()?;
    let now = event_projects::choose(&conn, &event_id, project.as_deref(), reach)?;
    drop(conn);
    event_projects::announce_changed(&app);
    Ok(now)
}

/// A project page's meetings: the ones linked to it, and the ones PM thinks may be its own.
#[tauri::command]
pub fn project_meetings(state: State<'_, AppState>, project: String) -> Result<ProjectMeetings> {
    let conn = state.conn()?;
    let today = crate::clock::today_sql_in(resolve_zone(&conn));
    event_projects::meetings(&conn, &project, &today)
}

/// The upcoming events in the mirror, for the focus-view agenda. Each row carries `ended` — the agenda
/// widens the strict "not yet ended" gate to keep events that finished earlier today (in the user's
/// zone) so the view can show them de-emphasised until the user's local midnight.
#[tauri::command]
pub fn list_calendar_events(state: State<'_, AppState>) -> Result<Vec<calendar::AgendaEvent>> {
    let conn = state.conn()?;
    let zone = resolve_zone(&conn);
    calendar::focus_agenda(&conn, calendar::AGENDA_DAYS, zone)
}

/// The travel check's flight evidence about now (docs: travel-check spec 1.3, PR 2): the legs
/// around now (three days back, two ahead) and whether one of the user's own "flight" events started
/// in the last two days (the hint). One read of the mirror under one lock, nothing awaited, nothing
/// written. Main window or the pop-out Calendar: both draw the line.
#[tauri::command]
pub fn flight_evidence(
    state: State<'_, AppState>,
) -> Result<crate::calendar_flights::FlightEvidence> {
    let now = chrono::Utc::now();
    let (from, to) = crate::calendar_flights::evidence_window(now);
    let rows = {
        let conn = state.conn()?;
        crate::calendar_flights::rows_starting_between(&conn, from, to)?
    };
    Ok(crate::calendar_flights::evidence(&rows, now))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::CalendarFacts;
    use std::time::Instant;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const CAL: &str = "gcal:me@x.com:me@x.com";

    fn store() -> (tempfile::TempDir, rusqlite::Connection, calendar::Calendar) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        calendar::upsert_source(
            &conn,
            "gcal:me@x.com",
            "google",
            Some("me@x.com"),
            "me@x.com",
        )
        .unwrap();
        let cal = calendar::Calendar {
            id: CAL.into(),
            source_id: "gcal:me@x.com".into(),
            provider: "google".into(),
            remote_id: Some("me@x.com".into()),
            name: "Me".into(),
            color: None,
            selected: true,
            is_primary: true,
            quiet: false,
            kind: None,
            facts: CalendarFacts::default(),
        };
        calendar::upsert_calendar(&conn, &cal).unwrap();
        (dir, conn, cal)
    }

    fn event(id: &str, summary: &str, etag: &str, updated: &str) -> CalendarEvent {
        CalendarEvent {
            id: format!("{CAL}:{id}"),
            calendar_id: CAL.into(),
            summary: summary.into(),
            start: "2026-10-12T09:00:00Z".into(),
            etag: Some(etag.into()),
            updated: Some(updated.into()),
            ..Default::default()
        }
    }

    fn titles(conn: &rusqlite::Connection) -> Vec<String> {
        calendar::list_all_events(conn)
            .unwrap()
            .into_iter()
            .map(|e| e.summary)
            .collect()
    }

    /// A listing of the whole calendar.
    const WHOLE: calendar::Band = calendar::Band::everything();

    /// A save to last year's event, then a complete fetch of the live band that (rightly) doesn't
    /// list it: the row stays, as no band but history's may remove it, and the save isn't settled
    /// there, so history's own fetch, lagging behind the save, can't put the old version back.
    #[test]
    fn a_live_fetch_leaves_a_saved_history_row_alone() {
        let (_d, conn, cal) = store();
        let edit = super::super::CalendarEditState::default();
        let mut old = event("old", "Offsite", "\"1\"", "2025-10-09T10:00:00Z");
        old.start = "2025-10-12T09:00:00Z".into();
        let live = event("a", "Dentist", "\"1\"", "2026-10-09T10:00:00Z");
        write_fetched_events(
            &conn,
            &edit,
            &cal,
            &WHOLE,
            vec![old.clone(), live.clone()],
            true,
            Instant::now(),
        )
        .unwrap();
        let mut saved = old.clone();
        saved.summary = "Offsite (renamed)".into();
        saved.etag = Some("\"2\"".into());
        calendar::apply_write_effect(&conn, CAL, std::slice::from_ref(&saved), &[]).unwrap();
        edit.recent
            .lock()
            .unwrap()
            .record_upsert(saved, Stamp::now());
        let at = |s: &str| crate::calendar_history::start_instant(s).unwrap();
        let band = calendar::Band::live(at("2026-10-01T00:00:00Z"), at("2027-12-01T00:00:00Z"));
        write_fetched_events(&conn, &edit, &cal, &band, vec![live], true, Instant::now()).unwrap();
        assert_eq!(titles(&conn), vec!["Offsite (renamed)", "Dentist"]);
        assert!(
            !edit.recent.lock().unwrap().is_empty(),
            "not settled by a band that doesn't hold it"
        );
        // History's fetch, begun after the save but still listing the old version.
        let history = calendar::Band::before(at("2026-10-01T00:00:00Z"));
        write_fetched_events(
            &conn,
            &edit,
            &cal,
            &history,
            vec![old],
            true,
            Instant::now(),
        )
        .unwrap();
        assert_eq!(titles(&conn), vec!["Offsite (renamed)", "Dentist"]);
    }

    #[test]
    fn a_sync_that_began_before_a_save_cant_put_the_old_version_back() {
        let (_d, conn, cal) = store();
        let edit = super::super::CalendarEditState::default();
        let before = Instant::now();
        let old = event("a", "Dentist", "\"1\"", "2026-10-09T10:00:00Z");
        write_fetched_events(&conn, &edit, &cal, &WHOLE, vec![old.clone()], true, before).unwrap();
        // The save lands after that sync began.
        let saved = event("a", "Dentist (moved)", "\"2\"", "2026-10-09T11:00:00Z");
        edit.recent
            .lock()
            .unwrap()
            .record_upsert(saved.clone(), Stamp::now());
        // The older fetch finishes now, still showing the old version: the save stays.
        write_fetched_events(&conn, &edit, &cal, &WHOLE, vec![old], true, before).unwrap();
        assert_eq!(titles(&conn), vec!["Dentist (moved)"]);
        assert!(
            !edit.recent.lock().unwrap().is_empty(),
            "not settled by an older fetch"
        );
        // A fetch begun after the save shows it: settled.
        write_fetched_events(
            &conn,
            &edit,
            &cal,
            &WHOLE,
            vec![saved],
            true,
            Instant::now(),
        )
        .unwrap();
        assert_eq!(titles(&conn), vec!["Dentist (moved)"]);
        assert!(edit.recent.lock().unwrap().is_empty());
    }

    const LIVE_FROM: &str = "2026-10-01T00:00:00Z";

    fn history_band() -> calendar::Band {
        calendar::Band::before(crate::calendar_history::start_instant(LIVE_FROM).unwrap())
    }

    /// An event of `day`, at a version of its own.
    fn dated(id: &str, summary: &str, day: &str, version: u32) -> CalendarEvent {
        let updated = format!("2026-10-09T1{version}:00:00Z");
        CalendarEvent {
            start: format!("{day}T09:00:00Z"),
            ..event(id, summary, &format!("\"{version}\""), &updated)
        }
    }

    fn put(conn: &rusqlite::Connection, row: &CalendarEvent) {
        calendar::apply_write_effect(conn, CAL, std::slice::from_ref(row), &[]).unwrap();
    }

    /// A download of history runs beside the change check: an event moved from last year to next week
    /// while it ran, brought in by a check, isn't put back where the download had read it, and one that
    /// a save deleted isn't brought back, even once the save is no longer remembered.
    #[test]
    fn a_history_download_leaves_what_landed_meanwhile() {
        let (_d, conn, cal) = store();
        let edit = super::super::CalendarEditState::default();
        let moved = dated("moved", "Offsite", "2025-10-12", 1);
        let deleted = dated("deleted", "Old lunch", "2025-10-13", 1);
        let gone = dated("gone", "Removed in Google", "2025-10-14", 1);
        for row in [&moved, &deleted, &gone] {
            put(&conn, row);
        }
        let before = calendar::row_versions(&conn, CAL).unwrap();
        let started = Instant::now();
        // While it downloads.
        put(&conn, &dated("moved", "Offsite", "2026-10-20", 2));
        put(&conn, &dated("added", "Added to the past", "2025-10-15", 2));
        calendar::apply_write_effect(&conn, CAL, &[], std::slice::from_ref(&deleted.id)).unwrap();
        let new = dated("new", "Never seen before", "2024-01-02", 1);
        write_slow_listing(
            &conn,
            &edit,
            &cal,
            &history_band(),
            &before,
            vec![moved, deleted, new],
            true,
            started,
        )
        .unwrap();
        let mut held: Vec<(String, String)> = calendar::list_all_events(&conn)
            .unwrap()
            .into_iter()
            .map(|e| (e.summary, e.start))
            .collect();
        held.sort();
        let row = |s: &str, day: &str| (s.to_string(), format!("{day}T09:00:00Z"));
        assert_eq!(
            held,
            vec![
                row("Added to the past", "2025-10-15"),
                row("Never seen before", "2024-01-02"),
                row("Offsite", "2026-10-20"),
            ],
            "and what Google no longer lists still goes"
        );
    }

    /// Two saves of one event while history downloads: the listing, older than both, gets the
    /// remembered save laid over it, which must not then replace a newer row a check has brought in.
    #[test]
    fn a_remembered_save_laid_over_history_doesnt_replace_a_newer_row() {
        let (_d, conn, cal) = store();
        let edit = super::super::CalendarEditState::default();
        let old = dated("a", "Offsite", "2025-10-12", 1);
        put(&conn, &old);
        let before = calendar::row_versions(&conn, CAL).unwrap();
        let started = Instant::now();
        let saved = dated("a", "Offsite (renamed)", "2025-10-12", 2);
        put(&conn, &saved);
        edit.recent
            .lock()
            .unwrap()
            .record_upsert(saved, Stamp::now());
        put(&conn, &dated("a", "Offsite (in Google)", "2025-10-12", 3));
        let band = history_band();
        write_slow_listing(&conn, &edit, &cal, &band, &before, vec![old], true, started).unwrap();
        assert_eq!(titles(&conn), vec!["Offsite (in Google)"]);
    }

    /// A calendar unticked while its history downloads keeps none of it, and one ticked again meanwhile
    /// starts over: unticking forgot the history the pass was adding to.
    #[test]
    fn a_history_download_is_dropped_once_its_calendar_was_unticked() {
        let (_d, conn, cal) = store();
        let from = crate::calendar_history::start_instant(LIVE_FROM).unwrap();
        assert!(
            history_still_wanted(&conn, CAL, false).unwrap(),
            "a first download"
        );
        calendar::set_history_fetched(&conn, CAL, from, 0, from).unwrap();
        assert!(history_still_wanted(&conn, CAL, true).unwrap());
        calendar::prune_unselected(&conn, &["another".to_string()]).unwrap();
        assert!(
            !history_still_wanted(&conn, CAL, true).unwrap(),
            "ticked again, but forgotten"
        );
        let unticked = calendar::Calendar {
            id: "gcal:me@x.com:other".into(),
            selected: false,
            ..cal
        };
        assert!(!history_still_wanted(&conn, &unticked.id, false).unwrap());
    }

    /// However often a calendar's history falls due while a pass runs, the next pass does it once; and a
    /// pass never takes what was noted in another vault.
    #[test]
    fn histories_wait_for_the_next_pass_once_each() {
        let (_d, _conn, cal) = store();
        let other = || calendar::Calendar {
            id: "other".into(),
            ..cal.clone()
        };
        let mut noted = Vec::new();
        for _ in 0..3 {
            note_history_due(&mut noted, 1, vec![cal.clone(), other()], history_band());
        }
        assert_eq!(noted.len(), 2);
        note_history_due(&mut noted, 2, vec![other()], history_band());
        let ids = |due: Vec<HistoryDue>| -> Vec<String> {
            due.into_iter().map(|d| d.calendar.id).collect()
        };
        assert_eq!(ids(take_history_due(&mut noted, 1)), vec![CAL.to_string()]);
        assert_eq!(ids(take_history_due(&mut noted, 2)), vec!["other"]);
        assert!(noted.is_empty());
    }

    /// The sync lock is what the half-minute check gives up on, so no download of history may hold it:
    /// it is taken after the listing is in, and the check hands history over instead of fetching it.
    #[test]
    fn history_downloads_without_the_sync_lock() {
        let source = include_str!("calendars.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let body_of = |name: &str| {
            let start = shipped.find(name).expect("it is there");
            let end = shipped[start..].find("\n}\n").expect("it ends");
            &shipped[start..start + end]
        };
        let band = body_of("async fn write_history_band(");
        let (download, lock) = (band.find("fetch_listing("), band.find("sync_lock.lock()"));
        assert!(download.is_some() && lock.is_some() && download < lock);
        for name in [
            "async fn sync_history(",
            "async fn sync_histories(",
            "fn bring_histories_up_to_date(",
        ] {
            assert!(!body_of(name).contains("sync_lock"), "{name}");
        }
        let check = body_of("async fn check_one_calendar(");
        assert!(!check.contains("sync_history(") && !check.contains("HISTORY_PAGES"));
    }

    #[test]
    fn a_deleted_event_stays_gone_even_from_an_incomplete_fetch() {
        let (_d, conn, cal) = store();
        let edit = super::super::CalendarEditState::default();
        let before = Instant::now();
        let a = event("a", "Dentist", "\"1\"", "2026-10-09T10:00:00Z");
        let b = event("b", "Gym", "\"1\"", "2026-10-09T10:00:00Z");
        write_fetched_events(
            &conn,
            &edit,
            &cal,
            &WHOLE,
            vec![a.clone(), b.clone()],
            true,
            before,
        )
        .unwrap();
        edit.recent.lock().unwrap().record_delete(
            CAL,
            &a.id,
            a.etag.clone(),
            a.updated.clone(),
            Stamp::now(),
        );
        // An incomplete fetch only upserts, so the deleted row is removed explicitly.
        write_fetched_events(&conn, &edit, &cal, &WHOLE, vec![a], false, before).unwrap();
        assert_eq!(titles(&conn), vec!["Gym"]);
    }

    /// C18b: the overview names each Google account's Meet setting by account id, as it does the
    /// default length; an account with none stored, and one that isn't Google's, is missing.
    #[test]
    fn the_overview_says_each_accounts_meet_setting() {
        let (_d, conn, _cal) = store();
        calendar::upsert_source(
            &conn,
            "gcal:work@x.com",
            "google",
            Some("Work@X.com"),
            "Work@X.com",
        )
        .unwrap();
        calendar::upsert_source(&conn, "gcal:new@x.com", "google", Some("new@x.com"), "new")
            .unwrap();
        calendar::upsert_source(&conn, "ics:feed", "other", None, "Feed").unwrap();
        // Another provider's account at an address Google's setting was read for: never named.
        calendar::upsert_source(
            &conn,
            "outlook:work@x.com",
            "microsoft",
            Some("work@x.com"),
            "work@x.com",
        )
        .unwrap();
        calendar::set_auto_meet(&conn, "me@x.com", Some(true)).unwrap();
        calendar::set_auto_meet(&conn, "work@x.com", Some(false)).unwrap();
        // An address no account has: never in the overview.
        calendar::set_auto_meet(&conn, "gone@x.com", Some(true)).unwrap();
        let accounts = calendar::list_sources(&conn, None).unwrap();
        let shown = by_account(&accounts, &calendar::auto_meets(&conn).unwrap());
        let want: BTreeMap<String, bool> = [
            ("gcal:me@x.com".to_string(), true),
            ("gcal:work@x.com".to_string(), false),
        ]
        .into_iter()
        .collect();
        assert_eq!(shown, want);
        let json = serde_json::to_value(&shown).unwrap();
        assert_eq!(json["gcal:me@x.com"], true);
    }

    /// C18b: a disconnect forgets what PM read of the account's Meet setting, as it does its default
    /// length, and clearing the Google client forgets every account's.
    #[test]
    fn a_disconnect_forgets_the_meet_setting() {
        let (_d, conn, _cal) = store();
        calendar::set_auto_meet(&conn, "me@x.com", Some(true)).unwrap();
        calendar::set_default_length(&conn, "me@x.com", Some(30)).unwrap();
        calendar::forget_account_settings(&conn, "Me@X.com").unwrap();
        assert!(calendar::auto_meets(&conn).unwrap().is_empty());
        assert!(calendar::default_lengths(&conn).unwrap().is_empty());
        // The commands themselves (they need the app) forget through those two.
        let source = include_str!("calendars.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let body_of = |name: &str| {
            let start = shipped.find(name).expect("the command is there");
            let end = shipped[start..]
                .find("\n}\n")
                .map_or(shipped.len(), |e| start + e);
            &shipped[start..end]
        };
        assert!(body_of("pub async fn disconnect_google_calendar_account(")
            .contains("calendar::forget_account_settings(&conn, &email)?;"));
        assert!(body_of("fn forget_every_google_account(")
            .contains("calendar::clear_account_settings(conn)?;"));
        // Clearing the credentials also clears Contacts' rows, tokens and settings (the contacts
        // line), and never reaches a person or a link: "Your people stay in PM."
        let clear = body_of("fn forget_every_google_account(");
        assert!(clear.contains("contacts_accounts::clear_all(conn)?;"));
        assert!(clear.contains("contacts_accounts::remove_source(conn, &email)?;"));
        assert!(clear
            .contains("secrets::clear_google_token_for(&contacts_accounts::token_key(&email))?;"));
        assert!(!clear.contains("people::"));
        // Both disconnects that can revoke forget Contacts' write grant with Calendar's.
        assert!(body_of("pub async fn disconnect_google_calendar_account(")
            .contains("forget_write_grants(&conn, &email)?;"));
    }

    /// Marking a calendar quiet tells the views, once it is saved and the guard is gone: a
    /// subscription's "you don't need both" doesn't count a quiet calendar, so it must be asked again
    /// at once. Not through `announce_synced`, which the mods hear: no event changed.
    #[test]
    fn marking_a_calendar_quiet_tells_the_views_and_not_the_mods() {
        let source = include_str!("calendars.rs");
        let start = source
            .find("pub fn set_calendar_quiet(")
            .expect("the command is there");
        let body = &source[start..];
        let body = &body[..body.find("\n}\n").expect("it ends")];
        let saved = body
            .find("calendar::set_calendar_quiet(&*state.conn()?, &calendar_id, quiet)?;")
            .expect("saved in a statement of its own, which lets the guard go");
        let told = body
            .find("tell_views(&app, Vec::new());")
            .expect("the views are told");
        assert!(saved < told, "{body}");
        assert!(!body.contains("announce_synced"), "{body}");
    }

    /// The "older events are still downloading" line stays up while a history fetch is owed: no
    /// marker, a marker from before rows were counted, or one that counted rows and has none behind
    /// it now (an older PM wrote the window back over them). A calendar that counted none is ready.
    #[test]
    fn history_is_not_ready_while_a_marker_has_nothing_behind_it() {
        let (_dir, conn, cal) = store();
        let mirror_start = "2026-11-01T00:00:00Z";
        let ready =
            |cals: &[calendar::Calendar]| history_ready_of(&conn, cals, mirror_start).unwrap();
        let cals = [cal.clone()];
        let marker = |json: &str| {
            crate::db::set_setting(&conn, &format!("calendar_history:{CAL}"), json).unwrap()
        };
        assert!(!ready(&cals), "never downloaded");

        marker(r#"{"checked_at":"2026-11-05T10:00:00Z","stale":false,"marks":0}"#);
        assert!(!ready(&cals), "a marker from before rows were counted");

        marker(r#"{"checked_at":"2026-11-05T10:00:00Z","stale":false,"marks":0,"rows_before":12}"#);
        assert!(!ready(&cals), "twelve counted, none held before the band");
        // What the older PM left: its window only (inside the band and its margin).
        conn.execute(
            "INSERT INTO calendar_events (id, calendar_id, summary, start, end, all_day) VALUES \
             ('e1', ?1, 'x', '2026-11-05T09:00:00Z', '2026-11-05T10:00:00Z', 0), \
             ('e2', ?1, 'x', '2026-10-31T09:00:00Z', '2026-10-31T10:00:00Z', 0)",
            [CAL],
        )
        .unwrap();
        assert!(!ready(&cals), "the live listing's own rows are not history");

        conn.execute(
            "INSERT INTO calendar_events (id, calendar_id, summary, start, end, all_day) VALUES \
             ('e3', ?1, 'x', '2026-06-05T09:00:00Z', '2026-06-05T10:00:00Z', 0)",
            [CAL],
        )
        .unwrap();
        assert!(ready(&cals), "the history is held again");
        // The same rows under a marker from before rows were counted: held, so nothing is owed.
        marker(r#"{"checked_at":"2026-11-05T10:00:00Z","stale":false,"marks":0}"#);
        assert!(ready(&cals), "an uncounted marker over held history");

        conn.execute("DELETE FROM calendar_events", []).unwrap();
        marker(r#"{"checked_at":"2026-11-05T10:00:00Z","stale":false,"marks":0,"rows_before":0}"#);
        assert!(ready(&cals), "a calendar with no old events is ready");

        let unselected = calendar::Calendar {
            selected: false,
            ..cal.clone()
        };
        let feed = calendar::Calendar {
            provider: "apple".into(),
            ..cal.clone()
        };
        let unknown = calendar::Calendar {
            provider: "icloud".into(),
            ..cal.clone()
        };
        marker(r#"{"checked_at":"2026-11-05T10:00:00Z"}"#);
        assert!(
            ready(&[unselected]),
            "an unselected calendar is not waited on"
        );
        assert!(ready(&[feed]), "a feed brings its history with every sync");
        assert!(
            ready(std::slice::from_ref(&unknown)),
            "a calendar PM can't fetch never downloads a history, so nothing waits on it"
        );
        assert!(
            !ready(&[unknown, cal]),
            "the Google calendar beside it still does"
        );
        assert!(ready(&[]), "no calendar, nothing to wait for");
    }

    /// The provider dispatch is exhaustive: Google and Microsoft are fetched by band, the three
    /// subscription tags as a feed, and anything else is refused, never read as a feed (it used to
    /// fail later, as a subscription with no stored URL). Only the subscription tags behave as a
    /// whole listing.
    #[test]
    fn an_unknown_provider_is_refused_never_read_as_a_feed() {
        let (_dir, _conn, cal) = store();
        let of = |provider: &str| calendar::Calendar {
            provider: provider.into(),
            ..cal.clone()
        };
        assert_eq!(fetch_of(&of("google")).unwrap(), Fetch::Google);
        assert_eq!(fetch_of(&of("microsoft")).unwrap(), Fetch::Microsoft);
        for p in calendar::FEED_PROVIDERS {
            assert_eq!(fetch_of(&of(p)).unwrap(), Fetch::Feed, "{p}");
            assert!(whole_listing(&of(p)), "{p}");
        }
        for p in ["iCloud", "ics", "", "Google"] {
            let refused = fetch_of(&of(p)).unwrap_err().to_string();
            assert!(refused.contains("can't read this kind of calendar"), "{p}");
            assert!(!refused.contains("stored URL"), "{p}");
            assert!(!whole_listing(&of(p)), "{p}");
        }
        assert!(!whole_listing(&of("google")));
        assert!(!whole_listing(&of("microsoft")));
        // iCloud is fetched its own way and read whole, like a subscription.
        assert_eq!(fetch_of(&of("icloud")).unwrap(), Fetch::Icloud);
        assert!(whole_listing(&of("icloud")));
    }

    /// An iCloud calendar brings its history with every sync, so a setup with nothing else is never
    /// waiting for older events.
    #[test]
    fn an_icloud_only_setup_has_its_history() {
        let (_dir, conn, cal) = store();
        let cals = [calendar::Calendar {
            provider: "icloud".into(),
            id: "icloudcal:ramit@example.org:home".into(),
            source_id: "icloudcal:ramit@example.org".into(),
            ..cal
        }];
        assert!(history_ready_of(&conn, &cals, "2026-11-01T00:00:00Z").unwrap());
    }

    /// Only Apple refusing the password says Reconnect, and nothing short of a sync that gets
    /// through takes it back.
    #[test]
    fn only_a_refusal_marks_an_icloud_account_for_reconnect() {
        assert_eq!(icloud_failed_state("ok", true), Some("unreachable"));
        assert_eq!(icloud_failed_state("error", true), Some("unreachable"));
        assert_eq!(icloud_failed_state("ok", false), Some("error"));
        assert_eq!(icloud_failed_state("unreachable", false), None);
    }

    /// "Sync now" on one account asks that one; the button for everything, the poll and the Calendar
    /// tab name none and ask them all.
    #[test]
    fn a_sync_asks_the_accounts_it_names_or_all_of_them() {
        let one = vec!["gcal:me@example.com".to_string()];
        assert!(asked_for(None, "ics:1"));
        assert!(asked_for(Some(&one), "gcal:me@example.com"));
        assert!(!asked_for(Some(&one), "outlook:me@example.com"));
        assert!(!asked_for(Some(&[]), "ics:1"));
    }

    /// An iCloud failure is logged as a category, never as its words or anything a server sent.
    #[test]
    fn icloud_failures_are_logged_as_categories() {
        for (error, want) in [
            (DavError::Offline, "no connection"),
            (DavError::Busy(None), "busy"),
            (DavError::SignedOut, "sign-in needed"),
            (DavError::Status(403), "HTTP 403"),
            (DavError::Unreadable, "other"),
        ] {
            assert_eq!(failure_category(&error.into()), want, "{error:?}");
        }
    }

    /// The loop guard through the overview's own check, for a Google and an Outlook calendar alike:
    /// counted rows that are gone are owed, the fetch's stamp (a calendar with no old events counts
    /// zero) ends it.
    #[test]
    fn a_finished_history_fetch_ends_the_wait_for_either_provider() {
        let (_dir, conn, cal) = store();
        let live_from = crate::calendar_history::start_instant("2026-11-01T00:00:00Z").unwrap();
        let at = crate::calendar_history::start_instant("2026-11-05T10:00:00Z").unwrap();
        for provider in ["google", "microsoft"] {
            let cal = calendar::Calendar {
                provider: provider.into(),
                ..cal.clone()
            };
            let cals = [cal.clone()];
            crate::db::set_setting(
                &conn,
                &format!("calendar_history:{}", cal.id),
                r#"{"checked_at":"2026-11-05T10:00:00Z","stale":false,"marks":0,"rows_before":5}"#,
            )
            .unwrap();
            assert!(
                !history_ready_of(&conn, &cals, "2026-11-01T00:00:00Z").unwrap(),
                "{provider}: counted five, none held"
            );
            calendar::set_history_fetched(&conn, &cal.id, at, 0, live_from).unwrap();
            assert!(
                history_ready_of(&conn, &cals, "2026-11-01T00:00:00Z").unwrap(),
                "{provider}: fetched, and the calendar has no old events"
            );
        }
    }

    /// The sync's history pass is async and needs the app, so a test can't run it: pin the lines
    /// that carry the fix instead. An owed fetch is made by the one rule (`owed_fetch`) whichever
    /// provider asks, and a finished pass stamps the count (`set_history_fetched`), which is what
    /// ends the debt.
    #[test]
    fn the_history_pass_makes_an_owed_fetch_and_stamps_the_count() {
        let source = include_str!("calendars.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let start = shipped
            .find("async fn sync_history(")
            .expect("the history pass is there");
        let end = shipped[start..]
            .find("\n}\n")
            .map_or(shipped.len(), |e| start + e);
        let body = &shipped[start..end];
        assert!(body.contains("history::owed_fetch(owed, state_now.as_ref(), chrono::Utc::now())"));
        assert!(body.contains("let fetch = if owed_now {\n        true\n"));
        assert!(body.contains("calendar::note_history_attempt("));
        assert!(body.contains(
            "calendar::set_history_fetched(&conn, &cal.id, at, seen_marks, live_from)?;"
        ));
    }

    /// The calendar view reads what it may offer on a row beside the row's own fields (C14): one
    /// flat object, never a nested one it would miss.
    #[test]
    fn a_listed_row_carries_its_rights_flat() {
        let listed = ListedEvent::new(
            CalendarEvent {
                id: format!("{CAL}:a"),
                calendar_id: CAL.into(),
                summary: "Dentist".into(),
                start: "2026-10-09T10:00:00Z".into(),
                ..Default::default()
            },
            ListRights {
                edit_block: None,
                can_delete: true,
                can_respond: false,
                can_retime: true,
            },
            &Labels::default(),
        );
        let json = serde_json::to_value(&listed).unwrap();
        assert!(json.get("label").is_none(), "left out without one");
        assert_eq!(json["summary"], "Dentist");
        assert_eq!(json["edit_block"], serde_json::Value::Null);
        assert_eq!(json["can_delete"], true);
        assert_eq!(json["can_respond"], false);
        assert_eq!(json["can_retime"], true);
        assert!(json.get("rights").is_none(), "flat, not nested");
        assert!(
            json.get("description_cut").is_none(),
            "left out when not cut"
        );
    }

    /// A description the mirror kept to its cap says so on the calendar view's row, beside the rest
    /// (C19), for the pop-up's "the rest is in Google Calendar".
    #[test]
    fn a_listed_row_says_its_description_was_cut() {
        let listed = ListedEvent::new(
            CalendarEvent {
                id: format!("{CAL}:a"),
                calendar_id: CAL.into(),
                description: Some("x".repeat(8000)),
                ..Default::default()
            },
            ListRights {
                edit_block: None,
                can_delete: false,
                can_respond: false,
                can_retime: false,
            },
            &Labels::default(),
        );
        let json = serde_json::to_value(&listed).unwrap();
        assert_eq!(json["description_cut"], true);
    }

    /// What asking for edit access came to, in the words the view reads (C20b).
    #[test]
    fn an_ask_says_what_came_of_it_flat() {
        let json = |ask: AccessAsk| serde_json::to_value(ask).unwrap();
        assert!(
            json(AccessAsk::Opened {
                owner: "boss@x.org".into()
            }) == serde_json::json!({"outcome": "opened", "owner": "boss@x.org"}),
            "opened, with whom it asked"
        );
        assert!(
            json(AccessAsk::NoMailApp {
                owner: "boss@x.org".into()
            }) == serde_json::json!({"outcome": "no_mail_app", "owner": "boss@x.org"}),
            "no mail app, with whom to write to"
        );
        assert!(
            json(AccessAsk::NoOwner) == serde_json::json!({"outcome": "no_owner"}),
            "nobody to ask"
        );
    }

    /// The ask's command needs the app, so its shape is read from the source (C20b): the window and
    /// the vault's owner checked before anything is read, the DB lock let go before the email
    /// opens, and the email opened detached on the blocking pool, its error logged by kind only.
    /// And the overview computes whom to ask in Rust.
    #[test]
    fn asking_is_checked_like_a_write_and_opens_off_the_main_thread() {
        let source = include_str!("calendars.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let body_of = |name: &str| {
            let start = shipped.find(name).expect("the command is there");
            let end = shipped[start..]
                .find("\n}\n")
                .map_or(shipped.len(), |e| start + e);
            &shipped[start..end]
        };
        let ask = body_of("pub async fn request_calendar_access(");
        let at = |needle: &str| ask.find(needle).unwrap_or(usize::MAX);
        let order = [
            "if !caller_may_write(window.label()) {",
            "require_vault_owner(&app).map_err(",
            "let conn = state.conn()?;",
            // Only a Google sign-in counts as the user's own address or a connected owner.
            "calendar::list_sources(&conn, Some(\"google\"))?;",
            "calendar_ask::ask_plan(&calendars, &addresses, &calendar_id)",
            // The block that holds the lock ends before the email opens.
            "};\n    let Some((owner, link)) = plan else {",
            "spawn_blocking_result(\"ask for access\", move || {",
            "open::that_detached(&link)",
            "e.kind()",
            "Ok(if opened {\n        AccessAsk::Opened { owner }\n    } else {\n        AccessAsk::NoMailApp { owner }",
        ];
        for pair in order.windows(2) {
            assert!(
                at(pair[0]) < at(pair[1]) && at(pair[1]) != usize::MAX,
                "the ask's steps are in order: {} before {}",
                pair[0],
                pair[1]
            );
        }
        assert!(
            !ask.contains("open::that(") && !ask.contains("{e}") && !ask.contains("{e:?}"),
            "never the waiting opener, and never the error's text"
        );
        let overview = body_of("pub async fn calendar_overview(");
        assert!(
            overview.contains(
                "let connected: Vec<&str> = accounts\n        .iter()\n        \
                 .filter(|a| a.provider == \"google\")"
            ),
            "only a Google account is a connected owner: an Outlook sign-in can't share a Google calendar"
        );
        assert!(
            overview.contains("let ask_access = calendar_ask::ask_map(&calendars, &connected);")
        );
    }

    /// The failure line names no calendar, account, URL or token, whatever the error says: ids embed
    /// the account's email and a provider's reply can echo anything.
    #[test]
    fn a_failed_check_logs_a_category_and_nothing_from_the_error() {
        // What must never reach a line. (Not printed on failure either: the line alone shows the leak.)
        let never_logged = ["me@x.com", "gcal:", "token", "SECRET", "calendars/"];
        let errors = [
            Error::Google(crate::google_refusal::GoogleRefusal::new(
                reqwest::StatusCode::FORBIDDEN,
                "me@x.com gcal:me@x.com token=SECRET \
                 https://www.googleapis.com/calendar/v3/calendars/me@x.com/events",
            )),
            Error::Reauth("stored Google token unreadable: me@x.com SECRET".into()),
            Error::Other("bad calendar source id: gcal:me@x.com".into()),
            Error::Other("Google API request failed (me@x.com".into()),
        ];
        let categories: Vec<String> = errors.iter().map(failure_category).collect();
        assert_eq!(categories, ["HTTP 403", "sign-in needed", "other", "other"]);
        for category in &categories {
            let line = failure_line(3, Duration::from_secs(120), category);
            for fragment in never_logged {
                assert!(!line.contains(fragment), "the failure line leaks: {line}");
            }
        }
        assert_eq!(
            failure_line(3, Duration::from_secs(120), "HTTP 403"),
            "calendar: Google calendar update failed (HTTP 403), 3 in a row; next try in 120 s"
        );
        assert_eq!(
            failure_line(0, Duration::from_secs(10), "no connection"),
            "calendar: Google calendar update failed (no connection), not counted; next try in 10 s"
        );
        // The history line has no id slot at all, so the error's text can't reach it either.
        let history = history_failure_line(&failure_category(&errors[0]));
        assert_eq!(
            history,
            "calendar: a calendar's history not brought up to date (HTTP 403); tried again at the next sync"
        );
        for fragment in never_logged {
            assert!(
                !history.contains(fragment),
                "the history line leaks: {history}"
            );
        }
    }

    /// A transport failure's category never carries its (already redacted) URL.
    #[test]
    fn a_network_failure_is_a_kind_not_a_url() {
        let raw = reqwest::blocking::Client::builder()
            .timeout(Duration::from_millis(200))
            .build()
            .expect("blocking client builds")
            .get("https://127.0.0.1:1/calendars/me@x.com/SECRET?token=SECRET")
            .send()
            .expect_err("nothing listens on loopback port 1");
        let category = failure_category(&Error::from(raw));
        assert!(
            ["no connection", "timed out", "network"].contains(&category.as_str()),
            "{category}"
        );
    }
}
