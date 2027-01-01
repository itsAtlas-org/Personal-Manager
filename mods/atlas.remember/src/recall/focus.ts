// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Remember puts on PM's Focus, for PM to draw while the mod is closed. Each question comes with the time from
// which it is due, so it turns up by itself: a few at a time, because a press on one opens a quiz with the others.

import { dayInWords, formatEventWhen } from "../../../../src/kit/lib/format";
import { isoToDate, todayIso } from "../../../../src/kit/lib/dateField";
import { say } from "../../../../src/kit/lib/words";
import { cardKey, cardsOf, questionOf, timed, type Card } from "./cards";
import { reminders, type Reminder } from "./dates";
import { clip } from "./line";
import { isOver, lastLook, morningIn, overAt, startOf } from "./timing";
import type { AskKind, Deck } from "./types";

export interface FocusLine {
  id: string;
  text: string;
  detail?: string;
  from?: string;
  until?: string;
}

const TALKS_MOST = 2;
const DAYS_MOST = 3;
const QUESTIONS_MOST = 5;
/** The questions that a day's own line answers. */
const ASKS_DAY: ReadonlySet<AskKind> = new Set(["when", "birthday"]);
/** What PM takes. */
export const TEXT_MOST = 200;
export const DETAIL_MOST = 80;

const iso = (at: number): string => new Date(at).toISOString();

/** What was pressed on Focus: the whole of a set, a day, or a question. */
export const DECK = "set:";
export const DAY = "day:";

const made = (
  id: string,
  text: string,
  detail: string,
  from: number,
  until: number | null,
  now: number,
): FocusLine => ({
  id,
  text: clip(text, TEXT_MOST),
  ...(detail === "" ? {} : { detail: clip(detail, DETAIL_MOST) }),
  ...(from > now ? { from: iso(from) } : {}),
  ...(until === null ? {} : { until: iso(until) }),
});

/** "Ada's birthday", "Passport runs out". */
export const reminderText = ({ item }: Reminder): string =>
  item.kind === "person"
    ? say("{name}'s birthday", { name: item.name })
    : item.kind === "date"
      ? item.what
      : "";

/** The sets with a day, the soonest first. */
export const coming = (decks: readonly Deck[], now: number): Deck[] =>
  decks
    .filter((deck) => deck.when !== null && !isOver(deck, now))
    .sort((a, b) => (a.when && b.when ? startOf(a.when) - startOf(b.when) : 0));

export function focusLines(decks: readonly Deck[], now: number): FocusLine[] {
  const talks = coming(decks, now)
    .filter((deck) => cardsOf(deck).length > 0)
    .slice(0, TALKS_MOST)
    .flatMap(({ id, title, when }) =>
      when === null
        ? []
        : [
            made(
              `${DECK}${id}`,
              say("Last look before {title}", { title }),
              formatEventWhen(when.start, when.allDay),
              lastLook(when),
              overAt(when),
              now,
            ),
          ],
    );
  const next = reminders(decks, now).slice(0, DAYS_MOST);
  const days = next.flatMap((reminder) => {
    const date = isoToDate(reminder.day);
    const from = isoToDate(reminder.from);
    if (date === null || from === null) return [];
    return [
      made(
        `${DAY}${reminder.item.id}`,
        reminderText(reminder),
        dayInWords(date),
        morningIn(from.getTime(), 0),
        morningIn(date.getTime(), 1),
        now,
      ),
    ];
  });
  // A day that stands there isn't asked for beside it.
  const today = todayIso(new Date(now));
  const shown = new Set(next.filter(({ from }) => from <= today).map(({ item }) => item.id));
  const had = new Set<string>();
  const questions = timed(decks, now)
    .filter(({ card }) => !(ASKS_DAY.has(card.kind) && shown.has(card.item.id)))
    // One question of each item: the other way round comes another time.
    .filter(({ card: { item } }) => !had.has(item.id) && had.add(item.id))
    .slice(0, QUESTIONS_MOST)
    .map(({ card, due }) =>
      made(cardKey(card), textOf(card), card.deck.title, due, untilOf(card.deck), now),
    );
  return [...talks, ...days, ...questions];
}

const untilOf = ({ when, keep }: Deck): number | null =>
  when === null || keep ? null : overAt(when);

/** The line for a question. What is known of somebody never goes on Focus, whose lines PM's assistant may read. */
const textOf = (card: Card): string =>
  card.kind === "name" ? say("A name to remember") : questionOf(card);
