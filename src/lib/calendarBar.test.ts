// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Calendar's top bar, per view: what the add button makes and what its arrow lists, and what the
// Options button says is being left out.

import { describe, expect, it } from "vitest";
import { addOffer, leftOut } from "./calendarBar";

const offer = (over: Partial<Parameters<typeof addOffer>[0]> = {}) =>
  addOffer({ agenda: false, runway: false, google: true, zones: false, ...over });

describe("addOffer", () => {
  it("makes an event everywhere but the Agenda, which makes a task; the arrow has the other", () => {
    // Month, Year, and the text table's Day and Week.
    expect(offer()).toEqual({ main: "event", menu: ["task", "quick", "file"] });
    // Day and Week's grid, whose hours have the time zones.
    expect(offer({ zones: true })).toEqual({
      main: "event",
      menu: ["task", "quick", "file", "zone"],
    });
    // The Agenda's two layouts: a window is a column of the Runway.
    expect(offer({ agenda: true, runway: true })).toEqual({
      main: "task",
      menu: ["event", "window", "quick", "file"],
    });
    expect(offer({ agenda: true })).toEqual({ main: "task", menu: ["event", "quick", "file"] });
  });

  it("without a Google account makes a task in every view, and lists nothing that makes an event", () => {
    expect(offer({ google: false })).toEqual({ main: "task", menu: [] });
    expect(offer({ google: false, agenda: true })).toEqual({ main: "task", menu: [] });
    expect(offer({ google: false, agenda: true, runway: true })).toEqual({
      main: "task",
      menu: ["window"],
    });
    expect(offer({ google: false, zones: true })).toEqual({ main: "task", menu: ["zone"] });
  });
});

const out = (over: Partial<Parameters<typeof leftOut>[0]> = {}) =>
  leftOut({
    hideDone: false,
    hiddenDone: 0,
    allDayOnly: false,
    eventsHidden: false,
    ...over,
  });

describe("leftOut", () => {
  it("says nothing while the view shows everything", () => {
    expect(out()).toEqual({ count: 0, dot: false, words: null });
    // A count with the switch off is nothing hidden.
    expect(out({ hiddenDone: 3 })).toEqual({ count: 0, dot: false, words: null });
  });

  it("counts the done items hidden, in the singular too", () => {
    expect(out({ hideDone: true, hiddenDone: 4 })).toEqual({
      count: 4,
      dot: false,
      words: "4 done items hidden",
    });
    expect(out({ hideDone: true, hiddenDone: 1 }).words).toBe("1 done item hidden");
  });

  it("is a dot, said as the setting, when Show done is off and there is nothing to hide yet", () => {
    expect(out({ hideDone: true })).toEqual({ count: 0, dot: true, words: "Show done is off" });
  });

  it("is a dot for the all-day events alone, and for the Runway's events hidden", () => {
    expect(out({ allDayOnly: true })).toEqual({
      count: 0,
      dot: true,
      words: "only all-day events shown",
    });
    expect(out({ eventsHidden: true })).toEqual({ count: 0, dot: true, words: "events hidden" });
  });

  it("shows the number for the done items and a dot beside it for anything else left out", () => {
    expect(out({ hideDone: true, hiddenDone: 2, allDayOnly: true })).toEqual({
      count: 2,
      dot: true,
      words: "2 done items hidden, only all-day events shown",
    });
    expect(out({ hideDone: true, hiddenDone: 2, eventsHidden: true }).dot).toBe(true);
    // The number alone is the done items, so no dot with it.
    expect(out({ hideDone: true, hiddenDone: 2 }).dot).toBe(false);
  });
});
