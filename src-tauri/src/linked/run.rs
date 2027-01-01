// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The links, running. One task for each device this one is linked with, and one for a code that waits to be
//! scanned. A task holds the connection (`pm_link`) and the conversation ([`Talk`]), and puts one into the
//! other. It belongs to the store it was started for, and ends when that is closed or another one is opened.
//!
//! Nothing here runs before the person has linked a device or asked for a code (INVARIANTS.md I-56).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use pm_link::{
    Channel, DeviceKey, Event, Invite, Link, LinkConfig, Net, Peer, Phase, Policy, Route, Status,
    Why,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, Notify};

use super::borrow::{self, Asked};
use super::keep::{self, Kept};
use super::leave;
use super::lend::{self, Lending, Word};
use super::record;
use super::talk::{LastWord, Talk};
use crate::error::{Error, Result};
use crate::AppState;

/// Something about a link changed: who shows them asks again ([`views`]).
pub(crate) const CHANGED: &str = "linked-changed";

/// How long a change waits to be told.
const LOOK: Duration = Duration::from_secs(1);
/// The same while nobody looks at this device.
const LOOK_RESTING: Duration = Duration::from_secs(5);
/// How long until a link that couldn't begin is tried again.
const AGAIN: Duration = Duration::from_secs(20);
/// A store that opens or closes says so at once ([`Links::look`]). This is for what doesn't.
const LOOK_AGAIN: Duration = Duration::from_secs(30);
/// All goes one way, so that it arrives in order.
const WAY: Channel = Channel::Bulk;
/// How long it takes the two to find each other, where they do.
const COMES_UP: Duration = Duration::from_secs(10);
/// But for what a model is asked and answers ([`lend`]), which waits for nothing else.
const FAST: Channel = Channel::Live;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Stage {
    /// A code is shown, and nobody has used it yet.
    Inviting,
    /// A code was scanned here.
    Joining,
    /// Both show six digits, and the person hasn't said here yet that they are the same.
    Check,
    Linked,
}

/// A link as a page shows it.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct View {
    pub link: String,
    pub stage: Stage,
    /// The code, while it waits.
    pub code: Option<String>,
    /// The code to scan: a row of 0 and 1 for each line of the picture.
    pub picture: Vec<String>,
    /// Unix seconds.
    pub code_ends: Option<u64>,
    /// What the other device calls itself.
    pub name: String,
    pub check_number: Option<String>,
    pub paired_at: Option<String>,
    pub met_at: Option<String>,
    pub phase: Option<Phase>,
    pub route: Option<Route>,
    pub why: Option<Why>,
    /// Whether everything that changed here is known to be there. None while the two aren't connected.
    pub up_to_date: Option<bool>,
    /// What keeps PM itself from going on, in words.
    pub trouble: Option<String>,
    /// The store was linked on another computer.
    pub elsewhere: bool,
    /// The model of the other device that answers here ([`lend`]). None while the two aren't connected.
    pub lends: Option<String>,
}

impl View {
    pub(super) fn new(link: String, stage: Stage) -> View {
        View {
            link,
            stage,
            code: None,
            picture: Vec::new(),
            code_ends: None,
            name: String::new(),
            check_number: None,
            paired_at: None,
            met_at: None,
            phase: None,
            route: None,
            why: None,
            up_to_date: None,
            trouble: None,
            elsewhere: false,
            lends: None,
        }
    }

    fn of(row: &keep::Row) -> View {
        let stage = match row.kept.agreed {
            true => Stage::Linked,
            false => Stage::Check,
        };
        View {
            name: row.name.clone(),
            check_number: Some(row.kept.peer.check_number.clone()),
            paired_at: Some(row.paired_at.clone()),
            met_at: row.met_at.clone(),
            ..View::new(row.link.clone(), stage)
        }
    }
}

enum Do {
    Agreed,
    Relay(bool),
    NewNetwork,
    Rest(bool),
    /// End it, and say so to the other device if it listens.
    End {
        goodbye: bool,
    },
    /// The person removed the device. End it once the other one knows.
    Leave,
    /// A question for the other device's model.
    Ask(Asked),
}

struct Running {
    epoch: u64,
    tell: mpsc::UnboundedSender<Do>,
    view: Arc<Mutex<View>>,
}

impl Running {
    /// It is a code that nobody has used yet.
    fn waits(&self) -> bool {
        let view = self.view.lock().unwrap_or_else(|e| e.into_inner());
        matches!(view.stage, Stage::Inviting | Stage::Joining)
    }
}

