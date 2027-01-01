// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! All secrets live in the OS keychain — never on disk, never in the repo
//! (spec §6, §8.7). Entries are namespaced under a reverse-DNS service id that
//! matches the app's bundle identifier, so they can't collide with other apps'
//! keychain entries.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};

use keyring::Entry;
use zeroize::Zeroizing;

use crate::error::{Error, Result};
use crate::secret::Secret;

mod wincred;

// Reverse-DNS to match the Tauri bundle identifier (`tauri.conf.json`). Keep the
// two in step: renaming this orphans every existing keychain entry (including the
// DB key, which makes the old encrypted store unreadable).
const SERVICE: &str = "org.itsatlas.pm";
/// The single keychain item that holds **every** PM secret as one JSON `{name: value}` map, on the
/// platforms that [bundle](BUNDLED). macOS shows one keychain-consent dialog per keychain *item*, so
/// collapsing the ~dozen per-secret items into this one means a single "Always Allow" covers all of
/// PM's secrets at once — interim relief for the unsigned-build prompt storm (one dialog per item,
/// features loading in behind each) until Developer-ID signing lands (`docs/MACOS-SIGNING.md`; the
/// storm's real cause is an unsigned build's unstable code identity, not this storage shape).
/// **Honest trade-off, stated plainly:** that one grant is coarser than the old per-item grants — any
/// code running *as PM*, once the user allows it, can read every secret, not just the one it asked
/// for. The `<name>` constants below are the *logical* keys inside the map — and, off macOS, the
/// names of the individual keychain items.
const BUNDLE_KEY: &str = "pm_secrets";
/// Whether secrets share one keychain item (see [`BUNDLE_KEY`]) or get one item each.
///
/// **macOS only.** The bundle exists solely to collapse that platform's per-item consent prompts, and
/// it is actively harmful elsewhere: Windows Credential Manager caps a credential blob at
/// `CRED_MAX_CREDENTIAL_BLOB_SIZE` = 2560 bytes — 1280 UTF-16 characters — for the *whole item*. The
/// DB key, a Google client id/secret and two OAuth token blobs together run past that, so the write
/// is refused ("Attribute 'password encoded as UTF-16' is longer than platform limit of 2560 chars")
/// and connecting the account that tipped it over fails outright. Worse, every OAuth *refresh*
/// re-writes its token, so a full bundle breaks connections that already worked. Per-item, each
/// secret is measured on its own and no single one comes close. Windows never prompts and the Linux
/// secret service prompts per *keyring*, not per item, so neither loses anything by unbundling.
const BUNDLED: bool = cfg!(target_os = "macos");
const OPENROUTER_KEY: &str = "openrouter_api_key";
/// A separate key for non-interactive background work (sorting-review proposals,
/// the Learning-You profile distillation), so the user can see at a glance which
/// OpenRouter spend is interactive chat vs background processing (Step 4).
const OPENROUTER_BACKGROUND_KEY: &str = "openrouter_background_key";
/// The person's own OpenAI key, for the opt-in direct route. One key for both roles: unlike
/// OpenRouter it has no separate background key.
const OPENAI_KEY: &str = "openai_api_key";
/// The person's own Google Gemini key, for the same opt-in direct route. One key for both roles.
const GEMINI_KEY: &str = "gemini_api_key";
/// The person's own Anthropic key, for the same opt-in direct route. One key for both roles.
const ANTHROPIC_KEY: &str = "anthropic_api_key";
/// The person's own Brave Search key (#593). Used only for a message they switched web search on for
/// (`websearch.rs`), and never a model provider's key: it can't answer a chat.
const BRAVE_SEARCH_KEY: &str = "brave_search_api_key";
/// The person's own ElevenLabs key (#1268), for turning speech into words. No model provider's either.
const ELEVENLABS_KEY: &str = "elevenlabs_api_key";
/// Optional bearer token for a user-configured local OpenAI-compatible endpoint (#297). Most
/// loopback servers need none; a remote (LAN / Tailscale) one may. Kept in the keychain like every
/// other credential — never handed to the webview, never in settings.
const LOCAL_LLM_ENDPOINT_TOKEN: &str = "local_llm_endpoint_token";
const DB_KEY: &str = "db_encryption_key";
/// The backup passphrase, stored ONLY when the user opts in to automatic (scheduled) backups —
/// unattended runs can't prompt for it. Same keychain trust as [`DB_KEY`]: it is the sole secret
/// protecting the `.pmbackup` archives, so opting in makes the backups' confidentiality depend on
/// the OS keychain. Each archive still derives a fresh Argon2id salt, so reuse is safe. Manual
/// backups never touch this — they always prompt.
const BACKUP_PASSPHRASE: &str = "backup_passphrase";
/// Google OAuth (Step 6): the user's BYO "Desktop app" client (id + secret) and the
/// resulting token blob. No Google secret ships in the repo (rule #1) — the user
/// supplies their own client; everything lives only in the keychain.
const GOOGLE_CLIENT_ID: &str = "google_oauth_client_id";
const GOOGLE_CLIENT_SECRET: &str = "google_oauth_client_secret";
/// Legacy single Google OAuth token key (pre per-service connectors). Migrated once on
/// startup to the per-service calendar key by [`migrate_legacy_google_token`], then never
/// written again.
const GOOGLE_TOKEN: &str = "google_oauth_token";
/// Per-service Google OAuth token keys. The client credentials above are provider-level
/// (shared by every Google service), but each SERVICE — and each Drive ACCOUNT — gets its
/// own token, so connecting or disconnecting one never disturbs another. Calendar has a
/// fixed key; a Drive account's key is `GOOGLE_TOKEN_DRIVE_PREFIX + <account-email>`.
pub const GOOGLE_TOKEN_CALENDAR: &str = "google_oauth_token_calendar";
pub const GOOGLE_TOKEN_DRIVE_PREFIX: &str = "google_oauth_token_drive::";
/// Per-ACCOUNT Google Calendar token key prefix (`<prefix><email>`) — Calendar went multi-account
/// (cards 6A/6B) like Drive, so each connected Google account gets its own token. The fixed
/// `GOOGLE_TOKEN_CALENDAR` above is now LEGACY: an existing single-account connection is re-keyed to
/// `<prefix><that-account-email>` lazily on the first calendar overview/sync (the email is learned
/// from the account's primary calendar), then never written again.
pub const GOOGLE_TOKEN_CALENDAR_PREFIX: &str = "google_oauth_token_calendar::";
/// Per-account Google Contacts token key prefix (`<prefix><email>`), one blob per linked account.
/// A separate service from Calendar's and Drive's, not a widened token of theirs: a Contacts link
/// states its own scopes, and disconnecting one never disturbs another. Keychain identity, so this
/// string is a one-way door (a table test pins it).
pub const GOOGLE_TOKEN_CONTACTS_PREFIX: &str = "google_oauth_token_contacts::";
/// Per-account Gmail token key prefix (`<prefix><email>`), one blob per linked mailbox: apart from the
/// other services' for the same reasons as Contacts', and as much of a one-way door.
pub const GOOGLE_TOKEN_MAIL_PREFIX: &str = "google_oauth_token_mail::";
/// Per-account token key prefix (`<prefix><email>`) for searching a Google account through Google's MCP
/// servers (`crate::google_live`). Minted by a client of its own ([`GOOGLE_LIVE_CLIENT_ID`]), and as much
/// of a one-way door as the others.
pub const GOOGLE_TOKEN_LIVE_PREFIX: &str = "google_oauth_token_live::";
/// The client (id and secret) those sign-ins are made with: Google wants one that is marked as an AI
/// agent's, which the client of PM's other connections is not.
const GOOGLE_LIVE_CLIENT_ID: &str = "google_live_client_id";
const GOOGLE_LIVE_CLIENT_SECRET: &str = "google_live_client_secret";
/// The same for Google Health (`<prefix><email>`), one blob per linked account.
pub const GOOGLE_TOKEN_HEALTH_PREFIX: &str = "google_oauth_token_health::";
/// Subscribed .ics feed URLs (the no-OAuth calendar path). These are secret bearer
/// links, so the whole JSON list lives in the keychain, not the DB.
const CALENDAR_ICS_FEEDS: &str = "calendar_ics_feeds";

fn entry(name: &str) -> Result<Entry> {
    Entry::new(SERVICE, name).map_err(Error::from)
}

// --- Raw single-item keychain primitives (one OS keychain item per call) --------------------
// These touch a keychain item DIRECTLY. Only the bundle machinery and the one-time legacy
// migration use them; every typed accessor goes through the cached `get`/`set`/`delete` below.

fn kc_get(name: &str) -> Result<Option<String>> {
    match entry(name)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(Error::from(e)),
    }
}

fn kc_set(name: &str, value: &str) -> Result<()> {
    kc_set_from(name, value, None)
}

/// [`kc_set`], for a value that the item `moved_from` held until now (the bundle being adopted).
fn kc_set_from(name: &str, value: &str, moved_from: Option<&str>) -> Result<()> {
    let item = entry(name)?;
    // Windows: in keyring's exact shape, but a new credential stays on this computer instead of
    // roaming with the user's profile, which keyring's own write can't be told. One already saved
    // keeps the persistence it has, and a new one that takes over `moved_from`'s value takes that
    // one's, so a secret saved to roam keeps roaming (see `wincred`).
    #[cfg(windows)]
    let written = {
        let from = moved_from.map(entry).transpose()?;
        wincred::set_password(&item, value, from.as_ref())
    };
    #[cfg(not(windows))]
    let written = {
        let _ = moved_from;
        item.set_password(value)
    };
    written.map_err(Error::from)
}

/// Remove a keychain item; absent is success (so cleanup/disconnect is idempotent).
fn kc_delete(name: &str) -> Result<()> {
    match entry(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(Error::from(e)),
    }
}

// --- Storage shape: one item or many, cached in memory for the process ------------------------
//
// Reads are served from [`CACHE`] after the first keychain hit, whichever shape is in use, so the
// typed accessors below never pay for the same secret twice. `get`/`set`/`delete` keep the exact
// signatures those accessors call, so both shapes hide behind this one seam.
//
// On macOS ([`BUNDLED`]) every secret lives in ONE keychain item ([`BUNDLE_KEY`]) as a JSON
// `{name: value}` map, read once per process — which is what collapses the "one keychain prompt per
// item" storm to a single grant. Per-item entries (the old on-keychain shape) are folded in LAZILY
// and additively: a cache miss reads the matching item once, writes it into the bundle, VERIFIES the
// bundle persisted, and only then deletes the item — so a failed bundle write can never orphan a
// value (the DB key most of all).
//
// Everywhere else each secret is its own keychain item, because a bundle cannot fit inside a Windows
// credential (see [`BUNDLED`]). A bundle left behind by an earlier build is adopted once at first
// access — every value written back out to its own item and verified before the bundle is dropped —
// after which the bundle plays no part. No value is ever re-keyed on either path; a fresh install
// simply starts with nothing stored.

/// Serialise the in-memory map to the bundle's on-keychain JSON. `BTreeMap` for deterministic output
/// (stable across writes, and unit-testable). Wrapped in `Zeroizing` so the transient
/// all-secrets-in-one-string plaintext is wiped once written.
fn encode_bundle(present: &HashMap<String, Secret>) -> Zeroizing<String> {
    let ordered: BTreeMap<&str, &str> = present
        .iter()
        .map(|(k, v)| (k.as_str(), v.expose()))
        .collect();
    Zeroizing::new(serde_json::to_string(&ordered).unwrap_or_else(|_| "{}".to_string()))
}

/// Parse the bundle JSON back into the in-memory map, or `None` if it will not parse.
///
/// **The `None` case must never be flattened into an empty map.** An unreadable bundle and an empty
/// one look identical to every caller downstream — "no secrets" — but they mean opposite things: one
/// is a fresh install, the other is a keychain item whose contents we simply cannot see. Treating
/// the second as the first is what would let [`get_or_create_db_key`] mint a replacement DB key over
/// a vault that is perfectly intact. So the ambiguity is resolved HERE, once, and the caller carries
/// it as [`BundleState::Untrusted`].
fn decode_bundle(raw: &str) -> Option<HashMap<String, Secret>> {
    Some(
        serde_json::from_str::<HashMap<String, String>>(raw)
            .ok()?
            .into_iter()
            .map(|(k, v)| (k, Secret::from(v)))
            .collect(),
    )
}

/// Fold a bundle written by an earlier build back out into one keychain item per secret, returning
/// whether every value it held is now readable on its own (i.e. whether the bundle item may go).
///
/// Gap-filling, never overwriting: a name that already has its own item keeps it, because that entry
/// is by definition the newer of the two — the bundle is only ever a leftover. Each write is read
/// back before it counts, and the caller drops the bundle only on a clean sweep, so a keychain that
/// fails mid-migration simply keeps the bundle to retry at next launch. No secret — the DB key above
/// all — can be orphaned by an interrupted run. On Windows each new item is saved the way the bundle
/// was (`kc_set_from`): a bundle that roamed with the user's profile is another computer's copy too,
/// and dropping it once its values sat only on this computer would take them off that one.
fn adopt_bundle(bundled: &HashMap<String, Secret>) -> bool {
    let mut all_recovered = true;
    for (name, value) in bundled {
        match kc_get(name) {
            Ok(Some(_)) => continue, // a standalone entry already holds this one
            Ok(None) => {}
            Err(_) => {
                all_recovered = false;
                continue;
            }
        }
        if kc_set_from(name, value.expose(), Some(BUNDLE_KEY)).is_err()
            || !matches!(kc_get(name), Ok(Some(_)))
        {
            all_recovered = false;
        }
    }
    all_recovered
}

