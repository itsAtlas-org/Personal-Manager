// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The permission policy table (Mods spec §1.5), as data: each permission's class, and for each
//! trust tier when PM asks for it. Plus D3's exclusion and the sealed-engine rule, also as data, so
//! opening either up later is an edit to a table, never to the code that reads it.
//!
//! `package::PERMISSIONS` (what a manifest may declare) is pinned to the ids here by a test in both
//! directions. The first sixteen are API 1.0's. Then two, `map.tiles` and `people.places`, are
//! first party's alone ([`When::Never`] for everyone else). `calendar.pick` came with 1.6, for every tier, and
//! `calendar.sync` with it, first party's alone, as are 1.9's `voice.words`, 1.12's `map.share`
//! and `map.layers`, 1.13's `bookings.pick` and `documents.pick`, 1.14's `people.relations`, 1.15's `pictures.save`,
//! 1.17's `files.save`, 1.18's `health.read`, 1.20's `people.pick` and `documents.words`, 1.22's `trips.share` and
//! `trips.read`, 1.25's `places.read` and 1.26's `places.offer`.

use crate::mods::ids::{self, ModId, Tier};
use crate::mods::{keys, store};

/// What a permission reaches, which decides how PM treats it (spec §1.5's class column).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Class {
    /// The mod's own things: its storage, its tab, PM's theme.
    Local,
    /// The user's data.
    Read,
    /// Changes to the user's data (gifts).
    Write,
    /// Spends the user's money.
    Money,
    /// Reaches outside PM: the internet, the browser.
    Egress,
}

/// Who a mod is, for the policy: its tier when an Atlas signature vouched for it, and unsigned
/// otherwise, whatever tier its own manifest claims. One exception, in a developer's build only:
/// [`PolicyTier::of_row`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PolicyTier {
    First,
    Second,
    Unsigned,
}

/// What a `mods` row says about where its mod came from: all [`PolicyTier::of_row`] reads.
#[derive(Debug, Clone, Copy)]
pub struct Origin<'a> {
    pub id: &'a str,
    pub signed: bool,
    pub tier: &'a str,
    pub installed_from: &'a str,
}

impl PolicyTier {
    /// From a signature and the tier it vouched for. A signed row whose tier PM doesn't know (a hand
    /// edit) is treated as unsigned, the least trusted. For a mod that is installed, or a folder about
    /// to be, ask [`Self::of_row`] or [`Self::of_folder`].
    pub fn of(signed: bool, tier: &str) -> Self {
        match (signed, tier) {
            (true, "first") => Self::First,
            (true, "second") => Self::Second,
            _ => Self::Unsigned,
        }
    }

    /// An installed mod's tier, from its row: [`Self::of`], but for one case. An Atlas mod's own source,
    /// loaded as a test folder, is unsigned, so a permission only first party may hold could never be
    /// tried before the mod is signed. Where the dev test key's guard holds
    /// (`keys::dev_overrides_here`: a debug build on another `PM_DATA_DIR`) an `atlas.` test folder is
    /// read as first party. That gives away nothing: whoever has such a build can already sign with a
    /// key of their own there. Nowhere else, and never in a release build.
    ///
    /// Either way, first party is an `atlas.` id's alone, as `ids::check_tier` holds every install to. A
    /// row that says otherwise was written by something else, and is read as unsigned.
    ///
    /// Only the policy reads it so. The row stays unsigned and third party, which is what every screen
    /// and badge says of it.
    pub fn of_row(row: &Origin<'_>) -> Self {
        Self::of_row_where(row, atlas_folders_are_first_party())
    }

    /// [`Self::of_row`] for a test folder that has no row yet: what its consent screen and the plan of
    /// its answers are judged as, so neither can disagree with the row it becomes.
    pub fn of_folder(id: &ModId) -> Self {
        Self::of_row(&Origin {
            id: id.as_str(),
            signed: false,
            tier: Tier::Third.as_str(),
            installed_from: store::FROM_FOLDER,
        })
    }

