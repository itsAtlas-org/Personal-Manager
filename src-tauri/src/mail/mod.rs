// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Mail: PM's own encrypted copy of the mailboxes a person links, for the Mail tab (#1450): iCloud Mail,
//! with the app-specific password PM already holds for the Apple account, Gmail and Outlook, each with
//! a sign-in of its own, and mailboxes on a server the person names, with its password.
//!
//! - [`imap`]: the client for iCloud, whose server is written in it, and for the servers a person names.
//! - [`server`]: which server that is, whether its password opens it, and where that password may go.
//! - [`gmail`]: Gmail's client and its pass, only through Gmail's API. It reads; [`gmail::change`] is the
//!   one part that changes a label.
//! - [`outlook`]: Outlook's client and its pass, only through Microsoft Graph. They read;
//!   [`outlook::change`] is the one part that moves a mail.
//! - [`outbox`]: the mails the person is writing, and what they see before one goes out.
//! - [`letter`]: a mail as it goes out, letter for letter. Pure.
//! - [`send`]: sending one, on the person's press: the one place a mail leaves by. [`gmail::send`],
//!   [`outlook::send`] and [`smtp`] (iCloud's) are its three ways, each only once the person turned sending
//!   on for the account.
//! - [`shape`] and [`text`]: which part of a mail is its text, and that text as plain words. Pure.
//! - [`files`]: a file that came with a mail, fetched when the person asks for it.
//! - [`bookings`]: the flights, trains and stays a mail's page says for machines, pure; and [`looking`], which
//!   looks for them on the person's press.
//! - [`store`]: the tables, and the only code that touches them.
//! - [`sync`]: the pass of an account read by IMAP.
//! - [`filing`]: moving a mail to a folder, on the person's press: the one place that changes a mailbox.
//!   In a Gmail or Outlook account only once the person turned it on ([`filed::can_file`]).
//! - [`read_marks`]: telling a mailbox what the person read in PM, or marked unread again.
//! - [`rules`]: what the person's own rules do with mail that comes.
//! - [`provider_rules`]: the ones that run in Gmail or Outlook itself.
//! - [`filed`] and [`learn`]: what was filed where, and which folder a mail most likely belongs in.
//! - [`copying`]: how far the first copy of a mailbox is.
//! - Here: when a pass runs, and what PM remembers of an account between two.
//!
//! **What it never does** (INVARIANTS.md I-47). But for the rules a person made, it changes nothing in a
//! mailbox by itself: it marks a mail read when the person opens it ([`read_marks`]). It deletes nothing, and sends only what the person
//! was shown and said yes to. It loads no picture and no
//! page. It gives no model, mod, connected app, backup or export any of it. No address, subject or word
//! of a mail reaches an error or a log.
//!
//! **When it runs.** Every five minutes while PM is open, when the Mail tab opens or the window comes
//! back (at most once a minute), and when the person asks. Whatever is on screen, PM goes on with it. The
//! accounts are read side by side, each by one pass at a time: every provider counts what PM asks for each
//! account by itself. An account PM hasn't all of is read on without a pause. No store guard is held while
//! a server answers, and nothing is written once the vault has changed.

pub mod bookings;
pub mod copying;
pub mod filed;
pub mod files;
pub mod filing;
pub mod gmail;
pub mod imap;
pub mod later;
pub mod learn;
pub mod letter;
pub mod looking;
pub mod outbox;
pub mod outlook;
pub mod own_sites;
pub mod page;
pub mod piles;
pub mod provider_rules;
pub mod read_marks;
pub mod rules;
pub mod send;
pub mod server;
pub mod shape;
pub mod shown;
pub mod smtp;
pub mod store;
pub mod sync;
pub mod text;
pub mod tidy;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::calendar_fresh::backoff;
use crate::error::{Error, Result};
use crate::icloud_accounts;
use crate::power_saving::between_looks;
use crate::secret::Secret;
use crate::AppState;
use copying::{Copying, Progress};
use imap::MailError;
use store::{Account, Provider, SignIn};

/// How many days of mail PM keeps the text of. Who, what and when stays for all of it.
pub const KEEP_TEXT_DAYS: i64 = 90;

/// Told to the page when there is something new to show.
pub const CHANGED: &str = "mail://changed";

const CADENCE: Duration = Duration::from_secs(5 * 60);
/// While PM is on screen somebody may be waiting for a mail. A server read by IMAP, Apple's
/// or another, has a sign-in and a question about every folder each time, and says nothing of its limits: it
/// is asked half as often.
const ON_SCREEN: Duration = Duration::from_secs(60 - EARLY);
const ON_SCREEN_IMAP: Duration = Duration::from_secs(2 * 60 - EARLY);
/// A pass begins a moment after its tick, so the tick it is due at would come that moment too soon.
const EARLY: u64 = 5;
const TICK: Duration = Duration::from_secs(60);
const FIRST_LOOK: Duration = Duration::from_secs(8);
const POKE_EVERY: Duration = Duration::from_secs(60);

// --- signing in ---------------------------------------------------------------------------------------

/// The endings Apple gives a mail address of its own.
const APPLE_MAIL: [&str; 3] = ["icloud.com", "me.com", "mac.com"];

