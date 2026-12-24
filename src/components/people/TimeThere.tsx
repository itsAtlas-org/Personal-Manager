// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A person's time, three ways: the list's short chip, the words beside a guest on the meeting card,
// and the record's line.

import { useEffect, useRef } from "react";
import {
  differenceWords,
  minutesApart,
  shortDifference,
  SOURCE_WORDS,
  theirZone,
  thereLine,
  timeThere,
} from "../../lib/personTime";
import type { Person, ZoneHint } from "../../lib/types";
import { FindOnMap } from "./AddressPin";
import { useZoneClock, type ZoneClock } from "./useZoneClock";

/** "+3 h" in the list, only where their clock differs from here; a screen reader hears the words.
 *  It reads the difference alone: writing a time of day for every row of a long list is slow. */
export function TimeChip({ hint, clock }: { hint?: ZoneHint | null; clock: ZoneClock }) {
  const zone = hint ? theirZone(hint, clock.now) : null;
  const minutes = zone ? minutesApart(zone, clock.mine, clock.now) : null;
  if (!minutes) return null;
  const words = `${differenceWords(minutes)} ${minutes > 0 ? "of you" : "you"}`;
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

/** The record's line: their time and where PM got it from, or why there is none, with Find on map
 *  for the row that would settle it. Nothing for someone with no address or place. */
export function PersonTimeLine({
  person,
  run,
}: {
  person: Person;
  run: (write: () => Promise<unknown>) => Promise<boolean>;
}) {
  const clock = useZoneClock();
  const hint = person.zone_hint;
  const zone = hint ? theirZone(hint, clock.now) : null;

  // Pinning the place takes the Find button away with the question it answered; focus moves to the
  // line that replaced it rather than falling to the page.
  const line = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  const tooWide = !!hint && zone === null;
  useEffect(() => {
    if (tooWide) {
      asked.current = true;
    } else if (asked.current && zone !== null) {
      asked.current = false;
      if (document.activeElement === document.body) line.current?.focus();
    }
  }, [tooWide, zone]);

  if (!hint) return null;
  const from = <span className="text-ink3"> · {SOURCE_WORDS[hint.source]}</span>;

  if (zone === null) {
    const row = person.details.find((d) => d.id === hint.detail_id);
    return (
      <div data-help="people-time" className="mt-1 flex flex-col gap-1 text-sm text-ink3">
        <p>
          PM can&apos;t tell the time there: the place is too wide, or not one it knows
          {from}
        </p>
        {row && <FindOnMap person={person} d={row} run={run} />}
      </div>
    );
  }
  const t = timeThere(zone, clock.mine, clock.now);
  if (!t) return null;
  return (
    <p
      ref={line}
      tabIndex={-1}
      data-help="people-time"
      className="mt-1 text-sm text-ink2 outline-none"
    >
      {thereLine(t)}
      {from}
    </p>
  );
}