#[derive(Default)]
struct Inner {
    links: HashMap<String, Running>,
    /// The page isn't looked at, and the person didn't ask for more.
    resting: bool,
    /// When something last began that should soon connect: a link, a look at PM, another network.
    hopes: Option<Instant>,
}

/// All links of this PM. A part of [`AppState`].
#[derive(Default)]
pub struct Links {
    inner: Mutex<Inner>,
    look: Notify,
}

impl Links {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn tell(&self, link: &str, what: Do) {
        if let Some(running) = self.inner().links.get(link) {
            let _ = running.tell.send(what);
        }
    }

    fn tell_all(&self, what: impl Fn() -> Do) {
        for running in self.inner().links.values() {
            let _ = running.tell.send(what());
        }
    }

    pub(crate) fn allow_relay(&self, on: bool) {
        self.tell_all(|| Do::Relay(on));
    }

    /// The phone has another network than before. Elsewhere that is noticed.
    #[cfg_attr(not(mobile), allow(dead_code))]
    pub(crate) fn new_network(&self) {
        self.inner().hopes = Some(Instant::now());
        self.tell_all(|| Do::NewNetwork);
    }

    /// Nobody looks at the phone. Its links end their connection, and take it up again when somebody does.
    #[cfg_attr(not(mobile), allow(dead_code))]
    pub(crate) fn rest(&self, on: bool) {
        {
            let mut inner = self.inner();
            inner.resting = on;
            inner.hopes = (!on).then(Instant::now);
        }
        self.tell_all(|| Do::Rest(on));
    }

    /// Whether a link that isn't connected may be in a moment, so that it is worth waiting for.
    pub(super) fn may_come_up(&self) -> bool {
        self.inner().hopes.is_some_and(|h| h.elapsed() < COMES_UP)
    }

    /// The model that another device lends this one now.
    pub(super) fn lent(&self) -> Option<String> {
        let inner = self.inner();
        let view = |r: &Running| {
            r.view
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .lends
                .clone()
        };
        let found = inner.links.values().find_map(view);
        found
    }

    /// Hand a question to the device that lends its model. It comes back while there is none.
    pub(super) fn ask(&self, asked: Asked) -> std::result::Result<(), Asked> {
        let inner = self.inner();
        let lends = |r: &&Running| {
            let view = r.view.lock().unwrap_or_else(|e| e.into_inner());
            view.lends.is_some()
        };
        let Some(running) = inner.links.values().find(lends) else {
            return Err(asked);
        };
        running.tell.send(Do::Ask(asked)).map_err(|e| match e.0 {
            Do::Ask(asked) => asked,
            _ => unreachable!("it is what was sent"),
        })
    }

    /// The person saw the same digits on both.
    pub(crate) fn agreed(&self, link: &str) {
        self.tell(link, Do::Agreed);
    }

    /// Look at once whether there is a link to begin or to end.
    pub(crate) fn look(&self) {
        self.look.notify_one();
    }
}

/// The links of the store that is open, and a code that waits.
pub(crate) fn views(state: &AppState) -> Result<Vec<View>> {
    let rows = keep::rows(&*state.conn()?)?;
    let inner = state.links.inner();
    // A device that was removed and doesn't know it yet is nobody's business any more.
    let gone = |link: &String| {
        let row = rows.iter().find(|r| r.link == *link);
        row.is_some_and(|r| r.kept.left_at.is_some())
    };
    let now = |link: &str| {
        let running = inner.links.get(link)?;
        Some(
            running
                .view
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        )
    };
    let mut all: Vec<View> = rows
        .iter()
        .filter(|row| !gone(&row.link))
        .map(|row| {
            let mut view = View::of(row);
            if let Some(now) = now(&row.link) {
                (view.phase, view.route, view.why) = (now.phase, now.route, now.why);
                (view.up_to_date, view.trouble) = (now.up_to_date, now.trouble);
                (view.elsewhere, view.lends) = (now.elsewhere, now.lends);
            }
            view
        })
        .collect();
    let waiting = inner
        .links
        .keys()
        .filter(|l| !rows.iter().any(|r| r.link == **l));
    all.extend(waiting.filter_map(|link| now(link)));
    Ok(all)
}

