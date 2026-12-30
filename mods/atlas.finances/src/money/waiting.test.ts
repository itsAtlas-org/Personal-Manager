// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM hands over of the ticked events, and what waits in storage, both read as untrusted.

import { describe, expect, it } from "vitest";
import { readPicked, readWaiting, writeWaiting } from "./waiting";

/** As `pick_tests.rs` has PM send it. */
const FILM = {
  uid: "film@example.com",
  title: "Film box",
  next: "2027-03-01",
  repeat: { every: 1, unit: "month" },
};

describe("what PM hands over", () => {
  it("is read field by field", () => {
    expect(readPicked({ events: [{ ...FILM, extra: 1 }] })).toEqual([
      {
        source: "film@example.com",
        name: "Film box",
        next: "2027-03-01",
        repeat: { every: 1, unit: "month" },
      },
    ]);
  });

  it("may have no id, no title and no rhythm", () => {
    const events = [{ ...FILM, uid: null, title: "", repeat: null }];
    expect(readPicked({ events })).toEqual([
      { source: null, name: "No title", next: "2027-03-01", repeat: null },
    ]);
  });

  it("leaves out what isn't an event", () => {
    for (const payload of [null, {}, { events: {} }, []]) expect(readPicked(payload)).toEqual([]);
    const events = [
      null,
      { ...FILM, title: 3 },
      { ...FILM, next: "2027-02-30" },
      { ...FILM, repeat: { every: 0, unit: "month" } },
      { ...FILM, repeat: { every: 1, unit: "day" } },
      { ...FILM, repeat: "monthly" },
      FILM,
    ];
    expect(readPicked({ events })).toHaveLength(1);
  });
});

describe("what waits", () => {
  const one = { id: "a1", ...readPicked({ events: [FILM] })[0] };

  it("comes back as it was kept", () => {
    expect(readWaiting(null)).toEqual({ kind: "none" });
    expect(readWaiting(writeWaiting([one]))).toEqual({ kind: "ok", value: [one] });
  });

  it("is unreadable as a whole when one of it is", () => {
    for (const items of [
      [one, one],
      [{ ...one, id: "A 1" }],
      [{ ...one, name: "" }],
      [{ ...one, source: 4 }],
      [{ ...one, repeat: { every: 1 } }],
    ]) {
      expect(readWaiting({ v: 1, items })).toEqual({ kind: "unreadable" });
    }
    expect(readWaiting({ v: 2, items: [] })).toEqual({ kind: "unreadable" });
  });
});
