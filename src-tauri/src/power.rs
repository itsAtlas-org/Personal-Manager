// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The On battery policy (#432): when a laptop running a local model is on battery and the charge
//! has fallen to the level the user chose, PM may send new requests to the cloud instead. This
//! module is the pure half — the reading types, the settings parsers and the latch that turns a
//! stream of raw readings into the one settled state routing acts on. No I/O: the machine is read in
//! [`crate::power_source`], and the latch is fed by the watcher in [`crate::local_ai`]. The precedent
//! for the shape is [`crate::local_slot::HealthState::observe`] — a reducer with an injected
//! `Instant`, so every timing rule below is a unit test rather than an argument.
//!
//! The rules the latch keeps:
//!
//! * **Unknown never routes to cloud.** A machine PM cannot read — a container, a desktop with an
//!   odd supply, a read that hung — folds into `Mains`. Sending someone's chats off the machine and
//!   billing their key needs positive evidence of a battery, never the absence of evidence of mains.
//! * **Two guards, both needed.** A level guard (to cloud at the threshold or below; back to local
//!   on battery only at threshold + [`RETURN_GAP`]) stops a charge hovering on the line from
//!   flapping, and a time guard ([`SETTLE`]) stops unplugging to carry the laptop to another room
//!   from moving anything. Someone who chose [`ANY_CHARGE`] ("as soon as it is unplugged") has no
//!   level to guard and picks the wait themselves ([`WAIT_KEY`], five seconds unless they say).
//! * **An answer lasts until the plug is back.** "Switch now" and "Stay here" ([`Hold`]) settle at
//!   once and end with the first reading of mains.
//! * **AC clears the level band.** Plugging in returns PM to local after the settle time whatever
//!   the charge reads. A laptop held at a charge limit can sit below the threshold for its whole
//!   life on mains, and the band must not strand it on paid cloud.
//! * **A verdict PM stopped watching is not trusted.** A gap of more than [`MAX_SAMPLE_GAP`] between
//!   samples (a suspended laptop, a wedged read) drops the latch to `Mains`, and the next sample has
//!   to settle again before anything goes to the cloud. The gap is measured on both clocks, because
//!   `Instant` stands still while Linux and macOS are suspended — see [`PowerTracker::observe_wall`].
//! * **Consent is per role.** The one-time question names the roles that would move when it is
//!   asked, and its answer covers exactly those. A role that becomes movable later is asked about
//!   once, the first time it would move — see [`Consent`].
//!
//! The lock rule: the tracker lives behind a LEAF mutex on [`crate::local_slot::LocalRuntime`].
//! Nothing — not `state.conn()`, not the slot lane, not the secrets cache — is acquired while it is
//! held, which is why [`crate::llm_gateway::resolve`] snapshots it BEFORE taking the DB guard.

use std::time::{Duration, Instant, SystemTime};

use crate::llm_gateway::{CloudProvider, Role, RoleProviders};

/// Settings key: the charge level, in whole percent, at or below which PM moves to the cloud.
/// `"0"` means never. Absent means the level power saving starts at, if it starts by itself
/// ([`crate::power_saving::level_of_models`], which every reader goes through), and else
/// [`DEFAULT_THRESHOLD`] — on, and made safe by the consent ask.
pub const THRESHOLD_KEY: &str = "local_llm_power_threshold";
/// Settings key: which roles the policy may move — `"chat"` | `"background"` | `"both"`, and the
/// assistant after a plus: `"both+assistant"`, `"assistant"`.
pub const SCOPE_KEY: &str = "local_llm_power_roles";
/// Settings key: the roles the user has agreed may go to the cloud on battery — `"chat"` |
/// `"background"` | `"both"`, and the assistant as in [`SCOPE_KEY`]. Absent means not asked yet, and
/// withdrawing deletes the row.
pub const CONSENT_KEY: &str = "local_llm_power_cloud_consent";
/// Settings key: the same consent for the providers a person reaches with their own key, a JSON
/// object keyed by provider, `{"openai":"chat"|"background"|"both"}`. OpenRouter's consent stays in
/// [`CONSENT_KEY`] unchanged (no migration, old values keep their meaning). A yes given for a
/// zero-retention OpenRouter route must not quietly cover a role later moved to a provider that
/// isn't, so a role's yes is recorded against the provider it is on when the yes is given and read
/// against the provider it is on now. Absent means no consent for any direct provider.
pub const DIRECT_CONSENT_KEY: &str = "local_llm_power_cloud_consent_direct";

pub const DEFAULT_THRESHOLD: u8 = 60;
/// The highest stored threshold, so [`return_at`] stays at or below 95 and every offered value
/// round-trips through [`threshold_from`] unchanged.
pub const MAX_THRESHOLD: u8 = 80;
/// The stored level that means "as soon as it is unplugged", whatever the charge. Said to be 100
/// because that is what "at 100% or below" is; an older PM reads it as its own highest level.
pub const ANY_CHARGE: u8 = 100;
/// Settings key: how many whole seconds PM waits after the plug is pulled, with [`ANY_CHARGE`] only.
/// `"0"` is at once. Absent means [`DEFAULT_WAIT`].
pub const WAIT_KEY: &str = "local_llm_power_wait";
/// Long enough to put a plug back that was pulled by mistake.
pub const DEFAULT_WAIT: u8 = 5;
/// The longest wait: past this the settle of a charge level says the same thing.
pub const MAX_WAIT: u8 = 60;
/// How long the way back takes with [`ANY_CHARGE`]: a plug that is only touched moves nothing.
pub const QUICK_RETURN: Duration = Duration::from_secs(5);
/// How often PM looks at the plug with [`ANY_CHARGE`]. Only the plug: see
/// [`crate::power_source::plugged`].
pub const QUICK_LOOK: Duration = Duration::from_secs(2);
/// How far the charge has to climb back, on battery, before PM returns to local.
pub const RETURN_GAP: u8 = 15;
/// How long a change has to persist before PM acts on it.
pub const SETTLE: Duration = Duration::from_secs(60);
/// How often the watcher reads the machine.
pub const POLL: Duration = Duration::from_secs(30);
/// Three polls. A longer gap means the latch has not been watched and is no longer trusted.
pub const MAX_SAMPLE_GAP: Duration = Duration::from_secs(90);
/// How long one blocking read may take before the watcher treats it as Unknown.
pub const READ_TIMEOUT: Duration = Duration::from_secs(5);

/// Where the machine is drawing power from, as the OS reports it — before any settling.
///
/// Also stored: a speed measurement keeps the ones it was taken on (`local_bench::PowerTrace`), so a
/// renamed variant would make every kept measurement unreadable.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerSource {
    Ac,
    Battery,
    #[default]
    Unknown,
}

/// One reading of the machine. Default is Unknown: an unreadable machine can never read as "on
/// battery". There is deliberately no `Option<bool>` on_ac — `!on_ac.unwrap_or(false)` is the bug
/// this shape prevents.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PowerReading {
    pub source: PowerSource,
    /// The system battery's charge, 0..=100. `None` when there is no battery or it won't say.
    pub percent: Option<u8>,
    /// A system battery exists. `false` is a desktop, which PM treats as always plugged in.
    pub has_battery: bool,
}

/// What PM acts on, after both guards. Unknown folds into `Mains`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerState {
    #[default]
    Mains,
    /// On battery, above the threshold (or the policy is off): nothing moves.
    Battery,
    /// On battery at or below the threshold: the roles in scope may move.
    BatteryLow,
}

/// Which roles the policy may move: any of the three, never none (that is the level "never").
///
/// The assistant is named on its own. It reads all of PM, so "background work" never quietly means
/// it, also while it follows Background's models: see [`crate::list_plan::Inputs::asked`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PowerScope {
    chat: bool,
    background: bool,
    assistant: bool,
}

impl Default for PowerScope {
    fn default() -> Self {
        Self::BOTH
    }
}

impl PowerScope {
    pub const CHAT: Self = Self::of(true, false, false);
    pub const BACKGROUND: Self = Self::of(false, true, false);
    pub const ASSISTANT: Self = Self::of(false, false, true);
    /// Chat and background work: what an unset row means, as it did before the assistant could move.
    pub const BOTH: Self = Self::of(true, true, false);
    #[cfg(test)]
    pub const ALL: Self = Self::of(true, true, true);

    const fn of(chat: bool, background: bool, assistant: bool) -> Self {
        Self {
            chat,
            background,
            assistant,
        }
    }

