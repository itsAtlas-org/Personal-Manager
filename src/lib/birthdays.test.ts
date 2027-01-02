// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";

vi.mock("./ipc", () => ({
  calendarBirthdays: vi.fn(),
  onCalendarSynced: vi.fn(),
  onEventKeptChanged: vi.fn(),
  onPeopleChanged: vi.fn(),
}));

import { BIRTHDAY_CALENDAR_ID, isOverlayEvent } from "../kit/lib/calendar-layout";
import { layBirthdays, personOfOverlay, whoseBirthday } from "./birthdays";
import { drawnSource } from "./ownEvents";
import type { Birthdays, CalendarEvent, PersonBirthday } from "./types";

const FROM = new Date(2026, 0, 1);
const TO = new Date(2028, 0, 1);
const NONE: ReadonlySet<string> = new Set();

const sam: PersonBirthday = {
  id: 1,
  uid: "p1",
  name: "Sam Okafor",
  birthday: "1990-05-12",
  leap_day: null,
  is_me: false,
  events: [],
};
const people = (...list: PersonBirthday[]): Birthdays => ({ people: list, asks: [] });
const on = (from_contact: boolean, day = "05-12", calendar_id = "cal") => ({
  uid: "u1",
  calendar_id,
  from_contact,
  day,
});
const event = (start: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: `cal:${start}`,
  calendar_id: "cal",
  summary: "A birthday",
  description: null,
  location: null,
  start,
  end: null,
  all_day: true,
  html_link: null,
  uid: "u1",
  event_type: "birthday",
  recurring: true,
  ...more,
});
const lay = (events: CalendarEvent[], b: Birthdays, hidden = NONE) => {
  const { events: kept, drawn } = layBirthdays(events, b, hidden, FROM, TO);
  return { kept: kept.map((e) => e.start), drawn: drawn.map((e) => [e.start, e.summary]) };
};

describe("layBirthdays", () => {
  it("draws the people no calendar has, every year of the stretch, with their age", () => {
    expect(lay([], people(sam)).drawn).toEqual([
      ["2026-05-12", "Sam Okafor turns 36"],
      ["2027-05-12", "Sam Okafor turns 37"],
    ]);
    expect(lay([], people({ ...sam, birthday: "--05-12" })).drawn[0][1]).toBe(
      "Sam Okafor's birthday",
    );
    expect(lay([], people({ ...sam, is_me: true })).drawn[0][1]).toBe("Your birthday");
    expect(lay([], people({ ...sam, birthday: null })).drawn).toEqual([]);
    // Born within it: nothing on the day itself.
    expect(lay([], people({ ...sam, birthday: "2026-05-12" })).drawn).toEqual([
      ["2027-05-12", "Sam Okafor turns 1"],
    ]);
  });

  it("puts 29 February where the person chose", () => {
    const leap = (leap_day: PersonBirthday["leap_day"]) =>
      lay([], people({ ...sam, birthday: "--02-29", leap_day })).drawn.map(([d]) => d);
    expect(leap(null)).toEqual(["2026-02-28", "2027-02-28"]);
    expect(leap("mar1")).toEqual(["2026-03-01", "2027-03-01"]);
  });

  it("never shows the same person twice", () => {
    const both = [event("2026-05-12"), event("2027-05-12")];
    const got = lay(both, people({ ...sam, events: [on(true)] }));
    expect(got).toEqual({ kept: ["2026-05-12", "2027-05-12"], drawn: [] });
    // Two accounts with the same contact.
    const twice = [event("2026-05-12"), event("2026-05-12", { id: "b", uid: "u2" })];
    const two = { ...sam, events: [on(true), { ...on(true), uid: "u2" }] };
    expect(lay(twice, people(two)).kept).toEqual(["2026-05-12"]);
  });

  it("follows the person where a contact's copy still has the old day", () => {
    const got = lay([event("2026-05-11")], people({ ...sam, events: [on(true, "05-11")] }));
    expect(got.kept).toEqual([]);
    expect(got.drawn.map(([d]) => d)).toEqual(["2026-05-12", "2027-05-12"]);
  });

  it("leaves one put on the calendar by hand where it is, unless its calendar is hidden", () => {
    const own = people({ ...sam, events: [on(false, "05-14")] });
    expect(lay([event("2026-05-14")], own)).toEqual({ kept: ["2026-05-14"], drawn: [] });
    expect(lay([], own, new Set(["cal"])).drawn).toHaveLength(2);
  });

  it("takes a yearly event with the whole name in it for the birthday, and nothing else", () => {
    const titled = (summary: string, more: Partial<CalendarEvent> = {}) =>
      lay([event("2026-05-12", { event_type: null, summary, ...more })], people(sam)).drawn.length;
    expect(titled("Birthday of sám okafor")).toBe(1);
    expect(titled("Sam Okaforson's birthday")).toBe(2);
    expect(titled("Sam")).toBe(2);
    expect(titled("Lunch with Sam Okafor", { recurring: false })).toBe(2);
    const weekly = ["2026-05-05", "2026-05-12"].map((d) =>
      event(d, { event_type: null, summary: "Sam Okafor on call" }),
    );
    expect(lay(weekly, people(sam)).drawn).toHaveLength(2);
  });

  it("hides every birthday with its row, and nothing else", () => {
    const events = [event("2026-05-12"), event("2026-05-12", { id: "x", event_type: null })];
    const got = lay(events, people(sam), new Set([BIRTHDAY_CALENDAR_ID]));
    expect(got).toEqual({ kept: ["2026-05-12"], drawn: [] });
  });
});

describe("whose", () => {
  it("finds the person of an event, one to ask about, and the one PM drew", () => {
    const b: Birthdays = {
      people: [{ ...sam, events: [on(true)] }],
      asks: [{ uid: "u2", person: 1 }],
    };
    expect(whoseBirthday(event("2026-05-12"), b)).toMatchObject({
      fromContact: true,
      asking: false,
    });
    expect(whoseBirthday(event("2026-05-12", { uid: "u2" }), b)).toMatchObject({ asking: true });
    expect(whoseBirthday(event("2026-05-12", { uid: "u3" }), b)).toBeNull();
    expect(whoseBirthday(event("2026-05-12", { event_type: null }), b)).toBeNull();

    const [mine] = layBirthdays([], people(sam), NONE, FROM, TO).drawn;
    expect(personOfOverlay(mine, people(sam))?.uid).toBe("p1");
    expect(isOverlayEvent(mine)).toBe(true);
  });

  it("gives every birthday the row's colour", () => {
    expect(drawnSource(event("2026-05-12"))).toBe(BIRTHDAY_CALENDAR_ID);
    expect(drawnSource(event("2026-05-12", { event_type: null }))).toBe("cal");
  });
});
