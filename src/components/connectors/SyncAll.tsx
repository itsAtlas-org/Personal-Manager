// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The top of Settings → Connectors: the button that syncs everything, and the line under it that says what
// is being synced, what waits, and at the end what didn't work.

import {
  dismissSyncResult,
  enqueueSync,
  laneOf,
  skipWaitingSyncs,
  useSyncQueue,
  type SyncItem,
  type SyncLane,
} from "../../lib/syncQueue";
import { Button } from "../ui";
import { SyncGlyph } from "./SyncButton";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

export function SyncAllButton({ items }: { items: SyncItem[] }) {
  const { running, waiting, total, done } = useSyncQueue();
  const going = running.length + waiting.length > 0;
  // iCloud Drive is said twice: by its own block and by the list of folders.
  const count = new Set(items.map((i) => i.id)).size;
  // One thing being synced doesn't keep the others from being asked for.
  const all = going && total >= count;
  return (
    <Button
      variant="primary"
      className="shrink-0 gap-2"
      disabled={all || items.length === 0}
      title={items.length === 0 ? say("Nothing is connected yet that PM can sync.") : undefined}
      onClick={() => enqueueSync(items)}
    >
      <SyncGlyph turning={going} />
      {all ? say("Syncing… {done} of {total}", { done, total }) : say("Sync everything")}
    </Button>
  );
}

const LANE_NAMES: [SyncLane, string][] = [
  ["calendar", say("Calendars")],
  ["contacts", say("Contacts")],
  ["mail", say("Email")],
  ["files", say("Files")],
];

const names = (items: SyncItem[]) => sayCommas(items.map((i) => i.name));

/** One of the kinds that sync beside each other: what it is at, and how many come after that. */
function Lane({
  name,
  running,
  waiting,
}: {
  name: string;
  running: SyncItem[];
  waiting: SyncItem[];
}) {
  if (running.length + waiting.length === 0) return null;
  return (
    <div className="min-w-0 text-xs text-ink3">
      <p className="font-medium text-ink2">{name}</p>
      <p className="break-words" title={running.length > 1 ? names(running) : undefined}>
        {sayCount(running.length, "{running}", "{n} at once", { running: names(running) })}
      </p>
      {waiting.length > 0 && (
        <p title={names(waiting)}>{say("then {n} more", { n: waiting.length })}</p>
      )}
    </div>
  );
}

/** Shown for more than one sync at a time, and for any that failed: one alone says how it goes itself. */
export function SyncProgressLine() {
  const { running, waiting, failed, total, done } = useSyncQueue();
  const going = running.length + waiting.length > 0;
  const shown = failed.length > 0 || total > 1;
  return (
    <div role="status" className={shown ? "conn-queue" : undefined}>
      {shown && (
        <>
          {going && (
            <div className="conn-queue-track" aria-hidden>
              <span style={{ width: `${total === 0 ? 0 : (done / total) * 100}%` }} />
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0 flex-1 basis-64 text-xs text-ink3">
              {going ? (
                <p className="text-sm text-ink">
                  {say("Synced {done} of {total}", { done, total })}
                </p>
              ) : (
                <p className="text-sm text-ink">
                  {failed.length === 0
                    ? say("Everything is synced ({total}).", { total })
                    : say("{x} of {total} synced.", { x: total - failed.length, total })}
                </p>
              )}
              {[...new Set(failed.map((f) => f.why))].map((why) => (
                <p key={why} className="text-st-due">
                  <span aria-hidden>! </span>
                  {names(failed.filter((f) => f.why === why))}: {why}
                </p>
              ))}
            </div>
            <div className="flex shrink-0 gap-1">
              {waiting.length > 0 && (
                <Button size="sm" variant="tertiary" onClick={skipWaitingSyncs}>
                  {say("Skip the rest")}
                </Button>
              )}
              {!going && failed.length > 0 && (
                <Button size="sm" onClick={() => enqueueSync(failed)}>
                  {say("Try again")}
                </Button>
              )}
              {!going && (
                <Button size="sm" variant="tertiary" onClick={dismissSyncResult}>
                  {say("Dismiss")}
                </Button>
              )}
            </div>
          </div>
          {going && (
            <div className="conn-lanes">
              {LANE_NAMES.map(([lane, name]) => (
                <Lane
                  key={lane}
                  name={name}
                  running={running.filter((r) => laneOf(r) === lane)}
                  waiting={waiting.filter((w) => laneOf(w) === lane)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