    fn of_row_where(row: &Origin<'_>, atlas_folders_are_first_party: bool) -> Self {
        let folder = !row.signed && row.installed_from == store::FROM_FOLDER;
        let tier = if folder && atlas_folders_are_first_party {
            Self::First
        } else {
            Self::of(row.signed, row.tier)
        };
        if tier == Self::First && !ids::is_reserved(row.id) {
            return Self::Unsigned;
        }
        tier
    }
}

/// Whether [`PolicyTier::of_row`]'s exception holds in this run.
fn atlas_folders_are_first_party() -> bool {
    #[cfg(test)]
    if let Some(answer) = TEST_ATLAS_FOLDERS.with(std::cell::Cell::get) {
        return answer;
    }
    keys::dev_overrides_here()
}

#[cfg(test)]
thread_local! {
    /// A test's answer for [`atlas_folders_are_first_party`], on its own thread: a test process can't
    /// set `PM_DATA_DIR` without every other test seeing it.
    static TEST_ATLAS_FOLDERS: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

/// Clears the test's answer when it drops.
#[cfg(test)]
pub(crate) struct AtlasFoldersGuard;

#[cfg(test)]
impl Drop for AtlasFoldersGuard {
    fn drop(&mut self) {
        TEST_ATLAS_FOLDERS.with(|a| a.set(None));
    }
}

/// Makes this thread read `atlas.` test folders as a developer's build on another data folder would
/// (`true`) or as every other build does (`false`), until the guard drops.
#[cfg(test)]
pub(crate) fn test_atlas_folders(first_party: bool) -> AtlasFoldersGuard {
    TEST_ATLAS_FOLDERS.with(|a| a.set(Some(first_party)));
    AtlasFoldersGuard
}

/// When PM asks before a permission is usable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    /// Never: declaring it is enough. No `mod_grants` row is needed.
    Auto,
    /// On the install screen: a granted row is written at consent
    /// (`grants::record_install_consent`).
    Install,
    /// Shown on the install screen, and asked again the first time it is used: the row is written
    /// by the first-use prompt, not at install.
    InstallThenFirstUse,
    /// The first time it is used.
    FirstUse,
    /// Asked one by one (unsigned mods): on the stark install screen or at first use, never in a
    /// batch.
    Ask,
    /// Not this tier's to hold, whatever its manifest asks and whatever a stored row says: PM never
    /// asks, and `grants::decide` refuses it before it looks at an answer.
    Never,
}

/// One permission's row of the table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Policy {
    pub id: &'static str,
    pub class: Class,
    pub first: When,
    pub second: When,
    pub unsigned: When,
}

impl Policy {
    /// When a `tier` mod is asked for this permission.
    pub fn when(&self, tier: PolicyTier) -> When {
        match tier {
            PolicyTier::First => self.first,
            PolicyTier::Second => self.second,
            PolicyTier::Unsigned => self.unsigned,
        }
    }
}

const fn row(id: &'static str, class: Class, first: When, second: When, unsigned: When) -> Policy {
    Policy {
        id,
        class,
        first,
        second,
        unsigned,
    }
}

use Class::{Egress, Local, Money, Read, Write};
use When::{Ask as AskEach, Auto, FirstUse, Install, InstallThenFirstUse, Never};

