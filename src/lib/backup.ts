// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { getVersion } from "@tauri-apps/api/app";

import { inEnglish } from "./said";
import { formatDate } from "./format";
import type {
  BackupFolderStatus,
  BackupMissedNote,
  BackupPhase,
  BackupPlace,
  BackupSchedule,
  GdriveBackupStatus,
  ProtonCliStatus,
  ProtonConnStatus,
  RetentionNote,
} from "./types";
import { say, sayCount, sayEither } from "../kit/lib/words";

// Small, UI-free helpers for the Backup panel — pulled out of the component so the pure logic
// (phase classification, the partial-failure banner copy) is unit-tested on its own.

/**
 * Phases whose progress fraction isn't a true measure of the work done, so the bar should show an
 * indeterminate shimmer rather than a percentage (F-45). Matches the design system's "opaque
 * phases always shimmer" rule.
 *
 * - `upload`/`download`: the fraction is a coarse per-destination fan-out step (0 then 1 for a
 *   single destination) — the Proton CLI has no byte callback and the Google resumable upload
 *   isn't metered, nor is the copy to a folder — so a percent bar sits frozen at 0% through a minutes-long transfer.
 * - `validate`: one long SQLite check, with 0 reported before it and 1 after it (backup/restore.rs) and
 *   nothing in between.
 * - `strip`: what mustn't leave is taken out of the copy of the database, which is then written out anew
 *   and checked (backup/strip.rs). It says when it begins and no more.
 *
 * The others are metered. `pack` and `restore` read through `ProgressReader`, so their fractions are
 * real byte counts. `snapshot` counts the vault's files and then the database's pages as they are copied
 * (vault/copy.rs).
 */
export function isOpaquePhase(phase: BackupPhase | null): boolean {
  return phase === "strip" || phase === "upload" || phase === "download" || phase === "validate";
}

const ARCHIVE_NAME =
  /-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-v(\d+\.\d+\.\d+))?\.pmbackup$/;

/**
 * When a PM archive was made, as an extended-ISO string, and by which version of PM, both read from its
 * name. Null for a name that isn't ours; `version` is null for a backup from before names had one.
 *
 * The backend names archives `pm-backup-<vault-id>-<YYYYMMDDTHHMMSSZ>-v<version>.pmbackup`
 * (backup/naming.rs), and that shape is load-bearing: it is the retention sort key AND the argument the
 * restore command takes, so it must not be renamed to make the list readable. The list is fixed by READING
 * the name instead.
 *
 * The stamp must be expanded before it reaches `format.ts`: `new Date("20260801T161659Z")` is
 * `Invalid Date`, because JS parses only extended ISO. Returns null rather than throwing for a
 * foreign `.pmbackup` sitting in the same folder — the listing filters on extension alone, so the
 * caller must still render those rows, just without a parsed date.
 */