    /// Reading: absent or unknown is [`Self::BOTH`], the value the section shows pre-selected.
    pub fn from_setting(s: Option<&str>) -> Self {
        s.and_then(Self::parse_strict).unwrap_or_default()
    }

    /// Writing: strict — an unknown value is refused, never silently stored as something else.
    pub fn parse_strict(s: &str) -> Option<Self> {
        match s.trim() {
            "chat" => Some(Self::CHAT),
            "background" => Some(Self::BACKGROUND),
            "both" => Some(Self::BOTH),
            "assistant" => Some(Self::ASSISTANT),
            "chat+assistant" => Some(Self::of(true, false, true)),
            "background+assistant" => Some(Self::of(false, true, true)),
            "both+assistant" => Some(Self::of(true, true, true)),
            _ => None,
        }
    }

    /// `None` when it names nobody.
    fn word(self) -> Option<&'static str> {
        Some(match (self.chat, self.background, self.assistant) {
            (true, false, false) => "chat",
            (false, true, false) => "background",
            (true, true, false) => "both",
            (false, false, true) => "assistant",
            (true, false, true) => "chat+assistant",
            (false, true, true) => "background+assistant",
            (true, true, true) => "both+assistant",
            (false, false, false) => return None,
        })
    }

    pub fn as_setting(self) -> &'static str {
        self.word().unwrap_or("both")
    }

    pub fn covers(self, role: Role) -> bool {
        match role {
            Role::Chat => self.chat,
            Role::Background => self.background,
            Role::Assistant => self.assistant,
        }
    }
}

impl serde::Serialize for PowerScope {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(self.as_setting())
    }
}

/// Which roles the user has said may go to the cloud on battery.
///
/// Per role, not one yes for everything, because the question names the roles that would move at
/// the moment it is asked — and an answer about background work must not quietly authorise chat
/// later, when chat becomes movable (a key added, a role switched to Local, fall back to cloud, the
/// scope widened). Data leaving the machine needs a yes that was about that data. A role outside the
/// consent is asked about once, the first time it would move; in the common case both roles can move
/// from the start and there is only ever the one question.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Consent {
    pub chat: bool,
    pub background: bool,
    pub assistant: bool,
}

impl Consent {
    pub const NONE: Self = Self {
        chat: false,
        background: false,
        assistant: false,
    };
    /// Chat and background work, the yes of before the assistant could move.
    #[cfg(test)]
    pub const BOTH: Self = Self {
        chat: true,
        background: true,
        assistant: false,
    };

    /// Reading: absent or anything unrecognised is no consent at all. Only a yes that was written
    /// down counts.
    pub fn from_setting(s: Option<&str>) -> Self {
        match s.and_then(PowerScope::parse_strict) {
            Some(scope) => Self::NONE.with(scope),
            None => Self::NONE,
        }
    }

    pub fn covers(self, role: Role) -> bool {
        match role {
            Role::Chat => self.chat,
            Role::Background => self.background,
            Role::Assistant => self.assistant,
        }
    }

    /// This consent plus the roles `scope` names. Never removes a role.
    pub fn with(self, scope: PowerScope) -> Self {
        Self {
            chat: self.chat || scope.chat,
            background: self.background || scope.background,
            assistant: self.assistant || scope.assistant,
        }
    }

    /// As stored and as sent to the webview; `None` is no consent.
    pub fn as_scope(self) -> Option<PowerScope> {
        let scope = PowerScope::of(self.chat, self.background, self.assistant);
        scope.word().map(|_| scope)
    }
}

impl serde::Serialize for Consent {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        self.as_scope().serialize(s)
    }
}

/// The providers whose own consent is kept (the ones a role can be pointed at). A small FIXED list
/// so the settings struct keeps its `Copy` derive; a provider PR adds one entry.
const DIRECT_CONSENT_PROVIDERS: [CloudProvider; 3] = [
    CloudProvider::OpenAi,
    CloudProvider::Gemini,
    CloudProvider::Anthropic,
];

/// On-battery consent per direct provider: which roles have said yes while on THAT provider.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DirectConsent([Consent; DIRECT_CONSENT_PROVIDERS.len()]);

impl Default for DirectConsent {
    fn default() -> Self {
        Self::NONE
    }
}

impl DirectConsent {
    pub const NONE: Self = Self([Consent::NONE; DIRECT_CONSENT_PROVIDERS.len()]);

    fn slot(p: CloudProvider) -> Option<usize> {
        DIRECT_CONSENT_PROVIDERS.iter().position(|d| *d == p)
    }

    /// Reading, by ALLOW-LIST: only the providers in the list are looked up, and each scope word goes
    /// through [`Consent::from_setting`], so an unknown provider id, an unknown scope word or broken
    /// JSON covers nothing. A hand edit can only withdraw a yes.
    pub fn from_setting(raw: Option<&str>) -> Self {
        let map: std::collections::HashMap<String, String> = raw
            .and_then(|r| serde_json::from_str(r).ok())
            .unwrap_or_default();
        let mut out = Self::NONE;
        for (i, p) in DIRECT_CONSENT_PROVIDERS.iter().enumerate() {
            out.0[i] = Consent::from_setting(map.get(p.as_str()).map(String::as_str));
        }
        out
    }

    /// What a provider's stored yes covers. Anything outside the list covers nothing.
    pub fn get(&self, p: CloudProvider) -> Consent {
        Self::slot(p).map_or(Consent::NONE, |i| self.0[i])
    }

    /// This consent plus the roles `scope` names, for `p`. Never removes a role.
    pub fn with(mut self, p: CloudProvider, scope: PowerScope) -> Self {
        if let Some(i) = Self::slot(p) {
            self.0[i] = self.0[i].with(scope);
        }
        self
    }

    /// This consent with `p`'s yes taken away: a provider turned off or its key removed forgets the
    /// answer to the battery question that named it, so turning it back on asks again.
    pub fn without(mut self, p: CloudProvider) -> Self {
        if let Some(i) = Self::slot(p) {
            self.0[i] = Consent::NONE;
        }
        self
    }

    /// As stored: a JSON object with an entry for each provider that has a yes, or `None` when there
    /// is none anywhere (the row is then deleted).
    pub fn as_setting(&self) -> Option<String> {
        let map: std::collections::BTreeMap<&str, &str> = DIRECT_CONSENT_PROVIDERS
            .iter()
            .enumerate()
            .filter_map(|(i, p)| self.0[i].as_scope().map(|s| (p.as_str(), s.as_setting())))
            .collect();
        (!map.is_empty()).then(|| serde_json::to_string(&map).unwrap_or_default())
    }
}

/// Whether a role has a yes for the provider it is on NOW: OpenRouter's consent for an OpenRouter
/// role, the provider's own for a direct one. The ONE place the rule lives, shared by the routing
/// context and the status, so the section can never say "asked" about a yes the gateway wouldn't honour.
pub fn consent_for(
    role: Role,
    providers: &RoleProviders,
    openrouter: Consent,
    direct: &DirectConsent,
) -> bool {
    match providers.for_role(role) {
        CloudProvider::OpenRouter => openrouter.covers(role),
        provider => direct.get(provider).covers(role),
    }
}

impl PowerSettings {
    /// The consent the policy would honour for each role, for the provider each is on now. This is
    /// what the status reports as the user's consent.
    pub fn effective_consent(&self) -> Consent {
        let yes = |role| consent_for(role, &self.providers, self.consent, &self.direct_consent);
        Consent {
            chat: yes(Role::Chat),
            background: yes(Role::Background),
            assistant: yes(Role::Assistant),
        }
    }
}

/// A stored threshold. Absent or unparseable is [`DEFAULT_THRESHOLD`]; [`ANY_CHARGE`] is itself;
/// anything else above [`MAX_THRESHOLD`] is clamped to it; `"0"` is "never".
pub fn threshold_from(stored: Option<&str>) -> u8 {
    stored
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|t| clamp_threshold(t.min(255) as u8))
        .unwrap_or(DEFAULT_THRESHOLD)
}

/// A level as it may be stored.
pub fn clamp_threshold(t: u8) -> u8 {
    if t == ANY_CHARGE {
        t
    } else {
        t.min(MAX_THRESHOLD)
    }
}

/// A stored wait, in seconds.
pub fn wait_from(stored: Option<&str>) -> u8 {
    stored
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|t| t.min(u64::from(MAX_WAIT)) as u8)
        .unwrap_or(DEFAULT_WAIT)
}

