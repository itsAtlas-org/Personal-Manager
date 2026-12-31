// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of the flights, trains and stays in the person's calendars, for a mod that asked for it
// (`ui.pickBookings`). The person ticks some and presses the button, and only then is the mod told, of the
// ticked ones alone. It is told nothing when the window is closed.
//
// As with the repeating events (PickEventsWindow.tsx), the mod's frame never sees any of this: PM reads the
// events (`mod_bookings`), and Rust reads the ticked ones again before it hands them over
// (`mod_hand_bookings`). The mod chose when this window appeared, so its button waits a moment (`useHold`).

import { useEffect, useMemo, useRef, useState } from "react";

import { todayIso } from "../../lib/dateField";
import { formatDateOnly, formatHM, formatNumber } from "../../lib/format";
import { modBookings, modHandBookings } from "../../lib/ipc";
import type { ModBooking } from "../../lib/modsTypes";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Dialog, Input } from "../ui";
import { BOOKINGS_MAX, type ModSource } from "./modPageHooks";
import { modText } from "./modText";

/** From how many on the list can be searched. */
const SEARCH_FROM = 10;

const KINDS: Record<ModBooking["kind"], string> = {
  flight: "Flight",
  train: "Train",
  stay: "Stay",
};

/** "Flight, 11-09-2026 at 09:00, London LHR", and whose word it is. */
function about({ kind, from, to, place, gmail, calendar }: ModBooking): string {
  const day = formatDateOnly(from.day);
  const when =
    kind === "stay"
      ? `${day} to ${formatDateOnly(to.day)}`
      : from.time === null
        ? day
        : `${day} at ${formatHM(from.time)}`;
  const where = place === null ? [] : [place];
  return [KINDS[kind], when, ...where, gmail ? `${calendar}, from Gmail` : calendar].join(" · ");
}

export function PickBookingsWindow({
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
  const [found, setFound] = useState<ModBooking[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [handing, setHanding] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    modBookings().then(
      (all) => {
        if (alive.current) setFound(all);
      },
      (e: unknown) => {
        if (alive.current) setWrong(String(e));
      },
    );
    return () => {
      alive.current = false;
    };
  }, []);

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (found ?? []).filter((b) =>
      `${b.title} ${b.place ?? ""} ${b.from.day.slice(0, 4)}`.toLowerCase().includes(words),
    );
  }, [found, search]);
  const today = todayIso();
  // The next one first, and of what is over the last.
  const groups: [string, ModBooking[]][] = [
    ["Coming up", shown.filter((b) => b.to.day >= today).reverse()],
    ["Earlier", shown.filter((b) => b.to.day < today)],
  ];

  const put = (ids: readonly string[], on: boolean) =>
    setTicked((was) => {
      const now = new Set(was);
      for (const id of ids) {
        if (on) now.add(id);
        else now.delete(id);
      }
      return now;
    });
  const allTicked = shown.length > 0 && shown.every((b) => ticked.has(b.id));

  const held = useHold(found !== null);
  const tooMany = ticked.size > BOOKINGS_MAX;

  async function hand() {
    setHanding(true);
    setWrong(null);
    try {
      if (await modHandBookings(session, [...ticked])) {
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
      title="Choose flights, trains and stays"
      closeLabel="Cancel"
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || handing || ticked.size === 0 || tooMany}
          onClick={() => void hand()}
        >
          {ticked.size === 0 ? "Hand over" : `Hand over ${formatNumber(ticked.size)}`}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        PM looked for them in your calendars. {name} gets only the ones you tick here: what the
        event is called, its place, and its days and times.
      </p>
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {found === null && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          Looking through your calendars…
        </p>
      )}
      {found?.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          PM found none. It looks in the calendars you connected in Settings, under Connectors, for
          events that Gmail made from a booking, and for titles such as “Flight to Rome”.
        </p>
      )}
      {found !== null && found.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label="Search by title, place or year"
          placeholder="Search by title, place or year"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mt-4 w-full px-3 py-1.5 text-sm"
        />
      )}
      {found !== null && found.length > 0 && shown.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          None of them has those words.
        </p>
      )}
      {shown.length > 1 && (
        <Button
          size="sm"
          variant="tertiary"
          className="mt-3"
          onClick={() =>
            put(
              shown.map((b) => b.id),
              !allTicked,
            )
          }
        >
          {allTicked ? "Untick all of these" : `Tick all ${formatNumber(shown.length)}`}
        </Button>
      )}
      {groups.map(
        ([title, of]) =>
          of.length > 0 && (
            <section key={title} aria-label={title} className="mt-4">
              <h3 className="text-xs font-medium text-ink2">{title}</h3>
              <ul className="mt-1 divide-y divide-border">
                {of.map((b) => (
                  <li key={b.id}>
                    <label className="flex cursor-pointer items-start gap-3 py-2">
                      <input
                        type="checkbox"
                        checked={ticked.has(b.id)}
                        onChange={(e) => put([b.id], e.target.checked)}
                        className="mt-1 accent-[var(--accent)]"
                      />
                      <span className="min-w-0">
                        <span className="block break-words text-sm text-ink">{b.title}</span>
                        <span className="block break-words text-xs text-ink3">{about(b)}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      {tooMany && (
        <p role="status" className="mt-3 text-sm text-ink3">
          That is more than {BOOKINGS_MAX} in one go. Untick some, and ask again for the rest.
        </p>
      )}
    </Dialog>
  );
}
