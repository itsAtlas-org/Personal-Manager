// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Link everything at once": an account's calendar, contacts, files and mail, with the right to change
//! things there, from one page at Google or Microsoft ([`crate::one_sign_in`]).
//!
//! The page is asked here. What each service then does with its part is that service's own connect, the same
//! one that links it by itself, so an account linked this way is no different afterwards. One service that
//! can't be linked (its API is off in the person's Google project, a box left empty) leaves the others
//! linked, and says why.
//!
//! **What it turns on is what the person can turn on one by one**: editing the calendar and the files,
//! sending changes to Google Contacts, and filing, sending and rules in mail. It sends nothing by itself:
//! each of those still asks where it asked before.
//!
//! Both links are the main window's and the vault owner's.

use rusqlite::Connection;
use serde::Serialize;
use tauri::AppHandle;

use crate::contacts_accounts::{self, fetch_signed_in_address, key_of, Acct, SyncMode};
use crate::error::{Error, Result};
use crate::mail::store as mail_store;
use crate::one_sign_in::{in_order, Service};
use crate::{
    calendar, calendar_editing, drive, google, microsoft, onedrive, outlook_editing, AppState,
};

use super::connected_edit::files_may_change;
use super::shared::{google_grant_token_keys, main_window_ok, own_client, wrong_account};
use super::vaults::require_vault_owner;
use super::{
    calendars, connectors, contacts_google, contacts_microsoft, mail_google, mail_outlook,
};

/// How a service came out of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Came {
    /// Linked, with everything PM can do there on. (Outlook contacts are only read.)
    On,
    /// Linked, and only read: the box for changes was left empty.
    Reads,
    /// Google Contacts, with sending paused: changes from before wait to be sent, and turning it on sends
    /// them.
    Held,
    /// Not linked. `says` has why.
    Not,
}

#[derive(Debug, Clone, Serialize)]
pub struct Linked {
    pub service: Service,
    pub came: Came,
    pub says: Option<String>,
}

/// What a page that asked for everything came to.
#[derive(Debug, Serialize)]
pub struct LinkedEverything {
    pub email: String,
    pub services: Vec<Linked>,
}

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Accounts can only be linked in PM's main window.".into(),
    ))
}

fn chosen(services: Vec<Service>) -> Result<Vec<Service>> {
    let services = in_order(services);
    if services.is_empty() {
        return Err(Error::Other("Choose at least one thing to link.".into()));
    }
    Ok(services)
}

fn linked(service: Service, done: Result<Came>) -> Linked {
    let (came, says) = match done {
        Ok(came) => (came, None),
        Err(e) => (Came::Not, Some(e.to_string())),
    };
    Linked {
        service,
        came,
        says,
    }
}

/// What a Google page left out for a service, if PM can't link it without.
fn unticked(service: Service) -> Error {
    let what = match service {
        Service::Calendar => "see your calendars",
        Service::Contacts => "see your contacts",
        Service::Files => "see your files",
        Service::Mail => "read your mail and its labels",
    };
    Error::Other(format!(
        "Google didn't give PM permission to {what}. Try again and leave its box ticked."
    ))
}

/// Whether taking `granted` for the files of an account would end the backups PM keeps there: they need a
/// permission of their own, on the same sign-in.
fn ends_backups(service: Service, granted: &str, email: &str) -> Result<bool> {
    Ok(service == Service::Files
        && !google::scope_set_has(granted, google::DRIVE_FILE_SCOPE)
        && google::token_has_scope(&drive::account_token_key(email), google::DRIVE_FILE_SCOPE)?)
}

