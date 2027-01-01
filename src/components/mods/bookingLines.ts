// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's list of flights, trains and stays out of two places: the calendars and the mail. The same flight is
// often in both, since Gmail puts it in the calendar out of the mail. Then the mail's stands for the two,
// which knows more.

import type { BookingHad, MailBooking, ModBooking } from "../../lib/modsTypes";
import { say } from "../../kit/lib/words";
import { said } from "../../lib/said";

export interface Line {
  /** Every id that a tick on it means, its own first. */
  keys: readonly string[];
  /** Its id for the command that hands it over, and whose id that is. */
  id: string;
  of: "calendar" | "mail";
  kind: ModBooking["kind"];
  title: string;
  place: string | null;
  from: ModBooking["from"];
  to: ModBooking["to"];
  /** Of a flight or a train, where a mail says it. */
  number: string | null;
  /** Where PM has it from, in words. */
  source: string;
}

const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();

/** Whether an event is about that booking: a stay of the same nights, or a journey of the same day with its
 *  number or its hour. */
function isSame(event: ModBooking, mail: MailBooking): boolean {
  if (event.kind !== mail.kind || event.from.day !== mail.from.day) return false;
  if (event.kind === "stay") return event.to.day === mail.to.day;
  if (mail.number !== null && letters(event.title).includes(letters(mail.number))) return true;
  return event.from.time !== null && event.from.time === mail.from.time;
}

/** All of them, the latest first. */
export function linesOf(events: readonly ModBooking[], mails: readonly MailBooking[]): Line[] {
  const left = new Set(events);
  const mailed = mails.map((mail): Line => {
    const same = [...left].find((event) => isSame(event, mail));
    if (same) left.delete(same);
    const { id, kind, title, place, from, to, number, account } = mail;
    return {
      keys: [`mail ${id}`, ...(same ? [`calendar ${same.id}`] : [])],
      ...{ id, of: "mail", kind, place, from, to, number },
      // A stay's is the hotel's own name.
      title: kind === "stay" ? title : said(title),
      source: say("Mail to {account}", { account }),
    };
  });
  const own = [...left].map(({ id, kind, title, place, from, to, gmail, calendar }): Line => ({
    keys: [`calendar ${id}`],
    ...{ id, of: "calendar", kind, title, place, from, to, number: null },
    source: gmail ? say("{calendar}, from Gmail", { calendar }) : calendar,
  }));
  const begins = ({ from }: Line) => `${from.day} ${from.time ?? ""}`;
  return [...mailed, ...own].sort((a, b) =>
    begins(a) < begins(b) ? 1 : begins(a) > begins(b) ? -1 : 0,
  );
}

// ---- what the mod has already ------------------------------------------------------------------------

/** "XY 304", "2B41", in a title. */
const NUMBER = /(?<![\p{L}\p{N}])(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{1,4}(?![\p{L}\p{N}])/u;

const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Where in a text one of these words stands: what comes after it, or null for nowhere. */
function after(text: string, words: readonly string[]): string | null {
  for (const word of words) {
    // An airport's three letters are often a word as well ("AND"), so they count only as capitals.
    const isCode = /^[A-Z]{3}$/.test(word);
    const wanted = ` ${isCode ? word : fold(word)} `;
    const whole = ` ${isCode ? text.replace(/[^\p{L}\p{N}]+/gu, " ") : fold(text)} `;
    const at = wanted.trim() === "" ? -1 : whole.lastIndexOf(wanted);
    if (at >= 0) return whole.slice(at + wanted.length);
  }
  return null;
}

function isHad(line: Line, had: BookingHad): boolean {
  if (line.kind !== had.kind) return false;
  const { title, place, from, to } = line;
  if (line.kind === "stay") {
    if (from.day === had.from && to.day === had.to) return true;
    const text = `${title} | ${place ?? ""}`;
    return from.day < had.to && had.from < to.day && after(text, had.end) !== null;
  }
  if (from.day !== had.from) return false;
  const goes = after(title.replace(NUMBER, " "), had.end);
  const sameTime = from.time !== null && had.time !== null ? from.time === had.time : null;
  const number = line.number ?? NUMBER.exec(title)?.[0] ?? null;
  if (number !== null && had.number !== null) {
    if (letters(number) === letters(had.number)) return true;
    // Another airline can sell the same flight under a number of its own.
    return sameTime === true && goes !== null;
  }
  if (sameTime !== null) return sameTime;
  if (goes === null) return false;
  // "Flight to Rome" says all it knows. "Flight from Rome to Athens" is another one than the flight to Rome.
  return (
    after(`${title} | ${place ?? ""}`, had.start) !== null || (place === null && goes.trim() === "")
  );
}

/** The lines that a mod has already, going by what it said it has. */
export function linesHad(lines: readonly Line[], have: readonly BookingHad[]): Set<Line> {
  const journeys = new Map<string, BookingHad[]>();
  for (const one of have) {
    if (one.kind === "stay") continue;
    const list = journeys.get(one.from);
    if (list) list.push(one);
    else journeys.set(one.from, [one]);
  }
  const stays = have.filter((h) => h.kind === "stay");
  return new Set(
    lines.filter((line) =>
      (line.kind === "stay" ? stays : (journeys.get(line.from.day) ?? [])).some((h) =>
        isHad(line, h),
      ),
    ),
  );
}