/// The iCloud Mail address to read: the one typed, or the Apple ID when it is one itself. `None` when PM
/// has to ask: many Apple IDs are somebody's Gmail address, whose mail isn't at Apple.
pub fn mail_address(apple_id: &str, typed: Option<&str>) -> Result<Option<String>> {
    let is_apples = |address: &str| {
        address
            .split_once('@')
            .is_some_and(|(_, domain)| APPLE_MAIL.contains(&domain))
    };
    match typed.map(str::trim).filter(|t| !t.is_empty()) {
        Some(typed) => icloud_accounts::parse_apple_id(typed)
            .ok()
            .filter(|a| is_apples(a) && a.is_ascii())
            .map(Some)
            .ok_or_else(|| {
                Error::Other(
                    "Type your iCloud Mail address. It ends in @icloud.com, @me.com or @mac.com."
                        .into(),
                )
            }),
        None => Ok(Some(apple_id.to_string()).filter(|a| is_apples(a) && a.is_ascii())),
    }
}

/// [`mail_address`] where one is needed now.
pub fn address_or_ask(apple_id: &str, typed: Option<&str>) -> Result<String> {
    mail_address(apple_id, typed)?.ok_or_else(|| {
        Error::Other(
            "Type your iCloud Mail address too: this Apple Account uses another one.".into(),
        )
    })
}

/// Ask Apple's mail server whether `password` opens `address`, before anything is saved, and learn which
/// name it signs in with: Apple says it is the part before the `@`, or else the whole address. `None`
/// when Apple refused both. Network, so no lock may be held.
pub async fn opens_mail(address: &str, password: &Secret) -> Result<Option<SignIn>> {
    let short = address.split('@').next().unwrap_or(address);
    for login in [short, address] {
        let mut client = imap::connect().await?;
        match client.login(login, password).await {
            Ok(()) => {
                client.logout().await;
                return Ok(Some(SignIn {
                    login: login.to_string(),
                    ..SignIn::with_provider(address.to_string())
                }));
            }
            Err(MailError::SignedOut) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(None)
}

/// The mail half of a refused password: what most often causes it here.
pub fn refused() -> Error {
    Error::Other(
        "Apple didn't open iCloud Mail with this password. Check the iCloud Mail address, and that Mail \
         is turned on for this Apple Account at icloud.com. If both are right, make a new app-specific \
         password at account.apple.com."
            .into(),
    )
}

// --- what PM remembers between passes -------------------------------------------------------------------

/// What PM remembers of one account. In memory only: the next pass finds it all again.
#[derive(Clone, Default)]
struct AccountRun {
    failures: u32,
    not_before: Option<DateTime<Utc>>,
    next_due: Option<DateTime<Utc>>,
    /// Why the last pass stopped, in fixed words.
    stopped: Option<MailError>,
    /// PM is still reading an account for the first time, or a large one.
    more: bool,
    left_out: sync::LeftOut,
}

/// Looking for new mail in one account. A pass begins with that, and one that copies old mail does it again
/// in between.
#[derive(Clone, Copy, Default)]
struct Look {
    /// When the person last asked for it.
    asked: Option<DateTime<Utc>>,
    /// When PM last began, and when it had begun the last time it came to an end.
    began: Option<DateTime<Utc>>,
    done: Option<DateTime<Utc>>,
}

impl Look {
    /// The person asked, and PM hasn't begun since.
    fn is_owed(&self) -> bool {
        self.asked > self.began
    }
}

/// Why a pass is being run.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// The scheduler's tick: on its cadence.
    Tick,
    /// The tick with a rhythm of its own: this long after the last pass.
    Every(Duration),
    /// The Mail tab opened or the window came back: ahead of the cadence, never through a wait.
    Poke,
    /// The person asked: through a wait too.
    Manual,
}

impl AccountRun {
    fn may_run(&self, now: DateTime<Utc>, trigger: Trigger) -> bool {
        let waits = |t: Option<DateTime<Utc>>| t.is_some_and(|t| now < t);
        let long = |d: Duration| chrono::Duration::from_std(d).unwrap_or_default();
        match trigger {
            Trigger::Manual => true,
            Trigger::Poke => !waits(self.not_before),
            Trigger::Tick => !waits(self.not_before) && !waits(self.next_due),
            Trigger::Every(every) => {
                let due = self.next_due.map(|t| t - long(CADENCE) + long(every));
                !waits(self.not_before) && !waits(due)
            }
        }
    }

    fn record(&mut self, end: std::result::Result<sync::Report, MailError>, now: DateTime<Utc>) {
        let after = |d: Duration| Some(now + chrono::Duration::from_std(d).unwrap_or_default());
        self.stopped = end.as_ref().err().copied();
        match end {
            Ok(report) => {
                *self = AccountRun {
                    // More to read: on again at the next tick.
                    next_due: if report.more { None } else { after(CADENCE) },
                    more: report.more,
                    left_out: report.left_out,
                    ..AccountRun::default()
                };
            }
            // Not a refusal: tried again at the next tick.
            Err(MailError::Offline) => self.next_due = None,
            Err(MailError::Busy | MailError::Failed(_) | MailError::Odd(_) | MailError::Gone) => {
                self.failures += 1;
                self.not_before = after(backoff(self.failures));
            }
            // Only the person's own Check now asks again.
            Err(MailError::NoMailbox) => self.not_before = Some(DateTime::<Utc>::MAX_UTC),
            Err(MailError::SignedOut | MailError::StoreChanged) => {}
        }
    }
}

/// The runtime's state, one per app (in `AppState`).
#[derive(Default)]
pub struct Runtime {
    /// What the mailboxes were told of the mails read in PM.
    pub told: read_marks::Told,
    /// The accounts being read right now: one pass at a time for each, whoever asked.
    reading: Mutex<HashSet<String>>,
    /// How far the first copy of an account is, by its row's id.
    copying: Mutex<HashMap<String, Copying>>,
    poked: Mutex<Option<Instant>>,
    looks: Mutex<HashMap<String, Look>>,
    /// Each account's state by its row's id, with the store epoch it was learned in.
    accounts: Mutex<HashMap<String, (u64, AccountRun)>>,
    /// Filing goes one press at a time, over a connection that is kept between two.
    filing: tokio::sync::Mutex<Option<filing::Kept>>,
    /// The rules at a provider change one at a time.
    ruling: tokio::sync::Mutex<()>,
    /// The piles a person said yes to are moved one after the other.
    tidying: tidy::Working,
    /// The mails that waited go out one after the other.
    going: tokio::sync::Mutex<()>,
    /// The drafts that are being sent, by their rows' ids.
    sending: Mutex<Vec<i64>>,
    /// The pages of the mails opened last.
    pub pages: shown::Pages,
    /// The bookings found in the mail, on the person's press.
    pub booked: looking::Kept,
    /// The sites the person has to do with, by their mail.
    pub sites: own_sites::Kept,
}

/// What the Mail tab says of an account's reading.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct Live {
    pub reading: bool,
    /// PM hasn't all of the account yet.
    pub more: bool,
    /// How far it is, while it copies what is there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copying: Option<copying::Shown>,
    pub offline: bool,
    pub error: Option<String>,
    /// Only where there are any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_out: Option<sync::LeftOut>,
}

