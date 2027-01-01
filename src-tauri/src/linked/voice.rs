// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM knows of the person's voice, on both of their devices (INVARIANTS.md I-48 and I-56), so that the
//! sentences have to be read only once. It is nothing like the rest of what goes over a link: it isn't in the
//! store, and a voice can be imitated from it. So:
//!
//! - It is off until the person turns it on, on each of the two. A device says that it wants it, and one that
//!   hears of no such wish never sends it.
//! - Nothing about a voice is replaced behind the person's back. What both learned since the same sentences is
//!   put together. A device that knows no voice takes the other one's. Sentences that were read anew on the other
//!   device are only offered, and the person says whether to use them here.
//! - Forgetting the voice turns this off on the device where it's done, so that it doesn't come back, and the
//!   other one keeps what it has. A phone that is removed on the computer forgets it.

use std::fmt;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use pm_voiceprint::Profile;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::say::Say;
use crate::error::{Error, Result};
use crate::speech::{catalogue, whose, Speech};
use crate::{db, voice_profile, AppState};

/// Whether this device and the others know the same voice. A row of `settings`.
pub(crate) const SHARES: &str = "link_shares_voice";
/// When those sentences were read on another device that the person doesn't want to use here.
const DECLINED: &str = "link_voice_declined";

/// The voice, as it is kept, and the model whose numbers it has: they mean nothing to another one.
#[derive(Clone, PartialEq, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub(super) struct TheVoice {
    model: String,
    /// As hex.
    profile: String,
}

impl fmt::Debug for TheVoice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TheVoice(…)")
    }
}

impl TheVoice {
    fn of(profile: &Profile) -> Self {
        Self {
            model: catalogue::own_voice().id.clone(),
            profile: hex::encode(&*profile.to_bytes()),
        }
    }

    /// `None` when this PM can't use it.
    fn profile(&self) -> Option<Profile> {
        if self.model != catalogue::own_voice().id {
            return None;
        }
        let bytes = Zeroizing::new(hex::decode(&self.profile).ok()?);
        Profile::from_bytes(&bytes)
    }
}

/// What the two said of it on this connection.
#[derive(Debug, Default)]
pub(super) struct Said {
    /// The last that the other device was told about this one's wish.
    mine: bool,
    /// And the last that it said of its own.
    theirs: bool,
    /// The file that the other device has, by when it was written.
    sent: Option<SystemTime>,
    /// PM couldn't open it, as on a phone that is locked. Not before this again.
    again: Option<Instant>,
}

impl Said {
    pub fn hears(&mut self, on: bool) {
        self.theirs = on;
        if !on {
            self.sent = None;
        }
    }

    /// What this device wants, where the other one doesn't know it yet.
    pub fn wish(&mut self, conn: &Connection) -> Result<Option<Say>> {
        let on = db::get_bool(conn, SHARES, false)?;
        if on == self.mine {
            return Ok(None);
        }
        self.mine = on;
        Ok(Some(Say::SharesVoice { on }))
    }

    /// Whether both want it.
    pub fn is_on(&self) -> bool {
        self.mine && self.theirs
    }

    /// The voice, if it isn't what the other device was last given. Reads the keychain: not with the store
    /// in hand.
    pub fn news(&mut self, data_dir: &Path) -> Option<Say> {
        let now = self.is_on().then(|| voice_profile::stamp(data_dir))?;
        let wait = self.again.is_some_and(|again| Instant::now() < again);
        if now.is_none() || now == self.sent || wait {
            return None;
        }
        let Ok(profile) = voice_profile::load(data_dir) else {
            self.again = Some(Instant::now() + Duration::from_secs(60));
            return None;
        };
        self.sent = now;
        Some(Say::Voice(TheVoice::of(&profile)))
    }
}

/// What to do with a voice from the other device.
#[derive(Debug)]
enum Meeting {
    /// This is what PM knows from now on.
    Keep(Profile),
    /// It was read anew there. The person decides.
    Offer(Profile),
    Nothing,
}

fn meet(mine: Option<Profile>, theirs: Profile, today: u32) -> Meeting {
    let Some(mut mine) = mine else {
        return Meeting::Keep(theirs);
    };
    if mine.join(&theirs, today) {
        return Meeting::Keep(mine);
    }
    match theirs.is_newer(&mine) {
        true => Meeting::Offer(theirs),
        false => Meeting::Nothing,
    }
}

/// Sentences that were read anew on another device, and its name, until the person has decided. Managed state, and
/// in the memory only: the other device says it again on the next connection.
#[derive(Default)]
pub struct Offered(Mutex<Option<(String, Profile)>>);

impl Offered {
    fn get(&self) -> MutexGuard<'_, Option<(String, Profile)>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// From which device.
    pub fn from(&self) -> Option<String> {
        self.get().as_ref().map(|(name, _)| name.clone())
    }
}

