// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Close PM's data": the choice, beside the app lock that only hides the window, by which PM closes its
//! database when it has been locked for a while ([`crate::autolock`]). Then nothing on this computer opens it
//! but PM's own password or the recovery code. The password is asked for at each start, too.
//!
//! What opens the vault is in no keychain while this is on. A private vault's key is in the vault's own box
//! ([`crate::vault::lock_box`]), and one with a passphrase has that. Between an unlock and the next close it is
//! in PM's memory ([`held`]), which is how everything here tells whether this is on.
//!
//! **When.** PM hides first. It closes once it has been hidden for [`Rules::after_minutes`], or as soon as
//! the computer sleeps, if PM locks with it. A sleep that comes too fast is caught up with when the computer
//! wakes, before anybody can press a key. What must not be cut off is waited for, and looked at again each
//! [`LOOK`]: a recording, a backup, a mail on its way, files being added. What goes on by itself and can go on
//! later is not (a sync, a Rebuild): it ends as when a shared vault goes to another account.
//!
//! **How** ([`close`]):
//!
//! 1. The pages hand over what was typed and isn't saved ([`keep_typed_text`]), and it is put into the
//!    database. Once that is open again the person is shown it ([`typed_text`]).
//! 2. The database is closed, and with it the mods and the apps that read PM.
//! 3. PM forgets the key, and the sign-ins it had read from the keychain.
//! 4. The program that reads documents is ended, and every window starts anew, so that neither still has any
//!    of it in its memory.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroizing;

use crate::autolock::{self, since_boot};
use crate::blocking::spawn_blocking_result;
use crate::commands::{self, VaultOpOutcome};
use crate::error::{Error, Result, VaultFault, VaultFaultCode};
use crate::identity::{self, What};
use crate::vault::lock_box::{Opener, RecoveryCode};
use crate::vault::{self, held, kdf, KeyMode, VaultMeta};
use crate::{db, lock_session, paths, popout, secrets, settings, tray, AppState};

/// `settings`: that PM closes this vault. Says it for one with a passphrase, whose own settings don't.
const CLOSES_KEY: &str = "app_lock_closes_data";
/// `settings`: after how many minutes hidden. 0 is at once.
const AFTER_KEY: &str = "app_lock_close_after_minutes";
/// `settings`: what was typed when PM closed, until the person has seen it.
const TYPED_KEY: &str = "typed_when_closed";

/// What may be chosen for [`AFTER_KEY`].
const AFTER: [u32; 3] = [0, 60, 240];
const AFTER_UNSET: u32 = 60;

/// The longest wait between two looks while PM is hidden.
const LOOK: Duration = Duration::from_secs(30);
/// The same while it isn't, or doesn't close. What changes that wakes the loop.
const LOOK_OFF: Duration = Duration::from_secs(300);
/// How long the pages have to hand over what was typed.
const PAGES_ANSWER_WITHIN: Duration = Duration::from_millis(1500);
/// More than anybody types. What is longer is cut, never left out.
const LONGEST_TEXT: usize = 500_000;
const MOST_TEXTS: usize = 50;

/// In [`AppState`].
#[derive(Default)]
pub struct Closing {
    /// [`since_boot`] when PM locked. `None` while it is open.
    hidden: Mutex<Option<Duration>>,
    /// The computer slept since.
    slept: AtomicBool,
    look: tokio::sync::Notify,
    typed: Mutex<BTreeMap<String, Vec<Typed>>>,
}

/// Something that was typed and not saved.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Typed {
    /// Where it stood, in the words of the page.
    pub label: String,
    pub text: String,
}

impl Closing {
    /// PM has locked: from now it counts.
    pub fn hidden(&self) {
        *self.at() = Some(since_boot());
        self.look.notify_one();
    }

    /// PM is open again.
    pub fn shown(&self) {
        *self.at() = None;
        self.slept.store(false, Ordering::SeqCst);
        self.texts().clear();
        self.look.notify_one();
    }

    /// The computer is about to sleep, or did. While PM is open that says nothing of when it locks next.
    pub fn slept(&self) {
        if self.at().is_some() {
            self.slept.store(true, Ordering::SeqCst);
            self.look.notify_one();
        }
    }

