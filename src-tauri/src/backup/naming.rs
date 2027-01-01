// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Destination-neutral naming, validation, and retention selection for `.pmbackup` archives.
//!
//! These are the pure pieces shared by every backup destination (Proton Drive CLI,
//! Google Drive REST, a folder): how an archive is named, whether a bare name is safe to splice
//! into a remote/local path, and — given a listing — which archives to trim for keep-last-N
//! retention. The naming scheme is deliberately identical across destinations, so a vault
//! backed up to two places carries the same, attributable, chronologically-sortable names.

use chrono::{DateTime, NaiveDateTime, Utc};
use serde::Serialize;

/// Archive extension, also the retention/listing filter (only PM's own files are touched).
pub(crate) const ARCHIVE_EXT: &str = ".pmbackup";

/// How an archive's name says when it was made, in UTC.
pub(crate) const STAMP: &str = "%Y%m%dT%H%M%SZ";

/// What stands between the moment and the version of PM that made the archive. Names from before 2027
/// have neither it nor a version.
const VERSION_MARK: &str = "-v";

/// A backup archive found at a destination — surfaced to the UI's restore list. Shared by
/// every destination (Proton, Google Drive, a folder), so the restore picker renders one shape.
#[derive(Serialize)]
pub struct BackupEntry {
    pub name: String,
    /// Cleartext size in bytes, when the destination reported it.
    pub size: Option<u64>,
}

/// This vault's stable archive-name prefix, so retention only ever considers archives THIS vault
/// created — never another device/vault sharing the same account + folder. The vault id is
/// reduced to `[A-Za-z0-9]` so it is a safe path segment.
pub(crate) fn archive_prefix(vault_id: &str) -> String {
    let id: String = vault_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    format!("pm-backup-{id}-")
}

/// The archive file name for a backup of `vault_id` taken at `stamp` (a compact, filesystem- and
/// URL-safe UTC stamp `YYYYMMDDTHHMMSSZ`) by the PM of `app_version`. Carries the vault id so archives are
/// attributable and retention is per-vault; the stamp comes before the version, so same-vault names sort by
/// when they were made, those without a version among them. The version is its three numbers ("3.420.0" of
/// "3.420.0-alpha"); the manifest inside has all of it.
pub(crate) fn archive_name(vault_id: &str, stamp: &str, app_version: &str) -> String {
    let numbers = app_version.split(['-', '+']).next().unwrap_or_default();
    let version = if is_version(numbers) {
        [VERSION_MARK, numbers].concat()
    } else {
        String::new()
    };
    format!("{}{stamp}{version}{ARCHIVE_EXT}", archive_prefix(vault_id))
}

/// Whether this is a version as an archive's name has it: three numbers, each as PM writes one.
fn is_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| part.parse::<u32>().is_ok_and(|n| n.to_string() == *part))
}

/// Whether `name` is a safe bare archive file name to interpolate into a remote/local path:
/// non-empty, no path separators or traversal, and our own extension. Guards a name the UI hands
/// back to a restore command before it's spliced into a CLI path argument or a REST query.
pub(crate) fn valid_archive_name(name: &str) -> bool {
    !name.is_empty()
        && name.ends_with(ARCHIVE_EXT)
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains('\0')
}

/// When the archive called `name` was made, if that whole name is one PM gives an archive of the vault whose
/// [`archive_prefix`] is `prefix`: a real moment, in the one way PM writes it, and after it the version of PM
/// or nothing (before 2027). Stricter than the prefix, for a folder of the person's own, where whatever is
/// deleted is gone.
pub(crate) fn own_stamp(name: &str, prefix: &str) -> Option<DateTime<Utc>> {
    let rest = name.strip_prefix(prefix)?.strip_suffix(ARCHIVE_EXT)?;
    let stamp = match rest.split_once(VERSION_MARK) {
        Some((stamp, version)) if is_version(version) => stamp,
        Some(_) => return None,
        None => rest,
    };
    let at = NaiveDateTime::parse_from_str(stamp, STAMP).ok()?.and_utc();
    // The parser takes more than PM writes: a year with a sign, a second 60, which this makes a 59.
    let at = DateTime::from_timestamp(at.timestamp(), 0)?;
    (at.format(STAMP).to_string() == stamp).then_some(at)
}