/// The other device, which calls itself `name`, gave its voice. Whether a page has something else to show now.
pub(super) fn heard(app: &AppHandle, voice: &TheVoice, name: &str) -> Result<bool> {
    let wanted = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // Forgotten here a moment ago, perhaps, while this was on its way.
        db::get_bool(&conn, SHARES, false)?
    };
    let Some(theirs) = voice.profile().filter(|_| wanted) else {
        return Ok(false);
    };
    let speech = app.state::<Speech>();
    let data_dir = speech.data_dir();
    // One that can't be opened isn't one that isn't there: the person is told of it in Settings.
    let mine = match voice_profile::is_here(data_dir) {
        true => Some(voice_profile::load(data_dir)?),
        false => None,
    };
    let new = mine.is_none();
    match meet(mine, theirs, whose::today()) {
        Meeting::Nothing => Ok(false),
        Meeting::Keep(profile) => {
            if new {
                // Knowing a voice and leaving out all others are two things, and only the person wants the second.
                let only_me = speech.only_me();
                speech
                    .choose_only_me(only_me)
                    .map_err(|e| Error::Other(e.to_string()))?;
                voice_profile::keep(data_dir, &profile)?;
            } else {
                // Something may have been learned here since it was read.
                voice_profile::change(data_dir, |mine| mine.join(&profile, whose::today()))?;
            }
            Ok(true)
        }
        Meeting::Offer(profile) => {
            let declined = {
                let state = app.state::<AppState>();
                let conn = state.conn()?;
                db::get_setting(&conn, DECLINED)?
            };
            if declined == Some(profile.read_at().to_string()) {
                return Ok(false);
            }
            *app.state::<Offered>().get() = Some((name.to_owned(), profile));
            Ok(true)
        }
    }
}

/// Know the offered voice on this device too, or go on with the one there is and don't ask again.
pub(crate) fn decide(app: &AppHandle, take: bool) -> Result<()> {
    let offered = app.state::<Offered>();
    let Some((_, profile)) = offered.get().take() else {
        return Err(Error::Other("There is no other voice to take.".into()));
    };
    if take {
        return voice_profile::keep(app.state::<Speech>().data_dir(), &profile);
    }
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    db::set_setting(&conn, DECLINED, &profile.read_at().to_string())
}

/// Forget the voice on this device, and don't take it from another one again.
pub(crate) fn forget(app: &AppHandle) -> Result<()> {
    let off = {
        let state = app.state::<AppState>();
        let conn = state.conn();
        conn.and_then(|conn| db::set_bool(&conn, SHARES, false))
    };
    app.state::<Offered>().get().take();
    let speech = app.state::<Speech>();
    voice_profile::forget(speech.data_dir())?;
    speech
        .choose_only_me(false)
        .map_err(|e| Error::Other(e.to_string()))?;
    let _ = app.emit(super::run::CHANGED, ());
    off
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use pm_voiceprint::{On, Print, NUMBERS, SENTENCES};

    fn print(way: usize) -> Print {
        let mut numbers = [0.0; NUMBERS];
        numbers[0] = 1.0;
        numbers[1 + way] = 0.25;
        Print::new(numbers).unwrap()
    }

    /// A lesson that began with sentence number `from`.
    pub fn read(from: usize, at: u64) -> Profile {
        Profile::of((from..from + SENTENCES).map(print).collect(), at).unwrap()
    }

    #[test]
    fn a_device_that_knows_no_voice_takes_the_other_ones() {
        assert!(matches!(meet(None, read(0, 5), 100), Meeting::Keep(_)));
        assert!(matches!(
            meet(Some(read(0, 5)), read(0, 5), 100),
            Meeting::Nothing
        ));
    }

    #[test]
    fn what_both_learned_is_put_together() {
        let (mut phone, mut computer) = (read(0, 5), read(0, 5));
        assert!(phone.learn(&print(50), 5.0, 100, On::Phone));
        assert!(computer.learn(&print(60), 5.0, 100, On::Computer));
        let Meeting::Keep(both) = meet(Some(phone), computer.clone(), 100) else {
            panic!("there was something new");
        };
        assert_eq!(both.learned(), 2);
        // And what goes back to the computer ends it: neither has anything new for the other after that.
        let Meeting::Keep(there) = meet(Some(computer), both.clone(), 100) else {
            panic!("there was something new");
        };
        assert!(matches!(meet(Some(both), there, 100), Meeting::Nothing));
    }

    #[test]
    fn sentences_that_were_read_anew_are_only_offered() {
        let (old, new) = (read(0, 5), read(20, 9));
        assert!(matches!(
            meet(Some(old.clone()), new.clone(), 100),
            Meeting::Offer(_)
        ));
        assert!(matches!(meet(Some(new), old, 100), Meeting::Nothing));
    }

    #[test]
    fn it_arrives_as_it_was_and_nobody_reads_it_in_a_log() {
        let voice = TheVoice::of(&read(0, 5));
        let says = serde_json::to_string(&Say::Voice(voice.clone())).unwrap();
        let Say::Voice(there) = serde_json::from_str(&says).unwrap() else {
            panic!("{says}");
        };
        assert!(there.profile().unwrap().is_same_lesson(&read(0, 5)));
        assert!(!format!("{:?}", Say::Voice(voice)).contains(&there.profile[20..40]));

        let mut other = there.clone();
        other.model = "another".into();
        assert!(other.profile().is_none(), "numbers of another model");
    }

    #[test]
    fn nothing_goes_out_before_both_want_it() {
        crate::secrets::pretend_keychain();
        let home = tempfile::tempdir().unwrap();
        let key = "ab".repeat(32);
        let conn = db::open(&home.path().join("pm.sqlite"), &key).unwrap();
        voice_profile::keep(home.path(), &read(0, 5)).unwrap();
        let mut said = Said::default();
        said.hears(true);
        assert!(said.wish(&conn).unwrap().is_none(), "off at first");
        assert!(said.news(home.path()).is_none());

        db::set_bool(&conn, SHARES, true).unwrap();
        assert!(matches!(
            said.wish(&conn).unwrap(),
            Some(Say::SharesVoice { on: true })
        ));
        assert!(said.wish(&conn).unwrap().is_none(), "said once");
        assert!(matches!(said.news(home.path()), Some(Say::Voice(_))));
        assert!(said.news(home.path()).is_none(), "and sent once");

        said.hears(false);
        assert!(said.news(home.path()).is_none());
        said.hears(true);
        assert!(said.news(home.path()).is_some());
    }
}
