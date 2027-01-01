// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's own places on the page: the switch, a dot's card, and the way back out of the streets.

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { OWN } from "../testing";
import { closePage, openPage, type Page } from "../testingPage";

afterEach(closePage);

const open = async (ownPlaces = OWN) => {
  const map = fakeMapData({ streaming: true, ownPlaces });
  return { map, ...(await openPage({}, { map })) };
};
const drawn = ({ drawing }: Pick<Page, "drawing">) =>
  drawing.now()?.own?.features.map(({ properties }) => properties?.name) ?? null;
const pressDot = ({ drawing }: Pick<Page, "drawing">, n: number | null) =>
  act(async () => drawing.options().events.pickedOwn(n));

it("the switch draws them, and with it off nothing of them is drawn or known", async () => {
  const page = await open();
  expect(drawn(page)).toBeNull();
  await page.press("Your places", "switch");
  expect(drawn(page)).toEqual(["Gull Steps", "Aunt Rowan's"]);
  await page.press("Your places", "switch");
  expect(drawn(page)).toBeNull();
});

it("a dot's card says what it is and how exactly PM knows it, and leads there", async () => {
  const page = await open();
  await page.press("Your places", "switch");
  await pressDot(page, 1);
  const town = screen.getByRole("region", { name: "Aunt Rowan's" });
  expect(town.textContent).toContain("PM knows the town, not the exact spot.");
  expect(page.drawing.now()?.own?.features[1].properties?.chosen).toBe(1);
  await page.press("Go there");
  // No closer than the town, as nothing closer is streamed.
  expect(page.drawing.went).toEqual([expect.objectContaining({ lng: 10, zoom: 10 })]);
  await pressDot(page, 0);
  expect(screen.getByRole("region", { name: "Gull Steps" }).textContent).toContain("Your home");
  await page.doing(() => fireEvent.keyDown(screen.getByRole("main"), { key: "Escape" }));
  expect(screen.queryByRole("region", { name: "Gull Steps" })).toBeNull();
});

it("a card stays with its place when the list changes, and goes with it", async () => {
  const page = await open();
  await page.press("Your places", "switch");
  await pressDot(page, 1);
  await page.doing(() => page.map.setOwnPlaces(OWN.slice(1)));
  expect(screen.getByRole("region", { name: "Aunt Rowan's" })).toBeTruthy();
  expect(page.drawing.now()?.own?.features[0].properties?.chosen).toBe(1);
  await page.doing(() => page.map.setOwnPlaces(OWN.slice(0, 1)));
  expect(screen.queryByRole("region", { name: "Aunt Rowan's" })).toBeNull();
});

it("the map goes back to the town before they are off", async () => {
  const { drawing, doing, press } = await open();
  await press("Your places", "switch");
  await doing(() => drawing.options().events.moved(drawing.view, false));
  await press("Your places", "switch");
  expect(drawing.told.filter((told) => told.startsWith("back"))).toEqual(["back to 10"]);
});

it("says where to add some when there are none", async () => {
  const { press } = await open([]);
  await press("Your places", "switch");
  expect(screen.getByRole("status").textContent).toMatch(/Add them in the Teach tab/);
});