    fn at(&self) -> std::sync::MutexGuard<'_, Option<Duration>> {
        self.hidden.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn texts(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Vec<Typed>>> {
        self.typed.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How long until PM closes, or `None` while it is open.
    fn left(&self, rules: Rules) -> Option<Duration> {
        let since = (*self.at())?;
        if rules.with_computer && self.slept.load(Ordering::SeqCst) {
            return Some(Duration::ZERO);
        }
        let after = Duration::from_secs(u64::from(rules.after_minutes) * 60);
        Some(after.saturating_sub(since_boot().saturating_sub(since)))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Rules {
    after_minutes: u32,
    /// Also when the computer sleeps ([`autolock::Rules::with_computer`]).
    with_computer: bool,
}

impl Rules {
    fn read(conn: &Connection) -> Result<Self> {
        let after = db::get_setting(conn, AFTER_KEY)?.and_then(|v| v.parse().ok());
        Ok(Self {
            after_minutes: after.filter(|m| AFTER.contains(m)).unwrap_or(AFTER_UNSET),
            with_computer: autolock::Rules::read(conn)?.with_computer,
        })
    }
}

/// Whether PM closes the vault that is open.
pub(crate) fn is_on(state: &AppState) -> bool {
    state
        .active_vault_id()
        .is_some_and(|id| held::holds_one_for(&id))
}

/// Whether the store says so. For a private vault its settings file has the last word, as the box in there is
/// what makes it true.
pub(crate) fn is_wanted(conn: &Connection) -> Result<bool> {
    db::get_bool(conn, CLOSES_KEY, false)
}

/// The vault can't be closed any more, as its key is in the keychain again.
pub(crate) fn is_over(conn: &Connection, vault_id: &str) -> Result<()> {
    held::let_go(vault_id);
    db::set_bool(conn, CLOSES_KEY, false)
}

/// A vault with a passphrase has just been opened: if PM closes it, its key goes from the keychain into PM's
/// memory. By an unlock it never got there, but a backup that was restored, or a change that stopped, can
/// have left it.
pub(crate) fn settle_open(state: &AppState) -> Result<()> {
    let Some((id, root)) = state.active_vault_place() else {
        return Ok(());
    };
    if held::holds_one_for(&id) || !is_wanted(&*state.conn()?)? {
        return Ok(());
    }
    match vault::load_meta(&root)? {
        Some(meta) if meta.key_mode == KeyMode::Passphrase => {
            held::hold_vault_key(&id, state.session_db_key()?);
            secrets::clear_cached_vault_key(&id)
        }
        // One from a backup, whose key had to go into the keychain.
        _ => db::set_bool(&*state.conn()?, CLOSES_KEY, false),
    }
}

/// [`Rules`] while PM closes the vault that is open.
async fn armed(app: &AppHandle) -> Option<Rules> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if !is_on(&state) || !settings::app_lock_on(&state).ok()? {
            return None;
        }
        let conn = state.conn().ok()?;
        Rules::read(&conn).ok()
    })
    .await
    .ok()
    .flatten()
}

/// Watch the time. Called once, when the windows are there.
pub fn spawn(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let closing = &state.closing;
        loop {
            let rules = armed(&app).await;
            autolock::hold_off_sleep(rules.is_some_and(|rules| rules.with_computer)).await;
            let wait = match rules.and_then(|rules| closing.left(rules)) {
                // What keeps PM from closing now is over soon, or takes a while.
                Some(Duration::ZERO) => {
                    if close(&app).await {
                        continue;
                    }
                    // The computer needn't wait for what takes longer than it does.
                    autolock::hold_off_sleep(false).await;
                    LOOK
                }
                Some(left) => left.min(LOOK),
                None => LOOK_OFF,
            };
            let began = since_boot();
            let woken = tokio::time::timeout(wait, closing.look.notified()).await;
            let took = since_boot().saturating_sub(began);
            if woken.is_err() && autolock::slept(wait, took) && closing.at().is_some() {
                closing.slept.store(true, Ordering::SeqCst);
            }
        }
    });
}