impl Runtime {
    /// The right to read an account, unless a pass does already.
    fn claim(&self, source_id: &str) -> Option<Claim<'_>> {
        let mut reading = self.reading.lock().ok()?;
        reading.insert(source_id.to_string()).then(|| Claim {
            runtime: self,
            source_id: source_id.to_string(),
        })
    }

    fn run_of(&self, source_id: &str, epoch: u64) -> AccountRun {
        self.accounts
            .lock()
            .ok()
            .and_then(|m| m.get(source_id).filter(|(e, _)| *e == epoch).cloned())
            .map(|(_, run)| run)
            .unwrap_or_default()
    }

    fn put_run(&self, source_id: &str, epoch: u64, run: AccountRun) {
        if let Ok(mut all) = self.accounts.lock() {
            // Whatever was learned in another store is gone with it.
            all.retain(|_, (e, _)| *e == epoch);
            all.insert(source_id.to_string(), (epoch, run));
        }
    }

    fn look<T: Default>(&self, source_id: &str, with: impl FnOnce(&mut Look) -> T) -> T {
        self.looks
            .lock()
            .map(|mut all| with(all.entry(source_id.to_string()).or_default()))
            .unwrap_or_default()
    }

    fn ask(&self, source_id: &str, now: DateTime<Utc>) {
        self.look(source_id, |l| l.asked = Some(now));
    }

    fn looking(&self, source_id: &str, now: DateTime<Utc>) {
        self.look(source_id, |l| l.began = Some(now));
    }

    fn looked(&self, source_id: &str) {
        self.look(source_id, |l| l.done = l.began);
    }

    /// Whether PM has what had come by then.
    fn has_looked_since(&self, source_id: &str, then: DateTime<Utc>) -> bool {
        self.look(source_id, |l| l.done >= Some(then))
    }

    /// Whether the last thing PM asked of an account's server didn't get there.
    fn is_offline(&self, source_id: &str, epoch: u64) -> bool {
        self.run_of(source_id, epoch).stopped == Some(MailError::Offline)
    }

    /// The same, learned from a press. The next pass says otherwise.
    fn went_offline(&self, source_id: &str, epoch: u64) {
        let run = AccountRun {
            stopped: Some(MailError::Offline),
            next_due: None,
            ..self.run_of(source_id, epoch)
        };
        self.put_run(source_id, epoch, run);
    }

    /// Whether any account is being read.
    fn is_running(&self) -> bool {
        self.reading.lock().is_ok_and(|r| !r.is_empty())
    }

    fn is_reading(&self, source_id: &str) -> bool {
        self.reading.lock().is_ok_and(|r| r.contains(source_id))
    }

    fn copied(&self, source_id: &str, now: Progress) {
        if let Ok(mut all) = self.copying.lock() {
            let next = Copying::next(all.get(source_id).copied(), now, Instant::now());
            all.insert(source_id.to_string(), next);
        }
    }

    fn done_copying(&self, source_id: &str) {
        if let Ok(mut all) = self.copying.lock() {
            all.remove(source_id);
        }
    }

    /// Forget what is known of an account: it was linked again, or taken out.
    pub fn forget(&self, source_id: &str) {
        if let Ok(mut all) = self.accounts.lock() {
            all.remove(source_id);
        }
        self.done_copying(source_id);
    }

    pub fn live(&self, source_id: &str, epoch: u64) -> Live {
        let run = self.run_of(source_id, epoch);
        Live {
            reading: self.reading.lock().is_ok_and(|r| r.contains(source_id)),
            more: run.more,
            copying: self
                .copying
                .lock()
                .ok()
                .and_then(|all| all.get(source_id).map(Copying::shown)),
            offline: run.stopped == Some(MailError::Offline),
            error: run
                .stopped
                .filter(|e| !matches!(e, MailError::Offline | MailError::SignedOut))
                .map(|e| e.words().to_string()),
            left_out: Some(run.left_out).filter(|l| l.mails > 0),
        }
    }

    fn poke_allowed(&self) -> bool {
        let Ok(mut last) = self.poked.lock() else {
            return false;
        };
        if last.is_some_and(|t| t.elapsed() < POKE_EVERY) {
            return false;
        }
        *last = Some(Instant::now());
        true
    }
}