/// Link `services` of a Google account with one page. `email` is an account PM knows already, whose own
/// Cloud project is used if it has one; `client_id` and `client_secret` are a project pasted for a new one.
#[tauri::command]
pub async fn link_google_everything(
    window: tauri::Window,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    services: Vec<Service>,
    email: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<LinkedEverything> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let services = chosen(services)?;
    let own = own_client(client_id, client_secret)?;
    let known = email.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let epoch = state.store_epoch();
    let scopes = google::everything_scopes(&services);
    let label = "Google account";
    let whole = match (&own, &known) {
        (Some((id, secret)), _) => {
            google::run_consent_with_client(&app, &scopes, label, id.clone(), secret.clone())
                .await?
        }
        (None, Some(email)) => {
            // Through the project that one of its services signed in through before.
            let key = google_grant_token_keys(&*state.conn()?, email)?
                .into_iter()
                .next()
                .unwrap_or_else(|| drive::account_token_key(email));
            google::run_consent_for_key(&app, &key, email, &scopes, label).await?
        }
        (None, None) => google::run_consent(&app, &scopes, label).await?,
    };
    let email = key_of(&fetch_signed_in_address(&whole).await?);
    if let Some(meant) = known.filter(|k| *k != email) {
        return Err(wrong_account(&meant, &email));
    }
    let granted = whole.scope.clone().unwrap_or_default();
    let mut out = Vec::new();
    for service in services {
        // The store the person linked from: the page, and each service's first questions, take time.
        super::shared::store_unchanged(&state, epoch, "Google")?;
        let done = google_part(&app, &own, &whole, &granted, &email, service).await;
        out.push(linked(service, done));
    }
    Ok(LinkedEverything {
        email,
        services: out,
    })
}

async fn google_part(
    app: &AppHandle,
    own: &Option<(String, String)>,
    whole: &google::Token,
    granted: &str,
    email: &str,
    service: Service,
) -> Result<Came> {
    if !google::reads(granted, service) {
        return Err(unticked(service));
    }
    if ends_backups(service, granted, email)? {
        return Err(Error::Other(
            "PM keeps backups in this account's Drive, and Google didn't give it permission to go on with \
             them. Try again and leave every box ticked."
                .into(),
        ));
    }
    let part = Some(google::part_for(whole, service));
    let own = own.clone();
    let came = if google::changes(granted, service) {
        Came::On
    } else {
        Came::Reads
    };
    match service {
        Service::Calendar => {
            calendars::do_connect_google_calendar(app, own, None, None, false, part).await?;
        }
        Service::Contacts => {
            let done =
                contacts_google::link_account(app, own, None, SyncMode::Live, false, part).await?;
            if done.held {
                return Ok(Came::Held);
            }
        }
        Service::Files => {
            connectors::do_connect_drive(app, own, None, None, false, part).await?;
        }
        Service::Mail => {
            mail_google::link_part(app, own, google::part_for(whole, service)).await?;
        }
    }
    Ok(came)
}

/// The same for a Microsoft account.
#[tauri::command]
pub async fn link_microsoft_everything(
    window: tauri::Window,
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    services: Vec<Service>,
    email: Option<String>,
) -> Result<LinkedEverything> {
    require_main_window(&window)?;
    require_vault_owner(&app)?;
    let services = chosen(services)?;
    let known = email.map(|e| key_of(&e)).filter(|e| !e.is_empty());
    let epoch = state.store_epoch();
    let scopes = microsoft::everything_scopes(&services);
    let whole = microsoft::run_consent(&app, &scopes, "Microsoft account")
        .await
        .map_err(said_no)?;
    let (address, _) = microsoft::me(&whole).await?;
    let email = key_of(&address);
    if let Some(meant) = known.filter(|k| *k != email) {
        return Err(Error::Other(format!(
            "You chose {meant} but signed in as {email}. Pick the same account on Microsoft's page. PM \
             didn't keep the {email} sign-in."
        )));
    }
    let mut out = Vec::new();
    for service in services {
        super::shared::store_unchanged(&state, epoch, "Microsoft")?;
        out.push(linked(service, microsoft_part(&app, &whole, service).await));
    }
    Ok(LinkedEverything {
        email,
        services: out,
    })
}

