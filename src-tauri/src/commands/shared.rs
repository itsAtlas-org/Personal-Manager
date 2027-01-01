// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The helpers with no owning surface, and the shared test fixture.
//!
//! Deliberately small. A helper belongs with the module that owns its subject; only one
//! that would otherwise have to pick arbitrarily between two callers lands here.

use std::collections::BTreeSet;

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::backup::schedule::gdrive_account as backup_account;
use crate::db;
use crate::error::{Error, Result};
use crate::secret::Secret;
use crate::settings::TIME_ZONE_KEY;

/// Normalize the optional per-account client (id + secret) passed at connect time into
/// `Some((id, secret))` only when BOTH are non-empty; blank means "use the shared client". Lets an
/// Advanced-Protection account sign in with its own Cloud project (see
/// [`secrets::set_google_client_for_account`]). Errors if exactly one of the two is supplied.
pub(super) fn own_client(
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<Option<(String, String)>> {
    let id = client_id.unwrap_or_default().trim().to_string();
    let secret = client_secret.unwrap_or_default().trim().to_string();
    match (id.is_empty(), secret.is_empty()) {
        (true, true) => Ok(None),
        (false, false) => Ok(Some((id, secret))),
        _ => Err(Error::Other(
            "Enter both the account's Client ID and Client secret, or leave both blank to use the \
             shared client."
                .into(),
        )),
    }
}

/// The store changed (another vault opened) while a provider's page was open or its check ran: nothing may
/// be saved for the store the user started in, so the sign-in is dropped, naming `who` they waited on.
pub(super) fn store_unchanged(state: &crate::AppState, epoch: u64, who: &str) -> Result<()> {
    if state.store_epoch() == epoch {
        Ok(())
    } else {
        Err(Error::Other(format!(
            "The vault changed while {who} was asking, so PM didn't keep the sign-in."
        )))
    }
}

// --- a sign-in saved by a connect that then fails ---
//
// A connect saves the account's sign-in first and writes its row after. Disconnect and "Remove PM
// data" go by the rows, so a sign-in saved for an account that never got one could not be named again.

/// Taken just before a connect saves a sign-in, so that a connect that then fails can remove it. It
/// is removed only when the keychain held none under its key before, and PM listed no account under
/// it, then and now. The keychain's keys are the account's, not the vault's, while "listed" covers only
/// the store that is open: a sign-in held before may be one another vault still uses.
pub(super) struct NewSignIn {
    token_key: String,
    clear: fn(&str) -> Result<()>,
    had: bool,
    was_listed: bool,
}

impl NewSignIn {
    pub(super) fn before_save(
        conn: &Connection,
        token_key: &str,
        saved: fn(&str) -> Result<Option<Secret>>,
        clear: fn(&str) -> Result<()>,
    ) -> Result<Self> {
        Ok(Self {
            token_key: token_key.to_string(),
            clear,
            // A keychain that can't say is read as holding one.
            had: !matches!(saved(token_key), Ok(None)),
            was_listed: lists_sign_in(conn, token_key)?,
        })
    }

    /// `outcome`, unchanged, once the sign-in of a failed connect is gone. Best effort: the error the
    /// person sees is the one that stopped the connect. The caller holds the key's refresh lock, and
    /// `conn` is `None` when the store can't be had.
    pub(super) fn settle<T>(&self, conn: Option<&Connection>, outcome: Result<T>) -> Result<T> {
        if outcome.is_err()
            && !self.had
            && !self.was_listed
            && !conn.is_some_and(|c| lists_sign_in(c, &self.token_key).unwrap_or(false))
        {
            let _ = (self.clear)(&self.token_key);
        }
        outcome
    }

    /// [`Self::settle`] for a connect that holds neither the key's refresh lock nor the DB guard.
    pub(super) async fn settle_locked<T>(
        &self,
        state: &crate::AppState,
        outcome: Result<T>,
    ) -> Result<T> {
        if outcome.is_ok() {
            return outcome;
        }
        let _refresh = crate::oauth_loopback::refresh_lock(&self.token_key).await;
        let conn = state.conn();
        self.settle(conn.ok().as_deref(), outcome)
    }
}

/// Whether PM lists an account under the keychain key `token_key`: a connector row, or the backup's
/// account, which signs in through its Drive key and may have no row. Case is ignored, as Windows
/// ignores it in a credential's name.
fn lists_sign_in(conn: &Connection, token_key: &str) -> Result<bool> {
    let mut stmt = conn.prepare(
        "SELECT provider, service, account_email FROM connector_sources \
         WHERE account_email IS NOT NULL",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut listed: Vec<String> = rows
        .iter()
        .filter_map(|(provider, service, email)| {
            crate::secrets::token_key_for(provider, service, email)
        })
        .collect();
    listed.extend(backup_account(conn)?.map(|b| crate::drive::account_token_key(&b)));
    Ok(listed.iter().any(|k| k.eq_ignore_ascii_case(token_key)))
}

// --- one Google grant, several PM features ---
//
// Calendar, Drive (with Sheets), the Drive backup, Contacts, Mail and Health all sign in to a Google account through
// the same OAuth client, so they share one grant at Google — and revoking ANY of their tokens removes
// that whole grant ("Revocation removes all OAuth 2.0 scopes previously granted to a project", per
// Google's native-app OAuth guide). They also share the account's own client when it has one (an
// Advanced-Protection account; every token that client minted refreshes through it, see
// `google::client_creds_for_token`). So a disconnect may revoke, or forget that client, only when it
// is the last PM feature still using the account. Every Google disconnect decides that here, in one
// place. Contacts is a user only while its account has a sign-in: a Copy once account that let go of
// its sign-in no longer holds the grant open.

/// One PM feature that signs in to a Google account. Serialized into [`GoogleDisconnect`], whose
/// strings the UI's `GoogleUse` union mirrors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GoogleUse {
    Calendar,
    Drive,
    Backup,
    /// After the others, so adding it reorders nothing a disconnect already reported.
    Contacts,
    /// The same.
    Mail,
    /// Searching the account through Google's MCP servers. The same.
    Live,
    /// The same.
    Health,
}

/// What a Google disconnect returns: the features that still use the account, and so kept PM's grant
/// at Google alive. Empty when the disconnect was the last one and the grant was revoked.
#[derive(Debug, Serialize)]
pub struct GoogleDisconnect {
    pub kept_for: Vec<GoogleUse>,
    /// The kept grant still lets PM change the account's calendar events: editing was granted once and
    /// never revoked ([`crate::calendar_editing::write_granted`]). Only a Calendar disconnect sets it.
    pub calendar_write: bool,
    /// The kept grant still lets PM change the account's contacts: sending was granted once and the
    /// grant was never revoked ([`crate::contacts_accounts::write_granted`]). Any disconnect may set
    /// it, since the grant is shared. Left out of the JSON when false.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub contacts_write: bool,
}

/// Every PM feature currently signed in to `email`'s Google account. Emails match without regard to
/// case: Calendar stores them lowercased, Drive as Google's `about` returns them, and the backup
/// setting as the user's choice. An empty backup setting means "no backup account" (disconnecting
/// backup writes `""` rather than deleting the key).
pub(super) fn google_grant_users(conn: &Connection, email: &str) -> Result<BTreeSet<GoogleUse>> {
    let mut users: BTreeSet<GoogleUse> = google_connector_rows(conn, email)?
        .iter()
        .filter_map(|(s, _)| match s.as_str() {
            crate::calendar::SERVICE => Some(GoogleUse::Calendar),
            crate::drive::SERVICE => Some(GoogleUse::Drive),
            // Without this arm a Calendar disconnect would revoke Contacts' access, and the reverse.
            crate::contacts_accounts::SERVICE => Some(GoogleUse::Contacts),
            crate::google::MAIL_SERVICE => Some(GoogleUse::Mail),
            // In a project of its own it is a grant of its own.
            live if crate::google_live::Part::of(live).is_some() => {
                crate::google::live_shares_grant(email).then_some(GoogleUse::Live)
            }
            crate::google::HEALTH_SERVICE => Some(GoogleUse::Health),
            _ => None,
        })
        .collect();
    if backup_account(conn)?.is_some_and(|a| a.eq_ignore_ascii_case(email)) {
        users.insert(GoogleUse::Backup);
    }
    Ok(users)
}

/// A revoke ended `email`'s whole grant at Google, so every write scope it held goes with it: forget
/// that Calendar editing and Contacts sending were ever granted.
pub(super) fn forget_write_grants(conn: &Connection, email: &str) -> Result<()> {
    crate::calendar_editing::forget_write_grant(conn, email)?;
    crate::contacts_accounts::forget_write_grant(conn, email)
}

/// The Google connector rows for `email`'s account, as `(service, account_email as stored)`. The
/// stored spelling matters: each connector builds its keychain token key from it.
fn google_connector_rows(conn: &Connection, email: &str) -> Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT service, account_email FROM connector_sources \
         WHERE provider = 'google' AND account_email IS NOT NULL \
           AND lower(account_email) = lower(?1)",
    )?;
    let rows = stmt
        .query_map(params![email], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// The keychain token keys of every grant `email`'s account holds in PM, each built from the spelling
/// its owner saved it under: the connector rows, plus the backup's Drive-key token — which has no
/// connector row when the account backs up without being a Drive connector (a backup-only first
/// connect, or a Drive disconnect that kept the token for backup). De-duplicated.
pub(super) fn google_grant_token_keys(conn: &Connection, email: &str) -> Result<Vec<String>> {
    let mut keys: Vec<String> = google_connector_rows(conn, email)?
        .into_iter()
        .filter_map(|(service, stored)| crate::secrets::token_key_for("google", &service, &stored))
        .collect();
    if let Some(backup) = backup_account(conn)?.filter(|b| b.eq_ignore_ascii_case(email)) {
        keys.push(crate::drive::account_token_key(&backup));
    }
    keys.sort();
    keys.dedup();
    Ok(keys)
}

/// Before an account's own client is saved (or replaced), pin each grant the account already holds
/// (`token_keys`, from [`google_grant_token_keys`]) to the client it refreshes through now, so the
/// new client can't redirect an older token. Per key, by that key's own spelling — the same legacy
/// rule the refresh applies — not by the connect's email. Only tokens saved before minting clients
/// were recorded are touched.
pub(super) async fn pin_existing_grants(token_keys: &[String]) -> Result<()> {
    for key in token_keys {
        crate::google::pin_legacy_token(key).await?;
    }
    Ok(())
}

/// Every spelling a Google account PM signs in to is stored under — the connector rows plus the
/// backup account — de-duplicated exactly, in first-stored order. The candidates for "use the project
/// already saved for this account". Every spelling is kept, not one per person, because an own client
/// saved before 3.139.8 sits under exactly the spelling its connector used, and only that spelling's
/// lookup falls back to it; the caller de-duplicates people after resolving.
pub(super) fn google_account_emails(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT account_email FROM connector_sources \
         WHERE provider = 'google' AND account_email IS NOT NULL ORDER BY created_at",
    )?;
    let mut stored: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .collect();
    stored.extend(backup_account(conn)?);
    let mut seen = BTreeSet::new();
    stored.retain(|e| seen.insert(e.clone()));
    Ok(stored)
}

