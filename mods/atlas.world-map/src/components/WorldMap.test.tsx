// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page a person sees, over a stand-in PM and a drawing that draws nothing: what is offered when, what
// each button does, and that the credit is always there.

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { TOWN_BOUNDS } from "../../../../src/kit/fakeTown";
import type { TileId } from "../lib/pm";
import { FIRST_SHOWN } from "../lib/store";
import { squaresIn } from "../map/view";
import { area, refuse, status, type Answers } from "../testing";
import { closePage, openPage as open, type Page } from "../testingPage";

/** The person is in this page, and not in one of PM's own windows over it. */
let isHere = true;
beforeEach(() => {
  isHere = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => isHere);
});
afterEach(closePage);

const buttons = () =>
  screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
/** The element the map is drawn in, and the picture of it, which can hold the keyboard. */
const holder = () => document.querySelector("[data-help=world-map-move]") as HTMLElement;
const picture = () => holder().querySelector("canvas") as HTMLElement;
const button = (name: string) => screen.getByRole("button", { name });
const notice = () => screen.getByRole("status").textContent;
const credit = () => document.querySelector("[data-help=world-map-credit]") as HTMLElement;
const STREAMING = { "map.status": status({ streaming: true }) };

/** The squares in the fake drawing's view answer `answer`, and the map comes to rest. */
async function rest({ pm, drawing }: Page, ...ids: TileId[]) {
  await act(async () => {
    for (const id of ids) void drawing.options().desk.want(id, new AbortController().signal);
    await pm.quiet();
    drawing.options().events.settled(12);
  });
}
const IN_VIEW: TileId = { z: 12, x: 1706, y: 1621 };

/** As it is for somebody who hasn't chosen anything: PM has nothing of the map to give. */
async function openFirst(answers: Answers = {}): Promise<Page> {
  const page = await open(answers);
  await rest(page, IN_VIEW);
  return page;
}

describe("the first time", () => {
  it("shows the outline and the three choices, once PM has said that it has nothing", async () => {
    const page = await open();
    // Not known yet: neither the choice nor the buttons of a map are shown, to go away again at once.
    expect(screen.queryByRole("heading")).toBeNull();
    expect(buttons()).toEqual(["Saved places", "Closer", "Further away"]);
    await rest(page, IN_VIEW);
    expect(screen.getByRole("heading").textContent).toBe("Choose a map");
    expect(buttons()).toEqual([
      ...["Saved places", "Closer", "Further away"],
      "▸Can I do both?",
      ...["Stream the map", "Download an area", "Do both"],
    ]);
    const choice = screen.getByRole("region", { name: "Choose a map" }).textContent;
    expect(choice).toContain("You can stream and download together");
    expect(page.pm.of("map.tile")).toEqual([IN_VIEW]);
    expect(notice()).toBe("");
  });

  it("Stream the map opens PM's own window and does no more", async () => {
    const page = await openFirst();
    await page.press("Stream the map");
    expect(page.pm.of("ui.openMapData")).toEqual([{}]);
    expect(screen.getByRole("heading").textContent).toBe("Choose a map");
  });

  it("Download an area opens it on the part in view, and then lets the person find a place", async () => {
    const page = await openFirst();
    button("Download an area").focus();
    await page.press("Download an area");
    const HERE = { area: { bounds: [-30.1, 34.9, -29.9, 35.1] } };
    expect(page.pm.of("ui.openMapData")).toEqual([HERE]);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(document.activeElement).toBe(picture());
    expect(notice()).toMatch(/^Go to the place you want on this outline/);
    await page.press("Download this area");
    expect(page.pm.of("ui.openMapData")).toEqual([HERE, HERE]);
  });

  it("Do both opens the window plainly, and once the map is streamed says how to get an area", async () => {
    const page = await openFirst();
    await page.press("Do both");
    expect(page.pm.of("ui.openMapData")).toEqual([{}]);
    // Nothing was switched on in the window: the choice still stands.
    expect(screen.getByRole("heading").textContent).toBe("Choose a map");
    page.pm.answer("map.status", status({ streaming: true }));
    await page.tell("map.changed");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(notice()).toMatch(/^The map is streamed now/);
    // An area that comes in is what they were after.
    page.pm.answer("map.status", status({ streaming: true, areas: [area()] }));
    await page.tell("map.changed");
    expect(notice()).toBe("");
  });

  it("and says nothing about an area to somebody who then chose to stream alone", async () => {
    const page = await openFirst();
    await page.press("Do both");
    await page.press("Stream the map");
    page.pm.answer("map.status", status({ streaming: true }));
    await page.tell("map.changed");
    expect(notice()).toBe("");
  });

  it("and is quiet about the area when they don't want one now", async () => {
    const page = await openFirst();
    await page.press("Do both");
    page.pm.answer("map.status", status({ streaming: true }));
    await page.tell("map.changed");
    button("Not now").focus();
    await page.press("Not now");
    expect(notice()).toBe("");
    expect(document.activeElement).toBe(picture());
  });

  it("goes over to the map once PM says something was chosen", async () => {
    const page = await openFirst();
    page.pm.answer("map.status", status({ streaming: true }));
    await page.tell("map.changed");
    expect(screen.queryByRole("heading")).toBeNull();
    // What wasn't there is asked for again.
    expect(page.drawing.told).toEqual(["start", "reload"]);
    await rest(page, IN_VIEW);
    expect(page.pm.of("map.tile")).toEqual([IN_VIEW, IN_VIEW]);
  });
});

