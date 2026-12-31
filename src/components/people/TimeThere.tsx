// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A person's time, three ways: the list's short chip, the words beside a guest on the meeting card,
// and the record's line.

import {
  shortDifference,
  SOURCE_WORDS,
  spanWords,
  theirZone,
  thereLine,
  timeThere,
} from "../../lib/personTime";
import type { Person, ZoneHint } from "../../lib/types";
import { useZoneClock, type ZoneClock } from "./useZoneClock";
import { say, sayWith } from "../../kit/lib/words";

/** "+3 h" in the list, only where their clock differs from here (`minutesFrom`); a screen reader hears the
 *  words. */
export function TimeChip({ minutes }: { minutes: number | null }) {
  if (!minutes) return null;
  const span = spanWords(minutes);
  const words =
    minutes > 0 ? say("{span} ahead of you", { span }) : say("{span} behind you", { span });
  return (
    <span data-help="people-time" title={words} className="shrink-0 text-xs text-ink3">
      <span aria-hidden>{shortDifference(minutes)}</span>
      <span className="sr-only">{words}</span>
    </span>
  );
}

/** "3 hours ahead · 18:40 there" beside a guest's name. */
export function GuestTime({
  id,
  hint,
  clock,
}: {
  /** For the guest's tick box to be described by. */
  id?: string;
  hint?: ZoneHint | null;
  clock: ZoneClock;
}) {
  const zone = hint ? theirZone(hint, clock.now) : null;
  const t = zone ? timeThere(zone, clock.mine, clock.now) : null;
  return t ? (
    <span id={id} data-help="people-time" className="shrink-0 text-xs text-ink3">
      {thereLine(t)}
    </span>
  ) : null;
}

/** The record's line: their time and where PM got it from, or why there is none and what would
 *  settle it. Nothing for someone with no address or place. */
export function PersonTimeLine({ person }: { person: Person }) {
  const clock = useZoneClock();
  const hint = person.zone_hint;
  const zone = hint ? theirZone(hint, clock.now) : null;

  if (!hint) return null;
  const from = <span className="text-ink3"> · {SOURCE_WORDS[hint.source]}</span>;

  if (zone === null) {
    return (
      <div data-help="people-time" className="mt-1 flex flex-col gap-1 text-sm text-ink3">
        <p>
          {sayWith(
            "PM can't tell the time there: the place is too wide, or not one it knows{from}",
            { from },
          )}
        </p>
        <p className="text-xs">
          {hint.source === "now"
            ? say(
                "Adding the country to where they are now helps, and for a big country the state or region too.",
              )
            : say(
                "A country in the address helps, and for a big country the state or region too. So does saying where they are now.",
              )}
        </p>
      </div>
    );
  }
  const t = timeThere(zone, clock.mine, clock.now);
  if (!t) return null;
  return (
    <p data-help="people-time" className="mt-1 text-sm text-ink2">
      {thereLine(t)}
      {from}
    </p>
  );
}
