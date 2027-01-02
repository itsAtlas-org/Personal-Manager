// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own list of the places a mod offers: none is ticked, the ones PM has are left out, and what is kept is what
// was ticked, as the person named it, and only when the button is pressed. Every place is invented.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { PlaceOffered } from "../../kit/mapData";
import { BRITISH, setRegionLocale } from "../../kit/lib/region";
import { ModPageHooksContext, type ModPageHooks, type ModSource } from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";

const lookAtOfferedPlaces = vi.fn();
const keepOfferedPlaces = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  lookAtOfferedPlaces: (...args: unknown[]) => lookAtOfferedPlaces(...args),
  keepOfferedPlaces: (...args: unknown[]) => keepOfferedPlaces(...args),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));
vi.mock("../mapData/MapDataWindow", () => ({
  MapDataWindow: ({ country, onClose }: { country: string; onClose: () => void }) => (
    <button onClick={onClose}>{`Map data ${country}`}</button>
  ),
}));

const TRAVEL: ModSource = { modId: "atlas.travel", name: "Travel", tier: "first" };
const PLACES: PlaceOffered[] = [
  { name: "Home", kind: "home", at: [-12.01, 48.02], exact: "spot", nights: 240 },
  { name: "Work in Farmouth", kind: "work", at: [-12.02, 48], exact: "spot", days: 190 },
  { name: "Farmouth", kind: "other", at: [-12.3, 48.1], exact: "spot", nights: 21 },
  { name: "Lowport", kind: "other", at: [-9.13, 38.72], exact: "town" },
];
const FARMOUTH = "Farmouth, Nowhere";
const views = (towns: boolean, known: (string | null)[] = []) => ({
  towns,
  places: PLACES.map((_, n) => ({
    town: towns ? (n < 3 ? FARMOUTH : "Lowport, Nowhere") : null,
    known: known[n] ?? null,
  })),
});

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  setRegionLocale(BRITISH);
  vi.useFakeTimers();
  lookAtOfferedPlaces.mockReset().mockResolvedValue(views(true));
  keepOfferedPlaces.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setRegionLocale(null);
});

async function offer(places: readonly PlaceOffered[] = PLACES, session = "session-1") {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.offerPlaces!(TRAVEL, session, places)));
  await act(async () => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
  return opened;
}
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const tick = (name: RegExp) => fireEvent.click(box(name));
const button = (name: RegExp | string) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: RegExp | string) => act(async () => button(name).click());

it("ticks nothing by itself, and keeps what was ticked, as the person named it", async () => {
  expect(await offer()).toBe(true);
  expect(screen.getAllByRole<HTMLInputElement>("checkbox").some((one) => one.checked)).toBe(false);
  expect(button("Add to your places").disabled).toBe(true);
  expect(box(/^Home/).closest("label")?.textContent).toContain(
    "Home · Farmouth, Nowhere · about 240 nights",
  );
  tick(/^Work in/);
  tick(/^Farmouth/);
  tick(/^Lowport/);
  const [office] = screen.getAllByLabelText("Name");
  fireEvent.change(office, { target: { value: "The office" } });
  const [, , town] = screen.getAllByLabelText("What it is");
  fireEvent.change(town, { target: { value: "home" } });
  // Only the town of any other place, unless the person says so; work is kept to the spot.
  const spots = screen.getAllByRole<HTMLInputElement>("checkbox", { name: "Keep the exact spot" });
  expect(spots.map((one) => one.checked)).toEqual([true, false]);
  await press("Add 3 places");
  expect(keepOfferedPlaces).toHaveBeenCalledWith("session-1", [
    {
      ...{ name: "The office", kind: "work", spot: true },
      place: { at: [-12.02, 48], exact: "spot" },
    },
    {
      ...{ name: "Farmouth", kind: "other", spot: false },
      place: { at: [-12.3, 48.1], exact: "spot" },
    },
    {
      ...{ name: "Lowport", kind: "home", spot: true },
      place: { at: [-9.13, 38.72], exact: "town" },
    },
  ]);
  expect(screen.getByRole("status").textContent).toMatch(/^PM added 3 places to your list\./);
  await press("Done");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("leaves out what PM knows, and says which those are", async () => {
  lookAtOfferedPlaces.mockResolvedValue(views(true, ["Our house"]));
  await offer();
  expect(screen.queryByRole("checkbox", { name: /^Home/ })).toBeNull();
  expect(screen.getByText("On your list already: Our house.")).toBeTruthy();
  await press("Cancel");
  lookAtOfferedPlaces.mockResolvedValue(views(true, ["A", "B", "C", "D"]));
  await offer();
  expect(screen.getByText("PM knows all of these already.")).toBeTruthy();
  expect(keepOfferedPlaces).not.toHaveBeenCalled();
});

it("gets the list of towns when only the town is to be kept", async () => {
  lookAtOfferedPlaces.mockResolvedValue(views(false));
  await offer();
  tick(/^Farmouth/);
  expect(button("Add 1 place").disabled).toBe(true);
  await press("Get the lists");
  lookAtOfferedPlaces.mockResolvedValue(views(true));
  await press("Map data");
  // What was ticked is still ticked.
  expect(box(/^Farmouth/).checked).toBe(true);
  expect(button("Add 1 place").disabled).toBe(false);
});

it("asks for the exact spot where there is no town, and for a name", async () => {
  const found = views(true);
  found.places[2].town = null;
  lookAtOfferedPlaces.mockResolvedValue(found);
  await offer();
  tick(/^Farmouth/);
  expect(screen.getByText(/^There is no town near there\./)).toBeTruthy();
  expect(button("Add 1 place").disabled).toBe(true);
  tick(/^Keep the exact spot/);
  expect(button("Add 1 place").disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  " } });
  expect(button("Add 1 place").disabled).toBe(true);
});

it("says so when the mod is gone or PM can't keep them, and keeps the ticks", async () => {
  keepOfferedPlaces.mockResolvedValue(false);
  await offer();
  tick(/^Home/);
  await press("Add 1 place");
  expect(screen.getByText(/^Travel isn't open any more\./)).toBeTruthy();
  keepOfferedPlaces.mockRejectedValue("PM keeps at most 500 places.");
  await press("Add 1 place");
  expect(screen.getByText("PM keeps at most 500 places.")).toBeTruthy();
  expect(box(/^Home/).checked).toBe(true);
});

it("finds one among many, and takes no second list beside it", async () => {
  const many = Array.from({ length: 60 }, (_, n): PlaceOffered => ({
    ...PLACES[2],
    name: `Café ${n + 1}`,
  }));
  lookAtOfferedPlaces.mockResolvedValue({
    towns: true,
    places: many.map(() => ({ town: FARMOUTH, known: null })),
  });
  await offer(many);
  expect(screen.getAllByRole("checkbox")).toHaveLength(50);
  await press("Show more");
  expect(screen.getAllByRole("checkbox")).toHaveLength(60);
  fireEvent.change(screen.getByLabelText("Search by name or town"), { target: { value: "é 42" } });
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(await offer(many)).toBe(true);
  expect(await offer(many, "session-2")).toBe(false);
});