impl Runtime {
    /// Remember that a draft is on its way, until what comes back is dropped.
    fn sending(&self, id: i64) -> OnItsWay<'_> {
        if let Ok(mut all) = self.sending.lock() {
            all.push(id);
        }
        OnItsWay { runtime: self, id }
    }

    /// The drafts that are on their way.
    pub fn on_the_way(&self) -> Vec<i64> {
        self.sending
            .lock()
            .map(|all| all.clone())
            .unwrap_or_default()
    }
}

struct OnItsWay<'a> {
    runtime: &'a Runtime,
    id: i64,
}

impl Drop for OnItsWay<'_> {
    fn drop(&mut self) {
        if let Ok(mut all) = self.runtime.sending.lock() {
            if let Some(at) = all.iter().position(|id| *id == self.id) {
                all.remove(at);
            }
        }
    }
}

/// Holds the right to read an account; released on drop.
struct Claim<'a> {
    runtime: &'a Runtime,
    source_id: String,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if let Ok(mut reading) = self.runtime.reading.lock() {
            reading.remove(&self.source_id);
        }
    }
}

// --- in the app -----------------------------------------------------------------------------------------

/// The open store of the epoch a pass began in, and the mailbox it reads: it writes nothing after a vault
/// switch, nor once the account was taken out or became another mailbox.
struct AppStore<'a> {
    app: &'a AppHandle,
    epoch: u64,
    account: &'a Account,
}

impl sync::Store for AppStore<'_> {
    fn with<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T>,
    ) -> std::result::Result<T, MailError> {
        let state = self.app.state::<AppState>();
        let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
        if state.store_epoch() != self.epoch {
            return Err(MailError::StoreChanged);
        }
        let write = || -> Result<Option<T>> {
            let now = store::account(&conn, &self.account.source_id)?;
            if now.is_none_or(|a| !a.sign_in.same_mailbox(&self.account.sign_in)) {
                return Ok(None);
            }
            // What the person did without a connection is out of the way meanwhile.
            later::in_truth(&conn, &self.account.source_id, f).map(Some)
        };
        write()
            .map_err(|_| MailError::Failed("PM couldn't save what it read."))?
            .ok_or(MailError::StoreChanged)
    }

    fn announce(&self) {
        announce(self.app);
    }

    fn copied(&self, now: Progress) {
        let state = self.app.state::<AppState>();
        state.mail.copied(&self.account.source_id, now);
    }

    fn is_asked(&self) -> bool {
        let state = self.app.state::<AppState>();
        state.mail.look(&self.account.source_id, |l| l.is_owed())
    }

    fn looking(&self) {
        let state = self.app.state::<AppState>();
        state.mail.looking(&self.account.source_id, Utc::now());
    }

    fn looked(&self) {
        // The page says when PM last looked.
        if self
            .with(|c| store::mark_synced(c, &self.account.source_id))
            .is_ok()
        {
            let state = self.app.state::<AppState>();
            state.mail.looked(&self.account.source_id);
        }
    }
}

/// Tell PM's main window that there is something new to read from the store. It says nothing of what.
pub fn announce(app: &AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
}

/// Whether PM holds what opens the account's mailbox. The keychain, so no store guard may be held: it can
/// wait on an unlock prompt.
pub fn may_sign_in(account: &Account) -> bool {
    match account.provider {
        Provider::Icloud => icloud_accounts::may_have_password(&account.owner),
        Provider::Gmail => gmail::may_read(&account.owner),
        Provider::Outlook => outlook::may_read(&account.owner),
        Provider::Server => server::may_have_password(account),
    }
}

fn outlook_client(account: &Account) -> outlook::Client<outlook::Graph> {
    outlook::Client::new(outlook::Graph {
        token_key: outlook::token_key(&account.owner),
    })
}

fn gmail_client(account: &Account) -> gmail::Client<gmail::Google> {
    gmail::client(&account.owner)
}

/// Sign in to a mailbox PM reads by IMAP, iCloud's or one on a server the person named, with the password
/// the keychain has.
async fn signed_in(account: &Account) -> std::result::Result<imap::Line, MailError> {
    if account.provider == Provider::Server {
        return server::signed_in(account).await;
    }
    let password = icloud_accounts::read_password(&account.owner)
        .map_err(|_| MailError::Failed("PM couldn't read the app-specific password."))?
        .ok_or(MailError::SignedOut)?;
    let mut client = imap::connect().await?;
    client.login(&account.sign_in.login, &password).await?;
    Ok(client)
}

async fn read_account(store: &AppStore<'_>) -> std::result::Result<sync::Report, MailError> {
    let (source, now) = (&store.account.source_id, Utc::now());
    match store.account.provider {
        Provider::Gmail => {
            let mut client = gmail_client(store.account).copying();
            gmail::sync::pass(store, &mut client, source, now).await
        }
        Provider::Outlook => {
            outlook::sync::pass(store, &outlook_client(store.account), source, now).await
        }
        Provider::Icloud | Provider::Server => {
            let mut client = signed_in(store.account).await?;
            let moves = client.moves_mail();
            if store.account.provider == Provider::Server && store.account.sign_in.files != moves {
                sync::Store::with(store, |c| store::can_move(c, source, moves))?;
            }
            let report = sync::pass(store, &mut client, source, now).await?;
            client.logout().await;
            Ok(report)
        }
    }
}

/// Whether somebody can see PM's window: it isn't closed to the tray, nor minimised.
fn on_screen(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
}

