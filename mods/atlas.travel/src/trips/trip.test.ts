// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a trip is made of.

import { describe, expect, it } from "vitest";
import { at, flight, stay, trip } from "../testing";
import { isOver, parts, towns, tripName, tripOf, visits, widened } from "./trip";

const home = (day: string) => flight({ id: "back", day, from: at("LIS"), to: at("LHR") });

describe("where a trip went", () => {
  it("is where the person says they stayed, whatever the airports are called", () => {
    const t = trip({ stays: [stay({ town: "Sintra" })], journeys: [flight(), home("2026-03-10")] });
    expect(visits(t)).toEqual([
      { town: "Sintra", country: "PT", day: "2026-03-03", until: "2026-03-10" },
    ]);
  });

  it("is where its journeys end otherwise, and not home again", () => {
    const t = trip({ journeys: [home("2026-03-10"), flight()] });
    expect(visits(t)).toEqual([
      { town: "Lisbon", country: "PT", day: "2026-03-03", until: "2026-03-03" },
    ]);
  });

  it("isn't where they only changed planes", () => {
    const t = trip({
      journeys: [
        flight({ id: "a", time: "08:00", to: at("AMS") }),
        flight({ id: "b", time: "12:00", from: at("AMS"), to: at("LIS") }),
      ],
    });
    expect(visits(t).map((v) => v.town)).toEqual(["Lisbon"]);
  });

  it("is a place they came back from the same day", () => {
    const t = trip({
      to: "2026-03-03",
      journeys: [
        flight({ id: "a", time: "08:00" }),
        flight({ id: "b", time: "19:00", from: at("LIS"), to: at("LHR") }),
      ],
    });
    expect(visits(t).map((v) => v.town)).toEqual(["Lisbon"]);
  });
});

it("a trip is called what the person says, or by its places", () => {
  const stays = ["Lisbon", "Porto", "Faro", "Lisbon"].map((town, n) => stay({ id: `s${n}`, town }));
  expect(tripName(trip({ name: "Spring", stays }))).toBe("Spring");
  expect(tripName(trip({ stays: stays.slice(0, 2) }))).toBe("Lisbon and Porto");
  expect(tripName(trip({ stays }))).toBe("Lisbon, Porto and 1 more");
  expect(towns(trip({ stays }))).toHaveLength(3);
  expect(tripName(trip())).toBe("A trip");
});

it("a trip is as long as what is in it, and never made shorter", () => {
  const t = trip({ journeys: [flight({ day: "2026-03-01" }), home("2026-03-12")] });
  expect(widened(t)).toMatchObject({ from: "2026-03-01", to: "2026-03-12" });
  expect(widened(trip())).toEqual(trip());
});

describe("a trip without exact days", () => {
  const month = trip({ known: "month", from: "2009-05-01", to: "2009-05-31" });
  it("still has whole months when something in it has a day", () => {
    const wide = widened({ ...month, journeys: [flight({ day: "2009-06-02" })] });
    expect(wide).toMatchObject({ known: "month", from: "2009-05-01", to: "2009-06-30" });
  });
  it("has the days of what is in it when it had none at all", () => {
    const none = trip({ known: "none", from: "", to: "" });
    expect(widened({ ...none, stays: [stay({ from: "", to: "" })] })).toMatchObject({ from: "" });
    expect(widened({ ...none, stays: [stay()] })).toMatchObject({
      ...{ known: "day", from: "2026-03-03", to: "2026-03-10" },
    });
  });
  it("is over once its month has begun, and takes no journey by its day", () => {
    expect(isOver(month, "2009-05-02")).toBe(true);
    expect(isOver(month, "2009-04-30")).toBe(false);
    expect(isOver(trip(), "2026-03-04")).toBe(false);
    expect(tripOf([month], flight({ day: "2009-05-10" }))).toBeNull();
  });
});

describe("the trip a new journey belongs to", () => {
  const out = trip({ id: "out", to: "2026-03-03", journeys: [flight()] });

  it("is the one it falls in, or touches", () => {
    const week = trip({ id: "week" });
    expect(tripOf([week], flight({ day: "2026-03-05" }))?.id).toBe("week");
    expect(tripOf([week], flight({ day: "2026-03-11" }))?.id).toBe("week");
    expect(tripOf([week], flight({ day: "2026-03-12" }))).toBeNull();
    const next = trip({ id: "next", from: "2026-03-11", to: "2026-03-14" });
    expect(tripOf([week, next], flight({ day: "2026-03-11" }))?.id).toBe("next");
  });

  it("is the one it brings home, weeks later", () => {
    expect(tripOf([out], home("2026-04-01"))?.id).toBe("out");
    expect(tripOf([out], home("2026-06-01"))).toBeNull();
  });

  it("isn't one that is home already, or that ended somewhere else", () => {
    const whole = trip({ ...out, to: "2026-03-10", journeys: [flight(), home("2026-03-10")] });
    expect(tripOf([whole], flight({ day: "2026-03-20" }))).toBeNull();
    expect(tripOf([out], flight({ day: "2026-03-20", from: at("MAD") }))).toBeNull();
  });
});

it("is told in the order it goes, the way there before the place", () => {
  const t = trip({
    stays: [stay({ id: "porto", town: "Porto", from: "2026-03-07" }), stay({ id: "lisbon" })],
    journeys: [home("2026-03-10"), flight({ id: "out" })],
  });
  const ids = parts(t).map((p) => (p.kind === "stay" ? p.stay.id : p.journey.id));
  expect(ids).toEqual(["out", "lisbon", "porto", "back"]);
});
