// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The backup or export that goes to a file (or a folder) the person chose, running or just over, for
// `FileRunStrip` and the export dialog. It takes minutes in a big vault, and whoever started it may be on
// any tab by the time it ends.
//
// Module-level like `signInPages`: the strip is drawn in two places, each coming and going with Settings.
// App follows the runs for the life of the window (`useFollowFileRun`). A backup to the cloud and a restore
// are not in here: those are the Backup tab's.

import { useEffect, useSyncExternalStore } from "react";

import { backupStatus, onBackupProgress } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { BackupEvent, BackupPhase, BackupState } from "./types";

export interface FileRun {
  kind: "backup" | "export";
  dest: string;
  /** Null once it is over. */
  phase: BackupPhase | null;
  fraction: number;
  startedAt: number;
  /** Stop was pressed, and it hasn't yet. */
  stopping: boolean;
  /** Why it didn't get there, in the backend's words. Null while it runs, and when it did. */
  error: string | null;
}

let run: FileRun | null = null;
const listeners = new Set<() => void>();

function set(next: FileRun | null) {
  run = next;
  for (const l of listeners) l();
}

export function fileRunHeard(e: BackupEvent) {
  if (e.dest === null || (e.kind !== "backup" && e.kind !== "export")) return;
  if (e.type === "phase") {
    const goesOn = run !== null && run.phase !== null;
    set({
      kind: e.kind,
      dest: e.dest,
      phase: e.phase,
      fraction: e.fraction,
      startedAt: goesOn && run ? run.startedAt : Date.now(),
      stopping: e.stopping,
      error: null,
    });
    return;
  }
  set({
    kind: e.kind,
    dest: e.dest,
    phase: null,
    fraction: 1,
    startedAt: 0,
    stopping: false,
    error: e.type === "failed" ? e.message : null,
  });
}

/** What the backend says is running, for a window that was opened, or loaded again, in the middle of it. */
function fileRunFound(s: BackupState) {
  if (run || !s.running || !s.phase || s.dest === null) return;
  if (s.kind !== "backup" && s.kind !== "export") return;
  set({
    kind: s.kind,
    dest: s.dest,
    phase: s.phase,
    fraction: s.fraction,
    startedAt: s.started_at_ms ?? Date.now(),
    stopping: s.stopping,
    error: null,
  });
}

/** Whoever started it has been told how it ended. One that is running stays. */
export function dismissFileRun() {
  if (run && run.phase === null) set(null);
}

/** Follow the runs while mounted. Mount once, where it lives as long as the window. */
export function useFollowFileRun(): void {
  useEffect(() => {
    const stop = subscribeUntilCleanup(() => onBackupProgress(fileRunHeard));
    void backupStatus()
      .then(fileRunFound)
      .catch(() => {});
    return stop;
  }, []);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The run there is, or the last one until somebody has read how it ended. */
export function useFileRun(): FileRun | null {
  return useSyncExternalStore(subscribe, () => run);
}