/// Spec §1.5's table. Where a cell says more than when to ask, the rest belongs to the call that
/// uses it: `links`' PM-drawn confirmation on every `shell.openLink` (PR C), which the second-party
/// and unsigned rows need on top of their grant.
///
/// **`ai` is two questions.** Whether a mod may use the AI at all is this table; whether it may
/// SPEND is the cap, and that is state, not tier. A first-party mod's cell is `Auto` so that its
/// first use on a free local route asks nothing (Q8b: first party never prompts on local), while
/// `ai.complete` asks for a monthly limit (MOD-2002, permission `ai`) the moment the route is a
/// paid one and no limit is set (`mods::ai::Gate::NeedsCap`), so a first-party mod cannot spend a
/// cent before the person has named a ceiling. Second-party and unsigned mods keep `FirstUse`:
/// they are asked once whatever the route, and the same state rule asks again for the limit.
///
/// **`map.tiles` and `people.places` are first party's alone** (#1269). `map.tiles` is egress because
/// PM fetches what the mod looks at, though the mod never names a site. `people.places` is where the
/// people in the address book live, so a manifest that asks for it may ask for little else
/// (`package::BESIDE_PEOPLE_PLACES`).
///
/// **`calendar.pick` is asked for once, at install.** It gives nothing by itself: each time the mod asks,
/// PM shows its own list and the person ticks what the mod gets, or closes it (#1405).
///
/// **`calendar.sync` is first party's alone.** It lets a mod leave a list with PM; the person turns the sync
/// on in PM's window, and PM writes (I-22). What stands in the list then leaves the computer, for the
/// person's own Google Calendar.
///
/// **`voice.words` is first party's alone for now** (#1268). What is said into a mod's box is what would have
/// been typed there, so it reaches nothing of PM's. Whether PM listens at all is the Voice mod's switch, and
/// each time it is the person who begins it.
///
/// **`map.share` and `map.layers` are first party's alone.** With the first a mod leaves places for a map of
/// Atlas's, with the second that map reads them. They can say where the person lives, so whoever reads them is
/// held to town level as by `people.places` (`layer_calls`).
///
/// **`bookings.pick` is first party's alone** and otherwise as `calendar.pick`: it gives nothing by itself. PM lists
/// the flights, trains and stays it finds, and the mod gets the ones the person ticks (`booking_calls`). **`documents.pick`** is the same for documents
/// (`document_calls`), and beside it a mod needs none of the `documents.*` that read them all.
///
/// **`people.relations` is first party's alone** (#1406). It is who knows whom in the address book, by name, so
/// it is held as `people.places` is, to a list that is shorter still (`package::BESIDE_PEOPLE_RELATIONS`).
///
/// **`pictures.save` is first party's alone for now.** It reads nothing: PM opens the system's window for saving, and
/// the person says where the picture goes (`picture_calls`). **`files.save`** is the same for the mod's own data
/// (`file_calls`).
///
/// **`health.read` is first party's alone** (A24). It is how the person walked, slept, trained and felt, so it is held as
/// `people.relations` is (`package::BESIDE_HEALTH_READ`).
///
/// **`people.pick` is first party's alone** (I-40). PM shows the people at an event and what it knows of each, and the
/// mod gets what the person ticked (`people_pick_calls`). That is little, and given by hand, but it is about people, so
/// what may stand beside it is a list as well (`package::BESIDE_PEOPLE_PICK`). **`documents.words`** is the text of one
/// document at a time, which the person chooses in PM's list each time (`document_calls`).
///
/// **`trips.share` and `trips.read` are first party's alone**, as `map.share` and `map.layers` are: with the first a mod
/// leaves when the person was away and in which town, with the second another mod of Atlas's reads it (`trip_calls`).
pub const POLICIES: &[Policy] = &[
    row("storage", Local, Auto, Auto, Auto),
    row("ui.tab", Local, Auto, Auto, Auto),
    row("notify", Local, Auto, Install, AskEach),
    row("projects.read", Read, Install, Install, AskEach),
    row("tasks.read", Read, Install, Install, AskEach),
    row("documents.meta", Read, Install, Install, AskEach),
    row("documents.vectors", Read, Install, Install, AskEach),
    row(
        "documents.text",
        Read,
        Install,
        InstallThenFirstUse,
        AskEach,
    ),
    row("calendar.read", Read, Install, InstallThenFirstUse, AskEach),
    row("calendar.details", Read, Install, FirstUse, AskEach),
    row("tasks.write", Write, Install, Install, AskEach),
    row("milestones.write", Write, Install, Install, AskEach),
    row("documents.write", Write, Install, FirstUse, AskEach),
    row("ai", Money, Auto, FirstUse, FirstUse),
    row("internet", Egress, Install, Install, AskEach),
    row("links", Egress, Install, Install, AskEach),
    row("map.tiles", Egress, Install, Never, Never),
    row("people.places", Read, Install, Never, Never),
    row("calendar.pick", Read, Install, Install, AskEach),
    row("calendar.sync", Write, Install, Never, Never),
    row("voice.words", Local, Install, Never, Never),
    row("map.share", Local, Install, Never, Never),
    row("map.layers", Read, Install, Never, Never),
    row("bookings.pick", Read, Install, Never, Never),
    row("documents.pick", Read, Install, Never, Never),
    row("people.relations", Read, Install, Never, Never),
    row("pictures.save", Local, Install, Never, Never),
    row("files.save", Local, Install, Never, Never),
    row("health.read", Read, Install, Never, Never),
    row("people.pick", Read, Install, Never, Never),
    row("documents.words", Read, Install, Never, Never),
    row("trips.share", Local, Install, Never, Never),
    row("trips.read", Read, Install, Never, Never),
    row("places.read", Read, Install, Never, Never),
    row("places.offer", Local, Install, Never, Never),
];

