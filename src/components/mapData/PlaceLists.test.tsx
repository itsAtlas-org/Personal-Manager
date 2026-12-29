// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Postcode lists" in the "Map data" window: they are called what they are and stand after the map areas,
// which are offered and in what order, several ticked and fetched by one press and none without one, who
// hears it said beside that button, and a download that holds up nothing else in the window.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapDataInfo, PeopleCountry } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getMapData: vi.fn(),
  setMapStreaming: vi.fn(),
  peopleCountries: vi.fn(),
  downloadPlaceLists: vi.fn(),
  stopPlaceList: vi.fn(),
  deletePlaceList: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { LOOK_EVERY_MS, MapDataWindow } from "./MapDataWindow";
import { totalWords } from "./placeWords";

const MB = 1024 * 1024;
const at = new Date(2026, 11, 20, 10).getTime();
const uk = { name: "GB", bytes: 90 * MB, at };
const france = { name: "FR", bytes: 3 * MB, at };
let now: MapDataInfo;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));
const button = (name: string) => screen.getByRole("button", { name });
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const download = () => button("Download selected");
const section = () =>
  screen.getByRole("heading", { name: "Postcode lists" }).closest<HTMLElement>("section")!;
const rows = () => within(section()).getAllByRole("listitem");
const lists = () => rows().map((li) => li.textContent);
const streaming = () => screen.getByRole("switch", { name: "Stream the map" });
const said = () => screen.getByTestId("place-list-done").textContent;