/// Show a code. A code that waited before is no longer good.
pub(crate) async fn invite(app: &AppHandle) -> Result<()> {
    let (epoch, policy) = with(app, None, policy)?;
    drop_waiting(app);
    let net = Net::default();
    // The relay that is nearest to this computer is the one where the two meet.
    let (_, relay, _) = pm_link::checkup(&net).await.map_err(words)?;
    let config = LinkConfig {
        device: DeviceKey::generate(),
        policy,
        net,
    };
    let (link, invite, events) = Link::invite(config.clone(), relay).await.map_err(words)?;
    let id = keep::id_of(invite.link);
    let mut view = View::new(id, Stage::Inviting);
    let code = invite.to_string();
    view.picture = picture(&code)?;
    view.code = Some(code);
    view.code_ends = Some(invite.ends);
    begin(app, epoch, view, config.device, Some((link, events)), None);
    Ok(())
}

fn picture(code: &str) -> Result<Vec<String>> {
    let drawn =
        qrcodegen::QrCode::encode_text(code, qrcodegen::QrCodeEcc::Medium).map_err(words)?;
    let dot = |x, y| if drawn.get_module(x, y) { '1' } else { '0' };
    let all = 0..drawn.size();
    Ok(all
        .clone()
        .map(|y| all.clone().map(|x| dot(x, y)).collect())
        .collect())
}

/// Use a code that the other device shows.
pub(crate) async fn join(app: &AppHandle, code: &str) -> Result<()> {
    let invite: Invite = code.parse().map_err(words)?;
    let (epoch, policy) = with(app, None, policy)?;
    drop_waiting(app);
    let config = LinkConfig {
        device: DeviceKey::generate(),
        policy,
        net: Net::default(),
    };
    let id = keep::id_of(invite.link);
    let begun = Link::join(config.clone(), invite).await.map_err(words)?;
    let view = View::new(id, Stage::Joining);
    begin(app, epoch, view, config.device, Some(begun), None);
    Ok(())
}

/// Take back a code, or stop trying one.
pub(crate) fn drop_waiting(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut inner = state.links.inner();
    inner.links.retain(|_, running| {
        let waits = running.waits();
        if waits {
            let _ = running.tell.send(Do::End { goodbye: false });
        }
        !waits
    });
    drop(inner);
    let _ = app.emit(CHANGED, ());
}

/// End a link for good. What came over it stays here. A phone that is removed on the computer gives back what
/// it has from it ([`leave`]), at once or when it is next online; a computer that is removed on the phone
/// keeps what it has.
pub(crate) fn remove(app: &AppHandle, link: &str) -> Result<()> {
    let state = app.state::<AppState>();
    let agreed = with(app, None, keep::rows)?
        .1
        .iter()
        .any(|r| r.link == link && r.kept.agreed);
    if agreed && cfg!(not(mobile)) {
        with(app, None, |conn| keep::leave(conn, link))?;
        state.links.tell(link, Do::Leave);
        let _ = app.emit(CHANGED, ());
        return Ok(());
    }
    state.links.tell(link, Do::End { goodbye: true });
    let forgotten = state.conn().and_then(|conn| keep::forget(&conn, link));
    state.links.inner().links.remove(link);
    let _ = app.emit(CHANGED, ());
    forgotten?;
    crate::secrets::delete_link_key(link)
}

/// Keep a task for each link of the open store, and none for another one's.
pub(crate) fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            look(&app);
            let links = &app.state::<AppState>().links;
            tokio::select! {
                () = links.look.notified() => {}
                () = tokio::time::sleep(LOOK_AGAIN) => {}
            }
        }
    });
}

/// What happened to the links, and how the network here is ([`record`]).
pub(crate) async fn report(app: &AppHandle) -> Result<String> {
    let checkup = pm_link::checkup(&Net::default()).await;
    let checkup = checkup.map(|(c, _, _)| c).map_err(|e| e.to_string());
    let views = views(&app.state::<AppState>())?;
    let report = |conn: &rusqlite::Connection| record::report(conn, &views, policy(conn)?, checkup);
    Ok(with(app, None, report)?.1)
}