/// The stored level and wait, for the latch. `None` when the store can't be read.
pub fn stored_level(conn: &rusqlite::Connection) -> Option<(u8, u8)> {
    let read = |key: &str| crate::db::get_setting(conn, key).ok();
    Some((
        crate::power_saving::level_of_models(conn).ok()?,
        wait_from(read(WAIT_KEY)?.as_deref()),
    ))
}

/// The charge at which PM returns to local while still on battery.
pub fn return_at(thr: u8) -> u8 {
    thr.saturating_add(RETURN_GAP)
}

/// The open store's policy settings, read on a borrowed connection (never locks).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PowerSettings {
    pub threshold: u8,
    /// Seconds between the plug and the move, with [`ANY_CHARGE`] only.
    pub wait: u8,
    pub scope: PowerScope,
    /// OpenRouter's consent (the original row).
    pub consent: Consent,
    /// Each direct provider's own consent.
    pub direct_consent: DirectConsent,
    /// The provider each role is on, read with the policy because a role's consent is the one given
    /// for the provider it is on NOW. An unreadable store reads as OpenRouter, which is inert here:
    /// the same read error already made the whole policy [`Self::OFF`].
    pub providers: RoleProviders,
}

impl PowerSettings {
    /// An unreadable policy is NO policy: any read error is this, never the default 60.
    pub const OFF: Self = Self {
        threshold: 0,
        wait: DEFAULT_WAIT,
        scope: PowerScope::BOTH,
        consent: Consent::NONE,
        direct_consent: DirectConsent::NONE,
        providers: RoleProviders::OPENROUTER,
    };

    pub fn read(conn: &rusqlite::Connection) -> Self {
        let read = || -> crate::error::Result<Self> {
            Ok(Self {
                threshold: crate::power_saving::level_of_models(conn)?,
                wait: wait_from(crate::db::get_setting(conn, WAIT_KEY)?.as_deref()),
                scope: PowerScope::from_setting(
                    crate::db::get_setting(conn, SCOPE_KEY)?.as_deref(),
                ),
                consent: Consent::from_setting(
                    crate::db::get_setting(conn, CONSENT_KEY)?.as_deref(),
                ),
                direct_consent: DirectConsent::from_setting(
                    crate::db::get_setting(conn, DIRECT_CONSENT_KEY)?.as_deref(),
                ),
                providers: RoleProviders::read(conn)?,
            })
        };
        read().unwrap_or(Self::OFF)
    }
}

/// Where one reading points, given the state PM is in now. The level band only exists on battery:
/// any non-battery reading (AC, and Unknown) targets `Mains`, and that is what clears the band.
pub fn settle_target(current: PowerState, r: &PowerReading, thr: u8) -> PowerState {
    // Ac AND Unknown: Unknown never spends money.
    if r.source != PowerSource::Battery {
        return PowerState::Mains;
    }
    // Unplugged is all this level asks, so the charge isn't looked at.
    if thr == ANY_CHARGE {
        return PowerState::BatteryLow;
    }
    // Cloud only on positive evidence: a battery that won't say its charge is never "low".
    let Some(p) = r.percent else {
        return PowerState::Battery;
    };
    if thr == 0 {
        return PowerState::Battery;
    }
    let low = if current == PowerState::BatteryLow {
        p < return_at(thr)
    } else {
        p <= thr
    };
    if low {
        PowerState::BatteryLow
    } else {
        PowerState::Battery
    }
}

/// What a reader sees of the latch at one moment.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PowerSnapshot {
    /// The latest raw reading, before settling.
    pub reading: PowerReading,
    /// What PM acts on — `Mains` when the latch is stale.
    pub state: PowerState,
    /// The threshold the latch was computed on. `None` until a store has been read once.
    pub threshold: Option<u8>,
    /// How long until PM moves to the cloud, while it is counting down after the plug was pulled.
    pub moves_in: Option<Duration>,
    pub hold: Option<Hold>,
}

/// What somebody said while on battery, until the plug is back.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Hold {
    /// "Stay here": nothing moves.
    Here,
    /// "Switch now": moved, whatever the charge.
    Cloud,
}

/// What the watcher does next: see [`PowerTracker::next_look`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look {
    /// Read everything after this long.
    Full(Duration),
    /// Look at the plug every so often, and read everything when it changed.
    Plug(Duration),
}

/// The latch. Fed by the watcher, read by routing and the status.
#[derive(Debug, Default)]
pub struct PowerTracker {
    state: PowerState,
    /// The first readable sample has been taken. Before it there is nothing to settle against.
    baselined: bool,
    /// A candidate state and when it was first seen; it latches once it has held for [`SETTLE`].
    pending: Option<(PowerState, Instant)>,
    threshold: Option<u8>,
    /// Seconds between the plug and the move, with [`ANY_CHARGE`]. `None` is [`DEFAULT_WAIT`].
    wait: Option<u8>,
    hold: Option<Hold>,
    last: PowerReading,
    last_sample_at: Option<Instant>,
    /// The wall clock at the last sample, for [`Self::observe_wall`].
    last_wall: Option<SystemTime>,
    /// When the latch left `Mains`. `Some` only while the state is not `Mains`.
    battery_since: Option<Instant>,
}

impl PowerTracker {
    /// Feed one watcher sample. `threshold` `None` means the store was unreadable this tick, so the
    /// last known one is kept. Returns whether the SETTLED state changed — the only ping trigger.
    pub fn observe(&mut self, reading: PowerReading, threshold: Option<u8>, now: Instant) -> bool {
        let mut changed = false;
        // A verdict PM stopped watching is not trusted: drop to Mains and make the next one settle
        // again.
        if self.stale(now) {
            self.pending = None;
            changed |= self.set_state(PowerState::Mains, now);
        }
        self.last_sample_at = Some(now);
        // An Unknown sample says PM couldn't read the machine this time — not that its battery has
        // gone. Keeping what was known stops a single wedged read from turning a laptop into a
        // "desktop" in the section, which would disable the very override someone on battery reaches
        // for while the latch is still settling.
        self.last = if reading.source == PowerSource::Unknown {
            PowerReading {
                has_battery: reading.has_battery || self.last.has_battery,
                ..reading
            }
        } else {
            reading
        };
        // The plug is back: what was said about this time on battery is over.
        if reading.source == PowerSource::Ac {
            self.hold = None;
        }
        if let Some(t) = threshold {
            changed |= self.apply_threshold(t, now);
        }
        // A threshold PM has never known behaves as "never".
        let thr = self.threshold.unwrap_or(0);
        if !self.baselined {
            if reading.source == PowerSource::Unknown {
                return changed;
            }
            // The launch baseline: there is nothing to wait out. A cold boot on battery must not
            // load weights for a minute before the policy engages.
            self.baselined = true;
            self.pending = None;
            changed |= self.set_state(self.target(PowerState::Mains, &reading, thr), now);
            return changed;
        }
        let target = self.target(self.state, &reading, thr);
        if target == self.state {
            self.pending = None;
            return changed;
        }
        let since = match self.pending {
            Some((p, since)) if p == target => since,
            // A new or different candidate restarts the clock.
            _ => now,
        };
        if now.saturating_duration_since(since) >= self.settle(target) {
            self.pending = None;
            changed |= self.set_state(target, now);
        } else {
            self.pending = Some((target, since));
        }
        changed
    }

    /// [`settle_target`], with what somebody said about this time on battery on top. An answer never
    /// outvotes a level of "never", nor a plug that is in.
    fn target(&self, current: PowerState, r: &PowerReading, thr: u8) -> PowerState {
        let target = settle_target(current, r, thr);
        match self.hold {
            _ if target == PowerState::Mains || thr == 0 => target,
            Some(Hold::Here) => PowerState::Battery,
            Some(Hold::Cloud) => PowerState::BatteryLow,
            None => target,
        }
    }

    /// How long a candidate has to last. A charge level keeps its minute; "as soon as it is
    /// unplugged" waits only as long as the person chose.
    fn settle(&self, target: PowerState) -> Duration {
        match (self.threshold, target) {
            (Some(ANY_CHARGE), PowerState::BatteryLow) => {
                Duration::from_secs(u64::from(self.wait.unwrap_or(DEFAULT_WAIT)))
            }
            (Some(ANY_CHARGE), PowerState::Mains) => QUICK_RETURN,
            _ => SETTLE,
        }
    }

    /// How long PM waits after the plug, as stored. Takes effect on what is counting down now.
    pub fn apply_wait(&mut self, wait: u8) {
        self.wait = Some(wait);
    }

