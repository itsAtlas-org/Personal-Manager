// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Birthdays on the Calendar (#1722): the ones Google keeps on a calendar, and those of the people in PM,
// under one "Birthdays" row that hides and colours them all. Nobody's shows twice.
//
// Which of Google's birthdays is whose comes from the backend (`people::birthdays`), by the event's iCal
// id. A contact's own birthday follows the person in PM: where the two say different days, the person's is
// drawn and Google's copy left out until it has caught up. One the user added to a calendar by hand is
// their own event and stays where it is, and the person's date gives way to it.
//
// The day is `birthdayIn`'s and nothing else's, so 29 February is on the day the person chose.

import { useEffect, useState } from "react";
import {
  addDays,
  BIRTHDAY_CALENDAR_ID,
  birthdayOverlayId,
  dayKey,
  isBirthdayOverlay,
  parseLocal,
} from "../kit/lib/calendar-layout";
import { say } from "../kit/lib/words";
import { calendarBirthdays, onCalendarSynced, onEventKeptChanged, onPeopleChanged } from "./ipc";
import { keepSame } from "./keepSame";
import { ageOn, birthdayIn, parsePartial } from "./partialDate";
import { subscribeUntilCleanup } from "./subscribe";
import type { Birthdays, CalendarEvent, PersonBirthday } from "./types";

export const NO_BIRTHDAYS: Birthdays = { people: [], asks: [] };

// Last-good, in module scope, so returning to the tab doesn't draw it without them first.
let cached = NO_BIRTHDAYS;

/** Everybody's birthday, kept fresh while `active`. A failed read keeps the last good one. */
export function useBirthdays(active = true): Birthdays {
  const [birthdays, setBirthdays] = useState(cached);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let asked = 0;
    const read = () => {
      const mine = ++asked;
      calendarBirthdays()
        .then((got) => {
          if (!alive || mine !== asked || !got) return;
          cached = keepSame(cached, got);
          setBirthdays(cached);
        })
        .catch(() => {});
    };
    read();
    const stops = [onPeopleChanged, onEventKeptChanged, onCalendarSynced].map((on) =>
      subscribeUntilCleanup(() => on(read)),
    );
    window.addEventListener("focus", read);
    return () => {
      alive = false;
      stops.forEach((stop) => stop());
      window.removeEventListener("focus", read);
    };
  }, [active]);
  return birthdays;
}

/** A birthday, an anniversary or another special date that Google keeps on a calendar. */
export const isGoogleBirthday = (ev: CalendarEvent): boolean => ev.event_type === "birthday";

/** Whose birthday an event is, or who PM thinks it could be. */
export interface Whose {
  person: PersonBirthday;
  /** The date is the contact's, so it's changed on the person. */
  fromContact: boolean;
  /** PM found them by the name in the title and has to ask. */
  asking: boolean;
}

export function whoseBirthday(ev: CalendarEvent, birthdays: Birthdays): Whose | null {
  if (!isGoogleBirthday(ev) || !ev.uid) return null;
  for (const person of birthdays.people) {
    const on = person.events.find((e) => e.uid === ev.uid);
    if (on) return { person, fromContact: on.from_contact, asking: false };
  }
  const ask = birthdays.asks.find((a) => a.uid === ev.uid);
  const person = ask && birthdays.people.find((p) => p.id === ask.person);
  return person ? { person, fromContact: false, asking: true } : null;
}

/** The day `person` has their birthday in `year`, as `YYYY-MM-DD`; null without one. */
export function birthdayOn(person: PersonBirthday, year: number): string | null {
  const born = parsePartial(person.birthday);
  const on = born && birthdayIn(born, person.leap_day, year);
  return on ? dayKey(new Date(year, on.month - 1, on.day)) : null;
}

const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether the folded `title` says the folded `name`, as words of its own. */
function says(title: string, name: string): boolean {
  if (name === "") return false;
  const inWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  // Chinese and Japanese write no spaces, so there a name is found inside a word too.
  const spaceless = /[\u3040-\u9fff]/.test(name);
  for (let at = title.indexOf(name); at >= 0; at = title.indexOf(name, at + 1)) {
    if (spaceless || (!inWord(title[at - 1]) && !inWord(title[at + name.length]))) return true;
  }
  return false;
}

