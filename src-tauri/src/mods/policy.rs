// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The ledger's decisions (Mods spec §1.2, §1.3), pure so every refusal is unit-tested: whether this
//! PM serves a package's API range, whether a package is a fresh install, an update or a repair (or
//! refused), the publisher pin, what an update widens, the state a row takes when an install
//! commits, and what a startup check does to a row.

use std::collections::BTreeSet;
use std::fmt;

use serde_json::Value;

use super::disk::PathRefusal;
use super::package::{self, ApiRange, Manifest, Publisher};
use super::store;

/// The mod API this PM serves, `(major, minor)` (spec §1.5, "API versioning"). Separate from PM's
/// own version; its public name is 1.26. An additive change bumps the minor, a breaking one the major.
/// 1.1 added `reduceMotion` to the theme, 1.2 the map (`map.status`, `map.tile`, `ui.openMapData` and
/// `map.changed`), 1.3 the people on it (`people.places`, `people.done`, `ui.openPerson` and
/// `people.changed`), 1.4 the way from somebody's record to their pin (`map.showPlace`), 1.5 the panel on
/// Focus (`focus.panel.set`), 1.6 the person's own pick of repeating events (`ui.pickCalendarEvents` and
/// `calendar.picked`) and a list kept in their Google Calendar (`calendar.sync.*`, `ui.openCalendarSync` and
/// `calendar.syncChanged`), 1.7 the switch for PM's voice input (`voice.input`), 1.8 the one for
/// its meeting recorder (`voice.meetings`), 1.9 spoken words for a mod's own text boxes (`voice.status`,
/// `voice.start`, `voice.stop`, `voice.heard` and `voice.changed`), 1.10 an answer that waits for its mod (`keep`
/// on `ai.complete`, and `ai.kept`), 1.11 having spoken words tidied up (`tidy` on `voice.stop`, and the
/// tidied-up text in `voice.heard`), 1.12 what one mod of Atlas's puts on the map of another
/// (`map.layer.set`, `map.layers` and `map.layersDone`), 1.13 the person's own pick of their flights, trains and
/// stays (`ui.pickBookings` and `bookings.picked`) and of documents (`ui.pickDocuments`, `documents.picked` and
/// `ui.openPickedDocument`), 1.14 who knows whom in the address book (`people.relations`, `ui.openContact` and
/// `people.relationsChanged`), 1.15 a picture the mod drew, saved where the person says (`ui.savePicture`),
/// 1.16 what a mod has already, so that PM's list doesn't offer it again (`have` on `ui.pickBookings`),
/// 1.17 a file of the mod's own data, saved where the person says (`ui.saveFile`),
/// 1.18 how the person walked, slept and trained (`health.read` and `health.changed`), 1.19 a question that only a
/// model on this computer may answer (`only` on `ai.complete`), 1.20 what the person ticks about people
/// (`ui.pickPeople` and `people.picked`), the text of one document they choose (`ui.pickDocumentText` and
/// `document.text`) and a line on Focus that is there for a while only (`from` and `until` on `focus.panel.set`),
/// 1.21 word that what the mod keeps was changed from another device (`storage.changed`), 1.22 the
/// trips that one mod of Atlas's leaves for another (`trips.set` and `trips.read`), 1.23 the things of a
/// mod that PM's assistant may suggest to move or to pause (`assistant.things.set` and `assistant.asked`),
/// 1.24 the moods beside the figures (`moods` in `health.read`'s answer), 1.25 the person's own places
/// (`places.read`, `places.done` and `places.changed`), 1.26 the ones a mod offers for that list (`places.offer`).
pub const MOD_API_VERSION: (u16, u16) = (1, 26);
/// The API that brought `map.showPlace`: a mod built for an older one doesn't know it, so nothing is
/// offered to show in it.
pub const SHOW_PLACE_API: (u16, u16) = (1, 4);
/// The oldest API major still served: the deprecation window's far end. A mod built only for an
/// older major is parked ("needs an update").
pub const MOD_API_OLDEST_MAJOR: u16 = 1;

/// How a package's API range sits against this PM's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiFit {
    /// Built for this major: runs silently.
    Fits,
    /// Built for an older major still inside the window: runs, with "built for an older PM".
    OlderMajor,
    /// Needs a newer API than this PM has: "update PM".
    NeedsNewerPm,
    /// Built for a major outside the window: parked, "needs an update".
    Retired,
}

impl ApiFit {
    pub fn runs(self) -> bool {
        matches!(self, Self::Fits | Self::OlderMajor)
    }
}

/// Where `range` sits against `host`. `min` is what the mod needs, so a `min` past the host is the
/// only "update PM"; `target` is what it was built for, so its major decides the warning and the
/// window.
pub fn api_fit(range: ApiRange, host: (u16, u16), oldest_major: u16) -> ApiFit {
    if range.min > host {
        ApiFit::NeedsNewerPm
    } else if range.target.0 >= host.0 {
        ApiFit::Fits
    } else if range.target.0 >= oldest_major {
        ApiFit::OlderMajor
    } else {
        ApiFit::Retired
    }
}

/// `M.m`, as a stored manifest's `apiVersion` writes it (the verifier checked it at install).
pub fn parse_major_minor(s: &str) -> Option<(u16, u16)> {
    let (a, b) = s.split_once('.')?;
    let part = |p: &str| -> Option<u16> {
        (!p.is_empty() && p.len() <= 4 && p.bytes().all(|c| c.is_ascii_digit()))
            .then(|| p.parse().ok())
            .flatten()
    };
    Some((part(a)?, part(b)?))
}

/// What an installed row pins: its version and package, and its publisher (spec §1.1: the pin is
/// the publisher, not the key).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pinned {
    pub version: String,
    pub package_sha256: Option<String>,
    pub tier: String,
    pub author: String,
    pub source_repo: String,
}

/// Who made a gift, as its `mod_ledger` row keeps it, or who an installed mod is, as its `mods` row
/// has it (v60).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Maker {
    pub mod_id: String,
    pub signed: bool,
    pub tier: String,
    pub author: String,
    pub source_repo: String,
    pub install_id: String,
}

