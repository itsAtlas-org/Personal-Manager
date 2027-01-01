// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, it, expect, vi } from "vitest";

const getVersion = vi.fn();
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => getVersion() }));

import {
  describeFailures,
  describeForgetConsequences,
  folderReach,
  isOpaquePhase,
  localBackupName,
  missedBackupWords,
  noDestinationWarning,
  protonReach,
  prunedNote,
  readArchiveName,
  scheduledDestinations,
  visibleRetentionNotes,
  whyNot,
  type DestinationReach,
  type ScheduledDestination,
} from "./backup";
import type { BackupSchedule } from "./types";

describe("isOpaquePhase — shimmer vs percent bar (F-45)", () => {
  it("treats upload and download as opaque (they have no honest byte fraction)", () => {
    expect(isOpaquePhase("upload")).toBe(true);
    expect(isOpaquePhase("download")).toBe(true);
  });

  it("treats validate as opaque — it emits only 0 and 1", () => {
    // One SQLite check with nothing reported during it (backup/restore.rs), so as a percentage it would
    // be a bar frozen at 0%.
    expect(isOpaquePhase("validate")).toBe(true);
  });

  it("treats strip as opaque: it says only that it has begun", () => {
    // In a big vault it is minutes, which would be a bar that stands still (backup/strip.rs).
    expect(isOpaquePhase("strip")).toBe(true);
  });

  it("leaves the genuinely metered phases as determinate", () => {
    // pack and restore read through ProgressReader, so their fractions are real byte counts. The
    // snapshot counts the vault's files and the database's pages while it copies them.
    expect(isOpaquePhase("snapshot")).toBe(false);
    expect(isOpaquePhase("pack")).toBe(false);
    expect(isOpaquePhase("restore")).toBe(false);
  });

  it("is safe on a null phase (no op in flight)", () => {
    expect(isOpaquePhase(null)).toBe(false);
  });
});

describe("describeFailures — partial-failure banner copy (F-22)", () => {
  it("returns null on a clean run so the banner stays hidden", () => {
    expect(describeFailures([])).toBeNull();
  });

  it("uses the singular noun for one failed destination", () => {
    const msg = describeFailures(["Google Drive: 401 unauthorized"]);
    expect(msg).toContain("1 destination failed");
    expect(msg).not.toContain("destinations failed");
    expect(msg).toContain("Google Drive: 401 unauthorized");
  });

  it("uses the plural noun and joins multiple failures", () => {
    const msg = describeFailures(["Proton Drive: timed out", "Google Drive: quota"]);
    expect(msg).toContain("2 destinations failed");
    expect(msg).toContain("Proton Drive: timed out; Google Drive: quota");
  });

  it("reassures that the successful destinations still got the archive", () => {
    // The banner is non-blocking: at least one destination succeeded (that's the only time the
    // backend populates failed_destinations), so the copy must not read as a total failure.
    expect(describeFailures(["X: nope"])).toContain("did reach the destinations that succeeded");
  });
});

describe("describeForgetConsequences — the SILENT half of forgetting the passphrase", () => {
  it("says nothing when there is no schedule to lose", () => {
    // A false alarm is its own defect: someone who never turned automatic backups on must not be
    // warned that this turns them off.
    expect(describeForgetConsequences("off")).toBeNull();
  });

  it("names the user's own cadence, and that it becomes Off", () => {
    for (const [freq, label] of [
      ["daily", "Daily"],
      ["weekly", "Weekly"],
      ["monthly", "Monthly"],
    ] as const) {
      const msg = describeForgetConsequences(freq);
      expect(msg).toContain(label);
      expect(msg).toContain("switches them to Off");
    }
  });

  it("says what SURVIVES, so the warning isn't read as 'this deletes my backups'", () => {
    // `forget_backup_passphrase` touches the cadence and the keychain and nothing else — the
    // destinations, the retention count and every archive are untouched. The dialog that carries
    // this sentence also carries the unreadable-backups claim, so under-stating what survives
    // would make it read as a delete.
    const msg = describeForgetConsequences("weekly") ?? "";
    expect(msg).toContain("untouched");
    expect(msg).toContain("how many backups to keep");
  });
});

