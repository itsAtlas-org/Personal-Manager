// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's saved places on the page: bringing them in, the switch, the list, finding one, and its card.

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { toStored, type SavedPlace } from "../lib/saved";
import { closePage, openPage, type Page } from "../testingPage";

afterEach(closePage);

const PLACES: SavedPlace[] = [
  { name: "Harbour Bakery", list: "", lat: 55.1, lon: 9.2, isExact: true },
  { name: "Café Zoë", list: "Food", lat: 48.2, lon: 16.4, isExact: false },
  { name: "Tarn", list: "Lakes", lat: 47.6, lon: 13.1, isExact: true },
];
const open = (saved?: readonly SavedPlace[], showSaved = true) =>
  openPage(
    {},
    {
      map: fakeMapData({ streaming: true }),
      seed: saved && { saved: toStored(saved), settings: { showSaved } },
    },
  );
const drawn = ({ drawing }: Page) =>
  drawing.now()?.saved?.features.map(({ properties }) => properties?.name) ?? null;
const bring = async (page: Page, text: string, name = "Lakes.csv") => {
  const file = Object.assign(new File([text], name), { text: async () => text });
  await page.doing(() =>
    fireEvent.change(screen.getByLabelText("File to bring in"), { target: { files: [file] } }),
  );
};
const CSV =
  'Title,Note,URL\nTarn,,"https://www.google.com/maps/search/47.6,13.1"\nInn,,https://maps.google.com/?cid=1\n';

it("a file brings them in: they are on the map, kept, and there again the next time", async () => {
  const page = await open();
  expect(screen.queryByRole("switch", { name: "Saved places" })).toBeNull();
  await page.press("Saved places");
  expect(screen.getByRole("dialog").textContent).toContain("takeout.google.com");
  await bring(page, CSV);
  const told = screen.getByRole("dialog").textContent;
  expect(told).toContain("1 place is on the map now.");
  expect(told).toContain("1 was left out");
  expect(drawn(page)).toEqual(["Tarn"]);
  expect(screen.getByRole("switch", { name: "Saved places" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  const kept = page.pm.of("storage.set").find((args) => (args as { key: string }).key === "saved");
  expect((kept as { value: unknown }).value).toMatchObject({ v: 1, lists: ["Lakes"] });
});

it("a file without any says so, and leaves what was there", async () => {
  const page = await open(PLACES);
  await page.press("Find one");
  await bring(page, "{}", "settings.json");
  expect(screen.getByRole("dialog").textContent).toContain("no saved places in that file");
  expect(drawn(page)).toHaveLength(3);
});

it("the switch and the list choose what is drawn", async () => {
  const page = await open(PLACES, false);
  expect(drawn(page)).toBeNull();
  await page.press("Saved places", "switch");
  expect(drawn(page)).toHaveLength(3);
  const lists = screen.getByLabelText<HTMLSelectElement>("Which list of your saved places");
  expect([...lists.options].map(({ text }) => text)).toEqual([
    ...["All lists", "Starred places", "Food", "Lakes"],
  ]);
  await page.doing(() => fireEvent.change(lists, { target: { value: "2" } }));
  expect(drawn(page)).toEqual(["Tarn"]);
});

it("one is found by a part of its name, and the map goes there with its card open", async () => {
  const page = await open(PLACES, false);
  await page.press("Find one");
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Find a saved place"), { target: { value: "zoe FOOD" } });
  expect(dialog.getByText("1 place")).toBeTruthy();
  await page.press("Café ZoëFood");
  expect(screen.queryByRole("dialog")).toBeNull();
  const card = screen.getByRole("region", { name: "Café Zoë" });
  expect(card.textContent).toContain("About here");
  expect(document.activeElement).toBe(card);
  expect(drawn(page)).toHaveLength(3);
  expect(page.drawing.now()?.saved?.features[1].properties?.chosen).toBe(1);
  await page.doing(() => fireEvent.keyDown(card, { key: "Escape" }));
  expect(screen.queryByRole("region", { name: "Café Zoë" })).toBeNull();
});

it("a press on its dot opens its card, and a press beside it closes it", async () => {
  const page = await open(PLACES);
  const press = (n: number | null) =>
    act(async () => {
      const { events } = page.drawing.options();
      events.picked(null);
      events.pickedSaved(n);
    });
  await press(2);
  expect(screen.getByRole("region", { name: "Tarn" }).textContent).not.toContain("About here");
  await press(null);
  expect(screen.queryByRole("region", { name: "Tarn" })).toBeNull();
  // Off the map its card goes too.
  await press(2);
  await page.press("Saved places", "switch");
  expect(screen.queryByRole("region", { name: "Tarn" })).toBeNull();
});

it("all of them can be taken away again, after a question", async () => {
  const page = await open(PLACES);
  await page.press("Find one");
  await page.press("Remove all");
  expect(drawn(page)).toHaveLength(3);
  const sure = screen.getByRole("dialog", { name: "Remove all saved places?" });
  await page.doing(() => fireEvent.click(within(sure).getByRole("button", { name: "Remove all" })));
  expect(drawn(page)).toBeNull();
  expect(screen.getByRole("dialog").textContent).toContain("takeout.google.com");
});

it("the ones that are found go to PM's own window, to tick there", async () => {
  const map = fakeMapData({ streaming: true });
  const places = [...PLACES, { ...PLACES[0], name: "\u202eOdd\nname", list: "Odd" }];
  const page = await openPage({}, { map, seed: { saved: toStored(places), settings: {} } });
  await page.press("Find one");
  const dialog = within(screen.getByRole("dialog"));
  const find = (value: string) =>
    fireEvent.change(dialog.getByLabelText("Find a saved place"), { target: { value } });
  find("zoe");
  await page.press("Tell PM which are yours");
  expect(page.pm.of("places.offer")).toEqual([
    { places: [{ name: "Café Zoë", kind: "other", at: [16.4, 48.2], exact: "postcode" }] },
  ]);
  // A name from a file is made one that PM takes, so that it doesn't keep the others out.
  find("odd");
  await page.press("Tell PM which are yours");
  expect(page.pm.of("places.offer")[1]).toMatchObject({
    places: [{ name: "Odd name", exact: "spot" }],
  });
  map.setPermission("places.offer", false);
  await page.press("Tell PM which are yours");
  expect(screen.getByRole("dialog").textContent).toContain("That permission is off");
});

it("one goes there from its card", async () => {
  const page = await open(PLACES);
  await act(async () => page.drawing.options().events.pickedSaved(2));
  await page.press("Tell PM it's yours");
  expect(page.pm.of("places.offer")).toEqual([
    { places: [{ name: "Tarn", kind: "other", at: [13.1, 47.6], exact: "spot" }] },
  ]);
});