    /// "Switch now" or "Stay here", for as long as this computer stays on battery. Nothing on mains,
    /// and nothing while the level is "never". Returns whether the settled state changed.
    pub fn say(&mut self, hold: Hold, now: Instant) -> bool {
        if self.last.source != PowerSource::Battery || self.threshold.unwrap_or(0) == 0 {
            return false;
        }
        self.hold = Some(hold);
        self.pending = None;
        self.set_state(
            match hold {
                Hold::Here => PowerState::Battery,
                Hold::Cloud => PowerState::BatteryLow,
            },
            now,
        )
    }

    /// The time left before PM moves to the cloud, while it counts down after the plug was pulled.
    /// `None` for a charge level: its minute is only there to ride out a wobble.
    pub fn moves_in(&self, now: Instant) -> Option<Duration> {
        let (target, since) = self.pending?;
        (target == PowerState::BatteryLow && self.threshold == Some(ANY_CHARGE)).then(|| {
            self.settle(target)
                .saturating_sub(now.saturating_duration_since(since))
        })
    }

    /// How soon the watcher should look again, and whether a look at the plug alone is enough.
    /// Only "as soon as it is unplugged" on a computer with a battery is watched closely.
    pub fn next_look(&self, now: Instant) -> Look {
        if let (Some((target, since)), Some(ANY_CHARGE)) = (self.pending, self.threshold) {
            let left = self
                .settle(target)
                .saturating_sub(now.saturating_duration_since(since));
            return Look::Full(left.clamp(Duration::from_millis(50), QUICK_LOOK));
        }
        if self.threshold == Some(ANY_CHARGE) && self.last.has_battery {
            return Look::Plug(QUICK_LOOK);
        }
        Look::Full(POLL)
    }

    /// A threshold PM has just learned (the first store read) or the user has just set. Never moves
    /// PM TOWARDS the cloud except on first knowledge; always may move it towards local at once.
    pub fn apply_threshold(&mut self, t: u8, now: Instant) -> bool {
        if self.threshold == Some(t) {
            return false;
        }
        let first = self.threshold.is_none();
        self.threshold = Some(t);
        if !self.baselined {
            return false;
        }
        // The plain entry rule, with no band memory: what this charge means under the new number.
        let entry = self.target(PowerState::Battery, &self.last, t);
        if first {
            self.pending = None;
            let target = if self.state == PowerState::Mains {
                PowerState::Mains
            } else {
                entry
            };
            return self.set_state(target, now);
        }
        if self.state == PowerState::BatteryLow && entry != PowerState::BatteryLow {
            self.pending = None;
            return self.set_state(PowerState::Battery, now);
        }
        false
    }

    /// Feed the wall clock alongside each sample; call it BEFORE [`Self::observe`].
    ///
    /// `Instant` stands still while Linux and macOS are suspended, so to the monotonic clock a laptop
    /// that slept on battery for an hour looks like one that paused for a moment — and the stale rule
    /// would never fire across exactly the gap it was written for. Someone who closes the lid on
    /// battery and opens it plugged in would then keep going to the cloud for the full settle. The
    /// wall clock does see the sleep, so a wall gap past [`MAX_SAMPLE_GAP`] is treated like a
    /// monotonic one: the latch drops to `Mains` and the next reading settles again. A wall clock that
    /// jumps forward (an NTP correction) can only cause a spurious drop to `Mains`, the side that
    /// never spends money; one that jumps backwards is ignored. Returns whether the state changed.
    pub fn observe_wall(&mut self, wall: SystemTime, now: Instant) -> bool {
        let gap = self.last_wall.and_then(|w| wall.duration_since(w).ok());
        self.last_wall = Some(wall);
        if gap.is_some_and(|g| g > MAX_SAMPLE_GAP) {
            self.pending = None;
            return self.set_state(PowerState::Mains, now);
        }
        false
    }

    fn set_state(&mut self, new: PowerState, now: Instant) -> bool {
        if new == self.state {
            return false;
        }
        if new == PowerState::Mains {
            self.battery_since = None;
        } else if self.state == PowerState::Mains {
            self.battery_since = Some(now);
        }
        self.state = new;
        true
    }

    fn stale(&self, now: Instant) -> bool {
        self.last_sample_at
            .is_some_and(|t| now.saturating_duration_since(t) > MAX_SAMPLE_GAP)
    }

    /// Stale by the wall clock: what a read straight after waking sees, before the watcher's next
    /// tick has had the chance to run [`Self::observe_wall`] — `Instant` didn't move during the
    /// suspend, so only this can tell the verdict is from before it.
    fn wall_stale(&self, wall: Option<SystemTime>) -> bool {
        match (self.last_wall, wall) {
            (Some(last), Some(now)) => now.duration_since(last).is_ok_and(|g| g > MAX_SAMPLE_GAP),
            _ => false,
        }
    }

    /// The monotonic-only reading, for the reducer's own tests.
    #[cfg(test)]
    pub fn snapshot(&self, now: Instant) -> PowerSnapshot {
        self.snapshot_at(now, None)
    }

    /// [`Self::snapshot`], also distrusting a verdict the wall clock says is older than
    /// [`MAX_SAMPLE_GAP`]. What routing and the status read; `None` skips the wall check.
    pub fn snapshot_at(&self, now: Instant, wall: Option<SystemTime>) -> PowerSnapshot {
        PowerSnapshot {
            reading: self.last,
            state: if self.stale(now) || self.wall_stale(wall) {
                PowerState::Mains
            } else {
                self.state
            },
            threshold: self.threshold,
            moves_in: self.moves_in(now),
            hold: self.hold,
        }
    }

    /// How long PM has been settled off mains, or `None` on mains or while the latch is stale.
    #[cfg(test)]
    pub fn on_battery_for(&self, now: Instant) -> Option<Duration> {
        self.on_battery_for_at(now, None)
    }

