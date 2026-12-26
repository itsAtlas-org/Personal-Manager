// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Place people on the map" in the "Map data" window: which lists are offered and in what order, who hears
// it said beside them, one list for each press and none without one, and a download that holds up nothing
// else in the window.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapDataInfo, PeopleCountry } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getMapData: vi.fn(),
  setMapStreaming: vi.fn(),
  peopleCountries: vi.fn(),
  downloadPlaceList: vi.fn(),
  deletePlaceList: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "slate", mode: "dark", accent: "mono", depth: "standard" }),
}));

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { LOOK_EVERY_MS, MapDataWindow } from "./MapDataWindow";

const MB = 1024 * 1024;
const uk = { name: "GB", bytes: 90 * MB, at: new Date(2026, 11, 20, 10).getTime() };
let now: MapDataInfo;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));
const button = (name: string) => screen.getByRole("button", { name });
const lists = () => [...section().querySelectorAll("li")].map((li) => li.textContent);
const section = () =>
  screen.getByRole("heading", { name: "Place people on the map" }).closest("section")!;
const streaming = () => screen.getByRole("switch", { name: "Stream the map" });

async function appear(people: PeopleCountry[] | null, country?: string) {
  if (people) ipc.peopleCountries.mockResolvedValue(people);
  else ipc.peopleCountries.mockRejectedValue("PM's data isn't open.");
  render(<MapDataWindow country={country} onClose={vi.fn()} />);
  await wait(0);
}
async function open(people: PeopleCountry[] | null, country?: string) {
  await appear(people, country);
  await wait(PROMPT_GUARD_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  now = {
    streaming: true,
    keptBytes: 0,
    keptCapBytes: 200 * MB,
    keptDays: 30,
    credit: "An invented town, not a real map",
    areas: [],
    listUnread: false,
    townLevel: true,
    lists: [],
    listComing: null,
  };
  ipc.getMapData.mockImplementation(async () => now);
  ipc.setMapStreaming.mockImplementation(async (on: boolean) => (now = { ...now, streaming: on }));
  ipc.downloadPlaceList.mockImplementation(async () => (now = { ...now, lists: [uk] }));
  ipc.deletePlaceList.mockImplementation(async () => (now = { ...now, lists: [] }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Place people on the map", () => {
  it("offers a list for each country people are in, and the towns, and says who hears of it", async () => {
    await open([
      { code: "GB", people: 12 },
      { code: "FR", people: 1 },
    ]);
    expect(lists()).toEqual([
      "United Kingdom12 people with a postcode or a region there. About 14 MB to download.Download",
      "France1 person with a postcode or a region there. 32 MB to download at most, and usually far less.Download",
      "Towns of the worldFor an address without a postcode, and for where someone is now. About 13 MB to download.Download",
    ]);
    const said = section().textContent;
    expect(said).toContain("sends the address to nobody");
    expect(said).toContain("not at the door");
    expect(said).toContain(
      "The lists come from GeoNames. It can see your internet address and which country's list you ask for",
    );
    expect(said).toContain(
      "Someone PM can't place by these lists isn't on the map, unless PM already knew where their address is.",
    );
    expect(said).toContain("GeoNames, CC BY 4.0. The one");
    expect(screen.getByRole("link", { name: "CC BY 4.0" }).getAttribute("href")).toBe(
      "https://creativecommons.org/licenses/by/4.0/",
    );
    expect(said).toContain("Royal Mail copyright and database right");
    expect(ipc.downloadPlaceList).not.toHaveBeenCalled();
  });

  it("begins with the country it was opened on, before anything else in the window", async () => {
    now = { ...now, lists: [uk], listUnread: true };
    await open([{ code: "FR", people: 2 }], "NL");
    expect(lists().map((text) => text!.slice(0, 11))).toEqual([
      "Netherlands",
      "France2 peo",
      "United King",
      "Towns of th",
    ]);
    expect(lists()[0]).toContain("No one there needs this list.");
    const heading = screen.getAllByRole("heading", { level: 3 })[0];
    expect(heading.textContent).toBe("Place people on the map");
    // What matters whichever way the window was opened.
    expect(document.body.textContent).toContain("may still be in folders you chose");
  });

  it("fetches the one that was pressed, once its button has been there a moment, and keeps the focus", async () => {
    await appear([{ code: "GB", people: 12 }], "GB");
    const get = button("Download: United Kingdom");
    await press(get);
    expect(ipc.downloadPlaceList).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    get.focus();
    await press(get);
    expect(ipc.downloadPlaceList.mock.calls).toEqual([["GB"]]);
    expect(button("Delete: United Kingdom")).toBe(document.activeElement);
    expect(lists()[0]).toContain("90 MB on this computer, downloaded 20-12-2026.");
    expect(screen.getByTestId("place-list-done").textContent).toBe("United Kingdom: downloaded.");
  });

  it("deletes one, and the second half of a double-click doesn't fetch it again", async () => {
    now = { ...now, lists: [uk] };
    await open([]);
    await press(button("Delete: United Kingdom"));
    expect(ipc.deletePlaceList.mock.calls).toEqual([["GB"]]);
    // Nobody is in that country and it isn't here, so it isn't offered. The towns still are.
    expect(lists()).toHaveLength(1);
    cleanup();
    now = { ...now, lists: [uk] };
    await open([{ code: "GB", people: 1 }]);
    await press(button("Delete: United Kingdom"));
    await press(button("Download: United Kingdom"));
    expect(ipc.downloadPlaceList).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    await press(button("Download: United Kingdom"));
    expect(ipc.downloadPlaceList).toHaveBeenCalledTimes(1);
  });

  it("holds up nothing else while one comes, and a switch turned meanwhile stays as it is", async () => {
    await open([{ code: "GB", people: 12 }]);
    let came: (info: MapDataInfo) => void = () => {};
    ipc.downloadPlaceList.mockReturnValue(new Promise<MapDataInfo>((r) => (came = r)));
    await press(button("Download: United Kingdom"));
    // One at a time.
    await press(button("Downloading…: United Kingdom"));
    await press(button("Download: Towns of the world"));
    expect(ipc.downloadPlaceList).toHaveBeenCalledTimes(1);
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenLastCalledWith(false);
    // The answer was made before the switch was turned.
    await act(async () => came({ ...now, streaming: true, lists: [uk] }));
    expect(streaming().getAttribute("aria-checked")).toBe("false");
    expect(button("Delete: United Kingdom")).toBeTruthy();
  });

  it("follows one that an earlier window began", async () => {
    now = { ...now, listComing: "GB" };
    await open([{ code: "GB", people: 12 }]);
    expect(button("Downloading…: United Kingdom").getAttribute("aria-disabled")).toBe("true");
    now = { ...now, listComing: null, lists: [uk] };
    await wait(LOOK_EVERY_MS);
    expect(button("Delete: United Kingdom")).toBeTruthy();
    const looks = ipc.getMapData.mock.calls.length;
    await wait(LOOK_EVERY_MS * 3);
    expect(ipc.getMapData).toHaveBeenCalledTimes(looks);
  });

  it("says why one didn't come, and offers it again", async () => {
    await open([{ code: "GB", people: 12 }]);
    ipc.downloadPlaceList.mockRejectedValue("PM couldn't reach GeoNames.");
    await press(button("Download: United Kingdom"));
    expect(screen.getByRole("alert").textContent).toContain("couldn't reach GeoNames");
    expect(button("Download: United Kingdom").getAttribute("aria-disabled")).toBeNull();
  });

  it("works without the count, and says that it couldn't be made", async () => {
    await open(null, "NL");
    expect(section().textContent).toContain("couldn't count which countries people are in");
    expect(lists()[0]).toContain("NetherlandsPM couldn't count the people there.");
    expect(lists().slice(-1)[0]).toContain("For an address without a postcode");
    expect(button("Download: Towns of the world")).toBeTruthy();
    expect(streaming()).toBeTruthy();
  });
});
