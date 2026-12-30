// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { enqueueSync, syncItem, useSyncFailure, useSyncQueue, type SyncService } from "./syncQueue";
import {
  useDetachedSync,
  type DetachedSync,
  type DetachedSyncOptions,
  type DetachedSyncSnapshot,
} from "./useDetachedSync";

/**
 * {@link useDetachedSync}, with "Sync now" going through the one queue of Settings › Connectors. What the
 * backend says of its run stays the truth; the queue adds what the backend can't know yet: a target that
 * waits for another connector, and one that has begun but hasn't been counted.
 */
export function useQueuedSync<S extends DetachedSyncSnapshot>(
  service: SyncService,
  /** What the queue's line calls a target. */
  nameOf: (target: string) => string,
  targets: string[],
  opts: DetachedSyncOptions<S>,
): DetachedSync {
  const ds = useDetachedSync(opts);
  const queue = useSyncQueue();
  const failure = useSyncFailure(service, targets);
  const mine = (id: string) => (id.startsWith(`${service}:`) ? [id.slice(service.length + 1)] : []);
  const running = queue.running.find((i) => i.id.startsWith(`${service}:`));
  // The backend is busy with another run, its own look at everything for one: ours comes after it.
  const behind =
    running && ds.progress !== null && ds.target !== mine(running.id)[0] ? mine(running.id) : [];
  const waiting = [...behind, ...queue.waiting.flatMap((i) => mine(i.id))];
  // Begun, and nothing heard of it yet: the backend lists a whole account before it counts.
  const begun = running && ds.progress === null ? running : null;

  return {
    ...ds,
    error: ds.error ?? failure,
    progress: ds.progress ?? (begun ? { processed: 0, total: null } : null),
    startedAt: ds.startedAt ?? begun?.since ?? null,
    syncing: ds.syncing || begun !== null,
    target: begun ? mine(begun.id)[0] : ds.target,
    queued: waiting.length > 0 ? new Set([...ds.queued, ...waiting]) : ds.queued,
    sync: (target, starter) => {
      // Everything at once, and a re-index, are the backend's own kinds of run.
      if (target === null || starter) return ds.sync(target, starter);
      ds.setError(null);
      ds.dismissReport();
      enqueueSync([syncItem(service, target, nameOf(target))]);
    },
  };
}