    /// [`Self::on_battery_for`] with the wall-clock check of [`Self::snapshot_at`].
    pub fn on_battery_for_at(&self, now: Instant, wall: Option<SystemTime>) -> Option<Duration> {
        if self.stale(now) || self.wall_stale(wall) {
            return None;
        }
        self.battery_since.map(|s| now.saturating_duration_since(s))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ac(p: u8) -> PowerReading {
        PowerReading {
            source: PowerSource::Ac,
            percent: Some(p),
            has_battery: true,
        }
    }
    fn bat(p: u8) -> PowerReading {
        PowerReading {
            source: PowerSource::Battery,
            percent: Some(p),
            has_battery: true,
        }
    }
    fn bat_none() -> PowerReading {
        PowerReading {
            source: PowerSource::Battery,
            percent: None,
            has_battery: true,
        }
    }
    fn unk() -> PowerReading {
        PowerReading::default()
    }
    fn ac_desktop() -> PowerReading {
        PowerReading {
            source: PowerSource::Ac,
            percent: None,
            has_battery: false,
        }
    }

    /// A tracker with a fixed origin, which also checks T30 on every single call: a `true` return
    /// is exactly a settled-state change, so the ping fires once per change and never per poll.
    struct Rig {
        t: PowerTracker,
        t0: Instant,
        trues: usize,
        changes: usize,
    }

    impl Rig {
        fn new() -> Self {
            Self {
                t: PowerTracker::default(),
                t0: Instant::now(),
                trues: 0,
                changes: 0,
            }
        }
        fn at(&self, s: f64) -> Instant {
            self.t0 + Duration::from_secs_f64(s)
        }
        fn count(&mut self, before: PowerState, returned: bool) -> bool {
            let changed = self.t.state != before;
            assert_eq!(
                returned, changed,
                "T30: a true return must be exactly a settled-state change"
            );
            self.trues += usize::from(returned);
            self.changes += usize::from(changed);
            returned
        }
        fn feed_thr(&mut self, r: PowerReading, thr: Option<u8>, s: f64) -> bool {
            let before = self.t.state;
            let now = self.at(s);
            let returned = self.t.observe(r, thr, now);
            self.count(before, returned)
        }
        fn feed(&mut self, r: PowerReading, s: f64) -> bool {
            self.feed_thr(r, Some(60), s)
        }
        fn apply(&mut self, thr: u8, s: f64) -> bool {
            let before = self.t.state;
            let now = self.at(s);
            let returned = self.t.apply_threshold(thr, now);
            self.count(before, returned)
        }
        fn state(&self, s: f64) -> PowerState {
            self.t.snapshot(self.at(s)).state
        }
        /// Feed `r` every 30 s from `from` to `to` inclusive.
        fn hold(&mut self, r: PowerReading, from: f64, to: f64) {
            let mut s = from;
            while s <= to + 1e-9 {
                self.feed(r, s);
                s += 30.0;
            }
        }
        /// A latch already settled in BatteryLow at `p`, last sampled at 0.
        fn battery_low(p: u8) -> Self {
            let mut rig = Self::new();
            rig.feed(bat(p), 0.0);
            assert_eq!(rig.state(0.0), PowerState::BatteryLow);
            rig
        }
    }

    #[test]
    fn t1_a_fresh_tracker_is_on_mains_and_knows_no_threshold() {
        let rig = Rig::new();
        let snap = rig.t.snapshot(rig.at(0.0));
        assert_eq!(snap.state, PowerState::Mains);
        assert_eq!(snap.threshold, None);
        assert_eq!(rig.t.on_battery_for(rig.at(0.0)), None);
    }

    #[test]
    fn t2_a_launch_on_a_low_battery_latches_at_once() {
        let mut rig = Rig::new();
        assert!(rig.feed(bat(40), 0.0));
        assert_eq!(rig.state(0.0), PowerState::BatteryLow);
        assert_eq!(
            rig.t.on_battery_for(rig.at(10.0)),
            Some(Duration::from_secs(10))
        );
    }

    #[test]
    fn t3_a_launch_on_ac_is_mains() {
        let mut rig = Rig::new();
        assert!(!rig.feed(ac(100), 0.0));
        assert_eq!(rig.state(0.0), PowerState::Mains);
    }

    #[test]
    fn t4_an_unknown_first_sample_is_not_a_baseline() {
        let mut rig = Rig::new();
        rig.feed(unk(), 0.0);
        assert_eq!(rig.state(0.0), PowerState::Mains);
        rig.feed(bat(40), 30.0);
        assert_eq!(
            rig.state(30.0),
            PowerState::BatteryLow,
            "still the first readable sample"
        );
    }

    #[test]
    fn t5_first_knowledge_of_the_threshold_is_a_baseline_too() {
        let mut rig = Rig::new();
        rig.feed_thr(bat(40), None, 0.0);
        assert_eq!(
            rig.state(0.0),
            PowerState::Battery,
            "an unknown threshold never goes low"
        );
        assert!(rig.feed_thr(bat(40), Some(60), 30.0));
        assert_eq!(rig.state(30.0), PowerState::BatteryLow);
    }

    #[test]
    fn t6_unplugging_settles_after_a_minute_and_pings_once() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.feed(bat(50), 30.0);
        assert_eq!(rig.state(30.0), PowerState::Mains);
        rig.feed(bat(50), 60.0);
        assert_eq!(rig.state(60.0), PowerState::Mains);
        rig.feed(bat(50), 90.0);
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
        assert_eq!(rig.trues, 1);
    }

    #[test]
    fn t7_the_settle_time_is_inclusive() {
        let mut a = Rig::new();
        a.feed(ac(100), 0.0);
        a.feed(bat(50), 30.0);
        a.feed(bat(50), 89.999);
        assert_eq!(a.state(89.999), PowerState::Mains);
        let mut b = Rig::new();
        b.feed(ac(100), 0.0);
        b.feed(bat(50), 30.0);
        b.feed(bat(50), 90.0);
        assert_eq!(b.state(90.0), PowerState::BatteryLow);
    }

    #[test]
    fn t8_the_threshold_itself_is_low() {
        let mut rig = Rig::new();
        rig.feed(bat(65), 0.0);
        assert_eq!(rig.state(0.0), PowerState::Battery);
        rig.hold(bat(60), 30.0, 90.0);
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
    }