pub fn policy(id: &str) -> Option<&'static Policy> {
    POLICIES.iter().find(|p| p.id == id)
}

/// What PM asks the person about each time it happens, whatever the grants say: a PM-drawn yes/no
/// (`mods::confirm`) the mod cannot answer for them. A grant says a mod MAY try; these are the acts
/// whose cost is the person's to weigh every time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ConfirmKind {
    /// `shell.openLink`: opens an address in the person's browser, and an address can carry data out.
    Link,
    /// `milestones.delete` of a milestone the mod did not make (spec §1.5: for all tiers).
    ForeignMilestoneDelete,
    /// A milestone naming a project that doesn't exist yet: "Create project X?" (Bobby, 2026-11-18,
    /// Q2: ask first, for all tiers). The project is then the person's own.
    CreateProject,
}

impl ConfirmKind {
    #[cfg(test)]
    pub const ALL: [ConfirmKind; 3] = [
        Self::Link,
        Self::ForeignMilestoneDelete,
        Self::CreateProject,
    ];
}

/// The policy as data, beside [`POLICIES`]: each `(tier, act)` PM asks about every time. A first-party
/// mod's links are the one cell left out (its grant at install is the whole of it, spec §1.5); the
/// other two are asked of every tier, the first-party Pinboard included (plan D-10).
pub const CONFIRM_EACH_TIME: &[(PolicyTier, ConfirmKind)] = &[
    (PolicyTier::Second, ConfirmKind::Link),
    (PolicyTier::Unsigned, ConfirmKind::Link),
    (PolicyTier::First, ConfirmKind::ForeignMilestoneDelete),
    (PolicyTier::Second, ConfirmKind::ForeignMilestoneDelete),
    (PolicyTier::Unsigned, ConfirmKind::ForeignMilestoneDelete),
    (PolicyTier::First, ConfirmKind::CreateProject),
    (PolicyTier::Second, ConfirmKind::CreateProject),
    (PolicyTier::Unsigned, ConfirmKind::CreateProject),
];

/// Whether a `tier` mod's `act` needs the person's yes each time ([`CONFIRM_EACH_TIME`]).
pub fn confirm_each_time(tier: PolicyTier, act: ConfirmKind) -> bool {
    CONFIRM_EACH_TIME.contains(&(tier, act))
}

/// Two sets of classes no mod of `tier` may hold one each of while any mod of that tier holds the
/// other, judged across every installed mod of the tier together (D3: two unsigned files from one
/// author could otherwise split the roles and talk through PM's own database).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Exclusion {
    pub tier: PolicyTier,
    pub one: &'static [Class],
    pub other: &'static [Class],
}