/// Close PM's data, if PM is locked and nothing is going on that it would cut off. Whether it is closed.
async fn close(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    // Nobody unlocks PM in the middle of it.
    let _turn = state.autolock.one_at_a_time().await;
    if state.app_unlocked.load(Ordering::SeqCst) || is_busy(&state) {
        return false;
    }
    // Not while a backup is made, or the vault goes anywhere.
    let Ok(_slot) = state.claim_backup_slot() else {
        return false;
    };
    // A model on this computer remembers what it was asked last.
    crate::local_ai_switch::spawn_release(app);
    wait_for_the_pages(app, &state).await;
    let for_it = app.clone();
    let closed = spawn_blocking_result("closing PM's data", move || close_store(&for_it)).await;
    match closed {
        Ok(true) => {}
        Ok(false) => return false,
        Err(e) => {
            eprintln!("app lock: PM's data couldn't be closed yet: {e}");
            return false;
        }
    }
    let for_it = app.clone();
    // It waits for what the program is doing, which can be a long document.
    std::thread::spawn(move || {
        for_it.state::<AppState>().sidecar.stop_worker();
        crate::speech::forget_all(&for_it);
    });
    start_the_pages_anew(app);
    true
}

/// What PM finishes before it closes.
fn is_busy(state: &AppState) -> bool {
    tray::recording() || !state.mail.on_the_way().is_empty()
}