/// What this process managed to establish about the bundle item, and therefore how much the
/// "absent" answers below can be believed.
///
/// This exists because **every** failure mode of a bundle read — the keychain refusing us, the item
/// being corrupt — presents downstream as "that secret isn't set". On the bundled platform that
/// single ambiguity is load-bearing: `db_encryption_key` reads as absent, and the honest response to
/// a genuinely absent DB key is to mint a new one, which overwrites the only key to the store. So the
/// distinction is tracked explicitly rather than inferred from an empty map.
#[derive(Default, Clone, Copy, PartialEq, Debug)]
enum BundleState {
    /// No read attempted yet this process.
    #[default]
    Unread,
    /// The bundle was read cleanly — [`SecretCache::present`] mirrors it — or there is genuinely no
    /// bundle item, which on a fresh install is the normal case. "Absent" means absent.
    Trusted,
    /// The read failed, or the item is there but its JSON will not parse. Secrets may well exist and
    /// simply be unreachable, so **"absent" means "unknown"** and no destructive write may proceed.
    Untrusted,
}

/// Said when a caller needs to know what the keychain holds and PM can't read it
/// ([`SecretCache::absence_is_known`]). True whether the read was refused or the item is damaged,
/// and of a readout as much as a removal: the refusal comes before any keychain item is touched.
const UNREADABLE_KEYCHAIN: &str = "PM can't read its saved keys from the keychain, so it can't \
     tell what's saved there and has changed nothing in it. If your login keychain is locked, \
     unlock it, then quit and reopen PM.";

#[derive(Default)]
struct SecretCache {
    loaded: bool,
    /// How much to trust an "absent" answer (see [`BundleState`]).
    bundle: BundleState,
    /// Mirrors the persisted bundle: logical key -> value.
    present: HashMap<String, Secret>,
    /// Session-only negative cache: keys proven absent (bundle AND any legacy item), so a
    /// never-set / already-migrated key is not re-read from the keychain on every call.
    absent: HashSet<String>,
}

impl SecretCache {
    /// Read the bundle item once. Errors only if the keychain itself is unreachable.
    ///
    /// Where secrets are NOT bundled this is also the one-shot migration off an older build's
    /// bundle — and note what it deliberately does not do: the bundle's values never seed
    /// [`Self::present`] there. Per-item entries are the sole source of truth off macOS, so a stale
    /// bundled copy can never shadow a fresher standalone one (an OAuth token refreshed after the
    /// bundle was written, say).
    fn load(&mut self) -> Result<()> {
        if self.loaded {
            return Ok(());
        }
        // Spend the one attempt BEFORE anything can fail. A keychain read is a consent prompt on
        // macOS, and this used to bail out via `?` with `loaded` still false — so a single dismissed
        // dialog sent every later accessor back through here, re-prompting once per feature as it
        // loaded. That is precisely the storm the single-item bundle removed, re-entered by the back
        // door, and it was invisible because the first caller discards this error (`lib.rs`'s
        // `let _ = migrate_legacy_google_token()`). One attempt per process; then we work with what
        // we have, and `bundle` records how much that is worth.
        self.loaded = true;
        let raw = match kc_get(BUNDLE_KEY) {
            Ok(raw) => raw,
            Err(e) => {
                // Unreachable keychain: secrets may exist and simply be unreadable.
                self.bundle = BundleState::Untrusted;
                eprintln!("secrets: could not read the keychain bundle: {e}");
                return Err(e);
            }
        };
        let Some(raw) = raw else {
            // No bundle item at all — a fresh install (or, off macOS, one that never had one).
            // Nothing is hiding, so an "absent" answer here is the truth.
            self.bundle = BundleState::Trusted;
            return Ok(());
        };
        let raw = Zeroizing::new(raw);
        let Some(bundled) = decode_bundle(&raw) else {
            // The item exists but will not parse. Degrade to "no secrets readable" rather than
            // erroring every call — the app stays usable and can be wiped/restored — but mark the
            // state so nothing overwrites the bytes we failed to read. Note what is NOT done here:
            // the old code's promise that "any still-present legacy items re-migrate" cannot hold on
            // the bundled platform, because the fold deletes each per-item entry once the bundle has
            // it. There is no second copy to fall back to.
            self.bundle = BundleState::Untrusted;
            eprintln!(
                "secrets: the keychain bundle is unreadable — refusing to overwrite it; \
                 restore from a backup, or use Remove PM data to start clean"
            );
            return Ok(());
        };
        self.bundle = BundleState::Trusted;
        if BUNDLED {
            self.present = bundled;
        } else if adopt_bundle(&bundled) {
            let _ = kc_delete(BUNDLE_KEY);
        }
        Ok(())
    }

    /// Write the whole map back to the single bundle item. Bundled platforms only — calling this
    /// elsewhere would re-create the very item [`load`](Self::load) just retired.
    ///
    /// **Refuses while the bundle is [`BundleState::Untrusted`].** `self.present` is then a partial
    /// view at best, so writing it back would replace the real item with only what this session
    /// happened to set — silently discarding every secret we could not read, the DB key included.
    /// Failing the write keeps the original bytes on the keychain, where a restore or a deliberate
    /// wipe can still act on them.
    fn persist(&self) -> Result<()> {
        if self.bundle == BundleState::Untrusted {
            return Err(Error::Other(
                "PM can't read its saved keys from the keychain, so it won't overwrite them. \
                 Restore from a backup, or use Settings → Data & Security → Remove PM data to \
                 start clean."
                    .into(),
            ));
        }
        let json = encode_bundle(&self.present);
        kc_set(BUNDLE_KEY, json.as_str())
    }

    /// Confirm the bundle on the keychain actually holds `name` after a write — the guard that lets
    /// migration delete a legacy item without risk of orphaning its value. An unparseable bundle
    /// answers `false`, so the legacy item stays put.
    fn bundle_has(&self, name: &str) -> bool {
        matches!(
            kc_get(BUNDLE_KEY),
            Ok(Some(raw)) if decode_bundle(&raw).is_some_and(|b| b.contains_key(name))
        )
    }

    fn get(&mut self, name: &str) -> Result<Option<String>> {
        self.load()?;
        if let Some(v) = self.present.get(name) {
            return Ok(Some(v.expose().to_string()));
        }
        if self.absent.contains(name) {
            return Ok(None);
        }
        // First miss: read the key's own keychain item — the live entry off macOS, a not-yet-folded
        // legacy one on it.
        match kc_get(name)? {
            Some(value) => {
                self.present
                    .insert(name.to_string(), Secret::from(value.clone()));
                if BUNDLED {
                    // Persist + verify BEFORE removing the per-item entry, so a write failure keeps
                    // that copy as the fallback — never orphan a value (the DB key above all).
                    if self.persist().is_ok() && self.bundle_has(name) {
                        let _ = kc_delete(name);
                    }
                }
                Ok(Some(value))
            }
            None => {
                self.absent.insert(name.to_string());
                Ok(None)
            }
        }
    }

    fn set(&mut self, name: &str, value: &str) -> Result<()> {
        self.load()?;
        let previous = self.present.insert(name.to_string(), Secret::from(value));
        self.absent.remove(name);
        // Bundled: rewrite the whole map. Otherwise: write this one item, which is why a Windows
        // credential now only ever has to hold ONE secret.
        let written = if BUNDLED {
            self.persist()
        } else {
            kc_set(name, value)
        };
        if let Err(e) = written {
            // Roll back so the cache never claims a value the keychain doesn't hold.
            match previous {
                Some(old) => {
                    self.present.insert(name.to_string(), old);
                }
                None => {
                    self.present.remove(name);
                }
            }
            return Err(e);
        }
        if BUNDLED {
            // A value written before the bundle existed may also sit in its own item; clear it.
            let _ = kc_delete(name);
        }
        Ok(())
    }

    fn delete(&mut self, name: &str) -> Result<()> {
        self.load()?;
        let removed = self.present.remove(name);
        self.absent.insert(name.to_string());
        if BUNDLED {
            if removed.is_some() {
                if let Err(e) = self.persist() {
                    if let Some(v) = removed {
                        self.present.insert(name.to_string(), v); // roll back
                    }
                    self.absent.remove(name);
                    return Err(e);
                }
            }
            // Remove any legacy item too (idempotent — absent is success).
            let _ = kc_delete(name);
            return Ok(());
        }
        // Unbundled, the item IS the secret, so a failure to remove it is the caller's business —
        // "forget this token" must not report success while the keychain still holds it.
        if let Err(e) = kc_delete(name) {
            if let Some(v) = removed {
                self.present.insert(name.to_string(), v); // roll back
            }
            self.absent.remove(name);
            return Err(e);
        }
        Ok(())
    }

    /// Fail unless an "absent" from this cache can be believed (see [`BundleState`]). `bundled` is
    /// [`BUNDLED`] outside tests — a parameter so the refusal can be tested on a platform that
    /// doesn't bundle. Pure: no keychain.
    fn absence_is_known(&self, bundled: bool) -> Result<()> {
        if absent_is_ambiguous_for(bundled, self.bundle) {
            return Err(Error::Other(UNREADABLE_KEYCHAIN.into()));
        }
        Ok(())
    }

    /// [`get`](Self::get) for a caller whose answer is a claim about the keychain itself — "nothing
    /// is saved" — rather than a value to use. On the bundled platform, after a bundle read that
    /// failed or wouldn't parse, `get` answers `None` for a secret it simply couldn't see; this
    /// answers an error instead, before any keychain item is touched.
    fn get_known(&mut self, name: &str, bundled: bool) -> Result<Option<String>> {
        self.load()?;
        self.absence_is_known(bundled)?;
        self.get(name)
    }

    /// [`delete`](Self::delete) that never reports a secret gone while it may still be saved. In the
    /// state [`get_known`](Self::get_known) refuses, `delete` can't rewrite the bundle that holds the
    /// value (`persist` rightly refuses), yet answers `Ok` — and records the name as proven absent,
    /// so every later read agrees it is gone. This refuses first, and changes nothing.
    fn delete_known(&mut self, name: &str, bundled: bool) -> Result<()> {
        self.load()?;
        self.absence_is_known(bundled)?;
        self.delete(name)
    }

    /// Spend one more keychain read, but ONLY if the last one failed.
    ///
    /// `load` deliberately burns its single attempt before reading, so a dismissed macOS consent
    /// dialog can't send all ~40 boot-time accessors back for a prompt each (#485/#536). The cost was
    /// that the latch also outlived the thing it was protecting against: after a denied prompt the
    /// process was stuck `Untrusted` forever, so the user could unlock their keychain, press the
    /// Retry the error message itself points them at, and get the identical failure every time —
    /// `load` returned `Ok` from the latch without ever touching the keychain again. Only quitting
    /// PM cleared it.
    ///
    /// Re-arming is safe precisely because it is not automatic: this is reached from
    /// `retry_open_vault` and nothing else — one deliberate user action, one fresh attempt. The
    /// storm was driven by incidental accessors during boot, and none of them come through here.
    ///
    /// A `Trusted` cache is left alone: it was read cleanly, re-reading would prompt for nothing.
    fn rearm_if_untrusted(&mut self) {
        if self.bundle != BundleState::Untrusted {
            return;
        }
        // `present` is already empty — the read that set `Untrusted` failed before populating it —
        // so this drops no live secret. `absent` goes too: every entry in it was concluded from a
        // bundle read that never happened.
        self.absent.clear();
        self.loaded = false;
        self.bundle = BundleState::Unread;
    }

    /// Drop every cached secret. Used by the wipe after the keychain items are deleted, so a later
    /// read can't serve a just-erased secret; next access reloads from the now-empty bundle.
    fn clear(&mut self) {
        self.present.clear();
        self.absent.clear();
        self.loaded = false;
        // Back to Unread, not Untrusted: the wipe has just deleted the bundle item, so the very
        // condition that made "absent" ambiguous is gone. Leaving it Untrusted would make a wipe
        // meant to recover from an unreadable bundle refuse to mint the DB key of the fresh vault
        // that replaces it — turning the escape hatch into a dead end.
        self.bundle = BundleState::Unread;
    }
}

// Whatever reads a saved value and then writes by what it read does both under one guard: a method
// here, never two of `get`, `set` and `delete`. A method calls nothing that locks: the cache's lock
// can't be taken twice.
impl SecretCache {
    /// [`set`](Self::set), but only over a value that is still saved. `false`, with nothing written,
    /// when there is none: a token refresh must not save a sign-in back after a disconnect.
    fn replace_if_saved(&mut self, name: &str, value: &str) -> Result<bool> {
        if self.get(name)?.is_none() {
            return Ok(false);
        }
        self.set(name, value)?;
        Ok(true)
    }