const UK = "Postcode list: United Kingdom";
const FRANCE = "Postcode list: France";
const TOWN_LIST = "List of towns: the whole world";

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
    listsComing: [],
    listsMissed: [],
    listCountries: ["BE", "FR", "GB", "NL"],
  };
  ipc.getMapData.mockImplementation(async () => now);
  ipc.setMapStreaming.mockImplementation(async (on: boolean) => (now = { ...now, streaming: on }));
  // As PM does: at once, with the lists in line.
  ipc.downloadPlaceLists.mockImplementation(
    async (names: string[]) => (now = { ...now, listsComing: [...now.listsComing, ...names] }),
  );
  ipc.stopPlaceList.mockImplementation(
    async (name: string) =>
      (now = { ...now, listsComing: now.listsComing.filter((other) => other !== name) }),
  );
  ipc.deletePlaceList.mockImplementation(async () => (now = { ...now, lists: [] }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Postcode lists", () => {
  it("calls each what it is, says that it is no map, and who hears of it", async () => {
    await open([
      { code: "GB", people: 12 },
      { code: "FR", people: 1 },
    ]);
    expect(lists()).toEqual([
      `${UK}12 people with a postcode or a region there. About 14 MB to download.`,
      `${FRANCE}1 person with a postcode or a region there. 32 MB to download at most, and usually far less.`,
      `${TOWN_LIST}For an address without a postcode, and for where someone is now. About 13 MB to download.`,
    ]);
    const words = section().textContent;
    expect(words).toContain(
      "A postcode list isn't a map. PM needs it to put people's pins on the map, also while you stream the map. Once it's here, placing people works without the internet, but it brings no map to look at.",
    );
    expect(words).toContain("sends the address to nobody");
    expect(words).toContain("not at the door");
    expect(words).toContain(
      "The lists come from GeoNames. It can see your internet address and which countries' lists you ask for",
    );
    expect(words).toContain(
      "Someone PM can't place by these lists isn't on the map, unless PM already knew where their address is.",
    );
    expect(words).toContain("GeoNames, CC BY 4.0. The one");
    expect(screen.getByRole("link", { name: "CC BY 4.0" }).getAttribute("href")).toBe(
      "https://creativecommons.org/licenses/by/4.0/",
    );
    expect(words).toContain("Royal Mail copyright and database right");
    // Nothing is ticked for anybody who only opened the window.
    expect(words).toContain("Tick the lists you want.");
    await press(download());
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
  });

  it("stands after the map areas however the window was opened, and begins there for a country", async () => {
    const headings = () =>
      screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    const dialog = () => screen.getByRole("dialog", { name: "Map data" });
    await open([]);
    const inOrder = headings();
    expect(inOrder.indexOf("Map areas")).toBeGreaterThanOrEqual(0);
    expect(inOrder.indexOf("Map areas")).toBeLessThan(inOrder.indexOf("Postcode lists"));
    expect(document.activeElement).not.toBe(section());
    cleanup();
    now = { ...now, lists: [uk], listUnread: true };
    await open([{ code: "FR", people: 2 }], "NL");
    expect(headings().slice(0, 2)).toEqual(["Map areas", "Postcode lists"]);
    expect(document.activeElement).toBe(section());
    // The one the person came for is the first, and ticked. No press is made for them.
    expect(lists().map((text) => text!.slice(0, 26))).toEqual([
      "Postcode list: Netherlands",
      "Postcode list: France2 peo",
      "Postcode list: United King",
      "List of towns: the whole w",
    ]);
    expect(lists()[0]).toContain("NetherlandsIt helps once somebody has an address there. About");
    expect(box("Postcode list: Netherlands").checked).toBe(true);
    expect(box(FRANCE).checked).toBe(false);
    expect(section().textContent).toContain("1 list, about 4 MB.");
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
    // What matters whichever way the window was opened.
    expect(dialog().textContent).toContain("may still be in folders you chose");
  });

  it("leaves the keyboard where the person took it while PM was still looking", async () => {
    let answer: (info: MapDataInfo) => void = () => undefined;
    ipc.getMapData.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    await appear([], "GB");
    button("Close").focus();
    answer(now);
    await wait(0);
    expect(section()).toBeTruthy();
    expect(document.activeElement).toBe(button("Close"));
  });

  it("fetches all that are ticked by one press, once the button has been there a moment", async () => {
    await appear([
      { code: "GB", people: 12 },
      { code: "NL", people: 2 },
      { code: "FR", people: 1 },
    ]);
    fireEvent.click(box(TOWN_LIST));
    fireEvent.click(box(UK));
    fireEvent.click(box(FRANCE));
    fireEvent.click(box("Postcode list: Netherlands"));
    fireEvent.click(box("Postcode list: Netherlands"));
    expect(section().textContent).toContain(
      "3 lists: about 27 MB, and 1 more of 32 MB at most, and usually far less.",
    );
    await press(download());
    expect(ipc.downloadPlaceLists).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    download().focus();
    await press(download());
    expect(ipc.downloadPlaceLists.mock.calls).toEqual([[["GB", "FR", "towns"]]]);
    // One comes and the others wait, each row says which, and the button is there for more.
    expect(lists().slice(0, 1)).toEqual([`${UK}Downloading…Stop`]);
    expect(lists().slice(2)).toEqual([`${FRANCE}WaitingCancel`, `${TOWN_LIST}WaitingCancel`]);
    expect(document.activeElement).toBe(download());
    expect(download().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box("Postcode list: Netherlands"));
    await press(download());
    expect(ipc.downloadPlaceLists).toHaveBeenLastCalledWith(["NL"]);
  });

  it("follows them, says what became of each, and looks no more once none is on its way", async () => {
    const why = "GeoNames has no postcode list for that country.";
    now = { ...now, listsComing: ["GB", "FR", "towns"] };
    await open([{ code: "GB", people: 12 }]);
    // One nobody is in has a row all the same while it comes.
    expect(lists()[1]).toBe(`${FRANCE}WaitingCancel`);
    now = { ...now, lists: [uk], listsComing: ["FR", "towns"] };
    await wait(LOOK_EVERY_MS);
    expect(said()).toBe(`${UK}: downloaded.`);
    expect(lists()[0]).toContain("90 MB on this computer, downloaded 20-12-2026.");
    expect(lists()[1]).toBe(`${FRANCE}Downloading…Stop`);
    now = { ...now, listsComing: ["towns"], listsMissed: [{ name: "FR", why }] };
    await wait(LOOK_EVERY_MS);
    expect(said()).toBe(`${FRANCE}: ${why}`);
    // It can be ticked again, and says why it isn't here.
    expect(lists()[1]).toContain(why);
    expect(box(FRANCE).checked).toBe(false);
    now = { ...now, listsComing: [] };
    await wait(LOOK_EVERY_MS);
    expect(said()).toBe(`${TOWN_LIST}: stopped.`);
    const looks = ipc.getMapData.mock.calls.length;
    await wait(LOOK_EVERY_MS * 3);
    expect(ipc.getMapData).toHaveBeenCalledTimes(looks);
  });

  it("takes one back that waits and stops the one that comes, at once, and the keyboard stays there", async () => {
    now = { ...now, listsComing: ["GB", "towns"] };
    await appear([{ code: "GB", people: 12 }]);
    const cancel = button(`Cancel the download. ${TOWN_LIST}`);
    cancel.focus();
    await press(cancel);
    expect(ipc.stopPlaceList.mock.calls).toEqual([["towns"]]);
    expect(document.activeElement).toBe(box(TOWN_LIST));
    await press(button(`Stop downloading. ${UK}`));
    expect(ipc.stopPlaceList).toHaveBeenLastCalledWith("GB");
    expect(box(UK).checked).toBe(false);
  });

  it("keeps the keyboard in the lists when a whole row goes, and unticks the country it opened on", async () => {
    now = { ...now, listsComing: ["GB", "FR"] };
    await appear([], "GB");
    const cancel = button(`Cancel the download. ${FRANCE}`);
    cancel.focus();
    await press(cancel);
    expect(lists().join()).not.toContain(FRANCE);
    expect(document.activeElement).toBe(section());
    await press(button(`Stop downloading. ${UK}`));
    expect(box(UK).checked).toBe(false);
    // The second click of two on that button.
    fireEvent.click(box(UK).closest("li")!.querySelector("label")!, { detail: 2 });
    expect(box(UK).checked).toBe(false);
  });

  it("says a failure that was there before PM answered, and the same one a second time", async () => {
    const why = "PM couldn't reach GeoNames.";
    ipc.downloadPlaceLists.mockImplementation(
      async () => (now = { ...now, listsMissed: [{ name: "GB", why }] }),
    );
    await open([{ code: "GB", people: 12 }]);
    fireEvent.click(box(UK));
    await press(download());
    expect(said()).toBe(`${UK}: ${why}`);
    let answer: () => void = () => undefined;
    ipc.downloadPlaceLists.mockImplementation(
      () => new Promise((done) => (answer = () => done(now))),
    );
    fireEvent.click(box(UK));
    await press(download());
    expect(said()).toBe("");
    await act(async () => answer());
    expect(said()).toBe(`${UK}: ${why}`);
  });

  it("doesn't delete one that arrived under a press on Stop", async () => {
    now = { ...now, listsComing: ["GB"] };
    await open([{ code: "GB", people: 12 }]);
    now = { ...now, listsComing: [], lists: [uk] };
    await wait(LOOK_EVERY_MS - PROMPT_GUARD_MS);
    await press(button(`Delete. ${UK}`));
    expect(ipc.deletePlaceList).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    await press(button(`Delete. ${UK}`));
    expect(ipc.deletePlaceList.mock.calls).toEqual([["GB"]]);
    expect(said()).toBe(`${UK}: deleted.`);
    expect(document.activeElement).not.toBe(document.body);
    // It isn't fetched again by itself, nor ticked.
    expect(box(UK).checked).toBe(false);
  });

  it("adds a country nobody is in, ticked, and says when that helps", async () => {
    await open([{ code: "GB", people: 12 }]);
    const another = screen.getByRole("combobox", { name: "Another country" });
    expect(section().textContent).toContain("Its list helps once somebody has an address there.");
    const names = within(another)
      .getAllByRole("option")
      .map((option) => option.textContent);
    // Those there is a list for, without the one that has a row.
    expect(names).toEqual(["Choose a country…", "Belgium", "France", "Netherlands"]);
    const add = button("Add the country");
    await press(add);
    // Every letter typed in it picks one, so picking alone adds none.
    fireEvent.change(another, { target: { value: "BE" } });
    expect(rows()).toHaveLength(2);
    for (const value of ["NL", "FR"]) {
      fireEvent.change(another, { target: { value } });
      await press(add);
    }
    expect(lists().map((text) => text!.slice(0, 20))).toEqual([
      "Postcode list: Unite",
      "Postcode list: Franc",
      "Postcode list: Nethe",
      "List of towns: the w",
    ]);
    expect(box(FRANCE).checked && box("Postcode list: Netherlands").checked).toBe(true);
    expect(within(another).queryByRole("option", { name: "France" })).toBeNull();
    await press(download());
    expect(ipc.downloadPlaceLists.mock.calls).toEqual([[["FR", "NL"]]]);
    // The rows stay where they are while the lists come in.
    now = { ...now, lists: [france], listsComing: ["NL"] };
    await wait(LOOK_EVERY_MS);
    expect(lists()[1]).toContain(FRANCE);
    expect(lists()[2]).toContain("Netherlands");
  });

  it("holds up nothing else while one comes, and a switch turned meanwhile stays as it is", async () => {
    now = { ...now, lists: [france], listsComing: ["GB"] };
    await open([{ code: "GB", people: 12 }]);
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenLastCalledWith(false);
    // An answer that was made before the switch was turned.
    ipc.deletePlaceList.mockImplementation(async () => ({ ...now, streaming: true, lists: [] }));
    await press(button(`Delete. ${FRANCE}`));
    expect(ipc.deletePlaceList.mock.calls).toEqual([["FR"]]);
    expect(streaming().getAttribute("aria-checked")).toBe("false");
    expect(lists()[0]).toBe(`${UK}Downloading…Stop`);
  });

  it("says why a press didn't work, and keeps what was ticked", async () => {
    await open([{ code: "GB", people: 12 }]);
    ipc.downloadPlaceLists.mockRejectedValue("PM couldn't look at the map's data.");
    fireEvent.click(box(UK));
    await press(download());
    expect(screen.getByRole("alert").textContent).toContain("couldn't look at the map's data");
    expect(box(UK).checked).toBe(true);
    expect(download().getAttribute("aria-disabled")).toBeNull();
  });

  it("works without the count, and says that it couldn't be made", async () => {
    await open(null, "NL");
    expect(section().textContent).toContain("couldn't count which countries people are in");
    expect(lists()[0]).toContain("NetherlandsPM couldn't count the people there.");
    expect(lists().slice(-1)[0]).toContain("For an address without a postcode");
    expect(box(TOWN_LIST)).toBeTruthy();
    expect(streaming()).toBeTruthy();
  });

  it("adds up what is ticked, and says where it doesn't know", () => {
    expect(totalWords(["GB"])).toBe("1 list, about 14 MB.");
    expect(totalWords(["GB", "NL", "towns"])).toBe("3 lists, about 31 MB.");
    expect(totalWords(["FR"])).toBe("1 list, 32 MB at most, and usually far less.");
    expect(totalWords(["FR", "BE"])).toBe("2 lists, 32 MB at most each, and usually far less.");
    expect(totalWords(["GB", "FR", "BE"])).toBe(
      "3 lists: about 14 MB, and 2 more of 32 MB at most each, and usually far less.",
    );
  });
});