async fn wait_for_the_pages(app: &AppHandle, state: &AppState) {
    let until = since_boot() + PAGES_ANSWER_WITHIN;
    let has_answered = || state.closing.texts().contains_key(crate::mods::MAIN_LABEL);
    while !has_answered() && since_boot() < until {
        if app.get_webview_window(crate::mods::MAIN_LABEL).is_none() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The part that needs the store. False when something has the vault in hand.
fn close_store(app: &AppHandle) -> Result<bool> {
    let state = app.state::<AppState>();
    let Some(claim) = lock_session::clear_to_hand_off(&state) else {
        return Ok(false);
    };
    if let Some(claim) = &claim {
        if claim.wait_for_holds().is_err() {
            return Ok(false);
        }
    }
    let typed: Vec<Typed> = state.closing.texts().values().flatten().cloned().collect();
    save_typed(&*state.conn()?, typed)?;
    lock_session::close_and_let_go(app);
    held::let_go_of_all();
    secrets::forget_what_was_read();
    state.closing.texts().clear();
    *state.closing.at() = None;
    state.closing.slept.store(false, Ordering::SeqCst);
    Ok(true)
}

/// Every window of PM's is a page with the person's data in its memory. Each starts again, and finds PM closed.
fn start_the_pages_anew(app: &AppHandle) {
    popout::destroy(app);
    for (label, window) in app.webview_windows() {
        if label != popout::CALENDAR_LABEL {
            if let Err(e) = window.eval("window.location.reload()") {
                eprintln!("app lock: the window {label} couldn't be emptied: {e}");
            }
        }
    }
}

/// Beside what is there already: PM can close twice before anybody has looked.
fn save_typed(conn: &Connection, mut typed: Vec<Typed>) -> Result<()> {
    typed.retain(|one| !one.text.trim().is_empty());
    if typed.is_empty() {
        return Ok(());
    }
    for one in &mut typed {
        if let Some((end, _)) = one.text.char_indices().nth(LONGEST_TEXT) {
            one.text.truncate(end);
        }
    }
    for old in read_typed(conn)? {
        if !typed.contains(&old) {
            typed.push(old);
        }
    }
    typed.truncate(MOST_TEXTS);
    let json = serde_json::to_string(&typed).map_err(|e| Error::Other(e.to_string()))?;
    db::set_setting(conn, TYPED_KEY, &json)
}

fn read_typed(conn: &Connection) -> Result<Vec<Typed>> {
    let kept = db::get_setting(conn, TYPED_KEY)?;
    Ok(kept
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default())
}

/// A page hands over what is typed in it and not saved. It does so when PM locks, as only that shows it a
/// closing ahead, and says so too when there is nothing.
#[tauri::command]
pub fn keep_typed_text(webview: tauri::Webview, state: State<'_, AppState>, texts: Vec<Typed>) {
    // One that comes when PM is open again is no use to anybody.
    if state.closing.at().is_some() || !state.app_unlocked.load(Ordering::SeqCst) {
        state
            .closing
            .texts()
            .insert(webview.label().to_owned(), texts);
    }
}

/// What was typed when PM closed.
#[tauri::command(async)]
pub fn typed_text(state: State<'_, AppState>) -> Result<Vec<Typed>> {
    settings::refuse_while_locked(&state)?;
    read_typed(&*state.conn()?)
}

/// The person has seen it.
#[tauri::command(async)]
pub fn forget_typed_text(state: State<'_, AppState>) -> Result<()> {
    db::delete_setting(&*state.conn()?, TYPED_KEY)
}

/// For Settings.
#[derive(Serialize)]
pub struct ClosingStatus {
    pub on: bool,
    /// The vault has a passphrase of its own, which opens PM too.
    pub own_passphrase: bool,
    pub after_minutes: u32,
    /// The files of the vault are readable, so closing PM leaves them so.
    pub files_readable: bool,
    /// How many old vaults and copies in PM's folder open without the password.
    pub open_copies: usize,
}

#[tauri::command(async)]
pub fn closing_status(app: AppHandle, state: State<'_, AppState>) -> Result<ClosingStatus> {
    let data_dir = paths::data_dir(&app)?;
    let opens_by_itself = |old: &vault::old::OldVault| {
        let meta = vault::load_meta(std::path::Path::new(&old.folder));
        !matches!(meta, Ok(Some(m)) if m.key_mode == KeyMode::Passphrase || m.lock_box.is_some())
    };
    let old = vault::old::all(&data_dir);
    Ok(ClosingStatus {
        on: is_on(&state),
        own_passphrase: meta_of_the_open_vault(&state)?.key_mode == KeyMode::Passphrase,
        after_minutes: Rules::read(&*state.conn()?)?.after_minutes,
        files_readable: !state.markdown_io_to_read()?.1.encryption_on(),
        open_copies: old.iter().filter(|old| opens_by_itself(old)).count(),
    })
}

fn meta_of_the_open_vault(state: &AppState) -> Result<VaultMeta> {
    let root = state.rules_io()?.0;
    vault::load_meta(&root)?.ok_or_else(|| Error::Other("this vault has no metadata".into()))
}

/// A recovery code for the person to write down. It opens nothing until [`turn_on_closing`] or
/// [`change_recovery_code`] gets it back.
#[tauri::command]
pub fn new_recovery_code() -> Result<Vec<String>> {
    Ok(RecoveryCode::random()?.groups())
}

fn read_code(code: &str) -> Result<RecoveryCode> {
    RecoveryCode::typed(code).ok_or_else(|| {
        Error::Other("That isn't a whole recovery code. It has 25 letters and digits.".into())
    })
}

/// Have PM close this vault from now on. A private one gets `password`, the recovery code and a new key
/// ([`vault::clean_up`]), because the one it had is in the keychain. With `encrypt_files` its readable files are
/// encrypted in the same step.
#[tauri::command]
pub async fn turn_on_closing(
    app: AppHandle,
    password: String,
    code: String,
    encrypt_files: bool,
) -> Result<VaultOpOutcome> {
    let (password, code) = (Zeroizing::new(password), Zeroizing::new(code));
    identity::confirm(&app, What::CloseData).await?;
    let state = app.state::<AppState>();
    if !settings::app_lock_on(&state)? {
        return Err(Error::Other(
            "Turn the app lock on first. PM closes its data once it has been locked for a while."
                .into(),
        ));
    }
    if is_on(&state) {
        return Err(Error::Other("PM closes its data already.".into()));
    }
    let meta = meta_of_the_open_vault(&state)?;
    let app_after = app.clone();
    let say_so = move || {
        let state = app_after.state::<AppState>();
        db::set_bool(&*state.conn()?, CLOSES_KEY, true)?;
        settle_open(&state)
    };
    let plans = if meta.key_mode == KeyMode::Passphrase {
        Vec::new()
    } else {
        kdf::validate_passphrase_strength(&password)?;
        let code = read_code(&code)?;
        let (data_dir, root) = (paths::data_dir(&app)?, state.rules_io()?.0);
        let params = spawn_blocking_result("the password", move || {
            vault::clean_up::check_room(&data_dir, &root)?;
            Ok(kdf::calibrate(vault::CALIBRATE_TARGET_MS))
        })
        .await?;
        let files = state.markdown_io_to_read()?.1.policy();
        vec![vault::migrate::MigrationPlan {
            target_key_mode: KeyMode::Device,
            new_passphrase: None,
            target_markdown: match encrypt_files {
                true => vault::MarkdownEncryption::XChaCha20Poly1305,
                false => files,
            },
            target_location: None,
            owner: vault::OwnerOnRekey::Keep, // a private vault has no owner to keep
            clean_up: true,
            new_lock: Some(vault::migrate::NewLock {
                password,
                code,
                params,
            }),
        }]
    };
    let done = commands::change_vault(&app, plans, say_so).await;
    state.closing.look.notify_one();
    done
}

/// Only hide the window again. The key goes back into the keychain first, and is made certain to be there.
#[tauri::command]
pub async fn turn_off_closing(app: AppHandle) -> Result<()> {
    identity::confirm(&app, What::LoosenLock).await?;
    let for_it = app.clone();
    spawn_blocking_result("the app lock", move || {
        let state = for_it.state::<AppState>();
        let _claim = vault::migrate::claim_vault_change(&state)?;
        let (root, _) = state.rules_io()?;
        let id = meta_of_the_open_vault(&state)?.vault_id;
        let key = state.session_db_key()?;
        secrets::put_vault_key_back(&id, &key)?;
        let master = vault::master_from_db_key_hex(key.expose())?;
        vault::change_meta(&root, &master, |meta| {
            meta.lock_box = None;
            Ok(())
        })?;
        let conn = state.conn()?;
        is_over(&conn, &id)
    })
    .await
}

/// After how long PM closes. Later than before needs the person.
#[tauri::command]
pub async fn set_closing_after(app: AppHandle, after_minutes: u32) -> Result<()> {
    if !AFTER.contains(&after_minutes) {
        return Err(Error::Other(
            "PM can't close after that long. Choose one of the times in the list.".into(),
        ));
    }
    let state = app.state::<AppState>();
    settings::refuse_while_locked(&state)?;
    let now = Rules::read(&*state.conn()?)?.after_minutes;
    if after_minutes > now {
        identity::confirm(&app, What::LoosenLock).await?;
    }
    db::set_setting(&*state.conn()?, AFTER_KEY, &after_minutes.to_string())?;
    state.closing.look.notify_one();
    Ok(())
}

/// Another password, by whoever knows the one there is. The vault's key stays.
#[tauri::command(async)]
pub fn change_closing_password(
    state: State<'_, AppState>,
    password: String,
    new_password: String,
) -> Result<()> {
    let (password, new_password) = (Zeroizing::new(password), Zeroizing::new(new_password));
    settings::refuse_while_locked(&state)?;
    kdf::validate_passphrase_strength(&new_password)?;
    change_box(&state, &password, |change| change.password(&new_password))
}

/// Another recovery code, for who has lost the one there is, or shown it to somebody.
#[tauri::command(async)]
pub fn change_recovery_code(
    state: State<'_, AppState>,
    password: String,
    code: String,
) -> Result<()> {
    let (password, code) = (Zeroizing::new(password), Zeroizing::new(code));
    settings::refuse_while_locked(&state)?;
    let code = read_code(&code)?;
    change_box(&state, &password, |change| change.code(&code))
}

/// The box of the open vault, and what opens it.
struct Change<'a> {
    meta: &'a mut VaultMeta,
    own: vault::lock_box::BoxKey,
}

impl Change<'_> {
    fn password(self, password: &str) -> Result<()> {
        let params = kdf::calibrate(vault::CALIBRATE_TARGET_MS);
        self.put(|the_box, id, own| the_box.with_password(id, own, password, &params))
    }

    fn code(self, code: &RecoveryCode) -> Result<()> {
        let params = kdf::calibrate(vault::CALIBRATE_TARGET_MS);
        self.put(|the_box, id, own| the_box.with_recovery_code(id, own, code, &params))
    }

    fn put(
        self,
        next: impl FnOnce(
            &vault::lock_box::LockBox,
            &str,
            &vault::lock_box::BoxKey,
        ) -> Result<vault::lock_box::LockBox>,
    ) -> Result<()> {
        let the_box = self.meta.lock_box.as_ref().ok_or_else(no_password)?;
        self.meta.lock_box = Some(next(the_box, &self.meta.vault_id, &self.own)?);
        Ok(())
    }
}

