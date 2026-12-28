// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's yes (or no) to a mod running on their own OpenAI, Google Gemini or Anthropic key,
//! per mod, per provider and per computer (INVARIANTS.md I-13): the `settings` row `mods_own_key`,
//! `{"v": 1, "answers": [...]}`, newest last, at most [`MAX_ANSWERS`].
//!
//! **Not a grant.** `mod_grants` says what a mod may do and travels with a shared vault. A key is
//! one computer's, billed to its owner, so this answer is kept for the computer it was given on: the
//! device is held as [`device::credential`] under its own domain, as `location::opt_in` does. An
//! `ai` grant or a monthly limit writes nothing here; only the question that names the company does
//! (`tab::consent::decide`).
//!
//! **What a yes covers.** The install it was given to (`mods.install_id`: kept by updates, new on a
//! reinstall), the company, and the [`Terms`] the person read. A yes given on better terms than
//! today's does not count, so a yes to a paid key never covers one that may train on what it gets.
//! A no stands whatever the terms become.
//!
//! **Forgotten** when the company is turned off or its key removed (`direct_providers`), when `ai`
//! is turned off for the mod (`api::grants::set_decision`), when the safety list removes the mod and
//! at a restore. A record that isn't what PM writes reads as nothing answered, which asks again. Not
//! in the webview's allow-list (`settings::WEBVIEW_PREFS`).

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::direct_providers::{self, KeyTier};
use crate::error::{Error, Result};
use crate::llm_gateway::{CloudArm, CloudProvider};
use crate::mods::tab::device;

/// The `settings` key.
const SETTING: &str = "mods_own_key";

/// The domain the device's credential is made under: an entry of another record is no use here.
const DOMAIN: &str = "pm-mods-own-key-v1";

/// Most answers one vault remembers; the oldest falls off first and is then simply asked again.
const MAX_ANSWERS: usize = 512;

const FORMAT: u32 = 1;

/// On whose terms the person's key was when they were asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Terms {
    Paid,
    /// A Gemini key that reads as free: Google may train on what it is sent.
    Free,
    /// The person said their OpenAI project shares data.
    Shared,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    r#mod: String,
    install: String,
    provider: CloudProvider,
    device: String,
    yes: bool,
    terms: Terms,
}

impl Entry {
    fn is(&self, mod_id: &str, install: &str, provider: CloudProvider, device: &str) -> bool {
        self.r#mod == mod_id
            && self.install == install
            && self.provider == provider
            && self.device == device
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    v: u32,
    answers: Vec<Entry>,
}

/// One answer as the Mods tab lists it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Answered {
    pub provider: CloudProvider,
    pub yes: bool,
}

fn entries(conn: &Connection) -> Result<Vec<Entry>> {
    Ok(db::get_setting(conn, SETTING)?
        .as_deref()
        .and_then(device::record::<Record>)
        .filter(|r| r.v == FORMAT)
        .map(|r| r.answers)
        .unwrap_or_default())
}

fn save(conn: &Connection, mut answers: Vec<Entry>) -> Result<()> {
    let over = answers.len().saturating_sub(MAX_ANSWERS);
    answers.drain(..over);
    let record = Record { v: FORMAT, answers };
    let text = serde_json::to_string(&record).map_err(|e| Error::Other(e.to_string()))?;
    db::set_setting(conn, SETTING, &text)
}

/// Keep the entries `keep` says to; nothing is written when that is all of them.
fn retain(conn: &Connection, keep: impl Fn(&Entry) -> bool) -> Result<()> {
    let mut answers = entries(conn)?;
    let before = answers.len();
    answers.retain(keep);
    if answers.len() == before {
        return Ok(());
    }
    save(conn, answers)
}

fn install_of(conn: &Connection, mod_id: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT install_id FROM mods WHERE id = ?1", [mod_id], |r| {
            r.get(0)
        })
        .optional()?)
}

/// What the person said about `mod_id` using their `provider` key on `device` (its raw id), judged
/// against the key's terms now. `None` is unanswered: never asked, asked on better terms, or a
/// store that can't be read.
pub(crate) fn answer(
    conn: &Connection,
    mod_id: &str,
    provider: CloudProvider,
    device: &str,
    terms: Terms,
) -> Option<bool> {
    let install = install_of(conn, mod_id).ok()??;
    let credential = device::credential(DOMAIN, device);
    let found = entries(conn)
        .ok()?
        .into_iter()
        .rfind(|e| e.is(mod_id, &install, provider, &credential))?;
    if !found.yes {
        return Some(false);
    }
    (found.terms == terms || terms == Terms::Paid).then_some(true)
}