/// How long after a pass the scheduler comes back to an account while PM is on screen.
fn on_screen_every(provider: Provider) -> Duration {
    match provider {
        Provider::Icloud | Provider::Server => ON_SCREEN_IMAP,
        Provider::Gmail | Provider::Outlook => ON_SCREEN,
    }
}

/// How reading an account came out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Read {
    Done,
    /// A pass was reading it already.
    Busy,
}

/// Read one account if it is due, and go on for as long as there is more of it.
async fn read_one(app: &AppHandle, epoch: u64, account: Account, trigger: Trigger) -> Read {
    let state = app.state::<AppState>();
    let runtime = &state.mail;
    let source = &account.source_id;
    let mut run = runtime.run_of(source, epoch);
    // With no sign-in here (a restored vault, or one that somebody else shares) there is nothing to ask:
    // the page says to reconnect.
    if account.refused || !run.may_run(Utc::now(), trigger) || !may_sign_in(&account) {
        return Read::Done;
    }
    let Some(claim) = runtime.claim(source) else {
        return Read::Busy;
    };
    announce(app);
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    let mut may_tell = false;
    loop {
        let now = Utc::now();
        runtime.looking(source, now);
        let end = read_account(&store).await;
        run.record(end.clone(), now);
        if let Err(e) = end {
            // Fixed words, no address.
            eprintln!("mail: a pass stopped: {}", e.words());
        }
        let (went_well, more) = (end.is_ok(), end.as_ref().is_ok_and(|report| report.more));
        if !more {
            runtime.done_copying(source);
        }
        let settled = {
            use sync::Store as _;
            store.with(|c| match end {
                Ok(_) => store::mark_synced(c, source),
                Err(MailError::SignedOut) => store::mark_refused(c, source),
                Err(_) => Ok(()),
            })
        };
        if settled == Err(MailError::StoreChanged) {
            runtime.done_copying(source);
            break;
        }
        may_tell = went_well;
        if went_well {
            rules::run(app, source).await;
        }
        runtime.put_run(source, epoch, run.clone());
        if !more {
            runtime.looked(source);
            if went_well {
                // All of it is here, so PM knows what happened there meanwhile.
                judge_what_waits(app, epoch, source);
            }
            break;
        }
        // What came meanwhile is looked at first, and then the copying goes on.
        announce(app);
        filing::tell_later(app, source).await;
        read_marks::tell(app, source).await;
    }
    drop(claim);
    // What was read in PM during the pass, or didn't get through before it.
    if may_tell {
        filing::tell_later(app, source).await;
        read_marks::tell(app, source).await;
        send::send_due(app, Some(source)).await;
    }
    announce(app);
    Read::Done
}

fn judge_what_waits(app: &AppHandle, epoch: u64, source_id: &str) {
    let state = app.state::<AppState>();
    let Ok(conn) = state.conn() else { return };
    if state.check_same_vault(epoch).is_ok() && later::judge(&conn, source_id).is_err() {
        eprintln!("mail: PM couldn't look at what waits");
    }
}

/// The accounts there are, with the epoch of the store they are in. `None` when none is open.
fn accounts_now(app: &AppHandle) -> Option<(u64, Vec<Account>)> {
    let state = app.state::<AppState>();
    let conn = state.conn().ok()?;
    Some((state.store_epoch(), store::accounts(&conn).ok()?))
}

/// Read every account that is due, each by itself in the background. `None` when no store is open.
fn look(app: &AppHandle, trigger: Trigger) -> Option<()> {
    let (epoch, accounts) = accounts_now(app)?;
    let seen = trigger == Trigger::Tick && on_screen(app);
    for account in accounts {
        let trigger = if seen {
            Trigger::Every(between_looks(on_screen_every(account.provider)))
        } else if trigger == Trigger::Tick {
            Trigger::Every(between_looks(CADENCE))
        } else {
            trigger
        };
        let app = app.clone();
        tauri::async_runtime::spawn(async move { read_one(&app, epoch, account, trigger).await });
    }
    Some(())
}

/// Read one account now, in the background, or every one: after it was linked, or because the person asked.
/// Where a pass reads it already, that one looks for new mail before it goes on.
pub fn start(app: &AppHandle, only: Option<String>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { read_now(&app, only.as_deref()).await });
}

/// [`start`], and wait for the end of it. Gives up on an account after five minutes of waiting for its turn,
/// and as soon as the vault it was asked in is no longer the one that is open.
async fn read_now(app: &AppHandle, only: Option<&str>) {
    let (runtime, asked) = (&app.state::<AppState>().mail, Utc::now());
    let Some((epoch, accounts)) = accounts_now(app) else {
        return;
    };
    let wanted = |a: &Account| only.is_none_or(|only| only == a.source_id);
    let reads = accounts
        .into_iter()
        .filter(wanted)
        .map(|account| async move {
            runtime.ask(&account.source_id, asked);
            for _ in 0..150 {
                if runtime.has_looked_since(&account.source_id, asked)
                    || read_one(app, epoch, account.clone(), Trigger::Manual).await == Read::Done
                {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    futures_util::future::join_all(reads).await;
}

/// Look for new mail in one mailbox, and wait until that was done. The copying of old mail goes on after it.
pub async fn look_now(app: &AppHandle, source_id: String) {
    let state = app.state::<AppState>();
    let asked = Utc::now();
    let reads = {
        let (app, only) = (app.clone(), source_id.clone());
        tauri::async_runtime::spawn(async move { read_now(&app, Some(&only)).await })
    };
    let looked = async {
        while !state.mail.has_looked_since(&source_id, asked) {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    };
    tokio::select! {
        _ = reads => {}
        () = looked => {}
    }
}

/// The Mail tab opened or the window came back: read what may be read, at most once a minute.
pub fn poke(app: &AppHandle) {
    if app.state::<AppState>().mail.poke_allowed() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { look(&app, Trigger::Poke) });
    }
}

pub fn spawn_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut wait = FIRST_LOOK;
        loop {
            tokio::time::sleep(wait).await;
            filing::let_go(&app).await;
            tidy::go(&app);
            let due = app.clone();
            tauri::async_runtime::spawn(async move { send::send_due(&due, None).await });
            // With no store open yet, look again soon.
            if look(&app, Trigger::Tick).is_some() {
                wait = TICK;
            }
        }
    });
}

