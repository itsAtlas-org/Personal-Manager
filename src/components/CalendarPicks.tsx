// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One account's calendar list (tick to sync, quiet, work or personal), and what those choices do.
// Shared by the Google, Outlook and Apple (iCloud) calendar blocks, so a calendar behaves the same
// whoever it comes from. Ticking, quiet and kind are PM's own settings: none of them changes anything
// at the provider.

import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { setCalendarKind, setCalendarQuiet, setCalendarSelected, syncCalendar } from "../lib/ipc";
import type { Calendar, CalendarOverview, EventKind } from "../lib/types";
import { Explain, Select } from "./ui";
import { keepUnmarked, useTickRun } from "../kit/lib/useTickRun";
import { say, sayCount } from "../kit/lib/words";

/** An account's calendars out of the overview, its primary first, then by name. */
export const calendarsOf = (overview: CalendarOverview | null, sourceId: string): Calendar[] =>
  (overview?.calendars ?? [])
    .filter((c) => c.source_id === sourceId)
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.name.localeCompare(b.name));

/** "3 of 4 shown", for an account's tile. */
export const shownWords = (calendars: Calendar[]) =>
  calendars.length === 0
    ? say("No calendars")
    : say("{n} of {n2} shown", {
        n: calendars.filter((c) => c.selected).length,
        n2: calendars.length,
      });

export function useCalendarPicks({
  setOverview,
  refresh,
  run,
  setError,
  setNote,
  noteSynced = setNote,
}: {
  setOverview: Dispatch<SetStateAction<CalendarOverview | null>>;
  refresh: () => Promise<unknown>;
  run: (label: string, fn: () => Promise<void>) => unknown;
  setError: (error: string | null) => void;
  setNote: (note: string | null) => void;
  /** How the background sync reports itself, for a block with notes it mustn't write over. */
  noteSynced?: (note: string) => void;
}) {
  // The sync a tick starts. It runs in the background, beside the busy latch rather than inside it,
  // so the boxes stay usable while it does, and ticking several in a row costs one more sync, not
  // one each. Every tick used to run a full sync of every account and hold the whole panel until it
  // finished, which is why unticking a calendar could take so long.
  const [syncing, setSyncing] = useState(false);
  const syncRunning = useRef(false);
  const syncAgain = useRef(false);
  async function syncInBackground() {
    if (syncRunning.current) {
      syncAgain.current = true;
      return;
    }
    syncRunning.current = true;
    setSyncing(true);
    try {
      do {
        syncAgain.current = false;
        const n = await syncCalendar();
        noteSynced(sayCount(n, "Synced {n} event.", "Synced {n} events."));
      } while (syncAgain.current);
    } catch (e) {
      setError(String(e));
    } finally {
      syncRunning.current = false;
      setSyncing(false);
      await refresh();
    }
  }

  /** Show a change at once; a refresh rolls it back if the backend rejects it. */
  const changeAll = async (
    cals: readonly Calendar[],
    patch: Partial<Calendar>,
    save: (cal: Calendar) => Promise<void>,
  ) => {
    const ids = new Set(cals.map((c) => c.id));
    setOverview((o) =>
      o ? { ...o, calendars: o.calendars.map((c) => (ids.has(c.id) ? { ...c, ...patch } : c)) } : o,
    );
    try {
      for (const cal of cals) await save(cal);
    } catch (e) {
      await refresh();
      throw e;
    }
  };

  const toggle = (cals: readonly Calendar[], on: boolean) =>
    run("select", async () => {
      await changeAll(cals, { selected: on }, (cal) => setCalendarSelected(cal.id, on));
      // Unticking needs no sync: the backend has already taken the calendar's events out. A tick
      // has none until a sync fetches them.
      if (on) void syncInBackground();
    });

  // Mark a calendar quiet (or not). Unlike the sync tick this needs no re-sync — the events stay in
  // the mirror; only the assistant paths (briefing/flags/chat/focus/milestones) filter them out.
  const toggleQuiet = (cals: readonly Calendar[], on: boolean) =>
    run("quiet", () => changeAll(cals, { quiet: on }, (cal) => setCalendarQuiet(cal.id, on)));

  // Type a calendar work/personal. Like Quiet this is PM's own annotation rather than upstream data,
  // so no re-sync is needed — and it survives one, because the upsert only refreshes provider fields.
  const setKind = (cal: Calendar, kind: EventKind | null) =>
    run("kind", () => changeAll([cal], { kind }, () => setCalendarKind(cal.id, kind)));

  return { syncing, syncInBackground, toggle, toggleQuiet, setKind };
}