fn no_password() -> Error {
    Error::Other("PM has no password of its own for this vault.".into())
}

fn change_box(
    state: &AppState,
    password: &str,
    change: impl FnOnce(Change) -> Result<()>,
) -> Result<()> {
    let _claim = vault::migrate::claim_vault_change(state)?;
    let meta = meta_of_the_open_vault(state)?;
    let the_box = meta.lock_box.as_ref().ok_or_else(no_password)?;
    let own = the_box
        .open(&meta.vault_id, Opener::Password, password)?
        .ok_or_else(|| Error::Other("That isn't the password you open PM with now.".into()))?;
    write_box(state, own, change)
}

fn write_box(
    state: &AppState,
    own: vault::lock_box::BoxKey,
    change: impl FnOnce(Change) -> Result<()>,
) -> Result<()> {
    let root = state.rules_io()?.0;
    let master = vault::master_from_db_key_hex(state.session_db_key()?.expose())?;
    vault::change_meta(&root, &master, |meta| change(Change { meta, own }))
}

/// Open PM's data again with its password.
#[tauri::command(async)]
pub fn open_closed_data(app: AppHandle, password: String) -> Result<()> {
    let password = Zeroizing::new(password);
    open_by(&app, Opener::Password, &password)
}

/// Open it with the recovery code, and give it a new password: whoever needs the code has lost the old one.
#[tauri::command(async)]
pub fn open_closed_data_with_code(
    app: AppHandle,
    code: String,
    new_password: String,
) -> Result<()> {
    let (code, new_password) = (Zeroizing::new(code), Zeroizing::new(new_password));
    kdf::validate_passphrase_strength(&new_password)?;
    open_by(&app, Opener::RecoveryCode, &code)?;
    let state = app.state::<AppState>();
    let _claim = vault::migrate::claim_vault_change(&state)?;
    let id = meta_of_the_open_vault(&state)?.vault_id;
    let own = held::box_key(&id).ok_or_else(no_password)?;
    write_box(&state, own, |change| change.password(&new_password))
}