/// The account a connect should sign in as through its saved project: blank means none.
pub(super) fn saved_project_account(account: Option<String>) -> Option<String> {
    account
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty())
}

/// The error for a sign-in that picked a different account in Google's chooser than the one asked for.
///
/// PM drops that sign-in without revoking it. Google keeps one grant per account and project, so the
/// token it returns belongs to any grant the account already gave this project — on another PM
/// install, say — and a revoke would end that one too; this device can't tell the two apart, so it
/// leaves the choice to the user.
pub(super) fn wrong_account(expected: &str, signed_in_as: &str) -> Error {
    Error::Other(format!(
        "You chose {expected} but signed in as {signed_in_as}. Pick the same account in Google's \
         chooser. PM didn't keep the {signed_in_as} sign-in; if you don't use PM with that \
         account anywhere, you can remove its access at myaccount.google.com/permissions."
    ))
}

/// [`wrong_account`] for Microsoft's page.
pub(super) fn wrong_microsoft_account(expected: &str, signed_in_as: &str) -> Error {
    let email = signed_in_as.trim();
    Error::Other(format!(
        "You chose {expected} but signed in as {email}. Pick the same account on Microsoft's \
         page. PM didn't keep the {email} sign-in."
    ))
}

/// For a sign-in that was to add an account (`adding`): refuse one that PM reads already. Its own sign-in
/// asked for reading only, so keeping it would quietly take away the editing, filing or sending that the
/// account has. Asked before anything is saved, and PM lets go of the sign-in as in [`wrong_account`].
pub(super) fn only_new(
    adding: bool,
    linked: impl FnOnce() -> Result<bool>,
    email: &str,
    company: &str,
) -> Result<()> {
    if adding && linked()? {
        return Err(Error::Other(format!(
            "{email} is already linked, so nothing changed. To add another account, pick that one on \
             {company}'s page."
        )));
    }
    Ok(())
}