/// D3: unsigned mods may read the user's data or reach outside PM, never both. `ai` is money, not
/// egress: it goes only to a model the person chose (PM's zero-retention route, their own machine,
/// or their own provider key once they have said yes to that mod and company by name, I-13), and the
/// answer comes back only to the mod.
pub const EXCLUSIONS: &[Exclusion] = &[Exclusion {
    tier: PolicyTier::Unsigned,
    one: &[Read],
    other: &[Egress],
}];

/// What the engine must have sealed before a tier may use a class (spec §1.4, Step 0 item 3): an
/// unsealed engine may leak through WebRTC or a preconnect, so unsigned mods get no read grants
/// until it is sealed.
pub const NEEDS_SEALED_ENGINE: &[(PolicyTier, Class)] = &[(PolicyTier::Unsigned, Read)];

/// Whether a `tier` mod using `class` is refused by an exclusion, given `held`: every grant held by
/// installed mods, as `(tier, class)` (the caller's own included).
pub fn excluded(
    tier: PolicyTier,
    class: Class,
    held: impl IntoIterator<Item = (PolicyTier, Class)> + Clone,
) -> bool {
    EXCLUSIONS.iter().any(|ex| {
        if ex.tier != tier {
            return false;
        }
        let opposite = if ex.one.contains(&class) {
            ex.other
        } else if ex.other.contains(&class) {
            ex.one
        } else {
            return false;
        };
        held.clone()
            .into_iter()
            .any(|(t, c)| t == ex.tier && opposite.contains(&c))
    })
}

/// Whether judging `excluded` for a `tier` mod using `class` needs the holdings at all (so the
/// common call reads nothing more).
pub fn exclusion_applies(tier: PolicyTier, class: Class) -> bool {
    EXCLUSIONS
        .iter()
        .any(|ex| ex.tier == tier && (ex.one.contains(&class) || ex.other.contains(&class)))
}