describe("with streaming off", () => {
  const map = () => fakeMapData({ streaming: true });
  const [HERE, THERE] = squaresIn([...TOWN_BOUNDS], 14);

  /** A page that streamed one square, and then streaming was turned off. */
  async function streamedOnce() {
    const pm = map();
    const page = await open({}, { map: pm });
    page.drawing.view = { lng: -30, lat: 35, zoom: 14, bearing: 0 };
    await rest(page, HERE);
    return { page, pm };
  }

  it("still draws what PM kept, and doesn't ask for the choice again", async () => {
    const { page, pm } = await streamedOnce();
    await act(async () => {
      pm.setStreaming(false);
      await page.pm.quiet();
    });
    const asked = page.pm.of("map.tile").length;
    await rest(page, HERE, THERE);
    expect(page.pm.of("map.tile")).toHaveLength(asked + 2);
    expect(page.drawing.options().desk.outcome(HERE)).toBe("data");
    expect(page.drawing.options().desk.outcome(THERE)).toBe("unavailable");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(buttons()).toContain("Download this area");
  });

  it("asks for the choice when nothing was kept, and the buttons stay until that is known", async () => {
    const page = await open(STREAMING);
    await rest(page, IN_VIEW);
    page.pm.answer("map.status", status());
    button("Map data").focus();
    await page.tell("map.changed");
    expect(document.activeElement).toBe(button("Map data"));
    await rest(page, IN_VIEW);
    expect(screen.getByRole("heading").textContent).toBe("Choose a map");
    expect(document.activeElement).toBe(picture());
  });
});

