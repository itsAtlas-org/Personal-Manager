// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's own travels on the page: the two switches, the year, and the way back out of the streets.

import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { travels } from "../testing";
import { closePage, openPage } from "../testingPage";

afterEach(closePage);

const open = (layers = [travels()]) =>
  openPage({}, { map: fakeMapData({ streaming: true, layers }) });

it("each switch draws its own part, and with neither on nothing is drawn or known", async () => {
  const { drawing, press } = await open();
  const drawn = () => {
    const now = drawing.now()?.travels;
    return now ? [now.routes.features.length, now.spots.features.length] : null;
  };
  expect(drawn()).toBeNull();
  await press("Plane routes", "switch");
  expect(drawn()).toEqual([1, 0]);
  await press("Hotspots", "switch");
  expect(drawn()).toEqual([1, 2]);
  await press("Plane routes", "switch");
  expect(drawn()).toEqual([0, 2]);
  await press("Hotspots", "switch");
  expect(drawn()).toBeNull();
});

it("a year can be chosen where there is more than one", async () => {
  const { drawing, press, doing } = await open();
  expect(screen.queryByLabelText("Which year of your travels")).toBeNull();
  await press("Hotspots", "switch");
  const year = screen.getByLabelText<HTMLSelectElement>("Which year of your travels");
  expect([...year.options].map(({ text }) => text)).toEqual(["All years", "2026", "2025", "2024"]);
  await doing(() => fireEvent.change(year, { target: { value: "2024" } }));
  expect(drawing.now()?.travels?.spots.features).toHaveLength(1);
  // Nothing was flown that year: it stays chosen all the same, and the others can be gone to.
  await press("Plane routes", "switch");
  await press("Hotspots", "switch");
  expect(year.value).toBe("2024");
  expect([...year.options].map(({ text }) => text)).toEqual(["All years", "2026", "2025", "2024"]);
  await doing(() => fireEvent.change(year, { target: { value: "" } }));
  expect(drawing.now()?.travels?.routes.features).toHaveLength(1);
});

it("the names of the hotspots' towns have their credit, while they are there", async () => {
  const { press } = await open();
  await press("Plane routes", "switch");
  expect(document.body.textContent).not.toContain("GeoNames");
  await press("Hotspots", "switch");
  expect(document.body.textContent).toContain("Hotspots' towns: GeoNames, CC BY 4.0");
});

it("the map goes back to the town before the last of them is off, and not while people are still shown", async () => {
  const { drawing, doing, press } = await open();
  await press("Hotspots", "switch");
  await doing(() => drawing.options().events.moved(drawing.view, false));
  await press("Show people", "switch");
  await press("Hotspots", "switch");
  expect(drawing.told.filter((told) => told.startsWith("back"))).toEqual([]);
  await press("Hotspots", "switch");
  await press("Show people", "switch");
  expect(drawing.told.filter((told) => told.startsWith("back"))).toEqual([]);
  await press("Hotspots", "switch");
  expect(drawing.told.filter((told) => told.startsWith("back"))).toEqual(["back to 10"]);
});

it("says where they come from when there are none", async () => {
  const { press } = await open([]);
  await press("Hotspots", "switch");
  expect(screen.getByRole("status").textContent).toMatch(/come from the Travel mod/);
});
