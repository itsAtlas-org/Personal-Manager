// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Finances leaves with PM for Google Calendar, held to PM's own limits, and what a change made there
// comes back as. Every subscription is invented.

import { describe, expect, it } from "vitest";
import rules from "../../../../src-tauri/src/mod_calendar_sync.rs?raw";
import { sub } from "../testing";
import { offerOf, offersOf, readGoogle, readSettings, syncItems } from "./google";
import { NAME_MOST, NOTE_MOST, SUBSCRIPTIONS_MOST } from "./stored";
import type { GoogleChange } from "./types";

const change = (over: Partial<GoogleChange> = {}): GoogleChange => ({
  key: "a1",
  gone: false,
  title: null,
  start: null,
  repeat: null,
  lines: null,
  ...over,
});

describe("the list for PM", () => {
  it("has the ones that go on, each with lines a person can read", () => {
    const items = syncItems(
      [
        sub({ cancelDays: 7, note: "The family plan", source: "film@example.com" }),
        sub({ id: "b2", currency: "JPY", amount: 980, cancelDays: 1 }),
        sub({ id: "c3", stopped: "2026-10-01" }),
      ],
      true,
    );
    expect(items).toEqual([
      {
        key: "a1",
        title: "Example Music",
        start: "2026-01-15",
        repeat: { every: 1, unit: "month" },
        lines: ["Amount: 10.99 GBP", "Cancel by: 7 days before a charge", "Note: The family plan"],
        uid: "film@example.com",
      },
      expect.objectContaining({
        key: "b2",
        lines: ["Amount: 980 JPY", "Cancel by: 1 day before a charge"],
        uid: null,
      }),
    ]);
  });

  it("says nothing of money when the amounts are left out", () => {
    const text = JSON.stringify(syncItems([sub({ note: "Shared" })], false));
    expect(text).not.toMatch(/10|GBP|Amount/);
    expect(text).toContain("Shared");
  });

  it("stays inside what PM takes", () => {
    const most = (name: string) => Number(new RegExp(`${name}: usize = (\\d+)`).exec(rules)?.[1]);
    expect(most("ITEMS_MAX")).toBeGreaterThanOrEqual(SUBSCRIPTIONS_MOST);
    expect(most("TITLE_MAX_CHARS")).toBeGreaterThanOrEqual(NAME_MOST);
    expect(most("LINE_MAX_CHARS")).toBeGreaterThanOrEqual(NOTE_MOST + "Note: ".length);
    // A note that holds one of PM's own marks would have the whole list refused.
    for (const mark of [/HEAD_END: &str = "(.*)";/, /TAIL: &str = "(.*)";/]) {
      const note = `x ${mark.exec(rules)?.[1]} y`;
      expect(note).toContain("PM");
      expect(syncItems([sub({ note })], true)[0].lines).toEqual(["Amount: 10.99 GBP"]);
    }
  });
});

describe("a change made in Google Calendar", () => {
  const one = sub({ cancelDays: 7, note: "The family plan" });
  const same = syncItems([one], true)[0].lines;

  it("is put in words, with the subscription it would make", () => {
    const offer = offerOf(
      one,
      change({
        title: "Music for all",
        start: "2026-01-20",
        repeat: { every: 1, unit: "year" },
        lines: ["Amount: 12.50 EUR", "Cancel by: 14 days", "Note: Ask first"],
      }),
    );
    expect(offer.over).toBeNull();
    expect(offer.said).toHaveLength(6);
    expect(offer.said[0]).toBe("It is called Music for all");
    expect(offer.said[2]).toBe("It comes every year");
    expect(offer.draft).toEqual({
      name: "Music for all",
      amount: 1250,
      currency: "EUR",
      every: 1,
      unit: "year",
      from: "2026-01-20",
      cancelDays: 14,
      note: "Ask first",
    });
  });

  it("an amount that was taken out, or can't be read, changes no amount", () => {
    for (const first of [[], ["Amount: ask"], ["Amount:"]]) {
      const offer = offerOf(one, change({ lines: [...first, ...same.slice(1)] }));
      expect(offer.draft).toBeNull();
      expect(offer.said).toEqual(["The words PM wrote in its description are changed or gone"]);
    }
    // Somebody may type it as they like.
    const typed = offerOf(one, change({ lines: ["Amount: £11.99", ...same.slice(1)] }));
    expect(typed.draft).toMatchObject({ amount: 1199, currency: "GBP" });
  });

  it("a note or the days to cancel that were taken out are gone", () => {
    const { said, draft } = offerOf(one, change({ lines: same.slice(0, 1) }));
    expect(said).toEqual(["There is no last day to cancel", "The note is gone"]);
    expect(draft).toMatchObject({ cancelDays: null, note: "", amount: 1099 });
  });

  it("one that is over, or repeats some other way, is said and not taken over", () => {
    expect(offerOf(one, change({ gone: true }))).toMatchObject({ over: "gone", draft: null });
    expect(offerOf(one, change({ repeat: "ends" }))).toMatchObject({
      over: "ends",
      draft: null,
      said: [],
    });
    const other = offerOf(one, change({ repeat: "other" }));
    expect(other).toMatchObject({ over: null, draft: null });
    expect(other.said).toEqual(["It repeats in a way Finances can't keep"]);
  });

  it("counts only for a subscription that goes on", () => {
    const changes = [change(), change({ key: "gone" }), change({ key: "b2" })];
    const subs = [one, sub({ id: "b2", stopped: "2026-10-01" })];
    expect(offersOf(subs, changes).map((o) => o.sub.id)).toEqual(["a1"]);
  });
});

it("reads PM's answer, and nothing that isn't one", () => {
  const raw = {
    on: true,
    problem: false,
    changes: [
      { ...change({ repeat: { every: 2, unit: "week" } }) },
      { key: 7 },
      { key: "b", gone: false, title: 1, start: "soon", repeat: { every: 0 }, lines: [1, "x"] },
    ],
  };
  expect(readGoogle(raw)).toEqual({
    on: true,
    problem: false,
    changes: [
      change({ repeat: { every: 2, unit: "week" } }),
      change({ key: "b", repeat: "other", lines: ["x"] }),
    ],
  });
  for (const bad of [null, [], { on: 1, changes: [] }, { on: true }]) {
    expect(readGoogle(bad)).toBeNull();
  }
});

it("a setting from another version is left alone", () => {
  expect(readSettings(null)).toEqual({ kind: "none" });
  expect(readSettings({ v: 1, amounts: false })).toEqual({ kind: "ok", value: { amounts: false } });
  for (const bad of [{}, { v: 2, amounts: true }, { v: 1 }, "x"]) {
    expect(readSettings(bad)).toEqual({ kind: "unreadable" });
  }
});