export function readArchiveName(name: string): { madeAt: string; version: string | null } | null {
  const m = ARCHIVE_NAME.exec(name);
  if (!m) return null;
  return {
    madeAt: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`,
    version: m[7] ?? null,
  };
}

/**
 * The name offered for a backup saved to a file by hand, which the person can still change:
 * `<base>-<stamp>-v<version>.pmbackup`, with the version left out if PM can't say it.
 */
export async function localBackupName(base: string, now?: Date): Promise<string> {
  const version = /^\d+\.\d+\.\d+/.exec(await getVersion().catch(() => ""))?.[0];
  return `${base}-${localSaveStamp(now)}${version ? `-v${version}` : ""}.pmbackup`;
}

/**
 * A compact UTC stamp `YYYYMMDDTHHMMSSZ`, the same shape the backend gives cloud archives — used
 * for the local "Save a backup" default filename so a folder of local saves is orderable and a
 * second save doesn't offer to overwrite the first. Deliberately NOT the DD-MM-YYYY house format:
 * this is a filename, where colon-free and lexically sortable beats readable.
 */
export function localSaveStamp(now: Date = new Date()): string {
  return `${now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")}`;
}

/**
 * Copy for the non-blocking "backed up, but some destinations failed" banner (F-22). A backup run
 * fans out to every enabled destination and stamps success per-destination; when at least one
 * succeeds but others fail, the backend returns the failures as `"<label>: <error>"` strings. Null
 * when nothing failed (the clean-run case), so the caller can `setWarning(describeFailures(...))`
 * directly.
 */
export function describeFailures(failed: readonly string[]): string | null {
  if (failed.length === 0) return null;
  return sayCount(
    failed.length,
    "Backed up, but {n} destination failed — {which}. The archive did reach the destinations that succeeded.",
    "Backed up, but {n} destinations failed — {which}. The archive did reach the destinations that succeeded.",
    { which: failed.join("; ") },
  );
}

/**
 * Which stored retention notes are still true, given what a fresh listing says.
 *
 * A keep-last-N note is the one half of a run report PM can honestly re-derive: if the destination
 * is now back under its limit, the archives were trimmed or removed and the note is spent. That is
 * what makes deleting the extras in Drive clear the message on the next visit, with no new IPC and
 * no polling.
 *
 * `stillOverLimit` returns `true` (still over), `false` (confirmed under) or **`null` for unknown**
 * — and unknown must KEEP the note. This is the whole safety property: the caller's count is null
 * whenever the listing has not loaded yet, the request threw, or the write scope is missing, and in
 * every one of those cases "not over the limit" is an absence of evidence, not evidence of absence.
 * Suppressing on null would hide a true warning exactly when PM can least see the destination.
 *
 * Notes with `over_limit: false` are transport failures ("trimming old backups failed") and are
 * never suppressed by a count — a listing that succeeds says nothing about whether the trim would.
 */
export function visibleRetentionNotes(
  notes: readonly RetentionNote[],
  stillOverLimit: (kind: string) => boolean | null,
): RetentionNote[] {
  return notes.filter((n) => !(n.over_limit && stillOverLimit(n.kind) === false));
}

/** How a cadence is written wherever the panel names one. Lives here rather than in the component so
 *  the schedule readout and the Forget confirmation can't drift into two spellings of "Weekly". */
export const BACKUP_FREQUENCY_LABEL: Record<BackupSchedule["frequency"], string> = {
  off: say("Off"),
  daily: say("Daily"),
  weekly: say("Weekly"),
  monthly: say("Monthly"),
};

/** Whether this computer can use a destination. `usable` is null while PM is still finding out, or
 *  couldn't check: an absence of evidence, so nothing is warned about on it. `note` is what the
 *  status line says beside the name, when there is something to say. */
export interface DestinationReach {
  usable: boolean | null;
  note: string | null;
}

const STILL_CHECKING: DestinationReach = { usable: null, note: null };
const READY: DestinationReach = { usable: true, note: null };
const NOT_CONNECTED: DestinationReach = {
  usable: false,
  note: say("not connected on this computer"),
};

/** Proton Drive needs the command-line tool and a signed-in session, both of which belong to the
 *  computer rather than the vault. */
export function protonReach(
  cli: ProtonCliStatus | null,
  conn: ProtonConnStatus | null,
): DestinationReach {
  if (!cli) return STILL_CHECKING;
  if (!cli.installed) return NOT_CONNECTED;
  if (!conn) return STILL_CHECKING;
  if (conn.connected) return READY;
  // A failed check (offline, say) is not a sign-out.
  return conn.error ? { usable: null, note: say("couldn’t be checked just now") } : NOT_CONNECTED;
}

/** Google Drive needs a grant in this computer's keychain, which a restore or a copied vault does
 *  not bring with it. */
export function gdriveReach(status: GdriveBackupStatus | null): DestinationReach {
  if (!status) return STILL_CHECKING;
  return status.has_write_scope
    ? READY
    : { usable: false, note: say("no access on this computer") };
}

/** The folder is there or it isn't. A drive that is put away is how it is meant to be used, and PM catches up
 *  when it is back, so nobody is told that their backups won't run. */
export function folderReach(status: BackupFolderStatus | null): DestinationReach {
  if (!status) return STILL_CHECKING;
  if (!status.folder) return { usable: false, note: say("none chosen on this computer") };
  if (status.here) return READY;
  return {
    usable: null,
    note: status.not_it ? say("another folder is in its place") : say("not there now"),
  };
}

/** What the card says of a folder that isn't there, or of another one in its place, as the backend does
 *  (`not_found` and `NOT_IT` in `backup::folder`), and what stands where its backups would be listed. Null
 *  when it is there. */
export function folderAwayWords(status: BackupFolderStatus): { card: string; list: string } | null {
  if (status.here) return null;
  return status.not_it
    ? {
        card: say(
          "This isn’t the folder you chose, or its drive isn’t connected. If it is the right one, choose it again.",
        ),
        list: say("You’ll see them here once PM finds the folder you chose."),
      }
    : {
        card: say("PM can’t find {folder} now. If it’s on a drive, connect the drive.", {
          folder: status.folder,
        }),
        list: say("You’ll see them here once it’s back."),
      };
}

/** What a destination is called in a sentence. */
export const BACKUP_PLACE_NAME = {
  proton: "Proton Drive",
  gdrive: "Google Drive",
  folder: say("your backup folder"),
} as const satisfies Record<BackupPlace, string>;

/** One destination of the schedule as the panel names it. */
export interface ScheduledDestination {
  name: (typeof BACKUP_PLACE_NAME)[BackupPlace];
  /** Ticked, and not only by default. */
  ticked: boolean;
  reach: DestinationReach;
  /** When a backup last reached it, RFC3339, or null. */
  lastAt: string | null;
}

export function scheduledDestinations(
  schedule: BackupSchedule | null,
  reach: Record<BackupPlace, DestinationReach>,
): ScheduledDestination[] {
  if (!schedule) return [];
  // Proton Drive is ticked from the start, so its tick alone says nothing: someone who only ever set up
  // Google Drive or a folder isn't told about a destination they never chose.
  const unusedProton =
    reach.proton.usable === false &&
    !schedule.proton_last_backup_at &&
    ((schedule.gdrive_enabled && reach.gdrive.usable === true) || schedule.folder_enabled);
  return [
    {
      name: BACKUP_PLACE_NAME.gdrive,
      ticked: schedule.gdrive_enabled,
      reach: reach.gdrive,
      lastAt: schedule.gdrive_last_backup_at,
    },
    {
      name: BACKUP_PLACE_NAME.proton,
      ticked: schedule.proton_enabled && !unusedProton,
      reach: reach.proton,
      lastAt: schedule.proton_last_backup_at,
    },
    {
      name: BACKUP_PLACE_NAME.folder,
      ticked: schedule.folder_enabled,
      reach: reach.folder,
      lastAt: schedule.folder_last_backup_at,
    },
  ];
}

/**
 * What "Delete oldest" came to. A folder has no trash and no Google sign-in, so it gets words of its own; the
 * backend says the same after a backup (`retention_refusal_message`).
 *
 * `skipped` is not a failure: Google Drive only lets PM modify files its own sign-in created, so archives
 * uploaded under an earlier grant stay listed but refuse to be trashed. Saying so beats "Moved 0" over a
 * banner that still shows ten. Proton Drive never reports one (`proton::apply_retention`).
 */
export function prunedNote(place: BackupPlace, trashed: number, skipped: number): string {
  const older = (n: number) => sayCount(n, "{n} older backup", "{n} older backups");
  if (trashed === 0 && skipped === 0) {
    return say("Nothing to trim — none of this vault's archives were over the limit.");
  }
  if (place === "folder") {
    const gone = trashed > 0 ? say("Deleted {trashed}.", { trashed: older(trashed) }) : "";
    const stayed =
      skipped > 0
        ? sayCount(
            skipped,
            "PM couldn’t delete {n} older backup. Another program may have it open, or PM isn’t allowed to delete there. Delete it yourself to free the space.",
            "PM couldn’t delete {n} older backups. Another program may have them open, or PM isn’t allowed to delete there. Delete them yourself to free the space.",
          )
        : "";
    return [gone, stayed].filter(Boolean).join(" ");
  }
  const moved =
    trashed > 0 ? `${say("Moved {trashed} to the trash.", { trashed: older(trashed) })} ` : "";
  if (skipped === 0) return moved.trim();
  return sayCount(
    skipped,
    "{moved}PM can only remove backups it uploaded with the current Google sign-in, so {n} older archive stayed put. Delete it in Google Drive to free the space.",
    "{moved}PM can only remove backups it uploaded with the current Google sign-in, so {n} older archives stayed put. Delete them in Google Drive to free the space.",
    { moved },
  );
}

const MISSED_WHY: Record<BackupMissedNote["missed"][number]["why"], string> = {
  tool_missing: say("PM can’t find the proton-drive tool on this computer"),
  signed_out: say("you’re signed out of it on this computer"),
  tool_failed: say(
    "the proton-drive tool didn’t work: check your connection, and if that’s fine the tool may be out of date",
  ),
  no_access: say("PM has no permission to save there from this computer"),
  away: say(
    "PM couldn’t find it: if it’s on a drive, connect the drive, and PM backs up to it by itself",
  ),
  not_it: say(
    "it isn’t the folder you chose: connect its drive, or choose the folder again in Settings, under Backup",
  ),
  no_room: say("there wasn’t enough room for the backup"),
  failed: say("the backup there failed"),
};

/**
 * Why a backup or an export to a file didn't get there, for somebody who may be reading it on any tab. The
 * backend's words name the thing or go on from its name ("the export wasn't finished: …", "Backup
 * cancelled."), and only what names neither gets a name in front.
 */
export function whyNot(kind: "backup" | "export", message: string): string {
  const named = /^(the |your )?(backup|export)\b/i.test(inEnglish(message));
  return named
    ? message.charAt(0).toUpperCase() + message.slice(1)
    : `${kind === "export" ? say("Export") : say("Backup")}: ${message}`;
}

/** What the strip says about an automatic backup that didn't reach every ticked destination. */
export function missedBackupWords(note: BackupMissedNote): string {
  const each = note.missed.map((m) => `${BACKUP_PLACE_NAME[m.kind]} (${MISSED_WHY[m.why]})`);
  return say("The automatic backup on {at} didn’t reach {join}.", {
    at: formatDate(note.at),
    join: sayEither(each),
  });
}

/** Why no scheduled backup can run, or null when one can (or PM can't tell yet). */
export function noDestinationWarning(destinations: readonly ScheduledDestination[]): string | null {
  const ticked = destinations.filter((d) => d.ticked);
  if (ticked.length === 0) {
    return say("Turn on at least one destination above for scheduled backups to run.");
  }
  if (ticked.some((d) => d.reach.usable !== false)) return null;
  return say(
    "Nothing you’ve turned on can be used on this computer, so scheduled backups won’t run. Connect one above, or turn on one that’s already connected.",
  );
}

/**
 * The SECOND consequence of forgetting the backup passphrase, in the user's own cadence — or null
 * when there is no schedule to lose.
 *
 * Forgetting doesn't only drop the secret: `forget_backup_passphrase` writes the cadence to `off`
 * first, deliberately, so a failure between its two writes can never leave the scheduler with a
 * cadence and no passphrase. That ordering is right and must not be "fixed"; what was wrong is that
 * nothing told the user it happened. Conditional because a false alarm is its own defect — someone
 * with no schedule shouldn't be warned about losing one.
 */
export function describeForgetConsequences(frequency: BackupSchedule["frequency"]): string | null {
  if (frequency === "off") return null;
  return say(
    "Automatic backups are {frequency} — this switches them to Off. Your destinations, how many backups to keep, and every backup file you already have are untouched, but nothing new is backed up until you remember a passphrase again and turn the schedule back on.",
    { frequency: BACKUP_FREQUENCY_LABEL[frequency] },
  );
}
