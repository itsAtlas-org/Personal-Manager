// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The people the user puts on a calendar event, and PM's own reminder of it: the words, with no page and
// no backend in it. An event's title is text its calendar keeps and its guests read, so it holds plain
// names only; which contact a name is, PM keeps beside the event and finds again here.

import type { DueEventReminder, EventPerson, PersonRow } from "./types";
import { say, sayCount } from "../kit/lib/words";

/** Someone a new event will have, before there is an event to keep them beside. */
export interface KeptPerson {
  id: number;
  name: string;
}

/** What a new event is made with that its calendar never gets. */
export interface NewEventKept {
  people: readonly KeptPerson[];
  /** Days before it PM reminds (0: on the day), or null. */
  days: number | null;
}

export const NOTHING_KEPT: NewEventKept = { people: [], days: null };

export const isKept = (kept: NewEventKept) => kept.people.length > 0 || kept.days !== null;

/** `kept` as an optional part of something larger: left out when there is nothing in it. */
export const keptPart = (kept: NewEventKept | undefined): { kept?: NewEventKept } =>
  kept && isKept(kept) ? { kept } : {};

/** `people` with `person` on it, once. */
export const withPerson = (people: readonly KeptPerson[], person: PersonRow): KeptPerson[] =>
  people.some((p) => p.id === person.id)
    ? [...people]
    : [...people, { id: person.id, name: person.display_name }];

// --- the @ ---

/** A contact being looked for in a line of text: where its "@" is, and what follows it so far. */
export interface Mention {
  at: number;
  query: string;
}

const MENTION = /(?:^|[\s(,/&])@([^\s@][^@]{0,39})?$/u;

/** The "@..." the caret is at the end of. Not an email address, and not an "@" with a space after it
 *  ("Lunch @ Rosa's"). */
export function mentionAt(text: string, caret: number): Mention | null {
  const found = MENTION.exec(text.slice(0, caret));
  if (!found) return null;
  const query = found[1] ?? "";
  return { at: caret - query.length - 1, query };
}

/** `text` with the mention that ends at `caret` replaced by `name` and a space, and where the caret goes. */
export function putName(text: string, mention: Mention, caret: number, name: string) {
  const rest = text.slice(caret);
  const gap = /^[\s,.!?)]/u.test(rest) ? "" : " ";
  const before = text.slice(0, mention.at) + name + gap;
  return { text: before + rest, caret: before.length };
}

// --- a name in a title ---

/** A stretch of a title: plain, or the name of someone on the event. */
export interface TitlePart {
  text: string;
  person?: EventPerson;
}

const IN_WORD = /[\p{L}\p{N}]/u;

/** `title` with the names of `people` in it told apart: a whole name, or a first name nobody else on the
 *  event has, as whole words, whatever the case. Each person once. */
export function titleParts(title: string, people: readonly EventPerson[]): TitlePart[] {
  const calls = people.flatMap((person) => {
    const given = person.given.trim();
    const alone = people.filter((p) => p.given.trim().toLowerCase() === given.toLowerCase());
    return [person.name.trim(), alone.length === 1 ? given : ""]
      .filter((words) => words !== "")
      .map((words) => ({ words, person }));
  });
  // The longest first, so "Sam Okafor" isn't found as "Sam".
  calls.sort((a, b) => b.words.length - a.words.length);
  const found = new Set<number>();
  const parts: TitlePart[] = [];
  let plain = "";
  let i = 0;
  while (i < title.length) {
    const startsWord = i === 0 || !IN_WORD.test(title[i - 1]);
    const call = startsWord
      ? calls.find(({ words, person }) => {
          const end = i + words.length;
          return (
            !found.has(person.id) &&
            title.slice(i, end).toLowerCase() === words.toLowerCase() &&
            (end >= title.length || !IN_WORD.test(title[end]))
          );
        })
      : undefined;
    if (!call) {
      plain += title[i++];
      continue;
    }
    if (plain) parts.push({ text: plain });
    plain = "";
    parts.push({ text: title.slice(i, i + call.words.length), person: call.person });
    found.add(call.person.id);
    i += call.words.length;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}

/** A reminder's title with everybody on the event in it: "Concert" with Sam on it is "Concert with Sam",
 *  and "Dinner with Sam" with Noor on it too is "Dinner with Sam and Noor". */
export function reminderParts(title: string, people: readonly EventPerson[]): TitlePart[] {
  const parts = titleParts(title.trim() || say("(no title)"), people);
  const named = new Set(parts.flatMap((p) => (p.person ? [p.person.id] : [])));
  const rest = people.filter((p) => !named.has(p.id));
  if (rest.length === 0) return parts;
  const endsNamed = parts[parts.length - 1]?.person !== undefined;
  rest.forEach((person, i) => {
    const last = i === rest.length - 1;
    const before = i === 0 && !endsNamed ? say(" with ") : last ? say(" and ") : say(", ");
    parts.push({ text: before }, { text: person.name, person });
  });
  return parts;
}

// --- the reminder ---

/** The days a reminder can be before its event, as the choice offers them. */
export const REMIND_DAYS: readonly number[] = [0, 1, 3, 7, 14, 30];

/** One choice of the reminder, in words. */
export function remindLabel(days: number | null): string {
  if (days === null) return say("No reminder");
  if (days === 0) return say("On the day");
  if (days % 7 === 0) return sayCount(days / 7, "{n} week before", "{n} weeks before");
  return sayCount(days, "{n} day before", "{n} days before");
}

/** The choices, with `days` among them when it's one PM doesn't offer. */
export const remindChoices = (days: number | null): number[] =>
  days === null || REMIND_DAYS.includes(days)
    ? [...REMIND_DAYS]
    : [...REMIND_DAYS, days].sort((a, b) => a - b);

/** How far off a due event is: "today", "tomorrow", "in 3 days", "in a week". */
export function untilText({ days_left }: Pick<DueEventReminder, "days_left">): string {
  if (days_left <= 0) return say("today");
  if (days_left === 1) return say("tomorrow");
  if (days_left === 7) return say("in a week");
  if (days_left % 7 === 0) return sayCount(days_left / 7, "in {n} week", "in {n} weeks");
  return sayCount(days_left, "in {n} day", "in {n} days");
}