/// Whether the installed mod `current` may edit or delete, as its own, a task or milestone that
/// `maker` made (spec §1.12: a reinstall can edit its own again). Both are the same mod id, and both
/// signed or both not. A signed maker is the publisher its signature vouched for, so any install of
/// it with the same pin made it. An unsigned maker's pin is only what its own manifest claimed, which
/// any file can copy, so its gifts are that install's alone: the same install id, which a fresh
/// install never keeps (§1.1: an unsigned file with the same id is a fresh install, its grants and
/// secrets reset).
pub fn made_it(maker: &Maker, current: &Maker) -> bool {
    if maker.mod_id != current.mod_id || maker.signed != current.signed {
        return false;
    }
    if maker.signed {
        maker.tier == current.tier
            && maker.author == current.author
            && maker.source_repo == current.source_repo
    } else {
        maker.install_id == current.install_id
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallKind {
    Fresh,
    /// A newer version: a new version folder, the old one running until the row commits.
    Update,
    /// Exactly the pinned version and `.pmmod` again, to replace missing or changed files.
    Repair,
}

/// Something an update asks for that the installed version didn't have (spec §1.3, "Updates").
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Widening {
    Permission(String),
    Host(String),
    Secret(String),
    Contribution(String),
}

/// Why the ledger refused a package (or gave up on it part way).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// `ids::check_tier`'s answer.
    Tier(String),
    Path(PathRefusal),
    NeedsNewerPm {
        min: (u16, u16),
    },
    ApiRetired,
    /// Slice 5's index and blacklist checks.
    Catalogue(String),
    /// Another tier, author or source repo than the installed mod's.
    Publisher,
    Downgrade {
        installed: String,
    },
    /// The installed version again, but not the installed file.
    SameVersionDifferentFile,
    /// The installed row can't be read back (a hand-edited store).
    UnreadableRecord,
    /// An update that could pass on what the installed mod wrote down of people or of the person's health
    /// ([`may_pass_on_people`]). No approval makes it right: the person uninstalls the mod, and what it
    /// kept with it, and starts again.
    MayPassOnPeople,
    /// A background update that asks for more; it waits for the user.
    NeedsApproval(Vec<Widening>),
    /// The row changed between the checks and the commit (another install, or a vault switch).
    Changed,
    /// The signed index removed this mod and the row waits for the user's answer about what it
    /// made and stored (I-16): nothing installs onto it until it is uninstalled.
    RemovedPending,
    /// A background install of a mod that isn't installed: unattended work only ever updates or
    /// repairs, so a mod uninstalled while its update downloaded stays uninstalled.
    NothingToUpdate,
    /// An unsigned file while developer mode is off for this device (the install reads the store's
    /// record itself; a page can't say it is on).
    DevModeOff,
    /// An unsigned file whose id is held by an installed mod that didn't come from an unsigned file
    /// (a signed mod, or a test folder): only its own kind of install can replace it.
    OtherInstallHoldsId,
    /// A signed install, or any other install that goes by a package, over an id a loaded test
    /// folder holds: a folder row has no package to pin (its sha256 is NULL), so nothing about it
    /// can be an update or a repair. The developer unloads the folder first.
    TestFolderHoldsId,
    /// A test folder's reload whose manifest now asks for more than the user approved (a permission,
    /// an internet host, a secret slot or a contribution it didn't have): the old one keeps
    /// running, and loading the folder again shows the user the new screen.
    ReloadWidens(Vec<Widening>),
    /// A test folder's reload whose manifest names another mod, author or repository: that is a
    /// different mod (or maker) than the one the user saw, so it is loaded as one.
    ReloadChangedId,
    /// An unsigned file or test folder over an earlier one of the same id from another author or
    /// repository: the install would inherit the first one's stored data. Uninstall it first.
    MakerChanged,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tier(why) => f.write_str(why),
            Self::Path(why) => write!(f, "{why}"),
            Self::NeedsNewerPm { min } => write!(
                f,
                "it needs mod API {}.{}, newer than this PM's {}.{}: update PM to install it",
                min.0, min.1, MOD_API_VERSION.0, MOD_API_VERSION.1
            ),
            Self::ApiRetired => f.write_str(
                "it was built for a mod API this PM no longer serves: it needs an update",
            ),
            Self::Catalogue(why) => f.write_str(why),
            Self::Publisher => f.write_str(
                "it comes from a different publisher than the installed mod with this id",
            ),
            Self::Downgrade { installed } => {
                write!(f, "version {installed} is installed, and this one is older")
            }
            Self::SameVersionDifferentFile => {
                f.write_str("it has the installed version's number but isn't the installed file")
            }
            Self::UnreadableRecord => {
                f.write_str("PM's record of the installed mod can't be read: uninstall it first")
            }
            Self::MayPassOnPeople => f.write_str(
                "the installed mod may have kept what PM told it about people or your health, and \
                 this version could pass that on: uninstall the installed one first, which deletes \
                 what it kept",
            ),
            Self::NeedsApproval(_) => f.write_str("this update asks for more and waits for you"),
            Self::Changed => f.write_str("the installed mods changed while it was installing"),
            Self::RemovedPending => f.write_str(
                "PM's safety list removed the installed mod with this id: uninstall it first",
            ),
            Self::NothingToUpdate => f.write_str("the mod it would update is no longer installed"),
            Self::DevModeOff => f.write_str(
                "developer mode is off on this computer, and an unsigned file installs only while \
                 it is on",
            ),
            Self::OtherInstallHoldsId => f.write_str(
                "a mod with this id is installed that didn't come from an unsigned file: uninstall \
                 it first",
            ),
            Self::TestFolderHoldsId => f.write_str(
                "a test folder with this id is loaded, and a loaded folder has no package to \
                 update: unload it first",
            ),
            Self::ReloadWidens(wider) => write!(
                f,
                "its manifest now asks for more than you approved ({}): load the folder again to \
                 see what it asks",
                wider
                    .iter()
                    .map(Widening::words)
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            Self::MakerChanged => f.write_str(
                "an installed mod with this id names another author or repository, and it would \
                 inherit what that mod stored: uninstall the installed one first",
            ),
            Self::ReloadChangedId => f.write_str(
                "its manifest names another mod, or another author or repository, than the one \
                 that was loaded: load the folder again",
            ),
        }
    }
}

impl Widening {
    /// What the widening is, for a sentence.
    pub fn words(&self) -> String {
        match self {
            Self::Permission(p) => format!("permission {p}"),
            Self::Host(h) => format!("host {h}"),
            Self::Secret(s) => format!("secret {s}"),
            Self::Contribution(c) => format!("contribution {c}"),
        }
    }
}