    #[test]
    fn t9_one_point_above_the_threshold_never_goes_low() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        // Read at +60 itself, not after the whole hold: `snapshot(now)` only uses `now` for
        // staleness, so asking about an earlier moment after later samples reads the LATER state.
        rig.hold(bat(61), 30.0, 60.0);
        assert_eq!(rig.state(60.0), PowerState::Mains, "pending, not latched");
        rig.feed(bat(61), 90.0);
        assert_eq!(rig.state(90.0), PowerState::Battery, "latched at +60");
        assert_eq!(rig.trues, 1);
        rig.hold(bat(61), 120.0, 150.0);
        assert_eq!(rig.state(150.0), PowerState::Battery);
        assert_eq!(rig.trues, 1, "and never BatteryLow");
    }

    #[test]
    fn t10_inside_the_band_it_stays_low() {
        let mut rig = Rig::battery_low(50);
        let mut s = 30.0;
        for p in [61, 70, 74] {
            for _ in 0..7 {
                rig.feed(bat(p), s);
                assert_eq!(rig.state(s), PowerState::BatteryLow, "{p}% at {s}");
                s += 30.0;
            }
        }
    }

    #[test]
    fn t11_the_return_point_is_inclusive() {
        let mut rig = Rig::battery_low(50);
        rig.feed(bat(75), 30.0);
        rig.feed(bat(75), 90.0);
        assert_eq!(rig.state(90.0), PowerState::Battery);

        let mut held = Rig::battery_low(50);
        held.hold(bat(74), 30.0, 300.0);
        assert_eq!(held.state(300.0), PowerState::BatteryLow);
    }

    #[test]
    fn t12_plugging_in_returns_to_local_whatever_the_charge() {
        let mut rig = Rig::battery_low(30);
        rig.feed(ac(30), 30.0);
        rig.feed(ac(30), 60.0);
        assert_eq!(rig.state(60.0), PowerState::BatteryLow);
        rig.feed(ac(30), 89.0);
        assert_eq!(rig.state(89.0), PowerState::BatteryLow);
        rig.feed(ac(30), 90.0);
        assert_eq!(rig.state(90.0), PowerState::Mains);
        assert_eq!(rig.t.on_battery_for(rig.at(90.0)), None);
    }

    #[test]
    fn t13_each_flip_restarts_the_guard() {
        let mut rig = Rig::battery_low(50);
        rig.feed(ac(50), 30.0);
        rig.feed(bat(50), 60.0);
        rig.feed(ac(50), 90.0);
        rig.feed(ac(50), 120.0);
        assert_eq!(rig.state(120.0), PowerState::BatteryLow);
        rig.feed(ac(50), 150.0);
        assert_eq!(rig.state(150.0), PowerState::Mains);
    }

    #[test]
    fn t14_unplugging_to_move_changes_nothing() {
        let mut rig = Rig::new();
        rig.feed(ac(50), 0.0);
        rig.feed(bat(50), 30.0);
        rig.feed(ac(50), 60.0);
        assert_eq!(rig.state(60.0), PowerState::Mains);
        rig.feed(bat(50), 80.0);
        rig.feed(bat(50), 110.0);
        assert_eq!(rig.state(110.0), PowerState::Mains);
        rig.feed(bat(50), 140.0);
        assert_eq!(rig.state(140.0), PowerState::BatteryLow);
    }

    #[test]
    fn t15_ac_clears_the_band() {
        let mut rig = Rig::battery_low(50);
        rig.hold(ac(62), 30.0, 90.0);
        assert_eq!(rig.state(90.0), PowerState::Mains);
        rig.hold(bat(62), 120.0, 180.0);
        assert_eq!(
            rig.state(180.0),
            PowerState::Battery,
            "re-entry is the plain <= T rule, not the band"
        );
    }

    #[test]
    fn t16_threshold_zero_never_goes_low() {
        let mut rig = Rig::new();
        let mut s = 0.0;
        while s <= 600.0 {
            rig.feed_thr(bat(10), Some(0), s);
            assert_eq!(rig.state(s), PowerState::Battery);
            s += 30.0;
        }
        assert!(rig.t.on_battery_for(rig.at(600.0)).is_some());
    }

    #[test]
    fn t17_a_lowered_or_disabled_threshold_returns_to_local_at_once() {
        let mut never = Rig::battery_low(50);
        assert!(never.apply(0, 10.0));
        assert_eq!(never.state(10.0), PowerState::Battery);

        let mut lower = Rig::battery_low(50);
        assert!(lower.apply(45, 10.0));
        assert_eq!(lower.state(10.0), PowerState::Battery);

        let mut higher = Rig::battery_low(50);
        assert!(!higher.apply(55, 10.0));
        assert_eq!(higher.state(10.0), PowerState::BatteryLow);
    }

    #[test]
    fn t18_a_raised_threshold_reaches_the_cloud_only_through_the_settle() {
        let mut rig = Rig::new();
        rig.feed(bat(65), 0.0);
        assert!(!rig.apply(70, 10.0));
        assert_eq!(rig.state(10.0), PowerState::Battery);
        rig.feed_thr(bat(65), Some(70), 40.0);
        assert_eq!(rig.state(40.0), PowerState::Battery);
        rig.feed_thr(bat(65), Some(70), 100.0);
        assert_eq!(rig.state(100.0), PowerState::BatteryLow);
    }

    #[test]
    fn t19_a_battery_that_wont_say_its_charge_is_never_low() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.hold(bat_none(), 30.0, 90.0);
        assert_eq!(rig.state(90.0), PowerState::Battery);

        let mut low = Rig::battery_low(40);
        low.hold(bat_none(), 30.0, 90.0);
        assert_eq!(low.state(90.0), PowerState::Battery);
    }

    #[test]
    fn t20_an_unreadable_store_keeps_the_last_threshold() {
        let mut rig = Rig::new();
        rig.feed(bat(65), 0.0);
        rig.feed_thr(bat(65), None, 30.0);
        assert_eq!(rig.t.snapshot(rig.at(30.0)).threshold, Some(60));
    }

    #[test]
    fn t21_a_clock_that_runs_backwards_latches_nothing() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.feed(bat(50), 10.0);
        rig.feed(bat(50), 5.0);
        assert_eq!(rig.state(5.0), PowerState::Mains);
    }

    #[test]
    fn t22_a_different_candidate_restarts_the_clock() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.feed(bat(61), 30.0);
        rig.feed(bat(59), 60.0);
        rig.feed(bat(59), 90.0);
        assert_eq!(rig.state(90.0), PowerState::Mains, "never Battery here");
        rig.feed(bat(59), 120.0);
        assert_eq!(rig.state(120.0), PowerState::BatteryLow);
    }

    #[test]
    fn t23_a_charge_wobbling_on_ac_never_pings() {
        let mut rig = Rig::new();
        let mut s = 0.0;
        let mut flip = false;
        while s <= 600.0 {
            rig.feed(ac(if flip { 59 } else { 61 }), s);
            flip = !flip;
            s += 30.0;
        }
        assert_eq!(rig.trues, 0);
    }

    #[test]
    fn t24_an_unknown_blip_is_not_an_unplug() {
        let mut blip = Rig::battery_low(50);
        blip.feed(unk(), 30.0);
        blip.feed(bat(50), 60.0);
        assert_eq!(blip.state(60.0), PowerState::BatteryLow);

        let mut gone = Rig::battery_low(50);
        gone.hold(unk(), 30.0, 90.0);
        assert_eq!(gone.state(90.0), PowerState::Mains);
    }

    #[test]
    fn t25_a_long_gap_drops_the_latch_and_the_next_sample_settles_again() {
        let mut rig = Rig::battery_low(50);
        assert!(rig.feed(bat(50), 91.0), "demoted to Mains");
        assert_eq!(rig.state(91.0), PowerState::Mains);
        rig.feed(bat(50), 121.0);
        assert_eq!(rig.state(121.0), PowerState::Mains);
        rig.feed(bat(50), 151.0);
        assert_eq!(rig.state(151.0), PowerState::BatteryLow);
    }

    #[test]
    fn t26_exactly_the_gap_is_not_a_gap() {
        let mut rig = Rig::battery_low(50);
        assert!(!rig.feed(bat(50), 90.0));
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
    }

    #[test]
    fn t27_a_stale_latch_reads_as_mains() {
        let rig = Rig::battery_low(50);
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
        assert_eq!(rig.state(90.001), PowerState::Mains);
        assert_eq!(rig.t.on_battery_for(rig.at(91.0)), None);
    }

    #[test]
    fn t28_a_gap_restarts_a_pending_change() {
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.feed(bat(50), 10.0);
        rig.feed(bat(50), 110.0);
        assert_eq!(rig.state(110.0), PowerState::Mains);
        rig.feed(bat(50), 140.0);
        assert_eq!(
            rig.state(140.0),
            PowerState::Mains,
            "the pending restarted at 110"
        );
        rig.feed(bat(50), 170.0);
        assert_eq!(rig.state(170.0), PowerState::BatteryLow);
    }

    #[test]
    fn t29_a_desktop_is_mains_forever() {
        let mut rig = Rig::new();
        let desktop = PowerReading {
            source: PowerSource::Ac,
            percent: None,
            has_battery: false,
        };
        for i in 0..100 {
            rig.feed(desktop, f64::from(i) * 30.0);
        }
        assert_eq!(rig.state(2970.0), PowerState::Mains);
        assert_eq!(rig.trues, 0);
    }

    #[test]
    fn t32_a_suspend_the_monotonic_clock_never_saw_still_distrusts_the_latch() {
        // Lid closed on battery for an hour; opened plugged in. `Instant` didn't move, so only the
        // wall clock can tell PM the latch is an hour old.
        let mut rig = Rig::battery_low(50);
        let wall = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        assert!(
            !rig.t.observe_wall(wall, rig.at(0.0)),
            "the first call has nothing to compare"
        );
        assert!(!rig
            .t
            .observe_wall(wall + Duration::from_secs(30), rig.at(30.0)));
        assert_eq!(rig.state(30.0), PowerState::BatteryLow);
        // Monotonic: 30 s later. Wall: an hour later.
        assert!(rig
            .t
            .observe_wall(wall + Duration::from_secs(3630), rig.at(60.0)));
        assert_eq!(rig.state(60.0), PowerState::Mains);
        assert_eq!(rig.t.on_battery_for(rig.at(60.0)), None);
        // And the next reading has to settle again before anything goes back to the cloud.
        rig.feed(bat(50), 60.0);
        assert_eq!(rig.state(60.0), PowerState::Mains);
        rig.feed(bat(50), 120.0);
        assert_eq!(rig.state(120.0), PowerState::BatteryLow);
    }

    #[test]
    fn t32b_a_read_straight_after_waking_distrusts_the_latch_before_the_next_tick() {
        // The watcher only sees the suspend at its next tick, up to a poll later; a chat sent in
        // that window must not route on the pre-suspend verdict either.
        let mut rig = Rig::battery_low(50);
        let wall = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        rig.t.observe_wall(wall, rig.at(0.0));
        let woke = Some(wall + Duration::from_secs(3600));
        assert_eq!(
            rig.t.snapshot_at(rig.at(5.0), woke).state,
            PowerState::Mains
        );
        assert_eq!(rig.t.on_battery_for_at(rig.at(5.0), woke), None);
        // Within the gap it is trusted as before.
        let soon = Some(wall + Duration::from_secs(20));
        assert_eq!(
            rig.t.snapshot_at(rig.at(5.0), soon).state,
            PowerState::BatteryLow
        );
    }

    #[test]
    fn t33_a_wall_clock_that_steps_back_or_within_the_gap_changes_nothing() {
        let mut rig = Rig::battery_low(50);
        let wall = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        rig.t.observe_wall(wall, rig.at(0.0));
        assert!(
            !rig.t
                .observe_wall(wall + Duration::from_secs(90), rig.at(30.0)),
            "90 s is not more than 90 s"
        );
        // A clock corrected backwards by an hour: no demotion, and the next tick measures from the
        // corrected time rather than looking like an hour's jump forward.
        let back = wall - Duration::from_secs(3600);
        assert!(!rig.t.observe_wall(back, rig.at(60.0)));
        assert!(!rig
            .t
            .observe_wall(back + Duration::from_secs(30), rig.at(90.0)));
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
    }

    #[test]
    fn t34_an_unknown_sample_does_not_forget_the_machine_has_a_battery() {
        // A wedged read is an Unknown sample. It must not turn a laptop into a desktop in the
        // section — that would disable the override while the latch is still settling.
        let mut rig = Rig::battery_low(50);
        rig.feed(unk(), 30.0);
        let snap = rig.t.snapshot(rig.at(30.0));
        assert_eq!(snap.reading.source, PowerSource::Unknown);
        assert!(snap.reading.has_battery);
        assert_eq!(snap.reading.percent, None, "a stale charge is not quoted");
        // A desktop stays a desktop.
        let mut desk = Rig::new();
        desk.feed(ac_desktop(), 0.0);
        desk.feed(unk(), 30.0);
        assert!(!desk.t.snapshot(desk.at(30.0)).reading.has_battery);
    }

    #[test]
    fn consent_is_per_role_and_only_ever_grows() {
        assert_eq!(Consent::from_setting(None), Consent::NONE);
        assert_eq!(Consent::from_setting(Some("junk")), Consent::NONE);
        assert_eq!(Consent::from_setting(Some("both")), Consent::BOTH);
        let bg = Consent::from_setting(Some("background"));
        assert!(bg.covers(Role::Background) && !bg.covers(Role::Chat));
        assert!(!Consent::BOTH.covers(Role::Assistant), "an older yes");
        assert_eq!(
            Consent::BOTH.with(PowerScope::ASSISTANT).as_scope(),
            Some(PowerScope::ALL)
        );
        assert_eq!(bg.as_scope(), Some(PowerScope::BACKGROUND));
        assert_eq!(bg.with(PowerScope::CHAT), Consent::BOTH);
        assert_eq!(Consent::BOTH.with(PowerScope::CHAT), Consent::BOTH);
        assert_eq!(Consent::NONE.as_scope(), None);
        // The wire shape the TypeScript mirror reads: a scope string, or null.
        assert_eq!(serde_json::to_value(bg).unwrap(), "background");
        assert_eq!(
            serde_json::to_value(Consent::NONE).unwrap(),
            serde_json::Value::Null
        );
    }

    #[test]
    fn t30_true_returns_count_settled_changes() {
        // Every row above runs through `Rig::count`, which asserts this per call. One long mixed
        // sequence here as well, so the tally is checked over transitions in every direction.
        let mut rig = Rig::new();
        rig.feed(ac(100), 0.0);
        rig.hold(bat(70), 30.0, 90.0); // → Battery
        rig.hold(bat(55), 120.0, 180.0); // → BatteryLow
        rig.apply(0, 190.0); // → Battery at once
        rig.hold(ac(55), 210.0, 270.0); // → Mains
        rig.feed(bat(50), 400.0); // a gap, then a pending restart
        assert_eq!(rig.trues, rig.changes);
        assert_eq!(rig.trues, 4);
    }

    #[test]
    fn t31_settle_target_table() {
        use PowerState::*;
        for (current, reading, thr, expected) in [
            (Mains, ac(50), 60, Mains),
            (Mains, unk(), 60, Mains),
            (Battery, bat(60), 60, BatteryLow),
            (BatteryLow, bat(74), 60, BatteryLow),
            (BatteryLow, bat(75), 60, Battery),
            (Mains, bat(10), 0, Battery),
            (Mains, bat_none(), 60, Battery),
            (Mains, bat(100), ANY_CHARGE, BatteryLow),
            (BatteryLow, bat_none(), ANY_CHARGE, BatteryLow),
            (BatteryLow, ac(100), ANY_CHARGE, Mains),
            (Mains, unk(), ANY_CHARGE, Mains),
        ] {
            assert_eq!(
                settle_target(current, &reading, thr),
                expected,
                "({current:?}, {reading:?}, {thr})"
            );
        }
    }

    #[test]
    fn threshold_parses_clamps_and_defaults() {
        assert_eq!(threshold_from(None), 60);
        assert_eq!(threshold_from(Some("0")), 0);
        assert_eq!(threshold_from(Some(" 40 ")), 40);
        assert_eq!(threshold_from(Some("61")), 61);
        assert_eq!(threshold_from(Some("200")), 80);
        assert_eq!(threshold_from(Some("99")), 80);
        assert_eq!(threshold_from(Some("100")), ANY_CHARGE);
        assert_eq!(wait_from(None), 5);
        assert_eq!(wait_from(Some("0")), 0);
        assert_eq!(wait_from(Some("900")), 60);
        assert_eq!(wait_from(Some("x")), 5);
        assert_eq!(threshold_from(Some("x")), 60);
        assert_eq!(threshold_from(Some("-5")), 60);
        assert_eq!(return_at(60), 75);
        assert_eq!(return_at(80), 95);
    }

    #[test]
    fn scope_reads_leniently_and_writes_strictly() {
        assert_eq!(PowerScope::from_setting(None), PowerScope::BOTH);
        assert_eq!(PowerScope::from_setting(Some("junk")), PowerScope::BOTH);
        for s in every_scope() {
            assert_eq!(PowerScope::from_setting(Some(s.as_setting())), s);
            assert_eq!(PowerScope::parse_strict(s.as_setting()), Some(s));
        }
        assert_eq!(PowerScope::parse_strict("junk"), None);

        assert!(PowerScope::BOTH.covers(Role::Chat));
        assert!(PowerScope::BOTH.covers(Role::Background));
        assert!(PowerScope::CHAT.covers(Role::Chat));
        assert!(!PowerScope::CHAT.covers(Role::Background));
        assert!(!PowerScope::BACKGROUND.covers(Role::Chat));
        assert!(PowerScope::BACKGROUND.covers(Role::Background));
        assert!(!PowerScope::BOTH.covers(Role::Assistant));
        assert!(PowerScope::ASSISTANT.covers(Role::Assistant));
        assert_eq!(PowerScope::ALL.as_setting(), "both+assistant");
    }

    fn every_scope() -> Vec<PowerScope> {
        (1..8u8)
            .map(|n| PowerScope::of(n & 1 != 0, n & 2 != 0, n & 4 != 0))
            .collect()
    }

    /// "As soon as it is unplugged": five seconds unless the person chose otherwise, counted out for
    /// the strip, and a plug that goes back in time moves nothing.
    #[test]
    fn unplugged_moves_after_the_chosen_wait_whatever_the_charge() {
        let any = Some(ANY_CHARGE);
        let mut rig = Rig::new();
        rig.feed_thr(ac(100), any, 0.0);
        assert_eq!(rig.t.next_look(rig.at(0.0)), Look::Plug(QUICK_LOOK));
        rig.feed_thr(bat(100), any, 2.0);
        assert_eq!(rig.state(2.0), PowerState::Mains);
        assert_eq!(rig.t.moves_in(rig.at(3.0)), Some(Duration::from_secs(4)));
        assert_eq!(
            rig.t.next_look(rig.at(6.5)),
            Look::Full(Duration::from_millis(500))
        );
        rig.feed_thr(ac(100), any, 4.0);
        assert_eq!(
            rig.t.moves_in(rig.at(4.0)),
            None,
            "a mistake, put back in time"
        );

        rig.feed_thr(bat(100), any, 10.0);
        rig.feed_thr(bat(100), any, 14.9);
        assert_eq!(rig.state(14.9), PowerState::Mains);
        rig.feed_thr(bat(99), any, 15.0);
        assert_eq!(rig.state(15.0), PowerState::BatteryLow);
        assert_eq!(rig.t.moves_in(rig.at(15.0)), None);
        // Back in: five seconds as well, not a minute.
        rig.feed_thr(ac(99), any, 20.0);
        rig.feed_thr(ac(99), any, 25.0);
        assert_eq!(rig.state(25.0), PowerState::Mains);

        // At once.
        rig.t.apply_wait(0);
        rig.feed_thr(bat(99), any, 30.0);
        assert_eq!(rig.state(30.0), PowerState::BatteryLow);
    }

    #[test]
    fn a_charge_level_keeps_its_minute_and_is_never_counted_out() {
        let mut rig = Rig::new();
        rig.t.apply_wait(0);
        rig.feed(ac(50), 0.0);
        rig.feed(bat(50), 30.0);
        assert_eq!(rig.state(30.0), PowerState::Mains);
        assert_eq!(rig.t.moves_in(rig.at(30.0)), None);
        assert_eq!(rig.t.next_look(rig.at(30.0)), Look::Full(POLL));
        rig.feed(bat(50), 60.0);
        rig.feed(bat(50), 90.0);
        assert_eq!(rig.state(90.0), PowerState::BatteryLow);
    }

    #[test]
    fn an_answer_holds_until_the_plug_is_back_and_never_against_never() {
        let any = Some(ANY_CHARGE);
        let mut rig = Rig::new();
        rig.feed_thr(ac(80), any, 0.0);
        assert!(!rig.t.say(Hold::Cloud, rig.at(0.0)), "nothing on mains");
        // Stay here, said during the count.
        rig.feed_thr(bat(80), any, 2.0);
        assert!(rig.t.say(Hold::Here, rig.at(3.0)));
        rig.feed_thr(bat(80), any, 10.0);
        rig.feed_thr(bat(70), any, 60.0);
        assert_eq!(rig.state(60.0), PowerState::Battery);
        // Switch now after all.
        assert!(rig.t.say(Hold::Cloud, rig.at(61.0)));
        assert_eq!(rig.state(61.0), PowerState::BatteryLow);
        // The plug ends it, and the next time counts again.
        rig.feed_thr(ac(70), any, 62.0);
        rig.feed_thr(ac(70), any, 67.0);
        rig.feed_thr(bat(70), any, 70.0);
        assert!(rig.t.moves_in(rig.at(70.0)).is_some());

        // Switch now works above a charge level too, and "never" ends it.
        let mut rig = Rig::new();
        rig.feed(bat(90), 0.0);
        assert!(rig.t.say(Hold::Cloud, rig.at(1.0)));
        rig.feed(bat(90), 30.0);
        assert_eq!(rig.state(30.0), PowerState::BatteryLow);
        rig.apply(0, 31.0);
        assert_eq!(rig.state(31.0), PowerState::Battery);
        assert!(!rig.t.say(Hold::Cloud, rig.at(32.0)));
    }

    /// The wire spelling the TypeScript mirror (`types.ts`) is written against.
    #[test]
    fn the_enums_serialize_as_the_frontend_mirrors_them() {
        let json = |v: serde_json::Value| v.as_str().unwrap().to_string();
        let source = |s: PowerSource| json(serde_json::to_value(s).unwrap());
        assert_eq!(source(PowerSource::Ac), "ac");
        assert_eq!(source(PowerSource::Battery), "battery");
        assert_eq!(source(PowerSource::Unknown), "unknown");
        let state = |s: PowerState| json(serde_json::to_value(s).unwrap());
        assert_eq!(state(PowerState::Mains), "mains");
        assert_eq!(state(PowerState::Battery), "battery");
        assert_eq!(state(PowerState::BatteryLow), "battery_low");
        for scope in every_scope() {
            // The stored spelling and the wire spelling are one spelling.
            assert_eq!(
                json(serde_json::to_value(scope).unwrap()),
                scope.as_setting()
            );
        }
    }

    /// A throwaway encrypted store, mirroring `commands`'s test fixture.
    fn temp_db() -> (tempfile::TempDir, rusqlite::Connection) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.sqlite");
        let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let conn = crate::db::open(&path, key).unwrap();
        (dir, conn)
    }

    #[test]
    fn settings_read_back_and_an_unreadable_store_is_off() {
        let (_dir, conn) = temp_db();
        assert_eq!(
            PowerSettings::read(&conn),
            PowerSettings {
                threshold: 60,
                scope: PowerScope::BOTH,
                consent: Consent::NONE,
                ..PowerSettings::OFF
            }
        );
        crate::db::set_setting(&conn, THRESHOLD_KEY, "40").unwrap();
        crate::db::set_setting(&conn, SCOPE_KEY, "chat").unwrap();
        crate::db::set_setting(&conn, CONSENT_KEY, "background").unwrap();
        assert_eq!(
            PowerSettings::read(&conn),
            PowerSettings {
                threshold: 40,
                scope: PowerScope::CHAT,
                consent: Consent {
                    chat: false,
                    background: true,
                    assistant: false,
                },
                ..PowerSettings::OFF
            }
        );
        // A value PM doesn't recognise is no consent — a bare "true" included.
        crate::db::set_setting(&conn, CONSENT_KEY, "true").unwrap();
        assert_eq!(PowerSettings::read(&conn).consent, Consent::NONE);

        // No settings table at all: an unreadable policy is no policy, never the default 60.
        let bare = rusqlite::Connection::open_in_memory().unwrap();
        assert_eq!(PowerSettings::read(&bare), PowerSettings::OFF);
    }

    /// The consent for a direct provider is read by allow-list: a provider id PM doesn't list, a
    /// scope word it doesn't know and JSON that isn't an object each cover nothing, so a hand edit
    /// can only ever withdraw a yes.
    #[test]
    fn direct_consent_is_read_by_allow_list_and_a_hand_edit_only_withdraws() {
        let oa = CloudProvider::OpenAi;
        assert_eq!(DirectConsent::from_setting(None), DirectConsent::NONE);
        assert_eq!(
            DirectConsent::from_setting(Some(r#"{"openai":"chat"}"#)).get(oa),
            Consent {
                chat: true,
                background: false,
                assistant: false,
            }
        );
        assert_eq!(
            DirectConsent::from_setting(Some(r#"{"openai":"both"}"#)).get(oa),
            Consent::BOTH
        );
        // Gemini and Anthropic keep their own consent too.
        assert_eq!(
            DirectConsent::from_setting(Some(r#"{"gemini":"both"}"#)).get(CloudProvider::Gemini),
            Consent::BOTH
        );
        assert_eq!(
            DirectConsent::from_setting(Some(r#"{"anthropic":"both"}"#))
                .get(CloudProvider::Anthropic),
            Consent::BOTH
        );
        for junk in [
            r#"{"openrouter":"both"}"#,
            r#"{"mythos":"both"}"#,
            r#"{"anthropic":"yes"}"#,
            r#"{"openai":"true"}"#,
            r#"{"openai":1}"#,
            r#"["openai"]"#,
            "both",
            "",
        ] {
            assert_eq!(
                DirectConsent::from_setting(Some(junk)),
                DirectConsent::NONE,
                "{junk}"
            );
        }
        // A provider outside the list never reads a yes, however it is asked.
        let all = DirectConsent::from_setting(Some(r#"{"openai":"both"}"#));
        assert_eq!(all.get(CloudProvider::OpenRouter), Consent::NONE);
        // A yes given for OpenAI does not cover a role moved to Gemini or to Anthropic.
        assert_eq!(all.get(CloudProvider::Gemini), Consent::NONE);
        assert_eq!(all.get(CloudProvider::Anthropic), Consent::NONE);
        // A yes for Anthropic covers Anthropic's roles and not OpenAI's.
        let anthropic = DirectConsent::from_setting(Some(r#"{"anthropic":"chat"}"#));
        assert!(anthropic.get(CloudProvider::Anthropic).chat);
        assert_eq!(anthropic.get(oa), Consent::NONE);
    }

    #[test]
    fn direct_consent_round_trips_and_an_empty_one_deletes_the_row() {
        let oa = CloudProvider::OpenAi;
        assert_eq!(DirectConsent::NONE.as_setting(), None);
        let c = DirectConsent::NONE.with(oa, PowerScope::BACKGROUND);
        assert_eq!(
            c.as_setting().as_deref(),
            Some(r#"{"openai":"background"}"#)
        );
        assert_eq!(DirectConsent::from_setting(c.as_setting().as_deref()), c);
        // It only grows, and it never invents a yes for a provider it doesn't list.
        let both = c.with(oa, PowerScope::CHAT);
        assert_eq!(both.get(oa), Consent::BOTH);
        assert_eq!(
            DirectConsent::NONE.with(CloudProvider::OpenRouter, PowerScope::BOTH),
            DirectConsent::NONE
        );
        // Anthropic's yes is its own entry and round-trips by its word.
        let a = DirectConsent::NONE.with(CloudProvider::Anthropic, PowerScope::BOTH);
        assert_eq!(a.as_setting().as_deref(), Some(r#"{"anthropic":"both"}"#));
        assert_eq!(DirectConsent::from_setting(a.as_setting().as_deref()), a);
        assert_eq!(a.without(CloudProvider::Anthropic).as_setting(), None);
        // Gemini's yes is its own entry, and "none" clears both.
        let two = c.with(CloudProvider::Gemini, PowerScope::CHAT);
        assert_eq!(
            two.as_setting().as_deref(),
            Some(r#"{"gemini":"chat","openai":"background"}"#)
        );
        assert_eq!(
            two.without(oa).get(CloudProvider::Gemini),
            Consent::NONE.with(PowerScope::CHAT)
        );
        assert_eq!(
            two.without(oa).without(CloudProvider::Gemini).as_setting(),
            None
        );
    }

    #[test]
    fn a_stored_direct_provider_is_read_with_the_policy() {
        let (_dir, conn) = temp_db();
        crate::db::set_setting(&conn, DIRECT_CONSENT_KEY, r#"{"openai":"both"}"#).unwrap();
        crate::db::set_setting(&conn, "direct_openai_enabled", "true").unwrap();
        crate::db::set_setting(&conn, "background_cloud_provider", "openai").unwrap();
        let s = PowerSettings::read(&conn);
        assert_eq!(s.direct_consent.get(CloudProvider::OpenAi), Consent::BOTH);
        assert_eq!(s.providers.background, CloudProvider::OpenAi);
        assert_eq!(s.providers.chat, CloudProvider::OpenRouter);
    }
}