    /// The value of `name`, or else a fresh 256-bit random key saved under it. For the database key
    /// ([`get_or_create_db_key`]).
    fn get_or_create_key(&mut self, name: &str) -> Result<Secret> {
        if let Some(key) = self.get(name)? {
            return Ok(Secret::from(key));
        }
        // FAIL CLOSED — the single most destructive branch in this module.
        //
        // Reaching here means "no DB key is stored", but on the bundled platform that answer is only as
        // good as the bundle read behind it, and the response to it is irreversible: the fresh key is
        // written straight back over the same item, taking the real key — and every other secret — with
        // it, after which the encrypted store can never be opened again. A vault that is merely
        // UNREACHABLE (a locked login keychain, a corrupt item) must never be silently converted into a
        // vault that is UNRECOVERABLE. `persist` refuses the write too; refusing here is what turns that
        // into an honest boot error the UI can offer Retry on, instead of a store quietly re-keyed.
        if absent_is_ambiguous_for(BUNDLED, self.bundle) {
            return Err(Error::Other(
                "PM can't read its saved keys from the keychain, so it won't create a new database key \
                 over the top of the existing one. Your vault hasn't been touched — unlock your login \
                 keychain and choose Retry."
                    .into(),
            ));
        }
        let key = random_key()?;
        self.set(name, key.expose())?;
        // No read-back race guard here, deliberately. The one that used to sit at this spot re-read
        // the key hoping to spot one another launch had stored, but `set` populates the cache before
        // it touches the keychain, so the re-read was always a cache hit and could never observe another
        // process — it read as defence-in-depth while being a no-op. The cache's lock keeps two threads
        // from each making a key, and the single-instance plugin in `lib.rs` keeps two processes from it.
        Ok(key)
    }

    /// The registry's parsed contents; an unreadable or absent registry reads as empty, never an
    /// error — it is a best-effort index over the real entries, not a source of truth.
    fn vault_ids(&mut self) -> Vec<String> {
        self.get(VAULT_KEY_IDS)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default()
    }

    /// The registry, for who can't go by "none" when the keychain doesn't say.
    fn vault_ids_for_sure(&mut self) -> Result<Vec<String>> {
        let Some(raw) = self.get_known(VAULT_KEY_IDS, BUNDLED)? else {
            return Ok(Vec::new());
        };
        serde_json::from_str(&raw)
            .map_err(|e| Error::Other(format!("PM's list of saved vault keys is unreadable: {e}")))
    }

    /// Record (or forget) a vault id in the registry. Best-effort by design: it mirrors the
    /// cache-first posture of every caller — a registry failure must never fail an unlock or an
    /// adopt, because the cost of a miss is one extra passphrase prompt, while the cost of a hard
    /// error here is a vault the user can't open at all.
    fn remember_vault_id(&mut self, vault_id: &str, present: bool) {
        let read = self.get_known(VAULT_KEY_IDS, BUNDLED);
        let Some(next) = next_ids(read, vault_id, present) else {
            return;
        };
        if let Ok(json) = serde_json::to_string(&next) {
            let _ = self.set(VAULT_KEY_IDS, &json);
        }
    }

    /// Cache a vault's derived key under its id, and list it.
    fn cache_vault_key(&mut self, vault_id: &str, key_hex: &str) -> Result<()> {
        self.set(&vault_key_entry(vault_id), key_hex)?;
        self.remember_vault_id(vault_id, true);
        Ok(())
    }

    /// Keep `key` under `id`, which is no vault's own. The registry first: a key that isn't in it would
    /// outlive "Remove PM data".
    fn keep_under(&mut self, id: &str, key: &str) -> Result<()> {
        let ids = with_id(&self.vault_ids_for_sure()?, id);
        let json = serde_json::to_string(&ids)
            .map_err(|e| Error::Other(format!("could not encode the saved vault keys: {e}")))?;
        self.set(VAULT_KEY_IDS, &json)?;
        self.set(&vault_key_entry(id), key)
    }

    /// Keep `key` for the vault `vault_id` under a number, unless it is kept for it already.
    fn keep_beside(&mut self, vault_id: &str, key: &str) -> Result<()> {
        let is_kept = |kept: &Secret| kept.expose() == key;
        if self.kept_keys(vault_id).iter().any(is_kept) {
            return Ok(());
        }
        let ids = self.vault_ids_for_sure()?;
        let mut free = (1u32..).map(|n| kept_id(vault_id, &n.to_string()));
        match free.find(|id| !ids.contains(id)) {
            Some(id) => self.keep_under(&id, key),
            None => Ok(()),
        }
    }

    /// The keys that were kept for folders the vault `vault_id` was put in.
    fn kept_keys(&mut self, vault_id: &str) -> Vec<Secret> {
        kept_of_vault(&self.vault_ids(), vault_id)
            .iter()
            .filter_map(|id| self.get(&vault_key_entry(id)).ok().flatten())
            .map(Secret::from)
            .collect()
    }
}

/// Process-wide secret cache: one bundle read, served from memory (see [`BUNDLE_KEY`]). A poisoned
/// lock is recovered rather than propagated — a panic elsewhere must not make every secret
/// unreadable and brick the app.
static CACHE: LazyLock<Mutex<SecretCache>> = LazyLock::new(|| Mutex::new(SecretCache::default()));

fn cache() -> MutexGuard<'static, SecretCache> {
    CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Keep the rest of this test run away from the real keychain: what is saved from here on is in the cache
/// alone. The cache is the whole run's, so a test uses names of its own. Not on Windows, where PM writes to
/// the real one by itself (`wincred`).
#[cfg(all(test, not(windows)))]
pub(crate) fn pretend_keychain() {
    keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
}

fn get(name: &str) -> Result<Option<String>> {
    cache().get(name)
}

fn set(name: &str, value: &str) -> Result<()> {
    cache().set(name, value)
}

/// Remove a secret; absent is success (so disconnect is idempotent).
fn delete(name: &str) -> Result<()> {
    cache().delete(name)
}

/// Allow one more keychain read after a failed one, for an EXPLICIT user-initiated retry.
///
/// Call this from a retry command and nowhere else — see [`SecretCache::rearm_if_untrusted`] for why
/// the one-attempt-per-process latch exists and why re-arming it on a deliberate user action does not
/// bring the macOS prompt storm back. A no-op unless the last read actually failed.
pub fn rearm_for_retry() {
    cache().rearm_if_untrusted();
}

/// Keep nothing of what was read from the keychain in PM's memory: the next one to need something reads it
/// again. What couldn't be read stays known as that, or PM would ask for it once more.
pub(crate) fn forget_what_was_read() {
    let mut cache = cache();
    if cache.bundle != BundleState::Untrusted {
        cache.clear();
    }
}

/// The vault `vault_id` isn't closed any more: its key goes back into the keychain, and is there when this
/// returns.
pub(crate) fn put_vault_key_back(vault_id: &str, key: &Secret) -> Result<()> {
    go_back_to_vault_key(vault_id, key)?;
    match get_cached_vault_key(vault_id)? {
        Some(there) if there.expose() == key.expose() => Ok(()),
        _ => Err(Error::Other(
            "PM couldn't put the vault's key back into the keychain, so nothing was changed."
                .into(),
        )),
    }
}

/// Whether a `None` from [`get`] might mean "unreadable" rather than "not set", making any
/// create-if-missing response to it unsafe (see [`BundleState`]).
///
/// Bundled platforms only: everywhere else each secret is its own keychain item, so a leftover or
/// damaged bundle cannot hide one — an absent item is genuinely absent, and a keychain that is
/// unreachable fails the per-item read outright rather than answering "absent".
///
/// A pure function of the two inputs that decide it. The keychain has no test shim, so the guard on
/// the one irreversible branch in this module is unit-tested here rather than left to be reasoned
/// about at the call site.
fn absent_is_ambiguous_for(bundled: bool, state: BundleState) -> bool {
    bundled && state == BundleState::Untrusted
}

/// The stored backup passphrase for unattended (scheduled) backups, if the user opted in.
pub fn get_backup_passphrase() -> Result<Option<Secret>> {
    Ok(get(BACKUP_PASSPHRASE)?.map(Secret::from))
}

/// Store the backup passphrase for unattended backups (explicit opt-in only).
pub fn set_backup_passphrase(value: &str) -> Result<()> {
    set(BACKUP_PASSPHRASE, value)
}

/// Forget the stored backup passphrase; absent is success (so "turn off" is idempotent).
pub fn delete_backup_passphrase() -> Result<()> {
    delete(BACKUP_PASSPHRASE)
}

pub fn get_openrouter_key() -> Result<Option<Secret>> {
    // Treat a blank/whitespace stored key as absent: otherwise every guard that only checks for a
    // `Some` entry passes, `bearer_auth("")` sends an empty Authorization header, and OpenRouter
    // answers 401 "Missing Authentication header" instead of the friendly "no key set" message.
    Ok(get(OPENROUTER_KEY)?
        .filter(|v| !v.trim().is_empty())
        .map(Secret::from))
}

pub fn set_openrouter_key(value: &str) -> Result<()> {
    set(OPENROUTER_KEY, value)
}

pub fn get_openrouter_background_key() -> Result<Option<Secret>> {
    // A blank background key reads as absent (see get_openrouter_key), so get_background_or_primary_key
    // falls back to the primary key rather than short-circuiting on an empty string.
    Ok(get(OPENROUTER_BACKGROUND_KEY)?
        .filter(|v| !v.trim().is_empty())
        .map(Secret::from))
}

pub fn set_openrouter_background_key(value: &str) -> Result<()> {
    set(OPENROUTER_BACKGROUND_KEY, value)
}

/// The key for background work: the dedicated background key if the user set one,
/// otherwise the primary key as a fallback (so proposals/learning work before a
/// second key is configured). Errors only if neither is set.
pub fn get_background_or_primary_key() -> Result<Option<Secret>> {
    match get_openrouter_background_key()? {
        Some(key) => Ok(Some(key)),
        None => get_openrouter_key(),
    }
}

/// A stored key that is blank or whitespace is no key: a guard that only checks for `Some` would
/// pass and `bearer_auth("")` would send an empty header. Pure, so the rule has a test.
fn present(raw: Option<String>) -> Option<Secret> {
    raw.filter(|v| !v.trim().is_empty()).map(Secret::from)
}

/// The person's own OpenAI key. It is never sent to the webview: the settings card only ever learns
/// "present" or the verdict of the check (AGENTS rule 5).
pub fn get_openai_key() -> Result<Option<Secret>> {
    Ok(present(get(OPENAI_KEY)?))
}

pub fn set_openai_key(value: &str) -> Result<()> {
    set(OPENAI_KEY, value)
}

/// Forget the OpenAI key. An error, never a quiet `Ok`, when PM can't read the keychain well enough
/// to know the key is gone (see [`SecretCache::delete_known`]): a key left behind would keep billing
/// a provider the person thought they had removed.
pub fn clear_openai_key() -> Result<()> {
    cache().delete_known(OPENAI_KEY, BUNDLED)
}

/// The person's own Google Gemini key. Like the OpenAI key it never reaches the webview, which learns
/// only "present" and the check's verdict (AGENTS rule 5).
pub fn get_gemini_key() -> Result<Option<Secret>> {
    Ok(present(get(GEMINI_KEY)?))
}

pub fn set_gemini_key(value: &str) -> Result<()> {
    set(GEMINI_KEY, value)
}

/// Forget the Gemini key: an error, never a quiet `Ok`, when PM can't tell it is gone (as for OpenAI).
pub fn clear_gemini_key() -> Result<()> {
    cache().delete_known(GEMINI_KEY, BUNDLED)
}

/// The person's own Anthropic key. Like the others it never reaches the webview, which learns only
/// "present" and the check's verdict (AGENTS rule 5).
pub fn get_anthropic_key() -> Result<Option<Secret>> {
    Ok(present(get(ANTHROPIC_KEY)?))
}

pub fn set_anthropic_key(value: &str) -> Result<()> {
    set(ANTHROPIC_KEY, value)
}

/// Forget the Anthropic key: an error, never a quiet `Ok`, when PM can't tell it is gone (as for
/// OpenAI).
pub fn clear_anthropic_key() -> Result<()> {
    cache().delete_known(ANTHROPIC_KEY, BUNDLED)
}

/// The person's own Brave Search key. Like the others it never reaches the webview, which learns only
/// "present" (AGENTS rule 5).
pub fn get_brave_search_key() -> Result<Option<Secret>> {
    Ok(present(get(BRAVE_SEARCH_KEY)?))
}

/// Whether `candidate` is that key, for a box that would send it to another company. A keychain that can't be
/// read says no.
pub fn is_the_web_search_key(candidate: &str) -> bool {
    let held = get_brave_search_key().ok().flatten();
    held.is_some_and(|held| held.expose().trim() == candidate.trim())
}

pub fn set_brave_search_key(value: &str) -> Result<()> {
    set(BRAVE_SEARCH_KEY, value)
}