/// What an installed row looks like to an unsigned file with its id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldBy<'a> {
    pub signed: bool,
    pub installed_from: &'a str,
    pub reason: Option<&'a str>,
    /// Who the row says made it (an unsigned file's own claim).
    pub author: &'a str,
    pub source_repo: &'a str,
}

/// Who a file or folder says made it: the author and repository its manifest names.
pub type Claimed<'a> = (&'a str, &'a str);

/// A reinstall keeps the mod's stored data (I-16), so it may only come from the maker that data
/// belongs to: another author or repository claiming the id would be served the first one's private
/// storage. The developer uninstalls first and chooses what happens to the data. Pure.
fn same_maker(h: &HeldBy<'_>, maker: Claimed<'_>) -> Result<(), Refusal> {
    if (h.author, h.source_repo) == maker {
        Ok(())
    } else {
        Err(Refusal::MakerChanged)
    }
}

/// An unsigned file against the row that holds its id: always a fresh install. With no row it is
/// plain; over a row left by an earlier unsigned file of the same maker it is a fresh install again
/// (the caller mints a new install id and resets the grants and secrets, spec §1.1); over anything
/// else it is refused. There is no version rule: a developer reinstalls the version they are
/// working on. Pure.
pub fn decide_unsigned(
    held: Option<HeldBy<'_>>,
    maker: Claimed<'_>,
) -> Result<InstallKind, Refusal> {
    let Some(h) = held else {
        return Ok(InstallKind::Fresh);
    };
    if h.reason == Some(store::REASON_BLACKLIST_REMOVED) {
        return Err(Refusal::RemovedPending);
    }
    if h.signed || h.installed_from != store::FROM_FILE {
        return Err(Refusal::OtherInstallHoldsId);
    }
    same_maker(&h, maker)?;
    // An earlier unsigned file's row: the install over it is a fresh one.
    Ok(InstallKind::Fresh)
}

/// A test folder against the row that holds its id (module doc of `ledger/folder.rs`): a fresh load
/// when nothing holds the id, and again over an earlier loaded folder of the same id (a developer
/// loads the mod they are working on again: a fresh install id, grants and secrets reset, stored data
/// kept for the session). Anything else is refused, so a folder can't take over a mod another source
/// installed. Pure.
pub fn decide_folder(held: Option<HeldBy<'_>>, maker: Claimed<'_>) -> Result<InstallKind, Refusal> {
    let Some(h) = held else {
        return Ok(InstallKind::Fresh);
    };
    if h.reason == Some(store::REASON_BLACKLIST_REMOVED) {
        return Err(Refusal::RemovedPending);
    }
    if h.signed || h.installed_from != store::FROM_FOLDER {
        return Err(Refusal::OtherInstallHoldsId);
    }
    same_maker(&h, maker)?;
    Ok(InstallKind::Fresh)
}

/// Whether a loaded test folder's files, read again after a change, may replace what is running
/// (pure): the same mod from the same maker (the author and repository the stored row shows, which
/// the user saw on the screen), asking for nothing the user hasn't seen. `old_manifest` is the stored
/// manifest verbatim, `granted` the permissions the user granted.
pub fn decide_reload(
    id: &str,
    author: &str,
    source_repo: &str,
    old_manifest: &str,
    new: &Manifest,
    granted: &BTreeSet<String>,
) -> Result<(), Refusal> {
    if new.id.as_str() != id
        || new.publisher.author != author
        || new.publisher.source_repo != source_repo
    {
        return Err(Refusal::ReloadChangedId);
    }
    let wider = widening(old_manifest, new, granted);
    if wider.is_empty() {
        Ok(())
    } else {
        Err(Refusal::ReloadWidens(wider))
    }
}

/// What the load does to a row about developer mode (pure): `None` leaves it. `allowed` is whether
/// developer mode is on for this device in this vault; `state` and `reason` are the row's after
/// the load's own parks and unparks. A signed row is never touched.
/// - **Off:** an active unsigned row is paused, `dev-mode`. Another owner's stop (the user's, the
///   safety list's, a park) is left as it is: it serves nothing already.
/// - **On:** a row paused `dev-mode` is resumed, and nothing else is: exactly what developer mode
///   being off had stopped. The caller asks the safety list first.
pub fn dev_mode_state(
    signed: bool,
    allowed: bool,
    state: &str,
    reason: Option<&str>,
) -> Option<(&'static str, Option<&'static str>)> {
    if signed {
        return None;
    }
    match (allowed, state, reason) {
        (false, store::STATE_ACTIVE, _) => {
            Some((store::STATE_PAUSED, Some(store::REASON_DEV_MODE)))
        }
        (true, store::STATE_PAUSED, Some(store::REASON_DEV_MODE)) => {
            Some((store::STATE_ACTIVE, None))
        }
        _ => None,
    }
}

/// A package against the row that pins its id: a fresh install (no row), an update (newer), a
/// repair (the pinned version and `.pmmod` again), or refused.
pub fn decide(
    pinned: Option<&Pinned>,
    version: &semver::Version,
    package_sha256: &str,
    publisher: &Publisher,
) -> Result<InstallKind, Refusal> {
    let Some(p) = pinned else {
        return Ok(InstallKind::Fresh);
    };
    // A NULL pin is a loaded test folder (v60: only `folder` rows have no package sha256). It has
    // no package to be repaired from and no release line to be updated along, so no package, signed
    // or not, may install over it, whatever its version and publisher say: an `atlas.*` folder in a
    // development build must not be turned into a "real" Map by the catalogue's.
    if p.package_sha256.is_none() {
        return Err(Refusal::TestFolderHoldsId);
    }
    if p.tier != publisher.tier.as_str()
        || p.author != publisher.author
        || p.source_repo != publisher.source_repo
    {
        return Err(Refusal::Publisher);
    }
    let installed = semver::Version::parse(&p.version).map_err(|_| Refusal::UnreadableRecord)?;
    match version.cmp(&installed) {
        std::cmp::Ordering::Greater => Ok(InstallKind::Update),
        std::cmp::Ordering::Equal if p.package_sha256.as_deref() == Some(package_sha256) => {
            Ok(InstallKind::Repair)
        }
        std::cmp::Ordering::Equal => Err(Refusal::SameVersionDifferentFile),
        std::cmp::Ordering::Less => Err(Refusal::Downgrade {
            installed: p.version.clone(),
        }),
    }
}