export function CalendarPicks({
  calendars,
  busy,
  onToggle,
  onToggleQuiet,
  onSetKind,
}: {
  calendars: Calendar[];
  busy: boolean;
  onToggle: (cals: readonly Calendar[], on: boolean) => void;
  onToggleQuiet: (cals: readonly Calendar[], on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
}) {
  // Only those a run changes are saved.
  const some = (ids: readonly string[], differs: (c: Calendar) => boolean) =>
    calendars.filter((c) => ids.includes(c.id) && differs(c));
  const shows = useTickRun(
    calendars.map((c) => c.id),
    (ids, on) =>
      onToggle(
        some(ids, (c) => c.selected !== on),
        on,
      ),
  );
  const quiets = useTickRun(
    calendars.filter((c) => c.selected).map((c) => c.id),
    (ids, on) =>
      onToggleQuiet(
        some(ids, (c) => c.quiet !== on),
        on,
      ),
  );
  if (calendars.length === 0) {
    return <p className="mt-1 text-xs text-ink4">{say("No calendars found on this account.")}</p>;
  }
  return (
    <div className="conn-cals">
      <div className="conn-cals-head">
        <span>{say("Show")}</span>
        <span className="conn-cals-kind">{say("Kind")}</span>
        <span className="conn-cals-quiet">
          {say("Quiet")}
          <Explain title={say("What do Kind and Quiet do?")} align="right">
            <p>
              {say(
                "Kind says whether a calendar’s events count as work or personal. Leave it at Untyped if it is both.",
              )}
            </p>
            <p>
              {say(
                "Quiet keeps a calendar on the Calendar tab but out of reminders, the daily briefing, chat and connected apps.",
              )}
            </p>
            <p>{say("Both are PM’s own: nothing changes at the provider.")}</p>
          </Explain>
        </span>
      </div>
      <ul className="max-h-64 overflow-y-auto">
        {calendars.map((c) => (
          <li key={c.id} className="conn-cal">
            <label className="conn-cal-name" onMouseDown={keepUnmarked}>
              <input
                type="checkbox"
                aria-label={say("Show {name}", { name: c.name })}
                checked={c.selected}
                disabled={busy}
                onChange={(e) => shows.tick(e, c.id, e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span className="truncate">{c.name}</span>
              {c.is_primary && <span className="text-xs text-ink3">{say("primary")}</span>}
            </label>
            {c.selected && (
              <>
                <Select
                  compact
                  value={c.kind ?? ""}
                  disabled={busy}
                  aria-label={say("Is {name} a work or personal calendar?", { name: c.name })}
                  title={say("Whether this calendar's events count as work or personal.")}
                  onChange={(e) => onSetKind(c, (e.target.value || null) as EventKind | null)}
                  className="conn-cals-kind text-xs"
                >
                  <option value="">{say("Untyped")}</option>
                  <option value="work">{say("Work")}</option>
                  <option value="personal">{say("Personal")}</option>
                </Select>
                <label
                  className="conn-cals-quiet cursor-pointer"
                  title={say(
                    "Keep this calendar on the Calendar tab, but leave it out of reminders, the daily briefing, chat, and connected apps.",
                  )}
                >
                  <input
                    type="checkbox"
                    aria-label={say("Quiet {name}", { name: c.name })}
                    checked={c.quiet}
                    disabled={busy}
                    onChange={(e) => quiets.tick(e, c.id, e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                </label>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