fn look(app: &AppHandle) {
    let state = app.state::<AppState>();
    // What was there before the rows are read: a link that begins meanwhile has no row yet.
    let before: Vec<(String, u64, bool)> = {
        let inner = state.links.inner();
        let all = inner.links.iter();
        all.map(|(link, running)| (link.clone(), running.epoch, running.waits()))
            .collect()
    };
    let found = with(app, None, |conn| {
        if let Err(e) = borrow::keep_up(app, conn) {
            eprintln!("[link] the other device's model can't be asked: {e}");
        }
        keep::rows(conn)
    });
    let (epoch, rows) = match found {
        Ok(found) => found,
        // No store is open.
        Err(_) => (u64::MAX, Vec::new()),
    };
    for (link, its, waits) in before {
        if its != epoch || !(waits || rows.iter().any(|r| r.link == link)) {
            state.links.tell(&link, Do::End { goodbye: false });
            state.links.inner().links.remove(&link);
            if its == epoch && !waits {
                // Its row went with a newer link to the same device.
                let _ = crate::secrets::delete_link_key(&link);
            }
        }
    }
    for row in rows {
        if row.kept.left_at.is_some() {
            let late = with(app, Some(epoch), |conn| {
                keep::waited_enough(conn, &row.kept)
            });
            if matches!(late, Ok((_, true))) {
                state.links.tell(&row.link, Do::End { goodbye: false });
                finish(app, epoch, &row.link);
                continue;
            }
        }
        if state.links.inner().links.contains_key(&row.link) {
            continue;
        }
        let mut view = View::of(&row);
        match keep::key(&row.link) {
            Ok(Some(key)) => begin(app, epoch, view, key, None, Some(row.kept)),
            // Said, and looked at again when the store is next opened.
            no_key => {
                view.elsewhere = no_key.is_ok();
                view.trouble = no_key.err().map(|e| e.to_string());
                let (tell, _) = mpsc::unbounded_channel();
                let view = Arc::new(Mutex::new(view));
                let running = Running { epoch, tell, view };
                state.links.inner().links.insert(row.link, running);
            }
        }
    }
}

/// Take away the last of a link.
fn finish(app: &AppHandle, epoch: u64, link: &str) {
    let done = with(app, Some(epoch), |conn| keep::forget(conn, link))
        .and_then(|_| crate::secrets::delete_link_key(link));
    if let Err(e) = done {
        eprintln!("[link] {e}");
    }
    let state = app.state::<AppState>();
    state.links.inner().links.remove(link);
    let _ = app.emit(CHANGED, ());
}

type Begun = (Link, mpsc::Receiver<Event>);

fn begin(
    app: &AppHandle,
    epoch: u64,
    view: View,
    key: DeviceKey,
    begun: Option<Begun>,
    kept: Option<Kept>,
) {
    let (tell, dos) = mpsc::unbounded_channel();
    let link = view.link.clone();
    let view = Arc::new(Mutex::new(view));
    let state = app.state::<AppState>();
    let mut inner = state.links.inner();
    let task = Task {
        app: app.clone(),
        epoch,
        link: link.clone(),
        key,
        kept,
        view: view.clone(),
        talk: None,
        status: None,
        early: None,
        asked: HashMap::new(),
        number: 0,
        resting: inner.resting,
    };
    inner.hopes = Some(Instant::now());
    inner.links.insert(link, Running { epoch, tell, view });
    drop(inner);
    let _ = app.emit(CHANGED, ());
    tauri::async_runtime::spawn(task.run(begun, dos));
}

/// Do something in the store, if it is still the one of `epoch`.
fn with<T>(
    app: &AppHandle,
    epoch: Option<u64>,
    what: impl FnOnce(&rusqlite::Connection) -> Result<T>,
) -> Result<(u64, T)> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let now = state.store_epoch();
    if epoch.is_some_and(|e| e != now) {
        return Err(Error::Other("another vault was opened".into()));
    }
    Ok((now, what(&conn)?))
}

fn policy(conn: &rusqlite::Connection) -> Result<Policy> {
    Ok(policy_of(crate::db::get_bool(conn, keep::RELAY, false)?))
}

fn policy_of(relay: bool) -> Policy {
    match relay {
        true => Policy::RelayAllowed,
        false => Policy::DirectOnly,
    }
}

fn words(e: impl std::fmt::Display) -> Error {
    Error::Other(e.to_string())
}

struct Task {
    app: AppHandle,
    epoch: u64,
    link: String,
    key: DeviceKey,
    /// The other device, once the two are paired.
    kept: Option<Kept>,
    view: Arc<Mutex<View>>,
    talk: Option<Talk>,
    status: Option<Status>,
    /// The other device's first word, if it came before this one could listen.
    early: Option<Vec<u8>>,
    /// What the other device's model was asked, by its number, and who waits for the answer.
    asked: HashMap<u64, mpsc::UnboundedSender<Word>>,
    number: u64,
    resting: bool,
}

/// Why a task stops.
enum End {
    /// It was told to.
    Told { goodbye: bool },
    /// The other device ended the link.
    Theirs,
    /// The other device knows that it was removed here.
    Left,
    /// The connection can't go on. It is made again.
    Broke,
}

