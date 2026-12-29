// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Backup tab's status summary — so reopening the app shows where backups stand at a glance.

import { Fragment } from "react";

import type { BackupSchedule } from "../../lib/types";
import { formatDateTime } from "../../lib/format";
import { BACKUP_FREQUENCY_LABEL, type ScheduledDestination } from "../../lib/backup";

export interface BackupStatusSummaryProps {
  schedule: BackupSchedule | null;
  destinations: readonly ScheduledDestination[];
}

export function BackupStatusSummary({ schedule, destinations }: BackupStatusSummaryProps) {
  // Shown as soon as the schedule is read, off or never run included: "is it on?" is the first question.
  if (!schedule) return null;
  // The destinations a scheduled run would push to, each marked if it can't be used here.
  const named = destinations
    .filter((d) => d.ticked)
    .map((d) => (d.reach.note ? `${d.name} (${d.reach.note})` : d.name));
  // A destination's own last success, so one being skipped shows. Listed where a backup has
  // reached it, or where the schedule expects one to.
  const stamped = destinations.filter(
    (d) => d.lastAt || (d.ticked && schedule.frequency !== "off"),
  );
  return (
    <dl
      aria-label="Backup status"
      className="mt-3 grid grid-cols-[minmax(6rem,max-content)_1fr] gap-x-4 gap-y-1.5 border-y border-border py-3 text-sm text-ink"
    >
      <>
        <dt className="text-ink3">Automatic</dt>
        <dd className="min-w-0">
          {schedule.frequency === "off"
            ? "Off"
            : `${BACKUP_FREQUENCY_LABEL[schedule.frequency]} → ${
                named.length ? named.join(", ") : "no destination"
              }`}
        </dd>
      </>
      <>
        <dt className="text-ink3">Last backup</dt>
        <dd className="font-num">
          {schedule.last_backup_at ? formatDateTime(schedule.last_backup_at) : "None yet"}
        </dd>
      </>
      {stamped.map((d) => (
        <Fragment key={d.name}>
          <dt className="pl-3 text-ink3">to {d.name}</dt>
          <dd className="font-num">{d.lastAt ? formatDateTime(d.lastAt) : "None yet"}</dd>
        </Fragment>
      ))}
      {schedule.frequency !== "off" && (
        <>
          <dt className="text-ink3">Keeping</dt>
          <dd className="font-num">last {schedule.retention_n}</dd>
        </>
      )}
    </dl>
  );
}