/// What `new` asks for that the installed manifest (`old`, as stored verbatim) didn't: a permission
/// it didn't declare and that isn't granted, an internet host, a secret slot (or a slot sent to
/// another host or header), or a contribution. A stored manifest that can't be read counts as
/// having asked for nothing, so everything is new.
pub fn widening(old: &str, new: &Manifest, granted: &BTreeSet<String>) -> Vec<Widening> {
    let old: Value = serde_json::from_str(old).unwrap_or(Value::Null);
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
    let old_permissions: BTreeSet<String> = list(&old["permissions"])
        .iter()
        .filter_map(|p| text(p, "id"))
        .collect();
    let old_hosts: BTreeSet<String> = list(&old["internetHosts"])
        .iter()
        .filter_map(|h| h.as_str().map(str::to_owned))
        .collect();
    let old_secrets: BTreeSet<(String, String, String)> = list(&old["secrets"])
        .iter()
        .filter_map(|s| Some((text(s, "name")?, text(s, "host")?, text(s, "header")?)))
        .collect();
    let contributions = &old["contributions"];
    let old_help: BTreeSet<String> = list(&contributions["help"])
        .iter()
        .filter_map(|h| text(h, "id"))
        .collect();

    let mut out = BTreeSet::new();
    for p in &new.permissions {
        if !old_permissions.contains(&p.id) && !granted.contains(&p.id) {
            out.insert(Widening::Permission(p.id.clone()));
        }
    }
    for h in &new.internet_hosts {
        if !old_hosts.contains(h) {
            out.insert(Widening::Host(h.clone()));
        }
    }
    for s in &new.secrets {
        if !old_secrets.contains(&(s.name.clone(), s.host.clone(), s.header.clone())) {
            out.insert(Widening::Secret(s.name.clone()));
        }
    }
    let c = &new.contributions;
    // Help is widened page by page, below.
    for name in c.names().into_iter().filter(|n| *n != "help") {
        if contributions.get(name).is_none() {
            out.insert(Widening::Contribution(name.to_owned()));
        }
    }
    for h in &c.help {
        if !old_help.contains(&h.id) {
            out.insert(Widening::Contribution(format!("help:{}", h.id)));
        }
    }
    out.into_iter().collect()
}

/// Whether `new`, an update, could pass on what the installed mod wrote down of the people in the address
/// book, where they live or who knows whom, or of the person's own health. A mod's storage outlives its versions, so one that no longer
/// asks for `people.places`, `people.relations` or `health.read` can still read what an earlier one kept, and the manifest check, which sees one version at a time, has nothing
/// against it asking for the internet. So a mod that has had such a permission is held to its short list
/// ([`package::not_beside_people`]) for as long as it stays installed.
///
/// `old` is the installed manifest as stored. `answered`: which of [`package::ABOUT_PEOPLE`] the person
/// has answered about for this install. That row stays when a version stops asking, so going by way of a version that asks
/// for nothing is no way round.
pub fn may_pass_on_people(old: &str, answered: &BTreeSet<&str>, new: &Manifest) -> bool {
    let old: Value = serde_json::from_str(old).unwrap_or(Value::Null);
    let had = |about: &str| {
        old["permissions"]
            .as_array()
            .is_some_and(|p| p.iter().any(|p| p["id"] == about))
    };
    package::ABOUT_PEOPLE.iter().any(|(about, ..)| {
        let beside = package::not_beside_people(
            about,
            new.permissions.iter().map(|p| p.id.as_str()),
            new.contributions.names(),
        );
        beside.is_some() && (answered.contains(about) || had(about))
    })
}

/// The state and reason a row takes when an install commits, from what it was (`None`: a fresh
/// install). A pause is the user's, the blacklist's or dev mode's and outlives an update (slice 5
/// decides a resume); a park for a reason the ledger owns (files, record, API) is what an install
/// fixes; any other park (a closed room) is its owner's to lift.
pub fn state_after_install(current: Option<(&str, Option<&str>)>) -> (String, Option<String>) {
    let active = (store::STATE_ACTIVE.to_owned(), None);
    match current {
        None => active,
        Some((state, reason)) if state == store::STATE_PARKED || state == store::STATE_PAUSED => {
            if state == store::STATE_PARKED && reason.is_some_and(store::is_ledger_reason) {
                active
            } else {
                (state.to_owned(), reason.map(str::to_owned))
            }
        }
        Some(_) => active,
    }
}

/// What a startup check does to a row (`None`: leave it). `problem` is the ledger reason its record
/// or files fail with. Only an active row, or one the ledger itself parked, is parked or unparked:
/// a pause, an install in flight and another owner's park are left as they are.
pub fn startup_state(
    state: &str,
    reason: Option<&str>,
    problem: Option<&'static str>,
) -> Option<(&'static str, Option<&'static str>)> {
    let ours = state == store::STATE_PARKED && reason.is_some_and(store::is_ledger_reason);
    match problem {
        Some(p) if state == store::STATE_ACTIVE || ours => (state != store::STATE_PARKED
            || reason != Some(p))
        .then_some((store::STATE_PARKED, Some(p))),
        None if ours => Some((store::STATE_ACTIVE, None)),
        _ => None,
    }
}

