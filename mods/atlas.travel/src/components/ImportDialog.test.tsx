// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in a Timeline file, as a person does. The zips are read.test.ts's. All of it is invented.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { connectPm } from "../lib/pm";
import { townSpot } from "../places/towns";
import { memoryPm, refuse, type MemoryPm } from "../testing";
import { createTravelStore } from "../trips/store";
import type { TravelStore } from "../trips/types";
import { TravelView } from "./TravelView";

let pm: MemoryPm;
let store: TravelStore;

const newStore = () => {
  let ids = 0;
  return createTravelStore({
    today: () => "2026-12-20",
    newId: () => `new${(ids += 1)}`,
    likelyHome: () => "GB",
  });
};
async function show() {
  store = newStore();
  render(<TravelView store={store} />);
  await act(async () => {
    void store.start();
    await pm.quiet();
    await store.idle();
  });
}
beforeEach(async () => {
  setRegionLocale(BRITISH);
  pm = await memoryPm();
  await show();
});
afterEach(() => {
  store.close();
  cleanup();
  connectPm(null);
  setRegionLocale(null);
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const visit = (from: string, to: string, latLng: string) => ({
  startTime: `${from}T20:00:00.000+00:00`,
  endTime: `${to}T08:00:00.000+00:00`,
  visit: { topCandidate: { placeLocation: { latLng } } },
});
const HOME = "51.5000°, -0.1200°";
const LONDON = { town: "London", country: "GB" };
const timeline = {
  semanticSegments: [
    ...Array.from({ length: 12 }, (_, i) => {
      const day = `2026-${String(i + 1).padStart(2, "0")}-02`;
      return visit(day, day, HOME);
    }),
    {
      startTime: "2026-06-10T07:45:00.000+01:00",
      endTime: "2026-06-10T10:30:00.000+01:00",
      activity: {
        start: { latLng: "51.4700°, -0.4543°" },
        end: { latLng: "38.7742°, -9.1342°" },
        topCandidate: { type: "FLYING" },
      },
    },
    visit("2026-06-10", "2026-06-14", "38.71234°, -9.14321°"),
    visit("2026-09-05", "2026-09-07", "48.8600°, 2.3500°"),
  ],
};

const choose = (raw: unknown) => chooseText(JSON.stringify(raw), "Timeline.json");
async function chooseText(text: string, name: string) {
  const file = Object.assign(new File([text], name), { text: async () => text });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Files to bring in"), { target: { files: [file] } });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
const keep = async () => {
  await act(async () => {
    press("Keep them");
    await pm.quiet();
    await store.idle();
  });
};
const stored = (key: string) => JSON.stringify(pm.storage.get(key)?.value);

it("finds the trips, and keeps the ones that stay ticked, with only the towns", async () => {
  press("Bring in trips");
  await choose(timeline);
  press("Show the trips");
  expect(screen.getByText(/^Found 20 days in 3 towns\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /^Paris/ }));
  await keep();
  expect(store.get().trips).toHaveLength(1);
  expect(store.get().trips[0]).toMatchObject({
    from: "2026-06-10",
    to: "2026-06-14",
    stays: [{ town: "Lisbon" }],
    journeys: [{ from: { airport: "LHR" }, to: { airport: "LIS" }, time: "07:45" }],
  });
  // Paris was on those days, trip or not.
  press("Map");
  expect(screen.getByRole("button", { name: "Portugal" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "France" })).toBeTruthy();
  expect(screen.getByText(/^From your files: 20 days, .*, only the towns\.$/)).toBeTruthy();
  expect(stored("private-seen")).toBe('{"v":1,"years":[2026]}');
  expect(stored("private-seen-2026")).not.toContain("38.7");
});

describe("the homes", () => {
  const list = () => within(screen.getByRole("list", { name: "Your homes" }));
  const fill = (label: string, value: string) => {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };

  it("are asked about before any trip is shown, and are kept with them", async () => {
    press("Bring in trips");
    await choose(timeline);
    expect(list().getByText("London, United Kingdom")).toBeTruthy();
    expect(list().getByText(/^All the time · about \d+ nights$/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    press("Add a home");
    fireEvent.change(screen.getByLabelText("Town"), { target: { value: "Paris" } });
    fireEvent.click(screen.getByRole("option", { name: "Paris, France" }));
    press("Add");
    press("Show the trips");
    // A weekend in a town they have a home in is no trip.
    expect(screen.queryByRole("checkbox", { name: /^Paris/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /^Lisbon/ })).toBeTruthy();
    press("Change the homes");
    expect(list().getAllByRole("listitem")).toHaveLength(2);
    press("Show the trips");
    expect(store.get().homes).toBeNull();
    await keep();
    expect(store.get().homes).toEqual([
      { town: "London", country: "GB", from: "", to: "" },
      { town: "Paris", country: "FR", from: "", to: "" },
    ]);
    expect(stored("private-homes")).toContain("Paris");
    press("Map");
    press("Where you lived");
    press("Edit Paris, France");
    press("Take it out");
    await act(async () => {
      press("Save");
      await store.idle();
    });
    expect(store.get().homes).toHaveLength(1);
  });

  it("are offered for PM's own list, with the towns and no more", async () => {
    press("Bring in trips");
    await choose(timeline);
    press("Show the trips");
    await keep();
    press("Map");
    await act(async () => {
      press("Tell PM your places");
      await pm.quiet();
    });
    const [{ args }] = pm.of("places.offer");
    expect(args).toEqual({
      places: [{ name: "Home", kind: "home", at: townSpot(LONDON), exact: "town" }],
    });
    pm.answer("places.offer", refuse("MOD-3001", "Something else is open."));
    await act(async () => {
      press("Tell PM your places");
      await pm.quiet();
    });
    expect(screen.getByText("Something else is open.")).toBeTruthy();
  });

  it("have to be towns that Travel can find, and none of them means no trips", async () => {
    press("Bring in trips");
    await choose(timeline);
    press("Edit London, United Kingdom");
    fill("Town", "Nowhere at all");
    fireEvent.change(screen.getByLabelText("Country of Nowhere at all"), {
      target: { value: "GB" },
    });
    press("Save");
    expect(screen.getByText(/^Travel doesn't know where that is/)).toBeTruthy();
    press("Take it out");
    expect(screen.getByText(/^Add a home\./)).toBeTruthy();
    press("Show the trips");
    expect(screen.queryByRole("checkbox", { name: /^Lisbon/ })).toBeNull();
  });
});

it("splits a trip that is two, and joins two that are one", async () => {
  const fly = (day: string, from: string, to: string) => ({
    startTime: `${day}T10:00:00.000+01:00`,
    endTime: `${day}T12:00:00.000+01:00`,
    activity: {
      start: { latLng: from },
      end: { latLng: to },
      topCandidate: { type: "FLYING" },
    },
  });
  const PARIS = "48.8600°, 2.3500°";
  const [segments, lisbon, porto] = [
    timeline.semanticSegments.filter((s) => s.startTime < "2026-06-10" || s.startTime > "2026-09"),
    visit("2026-06-10", "2026-06-14", "38.71234°, -9.14321°"),
    visit("2026-06-14", "2026-06-17", "41.1500°, -8.6100°"),
  ];
  press("Bring in trips");
  await choose({
    semanticSegments: [
      ...segments,
      ...[lisbon, porto, fly("2026-06-17", "41.2400°, -8.6800°", "49.0100°, 2.5500°")],
      visit("2026-06-17", "2026-06-20", PARIS),
    ],
  });
  press("Show the trips");
  const names = () =>
    within(screen.getByRole("group", { name: "Trips" }))
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")?.textContent ?? "");
  expect(names()).toHaveLength(2);
  const row = "Split or join Lisbon, Porto and 1 more";
  expect(screen.getByRole("button", { name: row }).textContent).toBe("This may be 2 trips");
  press(row);
  expect(screen.getByText("You flew to France here")).toBeTruthy();
  press("Split before Paris");
  expect(names().map((n) => n.slice(0, 16))).toEqual([
    expect.stringMatching(/^Paris/),
    expect.stringMatching(/^Paris/),
    expect.stringMatching(/^Lisbon and Porto/),
  ]);
  // The one that is left is still open. Both halves are ticked, as the whole was.
  fireEvent.click(screen.getByRole("button", { name: /^Join with Paris/ }));
  expect(names()).toHaveLength(2);
  press("Split before Paris");
  await keep();
  const kept = () =>
    store
      .get()
      .trips.map((t) => [t.from, t.to, t.journeys.length])
      .sort();
  expect(kept()).toEqual([
    ["2026-06-10", "2026-06-17", 0],
    ["2026-06-17", "2026-06-20", 1],
    ["2026-09-05", "2026-09-07", 0],
  ]);
});

it("keeps the exact spots when that is chosen, until they are to be forgotten", async () => {
  press("Bring in trips");
  fireEvent.click(screen.getByRole("radio", { name: /^The exact spot/ }));
  await choose(timeline);
  press("Show the trips");
  await keep();
  expect(stored("private-seen-2026")).toContain("38.7123,-9.1432");
  press("Map");
  press("Keep only the towns");
  await act(async () => {
    press("Forget them");
    await pm.quiet();
    await store.idle();
  });
  expect(stored("private-seen-2026")).not.toContain("38.7");
  expect(stored("private-seen-2026")).toContain("Lisbon");
});

it("has the days again when the page is opened again, offers no trip twice, and deletes them", async () => {
  press("Bring in trips");
  await choose(timeline);
  press("Show the trips");
  await keep();
  store.close();
  cleanup();
  await show();
  expect(store.get().seen.size).toBe(20);
  press("Bring in trips");
  await choose(timeline);
  press("Show the trips");
  expect(screen.getByText(/no trip in them that isn't in Travel already/)).toBeTruthy();
  press("Cancel");
  press("Map");
  press("Delete these days");
  await act(async () => {
    press("Delete");
    await pm.quiet();
    await store.idle();
  });
  expect(store.get().seen.size).toBe(0);
  expect(store.get().trips).toHaveLength(2);
});

it("takes the country they were in the most as home, until they say another", async () => {
  store.close();
  cleanup();
  store = createTravelStore({
    today: () => "2026-12-20",
    newId: () => `x${Math.random().toString(36).slice(2)}`,
    likelyHome: () => "US",
  });
  render(<TravelView store={store} />);
  await act(async () => {
    void store.start();
    await pm.quiet();
  });
  expect(store.get().home).toBe("US");
  press("Bring in trips");
  await choose(timeline);
  press("Show the trips");
  await keep();
  expect(store.get()).toMatchObject({ home: "GB", homeGuessed: true });
  press("Map");
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Where you live, which isn't counted"), {
      target: { value: "PT" },
    });
    await store.idle();
  });
  expect(store.get()).toMatchObject({ home: "PT", homeGuessed: false });
});

it("brings in a flight log, as trips of which the wrong ones are unticked", async () => {
  press("Bring in trips");
  const lines = [
    "Date,From,To,Flight_Number",
    "2026-03-10,LIS,LHR,XY305",
    "2026-03-03,LHR,LIS,XY304",
    "2025-05-02,LHR,ATH,XY1",
    "2019,LHR,ATH,XY1",
    "2018-02-02,LHR,QQQ,XY9",
  ].join("\n");
  await chooseText(lines, "flights.csv");
  expect(
    screen.getByText("Found 3 flights in the flight log. Untick what isn't right."),
  ).toBeTruthy();
  expect(screen.getByText("1 line without a whole date was left out.")).toBeTruthy();
  expect(screen.getByText(/^1 line has an airport .* left out: QQQ\.$/)).toBeTruthy();
  expect(screen.queryByText(/days in/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^Athens/ }));
  await keep();
  expect(store.get().trips).toHaveLength(1);
  expect(store.get().trips[0]).toMatchObject({ from: "2026-03-03", to: "2026-03-10" });
  expect(store.get().trips[0].journeys).toHaveLength(2);
  // Nothing was brought in from Google, so nothing says so.
  expect(screen.queryByText(/^From your files/)).toBeNull();
  press("Bring in trips");
  await chooseText(lines.split("\n").slice(0, 3).join("\n"), "flights.csv");
  expect(screen.getByText("Travel has every flight in the flight log already.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Keep them" }).disabled).toBe(true);
});

it("says what is wrong with a file, and another can be chosen", async () => {
  press("Bring in trips");
  await choose({ hello: 1 });
  expect(screen.getByText("That isn't a Timeline file from Google.")).toBeTruthy();
  await choose(timeline);
  press("Show the trips");
  expect(screen.getByRole("button", { name: "Keep them" })).toBeTruthy();
});

describe("Travel's own file", () => {
  const file = (...trips: unknown[]) => ({ format: "pm-travel-trips", version: 1, trips });
  const fjords = {
    ...{ name: "Fjords", kind: "cruise", people: 2, from: "2009-05" },
    places: [{ town: "Bergen", country: "Norway" }],
    costs: [{ category: "transport", amount: 1200, currency: "EUR", what: "Cabin" }],
  };

  it("shows the trips before it keeps them, and what is wrong with the others", async () => {
    press("Bring in trips");
    const wrong = { name: "Skiing", from: "2010-13", costs: [{ amount: 5 }] };
    await choose(file(fjords, { name: "Harbour", from: "2011" }, wrong));
    expect(store.get().trips).toEqual([]);
    const own = screen.getByRole("group", { name: /^Trips in Travel's file/ });
    expect(own.textContent).toContain("FjordsMay 2009 · 1 place · 1 cost");
    expect(screen.getByText(/2010-13/)).toBeTruthy();
    expect(screen.getByText(/currency.* is missing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Harbour/ }));
    await keep();
    expect(store.get().trips).toMatchObject([
      { name: "Fjords", kind: "cruise", people: 2, known: "month", costs: [{ amount: 120000 }] },
    ]);
  });

  it("skips what is there already", async () => {
    press("Bring in trips");
    await choose(file(fjords));
    await keep();
    press("Bring in trips");
    await choose(file(fjords, { name: "Harbour", from: "2011" }));
    expect(screen.queryByRole("checkbox", { name: /^Fjords/ })).toBeNull();
    await keep();
    expect(store.get().trips.map((t) => t.name)).toEqual(["Fjords", "Harbour"]);
  });

  it("of a newer Travel is not read", async () => {
    press("Bring in trips");
    await choose({ ...file(), version: 2 });
    expect(screen.getByText(/newer/)).toBeTruthy();
  });
});