/// Forget the Brave Search key: an error, never a quiet `Ok`, when PM can't tell it is gone (as for
/// OpenAI): Brave charges for every search a key makes.
pub fn clear_brave_search_key() -> Result<()> {
    cache().delete_known(BRAVE_SEARCH_KEY, BUNDLED)
}

/// The person's own ElevenLabs key, which turns speech into words and nothing else. Like the others it never
/// reaches the webview (AGENTS rule 5).
pub fn get_elevenlabs_key() -> Result<Option<Secret>> {
    Ok(present(get(ELEVENLABS_KEY)?))
}

pub fn set_elevenlabs_key(value: &str) -> Result<()> {
    set(ELEVENLABS_KEY, value)
}

/// Forget the ElevenLabs key: an error, never a quiet `Ok`, when PM can't tell it is gone (as for OpenAI).
pub fn clear_elevenlabs_key() -> Result<()> {
    cache().delete_known(ELEVENLABS_KEY, BUNDLED)
}

/// The bearer token for a user-configured local endpoint, if one was set. A blank stored value reads
/// as absent (matching the OpenRouter keys), so a saved-then-cleared token doesn't send `Bearer `.
pub fn get_local_llm_endpoint_token() -> Result<Option<Secret>> {
    Ok(get(LOCAL_LLM_ENDPOINT_TOKEN)?
        .filter(|v| !v.trim().is_empty())
        .map(Secret::from))
}

pub fn set_local_llm_endpoint_token(value: &str) -> Result<()> {
    set(LOCAL_LLM_ENDPOINT_TOKEN, value)
}

/// Forget the local-endpoint token; absent is success. An error, never a quiet `Ok`, when PM can't
/// read the keychain well enough to know the token is gone (see [`SecretCache::delete_known`]):
/// a token left behind would be sent to whichever server is connected next, with nothing on the tab
/// to show it is there.
pub fn clear_local_llm_endpoint_token() -> Result<()> {
    cache().delete_known(LOCAL_LLM_ENDPOINT_TOKEN, BUNDLED)
}

/// Whether a local-endpoint bearer token is stored (presence only — the value never leaves Rust).
/// Degrades to `false` while the keychain can't be read, like every other reader here, so the tab
/// that shows it still loads; [`local_llm_endpoint_token_known_saved`] is for a caller that must
/// not mistake "can't tell" for "no".
pub fn has_local_llm_endpoint_token() -> Result<bool> {
    Ok(get_local_llm_endpoint_token()?.is_some())
}

/// [`has_local_llm_endpoint_token`], but an error rather than `false` when PM can't read the
/// keychain well enough to know (see [`SecretCache::get_known`]) — for an answer that claims nothing
/// is saved, such as "this tab is at its defaults".
pub fn local_llm_endpoint_token_known_saved() -> Result<bool> {
    Ok(cache()
        .get_known(LOCAL_LLM_ENDPOINT_TOKEN, BUNDLED)?
        .is_some_and(|v| !v.trim().is_empty()))
}

// --- Google OAuth (Step 6) ---

pub fn get_google_client_id() -> Result<Option<String>> {
    get(GOOGLE_CLIENT_ID)
}

pub fn get_google_client_secret() -> Result<Option<Secret>> {
    Ok(get(GOOGLE_CLIENT_SECRET)?.map(Secret::from))
}

/// Store the user's BYO Google client credentials together.
pub fn set_google_client(client_id: &str, client_secret: &str) -> Result<()> {
    set(GOOGLE_CLIENT_ID, client_id)?;
    set(GOOGLE_CLIENT_SECRET, client_secret)
}

/// Forget the client credentials (used when the user clears the connector).
pub fn clear_google_client() -> Result<()> {
    delete(GOOGLE_CLIENT_ID)?;
    delete(GOOGLE_CLIENT_SECRET)
}

/// The client for searching Google accounts through Google's MCP servers, or `None` before one is saved.
pub fn get_google_live_client() -> Result<Option<(String, Secret)>> {
    let (id, secret) = (get(GOOGLE_LIVE_CLIENT_ID)?, get(GOOGLE_LIVE_CLIENT_SECRET)?);
    Ok(id.zip(secret.map(Secret::from)))
}

pub fn set_google_live_client(client_id: &str, client_secret: &str) -> Result<()> {
    set(GOOGLE_LIVE_CLIENT_ID, client_id)?;
    set(GOOGLE_LIVE_CLIENT_SECRET, client_secret)
}

pub fn clear_google_live_client() -> Result<()> {
    delete(GOOGLE_LIVE_CLIENT_ID)?;
    delete(GOOGLE_LIVE_CLIENT_SECRET)
}

/// **Per-account** Google client (id + secret). Most users share the one client above, but a Google
/// **Advanced Protection** account can't authorize a third-party Cloud project — it must use a client
/// from a project the account itself owns. So each such account can carry its OWN client, keyed by its
/// email; a sign-in for that account uses it instead of the shared one, and each token then refreshes
/// through whichever client minted it (`google::client_creds_for_token`). Absent → the account falls
/// back to the shared client. The `::` keeps these distinct from the shared keys (which have no
/// suffix).
const GOOGLE_CLIENT_ID_PREFIX: &str = "google_oauth_client_id::";
const GOOGLE_CLIENT_SECRET_PREFIX: &str = "google_oauth_client_secret::";

/// The spellings an account's own client may be stored under, preferred first. New entries are saved
/// under the lowercased email, because one person must resolve to one client while Calendar lowercases
/// account emails and Drive keeps Google's casing. An entry saved before that rule may still sit under
/// the exact spelling its connector used, so reads fall back to it and clears remove both.
fn own_client_spellings(email: &str) -> Vec<String> {
    let lower = email.to_lowercase();
    if lower == email {
        vec![lower]
    } else {
        vec![lower, email.to_string()]
    }
}

/// An account's own client (id + secret), or `None` when it uses the shared one. Both halves come
/// from the same spelling, so a stray half-entry under another spelling can't pair a mismatched id
/// and secret.
pub fn get_google_client_for_account(email: &str) -> Result<Option<(String, Secret)>> {
    for spelling in own_client_spellings(email) {
        if let (Some(id), Some(secret)) = (
            get(&format!("{GOOGLE_CLIENT_ID_PREFIX}{spelling}"))?,
            get(&format!("{GOOGLE_CLIENT_SECRET_PREFIX}{spelling}"))?,
        ) {
            return Ok(Some((id, Secret::from(secret))));
        }
    }
    Ok(None)
}

/// Store an account's own client credentials together (overwrites — reconnecting re-sets the same),
/// under the lowercased email.
pub fn set_google_client_for_account(
    email: &str,
    client_id: &str,
    client_secret: &str,
) -> Result<()> {
    let lower = email.to_lowercase();
    set(&format!("{GOOGLE_CLIENT_ID_PREFIX}{lower}"), client_id)?;
    set(
        &format!("{GOOGLE_CLIENT_SECRET_PREFIX}{lower}"),
        client_secret,
    )
}

/// Forget an account's own client credentials under every spelling (idempotent).
pub fn clear_google_client_for_account(email: &str) -> Result<()> {
    for spelling in own_client_spellings(email) {
        delete(&format!("{GOOGLE_CLIENT_ID_PREFIX}{spelling}"))?;
        delete(&format!("{GOOGLE_CLIENT_SECRET_PREFIX}{spelling}"))?;
    }
    Ok(())
}

/// Read a per-service Google OAuth token blob by its keychain key (calendar, or a Drive account).
pub fn get_google_token_for(key: &str) -> Result<Option<Secret>> {
    Ok(get(key)?.map(Secret::from))
}

/// Store a per-service Google OAuth token blob under its keychain key.
pub fn set_google_token_for(key: &str, value: &str) -> Result<()> {
    set(key, value)
}

/// Save a refreshed token over the one still saved under `key`; `false`, with nothing saved, if it
/// has been removed meanwhile (see [`SecretCache::replace_if_saved`]).
pub fn replace_google_token_for(key: &str, value: &str) -> Result<bool> {
    cache().replace_if_saved(key, value)
}

/// Forget a per-service Google OAuth token (disconnect that service/account). The provider
/// client credentials are left in place so the user can reconnect without re-entering them.
/// Absent is success, so disconnect is idempotent.
pub fn clear_google_token_for(key: &str) -> Result<()> {
    delete(key)
}

/// One-time migration: move the calendar token from the legacy shared `google_oauth_token`
/// key to its per-service key, so an existing Calendar connection survives the move to the
/// per-service token model without a reconnect. Idempotent — a no-op once migrated (or when
/// there was never a legacy token).
pub fn migrate_legacy_google_token() -> Result<()> {
    if get(GOOGLE_TOKEN_CALENDAR)?.is_none() {
        if let Some(token) = get(GOOGLE_TOKEN)? {
            set(GOOGLE_TOKEN_CALENDAR, &token)?;
            delete(GOOGLE_TOKEN)?;
        }
    }
    Ok(())
}

// --- Microsoft OAuth (board card 4B — OneDrive) ---
//
// The user's BYO Microsoft Entra "Mobile & desktop" app registration. Microsoft desktop apps are
// PUBLIC clients: PKCE auth-code with NO client secret, so only a client id is stored (there is no
// secret to ship — rule #1 holds for free). Each connected OneDrive account gets its own token blob
// under `MICROSOFT_TOKEN_ONEDRIVE_PREFIX + <email>`, mirroring the per-account Drive tokens, so
// connecting or disconnecting one account never disturbs another.
const MICROSOFT_CLIENT_ID: &str = "microsoft_oauth_client_id";
pub const MICROSOFT_TOKEN_ONEDRIVE_PREFIX: &str = "microsoft_oauth_token_onedrive::";
/// Per-account Microsoft (Outlook) Calendar token key prefix (`<prefix><email>`) — the Graph
/// `Calendars.Read` OAuth path (card 6A). Mirrors the OneDrive prefix: the same provider-level client
/// id (shared with OneDrive — no new client setup), one token blob per connected account.
pub const MICROSOFT_TOKEN_CALENDAR_PREFIX: &str = "microsoft_oauth_token_calendar::";
/// Per-account Microsoft (Outlook) Contacts token key prefix (`<prefix><email>`), the Graph
/// `Contacts.Read` sign-in. Its own item, so connecting or removing Contacts never touches the
/// account's OneDrive or Calendar sign-in.
pub const MICROSOFT_TOKEN_CONTACTS_PREFIX: &str = "microsoft_oauth_token_contacts::";
/// Per-account Outlook mail token key prefix (`<prefix><email>`): `Mail.Read`, for the Mail tab.
pub const MICROSOFT_TOKEN_MAIL_PREFIX: &str = "microsoft_oauth_token_mail::";

// --- Apple (iCloud) app-specific password ---
//
// Apple has no sign-in a desktop app can use, so PM links an Apple Account with an app-specific
// password the user makes at account.apple.com. ONE item per Apple ID (`<prefix><apple id, lowercased>`)
// holds `{"v":1,"app_password":"…"}`, and every iCloud service of that account (Contacts, Calendar,
// Mail) shares it: any app-specific password opens all of them, and Apple offers no narrower kind. It is
// deleted with the account's last iCloud service. Keychain identity, so a one-way door like the others
// (a table test pins it). There is no revoke call for it: PM deletes its copy and asks the user to
// delete the password at Apple.
pub const ICLOUD_APP_PASSWORD_PREFIX: &str = "icloud_app_password::";

/// The password of a mailbox on a server the person named (`<prefix><address, lowercased>`):
/// `{"v":1,"server":{…},"password":"…"}`. The server's name is in it because the password may go to that
/// one alone (INVARIANTS.md I-49). As one-way a door as the others.
pub const MAIL_SERVER_PASSWORD_PREFIX: &str = "mail_server_password::";

/// The per-account keychain token key (`<prefix><email>`) for a token-bearing
/// `connector_sources` (provider, service) pair — the single owner of the mapping, which the
/// connectors' `account_token_key` helpers and the wipe's key reconstruction all delegate to so
/// the strings can never drift apart. These strings are keychain identity: changing one orphans
/// every stored token (same class of one-way door as the bundle id). `None` for source kinds
/// that hold no OAuth token (Apple subscriptions, local folders). Every iCloud service of
/// an Apple ID returns the same key.
pub fn token_key_for(provider: &str, service: &str, email: &str) -> Option<String> {
    let prefix = match (provider, service) {
        ("google", "drive") => GOOGLE_TOKEN_DRIVE_PREFIX,
        ("google", "calendar") => GOOGLE_TOKEN_CALENDAR_PREFIX,
        ("google", "contacts") => GOOGLE_TOKEN_CONTACTS_PREFIX,
        ("google", "mail") => GOOGLE_TOKEN_MAIL_PREFIX,
        // One sign-in for all that may be searched live.
        ("google", "live" | "live_mail" | "live_calendar") => GOOGLE_TOKEN_LIVE_PREFIX,
        ("google", "health") => GOOGLE_TOKEN_HEALTH_PREFIX,
        ("microsoft", "onedrive") => MICROSOFT_TOKEN_ONEDRIVE_PREFIX,
        ("microsoft", "calendar") => MICROSOFT_TOKEN_CALENDAR_PREFIX,
        ("microsoft", "contacts") => MICROSOFT_TOKEN_CONTACTS_PREFIX,
        ("microsoft", "mail") => MICROSOFT_TOKEN_MAIL_PREFIX,
        ("icloud", "calendar" | "contacts" | "mail") => ICLOUD_APP_PASSWORD_PREFIX,
        ("mail_server", "mail") => MAIL_SERVER_PASSWORD_PREFIX,
        _ => return None,
    };
    Some(format!("{prefix}{email}"))
}