/** The titles on each day of what repeats as a birthday would: all day, and not twice within a year. What
 *  says a person's whole name there is their birthday already, in a calendar that has no such thing as
 *  Google's birthdays (Outlook's, a feed, or a yearly event made by hand). */
function yearlyTitles(events: readonly CalendarEvent[]): Map<string, string[]> {
  const days = new Map<string, Set<string>>();
  const yearly = events.filter((e) => e.all_day && (e.recurring || isGoogleBirthday(e)));
  for (const e of yearly) {
    if (!e.uid) continue;
    const of = `${e.uid} ${e.start.slice(0, 4)}`;
    days.set(of, (days.get(of) ?? new Set()).add(e.start.slice(0, 10)));
  }
  const out = new Map<string, string[]>();
  for (const e of yearly) {
    if (e.uid && days.get(`${e.uid} ${e.start.slice(0, 4)}`)!.size > 1) continue;
    const day = e.start.slice(0, 10);
    out.set(day, [...(out.get(day) ?? []), folded(e.summary)]);
  }
  return out;
}

function words(person: PersonBirthday, day: string): string {
  const born = parsePartial(person.birthday);
  const age = born && ageOn(born, parseLocal(day, true) ?? new Date(), person.leap_day);
  if (person.is_me) return say("Your birthday");
  return age
    ? say("{name} turns {age}", { name: person.name, age })
    : say("{name}'s birthday", { name: person.name });
}

/** `events` (what the calendars show) less the birthdays that aren't to be drawn, and the people's own to
 *  draw beside them, on the days from `from` up to and without `to`. */
export function layBirthdays<T extends CalendarEvent>(
  events: T[],
  birthdays: Birthdays,
  hidden: ReadonlySet<string>,
  from: Date,
  to: Date,
): { events: T[]; drawn: CalendarEvent[] } {
  if (hidden.has(BIRTHDAY_CALENDAR_ID))
    return { events: events.filter((e) => !isGoogleBirthday(e)), drawn: [] };
  if (birthdays.people.length === 0) return { events, drawn: [] };

  const whose = new Map<string, { person: PersonBirthday; fromContact: boolean }>();
  for (const person of birthdays.people)
    for (const e of person.events) whose.set(e.uid, { person, fromContact: e.from_contact });

  const taken = new Set<string>();
  const shown = events.filter((e) => {
    const own = isGoogleBirthday(e) && e.uid ? whose.get(e.uid) : undefined;
    if (!own) return true;
    const day = e.start.slice(0, 10);
    const theirs = birthdayOn(own.person, Number(day.slice(0, 4)));
    if (own.fromContact && theirs !== null && theirs !== day) return false;
    // The same contact in two accounts.
    const key = `${own.person.id} ${day}`;
    if (taken.has(key)) return false;
    taken.add(key);
    return true;
  });

  const titles = yearlyTitles(shown);
  const [first, last] = [dayKey(from), dayKey(addDays(to, -1))];
  const drawn: CalendarEvent[] = [];
  for (const person of birthdays.people) {
    const born = parsePartial(person.birthday);
    if (!born) continue;
    const name = folded(person.name.trim());
    for (let year = from.getFullYear(); year <= to.getFullYear(); year++) {
      if (born.year !== null && year <= born.year) continue;
      const day = birthdayOn(person, year);
      if (day === null || day < first || day > last || taken.has(`${person.id} ${day}`)) continue;
      const elsewhere = person.events.some(
        (e) => !e.from_contact && !hidden.has(e.calendar_id) && e.day !== day.slice(5),
      );
      if (elsewhere || titles.get(day)?.some((title) => says(title, name))) continue;
      drawn.push({
        id: birthdayOverlayId(person.id, day),
        calendar_id: BIRTHDAY_CALENDAR_ID,
        summary: words(person, day),
        description: null,
        location: null,
        start: day,
        end: null,
        all_day: true,
        html_link: null,
        uid: null,
      });
    }
  }
  drawn.sort((a, b) => a.start.localeCompare(b.start) || a.summary.localeCompare(b.summary));
  return { events: shown, drawn };
}

/** Whose birthday PM's own entry is, or null for any other event. */
export function personOfOverlay(ev: CalendarEvent, birthdays: Birthdays): PersonBirthday | null {
  if (!isBirthdayOverlay(ev)) return null;
  const id = Number(ev.id.split(":")[1]);
  return birthdays.people.find((p) => p.id === id) ?? null;
}