/// The [`archive_prefix`] of the vault that the archive called `name` is of, if PM gave it that name.
pub(crate) fn prefix_of(name: &str) -> Option<&str> {
    let (id, _) = name.strip_prefix("pm-backup-")?.split_once('-')?;
    let prefix = &name[.."pm-backup-".len() + id.len() + 1];
    let is_id = !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric());
    (is_id && own_stamp(name, prefix).is_some()).then_some(prefix)
}

/// Which archive names to trim to keep only the newest `keep_n`. Pure + testable: names have
/// the UTC stamp right after the vault's prefix and the version only after that, so a reverse lexical sort
/// is reverse-chronological, and everything past the first `keep_n` is stale. `keep_n` is clamped to `>= 1` HERE (not only in
/// callers) so this can never, on its own, select every archive for deletion.
pub(crate) fn select_for_deletion(names: &[String], keep_n: usize) -> Vec<String> {
    let keep_n = keep_n.max(1);
    let mut sorted = names.to_vec();
    sorted.sort_by(|a, b| b.cmp(a)); // newest (lexically greatest) first
    sorted.into_iter().skip(keep_n).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retention_keeps_newest_n_and_never_wipes_all() {
        let names = vec![
            "pm-backup-20260101T000000Z.pmbackup".to_string(),
            "pm-backup-20260303T000000Z.pmbackup".to_string(),
            "pm-backup-20260202T000000Z.pmbackup".to_string(),
        ];
        // Keep the 2 newest → only the oldest (Jan) is trashed.
        assert_eq!(
            select_for_deletion(&names, 2),
            vec!["pm-backup-20260101T000000Z.pmbackup".to_string()]
        );
        // keep_n >= count → nothing trashed.
        assert!(select_for_deletion(&names, 3).is_empty());
        assert!(select_for_deletion(&names, 9).is_empty());
        // keep 1 → the two oldest go; the newest (Mar) is retained.
        let doomed = select_for_deletion(&names, 1);
        assert_eq!(doomed.len(), 2);
        assert!(!doomed.contains(&"pm-backup-20260303T000000Z.pmbackup".to_string()));
        // keep_n == 0 is clamped to 1 — never a total wipe.
        assert_eq!(select_for_deletion(&names, 0).len(), 2);
    }

    #[test]
    fn archive_prefix_is_per_vault_and_sanitized() {
        assert_eq!(archive_prefix("abc-123"), "pm-backup-abc123-");
        let name = archive_name("vaultA", "20260101T000000Z", "3.420.0-alpha");
        assert_eq!(name, "pm-backup-vaultA-20260101T000000Z-v3.420.0.pmbackup");
        assert!(name.starts_with(&archive_prefix("vaultA")));
        assert!(!name.starts_with(&archive_prefix("vaultB")));
        assert!(valid_archive_name(&name));
    }

    #[test]
    fn archive_name_is_sortable_and_valid() {
        let name = archive_name("v", "20260702T161659Z", "3.420.0");
        assert_eq!(name, "pm-backup-v-20260702T161659Z-v3.420.0.pmbackup");
        assert!(valid_archive_name(&name));
        // Whatever PM calls itself, the name stays one it knows again.
        for odd in [
            "", "test", "4", "4.0", "04.0.1", "4.0.1.2", "4.0/1.0", "4..1",
        ] {
            let name = archive_name("v", "20260702T161659Z", odd);
            assert_eq!(name, "pm-backup-v-20260702T161659Z.pmbackup", "{odd}");
        }
    }

    /// Backups from before names had a version are kept and trimmed in one row with those that have one, by
    /// when they were made and never by the version.
    #[test]
    fn names_with_and_without_a_version_are_one_row() {
        let prefix = archive_prefix("v");
        let old = "pm-backup-v-20261201T000000Z.pmbackup".to_string();
        let older = "pm-backup-v-20261101T000000Z.pmbackup".to_string();
        let new = archive_name("v", "20270102T000000Z", "3.9.0");
        let newest = archive_name("v", "20270103T000000Z", "3.10.0");
        let names = [&new, &older, &newest, &old].map(String::clone);
        for name in &names {
            assert!(own_stamp(name, &prefix).is_some(), "{name}");
            assert_eq!(prefix_of(name), Some(prefix.as_str()), "{name}");
        }
        assert_eq!(select_for_deletion(&names, 3), std::slice::from_ref(&older));
        assert_eq!(select_for_deletion(&names, 2), [old, older]);
        assert_eq!(select_for_deletion(&names, 1).first(), Some(&new));
    }

    /// The whole name, or it isn't this vault's: what is deleted in a folder goes by this alone.
    #[test]
    fn only_the_whole_name_with_a_real_moment_is_this_vaults() {
        let prefix = archive_prefix("abc-123");
        let good = "pm-backup-abc123-20260702T161659Z.pmbackup";
        let at = own_stamp(good, &prefix).unwrap();
        assert_eq!(at.to_rfc3339(), "2026-07-02T16:16:59+00:00");
        assert_eq!(prefix_of(good), Some(prefix.as_str()));
        for name in [
            "pm-backup-abc1234-20260702T161659Z.pmbackup", // another vault
            "pm-backup-abc12-20260702T161659Z.pmbackup",
            "pm-backup-abc123-20260702T161659Z.pmbackup.part",
            "pm-backup-abc123-20260702T161659Z (1).pmbackup", // a copy somebody made
            "pm-backup-abc123-20260702T161659Z.pmbackup ",
            "Pm-backup-abc123-20260702T161659Z.pmbackup",
            "pm-backup-abc123-20261302T161659Z.pmbackup", // month 13
            "pm-backup-abc123-20260702T161660Z.pmbackup",
            "pm-backup-abc123-2026072T161659Z.pmbackup",
            "pm-backup-abc123-+2026702T161659Z.pmbackup",
            "pm-backup-abc123-keep.pmbackup",
            "pm-backup-abc123-.pmbackup",
            "pm-backup-abc123-my-20260702T161659Z.pmbackup",
            "pm-backup-abc123-20260702T161659Z-v3.420.0 (1).pmbackup",
            "pm-backup-abc123-20260702T161659Z-v3.420.0-keep.pmbackup",
            "pm-backup-abc123-20260702T161659Z-v3.420.pmbackup",
            "pm-backup-abc123-20260702T161659Z-v.pmbackup",
            "pm-backup-abc123-20260702T161659Z-v+3.420.0.pmbackup",
            "pm-backup-abc123-20260702T161659Z-3.420.0.pmbackup",
            "pm-backup-abc123-v3.420.0.pmbackup",
        ] {
            assert_eq!(own_stamp(name, &prefix), None, "{name}");
        }
        for name in [
            "pm-backup--20260702T161659Z.pmbackup",
            "pm-backup-20260702T161659Z.pmbackup",
            "pm-backup-a/b-20260702T161659Z.pmbackup",
            "notes.pmbackup",
        ] {
            assert_eq!(prefix_of(name), None, "{name}");
        }
    }

    #[test]
    fn valid_archive_name_rejects_paths_and_traversal() {
        assert!(!valid_archive_name(""));
        assert!(!valid_archive_name("notes.txt"));
        assert!(!valid_archive_name("../secret.pmbackup"));
        assert!(!valid_archive_name("a/b.pmbackup"));
        assert!(!valid_archive_name("a\\b.pmbackup"));
        assert!(!valid_archive_name("x\0.pmbackup"));
        assert!(valid_archive_name("pm-backup-20260101T000000Z.pmbackup"));
    }
}