/// Read an Apple app-specific password's blob by its keychain key.
pub fn get_icloud_secret_for(key: &str) -> Result<Option<Secret>> {
    Ok(get(key)?.map(Secret::from))
}

/// Store an Apple app-specific password's blob under its keychain key.
pub fn set_icloud_secret_for(key: &str, value: &str) -> Result<()> {
    set(key, value)
}

/// Forget an Apple app-specific password (unlink). Absent is success, so unlinking is idempotent.
pub fn clear_icloud_secret_for(key: &str) -> Result<()> {
    delete(key)
}

// --- the person's other devices ----------------------------------------------------------------
/// The key that proves to one linked device that this is the one it was linked with
/// (`<prefix><link id>`, `linked::keep`). One for each link, and never the vault's own.
pub const LINK_KEY_PREFIX: &str = "link_key::";

pub fn get_link_key(link: &str) -> Result<Option<Secret>> {
    Ok(get(&format!("{LINK_KEY_PREFIX}{link}"))?.map(Secret::from))
}

pub fn set_link_key(link: &str, value: &str) -> Result<()> {
    set(&format!("{LINK_KEY_PREFIX}{link}"), value)
}

pub fn delete_link_key(link: &str) -> Result<()> {
    delete(&format!("{LINK_KEY_PREFIX}{link}"))
}

/// Read the blob with a named mail server's password by its keychain key.
pub fn get_mail_server_secret_for(key: &str) -> Result<Option<Secret>> {
    Ok(get(key)?.map(Secret::from))
}

pub fn set_mail_server_secret_for(key: &str, value: &str) -> Result<()> {
    set(key, value)
}

/// Forget it (the account is taken out of PM). Absent is success.
pub fn clear_mail_server_secret_for(key: &str) -> Result<()> {
    delete(key)
}

pub fn get_microsoft_client_id() -> Result<Option<String>> {
    // A blank stored id reads as absent, exactly like the OpenRouter keys: the setter now refuses
    // one, but an entry written before that guard existed must still resolve to the honest "no
    // client set" rather than a `Some("")` that makes every OAuth attempt fail opaquely.
    Ok(get(MICROSOFT_CLIENT_ID)?.filter(|v| !v.trim().is_empty()))
}

/// Store the user's BYO Microsoft client id (public client — there is no secret).
pub fn set_microsoft_client(client_id: &str) -> Result<()> {
    set(MICROSOFT_CLIENT_ID, client_id)
}

/// Forget the Microsoft client id (used when the user clears the connector).
pub fn clear_microsoft_client() -> Result<()> {
    delete(MICROSOFT_CLIENT_ID)
}

/// Read a per-account Microsoft OAuth token blob by its keychain key.
pub fn get_microsoft_token_for(key: &str) -> Result<Option<Secret>> {
    Ok(get(key)?.map(Secret::from))
}

/// Store a per-account Microsoft OAuth token blob under its keychain key.
pub fn set_microsoft_token_for(key: &str, value: &str) -> Result<()> {
    set(key, value)
}

/// [`replace_google_token_for`], for a Microsoft account's token.
pub fn replace_microsoft_token_for(key: &str, value: &str) -> Result<bool> {
    cache().replace_if_saved(key, value)
}

/// Forget a per-account Microsoft OAuth token (disconnect that account). Absent is success, so
/// disconnect is idempotent.
pub fn clear_microsoft_token_for(key: &str) -> Result<()> {
    delete(key)
}

pub fn get_ics_feeds() -> Result<Option<Secret>> {
    Ok(get(CALENDAR_ICS_FEEDS)?.map(Secret::from))
}

pub fn set_ics_feeds(value: &str) -> Result<()> {
    set(CALENDAR_ICS_FEEDS, value)
}

/// Returns the database encryption key, generating and persisting a fresh
/// 256-bit random key on first run. The key never touches disk in plaintext.
/// Returned as a [`Secret`] so the in-memory copy is zeroized once the caller drops
/// it (as before) and can never be printed to a log or error.
pub fn get_or_create_db_key() -> Result<Secret> {
    cache().get_or_create_key(DB_KEY)
}

/// A fresh 256-bit random key, as the database takes it. Saved nowhere.
pub(crate) fn random_key() -> Result<Secret> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(bytes.as_mut_slice()).map_err(|e| Error::Other(format!("rng failure: {e}")))?;
    Ok(Secret::from(Zeroizing::new(hex::encode(*bytes))))
}

/// Delete this account's device key. The next vault that needs one gets another.
pub(crate) fn forget_device_key() -> Result<()> {
    cache().delete_known(DB_KEY, BUNDLED)
}

// --- Per-profile cache of a shareable vault's derived key (spec §2.2) ---
//
// A shareable vault's key is derived from the passphrase, but after the first
// successful unlock in a profile we cache it in THAT profile's own keychain so the
// passphrase is needed only the first time (or on a new device, or if the cache is
// lost). Keyed by the vault's stable id — not its path, which can move — so two
// profiles pointing at the same shared folder each cache independently, and no profile
// ever reads another's keychain.

fn vault_key_entry(vault_id: &str) -> String {
    format!("vault_key::{vault_id}")
}

/// The ids of every vault this profile has cached a key for, as a JSON array in the keychain.
///
/// It exists because the keychain cannot be enumerated: a wipe deletes exactly the keys it can
/// NAME, and it used to reconstruct only the *currently resolved* vault's id. Every other cached
/// key outlived "Remove PM data" — a shared vault the profile adopted and then detached from
/// keeps its cache deliberately (for a silent rejoin), so its raw SQLCipher master key survived
/// an explicit erase-everything, for a vault that may still exist in a shared folder. This
/// registry is the list of names the wipe needs.
const VAULT_KEY_IDS: &str = "vault_key_ids";

/// Add an id to a registry list, deduplicated and sorted. Pure — the string handling is the part
/// that can be wrong, and it is the part the keychain can't be tested against.
fn with_id(ids: &[String], vault_id: &str) -> Vec<String> {
    let mut out: Vec<String> = ids.to_vec();
    if !out.iter().any(|i| i == vault_id) {
        out.push(vault_id.to_string());
    }
    out.sort();
    out
}

/// Remove an id from a registry list. Pure.
fn without_id(ids: &[String], vault_id: &str) -> Vec<String> {
    ids.iter().filter(|i| *i != vault_id).cloned().collect()
}

/// What the registry should say next, or `None` to leave it alone. A list that couldn't be `read` isn't an
/// empty one: writing over it would lose the name of every other key, and a key that was kept for a folder
/// is found by nothing else. Pure.
fn next_ids(read: Result<Option<String>>, vault_id: &str, present: bool) -> Option<Vec<String>> {
    let raw = read.ok()?;
    let ids: Vec<String> = raw
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let next = if present {
        with_id(&ids, vault_id)
    } else {
        without_id(&ids, vault_id)
    };
    (next != ids).then_some(next)
}

/// This profile's cached derived key for a shareable vault, if it has unlocked it before.
pub fn get_cached_vault_key(vault_id: &str) -> Result<Option<Secret>> {
    let mut cache = cache();
    let value = cache.get(&vault_key_entry(vault_id))?;
    // Self-heal: a key cached before the registry existed is still real, and a successful read
    // is proof it is there. This is how pre-existing installs become wipeable without a migration.
    if value.is_some() {
        cache.remember_vault_id(vault_id, true);
    }
    Ok(value.map(Secret::from))
}

/// Cache the derived key (64-hex) for a shareable vault in this profile's keychain.
pub fn set_cached_vault_key(vault_id: &str, key_hex: &str) -> Result<()> {
    cache().cache_vault_key(vault_id, key_hex)
}

/// Forget this profile's cached key for a vault ("forget passphrase on this device").
pub fn clear_cached_vault_key(vault_id: &str) -> Result<()> {
    let mut cache = cache();
    cache.delete(&vault_key_entry(vault_id))?;
    cache.remember_vault_id(vault_id, false);
    Ok(())
}

/// Every vault id this profile has ever cached a key for, for the wipe's key reconstruction.
/// Best-effort: the caller unions this with the ids it can resolve from disk, so a lost registry
/// degrades to the old behaviour rather than skipping the current vault.
pub fn known_cached_vault_ids() -> Vec<String> {
    cache().vault_ids()
}

// --- The key of a vault that is put aside (`vault::kept`, `vault::old`) ---
//
// Putting a vault aside touches no key. One that opens with this account's device key goes on doing so,
// since the next vault uses the same; any other has its key under its id. But there it isn't safe: a
// backup of the same vault that is restored later brings the id back and writes its own key over it, and
// making that one private clears it. So such a key is kept a second time, for the folder, and goes with
// the folder. Not for a vault with a passphrase, which opens with that (`vault::old::keep_their_keys`).

/// What the second one is kept under: an id in the registry like any other, so that a wipe can name it.
fn kept_id(vault_id: &str, folder: &str) -> String {
    format!("{vault_id}::{folder}")
}

/// Which of `ids` were kept for `folder`. Pure.
fn kept_for_folder(ids: &[String], folder: &str) -> Vec<String> {
    let is_for = |id: &&String| id.rsplit_once("::").is_some_and(|(_, of)| of == folder);
    ids.iter().filter(is_for).cloned().collect()
}

/// Which of `ids` hold a key that the vault `vault_id` had. Pure.
fn kept_of_vault(ids: &[String], vault_id: &str) -> Vec<String> {
    let beginning = kept_id(vault_id, "");
    let is_of = |id: &&String| id.starts_with(&beginning);
    ids.iter().filter(is_of).cloned().collect()
}

/// Keep the key of the vault `vault_id` for the `folder` it was put in, if it has one of its own and that
/// hasn't been done.
pub fn keep_vault_key_for(vault_id: &str, folder: &str) -> Result<()> {
    let id = kept_id(vault_id, folder);
    let mut cache = cache();
    if cache.get(&vault_key_entry(&id))?.is_some() {
        // Its name can have fallen off the list, and a wipe goes by the list.
        cache.remember_vault_id(&id, true);
        return Ok(());
    }
    let its_own = cache.get_known(&vault_key_entry(vault_id), BUNDLED)?;
    match its_own.map(Zeroizing::new) {
        Some(key) => cache.keep_under(&id, &key),
        None => Ok(()),
    }
}

/// Forget what was kept for `folder`, whose files are being deleted.
pub fn forget_vault_key_for(folder: &str) -> Result<()> {
    let mut cache = cache();
    for id in kept_for_folder(&cache.vault_ids_for_sure()?, folder) {
        cache.delete_known(&vault_key_entry(&id), BUNDLED)?;
        cache.remember_vault_id(&id, false);
    }
    Ok(())
}

/// The keys that were kept for folders the vault `vault_id` was put in.
pub fn kept_vault_keys(vault_id: &str) -> Vec<Secret> {
    cache().kept_keys(vault_id)
}

/// The vault `vault_id` is back in its place and opens with `key`, one of those: it is the vault's own
/// again. What is there instead by now can be the only key of another copy of it, so that is kept too.
pub fn go_back_to_vault_key(vault_id: &str, key: &Secret) -> Result<()> {
    let mut cache = cache();
    let there = cache.get_known(&vault_key_entry(vault_id), BUNDLED)?;
    if let Some(other) = there.map(Zeroizing::new) {
        cache.keep_beside(vault_id, &other)?;
    }
    cache.cache_vault_key(vault_id, key.expose())
}

/// Keep `key` for another copy of the vault `vault_id` that nothing here knows the place of.
pub(crate) fn keep_beside(vault_id: &str, key: &Secret) -> Result<()> {
    cache().keep_beside(vault_id, key.expose())
}

/// Keep this account's device key for the `folder` that the vault `vault_id` was put in, if there is one and
/// nothing is kept for that folder yet.
pub(crate) fn keep_device_key_for(vault_id: &str, folder: &str) -> Result<()> {
    let id = kept_id(vault_id, folder);
    let mut cache = cache();
    if cache.get_known(&vault_key_entry(&id), BUNDLED)?.is_some() {
        return Ok(());
    }
    match cache.get_known(DB_KEY, BUNDLED)?.map(Zeroizing::new) {
        Some(key) => cache.keep_under(&id, &key),
        None => Ok(()),
    }
}

// --- The key a vault is about to have (`vault::clean_up`) ---

/// What it is kept as until it is the vault's own: like one that was kept for a folder, so that a wipe names
/// it and a launch tries it ([`kept_vault_keys`]). No folder PM makes has this name.
const NEXT: &str = "next";

