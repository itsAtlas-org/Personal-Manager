// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Postcodes and towns" in the "Map data" window: the whole world by one press and none without one, nothing
// to choose, who hears it said beside the button, what came and what didn't, and a download that holds up
// nothing else in the window.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapDataInfo } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getMapData: vi.fn(),
  setMapStreaming: vi.fn(),
  downloadPlaceLists: vi.fn(),
  stopPlaceLists: vi.fn(),
  deletePlaceLists: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { LOOK_EVERY_MS, MapDataWindow } from "./MapDataWindow";

const MB = 1024 * 1024;
const at = new Date(2026, 11, 20, 10).getTime();
const later = new Date(2026, 11, 28, 10).getTime();
const ALL = ["towns", "world", "GB", "NL", "CA"];
const list = (name: string, bytes = 10 * MB, when = at) => ({ name, bytes, at: when });
const all = ALL.map((name) => list(name));

let now: MapDataInfo;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));
const button = (name: string) => screen.getByRole("button", { name });
const GET = "Download the postcodes and towns";
const STOP = "Stop downloading the postcodes and towns";
const DELETE = "Delete the postcodes and towns";
const section = () =>
  screen.getByRole("heading", { name: "Postcodes and towns" }).closest<HTMLElement>("section")!;
const words = () => screen.getByTestId("place-lists").textContent;
const buttons = () =>
  within(section())
    .queryAllByRole("button")
    .map((b) => b.textContent);
const streaming = () => screen.getByRole("switch", { name: "Stream the map" });
const said = () => screen.getByTestId("place-list-done").textContent;

