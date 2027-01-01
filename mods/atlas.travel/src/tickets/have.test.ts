// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's list is told that Travel has.

import { expect, it } from "vitest";
import { at, flight, stay, trip } from "../testing";
import { haveOf } from "./have";

it("says what each is called, the latest first, and leaves out what PM's list hasn't", () => {
  const one = trip({
    journeys: [
      flight({
        day: "2026-03-03",
        number: "XY 304",
        time: "09:40",
        from: at("LHR"),
        to: at("PVG"),
      }),
      flight({ day: "2026-03-09", by: "ferry" }),
      flight({
        day: "2026-03-10",
        by: "train",
        from: at("LIS"),
        to: { ...at("ATH"), airport: null },
      }),
    ],
    stays: [stay({ from: "2026-03-03", to: "2026-03-08", where: "The Old Mill", town: "Leeds" })],
  });
  const [train, first, nights] = haveOf([one]);
  expect(train).toEqual({
    ...{ kind: "train", from: "2026-03-10", to: "2026-03-10", time: null, number: null },
    start: ["Lisbon", expect.stringContaining("Lis"), "LIS"],
    end: ["Athens", "Greece"],
  });
  expect(first).toEqual({
    ...{ kind: "flight", from: "2026-03-03", to: "2026-03-03", time: "09:40", number: "XY 304" },
    start: ["London", "London Heathrow", "LHR"],
    end: ["Shanghai", "Shanghai Pudong", "PVG", "China"],
  });
  expect(nights).toEqual({
    ...{ kind: "stay", from: "2026-03-03", to: "2026-03-08", time: null, number: null },
    ...{ start: [], end: ["Leeds", "The Old Mill"] },
  });
});

it("stays within what one call may hold", () => {
  const journeys = Array.from({ length: 100 }, () => flight());
  const trips = Array.from({ length: 80 }, () => trip({ journeys }));
  const have = haveOf(trips);
  expect(have.length).toBeGreaterThan(3000);
  expect(have.length).toBeLessThanOrEqual(5000);
  expect(new TextEncoder().encode(JSON.stringify({ have })).length).toBeLessThan(1_000_000);
});