describe("readArchiveName — reading what the filename was hiding", () => {
  it("expands the backend's compact stamp into something Date can parse", () => {
    // The producer is `archive_name` in backup/naming.rs.
    const read = readArchiveName("pm-backup-abc123-20260801T161659Z-v3.420.0.pmbackup");
    expect(read).toEqual({ madeAt: "2026-08-01T16:16:59Z", version: "3.420.0" });
    const iso = read?.madeAt;
    // The whole reason for expanding: JS parses only extended ISO.
    expect(Number.isNaN(new Date(iso as string).getTime())).toBe(false);
    expect(Number.isNaN(new Date("20260801T161659Z").getTime())).toBe(true);
  });

  it("reads a backup from before names had a version", () => {
    expect(readArchiveName("pm-backup-abc123-20260801T161659Z.pmbackup")).toEqual({
      madeAt: "2026-08-01T16:16:59Z",
      version: null,
    });
  });

  it("returns null for a name that isn't ours, so the row still renders", () => {
    // The listing filters on extension alone, so a foreign .pmbackup can sit in the same folder.
    expect(readArchiveName("someone-elses.pmbackup")).toBeNull();
    expect(readArchiveName("pm-backup-abc123-notastamp.pmbackup")).toBeNull();
    expect(readArchiveName("pm-backup-abc123-20260801T161659Z.txt")).toBeNull();
  });
});

describe("visibleRetentionNotes — heals on evidence, never on absence of it", () => {
  const overLimit = {
    kind: "gdrive",
    message: "Google Drive: 3 could not be trimmed",
    over_limit: true,
  };
  const trimFailed = {
    kind: "gdrive",
    message: "Google Drive: trimming old backups failed",
    over_limit: false,
  };

  it("drops a count note once a fresh listing shows the destination back under its limit", () => {
    // This is the reported case: the user deletes the extra archives in Drive, and the note goes
    // on the next visit with no new IPC and no polling.
    expect(visibleRetentionNotes([overLimit], () => false)).toEqual([]);
  });

  it("keeps a count note while the destination is still over the limit", () => {
    expect(visibleRetentionNotes([overLimit], () => true)).toEqual([overLimit]);
  });

  it("keeps a count note when the listing is UNKNOWN — the safety property", () => {
    // null covers: listing still loading, the request threw, and the write scope is missing. In
    // all three "not over the limit" is an absence of evidence, and suppressing there would hide
    // a true warning exactly when PM can least see the destination.
    expect(visibleRetentionNotes([overLimit], () => null)).toEqual([overLimit]);
  });

  it("never suppresses a trim FAILURE by a count", () => {
    // A listing that succeeds says nothing about whether the trim would now work.
    expect(visibleRetentionNotes([trimFailed], () => false)).toEqual([trimFailed]);
  });

  it("suppresses per destination, not globally", () => {
    const protonNote = { ...overLimit, kind: "proton" };
    expect(
      visibleRetentionNotes([overLimit, protonNote], (k) => (k === "gdrive" ? false : true)),
    ).toEqual([protonNote]);
  });
});

describe("which destinations this computer can use", () => {
  const installed = { installed: true, path: "/proton", install_url: "" };
  const reached = (reach: DestinationReach): ScheduledDestination => ({
    name: "Proton Drive",
    ticked: true,
    reach,
    lastAt: null,
  });

  it("calls a failed Proton check unknown, not a sign-out, so nothing is warned about", () => {
    const failed = protonReach(installed, {
      connected: false,
      account: null,
      error: "offline",
      version: null,
    });
    expect(failed.usable).toBeNull();
    expect(failed.note).toBe("couldn’t be checked just now");
    expect(noDestinationWarning([reached(failed)])).toBeNull();
  });

  it("counts only usable destinations", () => {
    const signedOut = protonReach(installed, {
      connected: false,
      account: null,
      error: null,
      version: null,
    });
    expect(noDestinationWarning([reached(signedOut)])).toMatch(/won’t run/);
    expect(noDestinationWarning([])).toBe(
      "Turn on at least one destination above for scheduled backups to run.",
    );
  });

  it("leaves out Proton Drive when only its default tick speaks for it", () => {
    const out = { usable: false, note: "not connected on this computer" };
    const ready = { usable: true, note: null };
    const plan = {
      frequency: "daily",
      proton_enabled: true,
      gdrive_enabled: true,
      proton_last_backup_at: null,
      gdrive_last_backup_at: null,
    } as unknown as BackupSchedule;
    const named = (schedule: BackupSchedule, gdrive: DestinationReach) =>
      scheduledDestinations(schedule, { proton: out, gdrive, folder: folderReach(null) })
        .filter((d) => d.ticked)
        .map((d) => d.name);
    expect(named(plan, ready)).toEqual(["Google Drive"]);
    // It once received a backup, or nothing else works: then it is worth saying.
    const used = { ...plan, proton_last_backup_at: "2026-12-01T10:00:00Z" };
    expect(named(used, ready)).toEqual(["Google Drive", "Proton Drive"]);
    expect(named(plan, { usable: false, note: "no access on this computer" })).toHaveLength(2);
    // Only a folder was ever set up, and its drive needn't be connected for that.
    const folderOnly = { ...plan, gdrive_enabled: false, folder_enabled: true };
    expect(named(folderOnly, out)).toEqual(["your backup folder"]);
  });

  it("takes a folder that isn't there for a drive put away, not for one that can't be used", () => {
    const of = (over: object) =>
      folderReach({ folder: "/media/usb", here: true, not_it: false, unread: false, ...over });
    expect(of({})).toEqual({ usable: true, note: null });
    expect(of({ here: false })).toEqual({ usable: null, note: "not there now" });
    expect(of({ here: false, not_it: true })).toEqual({
      usable: null,
      note: "another folder is in its place",
    });
    expect(of({ folder: null }).usable).toBe(false);
    expect(folderReach(null).usable).toBeNull();
    expect(noDestinationWarning([reached(of({ here: false }))])).toBeNull();
  });
});

