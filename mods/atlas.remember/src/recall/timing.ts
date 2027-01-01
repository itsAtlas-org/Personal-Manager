// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// When something comes back: often at the start, then less and less. A new thing is asked at once, again a few hours
// later and the day after; from then on FSRS says when it is about to be forgotten. Something forgotten starts over.
//
// What belongs to a day (a meeting, a test) has a last look just before it, whatever FSRS says. That is worked out
// when it is asked for and never stored, so a meeting that moves takes its last look with it.

import { fsrs, Rating as Grade, State, createEmptyCard, type Card } from "ts-fsrs";
import { isoToDate } from "../../../../src/kit/lib/dateField";
import type { Ask, Deck, Rating, Trace, When } from "./types";

const HOUR = 3_600_000;
/** How often something is known before FSRS says when it comes back. */
export const EARLY = 3;
const SOON_MS = 4 * HOUR;
/** Nothing comes later on the same day than this hour, and the day's things come at the other. */
const EVENING = 21;
const MORNING = 7;
/** An all-day event is taken to begin now. */
const ALL_DAY = 9;
/** The last look: the evening before a meeting in the morning. */
const LAST_LOOK_MS = 15 * HOUR;

const scheduler = fsrs({ enable_short_term: false, enable_fuzz: false, maximum_interval: 365 });

export const fresh = (now: number): Ask => ({
  step: 0,
  due: now,
  moved: null,
  trace: null,
  missed: 0,
});

const atHour = (day: Date, plus: number, hour: number): number =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + plus, hour).getTime();

/** In the morning, so many days from now. */
export const morningIn = (now: number, days: number): number =>
  atHour(new Date(now), days, MORNING);

function laterToday(now: number): number {
  const at = now + SOON_MS;
  return at > atHour(new Date(now), 0, EVENING) ? morningIn(now, 1) : at;
}

export const sameDay = (a: number, b: number): boolean =>
  new Date(a).toDateString() === new Date(b).toDateString();

const cardOf = ({ stability, difficulty, last }: Trace): Card => ({
  ...createEmptyCard(new Date(last)),
  stability,
  difficulty,
  state: State.Review,
  last_review: new Date(last),
});

const GRADES = { no: Grade.Again, almost: Grade.Hard, knew: Grade.Good } as const;

/** What comes of an answer. */
export function answered(ask: Ask, rating: Rating, now: number): Ask {
  // Forgotten a moment ago, and looked at again since: FSRS has counted that already.
  const again =
    ask.trace !== null && ask.step === 0 && ask.due <= now && sameDay(ask.trace.last, now);
  let { trace } = ask;
  let days = 0;
  if (!again || trace === null) {
    const { card } = scheduler.next(
      trace === null ? createEmptyCard(new Date(now)) : cardOf(trace),
      new Date(now),
      GRADES[rating],
    );
    const first = trace?.first ?? now;
    trace = { stability: card.stability, difficulty: card.difficulty, last: now, first };
    days = card.scheduled_days;
  }
  // What was never known wasn't forgotten.
  const missed = ask.missed + (rating === "no" && ask.step > 0 ? 1 : 0);
  if (rating === "no") return { step: 0, due: now, moved: null, trace, missed };
  const step = Math.min(EARLY, rating === "knew" ? ask.step + 1 : Math.max(1, ask.step));
  const due =
    step === 1
      ? laterToday(now)
      : step < EARLY
        ? morningIn(now, 1)
        : morningIn(now, Math.max(1, days));
  return { step, due, moved: null, trace, missed };
}

/** When it begins. */
export function startOf({ start, allDay }: When): number {
  if (!allDay) return Date.parse(start);
  const day = isoToDate(start.slice(0, 10));
  return day === null ? NaN : atHour(day, 0, ALL_DAY);
}

/** From when on it is over, for what is learnt for it. */
export function overAt(when: When): number {
  if (!when.allDay) return startOf(when);
  return atHour(new Date(startOf(when)), 1, 0);
}

export const lastLook = (when: When): number => startOf(when) - LAST_LOOK_MS;

export const isOver = (deck: Deck, now: number): boolean =>
  deck.when !== null && now >= overAt(deck.when);

/** Whether anything of it is asked at all. */
export const isAsked = (deck: Deck, now: number): boolean => deck.keep || !isOver(deck, now);

/** When this way of asking it comes next. */
export function dueAt(ask: Ask, deck: Deck, now: number): number {
  if (ask.moved !== null) return ask.moved;
  if (deck.when === null || isOver(deck, now)) return ask.due;
  const look = lastLook(deck.when);
  const looked = ask.trace !== null && ask.trace.last >= look;
  return looked ? ask.due : Math.min(ask.due, look);
}

/** How often something is forgotten before Remember says that it needs another shape. Anki says it at the same number. */
export const MISSED_OFTEN = 8;

/** When it would come next after that answer. */
export const nextAfter = (ask: Ask, rating: Rating, deck: Deck, now: number): number =>
  dueAt(answered(ask, rating, now), deck, now);

/** It was never asked, and nobody said when it should be. */
export const isNew = (ask: Ask): boolean => ask.trace === null && ask.moved === null;

/** It has come through its first looks. */
export const sticks = (ask: Ask): boolean => ask.step >= EARLY;
