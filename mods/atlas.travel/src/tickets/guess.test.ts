// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Travel makes of a calendar's words. Every flight, train and hotel here is invented.

import { describe, expect, it } from "vitest";
import { at, flight, stay, trip } from "../testing";
import type { StayDraft, Trip } from "../trips/types";
import { guess, isKnown, ticketOf, type Found } from "./guess";
import { readPicked, type Booked, type Picked } from "./picked";

const event = (title: string, over: Partial<Picked> = {}): Picked => ({
  kind: "flight",
  title,
  place: "",
  from: "2026-07-01",
  to: "2026-07-01",
  time: "",
  booked: null,
  ...over,
});
/** What a mail says of a booking. */
const says = (over: Partial<Booked>): Booked => ({
  ...{ number: "", reference: "", hotel: "", town: "", country: "" },
  start: { name: "", code: "" },
  end: { name: "", code: "" },
  ...over,
});

/** "LHR-ATH XY 304", "?-ATH" for a place that is missing, and a town by its name. */
function short(found: Found): string {
  const name = (
    typed: Found extends never ? never : { end: { airport: string | null; town: string } | null },
  ) => (typed.end === null ? "?" : (typed.end.airport ?? typed.end.town));
  if (found.is === "stay") return `${name(found.place)}: ${found.where}`;
  return `${name(found.from)}-${name(found.to)} ${found.number}`.trim();
}
const one = (title: string, over: Partial<Picked> = {}, trips: readonly Trip[] = []): string =>
  short(guess([event(title, over)], trips)[0]);

describe("a flight", () => {
  it.each([
    // As Gmail writes it: where it goes in the title, where it leaves from in the place.
    ["Flight to Athens (XY 304)", "London LHR", "LHR-ATH XY 304"],
    ["Flight to Tokyo (XY 7)", "Paris CDG", "CDG-Tokyo XY 7"],
    ["LHR-ATH", "", "LHR-ATH"],
    ["XY304 LHR → ATH", "", "LHR-ATH XY 304"],
    ["Flight XYZ304 ATH to LHR", "", "ATH-LHR XYZ 304"],
    ["Flight to LHR from ATH", "", "ATH-LHR"],
    ["Flight from Lisbon to Athens", "", "LIS-ATH"],
    ["Flight Lisbon to Athens with Anna", "", "LIS-ATH"],
    ["Lisbon – Athens", "", "LIS-ATH"],
    ["Flight: Heathrow to Athens International Airport", "", "LHR-ATH"],
    ["FLIGHT TO ATHENS", "Heathrow Airport, Terminal 5", "LHR-ATH"],
    ["Flug nach Lissabon", "MUC", "MUC-?"],
    ["Flug von Berlin nach Athens", "", "BER-ATH"],
    ["Vuelo de Lisboa a Venezia", "", "LIS-VCE"],
    ["Vlucht van Amsterdam naar Lisboa", "", "AMS-LIS"],
    ["Volo da Lisboa a Venezia", "", "LIS-VCE"],
    ["Vol de Lisboa à Venezia", "", "LIS-VCE"],
    // A country's name is no airport's, though China Bay is in Sri Lanka and Lebanon in New Hampshire too.
    ["Flight to China (XY 88)", "London LHR", "LHR-? XY 88"],
    ["Flight to China with Anna", "London LHR", "LHR-?"],
    ["Flight to Lebanon", "London LHR", "LHR-BEY"],
    ["Flight to Shanghai Pudong, China", "London LHR", "LHR-PVG"],
    ["Flight to China Bay", "London LHR", "LHR-TRR"],
    ["Flight to London, Canada", "", "?-YXU"],
    // Unless it is the town's as well, or the country has only one.
    ["Flight to Singapore", "London LHR", "LHR-SIN"],
    ["Flight to Malta", "London LHR", "LHR-MLA"],
    ["Flight home", "", "?-?"],
    ["Flight to Grandma", "", "?-?"],
    ["Flight to the old mill", "", "?-?"],
  ])("%s, at %s", (title, place, expected) => {
    expect(one(title, { place })).toBe(expected);
  });

  it("leaves the airport open where a town has several, unless they use one of them", () => {
    expect(one("Flight to London", { place: "Athens ATH" })).toBe("ATH-London");
    const home = trip({ journeys: [flight({ from: at("LGW"), to: at("LIS") })] });
    expect(one("Flight to London", { place: "Athens ATH" }, [home])).toBe("ATH-LGW");
    // Another ticket says it as well.
    const both = guess(
      [
        event("Flight to London", { place: "Athens ATH", from: "2026-07-10", to: "2026-07-10" }),
        event("Flight to Athens", { place: "London LHR" }),
      ],
      [],
    );
    expect(both.map(short)).toEqual(["LHR-ATH", "ATH-LHR"]);
  });
});

