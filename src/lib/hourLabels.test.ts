// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { setRegionLocale } from "../kit/lib/region";
import { hourLabels } from "./hourLabels";

// A 12-hour label may hold a narrow no-break space; which one is the engine's choice.
const plain = (labels: string[]) => labels.map((l) => l.replace(/\s/g, " "));
const at = [0, 9, 12, 13].map((h) => new Date(Date.UTC(2030, 0, 15, h)));

afterEach(() => setRegionLocale(null));

describe("hourLabels", () => {
  it("writes a 24-hour clock's hours with their minutes", () => {
    for (const region of ["en-GB", "de-DE"]) {
      setRegionLocale(region);
      expect(hourLabels(at, "UTC")).toEqual(["00:00", "09:00", "12:00", "13:00"]);
    }
  });

  it("writes a 12-hour clock's as Google Calendar does", () => {
    setRegionLocale("en-US");
    expect(plain(hourLabels(at, "UTC"))).toEqual(["12 AM", "9 AM", "12 PM", "1 PM"]);
  });

  it("keeps the minutes of a zone that is not whole hours away", () => {
    setRegionLocale("en-US");
    expect(plain(hourLabels(at, "Asia/Kolkata"))[1]).toBe("2:30 PM");
    setRegionLocale("en-GB");
    expect(hourLabels(at, "Asia/Kathmandu")[1]).toBe("14:45");
  });
});