async fn microsoft_part(
    app: &AppHandle,
    whole: &microsoft::Token,
    service: Service,
) -> Result<Came> {
    if !microsoft::holds(whole.scope.as_deref(), service) {
        return Err(Error::Other(
            "Microsoft didn't give PM permission for this. For a work or school account, its admin may have \
             to approve your Microsoft app first."
                .into(),
        ));
    }
    let part = microsoft::part_for(whole, service);
    match service {
        Service::Calendar => {
            calendars::do_connect_outlook_calendar(app, None, false, Some(part)).await?;
        }
        Service::Contacts => {
            contacts_microsoft::link_account(app, None, SyncMode::Live, false, Some(part)).await?;
        }
        Service::Files => {
            connectors::do_connect_onedrive(app, None, false, Some(part)).await?;
        }
        Service::Mail => {
            mail_outlook::link_part(app, part).await?;
        }
    }
    Ok(Came::On)
}

/// A no on Microsoft's page. For a work account it is most often the organisation's.
fn said_no(e: Error) -> Error {
    let words = e.to_string();
    let refused = ["access_denied", "consent_required", "admin_consent"];
    if refused.iter().any(|r| words.contains(r)) {
        return Error::Other(
            "Microsoft didn't allow it, so nothing changed. If this is a work or school account, its admin \
             may have to approve your Microsoft app first. Mail is what most often needs that, so it may work \
             without it."
                .into(),
        );
    }
    e
}

// --- what an account doesn't let PM do yet ---------------------------------------------------------

/// A service of a linked account that "Allow everything" would ask for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub service: Service,
    /// PM reads it already, and may not change anything there.
    pub linked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AccountLeft {
    /// "google" or "microsoft".
    pub company: String,
    pub email: String,
    pub left: Vec<Left>,
}

/// For each Google and Microsoft account PM knows, what it isn't linked for or may only read. What the
/// person chose for a service stays theirs, so it isn't in here: editing or sending that is paused, and
/// contacts that were to be copied once. Reads no keychain and no network.
#[tauri::command]
pub fn accounts_not_everything(state: tauri::State<'_, AppState>) -> Result<Vec<AccountLeft>> {
    not_everything(&*state.conn()?)
}