/// Write the person's answer, in place of any earlier one for the same mod, company and computer.
/// A mod with no row writes nothing.
pub(crate) fn record(
    conn: &Connection,
    mod_id: &str,
    provider: CloudProvider,
    device: &str,
    yes: bool,
    terms: Terms,
) -> Result<()> {
    let Some(install) = install_of(conn, mod_id)? else {
        return Ok(());
    };
    let credential = device::credential(DOMAIN, device);
    let mut answers = entries(conn)?;
    answers.retain(|e| !e.is(mod_id, &install, provider, &credential));
    answers.push(Entry {
        r#mod: mod_id.to_owned(),
        install,
        provider,
        device: credential,
        yes,
        terms,
    });
    save(conn, answers)
}

/// The Mods tab's two buttons: `forget` takes the answer away, so the mod's next request asks
/// again ("Ask me again"); otherwise it becomes a no ("Stop").
pub(crate) fn clear(
    conn: &Connection,
    mod_id: &str,
    provider: CloudProvider,
    device: &str,
    forget: bool,
) -> Result<()> {
    if !forget {
        // A no stands whatever the terms, so the word written here is never read.
        return record(conn, mod_id, provider, device, false, Terms::Paid);
    }
    let credential = device::credential(DOMAIN, device);
    retain(conn, |e| {
        !(e.r#mod == mod_id && e.provider == provider && e.device == credential)
    })
}

/// Every answer about `mod_id`, on every computer: `ai` was turned off, or the mod was removed.
pub(crate) fn forget_mod(conn: &Connection, mod_id: &str) -> Result<()> {
    retain(conn, |e| e.r#mod != mod_id)
}

/// Every answer about `provider`: it was turned off or its key removed.
pub(crate) fn forget_provider(conn: &Connection, provider: CloudProvider) -> Result<()> {
    retain(conn, |e| e.provider != provider)
}

/// Every answer: a restore. A backup comes from another computer or another time.
pub(crate) fn all_off(conn: &Connection) -> Result<()> {
    db::delete_setting(conn, SETTING)
}

/// The answers given on `device` (its raw id), by mod id, for the installs there now.
pub(crate) fn listed(conn: &Connection, device: &str) -> Result<BTreeMap<String, Vec<Answered>>> {
    let credential = device::credential(DOMAIN, device);
    let mut out = BTreeMap::<String, Vec<Answered>>::new();
    for e in entries(conn)? {
        if e.device == credential && install_of(conn, &e.r#mod)?.as_ref() == Some(&e.install) {
            out.entry(e.r#mod).or_default().push(Answered {
                provider: e.provider,
                yes: e.yes,
            });
        }
    }
    Ok(out)
}

/// The latest word on the tier of the arm's key: what a call or a check learned since the plan was
/// built, else what the arm was stamped with (the rule its send is judged by).
fn tier_of(arm: &CloudArm) -> Option<KeyTier> {
    let fp = direct_providers::key_fp(arm.key.expose());
    direct_providers::latest_tier(arm.provider, &fp).or(arm.tier)
}

/// On whose terms `arm`'s key is now. A provider with tiers reads as free until PM knows it is paid;
/// a tick-box PM can't read counts as ticked.
pub(crate) fn terms(conn: &Connection, arm: &CloudArm) -> Terms {
    if direct_providers::provider(arm.provider).is_some_and(|d| d.tiers) {
        return if tier_of(arm).is_none_or(KeyTier::reads_as_free) {
            Terms::Free
        } else {
            Terms::Paid
        };
    }
    if direct_providers::shares_data(conn, arm.provider).unwrap_or(true) {
        Terms::Shared
    } else {
        Terms::Paid
    }
}

/// Whether PM will count an answer on `arm` as costing nothing: only a key PM knows is free, on a
/// model with a free allowance (`gemini_direct`'s settle). A key that merely reads as free, because
/// PM couldn't tell, is priced and counted.
pub(crate) fn counts_nothing(arm: &CloudArm) -> bool {
    arm.provider == CloudProvider::Gemini
        && tier_of(arm) == Some(KeyTier::Free)
        && arm.models.first().is_some_and(|id| {
            crate::direct_models::models(arm.provider)
                .iter()
                .any(|m| &m.id == id && m.free_tier == Some(true))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::api::test_support::{insert_mod, store, ModRow};
    use crate::secret::Secret;
    use CloudProvider::{Anthropic, Gemini, OpenAi};

    const DEVICE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const MOD: &str = "acme.chat";

    fn setup() -> (tempfile::TempDir, Connection) {
        let (dir, c) = store();
        for id in [MOD, "acme.two"] {
            insert_mod(&c, &ModRow::signed(id, "second", &["ai"]));
        }
        (dir, c)
    }

    fn said(c: &Connection, terms: Terms) -> Option<bool> {
        answer(c, MOD, Anthropic, DEVICE, terms)
    }

    /// A yes is for one mod, one company, one computer and one install: anything else asks.
    #[test]
    fn a_yes_covers_only_what_it_was_given_to() {
        let (_dir, c) = setup();
        assert_eq!(said(&c, Terms::Paid), None);
        record(&c, MOD, Anthropic, DEVICE, true, Terms::Paid).unwrap();
        assert_eq!(said(&c, Terms::Paid), Some(true));
        assert_eq!(answer(&c, MOD, OpenAi, DEVICE, Terms::Paid), None);
        assert_eq!(answer(&c, "acme.two", Anthropic, DEVICE, Terms::Paid), None);
        assert_eq!(answer(&c, MOD, Anthropic, OTHER, Terms::Paid), None);
        c.execute("UPDATE mods SET install_id = 'fedcba9876543210'", [])
            .unwrap();
        assert_eq!(said(&c, Terms::Paid), None);
        // Never the raw device id in the row.
        let row = db::get_setting(&c, SETTING).unwrap().unwrap();
        assert!(!row.contains(DEVICE), "{row}");
    }

    /// A yes on paid terms never covers a key that may train on what it gets; a yes on worse terms
    /// covers better ones; a no stands whatever the terms become.
    #[test]
    fn worse_terms_ask_again_and_a_no_stays() {
        let (_dir, c) = setup();
        record(&c, MOD, Anthropic, DEVICE, true, Terms::Paid).unwrap();
        assert_eq!(said(&c, Terms::Free), None);
        assert_eq!(said(&c, Terms::Shared), None);
        for given in [Terms::Free, Terms::Shared] {
            record(&c, MOD, Anthropic, DEVICE, true, given).unwrap();
            assert_eq!(said(&c, given), Some(true));
            assert_eq!(said(&c, Terms::Paid), Some(true));
        }
        record(&c, MOD, Anthropic, DEVICE, false, Terms::Paid).unwrap();
        for now in [Terms::Paid, Terms::Free, Terms::Shared] {
            assert_eq!(said(&c, now), Some(false), "{now:?}");
        }
        assert_eq!(entries(&c).unwrap().len(), 1, "one answer, the latest");
    }

    #[test]
    fn each_way_of_forgetting_takes_only_its_own() {
        let (_dir, c) = setup();
        let fill = |c: &Connection| {
            for id in [MOD, "acme.two"] {
                for p in [Anthropic, Gemini] {
                    record(c, id, p, DEVICE, true, Terms::Paid).unwrap();
                }
            }
        };
        let kept = |c: &Connection| {
            let mut kept: Vec<(String, CloudProvider)> = entries(c)
                .unwrap()
                .into_iter()
                .map(|e| (e.r#mod, e.provider))
                .collect();
            kept.sort_by_key(|(m, p)| (m.clone(), p.as_str()));
            kept
        };
        fill(&c);
        forget_mod(&c, MOD).unwrap();
        assert_eq!(
            kept(&c),
            [("acme.two".into(), Anthropic), ("acme.two".into(), Gemini)]
        );
        fill(&c);
        forget_provider(&c, Gemini).unwrap();
        assert_eq!(
            kept(&c),
            [(MOD.into(), Anthropic), ("acme.two".into(), Anthropic)]
        );
        all_off(&c).unwrap();
        assert!(kept(&c).is_empty());
    }

    /// "Stop" turns a yes into a no; "Ask me again" takes the answer away. The list is this
    /// computer's, for the installs there now.
    #[test]
    fn the_mods_tabs_buttons_and_list() {
        let (_dir, c) = setup();
        record(&c, MOD, Anthropic, DEVICE, true, Terms::Paid).unwrap();
        record(&c, MOD, Gemini, OTHER, true, Terms::Paid).unwrap();
        let of = |c: &Connection| listed(c, DEVICE).unwrap().remove(MOD).unwrap_or_default();
        assert_eq!(
            of(&c),
            [Answered {
                provider: Anthropic,
                yes: true
            }]
        );
        clear(&c, MOD, Anthropic, DEVICE, false).unwrap();
        assert_eq!(said(&c, Terms::Paid), Some(false));
        assert!(!of(&c)[0].yes);
        clear(&c, MOD, Anthropic, DEVICE, true).unwrap();
        assert_eq!(said(&c, Terms::Paid), None);
        assert!(of(&c).is_empty());
        // The other computer's answer is not this one's to take away.
        assert_eq!(answer(&c, MOD, Gemini, OTHER, Terms::Paid), Some(true));
        record(&c, MOD, Anthropic, DEVICE, true, Terms::Paid).unwrap();
        c.execute("UPDATE mods SET install_id = 'fedcba9876543210'", [])
            .unwrap();
        assert!(of(&c).is_empty());
    }

    #[test]
    fn a_record_that_is_not_pms_reads_as_nothing_and_the_list_is_capped() {
        let (_dir, c) = setup();
        for junk in [
            "nonsense",
            "[1, []]",
            r#"{"v":2,"answers":[]}"#,
            r#"{"v":1}"#,
        ] {
            db::set_setting(&c, SETTING, junk).unwrap();
            assert_eq!(said(&c, Terms::Paid), None, "{junk}");
        }
        let full = (0..MAX_ANSWERS)
            .map(|i| Entry {
                r#mod: format!("x.{i}"),
                install: "i".into(),
                provider: Anthropic,
                device: "d".into(),
                yes: true,
                terms: Terms::Paid,
            })
            .collect();
        save(&c, full).unwrap();
        record(&c, MOD, Anthropic, DEVICE, true, Terms::Paid).unwrap();
        let kept = entries(&c).unwrap();
        assert_eq!(kept.len(), MAX_ANSWERS);
        assert_eq!(kept[0].r#mod, "x.1", "the oldest fell off");
        assert_eq!(said(&c, Terms::Paid), Some(true));
    }

    /// Terms and the free cost come from the key: a provider with tiers reads as free until PM
    /// knows better, and only a KNOWN free key on a free model costs nothing.
    #[test]
    fn terms_and_the_free_cost_come_from_the_key() {
        let (_dir, c) = setup();
        let arm = |provider, model: &str, tier| {
            let mut arm = CloudArm::new(
                provider,
                Secret::from("own-key-terms-test".to_string()),
                vec![model.to_owned()],
            );
            arm.tier = tier;
            arm
        };
        let free_model = "gemini/gemini-3.8-flash";
        for (tier, want, nothing) in [
            (None, Terms::Free, false),
            (Some(KeyTier::Unknown), Terms::Free, false),
            (Some(KeyTier::Free), Terms::Free, true),
            (Some(KeyTier::Paid), Terms::Paid, false),
        ] {
            let a = arm(Gemini, free_model, tier);
            assert_eq!(terms(&c, &a), want, "{tier:?}");
            assert_eq!(counts_nothing(&a), nothing, "{tier:?}");
        }
        let paid_only = arm(Gemini, "gemini/gemini-4-argon", Some(KeyTier::Free));
        assert!(!counts_nothing(&paid_only));
        assert_eq!(
            terms(&c, &arm(Anthropic, "anthropic/claude-haiku-5-5", None)),
            Terms::Paid
        );
        let openai = arm(OpenAi, "openai/gpt-6-luna", None);
        assert_eq!(terms(&c, &openai), Terms::Paid);
        direct_providers::set_shares_data(&c, OpenAi, true).unwrap();
        assert_eq!(terms(&c, &openai), Terms::Shared);
    }
}