describe("the map", () => {
  it("moves by PM's own buttons, and offers to turn north up only when it is turned", async () => {
    const page = await open(STREAMING);
    expect(buttons()).toEqual([
      "Map data",
      "Download this area",
      "Street map",
      "PM's colours",
      "Saved places",
      "Closer",
      "Further away",
    ]);
    await page.press("Closer");
    await page.press("Further away");
    act(() =>
      page.drawing.options().events.moved({ lng: -30, lat: 35, zoom: 12, bearing: 40 }, false),
    );
    button("Turn north up").focus();
    await page.press("Turn north up");
    expect(page.drawing.told).toEqual(["start", "closer", "further", "north"]);
    act(() =>
      page.drawing.options().events.moved({ lng: -30, lat: 35, zoom: 12, bearing: 0 }, false),
    );
    expect(screen.queryByRole("button", { name: "Turn north up" })).toBeNull();
    expect(document.activeElement).toBe(picture());
  });

  it("marks a button that has reached its end, and leaves the keyboard on it", async () => {
    const page = await open(STREAMING);
    const ends = () =>
      ["Closer", "Further away"].map((name) =>
        screen.getByRole("button", { name }).getAttribute("aria-disabled"),
      );
    const at = (zoom: number, isFurthest: boolean) =>
      act(() => page.drawing.options().events.moved({ ...page.drawing.view, zoom }, isFurthest));
    expect(ends()).toEqual([null, null]);
    at(18, false);
    expect(ends()).toEqual(["true", null]);
    const further = screen.getByRole("button", { name: "Further away" });
    further.focus();
    at(0.57, true);
    expect(ends()).toEqual([null, "true"]);
    expect(document.activeElement).toBe(further);
    at(3, false);
    expect(ends()).toEqual([null, null]);
  });

  it("marks it from the start when the map opens there", async () => {
    await open(STREAMING, { furthest: true });
    expect(button("Further away").getAttribute("aria-disabled")).toBe("true");
  });

  it("opens where it was left", async () => {
    const view = { lng: -30, lat: 35, zoom: 9, bearing: 12 };
    const { drawing } = await open(STREAMING, { seed: { view } });
    expect(drawing.options().view).toEqual(view);
  });

  it("Download this area opens PM's window on the part in view, and Map data opens it plainly", async () => {
    const page = await open(STREAMING);
    await page.press("Download this area");
    await page.press("Map data");
    expect(page.pm.of("ui.openMapData")).toEqual([
      { area: { bounds: [-30.1, 34.9, -29.9, 35.1] } },
      {},
    ]);
  });

  it("draws the edges of what was downloaded until they are switched off, and remembers that", async () => {
    const there = [
      area(),
      area({ id: "b", state: "partial" }),
      area({ id: "d", state: "downloading" }),
    ];
    const page = await open({
      "map.status": status({
        areas: [...there, area({ id: "c", state: "missing" })],
      }),
    });
    expect(page.drawing.now()?.areas).toEqual(there);
    const toggle = screen.getByRole("switch", { name: "Show downloaded areas" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await page.press("Show downloaded areas", "switch");
    expect(page.drawing.now()?.areas).toEqual([]);
    expect(page.pm.storage.get("settings")?.value).toEqual({
      ...FIRST_SHOWN,
      showAreas: false,
    });
  });

  it("is a street map until PM's colours are chosen, and remembers them", async () => {
    const page = await open(STREAMING);
    expect(page.drawing.now()?.streets).not.toBeNull();
    const streets = page.drawing.now()?.colors;
    const choice = screen.getByRole("group", { name: "How the map looks" });
    const pressed = () =>
      within(choice)
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent);
    expect(pressed()).toEqual(["Street map"]);
    await page.press("PM's colours");
    expect(pressed()).toEqual(["PM's colours"]);
    expect(page.drawing.now()?.streets).toBeNull();
    expect(page.drawing.now()?.colors).not.toEqual(streets);
    // The same map data, so nothing is asked for again.
    expect(page.drawing.told).toEqual(["start"]);
    expect(page.pm.storage.get("settings")?.value).toEqual({ ...FIRST_SHOWN, look: "pm" });
  });

  it("offers no look before there is a map to draw", async () => {
    await openFirst();
    expect(screen.queryByRole("group", { name: "How the map looks" })).toBeNull();
  });

  it("has no such switch while nothing is downloaded", async () => {
    await open(STREAMING);
    expect(screen.queryByRole("switch", { name: "Show downloaded areas" })).toBeNull();
  });

  it("asks for everything in view again when what it is drawn from changes", async () => {
    const page = await open(STREAMING);
    page.pm.answer("map.status", status({ streaming: true, areas: [area()] }));
    await page.tell("map.changed");
    expect(page.drawing.told).toEqual(["start", "reload"]);
  });
});

describe("when PM takes the page down", () => {
  it("it goes ahead only once where the map is has been stored", async () => {
    const page = await open(STREAMING);
    let store = (): void => undefined;
    page.pm.answer(
      "storage.set",
      () => new Promise((done) => (store = () => done({ revision: 1 }))),
    );
    const view = { lng: 5, lat: 6, zoom: 7, bearing: 0 };
    act(() => page.drawing.options().events.moved(view, false));
    expect(page.pm.of("storage.set")).toEqual([]);
    await page.tell("lifecycle.suspend", { reason: "tab" });
    expect(page.pm.of("storage.set")).toEqual([{ key: "view", value: view, expectedRevision: 0 }]);
    expect(page.pm.pm.stats.flushes).toBe(0);
    store();
    await page.pm.quiet();
    expect(page.pm.pm.stats.flushes).toBe(1);
  });
});

describe("the one line", () => {
  it("says that this part isn't here, and its button opens PM's window on it", async () => {
    const page = await open({
      "map.status": status({ areas: [area()] }),
      "map.tile": { status: "unavailable" },
    });
    await rest(page, IN_VIEW);
    expect(notice()).toBe("This part isn't on your computer.Get this part");
    await page.press("Get this part");
    expect(page.pm.of("ui.openMapData")).toEqual([
      { area: { bounds: [-30.1, 34.9, -29.9, 35.1] } },
    ]);
  });

  it("is one line however many squares failed, and tries again when asked", async () => {
    const page = await open({ ...STREAMING, "map.tile": refuse("MOD-2001") });
    await rest(page, IN_VIEW, { ...IN_VIEW, x: 1707 }, { ...IN_VIEW, y: 1622 });
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(notice()).toMatch(/^World Map isn't allowed to use map data/);
    await page.press("Try again");
    expect(page.drawing.told).toEqual(["start", "reload"]);
    expect(notice()).toBe("");
  });

  it("opens PM's window where streets are held back", async () => {
    const page = await open(
      { ...STREAMING, "map.tile": { status: "held" }, "people.places": { places: [], next: null } },
      { seed: { settings: { showPeople: true } } },
    );
    await rest(page, IN_VIEW);
    expect(notice()).toMatch(/^Streets aren't streamed/);
    fireEvent.click(screen.getByRole("status").querySelector("button") as HTMLElement);
    await act(() => page.pm.quiet());
    expect(page.pm.of("ui.openMapData")).toEqual([{}]);
  });

  it("lets go of a window that didn't open once it is dealt with", async () => {
    const page = await open({ ...STREAMING, "ui.openMapData": refuse("MOD-2001") });
    await page.press("Map data");
    expect(notice()).toMatch(/^World Map isn't allowed to use map data/);
    await page.press("Try again");
    expect(notice()).toBe("");
    // And PM was asked again whether it is allowed.
    expect(page.pm.of("map.status")).toHaveLength(2);
  });

  it("goes and comes back when trying again does no better, so that it is noticed", async () => {
    const page = await open({
      "map.status": refuse("MOD-9001"),
      "ui.openMapData": refuse("MOD-9001"),
    });
    const line = screen.getByRole("status");
    const heard: string[] = [];
    const watch = new MutationObserver(() => heard.push(line.textContent ?? ""));
    watch.observe(line, { childList: true, subtree: true, characterData: true });
    await page.press("Try again");
    expect(heard).toEqual(["", expect.stringMatching(/^PM couldn't say/)]);
    page.pm.answer("map.status", status({ streaming: true }));
    await page.press("Try again");
    await page.press("Map data");
    heard.length = 0;
    await page.press("Map data");
    expect(heard).toEqual(["", expect.stringMatching(/^PM couldn't open/)]);
    watch.disconnect();
  });

  it("asks PM once more when it couldn't say what there is", async () => {
    const page = await open({ "map.status": refuse("MOD-9001") });
    expect(notice()).toMatch(/^PM couldn't say/);
    // The outline is there all the same.
    expect(page.drawing.told).toEqual(["start"]);
    page.pm.answer("map.status", status({ streaming: true }));
    await page.press("Try again");
    expect(notice()).toBe("");
    expect(page.drawing.now()?.hasData).toBe(true);
  });
});

describe("the credit", () => {
  const WORDS = "OpenFreeMap © OpenMapTiles Data from OpenStreetMap · Outline: Natural Earth";

  it("is there at the first choice, on the map, and when there is no picture", async () => {
    const page = await openFirst();
    expect(credit().textContent).toBe(WORDS);
    page.pm.answer("map.status", status({ streaming: true }));
    await page.tell("map.changed");
    expect(credit().textContent).toBe(WORDS);
    act(() => page.drawing.options().events.lost());
    expect(credit().textContent).toBe(WORDS);
  });

  it("stands by itself, last in the column, in the one row that never gives way", async () => {
    await open(STREAMING);
    expect(credit().closest("button, details, [hidden], [aria-hidden=true]")).toBeNull();
    const row = credit().parentElement as HTMLElement;
    const column = row.parentElement as HTMLElement;
    expect(row.lastElementChild).toBe(credit());
    expect(column.lastElementChild).toBe(row);
    // Laid out from the bottom up: what doesn't fit goes off the top, and everything above gives way.
    expect(column.className).toMatch(/\bflex-col\b.*\bjustify-end\b/);
    expect(row.className).toMatch(/\bshrink-0\b/);
    // The page is as high as the window, and the map lies under everything else.
    const page = screen.getByRole("main");
    expect(page.className).toMatch(/\bh-full\b/);
    const ground = page.firstElementChild as HTMLElement;
    expect(ground.className).toMatch(/\brelative\b/);
    expect([...ground.children]).toEqual([holder(), column]);
    expect(holder().className).toBe("absolute inset-0");
    // Nothing from the credit up to the page hides it, or does so at some size only.
    for (let part = credit(); part !== page; part = part.parentElement as HTMLElement) {
      expect(part.className).not.toMatch(/(?:^|\s)(?:hidden|invisible|sr-only|opacity-|[\w-]+:)/);
    }
    for (const above of [...column.children].slice(0, -1)) {
      expect(above.className).toMatch(/\bmin-h-0\b/);
      expect(above.className).not.toMatch(/\bshrink-0\b/);
    }
  });

  it("is PM's words as they are, as plain text", async () => {
    await open({ "map.status": status({ attribution: '<img src=x onerror="alert(1)">\u202e' }) });
    expect(credit().querySelector("img")).toBeNull();
    expect(credit().querySelector("bdi")?.textContent).toBe('<img src=x onerror="alert(1)">\u202e');
  });

  it("is a condition of drawing the map: without PM's words nothing is asked of it", async () => {
    const { pm, drawing } = await open({
      "map.status": status({ streaming: true, attribution: " " }),
    });
    expect(drawing.now()?.hasData).toBe(false);
    expect(screen.getByRole("status").textContent).toContain("PM couldn't say");
    expect(pm.of("map.tile")).toEqual([]);
  });
});

describe("the drawing", () => {
  it("is made anew when motion is turned off or on, where the map was", async () => {
    const page = await open({
      ...STREAMING,
      "theme.get": { vars: {}, mode: "dark", reduceMotion: true },
    });
    expect(page.drawing.options().calm).toBe(true);
    const view = { lng: 5, lat: 6, zoom: 7, bearing: 0 };
    act(() => page.drawing.options().events.moved(view, false));
    await page.tell("theme.changed", { vars: {}, mode: "dark", reduceMotion: false });
    expect(page.drawing.told).toEqual(["start", "destroy", "start"]);
    expect(page.drawing.options()).toMatchObject({ calm: false, view });
  });

  it("is made anew at once when the system's own setting changes", async () => {
    const heard = new Set<() => void>();
    const query = {
      matches: false,
      addEventListener: (_: string, listener: () => void) => heard.add(listener),
      removeEventListener: (_: string, listener: () => void) => heard.delete(listener),
    };
    vi.stubGlobal("matchMedia", () => query);
    const page = await open({ ...STREAMING, "theme.get": { vars: {}, mode: "dark" } });
    expect(page.drawing.options().calm).toBe(false);
    act(() => {
      query.matches = true;
      for (const listener of [...heard]) listener();
    });
    expect(page.drawing.told).toEqual(["start", "destroy", "start"]);
    expect(page.drawing.options().calm).toBe(true);
  });

  it("wears a new theme as it stands", async () => {
    const page = await open(STREAMING);
    const before = page.drawing.now();
    await page.tell("theme.changed", {
      vars: { "--bg": "#ffffff", "--ink": "#000000", "--font-scale": "1.3" },
      mode: "light",
    });
    expect(page.drawing.told).toEqual(["start"]);
    expect(page.drawing.now()?.colors.pinEdge).toBe("rgb(255, 255, 255)");
    expect(page.drawing.now()?.textScale).toBe(1.3);
    expect(before?.textScale).toBe(1);
  });

  it("says so when this computer can't draw it, and tries again when asked", async () => {
    const page = await open({}, { broken: true });
    expect(screen.getByRole("alert").textContent).toMatch(/^The map can't be drawn/);
    expect(screen.queryByRole("button", { name: "Closer" })).toBeNull();
    expect(screen.getByRole("alert").textContent).not.toContain("That didn't work.");
    const again = button("Try again");
    again.focus();
    await page.press("Try again");
    // No better: it says so, and the button is still under the person's finger.
    const words = screen.getByText("That didn't work.");
    expect(document.activeElement).toBe(again);
    // The next time too, in words that are new to a screen reader.
    await page.press("Try again");
    expect(screen.getByText("That didn't work.")).not.toBe(words);
    page.drawing.isBroken = false;
    await page.press("Try again");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(page.drawing.told).toEqual(["start"]);
    expect(document.activeElement).toBe(picture());
  });

  it("doesn't say that something didn't work when nobody tried anything", async () => {
    const page = await open(STREAMING);
    act(() => page.drawing.options().events.lost());
    await page.press("Draw it again");
    page.drawing.isBroken = true;
    await page.tell("theme.changed", { vars: {}, mode: "dark", reduceMotion: true });
    expect(screen.getByRole("alert").textContent).toMatch(/^The map can't be drawn/);
    expect(screen.queryByText("That didn't work.")).toBeNull();
  });

  it("says so when the picture is lost, until it comes back or is drawn again", async () => {
    const page = await open(STREAMING);
    act(() => page.drawing.options().events.lost());
    expect(screen.getByRole("alert").textContent).toMatch(/^The map lost its picture/);
    act(() => page.drawing.options().events.back());
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => page.drawing.options().events.lost());
    await page.press("Draw it again");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(page.drawing.told).toEqual(["start", "destroy", "start"]);
  });

  it("is not kept under that when it starts afresh for another reason", async () => {
    const page = await open(STREAMING);
    act(() => page.drawing.options().events.lost());
    await page.tell("theme.changed", { vars: {}, mode: "dark", reduceMotion: true });
    expect(page.drawing.told).toEqual(["start", "destroy", "start"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// A keyboard on something that goes away is on nothing at all: the arrow keys do nothing, and the next Tab
// starts from the top.
describe("the keyboard", () => {
  const CALM = { vars: {}, mode: "dark", reduceMotion: true };

  it.each<[string, Answers, (page: Page) => Promise<void>]>([
    ["Stream the map", {}, async () => undefined],
    ["Map data", STREAMING, async () => undefined],
    ["Try again", { ...STREAMING, "map.tile": refuse("MOD-2001") }, (page) => rest(page, IN_VIEW)],
    ["Draw it again", STREAMING, async (page) => act(() => page.drawing.options().events.lost())],
  ])("goes from %s to the map when that button goes", async (name, answers, before) => {
    const page = await openFirst(answers);
    await before(page);
    const held = button(name);
    held.focus();
    if (name === "Try again") await page.press(name);
    else if (name === "Draw it again") act(() => page.drawing.options().events.back());
    else {
      // The person changed what there is to draw from, in PM's window.
      page.pm.answer("map.status", status({ streaming: name === "Stream the map" }));
      await page.tell("map.changed");
      await rest(page, IN_VIEW);
    }
    expect(held.isConnected).toBe(false);
    expect(document.activeElement).toBe(picture());
  });

  it("goes to the map when PM's window doesn't open and the line loses its button", async () => {
    const page = await open({
      "map.status": status({ areas: [area()] }),
      "map.tile": { status: "unavailable" },
      "ui.openMapData": refuse("MOD-9001"),
    });
    await rest(page, IN_VIEW);
    button("Get this part").focus();
    await page.press("Get this part");
    expect(notice()).toMatch(/^PM couldn't open/);
    expect(document.activeElement).toBe(picture());
  });

  it("stays where it is when something else goes", async () => {
    const page = await open(STREAMING);
    act(() => page.drawing.options().events.lost());
    button("Map data").focus();
    act(() => page.drawing.options().events.back());
    expect(document.activeElement).toBe(button("Map data"));
    // And whoever has it nowhere, using the mouse, isn't given it.
    button("Map data").blur();
    act(() => page.drawing.options().events.lost());
    act(() => page.drawing.options().events.back());
    expect(document.activeElement).toBe(document.body);
  });

  it("stays on the map when that starts afresh, and isn't put there otherwise", async () => {
    const page = await open(STREAMING);
    await page.tell("theme.changed", CALM);
    expect(document.activeElement).toBe(document.body);
    picture().focus();
    const before = picture();
    await page.tell("theme.changed", { ...CALM, reduceMotion: false });
    expect(picture()).not.toBe(before);
    expect(document.activeElement).toBe(picture());
  });

  it("is never taken out of PM's own window, and is on the map once the person is back", async () => {
    const page = await open(STREAMING);
    picture().focus();
    // Reduced motion is switched in PM's Settings, over this page.
    isHere = false;
    await page.tell("theme.changed", CALM);
    expect(document.activeElement).toBe(document.body);
    isHere = true;
    fireEvent.focus(window);
    expect(document.activeElement).toBe(picture());
    // Only that once.
    picture().blur();
    fireEvent.focus(window);
    expect(document.activeElement).toBe(document.body);
    // And not when they come back to a button.
    picture().focus();
    isHere = false;
    await page.tell("theme.changed", { ...CALM, reduceMotion: false });
    button("Map data").focus();
    fireEvent.focus(window);
    expect(document.activeElement).toBe(button("Map data"));
  });
});
