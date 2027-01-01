// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Looking through what came of PM's list, as a person does. All of it is invented.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { connectPm } from "../lib/pm";
import { at, flight, memoryPm, trip, type MemoryPm } from "../testing";
import { readPicked } from "../tickets/picked";
import { createTravelStore } from "../trips/store";
import type { TravelStore } from "../trips/types";
import { TravelView } from "./TravelView";

let pm: MemoryPm;
let store: TravelStore;

beforeEach(async () => {
  setRegionLocale(BRITISH);
  const have = flight({ day: "2025-05-01", from: at("LHR"), to: at("OSL"), number: "XY 1" });
  pm = await memoryPm({
    seed: { trips: { v: 1, items: [trip({ from: have.day, to: have.day, journeys: [have] })] } },
  });
  let ids = 0;
  store = createTravelStore({
    today: () => "2026-12-20",
    newId: () => `new${(ids += 1)}`,
    likelyHome: () => "GB",
  });
  render(<TravelView store={store} />);
  await act(async () => {
    void store.start();
    await pm.quiet();
    await store.idle();
  });
});
afterEach(() => {
  store.close();
  cleanup();
  connectPm(null);
  setRegionLocale(null);
});

const booking = (kind: string, title: string, place: string | null, days: [string, string?]) => ({
  ...{ uid: title, kind, title, place },
  from: { day: days[0], time: kind === "flight" ? "09:40" : null },
  to: { day: days[1] ?? days[0], time: null },
});
const OSLO = booking("flight", "Flight to Oslo (XY 1)", "London LHR", ["2025-05-01"]);
const ATHENS = booking("flight", "Flight to Athens (XY 304)", "London LHR", ["2026-07-01"]);
const HOTEL = booking("stay", "Stay at The Old Mill", "Athens, Greece", [
  "2026-07-01",
  "2026-07-05",
]);
const HOME = booking("flight", "Flight home", "Athens ATH", ["2026-07-05"]);

const bringIn = (...bookings: unknown[]) => {
  fireEvent.click(screen.getByRole("button", { name: "Bring in trips" }));
  return act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Look there" }));
    await pm.quiet();
    store.bringIn(readPicked({ bookings, last: true }));
  });
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const dialog = () => within(screen.getByRole("dialog", { name: "Bring in tickets" }));
const lines = () =>
  dialog()
    .getAllByRole("checkbox")
    .map((box) => box.closest("label")?.textContent);

it("shows how each was understood, without what Travel has, and keeps the ticked ones", async () => {
  await bringIn(ATHENS, HOTEL, OSLO);
  expect(dialog().getByRole("status").textContent).toMatch(/^1 of the 3 is in Travel already\. /);
  expect(lines()).toEqual([
    "Flight to Athens01-07-2026 at 09:40 · London Heathrow (LHR) to Athens Eleftherios Venizelos (ATH) · XY 304",
    "The Old Mill01-07-2026 to 05-07-2026, 4 nights · Athens, Greece",
  ]);
  fireEvent.click(dialog().getByRole("checkbox", { name: /^The Old Mill/ }));
  press("Keep 1");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(store.get().trips).toHaveLength(2);
  expect(store.get().trips[1]).toMatchObject({
    ...{ from: "2026-07-01", to: "2026-07-01", stays: [] },
    journeys: [
      { number: "XY 304", time: "09:40", from: { airport: "LHR" }, to: { airport: "ATH" } },
    ],
  });
});

it("asks where one goes, and keeps it in the same trip once that is said", async () => {
  await bringIn(ATHENS, HOME);
  expect(dialog().getByRole("region", { name: "Something is missing" }).textContent).toContain(
    "Flight home05-07-2026 · Where to?",
  );
  press("Fill in");
  expect(screen.getByLabelText<HTMLInputElement>("From").value).toMatch(/\(ATH\)$/);
  fireEvent.change(screen.getByLabelText("To"), { target: { value: "LHR" } });
  fireEvent.mouseDown(screen.getByRole("option", { name: /^LHR/ }));
  fireEvent.click(screen.getByRole("option", { name: /^LHR/ }));
  fireEvent.change(screen.getByLabelText("Booking reference (optional)"), {
    target: { value: "ABC123" },
  });
  press("Save");
  expect(lines()).toHaveLength(2);
  press("Keep 2");
  expect(store.get().trips[1]).toMatchObject({ from: "2026-07-01", to: "2026-07-05" });
  expect(store.get().trips[1].journeys[1]).toMatchObject({
    reference: "ABC123",
    time: "09:40",
    to: { airport: "LHR" },
  });
});

it("says when a town has several airports, and lets the person choose", async () => {
  await bringIn(booking("flight", "Flight to Milan", "Athens ATH", ["2026-07-01"]));
  expect(lines()[0]).toMatch(/to Milan · Edit it to say which airport$/);
  press(/^Edit Flight to Milan/);
  press("Cancel");
  expect(lines()).toHaveLength(1);
  press("Cancel");
  expect(store.get().trips).toHaveLength(1);
});

it("says so when Travel has them all", async () => {
  await bringIn(OSLO);
  expect(dialog().getByRole("status").textContent).toBe("All of them are in Travel already.");
  press("Close");
  expect(screen.queryByRole("dialog")).toBeNull();
});