/// What one Google disconnect may release, given every feature using the account
/// ([`google_grant_users`]) and the one leaving.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct GrantRelease {
    /// Revoke at Google — only when nothing else uses the account, since a revoke ends the grant for
    /// every feature at once.
    pub revoke: bool,
    /// Forget the account's own (Advanced-Protection) client — same condition: the remaining
    /// features' tokens refresh through it.
    pub forget_account_client: bool,
    /// Keep the leaving feature's own token. Only Drive leaving while backup stays: the backup signs
    /// in through the Drive token key, and a re-granted `drive.file` has no authority over the
    /// archives the old grant uploaded (#600).
    pub keep_own_token: bool,
    /// The features that keep the grant alive, for the UI to name.
    pub kept_for: Vec<GoogleUse>,
}

/// Decide what a disconnect of `leaving` may release. Pure, so every combination is table-tested.
pub(super) fn release_plan(users: &BTreeSet<GoogleUse>, leaving: GoogleUse) -> GrantRelease {
    let kept_for: Vec<GoogleUse> = users.iter().copied().filter(|u| *u != leaving).collect();
    let last = kept_for.is_empty();
    GrantRelease {
        revoke: last,
        forget_account_client: last,
        keep_own_token: leaving == GoogleUse::Drive && kept_for.contains(&GoogleUse::Backup),
        kept_for,
    }
}

// --- changes outside PM ---