/// What the server gave of a mail that PM hadn't.
pub struct Fetched {
    pub text: text::Text,
    /// The files with it, where PM didn't know them either.
    pub files: Option<Vec<shape::MailFile>>,
}

/// The text of a mail PM hasn't got, from the server. Kept only when it is new enough to be kept.
pub async fn fetch_text(
    app: &AppHandle,
    at: &store::AtServer,
    received_at: &str,
) -> std::result::Result<Fetched, MailError> {
    use sync::Store as _;
    let state = app.state::<AppState>();
    let (epoch, account) = {
        let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
        let account = store::account(&conn, &at.source_id).ok().flatten();
        (state.store_epoch(), account.ok_or(MailError::Gone)?)
    };
    if account.refused {
        return Err(MailError::SignedOut);
    }
    let kept_since = Utc::now() - chrono::Duration::days(KEEP_TEXT_DAYS);
    let keep = DateTime::parse_from_rfc3339(received_at).is_ok_and(|t| t >= kept_since);
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    match (account.provider, &at.remote_id) {
        (Provider::Gmail, Some(id)) => {
            let mail = gmail_client(&account).mail(id, gmail::Much::Whole).await?;
            let (shape, text) = (mail.shape(), mail.text());
            store.with(|c| store::put_opened_gmail(c, at.id, &shape, keep.then_some(&text)))?;
            Ok(Fetched {
                text,
                files: Some(shape.files),
            })
        }
        (Provider::Outlook, Some(id)) => {
            let mail = outlook_client(&account).whole(id).await?;
            let text = mail.text();
            store.with(|c| store::put_outlook_whole(c, at.id, &mail, keep.then_some(&text)))?;
            Ok(Fetched {
                text,
                files: Some(mail.files().to_vec()),
            })
        }
        (Provider::Gmail | Provider::Outlook, None) => Err(MailError::Gone),
        (Provider::Icloud | Provider::Server, _) => {
            let mut client = signed_in(&account).await?;
            let text = sync::one_text(&mut client, at).await?;
            client.logout().await;
            if keep {
                store.with(|c| store::put_text(c, at.folder_id, at.uid, &text))?;
            }
            Ok(Fetched { text, files: None })
        }
    }
}