fn open_by(app: &AppHandle, by: Opener, secret: &str) -> Result<()> {
    let state = app.state::<AppState>();
    if state.is_unlocked() {
        return Ok(());
    }
    let root = vault::resolve(app)?.vault_root;
    let meta = vault::load_meta(&root)?.ok_or_else(no_password)?;
    let the_box = meta.lock_box.as_ref().ok_or_else(no_password)?;
    let own = the_box.open(&meta.vault_id, by, secret)?.ok_or_else(|| {
        Error::Vault(VaultFault {
            code: VaultFaultCode::WrongPassphrase,
            op: "open PM's data".into(),
            path: None,
            message: match by {
                Opener::Password => "That isn't the password you open PM with.".into(),
                Opener::RecoveryCode => "That isn't the recovery code of this vault.".into(),
            },
        })
    })?;
    held::hold_box_key(&meta.vault_id, own);
    let opened = commands::open_closed_vault(app, &state);
    if !state.is_unlocked() {
        // Nobody has anything open that it is for.
        held::let_go(&meta.vault_id);
    }
    opened?;
    it_is_them(app);
    Ok(())
}

/// Somebody has opened the vault with what only they know, so the app lock doesn't ask again.
pub(crate) fn it_is_them(app: &AppHandle) {
    app.state::<AppState>().identity.shown();
    autolock::opened(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rules(after_minutes: u32) -> Rules {
        Rules {
            after_minutes,
            with_computer: true,
        }
    }

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
        (dir, conn)
    }

    fn typed(text: &str) -> Typed {
        Typed {
            label: "A reply".into(),
            text: text.into(),
        }
    }

    #[test]
    fn pm_closes_an_hour_after_it_hid_unless_somebody_chose_another_time() {
        let (_dir, conn) = store();
        assert_eq!(Rules::read(&conn).unwrap(), rules(60));
        db::set_setting(&conn, AFTER_KEY, "0").unwrap();
        assert_eq!(Rules::read(&conn).unwrap(), rules(0));
        // What PM never offered counts as not chosen.
        db::set_setting(&conn, AFTER_KEY, "99999").unwrap();
        assert_eq!(Rules::read(&conn).unwrap(), rules(60));
    }

    #[test]
    fn it_counts_from_when_pm_hid_and_a_sleep_ends_the_wait() {
        let closing = Closing::default();
        assert_eq!(closing.left(rules(0)), None, "PM is open");
        closing.slept();
        assert_eq!(closing.left(rules(60)), None, "and nobody locked it");

        closing.hidden();
        let hour = Duration::from_secs(60 * 60);
        let left = closing.left(rules(60)).unwrap();
        assert!(
            left <= hour && left > hour - Duration::from_secs(5),
            "{left:?}"
        );
        assert_eq!(closing.left(rules(0)), Some(Duration::ZERO));

        closing.slept();
        assert_eq!(closing.left(rules(60)), Some(Duration::ZERO));
        let alone = Rules {
            with_computer: false,
            ..rules(60)
        };
        assert!(closing.left(alone).unwrap() > Duration::ZERO);

        closing.shown();
        assert_eq!(closing.left(rules(0)), None);
        closing.hidden();
        let left = closing.left(rules(60)).unwrap();
        assert!(left > Duration::ZERO, "the sleep before that is over");
    }

    #[test]
    fn what_was_typed_is_there_until_somebody_has_seen_it() {
        let (_dir, conn) = store();
        save_typed(&conn, vec![typed("  ")]).unwrap();
        assert!(read_typed(&conn).unwrap().is_empty());
        save_typed(&conn, vec![typed("Dear walrus,")]).unwrap();
        // PM closed again before anybody looked.
        save_typed(&conn, Vec::new()).unwrap();
        save_typed(&conn, vec![typed("Dear walrus,"), typed("And then")]).unwrap();
        let there = read_typed(&conn).unwrap();
        assert_eq!(there, [typed("Dear walrus,"), typed("And then")]);
        let long = "é".repeat(LONGEST_TEXT + 1);
        save_typed(&conn, vec![typed(&long)]).unwrap();
        let there = read_typed(&conn).unwrap();
        assert_eq!(there[0].text.chars().count(), LONGEST_TEXT);
        assert_eq!(there.len(), 3);
    }

    /// The password of a vault with a passphrase opens it, and that is never kept in the keychain again.
    #[cfg(not(windows))]
    #[test]
    fn a_vault_with_a_passphrase_takes_its_key_out_of_the_keychain() {
        secrets::pretend_keychain();
        let dir = tempfile::tempdir().unwrap();
        let key = "cd".repeat(32);
        let state = AppState::for_tests(dir.path(), &key);
        let (id, root) = state.active_vault_place().unwrap();
        let mut meta = vault::load_meta(&root).unwrap().unwrap();
        meta.key_mode = KeyMode::Passphrase;
        vault::store_meta(&root, &meta).unwrap();
        secrets::set_cached_vault_key(&id, &key).unwrap();

        settle_open(&state).unwrap();
        assert!(!is_on(&state), "nobody asked for it");
        assert!(secrets::get_cached_vault_key(&id).unwrap().is_some());

        db::set_bool(&state.conn().unwrap(), CLOSES_KEY, true).unwrap();
        settle_open(&state).unwrap();
        assert!(is_on(&state));
        assert!(secrets::get_cached_vault_key(&id).unwrap().is_none());
        let held = vault::current_db_key(&meta).unwrap().unwrap();
        assert_eq!(held.expose(), key);
        held::let_go(&id);
        assert!(vault::current_db_key(&meta).unwrap().is_none());
    }

    /// One that came out of a backup has its key in the keychain, whatever its store says.
    #[test]
    fn a_private_vault_without_its_box_is_not_closed() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), &"ef".repeat(32));
        db::set_bool(&state.conn().unwrap(), CLOSES_KEY, true).unwrap();
        settle_open(&state).unwrap();
        assert!(!is_on(&state));
        assert!(!is_wanted(&state.conn().unwrap()).unwrap());
    }
}