/// Whether a command called from the window labelled `label` may change something outside PM (a
/// Google calendar, from #884). The main window and the pop-out Calendar (decided 2026-11-11):
/// PM's commands aren't ACL-gated per window, so the always-on-top briefing window can call any of
/// them, and a write belongs where its Undo, its guest prompt and its errors are shown. Both
/// allowed windows mount the same `CalendarView`, which shows all three; the briefing window shows
/// none of them, and a window added later is refused until it does. Pure, so it's tested without a
/// window.
pub(super) fn caller_may_write(label: &str) -> bool {
    label == "main" || label == crate::popout::CALENDAR_LABEL
}

/// [`caller_may_write`] as a command guard.
pub(super) fn require_calendar_window(window: &tauri::Window) -> Result<()> {
    if caller_may_write(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "Calendar changes can only be made from PM's main window or the pop-out Calendar."
                .into(),
        ))
    }
}

// --- people ---

/// Whether a command called from the window labelled `label` may read the address book: the main
/// window and the pop-out Calendar, whose meeting card looks people up and names guests. Like
/// [`caller_may_write`] this is an allow-list, so the always-on-top briefing window and any window
/// added later are refused until they are given a reason. Pure, so it's tested without a window.
pub(super) fn people_window_ok(label: &str) -> bool {
    label == crate::mods::MAIN_LABEL || label == crate::popout::CALENDAR_LABEL
}

/// [`people_window_ok`] as a command guard. Its own words: the calendar guard's wording would tell
/// someone opening a person that "calendar changes" were the problem.
pub(super) fn require_people_window(window: &tauri::Window) -> Result<()> {
    if people_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "People can only be opened from PM's main window or the pop-out Calendar.".into(),
        ))
    }
}

/// Whether the window labelled `label` is exactly the main window. Pure, like [`people_window_ok`].
pub(super) fn main_window_ok(label: &str) -> bool {
    label == crate::mods::MAIN_LABEL
}

/// [`main_window_ok`] as the people commands' guard: every command that changes the address book
/// (and the label read that serves only the People tab) belongs to the main window, where the Undo
/// strips and the confirmations are shown. People-named because its words are about the address
/// book; another feature's main-window check says its own (see `mods::main_only_label`).
pub(super) fn require_people_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "The address book can only be used from PM's main window.".into(),
        ))
    }
}

// --- helpers ---
// NOTE: there is deliberately no `iso_now(&AppState)` helper here. One existed and took
// `state.conn()` internally, which self-deadlocked the non-reentrant DB mutex when called
// with the guard already held (it froze every fresh-vault boot). Use `ingest::iso_now(&conn)`
// with the connection you already hold.

/// Resolve the user's stored IANA zone to a `chrono_tz::Tz`. Falls back to UTC when
/// the key is unset, empty, or unparseable — chrono `Local` only yields an offset
/// (no IANA name, DST-unstable), so the canonical zone is supplied by the frontend
/// (`Intl`) and stored; UTC is the stable default matching every `strftime('now')`.
/// Infallible by design (worst case UTC) so call sites stay one-liners.
pub(crate) fn resolve_zone(conn: &Connection) -> chrono_tz::Tz {
    try_resolve_zone(conn).unwrap_or(chrono_tz::Tz::UTC)
}

/// [`resolve_zone`] that says when the store could not be READ. An unset or unparseable zone is still
/// UTC (that is the rule, not a failure); only a failed read is an error. The daily limit asks this
/// one: it must not count the wrong day because a read quietly became UTC.
pub(crate) fn try_resolve_zone(conn: &Connection) -> crate::error::Result<chrono_tz::Tz> {
    use std::str::FromStr;
    Ok(db::get_setting(conn, TIME_ZONE_KEY)?
        .and_then(|s| chrono_tz::Tz::from_str(s.trim()).ok())
        .unwrap_or(chrono_tz::Tz::UTC))
}

/// A throwaway encrypted store (also exercises the migration-in-transaction
/// path in `db::open`).
#[cfg(test)]
pub(super) fn temp_db() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.sqlite");
    let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let conn = db::open(&path, key).unwrap();
    (dir, conn)
}