/// The shipped source of every file here, for the tests that read it.
#[cfg(test)]
pub(crate) fn sources() -> Vec<(&'static str, &'static str)> {
    let shipped = |s: &'static str| s.split("#[cfg(test)]\nmod tests {").next().unwrap_or(s);
    vec![
        ("mod.rs", shipped(include_str!("mod.rs"))),
        ("bookings.rs", include_str!("bookings.rs")),
        ("copying.rs", shipped(include_str!("copying.rs"))),
        ("filed.rs", shipped(include_str!("filed.rs"))),
        ("files.rs", include_str!("files.rs")),
        ("filing.rs", shipped(include_str!("filing.rs"))),
        ("later.rs", include_str!("later.rs")),
        ("learn.rs", shipped(include_str!("learn.rs"))),
        ("letter.rs", shipped(include_str!("letter.rs"))),
        ("looking.rs", include_str!("looking.rs")),
        ("outbox.rs", include_str!("outbox.rs")),
        ("send.rs", include_str!("send.rs")),
        ("server.rs", include_str!("server.rs")),
        ("smtp.rs", shipped(include_str!("smtp.rs"))),
        ("gmail/pace.rs", shipped(include_str!("gmail/pace.rs"))),
        ("gmail/send.rs", shipped(include_str!("gmail/send.rs"))),
        ("outlook/send.rs", shipped(include_str!("outlook/send.rs"))),
        ("imap/mod.rs", shipped(include_str!("imap/mod.rs"))),
        ("imap/parse.rs", shipped(include_str!("imap/parse.rs"))),
        ("gmail/mod.rs", shipped(include_str!("gmail/mod.rs"))),
        ("gmail/change.rs", shipped(include_str!("gmail/change.rs"))),
        (
            "gmail/filters.rs",
            shipped(include_str!("gmail/filters.rs")),
        ),
        ("gmail/odd.rs", shipped(include_str!("gmail/odd.rs"))),
        ("gmail/parse.rs", shipped(include_str!("gmail/parse.rs"))),
        ("gmail/sync.rs", shipped(include_str!("gmail/sync.rs"))),
        ("outlook/mod.rs", shipped(include_str!("outlook/mod.rs"))),
        (
            "outlook/change.rs",
            shipped(include_str!("outlook/change.rs")),
        ),
        (
            "outlook/parse.rs",
            shipped(include_str!("outlook/parse.rs")),
        ),
        (
            "outlook/rules.rs",
            shipped(include_str!("outlook/rules.rs")),
        ),
        ("outlook/sync.rs", shipped(include_str!("outlook/sync.rs"))),
        ("page.rs", shipped(include_str!("page.rs"))),
        ("provider_rules.rs", include_str!("provider_rules.rs")),
        ("rules.rs", shipped(include_str!("rules.rs"))),
        ("shape.rs", shipped(include_str!("shape.rs"))),
        ("shown.rs", shipped(include_str!("shown.rs"))),
        ("store.rs", shipped(include_str!("store.rs"))),
        ("store/bookings.rs", include_str!("store/bookings.rs")),
        ("store/gmail.rs", shipped(include_str!("store/gmail.rs"))),
        ("store/rules.rs", shipped(include_str!("store/rules.rs"))),
        ("store/tags.rs", shipped(include_str!("store/tags.rs"))),
        (
            "store/threads.rs",
            shipped(include_str!("store/threads.rs")),
        ),
        (
            "store/waiting.rs",
            shipped(include_str!("store/waiting.rs")),
        ),
        (
            "store/outlook.rs",
            shipped(include_str!("store/outlook.rs")),
        ),
        ("sync.rs", shipped(include_str!("sync.rs"))),
        ("text.rs", shipped(include_str!("text.rs"))),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mail_address_is_asked_for_only_when_the_apple_id_is_none() {
        let own = |id: &str| mail_address(id, None).unwrap();
        assert_eq!(own("mia@icloud.com").as_deref(), Some("mia@icloud.com"));
        assert_eq!(own("mia@me.com").as_deref(), Some("mia@me.com"));
        assert_eq!(own("mia@example.org"), None);
        assert_eq!(
            mail_address("mia@example.org", Some(" Mia@iCloud.com ")).unwrap(),
            Some("mia@icloud.com".into())
        );
        for bad in [
            "mia@example.org",
            "mia",
            "mia@icloud.com.example",
            "r\u{e9}@me.com",
        ] {
            let said = mail_address("mia@icloud.com", Some(bad))
                .unwrap_err()
                .to_string();
            assert!(
                said.contains("@icloud.com") && !said.contains("mia"),
                "{said}"
            );
        }
    }

    #[test]
    fn a_press_on_refresh_is_answered_by_the_look_after_it() {
        let runtime = Runtime::default();
        let at = |second| DateTime::from_timestamp(second, 0).unwrap();
        let is_asked = || runtime.look("a", |l| l.is_owed());
        assert!(!is_asked() && !runtime.has_looked_since("a", at(0)));
        // A look that had begun before the press may have missed what the person waits for.
        runtime.looking("a", at(1));
        runtime.ask("a", at(2));
        runtime.looked("a");
        assert!(is_asked() && !runtime.has_looked_since("a", at(2)));
        runtime.looking("a", at(3));
        assert!(!is_asked() && !runtime.has_looked_since("a", at(2)));
        runtime.looked("a");
        assert!(runtime.has_looked_since("a", at(2)) && !runtime.has_looked_since("a", at(4)));
        assert!(!runtime.has_looked_since("b", at(2)));
    }

    #[test]
    fn a_pass_waits_its_turn_and_backs_off() {
        let now = Utc::now();
        let soon = now + chrono::Duration::seconds(1);
        let done = sync::Report::default();
        let mut run = AccountRun::default();
        assert!(run.may_run(now, Trigger::Tick));
        run.record(Ok(done.clone()), now);
        assert!(!run.may_run(soon, Trigger::Tick) && run.may_run(soon, Trigger::Poke));
        // While PM is on screen it is due sooner.
        let minute = Trigger::Every(ON_SCREEN);
        assert!(!run.may_run(soon, minute));
        assert!(run.may_run(now + chrono::Duration::seconds(60), minute));
        assert!(!run.may_run(now + chrono::Duration::seconds(60), Trigger::Tick));
        assert!(!run.may_run(
            now + chrono::Duration::seconds(60),
            Trigger::Every(on_screen_every(Provider::Icloud))
        ));
        // More to read, or offline: the next tick goes on.
        run.record(
            Ok(sync::Report {
                more: true,
                ..done.clone()
            }),
            now,
        );
        assert!(run.more && run.may_run(soon, Trigger::Tick));
        run.record(Err(MailError::Offline), now);
        assert!(run.may_run(soon, Trigger::Tick));
        // Busy: only the person's own press goes through.
        run.record(Err(MailError::Busy), now);
        assert!(!run.may_run(soon, Trigger::Tick) && !run.may_run(soon, Trigger::Poke));
        assert!(!run.may_run(soon, Trigger::Every(Duration::ZERO)));
        assert!(run.may_run(soon, Trigger::Manual));
        let first = run.not_before;
        run.record(Err(MailError::Busy), now);
        assert!(run.not_before > first);
        run.record(Ok(done.clone()), now);
        assert!(run.may_run(soon, Trigger::Poke) && run.stopped.is_none());
        // An account without a mailbox: never again, but for the person's own press.
        run.record(Err(MailError::NoMailbox), now);
        let much_later = now + chrono::Duration::days(400);
        assert!(!run.may_run(much_later, Trigger::Tick) && !run.may_run(much_later, Trigger::Poke));
        assert!(run.may_run(soon, Trigger::Manual));
    }

    #[test]
    fn what_was_learned_in_another_vault_is_not_said_in_this_one() {
        let runtime = Runtime::default();
        let failed = AccountRun {
            stopped: Some(MailError::Busy),
            ..AccountRun::default()
        };
        runtime.put_run("icloudmail:a", 1, failed);
        assert!(runtime.live("icloudmail:a", 1).error.is_some());
        assert_eq!(runtime.live("icloudmail:a", 2), Live::default());
    }

    #[test]
    fn each_account_is_read_by_one_pass_and_not_by_turns() {
        let runtime = Runtime::default();
        let first = runtime.claim("icloudmail:a").unwrap();
        assert!(runtime.claim("icloudmail:a").is_none());
        let other = runtime.claim("gmail:b").unwrap();
        assert!(runtime.live("icloudmail:a", 1).reading && runtime.live("gmail:b", 1).reading);
        drop(first);
        assert!(!runtime.live("icloudmail:a", 1).reading && runtime.is_running());
        assert!(runtime.claim("icloudmail:a").is_some());
        drop(other);
        assert!(!runtime.is_running());
    }

    #[test]
    fn how_far_the_copy_is_goes_with_the_account() {
        let runtime = Runtime::default();
        let now = Progress {
            have: 20,
            of: 90,
            work: 70,
        };
        runtime.copied("gmail:b", now);
        let said = runtime.live("gmail:b", 1).copying.unwrap();
        assert_eq!((said.have, said.of), (20, 90));
        assert!(runtime.live("icloudmail:a", 1).copying.is_none());
        runtime.forget("gmail:b");
        assert!(runtime.live("gmail:b", 1).copying.is_none());
    }

    /// Mail is for the person who reads it (I-47): the only files that name it are the ones that store it,
    /// show it, link its account and take it out of a backup. A new one is a decision, not an accident.
    #[test]
    fn nothing_else_in_pm_can_reach_the_mail() {
        const MAY: [&str; 31] = [
            "mail/",
            "assistant/mail_found.rs",
            "assistant/mail_found_tests.rs",
            "assistant/mail_today.rs",
            "assistant/mail_today_tests.rs",
            // The names of all of PM's tables, and who reads each. It reads none.
            "assistant/sources_tests.rs",
            "commands/calendars.rs",
            "commands/mail.rs",
            "commands/mail_bookings.rs",
            "commands/mail_filing.rs",
            "commands/mail_google.rs",
            "commands/mail_lookalikes.rs",
            "commands/mail_outlook.rs",
            "commands/mail_send.rs",
            "commands/mail_files.rs",
            "commands/connectors.rs",
            // Links an account's mail with the rest of it, and asks which mailboxes may do what. No mail.
            "commands/everything.rs",
            "commands/mail_page.rs",
            // The mail with a person, on their page, while that is switched on (#1506).
            "commands/mail_people.rs",
            "commands/mail_people_tests.rs",
            "commands/mail_rules.rs",
            "commands/mail_server.rs",
            "commands/mail_tidy.rs",
            "commands/mail_today.rs",
            "commands/mail_writing.rs",
            "commands/mail_writing_tests.rs",
            "commands/icloud.rs",
            "commands/mod.rs",
            "backup/strip.rs",
            "db/migrations.rs",
            "lib.rs",
        ];
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        assert!(files.len() > 200, "the tree was read");
        let names = regex::Regex::new(
            r"\bmail_messages\b|\bmail_folders\b|\bmail_labels\b|\bmail_filings\b|\bmail_drafts\b|\bmail_draft_files\b|\bmail_not_waiting\b|\bmail_tags\b|\bmail_tagged\b|\bmail_rules\b|\bmail_ruled\b|\bmail_tidying\b|\bmail_tidying_mails\b|\bmail_tidy_left\b|\bmail_later\b|\bmail_later_was\b|\bmail_google\b|\bmail_outlook\b|\bmail::|\bcommands::mail\b|\.mail\b\s*\.",
        )
        .unwrap();
        let mut seen = 0;
        for path in files {
            let name = path
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let mut source = std::fs::read_to_string(&path).unwrap();
            if name == "db/mod.rs" {
                // Its tests take a store back to before mail, which is all it may say of it.
                source = source.replace("DROP TABLE mail_ruled;", "");
                source = source.replace("DROP TABLE mail_tidying_mails;", "");
                source = source.replace("DROP TABLE mail_tidying;", "");
                source = source.replace("DROP TABLE mail_tidy_left;", "");
                source = source.replace("DROP TABLE mail_later_was;", "");
                source = source.replace("DROP TABLE mail_later;", "");
                source = source.replace("DROP TABLE mail_rules;", "");
                source = source.replace("ALTER TABLE mail_filings DROP COLUMN by_rule;", "");
                source = source.replace("DROP TABLE mail_labels;", "");
                source = source.replace("DROP TABLE mail_not_waiting;", "");
                source = source.replace("DROP TABLE mail_tagged;", "");
                source = source.replace("DROP TABLE mail_tags;", "");
                source = source.replace("ALTER TABLE mail_messages DROP COLUMN thread;", "");
                source = source.replace("DROP TABLE mail_messages;", "");
                source = source.replace("DROP TABLE mail_folders;", "");
                source = source.replace("DROP TABLE mail_filings;", "");
                source = source.replace("DROP TABLE mail_drafts;", "");
                source = source.replace("DROP TABLE mail_draft_files;", "");
            }
            if names.is_match(&source) {
                seen += 1;
                assert!(
                    MAY.iter()
                        .any(|m| name == *m || (m.ends_with('/') && name.starts_with(m))),
                    "{name} names the mail"
                );
            }
        }
        assert!(
            seen >= MAY.len(),
            "the names it looks for are still the names"
        );
        // And mail names no model, no mod and nothing that indexes.
        for (name, source) in sources() {
            for other in [
                "llm_gateway",
                "openrouter",
                "model_gateway",
                "crate::mods",
                "crate::ingest",
                "crate::assistant",
            ] {
                assert!(!source.contains(other), "{name} names {other}");
            }
        }
    }
}