/// Save the key that the vault `vault_id` is about to be put under, and make certain that it is there: it is
/// the only way into the vault from then on.
pub(crate) fn set_next_vault_key(vault_id: &str, key: &Secret) -> Result<()> {
    let id = kept_id(vault_id, NEXT);
    cache().keep_under(&id, key.expose())?;
    #[cfg(not(test))]
    if !is_in_the_keychain(&vault_key_entry(&id), key)? {
        return Err(Error::Other(
            "PM couldn't save the new key in your system's keychain, so nothing was changed."
                .into(),
        ));
    }
    Ok(())
}

/// Whether the system gives `value` back for `name`, past what PM remembers of it. Tests have no keychain
/// that does.
#[cfg(not(test))]
fn is_in_the_keychain(name: &str, value: &Secret) -> Result<bool> {
    let there = if BUNDLED {
        let raw = kc_get(BUNDLE_KEY)?.map(Zeroizing::new);
        let mut all = raw.and_then(|raw| decode_bundle(&raw)).unwrap_or_default();
        all.remove(name)
    } else {
        kc_get(name)?.map(Secret::from)
    };
    Ok(there.is_some_and(|there| there.expose() == value.expose()))
}

pub(crate) fn next_vault_key(vault_id: &str) -> Result<Option<Secret>> {
    let found = cache().get_known(&vault_key_entry(&kept_id(vault_id, NEXT)), BUNDLED)?;
    Ok(found.map(Secret::from))
}

pub(crate) fn forget_next_vault_key(vault_id: &str) -> Result<()> {
    let id = kept_id(vault_id, NEXT);
    let mut cache = cache();
    cache.delete_known(&vault_key_entry(&id), BUNDLED)?;
    cache.remember_vault_id(&id, false);
    Ok(())
}

// --- Full keychain teardown ("Remove PM data" → OS keychain, spec §6/§8.7) ---
//
// Delete EVERY secret PM has ever written under the `org.itsatlas.pm` service. The OS
// keychain can't be enumerated (the crate looks up by exact key), so this is the single
// authoritative list of what PM stores: the fixed keys are named here, and the dynamic
// per-account / per-vault keys are reconstructed from ids the caller reads out of the DB
// before the store is torn down. Every delete is idempotent (absent = success), so a
// partial install (never connected a Drive account, etc.) wipes cleanly with no errors.

/// The fixed (non-parameterised) keychain keys PM writes. Keep in sync with the `const`s above —
/// a new fixed secret must be added here or it would survive a "remove everything" wipe.
const FIXED_KEYS: &[&str] = &[
    OPENROUTER_KEY,
    OPENROUTER_BACKGROUND_KEY,
    OPENAI_KEY,
    GEMINI_KEY,
    ANTHROPIC_KEY,
    BRAVE_SEARCH_KEY,
    ELEVENLABS_KEY,
    LOCAL_LLM_ENDPOINT_TOKEN,
    DB_KEY,
    BACKUP_PASSPHRASE,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_LIVE_CLIENT_ID,
    GOOGLE_LIVE_CLIENT_SECRET,
    GOOGLE_TOKEN,          // legacy shared token (pre per-service)
    GOOGLE_TOKEN_CALENDAR, // legacy fixed calendar token (pre per-account)
    CALENDAR_ICS_FEEDS,
    MICROSOFT_CLIENT_ID,
    // The registry of cached-vault-key ids. It names other entries, so it goes LAST in spirit:
    // the caller reads it (via `known_cached_vault_ids`) to build the wipe list before any
    // deletion runs, and then it is deleted like any other secret PM wrote.
    VAULT_KEY_IDS,
];

/// Every keychain key a wipe must delete: the fixed keys, then the dynamic per-account /
/// per-vault keys reconstructed from ids the caller read out of the DB (in the same order the
/// wipe applied them). Split out of [`wipe_all_secrets`] so the key-list construction — the
/// correctness surface, where a forgotten fixed key or a wrong `::` prefix would leave a secret
/// behind — is unit-testable without touching the live OS keychain.
fn all_secret_keys(
    token_keys: &[String],
    google_client_emails: &[String],
    vault_ids: &[String],
) -> Vec<String> {
    let mut keys: Vec<String> = FIXED_KEYS.iter().map(|k| (*k).to_string()).collect();
    keys.extend(token_keys.iter().cloned());
    for email in google_client_emails {
        // Every spelling the client may sit under: lowercased since 3.139.8, exact before.
        for spelling in own_client_spellings(email) {
            keys.push(format!("{GOOGLE_CLIENT_ID_PREFIX}{spelling}"));
            keys.push(format!("{GOOGLE_CLIENT_SECRET_PREFIX}{spelling}"));
        }
    }
    for id in vault_ids {
        keys.push(vault_key_entry(id));
    }
    // One Apple ID's Calendar and Contacts rows name the same keychain item, so a key can come twice;
    // the wipe deletes each once, in the order first met.
    let mut seen = std::collections::HashSet::new();
    keys.retain(|k| seen.insert(k.clone()));
    keys
}