it("a train goes from town to town", () => {
  const train = { kind: "train" } as const;
  expect(one("Train to York", { ...train, place: "Leeds Railway Station" })).toBe("Leeds-York");
  expect(one("Eurostar from London to Paris", train)).toBe("London-Paris");
  expect(one("Zug von Hamburg nach Berlin", train)).toBe("Hamburg-Berlin");
  expect(one("Train to York", { ...train, place: "London King's Cross" })).toBe("London-York");
});

describe("a stay", () => {
  const nights = { kind: "stay", from: "2026-07-01", to: "2026-07-05" } as const;
  it.each([
    ["Stay at The Old Mill", "1 Mill Lane, Leeds LS1 4AB, United Kingdom", "Leeds: The Old Mill"],
    ["Hotel: The Old Mill", "York Road, Leeds, UK", "Leeds: The Old Mill"],
    ["The Old Mill Hotel", "12 Rue Neuve, 69001 Lyon, France", "Lyon: The Old Mill Hotel"],
    ["Stay at The Old Mill", "Portland, OR 97201, USA", "Portland: The Old Mill"],
    ["Stay at The Old Mill", "", "?: The Old Mill"],
    ["Hotel in China", "", "?: "],
    ["Hotel in Luxembourg", "", "Luxembourg: "],
    ["Hotel in Lisbon", "", "Lisbon: "],
    ["The Old Mill Hotel in Lisbon", "", "Lisbon: The Old Mill Hotel"],
    ["Stay at The Old Mill", "Behind the church, France", "?: The Old Mill"],
  ])("%s, at %s", (title, place, expected) => {
    expect(one(title, { ...nights, place })).toBe(expected);
  });

  it("without a town, is where they flew that day", () => {
    const flown = event("Flight to Athens", { place: "London LHR" });
    const found = guess([event("Stay at The Old Mill", nights), flown], []);
    expect(found.map(short)).toEqual(["LHR-ATH", "Athens: The Old Mill"]);
  });
});

describe("a booking out of a mail", () => {
  const heathrow = { name: "Heathrow", code: "LHR" };
  it("is taken at its word, not at its title's", () => {
    const booked = says({
      ...{ number: "XY 304", reference: "QX7RTZ" },
      ...{ start: heathrow, end: { name: "Somewhere", code: "ATH" } },
    });
    const [found] = guess([event("Flight to Lisbon (ZZ 1)", { booked, time: "09:40" })], []);
    expect(short(found)).toBe("LHR-ATH XY 304");
    expect(ticketOf(found)).toMatchObject({ journey: { reference: "QX7RTZ", time: "09:40" } });
  });

  it("goes by the name of an airport without letters that Travel knows", () => {
    const to = (name: string, code = "") =>
      one("Flight", { booked: says({ start: heathrow, end: { name, code } }) });
    expect(to("Athens International Airport")).toBe("LHR-ATH");
    expect(to("Lisbon", "QQQ")).toBe("LHR-LIS");
    expect(to("The old mill")).toBe("LHR-?");
    expect(to("")).toBe("LHR-?");
  });

  it("a train has its stations", () => {
    const booked = says({
      ...{ number: "9014", start: { name: "Leeds", code: "" } },
      end: { name: "York Station", code: "" },
    });
    expect(one("Train 9014", { kind: "train", booked })).toBe("Leeds-York 9014");
  });

  it.each([
    ["Athens", "GR", "Athens, GR: Hotel in Rome"],
    ["Athens", "Greece", "Athens, GR: Hotel in Rome"],
    // A town that Travel doesn't know, in a country that it does.
    ["Little Example", "gb", "Little Example, GB: Hotel in Rome"],
    ["Athens", "Atlantis", "Athens, GR: Hotel in Rome"],
  ])("a stay in %s, %s", (town, country, expected) => {
    const booked = says({ hotel: "Hotel in Rome", town, country, reference: "88123" });
    const [found] = guess([event("Hotel", { kind: "stay", to: "2026-07-05", booked })], []);
    const { stay: kept } = ticketOf(found) as { stay: StayDraft };
    expect(`${kept.town}, ${kept.country}: ${kept.where}`).toBe(expected);
    expect(kept.reference).toBe("88123");
  });

  it("a stay without a town goes by its address", () => {
    const booked = says({ hotel: "The Old Mill" });
    const stays = { kind: "stay", to: "2026-07-05", booked } as const;
    expect(one("The Old Mill", { ...stays, place: "1 Mill Lane, Leeds, UK" })).toBe(
      "Leeds: The Old Mill",
    );
  });
});