async function appear(country?: string) {
  render(<MapDataWindow country={country} onClose={vi.fn()} />);
  await wait(0);
}
async function open(country?: string) {
  await appear(country);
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
    folder: "/home/pm/map/areas",
    folderIsOwn: true,
    listUnread: false,
    townLevel: true,
    lists: [],
    listsToGet: ALL,
    listsComing: [],
    listsMissed: [],
  };
  ipc.getMapData.mockImplementation(async () => now);
  ipc.setMapStreaming.mockImplementation(async (on: boolean) => (now = { ...now, streaming: on }));
  // As PM does: at once, with the lists in line.
  ipc.downloadPlaceLists.mockImplementation(
    async () => (now = { ...now, listsComing: now.listsToGet, listsToGet: [], listsMissed: [] }),
  );
  ipc.stopPlaceLists.mockImplementation(
    async () => (now = { ...now, listsComing: [], listsToGet: now.listsComing }),
  );
  ipc.deletePlaceLists.mockImplementation(
    async () => (now = { ...now, lists: [], listsToGet: ALL }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Postcodes and towns", () => {
  it("offers the whole world as one thing, says that it is no map, and who hears of it", async () => {
    await open();
    expect(words()).toMatch(
      /^Not on this computer yet\. About \d+ MB to download, and about \d+ MB once it's here\.$/,
    );
    expect(buttons()).toEqual(["Download"]);
    expect(within(section()).queryByRole("checkbox")).toBeNull();
    expect(within(section()).queryByRole("combobox")).toBeNull();
    const text = section().textContent;
    expect(text).toContain(
      "PM needs these lists to put people's pins on the map, also while you stream the map. They also tell PM which town a photo was taken in, so you can ask for it by the town. They cover the whole world, and they're no map themselves.",
    );
    expect(text).toContain("sends the address to nobody");
    expect(text).toContain("not at the door");
    expect(text).toContain(
      "GeoNames can see your internet address and that you asked for them, and nothing of whom you know or where.",
    );
    expect(screen.getByRole("link", { name: "CC BY 4.0" }).getAttribute("href")).toBe(
      "https://creativecommons.org/licenses/by/4.0/",
    );
    expect(text).toContain("Royal Mail copyright and database right");
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
  });

  it("stands after the map areas however the window was opened, and begins there for a country", async () => {
    const headings = () =>
      screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    await open();
    expect(headings()).toEqual([
      "Map areas",
      "Where areas are kept",
      "Postcodes and towns",
      "Kept on this computer",
    ]);
    expect(document.activeElement).not.toBe(section());
    cleanup();
    now = { ...now, listUnread: true };
    await open("NL");
    expect(headings().indexOf("Map areas")).toBe(0);
    expect(document.activeElement).toBe(section());
    // No press is made for them.
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
    // What matters whichever way the window was opened.
    expect(screen.getByRole("dialog").textContent).toContain("may still be in folders you chose");
  });

  it("leaves the keyboard where the person took it while PM was still looking", async () => {
    let answer: (info: MapDataInfo) => void = () => undefined;
    ipc.getMapData.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    await appear("GB");
    button("Close").focus();
    answer(now);
    await wait(0);
    expect(section()).toBeTruthy();
    expect(document.activeElement).toBe(button("Close"));
  });

  it("downloads by one press, once the button has been there a moment, and Stop never waits", async () => {
    await appear();
    await press(button(GET));
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    button(GET).focus();
    await press(button(GET));
    expect(ipc.downloadPlaceLists).toHaveBeenCalledTimes(1);
    expect(words()).toBe("Downloading… 0 of 5 parts are here.");
    expect(buttons()).toEqual(["Stop"]);
    // The same button, so the keyboard is still on it.
    expect(document.activeElement).toBe(button(STOP));
    now = { ...now, lists: [list("towns")], listsComing: ALL.slice(1) };
    await wait(LOOK_EVERY_MS);
    expect(words()).toBe("Downloading… 1 of 5 parts are here.");
    await press(button(STOP));
    expect(ipc.stopPlaceLists).toHaveBeenCalledTimes(1);
    expect(buttons()).toEqual(["Download the rest", "Delete"]);
    expect(words()).toMatch(/^A part is here, 10 MB\. The rest is about \d+ MB to download\.$/);
    expect(document.activeElement).toBe(button("Download the rest of the postcodes and towns"));
  });

  it("follows them, says when all is here, and looks no more after that", async () => {
    now = { ...now, listsComing: ALL, listsToGet: [] };
    await open();
    // A country's own file, which the world's was split into, is no part by itself.
    now = { ...now, lists: [...all, list("DE", 3 * MB, later)], listsComing: [] };
    await wait(LOOK_EVERY_MS);
    expect(words()).toBe("All on this computer, 53 MB, downloaded 20-12-2026.");
    expect(said()).toBe(words());
    expect(buttons()).toEqual(["Delete"]);
    const looks = ipc.getMapData.mock.calls.length;
    await wait(LOOK_EVERY_MS * 3);
    expect(ipc.getMapData).toHaveBeenCalledTimes(looks);
  });

  it("names the part that didn't come and why, and offers the rest", async () => {
    now = { ...now, listsComing: ["NL", "CA"], listsToGet: [], lists: all.slice(0, 3) };
    await open();
    const missed = [{ name: "NL", why: "PM couldn't reach GeoNames." }];
    // Not while the others still come.
    now = { ...now, listsComing: ["CA"], listsToGet: ["NL"], listsMissed: missed };
    await wait(LOOK_EVERY_MS);
    expect(said()).toBe("");
    expect(section().textContent).not.toContain("couldn't reach");
    now = { ...now, listsComing: [], lists: [...now.lists, list("CA")] };
    await wait(LOOK_EVERY_MS);
    expect(said()).toContain("Postcodes: Netherlands: PM couldn't reach GeoNames. A part is here");
    expect(within(section()).getByRole("listitem").textContent).toBe(
      "Postcodes: Netherlands: PM couldn't reach GeoNames.",
    );
    expect(buttons()).toEqual(["Download the rest", "Delete"]);
  });

  it("says a failure that was there before PM answered, and the same one a second time", async () => {
    const why = "PM couldn't reach GeoNames.";
    const missed = { listsMissed: [{ name: "world", why }] };
    ipc.downloadPlaceLists.mockImplementation(async () => (now = { ...now, ...missed }));
    await open();
    await press(button(GET));
    expect(said()).toContain(`The world's postcodes: ${why}`);
    let answer: () => void = () => undefined;
    ipc.downloadPlaceLists.mockImplementation(
      () => new Promise((done) => (answer = () => done(now))),
    );
    await press(button(GET));
    expect(said()).toBe("");
    await act(async () => answer());
    expect(said()).toContain(why);
  });

  it("doesn't delete what arrived under a press on Stop, and says when it is deleted", async () => {
    now = { ...now, listsComing: ["CA"], listsToGet: [], lists: all.slice(0, 4) };
    await open();
    now = { ...now, listsComing: [], lists: all };
    await wait(LOOK_EVERY_MS - PROMPT_GUARD_MS);
    await press(button(DELETE));
    expect(ipc.deletePlaceLists).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    button(DELETE).focus();
    await press(button(DELETE));
    expect(ipc.deletePlaceLists).toHaveBeenCalledTimes(1);
    expect(said()).toBe("The postcodes and towns are deleted.");
    // It isn't fetched again by itself, and the keyboard is on the one button there is.
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button(GET));
  });

  it("holds up nothing else while they come, and a switch turned meanwhile stays as it is", async () => {
    now = { ...now, listsComing: ALL, listsToGet: [] };
    await open();
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenLastCalledWith(false);
    // An answer that was made before the switch was turned.
    ipc.stopPlaceLists.mockImplementation(async () => ({
      ...now,
      streaming: true,
      listsComing: [],
      listsToGet: ALL,
    }));
    await press(button(STOP));
    expect(buttons()).toEqual(["Download"]);
    expect(streaming().getAttribute("aria-checked")).toBe("false");
  });

  it("says why a press didn't work, and can be pressed again", async () => {
    await open();
    ipc.downloadPlaceLists.mockRejectedValue("PM couldn't look at the map's data.");
    await press(button(GET));
    expect(screen.getByRole("alert").textContent).toContain("couldn't look at the map's data");
    expect(button(GET).getAttribute("aria-disabled")).toBeNull();
  });
});