/// For the tests of the connects: `function` refuses an account PM has ([`only_new`]), and another account
/// than the one to sign in again ([`wrong_account`]), before anything of the new sign-in is kept, the
/// account's own project included.
#[cfg(test)]
pub(super) fn asks_before_it_saves(source: &str, function: &str) {
    let body = &source[source.find(function).unwrap()..];
    let body = &body[..body.find("\n}\n").unwrap()];
    let asked = body
        .find("only_new(")
        .unwrap_or_else(|| panic!("{function}"));
    // Mail's `link` asks that in a function of its own, which has its own tests.
    let checked = body.find("Err(wrong_").unwrap_or(0);
    assert!(checked > 0 || function == "async fn link(", "{function}");
    for kept in ["set_google_client_for_account(", "NewSignIn::before_save("] {
        let first = body.find(kept).unwrap_or(usize::MAX);
        assert!(first > asked && first > checked, "{function}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use GoogleUse::{Backup, Calendar, Contacts, Drive, Live, Mail};

    fn set(uses: &[GoogleUse]) -> BTreeSet<GoogleUse> {
        uses.iter().copied().collect()
    }

    /// Writes outside PM come from the main window and the pop-out Calendar, which both show a
    /// write's Undo, guest prompt and errors; the briefing window (or any window added later) is
    /// refused by default, and a label has to match exactly.
    #[test]
    fn only_the_main_and_popout_calendar_windows_may_write() {
        assert!(caller_may_write("main"));
        assert!(caller_may_write(crate::popout::CALENDAR_LABEL));
        assert_eq!(crate::popout::CALENDAR_LABEL, "calendar");
        for label in [
            crate::tray::BRIEFING_LABEL,
            "Main",
            "main ",
            "Calendar",
            "calendar ",
            "calendar-2",
            "",
        ] {
            assert!(!caller_may_write(label), "{label:?}");
        }
    }

    /// Reading the address book is for the main window and the pop-out Calendar; changing it is for
    /// the main window alone. Every other label, and near misses of both, is refused.
    #[test]
    fn people_windows_are_the_main_window_and_the_popout_calendar() {
        assert!(people_window_ok("main"));
        assert!(people_window_ok(crate::popout::CALENDAR_LABEL));
        assert!(main_window_ok("main"));
        assert!(!main_window_ok(crate::popout::CALENDAR_LABEL));
        for label in [
            crate::tray::BRIEFING_LABEL,
            "Main",
            "main ",
            "Calendar",
            "calendar ",
            "calendar-2",
            "",
        ] {
            assert!(!people_window_ok(label), "{label:?}");
            assert!(!main_window_ok(label), "{label:?}");
        }
    }

    /// Every combination of features on an account, for each feature that can disconnect. A disconnect
    /// releases the grant (revoke + the account's own client) only as the account's last user, and the
    /// Drive token outlives a Drive disconnect only while backup signs in through it (#600).
    #[test]
    fn release_plan_releases_the_grant_only_for_the_last_user() {
        let all = [Calendar, Drive, Backup, Contacts, Mail, Live];
        for mask in 0..64u8 {
            let users: BTreeSet<GoogleUse> = (0..6)
                .filter(|i| mask & (1 << i) != 0)
                .map(|i| all[i])
                .collect();
            for leaving in [Calendar, Drive, Contacts, Mail, Live] {
                let plan = release_plan(&users, leaving);
                let others: Vec<GoogleUse> =
                    users.iter().copied().filter(|u| *u != leaving).collect();
                assert_eq!(plan.kept_for, others, "{users:?} leaving {leaving:?}");
                assert_eq!(
                    plan.revoke,
                    others.is_empty(),
                    "{users:?} leaving {leaving:?}"
                );
                assert_eq!(plan.forget_account_client, others.is_empty());
                assert_eq!(
                    plan.keep_own_token,
                    leaving == Drive && others.contains(&Backup),
                    "{users:?} leaving {leaving:?}"
                );
            }
        }
    }

    #[test]
    fn release_plan_pins_the_cases_that_used_to_go_wrong() {
        // Calendar leaving while Drive stays: today's bug revoked here and cut Drive off.
        assert_eq!(
            release_plan(&set(&[Calendar, Drive]), Calendar),
            GrantRelease {
                revoke: false,
                forget_account_client: false,
                keep_own_token: false,
                kept_for: vec![Drive],
            }
        );
        // Drive leaving while Calendar stays: the new direction. Drive's token goes, the client stays.
        assert_eq!(
            release_plan(&set(&[Calendar, Drive]), Drive),
            GrantRelease {
                revoke: false,
                forget_account_client: false,
                keep_own_token: false,
                kept_for: vec![Calendar],
            }
        );
        // Drive leaving while backup stays: the #600 guard, which nothing pinned before.
        assert_eq!(
            release_plan(&set(&[Drive, Backup]), Drive),
            GrantRelease {
                revoke: false,
                forget_account_client: false,
                keep_own_token: true,
                kept_for: vec![Backup],
            }
        );
        // Contacts and Calendar on one account: neither disconnect revokes the other's access.
        assert_eq!(
            release_plan(&set(&[Calendar, Contacts]), Calendar),
            GrantRelease {
                revoke: false,
                forget_account_client: false,
                keep_own_token: false,
                kept_for: vec![Contacts],
            }
        );
        assert_eq!(
            release_plan(&set(&[Calendar, Contacts]), Contacts),
            GrantRelease {
                revoke: false,
                forget_account_client: false,
                keep_own_token: false,
                kept_for: vec![Calendar],
            }
        );
        // Contacts as the last user releases everything, and keeps nobody's token.
        assert_eq!(
            release_plan(&set(&[Contacts]), Contacts),
            GrantRelease {
                revoke: true,
                forget_account_client: true,
                keep_own_token: false,
                kept_for: vec![],
            }
        );
        // The last user releases everything.
        assert_eq!(
            release_plan(&set(&[Calendar]), Calendar),
            GrantRelease {
                revoke: true,
                forget_account_client: true,
                keep_own_token: false,
                kept_for: vec![],
            }
        );
    }

    #[test]
    fn google_grant_users_matches_the_account_whatever_its_case() {
        let (_dir, conn) = temp_db();
        // Calendar stores the email lowercased, Drive as Google returns it, backup as chosen.
        crate::calendar::upsert_source(
            &conn,
            &crate::calendar::google_account_id("me@example.com"),
            "google",
            Some("me@example.com"),
            "me@example.com",
        )
        .unwrap();
        crate::drive::upsert_account(&conn, "Me@Example.com", "Me").unwrap();
        db::set_setting(
            &conn,
            crate::backup::schedule::BACKUP_GDRIVE_ACCOUNT_KEY,
            "ME@EXAMPLE.COM",
        )
        .unwrap();
        // Not this Google account: an Outlook calendar on the same address, an iCal feed tagged
        // "google" (no account email), and another Google account.
        crate::calendar::upsert_source(
            &conn,
            "outlook:me@example.com",
            "microsoft",
            Some("me@example.com"),
            "Me",
        )
        .unwrap();
        crate::calendar::upsert_source(&conn, "ics:abc", "google", None, "Holidays").unwrap();
        crate::drive::upsert_account(&conn, "other@example.com", "Other").unwrap();
        // A Contacts link counts for its account, whatever the case, and for nobody else's.
        crate::contacts_accounts::upsert_source(&conn, "Me@Example.com").unwrap();
        crate::contacts_accounts::upsert_source(&conn, "contacts-only@example.com").unwrap();

        assert_eq!(
            google_grant_users(&conn, "me@example.com").unwrap(),
            set(&[Calendar, Drive, Backup, Contacts])
        );
        assert_eq!(
            google_grant_users(&conn, "other@example.com").unwrap(),
            set(&[Drive])
        );
        assert_eq!(
            google_grant_users(&conn, "contacts-only@example.com").unwrap(),
            set(&[Contacts])
        );
        assert_eq!(
            google_grant_users(&conn, "nobody@example.com").unwrap(),
            set(&[])
        );
    }

    /// The candidates for "use the project already saved for this account": each Google account once,
    /// whichever connector spelled it how, plus the backup account; never Outlook or an iCal feed.
    #[test]
    fn google_account_emails_lists_each_google_account_once() {
        let (_dir, conn) = temp_db();
        crate::calendar::upsert_source(
            &conn,
            &crate::calendar::google_account_id("ap@example.com"),
            "google",
            Some("ap@example.com"),
            "ap@example.com",
        )
        .unwrap();
        crate::drive::upsert_account(&conn, "AP@example.com", "AP").unwrap();
        crate::calendar::upsert_source(
            &conn,
            "outlook:work@example.com",
            "microsoft",
            Some("work@example.com"),
            "Work",
        )
        .unwrap();
        crate::calendar::upsert_source(&conn, "ics:abc", "google", None, "Holidays").unwrap();
        db::set_setting(
            &conn,
            crate::backup::schedule::BACKUP_GDRIVE_ACCOUNT_KEY,
            "Backup@Example.com",
        )
        .unwrap();
        // Every stored spelling, once each: an own client saved before 3.139.8 sits under exactly
        // one of them, so the caller resolves each before de-duplicating people.
        assert_eq!(
            google_account_emails(&conn).unwrap(),
            vec!["ap@example.com", "AP@example.com", "Backup@Example.com"]
        );

        // Keychain keys come from each connector's own spelling, since that's what it saved under.
        assert_eq!(
            google_grant_token_keys(&conn, "ap@example.com").unwrap(),
            vec![
                "google_oauth_token_calendar::ap@example.com".to_string(),
                "google_oauth_token_drive::AP@example.com".to_string(),
            ]
        );
        // A backup-only account has no connector row; its Drive-key token is still one of its
        // grants, so saving an own client pins it too.
        assert_eq!(
            google_grant_token_keys(&conn, "backup@example.com").unwrap(),
            vec!["google_oauth_token_drive::Backup@Example.com".to_string()]
        );
    }

    /// Backup on an account that is also a Drive connector signs in through the same Drive-key token,
    /// so it adds no second key.
    #[test]
    fn a_backup_on_a_drive_account_adds_no_second_key() {
        let (_dir, conn) = temp_db();
        crate::drive::upsert_account(&conn, "me@example.com", "Me").unwrap();
        db::set_setting(
            &conn,
            crate::backup::schedule::BACKUP_GDRIVE_ACCOUNT_KEY,
            "me@example.com",
        )
        .unwrap();
        assert_eq!(
            google_grant_token_keys(&conn, "me@example.com").unwrap(),
            vec!["google_oauth_token_drive::me@example.com".to_string()]
        );
    }

    #[test]
    fn a_blank_saved_project_account_means_none() {
        assert_eq!(saved_project_account(None), None);
        assert_eq!(saved_project_account(Some("  ".into())), None);
        assert_eq!(
            saved_project_account(Some(" ap@example.com ".into())).as_deref(),
            Some("ap@example.com")
        );
    }

    #[test]
    fn an_emptied_backup_setting_is_no_backup_account() {
        let (_dir, conn) = temp_db();
        // Disconnecting backup writes "" rather than deleting the key.
        db::set_setting(
            &conn,
            crate::backup::schedule::BACKUP_GDRIVE_ACCOUNT_KEY,
            "",
        )
        .unwrap();
        assert_eq!(google_grant_users(&conn, "").unwrap(), set(&[]));
    }

    /// The UI's `GoogleUse` union and the grant note match these exact strings.
    #[test]
    fn google_use_serializes_to_the_strings_the_ui_names() {
        let json = serde_json::to_string(&GoogleDisconnect {
            kept_for: vec![Calendar, Drive, Backup, Contacts, Mail, Live],
            calendar_write: true,
            contacts_write: false,
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"kept_for":["calendar","drive","backup","contacts","mail","live"],"calendar_write":true}"#
        );
        // Only when the kept grant can change contacts does the field appear.
        let json = serde_json::to_string(&GoogleDisconnect {
            kept_for: vec![Calendar],
            calendar_write: false,
            contacts_write: true,
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"kept_for":["calendar"],"calendar_write":false,"contacts_write":true}"#
        );
    }

    #[cfg(not(windows))]
    fn new_sign_in(conn: &Connection, key: &str) -> NewSignIn {
        use crate::secrets;
        NewSignIn::before_save(
            conn,
            key,
            secrets::get_google_token_for,
            secrets::clear_google_token_for,
        )
        .unwrap()
    }

    /// A connect's row write, failed, for a sign-in saved under `key`: whether it is still saved.
    #[cfg(not(windows))]
    fn kept_after_a_failure(
        conn: &Connection,
        key: &str,
        in_between: impl FnOnce(&Connection),
    ) -> bool {
        use crate::secrets;
        secrets::pretend_keychain();
        let sign_in = new_sign_in(conn, key);
        secrets::set_google_token_for(key, "token").unwrap();
        in_between(conn);
        let failed: Result<()> =
            sign_in.settle(Some(conn), Err(Error::Other("the row write".into())));
        assert_eq!(failed.unwrap_err().to_string(), "the row write");
        secrets::get_google_token_for(key).unwrap().is_some()
    }

    #[cfg(not(windows))]
    #[test]
    fn a_failed_connect_takes_a_new_accounts_sign_in_with_it() {
        use crate::secrets;
        let (_dir, conn) = temp_db();
        let key = crate::drive::account_token_key("new@failed-connect.test");
        // Another account's row, and this address under another service, name other keys.
        crate::drive::upsert_account(&conn, "other@failed-connect.test", "Other").unwrap();
        crate::onedrive::upsert_account(&conn, "new@failed-connect.test", "New").unwrap();
        assert!(!kept_after_a_failure(&conn, &key, |_| {}));

        // A store that can't be had lists nothing.
        let sign_in = new_sign_in(&conn, &key);
        secrets::set_google_token_for(&key, "token").unwrap();
        assert!(sign_in
            .settle::<()>(None, Err(Error::Other("no store".into())))
            .is_err());
        assert!(secrets::get_google_token_for(&key).unwrap().is_none());

        // A connect that worked keeps it.
        secrets::set_google_token_for(&key, "token").unwrap();
        sign_in.settle(Some(&conn), Ok(())).unwrap();
        assert!(secrets::get_google_token_for(&key).unwrap().is_some());
    }

    #[cfg(not(windows))]
    #[test]
    fn a_failed_connect_keeps_a_listed_accounts_sign_in() {
        let (_dir, conn) = temp_db();
        let drive = crate::drive::account_token_key;
        let row = |email: &str| crate::drive::upsert_account(&conn, email, "Row").unwrap();

        row("Listed@kept-sign-in.test");
        // Listed all along, whatever the case of the address.
        assert!(kept_after_a_failure(
            &conn,
            &drive("listed@kept-sign-in.test"),
            |_| {}
        ));
        // Listed by the time it failed: the row was written and a later step failed.
        assert!(kept_after_a_failure(
            &conn,
            &drive("late@kept-sign-in.test"),
            |_| row("late@kept-sign-in.test")
        ));
        // Listed only before: the store open now is another vault's.
        row("before@kept-sign-in.test");
        assert!(kept_after_a_failure(
            &conn,
            &drive("before@kept-sign-in.test"),
            |c| {
                c.execute("DELETE FROM connector_sources", []).unwrap();
            }
        ));
        // The backup's account signs in through its Drive key with no row.
        db::set_setting(
            &conn,
            crate::backup::schedule::BACKUP_GDRIVE_ACCOUNT_KEY,
            "backup@kept-sign-in.test",
        )
        .unwrap();
        assert!(kept_after_a_failure(
            &conn,
            &drive("backup@kept-sign-in.test"),
            |_| {}
        ));
    }

    #[cfg(not(windows))]
    #[test]
    fn a_failed_connect_keeps_a_sign_in_the_keychain_already_held() {
        use crate::secrets;
        secrets::pretend_keychain();
        let (_dir, conn) = temp_db();
        // Saved, and no row here lists it: another vault's.
        let key = crate::drive::account_token_key("elsewhere@held-sign-in.test");
        secrets::set_google_token_for(&key, "the other vault's").unwrap();
        assert!(kept_after_a_failure(&conn, &key, |_| {}));

        // A keychain that can't say whether it held one is read as holding one.
        let key = crate::drive::account_token_key("unread@held-sign-in.test");
        let sign_in = NewSignIn::before_save(
            &conn,
            &key,
            |_| Err(Error::Other("locked".into())),
            secrets::clear_google_token_for,
        )
        .unwrap();
        secrets::set_google_token_for(&key, "token").unwrap();
        assert!(sign_in
            .settle::<()>(Some(&conn), Err(Error::Other("the row write".into())))
            .is_err());
        assert!(secrets::get_google_token_for(&key).unwrap().is_some());
    }

    #[test]
    fn an_account_pm_has_is_not_added_again() {
        let ask = |adding, linked| only_new(adding, || Ok(linked), "mia@example.org", "Google");
        assert!(ask(true, true)
            .unwrap_err()
            .to_string()
            .starts_with("mia@example.org is already linked, so nothing changed."));
        assert!(ask(true, false).is_ok());
        // Connecting one again is not adding it.
        assert!(ask(false, true).is_ok());
    }

    /// Mail's two connects ask the same in their own files: this one may not name the mail (I-47).
    #[test]
    fn every_connect_asks_whether_the_account_is_new_before_it_saves() {
        for (source, function) in [
            (include_str!("connectors.rs"), "async fn do_connect_drive("),
            (
                include_str!("connectors.rs"),
                "async fn do_connect_onedrive(",
            ),
            (
                include_str!("calendars.rs"),
                "async fn do_connect_google_calendar(",
            ),
            (
                include_str!("calendars.rs"),
                "async fn do_connect_outlook_calendar(",
            ),
            (include_str!("contacts_google.rs"), "async fn link_account("),
            (
                include_str!("contacts_microsoft.rs"),
                "async fn link_account(",
            ),
        ] {
            asks_before_it_saves(source, function);
        }
    }

    /// A connect needs a browser and the network, so what each one does is held by its text.
    #[test]
    fn every_connect_that_saves_a_sign_in_first_settles_it() {
        let in_order = |source: &str, function: &str, steps: &[&str]| {
            let body = &source[source.find(function).unwrap()..];
            let mut rest = &body[..body.find("\n}\n").unwrap()];
            for step in steps {
                let at = rest
                    .find(step)
                    .unwrap_or_else(|| panic!("{function} {step}"));
                rest = &rest[at + step.len()..];
            }
        };
        let connectors = include_str!("connectors.rs");
        let calendars = include_str!("calendars.rs");
        let contacts = include_str!("contacts_google.rs");
        let outlook_contacts = include_str!("contacts_microsoft.rs");
        let backups = include_str!("backups.rs");
        for (source, function, save) in [
            (
                backups,
                "pub async fn backup_gdrive_connect(",
                "google::save_consented_token(",
            ),
            (
                connectors,
                "async fn do_connect_drive(",
                "google::save_consented_token(",
            ),
            (
                calendars,
                "async fn do_connect_google_calendar(",
                "google::save_consented_token(",
            ),
            (
                calendars,
                "async fn do_connect_outlook_calendar(",
                "microsoft::save_consented_token(",
            ),
            (
                contacts,
                "async fn link_account(",
                "google::save_consented_token(",
            ),
            (
                outlook_contacts,
                "async fn link_account(",
                "microsoft::save_consented_token(",
            ),
        ] {
            in_order(
                source,
                function,
                &[
                    "NewSignIn::before_save(",
                    save,
                    "sign_in.settle_locked(&state, written)",
                ],
            );
        }
        in_order(
            connectors,
            "async fn do_connect_onedrive(",
            &[
                "NewSignIn::before_save(",
                "microsoft::save_token(",
                "sign_in.settle(Some(&conn), written)",
            ],
        );
        // The network is waited on between these two saves and their rows.
        for (function, waits, still_saved) in [
            (
                "async fn do_connect_google_calendar(",
                "calendar::fetch_auto_meet(",
                "google::require_sign_in(&token_key)?;",
            ),
            (
                "async fn do_connect_outlook_calendar(",
                "outlook_calendar::list_calendars(",
                "microsoft::require_sign_in(&token_key)?;",
            ),
        ] {
            in_order(
                calendars,
                function,
                &[
                    waits,
                    "refresh_lock(&token_key).await;",
                    "let conn = state.conn()?;",
                    still_saved,
                    "calendar::upsert_source(",
                ],
            );
        }
    }
}
