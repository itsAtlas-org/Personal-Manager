// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { whyNot } from "../lib/backup";
import { dismissFileRun, useFileRun } from "../lib/fileRun";
import { BackupRunProgress } from "./backup/BackupRunProgress";
import { Button, Callout } from "./ui";
import { say } from "../kit/lib/words";

/**
 * An export, or a backup to a file, that goes on while the person is somewhere else in PM: how far it is,
 * with Stop, and then how it ended, until they put that away. Drawn at the top of the app, and inside
 * Settings while that is open, whose scrim covers the app's own.
 *
 * `onBackupTab`: that tab has the progress of whatever runs, and says itself why a backup failed. The rest is
 * said here: how an export ended, and that a backup was saved, which the tab says only if it was open all the
 * while, and then it puts this away.
 */
export function FileRunStrip({ onBackupTab = false }: { onBackupTab?: boolean }) {
  const run = useFileRun();
  if (!run) return null;
  const isExport = run.kind === "export";
  if (onBackupTab && (run.phase || (run.error && !isExport))) return null;
  if (run.phase) {
    return (
      <Callout tone="info" variant="strip" size="md" body="ink">
        {isExport
          ? say("PM is exporting your data. You can go on working.")
          : say("PM is saving your backup. You can go on working.")}
        <BackupRunProgress
          running
          kind={run.kind}
          phase={run.phase}
          fraction={run.fraction}
          startedAt={run.startedAt}
          stopping={run.stopping}
        />
      </Callout>
    );
  }
  const done = isExport ? say("Your data was exported to") : say("Your backup was saved to");
  return (
    <Callout
      tone={run.error ? undefined : "info"}
      variant="strip"
      size="md"
      live
      className="flex flex-wrap items-start justify-between gap-3"
    >
      <span className="min-w-0 flex-1 break-words">
        {run.error ? whyNot(run.kind, run.error) : `${done} ${run.dest}`}
      </span>
      <Button size="sm" variant="tertiary" onClick={dismissFileRun}>
        {say("Dismiss")}
      </Button>
    </Callout>
  );
}