describe("prunedNote", () => {
  it("says what is gone for good and what is in a trash", () => {
    expect(prunedNote("folder", 2, 0)).toBe("Deleted 2 older backups.");
    expect(prunedNote("gdrive", 2, 0)).toBe("Moved 2 older backups to the trash.");
    expect(prunedNote("proton", 1, 0)).toBe("Moved 1 older backup to the trash.");
  });

  it("never sends somebody with a folder to Google Drive, or to a trash", () => {
    const note = prunedNote("folder", 1, 2);
    expect(note).toMatch(/^Deleted 1 older backup\. PM couldn’t delete 2 older backups\./);
    expect(note).not.toMatch(/Google|trash/i);
    expect(prunedNote("gdrive", 0, 1)).toContain("Delete it in Google Drive");
  });
});

describe("missedBackupWords", () => {
  it("names each place the run didn't reach, and why", () => {
    const said = missedBackupWords({
      at: "2025-12-08T09:00:00Z",
      missed: [
        { kind: "proton", why: "tool_failed" },
        { kind: "gdrive", why: "no_access" },
      ],
    });
    expect(said).toMatch(/^The automatic backup on 08-12-2025 didn’t reach Proton Drive \(/);
    expect(said).toContain("may be out of date");
    expect(said).toContain("or Google Drive (PM has no permission to save there");
  });

  it("says of a folder that its drive wasn't there, or was full", () => {
    const words = (why: "away" | "not_it" | "no_room") =>
      missedBackupWords({ at: "2025-12-08T09:00:00Z", missed: [{ kind: "folder", why }] });
    expect(words("away")).toContain("didn’t reach your backup folder (PM couldn’t find it");
    expect(words("away")).toContain("connect the drive, and PM backs up to it by itself");
    expect(words("no_room")).toContain("wasn’t enough room");
    // Another folder in its place: waiting for a drive may do nothing, so it isn't promised.
    expect(words("not_it")).toContain("(it isn’t the folder you chose: ");
    expect(words("not_it")).toContain("choose the folder again in Settings, under Backup");
    expect(words("not_it")).not.toContain("by itself");
  });
});

describe("whyNot", () => {
  it("names a backup or an export once", () => {
    expect(whyNot("backup", "Backup cancelled.")).toBe("Backup cancelled.");
    expect(whyNot("export", "Export cancelled.")).toBe("Export cancelled.");
    expect(whyNot("export", "the export wasn't finished: PM is rebuilding its index.")).toBe(
      "The export wasn't finished: PM is rebuilding its index.",
    );
    expect(whyNot("backup", "nothing was saved: PM is rebuilding its index.")).toBe(
      "Backup: nothing was saved: PM is rebuilding its index.",
    );
    expect(whyNot("export", "No such file")).toBe("Export: No such file");
  });
});

describe("localBackupName", () => {
  const now = new Date("2027-01-02T03:04:05.678Z");
  beforeEach(() => {
    getVersion.mockReset();
  });

  it("ends in the version of PM, and reads back", async () => {
    getVersion.mockResolvedValue("3.420.0-alpha");
    const name = await localBackupName("personal-manager-backup", now);
    expect(name).toBe("personal-manager-backup-20270102T030405Z-v3.420.0.pmbackup");
    expect(readArchiveName(name)).toEqual({ madeAt: "2027-01-02T03:04:05Z", version: "3.420.0" });
  });

  it("is a name all the same when PM can't say its version", async () => {
    getVersion.mockRejectedValue(new Error("no window"));
    expect(await localBackupName("personal-manager-backup", now)).toBe(
      "personal-manager-backup-20270102T030405Z.pmbackup",
    );
  });
});