impl Task {
    async fn run(mut self, mut begun: Option<Begun>, mut dos: mpsc::UnboundedReceiver<Do>) {
        loop {
            let (link, events) = match begun.take() {
                Some(begun) => begun,
                None => match self.open().await {
                    Ok(begun) => begun,
                    Err(e) => {
                        self.show(|v| v.trouble = Some(e.to_string()));
                        match self.wait(&mut dos).await {
                            true => continue,
                            false => return,
                        }
                    }
                },
            };
            if self.resting {
                let _ = link.pause().await;
            }
            let end = self.serve(&link, events, &mut dos).await;
            if let End::Told { goodbye: true } = end {
                let _ = link.send(WAY, Talk::goodbye(false).into()).await;
                // A close at once would overtake it.
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            // Closing takes a few seconds. What ended is off the page before that.
            let over = match end {
                End::Told { .. } => true,
                End::Theirs => {
                    self.ended_there();
                    return link.close().await;
                }
                End::Left => {
                    finish(&self.app, self.epoch, &self.link);
                    true
                }
                End::Broke => false,
            };
            link.close().await;
            if over {
                return;
            }
            // A code is good for one connection. Its page says what happened.
            if self.kept.is_none() {
                return;
            }
            (self.talk, self.early, self.status) = (None, None, None);
            self.nothing_lent();
            if !self.wait(&mut dos).await {
                return;
            }
        }
    }

    /// Wait before the next try. False if it was told to end.
    async fn wait(&mut self, dos: &mut mpsc::UnboundedReceiver<Do>) -> bool {
        let until = tokio::time::Instant::now() + AGAIN;
        loop {
            tokio::select! {
                () = tokio::time::sleep_until(until) => return true,
                what = dos.recv() => match what {
                    None | Some(Do::End { .. }) => return false,
                    Some(Do::NewNetwork) => return true,
                    Some(Do::Rest(on)) => {
                        self.resting = on;
                        if !on {
                            return true;
                        }
                    }
                    Some(Do::Agreed) => self.agreed(),
                    Some(Do::Leave) => self.leave(),
                    // Who asked sees that nothing comes.
                    Some(Do::Relay(_) | Do::Ask(_)) => {}
                }
            }
        }
    }

    async fn open(&self) -> Result<Begun> {
        let Some(kept) = &self.kept else {
            return Err(Error::Other("the code was used up".into()));
        };
        let (_, policy) = with(&self.app, Some(self.epoch), policy)?;
        let config = LinkConfig {
            device: self.key.clone(),
            policy,
            net: Net::default(),
        };
        Link::open(config, kept.peer.clone()).await.map_err(words)
    }

    async fn serve(
        &mut self,
        link: &Link,
        mut events: mpsc::Receiver<Event>,
        dos: &mut mpsc::UnboundedReceiver<Do>,
    ) -> End {
        self.show(|v| v.trouble = None);
        let mut next = tokio::time::interval(LOOK);
        next.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let (out, mut words_out) = mpsc::channel(32);
        let mut lending = Lending::new(out);
        loop {
            let done = tokio::select! {
                event = events.recv() => match event {
                    None => return End::Broke,
                    Some(Event::Status(status)) => {
                        if status.phase != Phase::Open {
                            lending.stop();
                        }
                        self.status(link, status).await
                    }
                    Some(Event::Message(FAST, bytes)) => {
                        self.word(link, &mut lending, Word::read(&bytes)).await
                    }
                    Some(Event::Paired(peer)) => self.paired(peer),
                    Some(Event::Message(_, bytes)) => {
                        match Talk::last_word(&bytes) {
                            Some(LastWord::GaveBack) if self.is_leaving() => return End::Left,
                            Some(LastWord::GaveBack) => Ok(()),
                            Some(LastWord::Bye { .. }) if self.is_leaving() => return End::Left,
                            Some(LastWord::Bye { give_back }) => {
                                match self.bye(link, give_back).await {
                                    Ok(()) => return End::Theirs,
                                    e => e,
                                }
                            }
                            None => self.heard(link, bytes.to_vec()).await,
                        }
                    }
                },
                // `lending` holds the other end, so there is always one more.
                Some(word) = words_out.recv() => say(link, &word).await,
                _ = next.tick() => {
                    let told = self.tell(link).await;
                    match told {
                        Ok(()) => self.lend(link, &mut lending).await,
                        e => e,
                    }
                }
                what = dos.recv() => match what {
                    None => return End::Told { goodbye: false },
                    Some(Do::End { goodbye }) => return End::Told { goodbye },
                    Some(Do::Relay(on)) => link.set_policy(policy_of(on)).await.map_err(words),
                    Some(Do::NewNetwork) => {
                        let now = record::around_words();
                        self.write_down(format!("another network: {now}"), false);
                        link.network_changed().await.map_err(words)
                    }
                    Some(Do::Rest(on)) => {
                        self.resting = on;
                        next = tokio::time::interval(if on { LOOK_RESTING } else { LOOK });
                        next.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                        match on {
                            true => link.pause().await,
                            false => link.resume().await,
                        }
                        .map_err(words)
                    }
                    Some(Do::Agreed) => {
                        self.agreed();
                        self.begin_talk(link).await
                    }
                    Some(Do::Leave) => {
                        lending.stop();
                        self.leave();
                        self.say_goodbye(link).await
                    }
                    Some(Do::Ask(asked)) => self.ask(link, asked).await,
                },
            };
            if let Err(e) = done {
                eprintln!("[link] {e}");
                self.show(|v| v.trouble = Some(e.to_string()));
                return End::Broke;
            }
        }
    }

    /// Change what a page sees, and say so.
    fn show(&self, change: impl FnOnce(&mut View)) {
        change(&mut self.view.lock().unwrap_or_else(|e| e.into_inner()));
        let _ = self.app.emit(CHANGED, ());
    }

    async fn status(&mut self, link: &Link, status: Status) -> Result<()> {
        if self.status.map(|s| s.phase) == Some(Phase::Open) && status.phase != Phase::Open {
            self.talk = None;
            self.early = None;
            self.nothing_lent();
            let id = self.link.clone();
            with(&self.app, Some(self.epoch), |conn| keep::met(conn, &id))?;
        }
        let opened = status.phase == Phase::Open && self.talk.is_none();
        let was_open = self.status.map(|s| s.phase) == Some(Phase::Open);
        let asked_for = status.phase == Phase::Paused || status.why == Some(Why::OtherPaused);
        let dropped = was_open && status.phase != Phase::Open && !asked_for;
        self.write_down(record::status_words(&status), dropped);
        self.status = Some(status);
        self.show(|v| {
            (v.phase, v.route, v.why) = (Some(status.phase), status.route, status.why);
            if status.phase != Phase::Open {
                v.up_to_date = None;
            }
        });
        match opened {
            true if self.is_leaving() => self.say_goodbye(link).await,
            true => self.begin_talk(link).await,
            false => Ok(()),
        }
    }

    /// For [`record`]. A link goes on without it.
    fn write_down(&self, what: String, dropped: bool) {
        let now = record::now();
        let written = with(&self.app, Some(self.epoch), |conn| {
            record::add(conn, now, what, dropped)
        });
        if let Err(e) = written {
            eprintln!("[link] {e}");
        }
    }

    fn is_leaving(&self) -> bool {
        self.kept.as_ref().is_some_and(|k| k.left_at.is_some())
    }

    /// The person removed the other device. It is in the store already.
    fn leave(&mut self) {
        (self.talk, self.early) = (None, None);
        if let Some(kept) = &mut self.kept {
            kept.left_at = Some(String::new());
        }
    }

    /// Say that it was removed. It answers once it gave back what it had.
    async fn say_goodbye(&self, link: &Link) -> Result<()> {
        match self.status.map(|s| s.phase) == Some(Phase::Open) {
            true => send(link, vec![Talk::goodbye(true)]).await,
            false => Ok(()),
        }
    }

    /// The other device ended the link. A phone gives back what it has from there, before it says so.
    async fn bye(&mut self, link: &Link, give_back: bool) -> Result<()> {
        if !give_back || cfg!(not(mobile)) {
            return Ok(());
        }
        self.talk = None;
        let (app, epoch, id) = (self.app.clone(), self.epoch, self.link.clone());
        let changed = aside(move || {
            let state = app.state::<AppState>();
            let mut written = false;
            let done = with(&app, Some(epoch), |conn| {
                let name = name_of(conn, &id)?;
                let changed = leave::give_back(conn, &id, &mut |tx| {
                    written = true;
                    write_names(&state, tx)
                })?;
                crate::db::set_setting(conn, keep::ENDED, &name)?;
                Ok(changed)
            });
            if done.is_err() && written {
                state.sync_entity_rules();
            }
            Ok(done?.1)
        })
        .await?;
        super::announce(&self.app, changed);
        send(link, vec![Talk::gave_back()]).await?;
        // A close at once would overtake it.
        tokio::time::sleep(Duration::from_millis(300)).await;
        Ok(())
    }

    fn paired(&mut self, peer: Peer) -> Result<()> {
        let kept = Kept {
            peer,
            agreed: false,
            left_at: None,
            news: Vec::new(),
        };
        keep::save_key(&self.link, &self.key)?;
        let id = self.link.clone();
        with(&self.app, Some(self.epoch), |conn| {
            keep::save(conn, &id, &kept)
        })?;
        self.show(|v| {
            v.stage = Stage::Check;
            v.code = None;
            v.picture = Vec::new();
            v.code_ends = None;
            v.check_number = Some(kept.peer.check_number.clone());
        });
        self.kept = Some(kept);
        Ok(())
    }

    fn agreed(&mut self) {
        let Some(kept) = &mut self.kept else { return };
        kept.agreed = true;
        let (id, kept) = (self.link.clone(), kept.clone());
        let saved = with(&self.app, Some(self.epoch), |conn| {
            keep::save(conn, &id, &kept)
        });
        if let Err(e) = saved {
            eprintln!("[link] {e}");
        }
        self.show(|v| v.stage = Stage::Linked);
    }

    async fn begin_talk(&mut self, link: &Link) -> Result<()> {
        let open = self.status.map(|s| s.phase) == Some(Phase::Open);
        if !open || self.talk.is_some() || !self.kept.as_ref().is_some_and(Kept::is_on) {
            return Ok(());
        }
        let (app, epoch, id) = (self.app.clone(), self.epoch, self.link.clone());
        let (talk, hello) = aside(move || {
            let (_, begun) = with(&app, Some(epoch), |conn| {
                Talk::start(conn, &id, &keep::my_name(conn)?)
            })?;
            Ok(begun)
        })
        .await?;
        self.talk = Some(talk);
        send(link, vec![hello]).await?;
        match self.early.take() {
            Some(word) => self.heard(link, word).await,
            None => Ok(()),
        }
    }

    async fn heard(&mut self, link: &Link, bytes: Vec<u8>) -> Result<()> {
        let Some(mut talk) = self.talk.take() else {
            // It was quicker, or the person agreed there first. It says one word and waits for an answer.
            self.early = Some(bytes);
            return Ok(());
        };
        let (app, epoch) = (self.app.clone(), self.epoch);
        let (talk, heard) = aside(move || {
            let state = app.state::<AppState>();
            let mut written = false;
            let heard = with(&app, Some(epoch), |conn| {
                talk.hear(conn, &bytes, &mut |tx| {
                    written = true;
                    write_names(&state, tx)
                })
            });
            if heard.is_err() && written {
                // The file is ahead of the store, which is as it was.
                state.sync_entity_rules();
            }
            Ok((talk, heard?.1))
        })
        .await?;
        self.talk = Some(talk);
        send(link, heard.answers).await?;
        super::announce(&self.app, heard.changed);
        if heard.joined {
            let _ = self.app.emit(CHANGED, ());
        }
        self.settled();
        Ok(())
    }

    async fn tell(&mut self, link: &Link) -> Result<()> {
        let Some(mut talk) = self.talk.take() else {
            return Ok(());
        };
        let (app, epoch) = (self.app.clone(), self.epoch);
        let (talk, more) = aside(move || {
            let (_, more) = with(&app, Some(epoch), |conn| talk.more(conn))?;
            Ok((talk, more))
        })
        .await?;
        self.talk = Some(talk);
        send(link, more).await?;
        self.settled();
        Ok(())
    }

    /// The phone is told which model of this computer answers it, and when that changes.
    async fn lend(&mut self, link: &Link, lending: &mut Lending) -> Result<()> {
        // Nobody waits any more for what was given up here.
        let gone: Vec<u64> = self
            .asked
            .iter()
            .filter(|(_, back)| back.is_closed())
            .map(|(id, _)| *id)
            .collect();
        for id in gone {
            self.asked.remove(&id);
            say(link, &Word::Drop { id }).await?;
        }
        if !self.talk.as_ref().is_some_and(Talk::may_borrow) {
            return Ok(());
        }
        let (_, model) = with(&self.app, Some(self.epoch), lend::model)?;
        if lending.said.as_ref() == Some(&model) {
            return Ok(());
        }
        lending.said = Some(model.clone());
        say(link, &Word::Lends { model }).await
    }

    /// Something about a model, said by the other device. Before the person agreed to the link there is no
    /// conversation, and nobody is listened to.
    async fn word(&mut self, link: &Link, lending: &mut Lending, word: Word) -> Result<()> {
        if self.is_leaving() {
            return Ok(());
        }
        match word {
            Word::Lends { model }
                if cfg!(mobile) && self.kept.as_ref().is_some_and(Kept::is_on) =>
            {
                let (_, other) = with(&self.app, Some(self.epoch), |conn| {
                    borrow::lent(&self.app, conn, model.as_deref())
                })?;
                if other {
                    crate::llm_gateway::route_changed(&self.app);
                }
                self.show(|v| v.lends = model);
            }
            Word::Ask { id, path, body } if self.talk.as_ref().is_some_and(Talk::may_borrow) => {
                lending.ask(&self.app, id, path, body);
            }
            Word::Drop { id } => lending.forget(id),
            Word::Answer { id, .. } | Word::Piece { id, .. } | Word::End { id, .. } => {
                let over = matches!(word, Word::End { .. });
                let heard = self
                    .asked
                    .get(&id)
                    .is_some_and(|back| back.send(word).is_ok());
                if over || !heard {
                    self.asked.remove(&id);
                }
                if !over && !heard {
                    return say(link, &Word::Drop { id }).await;
                }
            }
            _ => {}
        }
        Ok(())
    }

    async fn ask(&mut self, link: &Link, asked: Asked) -> Result<()> {
        self.number += 1;
        let id = self.number;
        let (path, body) = (asked.path, asked.body);
        let word = Word::Ask { id, path, body };
        if word.bytes().len() > pm_link::MAX_MESSAGE {
            lend::too_long(&asked.back);
            return Ok(());
        }
        self.asked.insert(id, asked.back);
        say(link, &word).await
    }

    /// The connection is gone, and with it every answer that was under way.
    fn nothing_lent(&mut self) {
        self.asked.clear();
        let mut view = self.view.lock().unwrap_or_else(|e| e.into_inner());
        view.lends = None;
    }

    fn settled(&self) {
        let now = self.talk.as_ref().map(Talk::is_settled);
        let before = self
            .view
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .up_to_date;
        if now != before {
            self.show(|v| v.up_to_date = now);
        }
    }

    /// The other device ended it.
    fn ended_there(self) {
        let id = self.link.clone();
        let done = with(&self.app, Some(self.epoch), |conn| {
            // A phone that gave everything back has said so and forgotten the link.
            if keep::rows(conn)?.iter().any(|r| r.link == id) {
                crate::db::set_setting(conn, keep::ENDED, &name_of(conn, &id)?)?;
            }
            keep::forget(conn, &id)
        });
        let done = done.and_then(|_| crate::secrets::delete_link_key(&self.link));
        if let Err(e) = done {
            eprintln!("[link] {e}");
        }
        let state = self.app.state::<AppState>();
        state.links.inner().links.remove(&self.link);
        let _ = self.app.emit(CHANGED, ());
    }
}

fn name_of(conn: &rusqlite::Connection, link: &str) -> Result<String> {
    let row = keep::rows(conn)?.into_iter().find(|r| r.link == link);
    Ok(row.map(|r| r.name).unwrap_or_default())
}

async fn send(link: &Link, all: Vec<Vec<u8>>) -> Result<()> {
    for message in all {
        match link.send(WAY, message.into()).await {
            Ok(()) => {}
            // It dropped in this moment. The next connection begins with what arrived.
            Err(pm_link::LinkError::NotOpen | pm_link::LinkError::Closed) => return Ok(()),
            Err(e) => return Err(words(e)),
        }
    }
    Ok(())
}

async fn say(link: &Link, word: &Word) -> Result<()> {
    match link.send(FAST, word.bytes().into()).await {
        Ok(()) | Err(pm_link::LinkError::NotOpen | pm_link::LinkError::Closed) => Ok(()),
        Err(e) => Err(words(e)),
    }
}

/// Work in the store, away from the threads that carry the connections.
async fn aside<T: Send + 'static>(what: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(what)
        .await
        .map_err(words)?
}

/// The projects' names stand in a file beside the store too, and an open believes the file. So it says what the
/// store will say before the store does, as with every other change of a name.
fn write_names(state: &AppState, tx: &rusqlite::Connection) -> Result<()> {
    let (root, cipher) = state.rules_io()?;
    let rules = crate::entities::rules_from_mirror(tx)?;
    crate::entities::write_rules_file(&root, &cipher, &rules).map(|_| ())
}
