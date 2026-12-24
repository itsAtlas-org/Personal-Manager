// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One account's calendar list (tick to sync, quiet, work or personal), and what those choices do.
// Shared by the Google, Outlook and Apple (iCloud) calendar blocks, so a calendar behaves the same
// whoever it comes from. Ticking, quiet and kind are PM's own settings: none of them changes anything
// at the provider.

import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { setCalendarKind, setCalendarQuiet, setCalendarSelected, syncCalendar } from "../lib/ipc";
import type { Calendar, CalendarOverview, EventKind } from "../lib/types";
import { Select } from "./ui";

/** An account's calendars out of the overview, its primary first, then by name. */
export const calendarsOf = (overview: CalendarOverview | null, sourceId: string): Calendar[] =>
  (overview?.calendars ?? [])
    .filter((c) => c.source_id === sourceId)
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || a.name.localeCompare(b.name));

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
        noteSynced(`Synced ${n} event${n === 1 ? "" : "s"}.`);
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
  const change = async (id: string, patch: Partial<Calendar>, save: () => Promise<void>) => {
    setOverview((o) =>
      o ? { ...o, calendars: o.calendars.map((c) => (c.id === id ? { ...c, ...patch } : c)) } : o,
    );
    try {
      await save();
    } catch (e) {
      await refresh();
      throw e;
    }
  };

  const toggle = (cal: Calendar, on: boolean) =>
    run("select", async () => {
      await change(cal.id, { selected: on }, () => setCalendarSelected(cal.id, on));
      // Unticking needs no sync: the backend has already taken the calendar's events out. A tick
      // has none until a sync fetches them.
      if (on) void syncInBackground();
    });

  // Mark a calendar quiet (or not). Unlike the sync tick this needs no re-sync — the events stay in
  // the mirror; only the assistant paths (briefing/flags/chat/focus/milestones) filter them out.
  const toggleQuiet = (cal: Calendar, on: boolean) =>
    run("quiet", () => change(cal.id, { quiet: on }, () => setCalendarQuiet(cal.id, on)));

  // Type a calendar work/personal. Like Quiet this is PM's own annotation rather than upstream data,
  // so no re-sync is needed — and it survives one, because the upsert only refreshes provider fields.
  const setKind = (cal: Calendar, kind: EventKind | null) =>
    run("kind", () => change(cal.id, { kind }, () => setCalendarKind(cal.id, kind)));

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
  onToggle: (cal: Calendar, on: boolean) => void;
  onToggleQuiet: (cal: Calendar, on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
}) {
  if (calendars.length === 0) {
    return <p className="mt-1 text-xs text-ink4">No calendars found on this account.</p>;
  }
  return (
    <>
      <ul className="mt-1.5 max-h-44 overflow-y-auto">
        {calendars.map((c) => (
          <li key={c.id} className="flex items-center gap-2 py-1 text-sm text-ink">
            <input
              type="checkbox"
              aria-label={`Show ${c.name}`}
              checked={c.selected}
              disabled={busy}
              onChange={(e) => onToggle(c, e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className="truncate">{c.name}</span>
            {c.is_primary && <span className="font-mono text-[0.625rem] text-ink4">primary</span>}
            {c.selected && (
              <span className="ml-auto flex shrink-0 items-center gap-2">
                <Select
                  compact
                  value={c.kind ?? ""}
                  disabled={busy}
                  aria-label={`Is ${c.name} a work or personal calendar?`}
                  title="Whether this calendar's events count as work or personal."
                  onChange={(e) => onSetKind(c, (e.target.value || null) as EventKind | null)}
                  className="text-[0.625rem]"
                >
                  <option value="">Untyped</option>
                  <option value="work">Work</option>
                  <option value="personal">Personal</option>
                </Select>
                <label
                  className="flex cursor-pointer items-center gap-1 text-[0.625rem] text-ink4"
                  title="Keep this calendar on the Calendar tab, but leave it out of reminders, the daily briefing, chat, and connected apps."
                >
                  <input
                    type="checkbox"
                    checked={c.quiet}
                    disabled={busy}
                    onChange={(e) => onToggleQuiet(c, e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  Quiet
                </label>
              </span>
            )}
          </li>
        ))}
      </ul>
      {calendars.some((c) => c.selected) && (
        <p className="mt-1 text-[0.625rem] text-ink4">
          &ldquo;Quiet&rdquo; keeps a calendar visible on the Calendar tab but out of reminders, the
          daily briefing, chat, and connected apps.
        </p>
      )}
    </>
  );
}