/// Whether a `tier` mod may use `class` while the engine is (or isn't) sealed.
pub fn allowed_by_engine(tier: PolicyTier, class: Class, engine_sealed: bool) -> bool {
    engine_sealed || !NEEDS_SEALED_ENGINE.contains(&(tier, class))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::package::{FIRST_PARTY_PERMISSIONS, PERMISSIONS};
    use std::collections::BTreeSet;

    #[test]
    fn the_policy_table_and_the_manifests_permissions_are_the_same_set() {
        let table: BTreeSet<&str> = POLICIES.iter().map(|p| p.id).collect();
        assert_eq!(table.len(), POLICIES.len(), "a permission is listed twice");
        let manifest: BTreeSet<&str> = PERMISSIONS.iter().copied().collect();
        assert_eq!(manifest.len(), PERMISSIONS.len());
        assert_eq!(
            table.difference(&manifest).collect::<Vec<_>>(),
            Vec::<&&str>::new(),
            "in the policy table, not declarable"
        );
        assert_eq!(
            manifest.difference(&table).collect::<Vec<_>>(),
            Vec::<&&str>::new(),
            "declarable, with no policy"
        );
    }

    /// Spec §1.5's table, cell by cell, so an edit to it is a deliberate one.
    #[test]
    fn the_table_is_the_specs() {
        let cell = |id: &str| {
            let p = policy(id).unwrap();
            (p.class, p.first, p.second, p.unsigned)
        };
        assert_eq!(cell("storage"), (Local, Auto, Auto, Auto));
        assert_eq!(cell("ui.tab"), (Local, Auto, Auto, Auto));
        assert_eq!(cell("notify"), (Local, Auto, Install, AskEach));
        for id in [
            "projects.read",
            "tasks.read",
            "documents.meta",
            "documents.vectors",
        ] {
            assert_eq!(cell(id), (Read, Install, Install, AskEach), "{id}");
        }
        for id in ["documents.text", "calendar.read"] {
            assert_eq!(
                cell(id),
                (Read, Install, InstallThenFirstUse, AskEach),
                "{id}"
            );
        }
        assert_eq!(cell("calendar.details"), (Read, Install, FirstUse, AskEach));
        assert_eq!(cell("tasks.write"), (Write, Install, Install, AskEach));
        assert_eq!(cell("milestones.write"), (Write, Install, Install, AskEach));
        assert_eq!(cell("documents.write"), (Write, Install, FirstUse, AskEach));
        assert_eq!(cell("ai"), (Money, Auto, FirstUse, FirstUse));
        assert_eq!(cell("internet"), (Egress, Install, Install, AskEach));
        assert_eq!(cell("links"), (Egress, Install, Install, AskEach));
        assert_eq!(cell("map.tiles"), (Egress, Install, Never, Never));
        assert_eq!(cell("people.places"), (Read, Install, Never, Never));
        assert_eq!(cell("calendar.pick"), (Read, Install, Install, AskEach));
        assert_eq!(cell("calendar.sync"), (Write, Install, Never, Never));
        assert_eq!(cell("bookings.pick"), (Read, Install, Never, Never));
        assert_eq!(cell("documents.pick"), (Read, Install, Never, Never));
        assert_eq!(cell("people.relations"), (Read, Install, Never, Never));
        assert_eq!(cell("pictures.save"), (Local, Install, Never, Never));
        assert_eq!(cell("files.save"), (Local, Install, Never, Never));
        assert_eq!(cell("health.read"), (Read, Install, Never, Never));
        assert_eq!(cell("people.pick"), (Read, Install, Never, Never));
        assert_eq!(cell("documents.words"), (Read, Install, Never, Never));
        assert_eq!(cell("trips.share"), (Local, Install, Never, Never));
        assert_eq!(cell("trips.read"), (Read, Install, Never, Never));
        assert_eq!(cell("places.read"), (Read, Install, Never, Never));
        assert_eq!(cell("places.offer"), (Local, Install, Never, Never));
        assert_eq!(policy("nope"), None);
        // Every unsigned cell asks, but for what is only the mod's own and what is first party's alone.
        for p in POLICIES {
            match p.class {
                Local => {}
                Money => assert_eq!(p.unsigned, FirstUse, "{}", p.id),
                _ if FIRST_PARTY_PERMISSIONS.contains(&p.id) => {
                    assert_eq!(p.unsigned, Never, "{}", p.id)
                }
                _ => assert_eq!(p.unsigned, AskEach, "{}", p.id),
            }
        }
    }

    /// The table's `Never` cells and the list the manifest check refuses by are the same permissions:
    /// one never comes without the other, first party is never the one refused, and what is kept from
    /// second party is kept from an unsigned mod too.
    #[test]
    fn the_never_cells_are_the_manifests_first_party_permissions() {
        let never: Vec<&str> = POLICIES
            .iter()
            .filter(|p| p.second == Never || p.unsigned == Never)
            .map(|p| p.id)
            .collect();
        assert_eq!(never, FIRST_PARTY_PERMISSIONS);
        for p in POLICIES {
            assert_ne!(p.first, Never, "{}", p.id);
            assert_eq!(p.second == Never, p.unsigned == Never, "{}", p.id);
        }
    }

    /// The confirm policy, cell by cell: links are asked of second-party and unsigned mods only; a
    /// foreign milestone delete and a new project are asked of every tier (the first-party Pinboard
    /// too); nothing is listed twice.
    #[test]
    fn the_confirm_policy_is_each_cell_of_the_plan() {
        use ConfirmKind::{CreateProject, ForeignMilestoneDelete, Link};
        use PolicyTier::{First, Second, Unsigned};
        let cell = |tier, act| confirm_each_time(tier, act);
        assert!(!cell(First, Link) && cell(Second, Link) && cell(Unsigned, Link));
        for act in [ForeignMilestoneDelete, CreateProject] {
            for tier in [First, Second, Unsigned] {
                assert!(cell(tier, act), "{tier:?} {act:?}");
            }
        }
        let unique: BTreeSet<String> = CONFIRM_EACH_TIME
            .iter()
            .map(|(t, a)| format!("{t:?} {a:?}"))
            .collect();
        assert_eq!(
            unique.len(),
            CONFIRM_EACH_TIME.len(),
            "a cell is listed twice"
        );
        assert_eq!(CONFIRM_EACH_TIME.len(), 8);
        // Every act is asked of someone, so none is a dead name.
        for act in ConfirmKind::ALL {
            assert!(CONFIRM_EACH_TIME.iter().any(|(_, a)| *a == act), "{act:?}");
        }
    }

    #[test]
    fn only_an_atlas_signature_makes_a_tier() {
        assert_eq!(PolicyTier::of(true, "first"), PolicyTier::First);
        assert_eq!(PolicyTier::of(true, "second"), PolicyTier::Second);
        for (signed, tier) in [
            (false, "first"),
            (false, "second"),
            (false, "third"),
            (true, "third"),
            (true, "First"),
            (true, ""),
        ] {
            assert_eq!(
                PolicyTier::of(signed, tier),
                PolicyTier::Unsigned,
                "{signed} {tier}"
            );
        }
    }

    /// The one row an Atlas signature isn't needed for, and everything beside it that still isn't first
    /// party. `dev_overrides_allowed` is asked for each kind of build, so this holds for a release build
    /// though a test run is a debug one.
    #[test]
    fn an_atlas_test_folder_is_first_party_only_where_the_dev_test_keys_guard_holds() {
        use PolicyTier::{First, Second, Unsigned};
        let row = |id, signed, tier, installed_from| Origin {
            id,
            signed,
            tier,
            installed_from,
        };
        let folder = row("atlas.world-map", false, "third", store::FROM_FOLDER);
        for (debug_build, other_data_dir, want) in [
            (true, true, First),
            // A debug build on the real data folder.
            (true, false, Unsigned),
            // A release build, with the variable set or not.
            (false, true, Unsigned),
            (false, false, Unsigned),
        ] {
            let holds = keys::dev_overrides_allowed(debug_build, other_data_dir);
            assert_eq!(
                PolicyTier::of_row_where(&folder, holds),
                want,
                "debug {debug_build}, PM_DATA_DIR {other_data_dir}"
            );
        }
        // Where the guard holds, still only an `atlas.` id, and only a folder.
        for (what, r, want) in [
            (
                "somebody else's folder",
                row("acme.tool", false, "first", store::FROM_FOLDER),
                Unsigned,
            ),
            (
                "an id that only looks like it",
                row("atlasx.tool", false, "first", store::FROM_FOLDER),
                Unsigned,
            ),
            (
                "an unsigned file",
                row("atlas.map", false, "first", store::FROM_FILE),
                Unsigned,
            ),
            (
                "an unsigned row that says it came from the catalogue",
                row("atlas.map", false, "first", store::FROM_CATALOGUE),
                Unsigned,
            ),
            (
                "a signed second-party mod",
                row("acme.tool", true, "second", store::FROM_FILE),
                Second,
            ),
            (
                "a signed first-party mod",
                row("atlas.map", true, "first", store::FROM_CATALOGUE),
                First,
            ),
            // Nothing Atlas signs as first party has another id (`ids::check_tier`), so a row that
            // says both is no row an install wrote.
            (
                "a signed first-party row in somebody else's id",
                row("acme.tool", true, "first", store::FROM_CATALOGUE),
                Unsigned,
            ),
            (
                "one in an id that only looks like Atlas's",
                row("atlasx.tool", true, "first", store::FROM_FILE),
                Unsigned,
            ),
        ] {
            assert_eq!(PolicyTier::of_row_where(&r, true), want, "{what}");
        }
        // A folder's screen and the row it becomes ask the same question.
        let id = ModId::parse("atlas.world-map").unwrap();
        for on in [true, false] {
            let _dev = test_atlas_folders(on);
            assert_eq!(PolicyTier::of_folder(&id), PolicyTier::of_row(&folder));
            assert_eq!(PolicyTier::of_folder(&id) == First, on);
        }
    }

    /// The exception is asked of the dev test key's own guard and of nothing else, which this build's
    /// answer alone could not show.
    #[test]
    fn the_exception_reads_the_dev_test_keys_guard() {
        assert_eq!(
            atlas_folders_are_first_party(),
            keys::dev_overrides_here(),
            "with no test answer"
        );
        let src = include_str!("permissions.rs").replace("\r\n", "\n");
        let body = src
            .split("fn atlas_folders_are_first_party() -> bool {")
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .expect("the function is there");
        assert!(body.trim_end().ends_with("keys::dev_overrides_here()"));
    }

    /// D3 across the unsigned set: read refuses egress and the reverse, whichever mod holds which;
    /// a held grant of the same class, or of a class D3 doesn't name, never does; signed tiers are
    /// never judged by it, nor are an unsigned mod's holdings judged for a signed caller.
    #[test]
    fn unsigned_mods_may_read_or_reach_out_never_both() {
        use PolicyTier::{First, Second, Unsigned};
        let none: [(PolicyTier, Class); 0] = [];
        for class in [Local, Read, Write, Money, Egress] {
            assert!(!excluded(Unsigned, class, none), "{class:?} alone");
        }
        assert!(excluded(Unsigned, Read, [(Unsigned, Egress)]));
        assert!(excluded(Unsigned, Egress, [(Unsigned, Read)]));
        assert!(excluded(
            Unsigned,
            Read,
            [(Unsigned, Local), (Unsigned, Egress)]
        ));
        assert!(!excluded(
            Unsigned,
            Read,
            [(Unsigned, Read), (Unsigned, Write)]
        ));
        assert!(!excluded(
            Unsigned,
            Egress,
            [(Unsigned, Egress), (Unsigned, Money)]
        ));
        // Money and writes are outside D3: `ai` is PM's own route.
        for class in [Local, Write, Money] {
            assert!(!excluded(
                Unsigned,
                class,
                [(Unsigned, Read), (Unsigned, Egress)]
            ));
        }
        // Signed mods' holdings never count, and signed callers are never judged.
        assert!(!excluded(
            Unsigned,
            Read,
            [(First, Egress), (Second, Egress)]
        ));
        for tier in [First, Second] {
            assert!(!excluded(tier, Read, [(Unsigned, Egress), (tier, Egress)]));
            assert!(!excluded(tier, Egress, [(Unsigned, Read), (tier, Read)]));
        }
        // A set already holding both (a hand-edited store, a restore) refuses both sides.
        let both = [(Unsigned, Read), (Unsigned, Egress)];
        assert!(excluded(Unsigned, Read, both) && excluded(Unsigned, Egress, both));
        // Only D3's classes need the holdings read.
        assert!(exclusion_applies(Unsigned, Read) && exclusion_applies(Unsigned, Egress));
        for class in [Local, Write, Money] {
            assert!(!exclusion_applies(Unsigned, class));
        }
        for tier in [First, Second] {
            assert!(!exclusion_applies(tier, Read) && !exclusion_applies(tier, Egress));
        }
    }

    #[test]
    fn an_unsealed_engine_takes_only_unsigned_reads() {
        use PolicyTier::{First, Second, Unsigned};
        for tier in [First, Second, Unsigned] {
            for class in [Local, Read, Write, Money, Egress] {
                assert!(allowed_by_engine(tier, class, true), "{tier:?} {class:?}");
                let unsealed = allowed_by_engine(tier, class, false);
                assert_eq!(
                    unsealed,
                    !(tier == Unsigned && class == Read),
                    "{tier:?} {class:?}"
                );
            }
        }
    }
}