/// Whether a row's mod may be served: active, and consented to (an auto-installed pilot's frame
/// waits for its first-open screen, D17).
pub fn serves(state: &str, consented: bool) -> bool {
    state == store::STATE_ACTIVE && consented
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::ids::Tier;
    use crate::mods::package::{Contributions, HelpEntry, Permission, SecretSlot};

    fn range(min: (u16, u16), target: (u16, u16)) -> ApiRange {
        ApiRange { min, target }
    }

    #[test]
    fn the_api_range_is_judged_by_its_min_and_its_target_major() {
        let host = (2, 3);
        assert_eq!(api_fit(range((2, 0), (2, 3)), host, 1), ApiFit::Fits);
        assert_eq!(api_fit(range((2, 3), (2, 9)), host, 1), ApiFit::Fits);
        assert_eq!(api_fit(range((1, 0), (3, 0)), host, 1), ApiFit::Fits);
        assert_eq!(
            api_fit(range((2, 4), (2, 4)), host, 1),
            ApiFit::NeedsNewerPm
        );
        assert_eq!(
            api_fit(range((3, 0), (3, 0)), host, 1),
            ApiFit::NeedsNewerPm
        );
        assert_eq!(api_fit(range((1, 0), (1, 9)), host, 1), ApiFit::OlderMajor);
        assert_eq!(api_fit(range((1, 0), (1, 9)), host, 2), ApiFit::Retired);
        assert!(ApiFit::Fits.runs() && ApiFit::OlderMajor.runs());
        assert!(!ApiFit::NeedsNewerPm.runs() && !ApiFit::Retired.runs());
        // Today's PM: 1.26 serves 1.0 to 1.26, and refuses 1.27.
        let today =
            |min, target| api_fit(range(min, target), MOD_API_VERSION, MOD_API_OLDEST_MAJOR);
        assert_eq!(today((1, 0), (1, 0)), ApiFit::Fits);
        assert_eq!(today((1, 1), (1, 1)), ApiFit::Fits);
        assert_eq!(today((1, 2), (1, 2)), ApiFit::Fits);
        assert_eq!(today((1, 3), (1, 3)), ApiFit::Fits);
        assert_eq!(today((1, 4), (1, 4)), ApiFit::Fits);
        assert_eq!(today((1, 5), (1, 5)), ApiFit::Fits);
        assert_eq!(today((1, 6), (1, 6)), ApiFit::Fits);
        assert_eq!(today((1, 7), (1, 7)), ApiFit::Fits);
        assert_eq!(today((1, 8), (1, 8)), ApiFit::Fits);
        assert_eq!(today((1, 9), (1, 9)), ApiFit::Fits);
        assert_eq!(today((1, 10), (1, 10)), ApiFit::Fits);
        assert_eq!(today((1, 11), (1, 11)), ApiFit::Fits);
        assert_eq!(today((1, 12), (1, 12)), ApiFit::Fits);
        assert_eq!(today((1, 13), (1, 13)), ApiFit::Fits);
        assert_eq!(today((1, 14), (1, 14)), ApiFit::Fits);
        assert_eq!(today((1, 15), (1, 15)), ApiFit::Fits);
        assert_eq!(today((1, 16), (1, 16)), ApiFit::Fits);
        assert_eq!(today((1, 17), (1, 17)), ApiFit::Fits);
        assert_eq!(today((1, 18), (1, 18)), ApiFit::Fits);
        assert_eq!(today((1, 19), (1, 19)), ApiFit::Fits);
        assert_eq!(today((1, 20), (1, 20)), ApiFit::Fits);
        assert_eq!(today((1, 21), (1, 21)), ApiFit::Fits);
        assert_eq!(today((1, 22), (1, 22)), ApiFit::Fits);
        assert_eq!(today((1, 23), (1, 23)), ApiFit::Fits);
        assert_eq!(today((1, 24), (1, 24)), ApiFit::Fits);
        assert_eq!(today((1, 25), (1, 25)), ApiFit::Fits);
        assert_eq!(today((1, 26), (1, 26)), ApiFit::Fits);
        assert_eq!(today((1, 27), (1, 27)), ApiFit::NeedsNewerPm);
        assert_eq!(today((0, 9), (0, 9)), ApiFit::Retired);
    }

    #[test]
    fn major_minor_parses_only_its_shape() {
        assert_eq!(parse_major_minor("1.0"), Some((1, 0)));
        assert_eq!(parse_major_minor("12.34"), Some((12, 34)));
        for bad in [
            "", "1", "1.", ".1", "1.0.0", "a.b", "-1.0", "99999.0", "1.0 ",
        ] {
            assert_eq!(parse_major_minor(bad), None, "{bad}");
        }
    }

    fn publisher(tier: Tier, author: &str, repo: &str) -> Publisher {
        Publisher {
            tier,
            author: author.into(),
            source_repo: repo.into(),
            commit: "0".repeat(40),
        }
    }

    fn pinned(version: &str, sha: &str) -> Pinned {
        Pinned {
            version: version.into(),
            package_sha256: Some(sha.into()),
            tier: "first".into(),
            author: "Atlas".into(),
            source_repo: "itsAtlas-org/pm-mods".into(),
        }
    }

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    #[test]
    fn a_package_is_fresh_newer_a_repair_or_refused() {
        let atlas = publisher(Tier::First, "Atlas", "itsAtlas-org/pm-mods");
        let p = pinned("1.2.0", "aa");
        assert_eq!(
            decide(None, &v("0.1.0"), "aa", &atlas),
            Ok(InstallKind::Fresh)
        );
        assert_eq!(
            decide(Some(&p), &v("1.3.0"), "bb", &atlas),
            Ok(InstallKind::Update)
        );
        assert_eq!(
            decide(Some(&p), &v("1.2.1-beta.1"), "bb", &atlas),
            Ok(InstallKind::Update)
        );
        assert_eq!(
            decide(Some(&p), &v("1.2.0"), "aa", &atlas),
            Ok(InstallKind::Repair)
        );
        assert_eq!(
            decide(Some(&p), &v("1.2.0"), "bb", &atlas),
            Err(Refusal::SameVersionDifferentFile)
        );
        assert_eq!(
            decide(Some(&p), &v("1.2.0-rc.1"), "aa", &atlas),
            Err(Refusal::Downgrade {
                installed: "1.2.0".into()
            }),
            "a pre-release of the installed version is older"
        );
        assert_eq!(
            decide(Some(&p), &v("1.1.9"), "aa", &atlas),
            Err(Refusal::Downgrade {
                installed: "1.2.0".into()
            })
        );
        let unsigned_pin = Pinned {
            package_sha256: None,
            ..p.clone()
        };
        // A NULL pin is a loaded test folder: never a repair, never an update, whatever the file.
        assert_eq!(
            decide(Some(&unsigned_pin), &v("1.2.0"), "aa", &atlas),
            Err(Refusal::TestFolderHoldsId),
            "no pinned file is never a repair"
        );
        let garbled = Pinned {
            version: "one".into(),
            ..p.clone()
        };
        assert_eq!(
            decide(Some(&garbled), &v("2.0.0"), "aa", &atlas),
            Err(Refusal::UnreadableRecord)
        );
    }

    #[test]
    fn an_update_keeps_its_tier_author_and_source_repo() {
        let p = pinned("1.0.0", "aa");
        for other in [
            publisher(Tier::Second, "Atlas", "itsAtlas-org/pm-mods"),
            publisher(Tier::Third, "Atlas", "itsAtlas-org/pm-mods"),
            publisher(Tier::First, "Someone", "itsAtlas-org/pm-mods"),
            publisher(Tier::First, "Atlas", "someone/pm-mods"),
            publisher(Tier::First, "atlas", "itsAtlas-org/pm-mods"),
        ] {
            assert_eq!(
                decide(Some(&p), &v("9.0.0"), "bb", &other),
                Err(Refusal::Publisher),
                "{other:?}"
            );
            assert_eq!(
                decide(Some(&p), &v("1.0.0"), "aa", &other),
                Err(Refusal::Publisher)
            );
        }
    }

    fn manifest(change: impl FnOnce(&mut Manifest)) -> Manifest {
        let mut m = Manifest {
            id: crate::mods::ids::ModId::parse("atlas.map").unwrap(),
            name: "Map".into(),
            description: String::new(),
            icon: None,
            version: v("1.1.0"),
            api: range((1, 0), (1, 0)),
            publisher: publisher(Tier::First, "Atlas", "itsAtlas-org/pm-mods"),
            authors: Vec::new(),
            permissions: vec![
                Permission {
                    id: "storage".into(),
                    why: String::new(),
                },
                Permission {
                    id: "ui.tab".into(),
                    why: String::new(),
                },
            ],
            internet_hosts: vec!["api.example.com".into()],
            secrets: vec![SecretSlot {
                name: "token".into(),
                host: "api.example.com".into(),
                header: "Authorization".into(),
            }],
            contributions: Contributions {
                nav_tab: Some("Map".into()),
                calendar_overlay: None,
                focus_panel: None,
                assistant_things: None,
                voice_input: false,
                voice_meetings: false,
                help: vec![HelpEntry {
                    id: "map".into(),
                    title: String::new(),
                    body: String::new(),
                }],
            },
            data: Default::default(),
            entry: crate::mods::package::Entry {
                page: "app/index.html".into(),
                workers: vec![],
            },
            requires: vec![],
            answers_suspend: false,
        };
        change(&mut m);
        m
    }

    const OLD: &str = r#"{"permissions":[{"id":"storage","why":"x"},{"id":"ui.tab","why":"y"}],
        "internetHosts":["api.example.com"],
        "secrets":[{"name":"token","host":"api.example.com","header":"Authorization"}],
        "contributions":{"nav.tab":{"label":"Map"},"help":[{"id":"map","title":"t","body":"b"}]}}"#;

    #[test]
    fn an_update_that_asks_for_nothing_new_widens_nothing() {
        let none = BTreeSet::new();
        assert_eq!(widening(OLD, &manifest(|_| {}), &none), vec![]);
        // Dropping things is never a widening.
        let fewer = manifest(|m| {
            m.permissions.pop();
            m.internet_hosts.clear();
            m.secrets.clear();
            m.contributions = Contributions::default();
        });
        assert_eq!(widening(OLD, &fewer, &none), vec![]);
    }

    #[test]
    fn add_one_permission_and_drop_one_widens_by_the_one_added() {
        let m = manifest(|m| {
            m.permissions.remove(0);
            m.permissions.push(Permission {
                id: "documents.meta".into(),
                why: String::new(),
            });
        });
        assert_eq!(
            widening(OLD, &m, &BTreeSet::new()),
            vec![Widening::Permission("documents.meta".into())]
        );
        // Already granted (a first-use grant the user gave the old version): not a widening.
        let granted = BTreeSet::from(["documents.meta".to_owned()]);
        assert_eq!(widening(OLD, &m, &granted), vec![]);
    }

    #[test]
    fn a_new_host_secret_or_contribution_widens() {
        let none = BTreeSet::new();
        let host = manifest(|m| m.internet_hosts.push("evil.example.net".into()));
        assert_eq!(
            widening(OLD, &host, &none),
            vec![Widening::Host("evil.example.net".into())]
        );
        let moved = manifest(|m| m.secrets[0].host = "evil.example.net".into());
        assert_eq!(
            widening(OLD, &moved, &none),
            vec![Widening::Secret("token".into())]
        );
        let header = manifest(|m| m.secrets[0].header = "X-Leak".into());
        assert_eq!(
            widening(OLD, &header, &none),
            vec![Widening::Secret("token".into())]
        );
        let overlay = manifest(|m| m.contributions.calendar_overlay = Some("Due".into()));
        assert_eq!(
            widening(OLD, &overlay, &none),
            vec![Widening::Contribution("calendar.overlay".into())]
        );
        let panel = manifest(|m| m.contributions.focus_panel = Some("Due".into()));
        assert_eq!(
            widening(OLD, &panel, &none),
            vec![Widening::Contribution("focus.panel".into())]
        );
        let things = manifest(|m| m.contributions.assistant_things = Some("Cards".into()));
        assert_eq!(
            widening(OLD, &things, &none),
            vec![Widening::Contribution("assistant.things".into())]
        );
        let voice = manifest(|m| m.contributions.voice_input = true);
        assert_eq!(
            widening(OLD, &voice, &none),
            vec![Widening::Contribution("voice.input".into())]
        );
        let meetings = manifest(|m| m.contributions.voice_meetings = true);
        assert_eq!(
            widening(OLD, &meetings, &none),
            vec![Widening::Contribution("voice.meetings".into())]
        );
        let help = manifest(|m| {
            m.contributions.help.push(HelpEntry {
                id: "more".into(),
                title: String::new(),
                body: String::new(),
            })
        });
        assert_eq!(
            widening(OLD, &help, &none),
            vec![Widening::Contribution("help:more".into())]
        );
        // An unreadable stored manifest asked for nothing, so everything is new.
        assert_eq!(widening("not json", &manifest(|_| {}), &none).len(), 6);
    }

    #[test]
    fn an_install_activates_what_the_ledger_parked_and_keeps_every_other_owners_state() {
        let active = ("active".to_owned(), None);
        assert_eq!(state_after_install(None), active);
        assert_eq!(state_after_install(Some(("active", None))), active);
        assert_eq!(state_after_install(Some(("installing", None))), active);
        for reason in store::LEDGER_REASONS {
            assert_eq!(
                state_after_install(Some(("parked", Some(reason)))),
                active,
                "{reason}"
            );
        }
        assert_eq!(
            state_after_install(Some(("parked", Some("room:calendar")))),
            ("parked".to_owned(), Some("room:calendar".to_owned()))
        );
        assert_eq!(
            state_after_install(Some(("paused", Some("blacklist")))),
            ("paused".to_owned(), Some("blacklist".to_owned()))
        );
    }

    #[test]
    fn a_startup_check_parks_and_unparks_only_what_the_ledger_owns() {
        let missing = Some(store::REASON_FILES_MISSING);
        let changed = Some(store::REASON_FILES_CHANGED);
        assert_eq!(startup_state("active", None, None), None);
        assert_eq!(
            startup_state("active", None, missing),
            Some(("parked", missing))
        );
        assert_eq!(
            startup_state("parked", missing, missing),
            None,
            "already parked for it"
        );
        assert_eq!(
            startup_state("parked", missing, changed),
            Some(("parked", changed))
        );
        assert_eq!(
            startup_state("parked", missing, None),
            Some(("active", None)),
            "the files came back"
        );
        assert_eq!(
            startup_state("parked", Some("room:calendar"), missing),
            None
        );
        assert_eq!(startup_state("parked", Some("room:calendar"), None), None);
        assert_eq!(startup_state("parked", None, None), None);
        assert_eq!(startup_state("paused", Some("blacklist"), missing), None);
        assert_eq!(startup_state("installing", None, missing), None);
    }

    #[test]
    fn only_an_active_consented_mod_is_served() {
        assert!(serves("active", true));
        assert!(!serves("active", false));
        for state in ["parked", "paused", "installing"] {
            assert!(!serves(state, true), "{state}");
        }
    }

    /// A signed maker's gifts are its publisher's, across a reinstall; an unsigned maker's are its
    /// own install's, so a file that copies its id and pin (both read from the file itself) gets no
    /// claim on them.
    #[test]
    fn a_gift_is_its_makers_own_by_pin_when_signed_and_by_install_when_not() {
        let maker = |signed: bool, install: &str| Maker {
            mod_id: "acme.tasks".into(),
            signed,
            tier: if signed { "second" } else { "third" }.into(),
            author: "Acme".into(),
            source_repo: "acme/tasks".into(),
            install_id: install.into(),
        };
        let first = "0123456789abcdef";
        let again = "fedcba9876543210";
        // Signed: the same pin from any install, a reinstall included.
        assert!(made_it(&maker(true, first), &maker(true, first)));
        assert!(made_it(&maker(true, first), &maker(true, again)));
        let changes: [fn(&mut Maker); 5] = [
            |m| m.mod_id = "acme.other".into(),
            |m| m.tier = "first".into(),
            |m| m.author = "Not Acme".into(),
            |m| m.source_repo = "someone/tasks".into(),
            |m| m.signed = false,
        ];
        for change in changes {
            let mut current = maker(true, first);
            change(&mut current);
            assert!(!made_it(&maker(true, first), &current), "{current:?}");
        }
        // Unsigned: only the install that made it, however exactly a later file copies the pin.
        assert!(made_it(&maker(false, first), &maker(false, first)));
        assert!(!made_it(&maker(false, first), &maker(false, again)));
        let mut other_id = maker(false, first);
        other_id.mod_id = "acme.other".into();
        assert!(!made_it(&maker(false, first), &other_id));
        // A signed install never inherits an unsigned one's gifts, even keeping its install id.
        let mut signed = maker(true, first);
        signed.tier = "third".into();
        assert!(!made_it(&maker(false, first), &signed));
    }

    #[test]
    fn an_unsigned_file_is_always_a_fresh_install_and_only_over_its_own_kind_of_row() {
        let held = |signed, installed_from, reason| {
            decide_unsigned(
                Some(HeldBy {
                    signed,
                    installed_from,
                    reason,
                    author: "Ann",
                    source_repo: "ann/tool",
                }),
                ("Ann", "ann/tool"),
            )
        };
        assert_eq!(
            decide_unsigned(None, ("Ann", "ann/tool")),
            Ok(InstallKind::Fresh)
        );
        // Another author or repository claiming the id would inherit what the first one stored.
        for maker in [("Bob", "ann/tool"), ("Ann", "bob/tool"), ("", "")] {
            assert_eq!(
                decide_unsigned(
                    Some(HeldBy {
                        signed: false,
                        installed_from: "file",
                        reason: None,
                        author: "Ann",
                        source_repo: "ann/tool",
                    }),
                    maker
                ),
                Err(Refusal::MakerChanged),
                "{maker:?}"
            );
        }
        // Over an earlier unsigned file install, whatever state it is in, and with any version.
        assert_eq!(held(false, "file", None), Ok(InstallKind::Fresh));
        assert_eq!(held(false, "file", Some("user")), Ok(InstallKind::Fresh));
        assert_eq!(
            held(false, "file", Some("dev-mode")),
            Ok(InstallKind::Fresh)
        );
        // Over a signed mod, a catalogue or folder install: refused, so an id can't be taken over.
        for (signed, from) in [
            (true, "file"),
            (true, "catalogue"),
            (false, "folder"),
            (false, "catalogue"),
        ] {
            assert_eq!(
                held(signed, from, None),
                Err(Refusal::OtherInstallHoldsId),
                "{signed} {from}"
            );
        }
        // A row the safety list removed waits for its uninstall, whoever made it.
        assert_eq!(
            held(false, "file", Some("blacklist-removed")),
            Err(Refusal::RemovedPending)
        );
        assert_eq!(
            held(true, "catalogue", Some("blacklist-removed")),
            Err(Refusal::RemovedPending)
        );
    }

    #[test]
    fn developer_mode_pauses_an_active_unsigned_row_and_resumes_only_what_it_paused() {
        use store::{REASON_DEV_MODE, STATE_ACTIVE, STATE_PARKED, STATE_PAUSED};
        let off_paused = Some((STATE_PAUSED, Some(REASON_DEV_MODE)));
        // Off: an active unsigned row is paused for developer mode.
        assert_eq!(dev_mode_state(false, false, STATE_ACTIVE, None), off_paused);
        // Off: everything else is left (it serves nothing already, and it is another owner's).
        for (state, reason) in [
            (STATE_PAUSED, Some("user")),
            (STATE_PAUSED, Some("blacklist")),
            (STATE_PAUSED, Some("blacklist-removed")),
            (STATE_PAUSED, Some(REASON_DEV_MODE)),
            (STATE_PARKED, Some("files-missing")),
            ("installing", None),
        ] {
            assert_eq!(
                dev_mode_state(false, false, state, reason),
                None,
                "{state} {reason:?}"
            );
        }
        // On: exactly the rows developer mode paused come back; nothing else is resumed.
        assert_eq!(
            dev_mode_state(false, true, STATE_PAUSED, Some(REASON_DEV_MODE)),
            Some((STATE_ACTIVE, None))
        );
        for (state, reason) in [
            (STATE_PAUSED, Some("user")),
            (STATE_PAUSED, Some("blacklist")),
            (STATE_PAUSED, None),
            (STATE_ACTIVE, None),
            (STATE_PARKED, Some("files-missing")),
        ] {
            assert_eq!(
                dev_mode_state(false, true, state, reason),
                None,
                "{state} {reason:?}"
            );
        }
        // A signed row is never touched, in either direction.
        assert_eq!(dev_mode_state(true, false, STATE_ACTIVE, None), None);
        assert_eq!(
            dev_mode_state(true, true, STATE_PAUSED, Some(REASON_DEV_MODE)),
            None
        );
    }

    #[test]
    fn a_loaded_test_folder_has_a_null_pin_and_no_package_ever_installs_over_it() {
        // v60: only a folder row has no package sha256. It is neither an update's base nor a repair's.
        let folder = Pinned {
            package_sha256: None,
            ..pinned("1.2.0", "aa")
        };
        let atlas = publisher(Tier::First, "Atlas", "itsAtlas-org/pm-mods");
        for (version, sha) in [
            ("1.3.0", "bb"),
            ("1.2.0", "aa"),
            ("1.2.0", ""),
            ("1.0.0", "aa"),
        ] {
            assert_eq!(
                decide(Some(&folder), &v(version), sha, &atlas),
                Err(Refusal::TestFolderHoldsId),
                "{version} {sha}"
            );
        }
        // Even another publisher's file gets the same, plainer answer: the id is a folder's.
        let other = publisher(Tier::Third, "Someone", "someone/else");
        assert_eq!(
            decide(Some(&folder), &v("9.0.0"), "aa", &other),
            Err(Refusal::TestFolderHoldsId)
        );
        // A real pin is untouched by the rule.
        assert_eq!(
            decide(Some(&pinned("1.2.0", "aa")), &v("1.3.0"), "bb", &atlas),
            Ok(InstallKind::Update)
        );
    }

    #[test]
    fn a_test_folder_loads_fresh_and_only_over_its_own_kind_of_row() {
        let held = |signed, installed_from, reason| {
            decide_folder(
                Some(HeldBy {
                    signed,
                    installed_from,
                    reason,
                    author: "Ann",
                    source_repo: "ann/tool",
                }),
                ("Ann", "ann/tool"),
            )
        };
        assert_eq!(
            decide_folder(None, ("Ann", "ann/tool")),
            Ok(InstallKind::Fresh)
        );
        for maker in [("Bob", "ann/tool"), ("Ann", "bob/tool")] {
            assert_eq!(
                decide_folder(
                    Some(HeldBy {
                        signed: false,
                        installed_from: "folder",
                        reason: None,
                        author: "Ann",
                        source_repo: "ann/tool",
                    }),
                    maker
                ),
                Err(Refusal::MakerChanged),
                "{maker:?}"
            );
        }
        // Over an earlier loaded folder, in any state: a fresh load again.
        for reason in [None, Some("user"), Some("frozen"), Some("blacklist")] {
            assert_eq!(held(false, "folder", reason), Ok(InstallKind::Fresh));
        }
        // Never over a mod another source installed, signed or not.
        for (signed, from) in [
            (true, "catalogue"),
            (true, "file"),
            (false, "file"),
            (false, "catalogue"),
        ] {
            assert_eq!(
                held(signed, from, None),
                Err(Refusal::OtherInstallHoldsId),
                "{signed} {from}"
            );
        }
        assert_eq!(
            held(false, "folder", Some("blacklist-removed")),
            Err(Refusal::RemovedPending)
        );
    }

    #[test]
    fn a_reload_replaces_only_the_same_mod_asking_for_nothing_new() {
        let same = manifest(|_| {});
        let reload = |id: &str, m: &Manifest| {
            decide_reload(
                id,
                "Atlas",
                "itsAtlas-org/pm-mods",
                OLD,
                m,
                &BTreeSet::new(),
            )
        };
        assert_eq!(reload("atlas.map", &same), Ok(()));
        // Asking for less is fine.
        let fewer = manifest(|m| {
            m.permissions.pop();
            m.internet_hosts.clear();
        });
        assert_eq!(reload("atlas.map", &fewer), Ok(()));
        // Another id, author or repository is another mod or maker than the one the user saw.
        assert_eq!(reload("acme.tool", &same), Err(Refusal::ReloadChangedId));
        let other_author = manifest(|m| m.publisher.author = "Someone".into());
        assert_eq!(
            reload("atlas.map", &other_author),
            Err(Refusal::ReloadChangedId)
        );
        let other_repo = manifest(|m| m.publisher.source_repo = "someone/else".into());
        assert_eq!(
            reload("atlas.map", &other_repo),
            Err(Refusal::ReloadChangedId)
        );
        // A permission the user already granted is not a widening, though the old manifest lacked it.
        let granted: BTreeSet<String> = ["documents.text".to_owned()].into();
        let grown = manifest(|m| {
            m.permissions.push(Permission {
                id: "documents.text".into(),
                why: String::new(),
            })
        });
        assert_eq!(
            decide_reload(
                "atlas.map",
                "Atlas",
                "itsAtlas-org/pm-mods",
                OLD,
                &grown,
                &granted
            ),
            Ok(())
        );
        // Each kind of widening stops it, naming what it is.
        for (change, word) in [
            (
                Box::new(|m: &mut Manifest| {
                    m.permissions.push(Permission {
                        id: "documents.text".into(),
                        why: String::new(),
                    })
                }) as Box<dyn FnOnce(&mut Manifest)>,
                "permission documents.text",
            ),
            (
                Box::new(|m| m.internet_hosts.push("evil.example.com".into())),
                "host evil.example.com",
            ),
            (
                Box::new(|m| m.secrets[0].host = "evil.example.com".into()),
                "secret token",
            ),
            (
                Box::new(|m| m.contributions.calendar_overlay = Some("Cal".into())),
                "contribution calendar.overlay",
            ),
            (
                Box::new(|m| m.contributions.focus_panel = Some("Lines".into())),
                "contribution focus.panel",
            ),
            (
                Box::new(|m| m.contributions.assistant_things = Some("Cards".into())),
                "contribution assistant.things",
            ),
        ] {
            let e = reload("atlas.map", &manifest(change)).unwrap_err();
            assert!(matches!(e, Refusal::ReloadWidens(_)), "{word}: {e:?}");
            assert!(e.to_string().contains(word), "{word}: {e}");
        }
    }
}
