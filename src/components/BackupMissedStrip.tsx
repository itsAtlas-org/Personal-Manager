// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { missedBackupWords } from "../lib/backup";
import { backupMissed, dismissBackupMissed, onBackupMissed, onBackupProgress } from "../lib/ipc";
import type { BackupMissedNote } from "../lib/types";
import { Button, Callout } from "./ui";
import { say } from "../kit/lib/words";

/**
 * An automatic backup that didn't reach somewhere it is meant to go, on every tab (#1314). The run
 * itself counts as done, so without this the only sign is an old date in Settings.
 *
 * Read again when the scheduler writes a new note and whenever a backup finishes: the backend leaves
 * out a destination that has had a backup since, so one made by hand takes its line away.
 */
export function BackupMissedStrip({ onOpenBackup }: { onOpenBackup: () => void }) {
  const [note, setNote] = useState<BackupMissedNote | null>(null);

  useEffect(() => {
    let gone = false;
    const read = () =>
      void backupMissed()
        .then((n) => {
          if (!gone) setNote(n);
        })
        .catch(() => {}); // The vault is closed or changing; the next event reads it.
    read();
    const stops = [
      onBackupMissed(read),
      onBackupProgress((e) => {
        if (e.type === "finished") read();
      }),
    ];
    return () => {
      gone = true;
      for (const stop of stops) void stop.then((off) => off()).catch(() => {});
    };
  }, []);

  if (!note) return null;
  return (
    <Callout
      variant="strip"
      size="md"
      live
      className="flex flex-wrap items-start justify-between gap-3"
    >
      <span className="min-w-0 flex-1">{missedBackupWords(note)}</span>
      <span className="flex shrink-0 gap-2">
        <Button size="sm" variant="secondary" onClick={onOpenBackup}>
          {say("Backup settings")}
        </Button>
        <Button
          size="sm"
          variant="tertiary"
          onClick={() => {
            setNote(null);
            void dismissBackupMissed().catch(() => {});
          }}
        >
          {say("Dismiss")}
        </Button>
      </span>
    </Callout>
  );
}