/// Delete every PM secret from the OS keychain, returning how many entries were actually present and
/// removed. `token_keys` are the fully-formed per-account OAuth token keys the caller built from
/// connected accounts (Drive/Calendar/OneDrive/Outlook — via the public `*_PREFIX` constants);
/// `google_client_emails` are accounts that carry their OWN Google client (Advanced-Protection);
/// `vault_ids` are vaults whose derived key this profile has cached. Best-effort: a failure on one
/// entry never aborts the rest — this runs when the user is deliberately erasing PM, so "delete as
/// much as possible" is the right posture.
pub fn wipe_all_secrets(
    token_keys: &[String],
    google_client_emails: &[String],
    vault_ids: &[String],
) -> usize {
    let mut deleted = 0usize;
    // Held from the first delete to the clear: a save in between would write the cached secrets back.
    let mut held = cache();

    {
        // Delete one entry, counting it only if it was actually there. An error (rare — the
        // credential store being unavailable) is swallowed so a single stubborn entry can't abort
        // the whole wipe.
        let mut wipe = |key: &str| {
            if let Ok(entry) = entry(key) {
                if entry.delete_credential().is_ok() {
                    deleted += 1;
                }
            }
        };

        // Both storage shapes in one pass: the bundle item (every secret at once where PM bundles,
        // or an un-adopted leftover where it doesn't), then every named key on its own. Absent =
        // success throughout, so whichever shape this install uses, the other costs one no-op.
        wipe(BUNDLE_KEY);
        for key in all_secret_keys(token_keys, google_client_emails, vault_ids) {
            wipe(&key);
        }
    }

    // Drop the in-memory copies so nothing can be read back from the cache after the erase.
    held.clear();

    deleted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_secret_keys_covers_every_fixed_key() {
        let keys = all_secret_keys(&[], &[], &[]);
        for fixed in FIXED_KEYS {
            assert!(
                keys.iter().any(|k| k == fixed),
                "fixed key {fixed} must be in the wipe list"
            );
        }
        assert_eq!(
            keys.len(),
            FIXED_KEYS.len(),
            "with nothing connected the wipe list is exactly the fixed keys"
        );
    }

    /// A linked Contacts account's token key comes from the one mapping, so the wipe, the disconnects
    /// and the connectors can't spell it two ways.
    #[test]
    fn a_contacts_token_has_its_own_key() {
        let key = token_key_for("google", "contacts", "me@example.com").unwrap();
        assert_eq!(key, "google_oauth_token_contacts::me@example.com");
        assert_ne!(
            Some(key.clone()),
            token_key_for("google", "calendar", "me@example.com")
        );
        assert_ne!(
            Some(key.clone()),
            token_key_for("google", "drive", "me@example.com")
        );
        // Microsoft's is one of its own as well: no two services of an account share a sign-in.
        assert_eq!(
            token_key_for("microsoft", "contacts", "me@example.com").as_deref(),
            Some("microsoft_oauth_token_contacts::me@example.com")
        );
        // That the wipe takes it is pinned in wipe::tests, through the connector row.
    }

    /// An Apple ID's password is ONE keychain item for every iCloud service, under a prefix that is a
    /// one-way door (a stored item that no longer matches is a password PM can't find).
    #[test]
    fn an_apple_password_has_one_key_for_every_service() {
        assert_eq!(ICLOUD_APP_PASSWORD_PREFIX, "icloud_app_password::");
        let contacts = token_key_for("icloud", "contacts", "ramit@example.org").unwrap();
        assert_eq!(contacts, "icloud_app_password::ramit@example.org");
        for service in ["calendar", "mail"] {
            assert_eq!(
                token_key_for("icloud", service, "ramit@example.org").as_ref(),
                Some(&contacts)
            );
        }
        // Neither service of another provider, nor a service iCloud doesn't have, gets one.
        assert_eq!(token_key_for("icloud", "drive", "ramit@example.org"), None);
        assert_eq!(
            token_key_for("apple", "calendar", "ramit@example.org"),
            None
        );
        assert_eq!(
            token_key_for("google", "contacts", "ramit@example.org").unwrap(),
            "google_oauth_token_contacts::ramit@example.org"
        );
        assert_eq!(
            token_key_for("google", "mail", "mia@example.org").unwrap(),
            "google_oauth_token_mail::mia@example.org"
        );
        assert_eq!(
            token_key_for("google", "health", "mia@example.org").unwrap(),
            "google_oauth_token_health::mia@example.org"
        );
        assert_eq!(
            token_key_for("microsoft", "mail", "mia@example.org").unwrap(),
            "microsoft_oauth_token_mail::mia@example.org"
        );
        assert_eq!(
            token_key_for("mail_server", "mail", "mia@example.org").unwrap(),
            "mail_server_password::mia@example.org"
        );
    }

    #[test]
    fn the_wipe_list_holds_an_apple_password_once_however_many_services_name_it() {
        let key = token_key_for("icloud", "contacts", "ramit@example.org").unwrap();
        let keys = all_secret_keys(&[key.clone(), key.clone()], &[], &[]);
        assert_eq!(keys.iter().filter(|k| **k == key).count(), 1);
        // The fixed keys keep their order, and the rest follow.
        assert_eq!(keys.last(), Some(&key));
    }

    #[test]
    fn all_secret_keys_reconstructs_the_dynamic_keys() {
        let token_keys = vec![
            format!("{GOOGLE_TOKEN_DRIVE_PREFIX}a@x.com"),
            format!("{GOOGLE_TOKEN_CALENDAR_PREFIX}b@y.com"),
        ];
        let emails = vec!["ap@x.com".to_string()];
        let vaults = vec!["vault-123".to_string()];
        let keys = all_secret_keys(&token_keys, &emails, &vaults);

        // Per-account OAuth token keys pass through verbatim.
        assert!(keys.contains(&format!("{GOOGLE_TOKEN_DRIVE_PREFIX}a@x.com")));
        assert!(keys.contains(&format!("{GOOGLE_TOKEN_CALENDAR_PREFIX}b@y.com")));
        // A BYO-client account's id + secret carry the exact `::`-suffixed prefixes.
        assert!(keys.contains(&"google_oauth_client_id::ap@x.com".to_string()));
        assert!(keys.contains(&"google_oauth_client_secret::ap@x.com".to_string()));
        // The cached vault key is `vault_key::{id}`.
        assert!(keys.contains(&"vault_key::vault-123".to_string()));

        assert_eq!(
            keys.len(),
            FIXED_KEYS.len() + token_keys.len() + 2 * emails.len() + vaults.len(),
            "one key per fixed + token + (id,secret) per email + vault"
        );
    }

    /// An account's own client is saved under its lowercased email, but one saved before that rule
    /// may sit under the exact spelling a connector used; reads fall back to it and a wipe removes
    /// both.
    #[test]
    fn an_own_client_is_found_and_wiped_under_either_spelling() {
        assert_eq!(
            own_client_spellings("ap@x.com"),
            vec!["ap@x.com".to_string()]
        );
        assert_eq!(
            own_client_spellings("Ap@X.com"),
            vec!["ap@x.com".to_string(), "Ap@X.com".to_string()]
        );
        let keys = all_secret_keys(&[], &["Ap@X.com".to_string()], &[]);
        for key in [
            "google_oauth_client_id::ap@x.com",
            "google_oauth_client_secret::ap@x.com",
            "google_oauth_client_id::Ap@X.com",
            "google_oauth_client_secret::Ap@X.com",
        ] {
            assert!(
                keys.contains(&key.to_string()),
                "{key} missing from the wipe list"
            );
        }
    }

    #[test]
    fn the_cached_key_registry_is_in_the_wipe_list() {
        // The registry names the per-vault keys, so a wipe that forgot it would leave a list of
        // exactly which vaults this profile once held keys for — after "remove everything".
        assert!(all_secret_keys(&[], &[], &[]).contains(&VAULT_KEY_IDS.to_string()));
    }

    #[test]
    fn the_direct_provider_keys_are_in_the_wipe_list() {
        // A key the person typed for their own provider must go with "remove everything", or it
        // would keep working after the person was told the vault was wiped.
        assert!(all_secret_keys(&[], &[], &[]).contains(&OPENAI_KEY.to_string()));
        assert!(all_secret_keys(&[], &[], &[]).contains(&ELEVENLABS_KEY.to_string()));
        assert!(all_secret_keys(&[], &[], &[]).contains(&GEMINI_KEY.to_string()));
        assert!(all_secret_keys(&[], &[], &[]).contains(&ANTHROPIC_KEY.to_string()));
    }

    /// The Brave key goes with "remove everything" too, and its name is keychain identity: renaming it
    /// would leave the saved key behind where neither PM nor the wipe can name it.
    #[test]
    fn the_brave_search_key_is_in_the_wipe_list() {
        assert!(all_secret_keys(&[], &[], &[]).contains(&"brave_search_api_key".to_string()));
    }

    #[test]
    fn a_blank_key_reads_as_absent() {
        // A guard that only checks for `Some` would pass on "   " and send an empty bearer.
        assert!(present(None).is_none());
        assert!(present(Some(String::new())).is_none());
        assert!(present(Some("  \t\n".into())).is_none());
        assert!(present(Some("sk-real".into())).is_some());
        // A Google key reads the same way: blank is absent, a real one is present.
        assert!(present(Some("   ".into())).is_none());
        assert!(present(Some(format!("AIza{}", "x".repeat(35)))).is_some());
        // An Anthropic key reads the same way.
        assert!(present(Some(format!("sk-ant-api03-{}", "x".repeat(40)))).is_some());
    }

    #[test]
    fn registry_ids_dedupe_sort_and_remove() {
        // The keychain has no test shim, so the string handling — the only part that can be
        // wrong — is pure and tested here.
        let ids = with_id(&[], "v2");
        assert_eq!(ids, vec!["v2".to_string()]);
        let ids = with_id(&ids, "v1");
        assert_eq!(ids, vec!["v1".to_string(), "v2".to_string()], "sorted");
        assert_eq!(with_id(&ids, "v1"), ids, "re-adding an id is a no-op");
        assert_eq!(without_id(&ids, "v1"), vec!["v2".to_string()]);
        assert_eq!(
            without_id(&ids, "nope"),
            ids,
            "removing an absent id is a no-op"
        );
        assert!(without_id(&without_id(&ids, "v1"), "v2").is_empty());
    }

    /// A keychain that didn't answer once must not cost the names of the other keys.
    #[test]
    fn a_registry_that_could_not_be_read_is_not_written_over() {
        let refused = || Err(Error::Other("the keychain is shut".into()));
        assert_eq!(next_ids(refused(), "v2", true), None);
        assert_eq!(next_ids(refused(), "v2", false), None);
        let ids = |names: &[&str]| Some(names.iter().map(|n| n.to_string()).collect::<Vec<_>>());
        let read = || Ok(Some(r#"["v1"]"#.to_string()));
        assert_eq!(next_ids(read(), "v2", true), ids(&["v1", "v2"]));
        assert_eq!(next_ids(read(), "v1", false), ids(&[]));
        assert_eq!(next_ids(read(), "v1", true), None, "it says so already");
        assert_eq!(next_ids(Ok(None), "v1", true), ids(&["v1"]));
        // One that makes no sense says nothing, so there is nothing in it to lose.
        assert_eq!(next_ids(Ok(Some("[\"v1".into())), "v2", true), ids(&["v2"]));
    }

    /// The key of a vault that is put aside is kept for the folder as well, under a name the wipe knows and
    /// that is found again by the folder (to forget it) and by the vault (to open it).
    #[test]
    fn a_key_kept_for_a_folder_is_found_by_the_folder_and_by_the_vault() {
        let (one, two) = (
            "vault-put-aside-2026-12-24-1",
            "vault-copy-kept-2026-12-24-1",
        );
        let mut ids = vec!["v1".to_string(), "v2".to_string()];
        for (vault, folder) in [("v1", one), ("v2", two), ("v1", "1")] {
            ids = with_id(&ids, &kept_id(vault, folder));
        }
        assert_eq!(kept_for_folder(&ids, one), [format!("v1::{one}")]);
        assert_eq!(kept_for_folder(&ids, two), [format!("v2::{two}")]);
        assert!(kept_for_folder(&ids, "v1").is_empty(), "a vault's own key");
        assert_eq!(
            kept_of_vault(&ids, "v1"),
            ["v1::1".to_string(), format!("v1::{one}")]
        );
        assert!(kept_of_vault(&ids, "v").is_empty());
        let wiped = all_secret_keys(&[], &[], &ids);
        for id in &ids {
            assert!(wiped.contains(&format!("vault_key::{id}")), "{id}");
        }
    }

    /// The same through the cache, in the order it can happen: kept for the folder, another key under the
    /// vault's id, its own again, and forgotten with the folder. There is an end to the wait because the
    /// cache's lock can't be taken twice: a step that does waits for itself.
    #[cfg(not(windows))]
    #[test]
    fn a_key_is_kept_for_a_folder_used_again_and_forgotten() {
        pretend_keychain();
        let (done, end) = std::sync::mpsc::channel();
        let steps = std::thread::spawn(move || {
            let (vault, folder) = ("a-vault-of-this-test", "vault-put-aside-2026-12-24-1");
            let (its_own, another) = ("22".repeat(32), "33".repeat(32));
            let under_its_id = || get_cached_vault_key(vault).unwrap().unwrap();
            let kept = || -> Vec<String> {
                let keys = kept_vault_keys(vault);
                keys.iter().map(|key| key.expose().to_owned()).collect()
            };
            keep_vault_key_for(vault, folder).unwrap();
            assert!(kept().is_empty(), "it opens with the device key");

            set_cached_vault_key(vault, &its_own).unwrap();
            keep_vault_key_for(vault, folder).unwrap();
            assert_eq!(kept(), [&*its_own]);
            assert_eq!(under_its_id().expose(), its_own, "and it stays there");

            set_cached_vault_key(vault, &another).unwrap();
            keep_vault_key_for(vault, folder).unwrap();
            assert_eq!(kept(), [&*its_own], "the first is the folder's");

            go_back_to_vault_key(vault, &Secret::from(its_own.as_str())).unwrap();
            assert_eq!(under_its_id().expose(), its_own);
            assert!(kept().contains(&another), "a copy may need that one");

            forget_vault_key_for(folder).unwrap();
            assert_eq!(kept(), [another]);
            assert!(!known_cached_vault_ids()
                .iter()
                .any(|id| id.contains(folder)));
            assert_eq!(under_its_id().expose(), its_own, "not the folder's to take");
            let _ = done.send(());
        });
        let waited = end.recv_timeout(std::time::Duration::from_secs(60));
        assert_ne!(
            waited,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout),
            "a step waits for the cache's lock while it has it"
        );
        if let Err(panic) = steps.join() {
            std::panic::resume_unwind(panic);
        }
    }

    #[test]
    fn all_secret_keys_has_no_duplicates() {
        let keys = all_secret_keys(
            &[format!("{GOOGLE_TOKEN_DRIVE_PREFIX}a@x.com")],
            &["ap@x.com".to_string()],
            &["v1".to_string()],
        );
        let mut deduped = keys.clone();
        deduped.sort();
        deduped.dedup();
        assert_eq!(
            deduped.len(),
            keys.len(),
            "the wipe list must not delete the same key twice"
        );
    }

    // --- The bundle codec: the one piece the keychain can't be tested against, so it's pure ---
    //
    // Deliberately generic, non-secret-shaped fixtures so the repo's gitleaks rules don't fire.

    #[test]
    fn bundle_round_trips_every_entry() {
        let mut m = HashMap::new();
        m.insert(
            "db_encryption_key".to_string(),
            Secret::from("aa00bb11cc22"),
        );
        m.insert(
            "google_oauth_token_calendar::a@x.com".to_string(),
            Secret::from("value-under-test-0002"),
        );
        let encoded = encode_bundle(&m);
        let decoded = decode_bundle(&encoded).expect("our own output must parse");
        assert_eq!(decoded.len(), 2);
        assert_eq!(
            decoded.get("db_encryption_key").unwrap().expose(),
            "aa00bb11cc22"
        );
        assert_eq!(
            decoded
                .get("google_oauth_token_calendar::a@x.com")
                .unwrap()
                .expose(),
            "value-under-test-0002"
        );
    }

    #[test]
    fn a_corrupt_bundle_is_never_mistaken_for_an_empty_one() {
        // THE distinction this module now turns on. An empty bundle means "no secrets stored"; an
        // unparseable one means "secrets we cannot see". Flattening the second into the first is
        // what let a fresh DB key be minted over a perfectly good vault.
        assert!(
            decode_bundle("").is_none(),
            "empty string is not valid JSON"
        );
        assert!(decode_bundle("not valid json {{{").is_none());
        assert!(decode_bundle("[1,2,3]").is_none(), "wrong shape is corrupt");
        assert!(decode_bundle("null").is_none());
        assert!(decode_bundle(r#"{"k":123}"#).is_none(), "non-string value");

        // ...whereas a genuinely empty map parses, and is trusted.
        assert_eq!(decode_bundle("{}").map(|b| b.len()), Some(0));
    }

    #[test]
    fn an_empty_map_encodes_to_an_empty_object() {
        let empty: HashMap<String, Secret> = HashMap::new();
        assert_eq!(encode_bundle(&empty).as_str(), "{}");
        assert!(decode_bundle(&encode_bundle(&empty)).unwrap().is_empty());
    }

    #[test]
    fn only_an_untrusted_bundle_makes_absent_ambiguous() {
        // The guard on the irreversible mint, as a truth table.
        assert!(absent_is_ambiguous_for(true, BundleState::Untrusted));
        assert!(
            !absent_is_ambiguous_for(true, BundleState::Trusted),
            "a clean read means absent really is absent — first run must still mint a key"
        );
        assert!(!absent_is_ambiguous_for(true, BundleState::Unread));
        // Off the bundled platform each secret is its own item, so nothing can be hidden by a
        // damaged bundle and the mint must never be blocked.
        for state in [
            BundleState::Unread,
            BundleState::Trusted,
            BundleState::Untrusted,
        ] {
            assert!(
                !absent_is_ambiguous_for(false, state),
                "per-item storage is never ambiguous ({state:?})"
            );
        }
    }

    #[test]
    fn an_unreadable_bundle_is_never_written_over() {
        // `persist` must refuse before it reaches the keychain, so the bytes we failed to read stay
        // put for a restore. Only the refusing direction is asserted: the accepting one would write
        // to the real OS keychain, which these tests deliberately never touch.
        let mut cache = SecretCache {
            bundle: BundleState::Untrusted,
            ..Default::default()
        };
        cache.present.insert("k".into(), Secret::from("v"));
        assert!(
            cache.persist().is_err(),
            "a partial view must not replace the real item"
        );
    }

    #[test]
    fn an_unreadable_bundle_never_says_the_server_token_is_gone() {
        // The Local AI tab's reset (#445), Forget token and Disconnect clear the endpoint token, and
        // the reset footer asks whether one is saved. On macOS, after a bundle read that was refused
        // or wouldn't parse, `get` answered "absent" for a token it couldn't see and `delete`
        // answered "done" without being able to rewrite the item holding it: the reset reported
        // success, the footer said the tab was at its defaults, and the token came back on the next
        // launch that could read the bundle — paired with whichever server was connected next.
        // Only the refusing direction is asserted: the accepting one reaches the real OS keychain.
        let mut cache = SecretCache {
            loaded: true,
            bundle: BundleState::Untrusted,
            ..Default::default()
        };
        let readout = cache.get_known(LOCAL_LLM_ENDPOINT_TOKEN, true);
        assert!(
            readout.is_err(),
            "\"can't tell\" must never read as \"none saved\""
        );
        let cleared = cache.delete_known(LOCAL_LLM_ENDPOINT_TOKEN, true);
        assert!(
            cleared.is_err(),
            "a token PM couldn't remove must not be reported gone"
        );
        assert_eq!(
            cleared.unwrap_err().to_string(),
            readout.unwrap_err().to_string()
        );
        // And the refusal changed nothing: in particular the name is not now recorded as proven
        // absent, which is what the plain `delete` does and every later read then believes.
        assert!(cache.absent.is_empty());
        assert!(cache.present.is_empty());
        assert_eq!(cache.bundle, BundleState::Untrusted);
        // Only that state refuses: a clean read, or a platform where each secret is its own item,
        // knows what it holds.
        for (bundled, state) in [
            (true, BundleState::Trusted),
            (false, BundleState::Untrusted),
            (false, BundleState::Trusted),
        ] {
            let cache = SecretCache {
                loaded: true,
                bundle: state,
                ..Default::default()
            };
            assert!(
                cache.absence_is_known(bundled).is_ok(),
                "bundled={bundled}, {state:?}"
            );
        }
    }

    #[test]
    fn clearing_the_cache_forgets_that_the_bundle_was_unreadable() {
        // The wipe deletes the bundle item, which removes the very reason "absent" was ambiguous.
        // If `clear` left the state Untrusted, the fresh vault replacing it could never mint a key
        // and the recovery path would dead-end.
        let mut cache = SecretCache {
            loaded: true,
            bundle: BundleState::Untrusted,
            ..Default::default()
        };
        cache.absent.insert("k".into());
        cache.present.insert("j".into(), Secret::from("v"));
        cache.clear();
        assert_eq!(cache.bundle, BundleState::Unread);
        assert!(!cache.loaded);
        assert!(cache.present.is_empty() && cache.absent.is_empty());
        assert!(
            !absent_is_ambiguous_for(true, cache.bundle),
            "a wiped keychain must be mintable again"
        );
    }

    #[test]
    fn an_explicit_retry_re_arms_a_failed_keychain_read() {
        // The dead end: `load` burns its one attempt BEFORE reading, so a denied macOS prompt left
        // the process Untrusted with `loaded` still true. Every later read — including the boot open
        // behind the Retry button the error message points at — returned from the latch without
        // touching the keychain, so Retry could never succeed however many times it was pressed.
        let mut cache = SecretCache {
            loaded: true,
            bundle: BundleState::Untrusted,
            ..Default::default()
        };
        cache.absent.insert("db_key".into());
        cache.rearm_if_untrusted();
        assert!(
            !cache.loaded,
            "the next read must actually reach the keychain"
        );
        assert_eq!(cache.bundle, BundleState::Unread);
        assert!(
            cache.absent.is_empty(),
            "an absence concluded from a read that never happened must not survive the retry"
        );
    }

    #[test]
    fn re_arming_leaves_a_healthy_cache_untouched() {
        // The other half of the guarantee: re-arming must not become a second way to re-prompt.
        // A clean read is final — a Retry after a SUCCESSFUL load has nothing to re-read, and
        // dropping `present` here would send the next accessor back to the keychain for a
        // consent dialog the user already answered. That is the #485/#536 storm.
        for state in [BundleState::Trusted, BundleState::Unread] {
            let mut cache = SecretCache {
                loaded: true,
                bundle: state,
                ..Default::default()
            };
            cache.present.insert("db_key".into(), Secret::from("v"));
            cache.rearm_if_untrusted();
            assert!(cache.loaded, "{state:?} must keep its one-attempt latch");
            assert_eq!(cache.bundle, state);
            assert_eq!(cache.present.len(), 1, "{state:?} must keep its secrets");
        }
    }

    #[test]
    fn a_realistic_bundle_cannot_fit_in_a_windows_credential() {
        // Why [`BUNDLED`] is macOS-only, pinned as arithmetic rather than a comment. Windows caps a
        // credential blob at CRED_MAX_CREDENTIAL_BLOB_SIZE = 2560 bytes, and the keyring crate stores
        // a password as UTF-16 — so the ceiling is 1280 characters for the WHOLE item. The set below
        // is an ordinary install (a key for the AI, one Google account, calendar and Drive) and it
        // lands around 1360: past the limit, and not by a comfortable margin either — every further
        // account only adds. That is the write Windows refused, taking connecting a Drive account
        // with it.
        //
        // Filler values, sized like the real thing but meaningless (so the repo's secret scanners
        // have nothing to find).
        const WINDOWS_MAX_UTF16: usize = 2560 / 2;
        let token = |scope: &str| {
            format!(
                r#"{{"access_token":"{}","refresh_token":"{}","expiry":1900000000,"scope":"{scope}"}}"#,
                "a".repeat(220),
                "b".repeat(103),
            )
        };
        let mut m = HashMap::new();
        m.insert(
            "db_encryption_key".to_string(),
            Secret::from("0".repeat(64)),
        );
        m.insert(
            "openrouter_api_key".to_string(),
            Secret::from("e".repeat(73)),
        );
        m.insert(
            "google_oauth_client_id".to_string(),
            Secret::from("c".repeat(72)),
        );
        m.insert(
            "google_oauth_client_secret".to_string(),
            Secret::from("d".repeat(35)),
        );
        m.insert(
            "google_oauth_token_calendar::someone@example.com".to_string(),
            Secret::from(token("https://www.googleapis.com/auth/calendar.readonly")),
        );
        m.insert(
            "google_oauth_token_drive::someone@example.com".to_string(),
            Secret::from(token("https://www.googleapis.com/auth/drive.readonly")),
        );

        let bundled = encode_bundle(&m);
        assert!(
            bundled.encode_utf16().count() > WINDOWS_MAX_UTF16,
            "a bundle of everyday secrets must be shown to overflow a Windows credential"
        );
        // Per-item, nothing comes close — each secret is measured on its own.
        for (name, value) in &m {
            assert!(
                value.expose().encode_utf16().count() < WINDOWS_MAX_UTF16,
                "{name} must fit a Windows credential on its own"
            );
        }
    }

    #[test]
    fn bundle_output_is_deterministic() {
        // BTreeMap ordering keeps writes stable (idempotent-looking, and reviewable).
        let mut m = HashMap::new();
        m.insert("z_key".to_string(), Secret::from("one"));
        m.insert("a_key".to_string(), Secret::from("two"));
        m.insert("m_key".to_string(), Secret::from("three"));
        assert_eq!(encode_bundle(&m).as_str(), encode_bundle(&m).as_str());
        assert!(
            encode_bundle(&m).find("a_key").unwrap() < encode_bundle(&m).find("z_key").unwrap()
        );
    }

    /// Many at once, each with names of its own: the list a wipe goes by says exactly what is saved.
    #[cfg(not(windows))]
    #[test]
    fn keys_saved_and_forgotten_at_once_are_all_listed_right() {
        pretend_keychain();
        const THREADS: usize = 8;
        const ROUNDS: usize = 40;
        let start = std::sync::Barrier::new(THREADS);
        std::thread::scope(|scope| {
            for t in 0..THREADS {
                let start = &start;
                scope.spawn(move || {
                    start.wait();
                    for n in 0..ROUNDS {
                        let vault = format!("at-once-{t}-{n}");
                        let folder = format!("at-once-folder-{t}-{n}");
                        set_cached_vault_key(&vault, &"44".repeat(32)).unwrap();
                        keep_vault_key_for(&vault, &folder).unwrap();
                        if n % 2 == 0 {
                            forget_vault_key_for(&folder).unwrap();
                        }
                        if n % 5 == 0 {
                            clear_cached_vault_key(&vault).unwrap();
                        }
                    }
                });
            }
        });
        let mut wanted = std::collections::BTreeSet::new();
        for t in 0..THREADS {
            for n in 0..ROUNDS {
                let vault = format!("at-once-{t}-{n}");
                if n % 2 != 0 {
                    wanted.insert(kept_id(&vault, &format!("at-once-folder-{t}-{n}")));
                }
                if n % 5 != 0 {
                    wanted.insert(vault);
                }
            }
        }
        let listed: std::collections::BTreeSet<String> = known_cached_vault_ids()
            .into_iter()
            .filter(|id| id.starts_with("at-once-"))
            .collect();
        let lost = wanted.difference(&listed).count();
        let back = listed.difference(&wanted).count();
        assert_eq!((lost, back), (0, 0), "names lost, names come back");
    }

    /// Copies of one vault going back at once: no key is written over before it has been kept.
    #[cfg(not(windows))]
    #[test]
    fn going_back_at_once_loses_no_key() {
        pretend_keychain();
        for round in 0..50 {
            let vault = format!("going-back-{round}");
            let keys: Vec<String> = (0..9).map(|n| format!("{n:064}")).collect();
            set_cached_vault_key(&vault, &keys[0]).unwrap();
            let start = std::sync::Barrier::new(keys.len() - 1);
            std::thread::scope(|scope| {
                for key in &keys[1..] {
                    let (start, vault) = (&start, &vault);
                    scope.spawn(move || {
                        start.wait();
                        go_back_to_vault_key(vault, &Secret::from(key.as_str())).unwrap();
                    });
                }
            });
            let mut there = kept_vault_keys(&vault);
            there.push(get_cached_vault_key(&vault).unwrap().unwrap());
            for key in &keys {
                let found = there.iter().any(|held| held.expose() == key);
                assert!(found, "round {round}: a key is gone");
            }
        }
    }

    /// A key kept before its name fell off the list gets its name back.
    #[cfg(not(windows))]
    #[test]
    fn a_kept_key_missing_from_the_list_is_listed_again() {
        pretend_keychain();
        let (vault, folder) = ("a-vault-fallen-off", "a-folder-fallen-off");
        set_cached_vault_key(vault, &"55".repeat(32)).unwrap();
        keep_vault_key_for(vault, folder).unwrap();
        cache().remember_vault_id(&kept_id(vault, folder), false);
        keep_vault_key_for(vault, folder).unwrap();
        assert!(known_cached_vault_ids().contains(&kept_id(vault, folder)));
    }

    /// Never under [`DB_KEY`]: the cache is the whole run's, and other tests share it.
    #[cfg(not(windows))]
    #[test]
    fn a_key_made_by_many_at_once_is_one_key() {
        pretend_keychain();
        for round in 0..50 {
            let name = format!("a-new-key-of-this-test-{round}");
            let start = std::sync::Barrier::new(16);
            let made: HashSet<String> = std::thread::scope(|scope| {
                let all: Vec<_> = (0..16)
                    .map(|_| {
                        scope.spawn(|| {
                            start.wait();
                            cache()
                                .get_or_create_key(&name)
                                .unwrap()
                                .expose()
                                .to_owned()
                        })
                    })
                    .collect();
                all.into_iter().map(|t| t.join().unwrap()).collect()
            });
            assert_eq!(made.len(), 1, "round {round}");
        }
    }

    /// A refresh saves over a sign-in that is still there, and never brings a removed one back.
    #[cfg(not(windows))]
    #[test]
    fn a_removed_sign_in_is_not_saved_back() {
        pretend_keychain();
        let google = "a-google-sign-in-of-this-test";
        let microsoft = "a-microsoft-sign-in-of-this-test";
        set_google_token_for(google, "old").unwrap();
        assert!(replace_google_token_for(google, "new").unwrap());
        assert_eq!(
            get_google_token_for(google).unwrap().unwrap().expose(),
            "new"
        );
        clear_google_token_for(google).unwrap();
        assert!(!replace_google_token_for(google, "late").unwrap());
        assert!(get_google_token_for(google).unwrap().is_none());

        set_microsoft_token_for(microsoft, "old").unwrap();
        assert!(replace_microsoft_token_for(microsoft, "new").unwrap());
        clear_microsoft_token_for(microsoft).unwrap();
        assert!(!replace_microsoft_token_for(microsoft, "late").unwrap());
        assert!(get_microsoft_token_for(microsoft).unwrap().is_none());
    }

    /// A refresh needs the network and a consent the browser, so which save each uses is held by text.
    #[test]
    fn a_refresh_only_replaces_and_a_consent_saves_under_the_refresh_lock() {
        let google = include_str!("google.rs");
        let microsoft = include_str!("microsoft.rs");
        for (source, function) in [
            (google, "async fn do_refresh("),
            (google, "pub async fn pin_legacy_token("),
            (microsoft, "async fn do_refresh("),
        ] {
            let body = &source[source.find(function).unwrap()..];
            let body = &body[..body.find("\n}\n").unwrap()];
            assert!(body.contains("replace_token("), "{function}");
            assert!(!body.contains("save_token("), "{function}");
        }
        for (source, call) in [
            (google, "secrets::replace_google_token_for("),
            (microsoft, "secrets::replace_microsoft_token_for("),
        ] {
            let body = &source[source.find("fn replace_token(").unwrap()..];
            assert!(body[..body.find("\n}\n").unwrap()].contains(call), "{call}");
        }
        let body = |source: &'static str, function: &str| {
            let body = &source[source.find(function).unwrap()..];
            &body[..body.find("\n}\n").unwrap()]
        };
        let in_order = |body: &str, steps: &[&str]| {
            let mut rest = body;
            for step in steps {
                let at = rest.find(step).unwrap_or_else(|| panic!("{step}"));
                rest = &rest[at + step.len()..];
            }
        };
        in_order(
            body(microsoft, "pub async fn save_consented_token("),
            &[
                "let _guard = oauth_loopback::refresh_lock(",
                "save_token(token_key",
            ],
        );
        let calendars = include_str!("commands/calendars.rs");
        assert!(calendars.contains("microsoft::save_consented_token("));
        // Turning on editing takes the lock itself, to make the save and the choice one step.
        in_order(
            body(calendars, "pub async fn enable_outlook_editing("),
            &[
                "let _refresh = crate::oauth_loopback::refresh_lock(",
                "let conn = state.conn()?;",
                "store_unchanged(",
                "microsoft::save_token(",
                "outlook_editing::set_choice(",
            ],
        );
        assert_eq!(calendars.matches("microsoft::save_token(").count(), 1);
        // OneDrive too, for the save and the account's row.
        let connectors = include_str!("commands/connectors.rs");
        in_order(
            body(connectors, "async fn do_connect_onedrive("),
            &[
                "let _refresh = crate::oauth_loopback::refresh_lock(",
                "let conn = state.conn()?;",
                "store_unchanged(",
                "microsoft::save_token(",
                "upsert_account(",
            ],
        );
        assert_eq!(connectors.matches("microsoft::save_token(").count(), 1);
    }
}
