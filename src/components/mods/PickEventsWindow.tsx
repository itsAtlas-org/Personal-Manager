// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of a calendar's repeating events, for a mod that asked for it (`ui.pickCalendarEvents`,
// #1405). The person picks the calendar, ticks events and presses the button, and only then is the mod told,
// of the ticked ones alone. It is told nothing when the window is closed.
//
// The mod's frame never sees any of this: PM reads the events (`mod_repeating_events`) and Rust reads the
// ticked ones again before it hands them over (`mod_hand_events`).
//
// The mod chose when this window appeared, so its button waits a moment, as the "Map data" window's do
// (`useHold`).

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { formatDateOnly } from "../../lib/format";
import { calendarOverview, modHandEvents, modRepeatingEvents } from "../../lib/ipc";
import type { RepeatingEvent } from "../../lib/modsTypes";
import type { Calendar, CalendarAccount } from "../../lib/types";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Dialog, Input, Select } from "../ui";
import { PICK_MAX, type ModSource } from "./modPageHooks";
import { modText } from "./modText";

/** From how many events on the list can be searched. */
const SEARCH_FROM = 10;

/** "every month", "every 3 months", or that PM can't tell. */
export function repeatWords(repeat: RepeatingEvent["repeat"]): string {
  if (repeat === null) return "repeats, PM can't tell how often";
  const { every, unit } = repeat;
  return every === 1 ? `every ${unit}` : `every ${every} ${unit}s`;
}

/** The calendars PM keeps, by account, as the account's name and its calendars. */
function byAccount(accounts: CalendarAccount[], calendars: Calendar[]): [string, Calendar[]][] {
  const kept = calendars.filter((c) => c.selected);
  const groups = accounts.map((a): [string, Calendar[]] => [
    a.label,
    kept.filter((c) => c.source_id === a.id),
  ]);
  return groups.filter(([, of]) => of.length > 0);
}

export function PickEventsWindow({
  from,
  session,
  onClose,
}: {
  from: ModSource;
  /** The frame that asked, which is the one that is told. */
  session: string;
  onClose: () => void;
}) {
  const name = modText(from.name);
  const [groups, setGroups] = useState<[string, Calendar[]][] | null>(null);
  const [calendar, setCalendar] = useState("");
  const [events, setEvents] = useState<RepeatingEvent[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [handing, setHanding] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const calendarId = useId();
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    calendarOverview().then(
      ({ accounts, calendars }) => {
        if (!alive.current) return;
        const found = byAccount(accounts, calendars);
        setGroups(found);
        const all = found.flatMap(([, of]) => of);
        if (all.length === 1) setCalendar(all[0].id);
      },
      (e: unknown) => {
        if (alive.current) setWrong(String(e));
      },
    );
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!calendar) return;
    let over = false;
    modRepeatingEvents(calendar).then(
      (found) => {
        if (!over) setEvents(found);
      },
      (e: unknown) => {
        if (!over) setWrong(String(e));
      },
    );
    return () => {
      over = true;
    };
  }, [calendar]);

  const choose = (id: string) => {
    setCalendar(id);
    setEvents(null);
    setTicked(new Set());
    setSearch("");
    setWrong(null);
  };

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (events ?? []).filter((e) => e.title.toLowerCase().includes(words));
  }, [events, search]);

  const toggle = (id: string) =>
    setTicked((was) => {
      const now = new Set(was);
      if (!now.delete(id)) now.add(id);
      return now;
    });

  const held = useHold(events !== null);
  const tooMany = ticked.size > PICK_MAX;

  async function hand() {
    setHanding(true);
    setWrong(null);
    try {
      if (await modHandEvents(session, calendar, [...ticked])) {
        onClose();
        return;
      }
      if (alive.current) setWrong(`${name} isn't open any more. Open its tab and ask again.`);
    } catch (e) {
      if (alive.current) setWrong(String(e));
    }
    if (alive.current) setHanding(false);
  }

  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title="Choose repeating events"
      closeLabel="Cancel"
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || handing || ticked.size === 0 || tooMany}
          onClick={() => void hand()}
        >
          {ticked.size === 0 ? "Hand over" : `Hand over ${ticked.size}`}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        {name} asked for repeating events. It gets only the ones you tick here: their title, the day
        of the next one and how often they repeat.
      </p>
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {groups?.length === 0 && (
        <p className="mt-4 text-sm text-ink3">
          PM has no calendars yet. Connect one in Settings, under Connectors.
        </p>
      )}
      {groups !== null && groups.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label htmlFor={calendarId} className="text-sm font-medium text-ink">
            Calendar
          </label>
          <Select
            id={calendarId}
            value={calendar}
            className="min-w-0 max-w-full"
            onChange={(e) => choose(e.target.value)}
          >
            <option value="" disabled>
              Choose a calendar
            </option>
            {groups.map(([account, of]) => (
              <optgroup key={of[0].source_id} label={account}>
                {of.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </div>
      )}
      {calendar && events === null && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          Looking for repeating events…
        </p>
      )}
      {events?.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          Nothing in this calendar repeats.
        </p>
      )}
      {events !== null && events.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label="Search the repeating events"
          placeholder="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mt-4 w-full px-3 py-1.5 text-sm"
        />
      )}
      {events !== null && events.length > 0 && shown.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          No repeating event has those words.
        </p>
      )}
      {shown.length > 0 && (
        <ul aria-label="Repeating events" className="mt-3 divide-y divide-border">
          {shown.map((e) => (
            <li key={e.id}>
              <label className="flex cursor-pointer items-start gap-3 py-2">
                <input
                  type="checkbox"
                  checked={ticked.has(e.id)}
                  onChange={() => toggle(e.id)}
                  className="mt-1 accent-[var(--accent)]"
                />
                <span className="min-w-0">
                  <span className="block break-words text-sm text-ink">
                    {e.title || "(No title)"}
                  </span>
                  <span className="block text-xs text-ink3">
                    {repeatWords(e.repeat)}, next on {formatDateOnly(e.next)}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {tooMany && (
        <p role="status" className="mt-3 text-sm text-ink3">
          That is more than {PICK_MAX} in one go. Untick some, and ask again for the rest.
        </p>
      )}
    </Dialog>
  );
}