it("nothing is kept while a place is missing", () => {
  const [half, whole] = guess(
    [event("Flight to Athens"), event("Flight to Athens", { place: "London LHR", time: "09:40" })],
    [],
  );
  expect(ticketOf(half)).toBeNull();
  expect(ticketOf(whole)).toEqual({
    journey: {
      ...{ by: "flight", day: "2026-07-01", time: "09:40", number: "", reference: "" },
      ...{ from: at("LHR"), to: at("ATH") },
    },
  });
});

describe("knows what a trip has already", () => {
  const have = [
    trip({
      journeys: [flight({ number: "xy304", time: "09:40" })],
      stays: [stay({ where: "The Old Mill" })],
    }),
  ];
  const known = (title: string, over: Partial<Picked> = {}): boolean =>
    isKnown(guess([event(title, { from: "2026-03-03", to: "2026-03-03", ...over })], [])[0], have);

  it("a flight by its number, or by its towns", () => {
    expect(known("Flight to Athens (XY 304)", { place: "London LHR" })).toBe(true);
    expect(known("Flight to Lisbon", { place: "London LGW" })).toBe(true);
    expect(known("Flight to Athens", { place: "London LHR" })).toBe(false);
    expect(known("Flight to Lisbon (XY 304)", { from: "2026-03-04", to: "2026-03-04" })).toBe(
      false,
    );
  });

  it("a flight that lacks a place here, which the person filled in there", () => {
    expect(known("Flight away", { place: "London LHR" })).toBe(true);
    expect(known("Flight away", { place: "Athens ATH" })).toBe(false);
    expect(known("Flight away", { time: "09:40" })).toBe(true);
    expect(known("Flight away")).toBe(false);
  });

  it("a stay by its hotel or its town, when they share a night", () => {
    const nights = { kind: "stay", from: "2026-03-03", to: "2026-03-10" } as const;
    expect(known("Stay at The Old Mill", nights)).toBe(true);
    expect(known("Hotel in Lisbon", nights)).toBe(true);
    expect(known("Hotel in Porto", nights)).toBe(false);
    expect(known("Hotel in Lisbon", { ...nights, from: "2026-03-10", to: "2026-03-12" })).toBe(
      false,
    );
  });
});

it("reads PM's message, and leaves out what isn't a booking", () => {
  const good = {
    ...{ uid: "a", kind: "flight", title: "Flight to Athens", place: null },
    from: { day: "2026-07-01", time: "09:40" },
    to: { day: "2026-07-01", time: null },
  };
  const bad = [
    null,
    3,
    { ...good, kind: "boat" },
    { ...good, from: { day: "soon" } },
    { ...good, title: 1 },
  ];
  expect(readPicked({ bookings: [good, ...bad], last: false })).toEqual({
    picked: [event("Flight to Athens", { time: "09:40" })],
    last: false,
  });
  expect(readPicked("no")).toEqual({ picked: [], last: true });
});