fn not_everything(conn: &Connection) -> Result<Vec<AccountLeft>> {
    let mut stmt = conn.prepare(
        "SELECT provider, service, account_email FROM connector_sources \
          WHERE provider IN ('google', 'microsoft') AND account_email IS NOT NULL ORDER BY created_at, id",
    )?;
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<std::result::Result<Vec<(String, String, String)>, _>>()?;
    let mail = mail_store::accounts(conn)?;
    let mut accounts: Vec<(String, String)> = Vec::new();
    for (company, _, email) in &rows {
        if !accounts
            .iter()
            .any(|(c, e)| c == company && e.eq_ignore_ascii_case(email))
        {
            accounts.push((company.clone(), email.clone()));
        }
    }
    let mut out = Vec::new();
    for (company, email) in accounts {
        let google = company == "google";
        let row = |service: &str| {
            rows.iter()
                .find(|(c, s, e)| *c == company && s == service && e.eq_ignore_ascii_case(&email))
                .map(|(_, _, stored)| stored.as_str())
        };
        let mut left = Vec::new();
        let mut look = |service, linked: bool, all: bool| {
            if !all {
                left.push(Left { service, linked });
            }
        };

        let has = row(calendar::SERVICE).is_some();
        let choice = if google {
            calendar_editing::choice(conn, &email)?
        } else {
            outlook_editing::choice(conn, &email)?
        };
        look(Service::Calendar, has, has && choice.is_some());

        let acct = Acct::new(&company, &email);
        let has = row(contacts_accounts::SERVICE).is_some();
        let once = contacts_accounts::sync_mode_for(conn, acct)? == Some(SyncMode::Once);
        let sends = !google || contacts_accounts::writing_choice_for(conn, acct)?.is_some();
        look(Service::Contacts, has, once || (has && sends));

        let stored = row(if google {
            drive::SERVICE
        } else {
            onedrive::SERVICE
        });
        let may = match stored {
            Some(email) if google => files_may_change(conn, &drive::account_token_key(email))?,
            Some(email) => files_may_change(conn, &onedrive::account_token_key(email))?,
            None => false,
        };
        look(Service::Files, stored.is_some(), may);

        let provider = if google {
            mail_store::Provider::Gmail
        } else {
            mail_store::Provider::Outlook
        };
        let there = mail
            .iter()
            .find(|a| a.provider == provider && a.owner.eq_ignore_ascii_case(&email))
            .map(|a| &a.sign_in);
        let all = there.is_some_and(|s| s.sends && s.rules && (s.files || !google));
        look(Service::Mail, there.is_some(), all);

        if !left.is_empty() {
            out.push(AccountLeft {
                company,
                email,
                left,
            });
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::super::shared::temp_db;
    use super::*;
    use crate::calendar_editing::Choice;

    fn left_of(conn: &Connection, company: &str) -> Vec<(Service, bool)> {
        not_everything(conn)
            .unwrap()
            .into_iter()
            .find(|a| a.company == company)
            .map(|a| a.left.iter().map(|l| (l.service, l.linked)).collect())
            .unwrap_or_default()
    }

    /// Each thing that is allowed leaves the list, and what the person chose otherwise is not asked for.
    #[test]
    fn an_account_lists_what_it_does_not_let_pm_do() {
        use Service::*;
        let (_dir, conn) = temp_db();
        assert!(not_everything(&conn).unwrap().is_empty());
        let me = "mia@example.org";
        calendar::upsert_source(&conn, "gcal:mia@example.org", "google", Some(me), me).unwrap();
        assert_eq!(
            left_of(&conn, "google"),
            [
                (Calendar, true),
                (Contacts, false),
                (Files, false),
                (Mail, false)
            ]
        );
        calendar_editing::set_choice(&conn, me, Some(Choice::Paused)).unwrap();
        // Another spelling is the same account.
        drive::upsert_account(&conn, "Mia@Example.org", "Mia").unwrap();
        mail_store::link_gmail(&conn, me, true, false).unwrap();
        assert_eq!(
            left_of(&conn, "google"),
            [(Contacts, false), (Files, true), (Mail, true)]
        );
        contacts_accounts::set_sync_mode_for(&conn, Acct::google(me), Some(SyncMode::Once))
            .unwrap();
        mail_store::link_gmail(&conn, me, true, true).unwrap();
        mail_store::let_rules(&conn, "gmail:mia@example.org", true).unwrap();
        assert_eq!(left_of(&conn, "google"), [(Files, true)]);
        assert_eq!(not_everything(&conn).unwrap().len(), 1);

        // Outlook contacts are only read, so linked is all there is.
        onedrive::upsert_account(&conn, me, "Mia").unwrap();
        contacts_accounts::upsert_source_for(&conn, Acct::new("microsoft", me)).unwrap();
        contacts_accounts::set_sync_mode_for(
            &conn,
            Acct::new("microsoft", me),
            Some(SyncMode::Live),
        )
        .unwrap();
        assert_eq!(
            left_of(&conn, "microsoft"),
            [(Calendar, false), (Files, true), (Mail, false)]
        );
    }

    #[test]
    fn a_service_that_fails_says_why_and_leaves_the_others() {
        let no = linked(Service::Files, Err(unticked(Service::Files)));
        assert_eq!(no.came, Came::Not);
        assert!(no.says.unwrap().contains("see your files"));
        let json = serde_json::to_value(linked(Service::Mail, Ok(Came::Reads))).unwrap();
        assert_eq!(json["service"], "mail");
        assert_eq!(json["came"], "reads");
        assert!(chosen(Vec::new()).is_err());
    }

    #[test]
    fn a_no_on_microsofts_page_names_the_admin() {
        let said = said_no(Error::Other("declined: access_denied".into())).to_string();
        assert!(said.contains("admin") && said.contains("nothing changed"));
        assert_eq!(
            said_no(Error::Other("Timed out.".into())).to_string(),
            "Timed out."
        );
    }

    #[test]
    fn linking_is_the_main_windows_and_the_owners() {
        let source = include_str!("everything.rs");
        let shipped = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let commands: Vec<&str> = shipped.split("#[tauri::command]").skip(1).collect();
        assert_eq!(commands.len(), 3);
        for chunk in &commands[..2] {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(body
                .trim_start()
                .starts_with("require_main_window(&window)?;\n    require_vault_owner(&app)?;"));
        }
        assert!(commands[2].starts_with("\npub fn accounts_not_everything("));
    }
}
