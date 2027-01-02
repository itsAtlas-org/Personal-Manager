// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The people on the map, as a person meets them: turned on, picked on the map and in the list, left out by
// kind, gone to, and gone. Over the kit's stand-in for PM, which holds the page to PM's rules. Everybody
// here is invented.

import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAKE_PLACES,
  fakeMapData,
  townArea,
  type FakeMapOptions,
} from "../../../../src/kit/fakeMapData";
import type { Area, Place, TileId } from "../lib/pm";
import { VIEW_SAVE_MS } from "../lib/store";
import { clipBounds, squaresIn, townBounds } from "../map/view";
import { area, place, refuse } from "../testing";
import { closePage, openPage, type Page } from "../testingPage";
import { ROWS_AT_ONCE } from "./PlaceList";
import { WIDE_REM } from "./useIsWide";

beforeEach(() => void vi.spyOn(document, "hasFocus").mockReturnValue(true));
afterEach(() => {
  closePage();
  resize(1024);
});

function resize(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  act(() => void window.dispatchEvent(new Event("resize")));
}

/** The page with people on, over `map`. */
async function withPeople(options: FakeMapOptions = {}, settings: object = {}) {
  const map = fakeMapData({ streaming: true, ...options });
  const page = await openPage({}, { map, seed: { settings: { showPeople: true, ...settings } } });
  return { map, ...page, page };
}

const list = () => screen.queryByRole("region", { name: "People" });
const shownList = () => list() as HTMLElement;
/** The words of each row in the list beside the map. */
const rows = () =>
  [...shownList().querySelectorAll("li")]
    .filter((row) => !row.closest("[inert]"))
    .map(({ textContent }) => textContent);
const row = (name: RegExp) => within(shownList()).getByRole("button", { name });
const card = (name: string) => screen.queryByRole("region", { name });
const words = (name: string) => card(name)?.textContent;
/** The pins on the map, as what stands on each. */
const pins = ({ drawing }: Page) =>
  drawing.now()?.pins.map(({ shape, members }) => [shape, members.length]);
/** A press on the map: on the pin that stands there first, second and so on, or beside them all. */
const pressPin = ({ drawing }: Page, at: number | null) =>
  act(() => {
    const { pins: here = [] } = drawing.now() ?? {};
    drawing.options().events.picked(at === null ? null : here[at].n);
  });
const [HOME, WORK, NOW] = FAKE_PLACES;
/** That many people at one door, in the order of their numbers. */
const crowd = (length: number): Place[] =>
  Array.from({ length }, (_, i) => place({ person: `p${i}`, id: `a${i}`, name: `Person ${i}` }));
/** The row of one of them, from 0, in a list. */
const rowOf = (part: HTMLElement, i: number) => part.querySelectorAll("li button")[i];
/** A window with no room for the list beside the map. */
const NARROW = WIDE_REM * 16 - 1;
const near = (step: number) => (page: Page) =>
  act(() => page.drawing.options().events.stepped(step));
/** The map comes to rest where the invented town is, on its streets, and all in view is asked for. */
const STREETS: [number, number, number, number] = [-30.02, 34.99, -29.98, 35.01];
const rest = ({ drawing, pm }: Page, zoom = 14) =>
  act(async () => {
    const { desk, events } = drawing.options();
    drawing.view = { ...drawing.view, zoom };
    drawing.inView = STREETS;
    events.stepped(zoom);
    events.moved(drawing.view, false);
    for (const id of squaresIn(STREETS, zoom)) void desk.want(id, new AbortController().signal);
    await pm.quiet();
    events.settled(zoom);
    await pm.quiet();
  });
/** Close enough that the three pins of the invented town stand by themselves. */
const close = near(13);

describe("turning people on", () => {
  it("is the person's to do, and nothing about anyone is asked of PM before it", async () => {
    const map = fakeMapData({ streaming: true });
    const page = await openPage({}, { map });
    const toggle = screen.getByRole("switch", { name: "Show people" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(page.pm.of("people.places")).toEqual([]);
    expect([list(), pins(page)]).toEqual([null, []]);
    await page.press("Show people", "switch");
    expect(page.pm.of("people.places")).toEqual([{}]);
    expect(rows()).toEqual([
      "Bea BakerHome · 1 First Street, Exampleton",
      "Bea BakerWork · The Bakery, Harbour Road, Exampleton",
      "Kit KeeperNow: Staying at the lighthouse · Lighthouse Road, Exampleton",
    ]);
    close(page);
    expect(pins(page)).toEqual([
      ["address", 1],
      ["address", 1],
      ["now", 1],
    ]);
    await page.press("Show people", "switch");
    expect([list(), pins(page)]).toEqual([null, []]);
  });

  it("works over the outline alone, before a map is chosen", async () => {
    const page = await openPage({}, { map: fakeMapData() });
    await rest(page);
    await page.press("Show people", "switch");
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole("heading", { name: "Choose a map" })).toBeTruthy();
  });

  it("turned off, brings the streets back, from the town and not from the one on screen", async () => {
    const { page, map } = await withPeople();
    await rest(page);
    const streets = () => map.callsTo("map.tile").filter((at) => (at as TileId).z > 10).length;
    const asked = streets();
    expect(screen.getByRole("status").textContent).toMatch(/^Streets aren't streamed/);
    // What PM was told, and where the map was then.
    const told: (string | number)[] = [];
    map.host.onEvent(({ name }) => void told.push(name, page.drawing.view.zoom));
    await page.press("Show people", "switch");
    expect(page.drawing.told.slice(-3)).toEqual(["stop", "back to 10", "reload"]);
    expect(told).toEqual(["map.changed", 10]);
    expect(page.pm.of("people.done")).toHaveLength(1);
    expect(streets()).toBe(asked);
    expect(screen.getByRole("status").textContent).toBe("");
    // The library lets go of the streets only when it next draws, and may ask for one before that.
    const [street] = squaresIn(STREETS, 14);
    await page.doing(
      () => void page.drawing.options().desk.want(street, new AbortController().signal),
    );
    expect(streets()).toBe(asked);
    // From here on it is a map like any other.
    await rest(page);
    expect(streets()).toBeGreaterThan(asked);
    expect(page.drawing.told.filter((what) => what.startsWith("back"))).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("turned off, leaves the map where nothing was held back", async () => {
    const { page } = await withPeople({ areas: [area()] });
    await rest(page);
    await page.press("Show people", "switch");
    expect(page.drawing.told.slice(-2)).toEqual(["stop", "reload"]);
    expect(page.pm.of("people.done")).toHaveLength(1);
  });

  it("turned off while the map can't be drawn, has it start at the town", async () => {
    const map = fakeMapData({ streaming: true });
    const DOOR = { lng: -30.00213, lat: 35.00121, zoom: 17, bearing: 0 };
    const seed = { settings: { showPeople: true }, view: DOOR };
    const page = await openPage({}, { map, seed, broken: true });
    await page.press("Show people", "switch");
    page.drawing.isBroken = false;
    await page.press("Try again");
    expect(page.drawing.options().view).toEqual({ ...DOOR, zoom: 10 });
  });

  it("shows whose lists they are placed by, beside the map's own credit", async () => {
    const { page } = await withPeople();
    const credit = () => document.querySelector("[data-help=world-map-credit]")?.textContent;
    const MAP = "An invented town, not a real map · ";
    expect(credit()).toBe(`${MAP}Places: an invented list · Outline: Natural Earth`);
    await page.press("Show people", "switch");
    expect(credit()).toBe(`${MAP}Outline: Natural Earth`);
  });

  it("has a whole town downloaded, and not the street on screen", async () => {
    const { page, map } = await withPeople();
    await rest(page);
    await page.press("Download this area");
    const [w, s, e, n] = (page.pm.of("ui.openMapData")[0] as { area: Area }).area.bounds;
    // The whole square that PM streams of this place.
    expect([w, e]).toEqual([-30.23437, -29.88282]);
    expect(n - s).toBeGreaterThan(0.2);
    map.setTownRule(false);
    await page.doing(() => undefined);
    await page.press("Download this area");
    expect(page.pm.of("ui.openMapData")[1]).toEqual({ area: { bounds: STREETS } });
  });

  it("has a whole town downloaded as the first choice too", async () => {
    const { page } = await withPeople({ streaming: false });
    await rest(page);
    await page.press("Download an area");
    const [first] = page.pm.of("ui.openMapData") as { area: Area }[];
    expect(first.area.bounds).toEqual(clipBounds(townBounds(STREETS)));
  });

  it("has a whole town downloaded too where a part isn't on this computer", async () => {
    const elsewhere = area({ bounds: [10, 50, 11, 51] });
    const { page } = await withPeople({ streaming: false, areas: [elsewhere] });
    await rest(page);
    await page.press("Get this part");
    const [first] = page.pm.of("ui.openMapData") as { area: Area }[];
    expect(first.area.bounds).toEqual(clipBounds(townBounds(STREETS)));
  });

  it("says that it is looking until PM has answered", async () => {
    let answer = (): void => undefined;
    const page = await openPage({
      "people.places": () =>
        new Promise((done) => (answer = () => done({ places: [place()], next: null }))),
    });
    await page.press("Show people", "switch");
    expect(shownList().textContent).toContain("Looking up where people are");
    await page.doing(answer);
    expect(shownList().textContent).not.toContain("Looking up where people are");
    expect(rows()).toHaveLength(1);
  });

  it("says when nobody has an address, and when none of them can be placed", async () => {
    const { map, page } = await withPeople({ places: [] });
    expect(shownList().textContent).toContain("Nobody in PM's People tab has an address yet.");
    await page.doing(() => map.setPlaces([FAKE_PLACES[3]]));
    expect(shownList().textContent).toContain(
      "PM couldn't put any of the addresses on the map yet.",
    );
  });

  it("says when it isn't allowed to, and shows them once it is", async () => {
    const { map, page } = await withPeople();
    map.setPermission("people.places", false);
    await page.tell("grants.changed");
    expect(screen.getByRole("status").textContent).toMatch(/isn't allowed to see where people/);
    expect([rows(), pins(page)]).toEqual([[], []]);
    expect(shownList().textContent).not.toContain("Looking up");
    map.setPermission("people.places", true);
    await page.press("Try again");
    expect(rows()).toHaveLength(3);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says why streets are held back, with the way to PM's window", async () => {
    const { pm, drawing, page } = await withPeople();
    await act(async () => {
      const { desk, events } = drawing.options();
      void desk.want({ z: 14, x: 6826, y: 6489 }, new AbortController().signal);
      await pm.quiet();
      events.settled(14);
    });
    const line = screen.getByRole("status");
    expect(line.textContent).toMatch(/^Streets aren't streamed while people are shown, so no one/);
    await page.doing(() => fireEvent.click(within(line).getByRole("button", { name: "Map data" })));
    expect(pm.of("ui.openMapData")).toEqual([{}]);
  });
});

describe("the card", () => {
  it("of a pin on the map says who, what, where, since when and how exactly", async () => {
    const { page, pm } = await withPeople();
    close(page);
    pressPin(page, 2);
    expect(words("Kit Keeper")).toBe(
      [
        ...["Kit Keeper", "Now: Staying at the lighthouse", "Lighthouse Road, Exampleton"],
        ...["Since 11-2026", "Pinned to the town, not the address."],
        ...["Open in People", "Go there"],
      ].join(""),
    );
    await page.press("Open in People");
    expect(pm.of("ui.openPerson")).toEqual([{ person: NOW.person }]);
    // Another pin has its card instead, and a press beside them all has none.
    pressPin(page, 0);
    expect([words("Kit Keeper"), card("Bea Baker") !== null]).toEqual([undefined, true]);
    pressPin(page, null);
    expect(card("Bea Baker")).toBeNull();
  });

  it("marks its pin on the map and its row in the list", async () => {
    const { page, drawing } = await withPeople();
    close(page);
    pressPin(page, 1);
    expect(drawing.now()?.chosen).toBe(drawing.now()?.pins[1].n);
    expect(row(/The Bakery/).getAttribute("aria-current")).toBe("true");
    expect(shownList().querySelectorAll("[aria-current]")).toHaveLength(1);
    await page.press("Close");
    expect(drawing.now()?.chosen).toBeNull();
    expect(shownList().querySelectorAll("[aria-current]")).toHaveLength(0);
  });

  it("of a group lists who is in it, and leads to each and back", async () => {
    const { page } = await withPeople();
    near(3)(page);
    expect(pins(page)).toEqual([["group", 3]]);
    pressPin(page, 0);
    const group = card("2 people, 3 places here") as HTMLElement;
    expect(within(group).getAllByRole("listitem")).toHaveLength(3);
    await page.doing(() =>
      fireEvent.click(within(group).getByRole("button", { name: /Kit Keeper/ })),
    );
    expect(card("2 people, 3 places here")).toBeNull();
    expect(document.activeElement).toBe(card("Kit Keeper"));
    // Back is to where they were in the list.
    await page.press("Back");
    const again = card("2 people, 3 places here") as HTMLElement;
    expect(document.activeElement).toBe(within(again).getByRole("button", { name: /Kit Keeper/ }));
  });

  it("of a large group comes back to the same row, however far down it was", async () => {
    const all = ROWS_AT_ONCE * 2 + 30;
    const { page } = await withPeople({ places: crowd(all) });
    pressPin(page, 0);
    const group = () => card(`${all} people here`) as HTMLElement;
    await page.doing(() => fireEvent.click(within(group()).getByRole("button", { name: /^Show/ })));
    await page.doing(() => fireEvent.click(rowOf(group(), ROWS_AT_ONCE + 7)));
    await page.press("Back");
    expect(document.activeElement).toBe(rowOf(group(), ROWS_AT_ONCE + 7));
    // Only as many rows as it takes.
    expect(group().querySelectorAll("li")).toHaveLength(ROWS_AT_ONCE * 2);
  });

  it("of another group is a new one, from its top; of the same group it stays", async () => {
    const there = crowd(ROWS_AT_ONCE + 30).map((one, i) => ({
      ...one,
      position: { lon: i % 2 ? 40 : -30, lat: 35, precision: "building" as const },
    }));
    const { page, map } = await withPeople({ places: there });
    pressPin(page, 0);
    const first = card("115 people here") as HTMLElement;
    await page.doing(() => map.setPlaces(there.slice(2)));
    expect(card("114 people here")).toBe(first);
    pressPin(page, 1);
    expect(card("114 people here")).not.toBe(first);
    expect(first.isConnected).toBe(false);
  });

  it("of a group has the way there above its list, which may be long", async () => {
    const { page } = await withPeople();
    near(3)(page);
    pressPin(page, 0);
    const [, go, first] = within(card("2 people, 3 places here") as HTMLElement).getAllByRole(
      "button",
    );
    expect([go.textContent, first.textContent]).toEqual([
      "Go there",
      expect.stringContaining("Bea Baker"),
    ]);
  });

  it("takes the keyboard each time it is asked for from the list, and never by itself", async () => {
    const { page, map } = await withPeople();
    const pick = () => page.doing(() => fireEvent.click(row(/First Street/)));
    await pick();
    row(/First Street/).focus();
    await pick();
    expect(document.activeElement).toBe(card("Bea Baker"));
    // Its kind is turned off, and on again: it comes back, and the switch keeps the keyboard.
    const home = screen.getByRole("switch", { name: "Home" });
    home.focus();
    await page.press("Home", "switch");
    expect(card("Bea Baker")).toBeNull();
    await page.press("Home", "switch");
    expect(card("Bea Baker")).not.toBeNull();
    expect(document.activeElement).toBe(home);
    // The same when PM lets the map see people again.
    map.setPermission("people.places", false);
    await page.tell("grants.changed");
    const toggle = screen.getByRole("switch", { name: "Show people" });
    toggle.focus();
    map.setPermission("people.places", true);
    await page.tell("grants.changed");
    expect(card("Bea Baker")).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("closes with Escape, and gives the keyboard back to the row it came from", async () => {
    const { page } = await withPeople();
    const from = row(/The Bakery/);
    from.focus();
    await page.doing(() => fireEvent.click(from));
    expect(document.activeElement).toBe(card("Bea Baker"));
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(card("Bea Baker")).toBeNull();
    expect(document.activeElement).toBe(from);
  });

  it("leaves the keyboard on the map when the map was pressed", async () => {
    const { page } = await withPeople();
    close(page);
    const picture = document.querySelector("canvas") as HTMLElement;
    picture.focus();
    pressPin(page, 0);
    expect(document.activeElement).toBe(picture);
    // A press beside it doesn't take the keyboard to a row either.
    await page.doing(() => fireEvent.click(row(/The Bakery/)));
    picture.focus();
    pressPin(page, null);
    expect(document.activeElement).toBe(picture);
    // Nor does closing a card that was opened on the map, after one from the list.
    const from = row(/The Bakery/);
    from.focus();
    await page.doing(() => fireEvent.click(from));
    pressPin(page, 2);
    screen.getByRole("button", { name: "Close" }).focus();
    await page.press("Close");
    expect(document.activeElement).toBe(picture);
  });
});

describe("going to somebody", () => {
  const went = (page: Page) => page.drawing.went;

  it("stops at the town, however exact the pin is, while no area on this computer covers it", async () => {
    const { page, map } = await withPeople();
    for (const pick of [/First Street/, /The Bakery/, /Kit Keeper/]) {
      await page.doing(() => fireEvent.click(row(pick)));
      await page.press("Go there");
    }
    expect(went(page)).toHaveLength(6);
    expect(went(page).map(({ zoom }) => zoom)).toEqual(Array(6).fill(10));
    expect(went(page)[0]).toMatchObject({ lng: HOME.position?.lon, lat: HOME.position?.lat });
    // Half an area isn't one that covers it.
    await page.doing(() => map.setArea(townArea("partial")));
    await page.press("Go there");
    expect(went(page)[6].zoom).toBe(10);
  });

  it("stops at the town too once PM no longer streams, where it kept some of the map", async () => {
    const { page, map } = await withPeople();
    await page.doing(() => map.setStreaming(false));
    await page.doing(() => fireEvent.click(row(/First Street/)));
    await rest(page);
    // Only the outline is left to see.
    expect(went(page).slice(-1)[0].zoom).toBe(4);
    await page.doing(() => map.setStreaming(true));
    await rest(page, 10);
    await page.doing(() => map.setStreaming(false));
    await rest(page, 10);
    await page.press("Go there");
    expect(went(page).slice(-1)[0].zoom).toBe(10);
  });

  it("goes to the pin of a place past the map's own edge", async () => {
    const pole = place({ position: { lon: 20, lat: -90, precision: "town" } });
    const { page } = await withPeople({ places: [pole] });
    await page.doing(() => fireEvent.click(row(/Wren Alder/)));
    const [pin] = page.drawing.now()?.pins ?? [];
    expect(went(page)).toEqual([{ lng: 20, lat: pin.lat, zoom: 10 }]);
    expect(pin.lat).toBe(-85);
  });

  it("goes to the door where a downloaded area covers it", async () => {
    const { page } = await withPeople({ areas: [townArea()] });
    for (const pick of [/First Street/, /The Bakery/, /Kit Keeper/]) {
      await page.doing(() => fireEvent.click(row(pick)));
    }
    // The lighthouse stands just outside it.
    expect(went(page).map(({ zoom }) => zoom)).toEqual([16, 15, 10]);
  });

  it("goes to a group no nearer than to each of those in it", async () => {
    const [, s, e] = townArea().bounds;
    const beside = (id: string, lon: number) =>
      place({ person: id, id, position: { lon, lat: s + 0.01, precision: "building" } });
    const inside = [beside("in-1", e - 0.0004), beside("in-2", e - 0.0004)];
    const { page, map } = await withPeople({ areas: [townArea()], places: inside });
    pressPin(page, 0);
    await page.press("Go there");
    expect(went(page)[0].zoom).toBeGreaterThan(10);
    // One of them lives just outside the area.
    const outside = beside("out", e + 0.0004);
    await page.doing(() => map.setPlaces([...inside, outside]));
    pressPin(page, 0);
    await page.press("Go there");
    expect(went(page)[1].zoom).toBe(10);
    // An area covers that one too, and none the ground between them, where the map would go.
    const [, , , n] = townArea().bounds;
    map.setArea({ ...townArea(), id: "next", bounds: [e + 0.0003, s, e + 0.1, n] });
    const theirs = beside("out-2", e + 0.0004);
    await page.doing(() => map.setPlaces([inside[0], outside, theirs]));
    pressPin(page, 0);
    await page.press("Go there");
    expect(went(page)[2].zoom).toBe(10);
  });

  it("goes to a group only as near as it takes to tell them apart, and never nearer than that", async () => {
    const { page } = await withPeople({ areas: [townArea()] });
    near(3)(page);
    pressPin(page, 0);
    await page.press("Go there");
    const [{ zoom, lng }] = went(page);
    expect(zoom).toBeGreaterThan(3);
    expect(zoom).toBeLessThan(16);
    expect(lng).toBeCloseTo(HOME.position?.lon ?? 0, 0);
    near(zoom)(page);
    expect(pins(page)?.length).toBeGreaterThan(1);

    closePage();
    const without = await withPeople();
    near(3)(without.page);
    pressPin(without.page, 0);
    await without.page.press("Go there");
    expect(went(without.page)[0].zoom).toBeLessThanOrEqual(10);
    // Two at one door never come apart, and that is no reason to go there.
    await without.page.doing(() => without.map.setPlaces([HOME, { ...HOME, id: "home-9" }]));
    pressPin(without.page, 0);
    await without.page.press("Go there");
    expect(went(without.page)[1].zoom).toBe(10);
  });
});

describe("the kinds", () => {
  it("each go from the map and from the list, and stay away until turned on again", async () => {
    const { page, pm } = await withPeople();
    close(page);
    pressPin(page, 0);
    await page.press("Home", "switch");
    expect(rows()).toHaveLength(2);
    expect(pins(page)).toEqual([
      ["address", 1],
      ["now", 1],
    ]);
    // Its card goes with it.
    expect(card("Bea Baker")).toBeNull();
    await page.press("Work", "switch");
    await page.press("Now", "switch");
    expect(pins(page)).toEqual([]);
    expect(shownList().textContent).toContain("Nobody has a place of the kinds you chose.");
    // Nor is anybody of a kind that is left out named among those who couldn't be placed.
    expect(shownList().textContent).not.toContain("Not on the map");
    expect(pm.storage.get("settings")?.value).toMatchObject({ hidden: ["home", "work", "now"] });
    await page.press("Home", "switch");
    expect(rows()).toEqual(["Bea BakerHome · 1 First Street, Exampleton"]);
    // None of it is PM's business: it was asked once.
    expect(pm.of("people.places")).toHaveLength(1);
  });

  it("are as they were left", async () => {
    const { page } = await withPeople({}, { hidden: ["now"] });
    close(page);
    expect(pins(page)).toHaveLength(2);
    expect(screen.getByRole("switch", { name: "Now" }).getAttribute("aria-checked")).toBe("false");
  });
});

describe("somebody who changed or went", () => {
  it("is gone from the map, the list and the card as soon as PM says so", async () => {
    const { page, map, pm } = await withPeople();
    close(page);
    pressPin(page, 0);
    expect(card("Bea Baker")).not.toBeNull();
    await page.doing(() => map.removePerson(HOME.person));
    expect(document.body.textContent).not.toContain("Bea Baker");
    expect(document.body.textContent).not.toContain("First Street");
    expect(pins(page)).toEqual([["now", 1]]);
    expect(card("Bea Baker")).toBeNull();
    expect(pm.of("people.places")).toEqual([{}, {}]);
  });

  it("leaves a group's card with whoever is still in it", async () => {
    const { page, map } = await withPeople();
    near(3)(page);
    pressPin(page, 0);
    await page.doing(() => map.setPlaces(FAKE_PLACES.filter(({ id }) => id !== WORK.id)));
    expect(card("2 people here")).not.toBeNull();
    // The card that comes instead isn't one that was asked for: the keyboard goes to the map, not to nothing.
    const [, , first] = within(card("2 people here") as HTMLElement).getAllByRole("button");
    first.focus();
    await page.doing(() => map.setPlaces(FAKE_PLACES.filter(({ kind }) => kind === "now")));
    expect(card("Kit Keeper")).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector("canvas"));
  });

  it("gives the keyboard to the map when a button of their card goes with the others", async () => {
    const { page, map } = await withPeople();
    near(3)(page);
    pressPin(page, 0);
    const group = card("2 people, 3 places here") as HTMLElement;
    await page.doing(() =>
      fireEvent.click(within(group).getByRole("button", { name: /Kit Keeper/ })),
    );
    screen.getByRole("button", { name: "Back" }).focus();
    await page.doing(() => map.setPlaces(FAKE_PLACES.filter(({ kind }) => kind === "now")));
    expect(card("Kit Keeper")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("canvas"));
  });

  it.each(["Go there", "Closer"])("nor does '%s' leave it on nothing", async (name) => {
    const { page, drawing } = await withPeople();
    close(page);
    pressPin(page, 0);
    screen.getByRole("button", { name }).focus();
    act(() => drawing.options().events.lost());
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("canvas"));
  });

  it("leaves the keyboard on a button of the map when a group's card turns into another", async () => {
    const { page, map } = await withPeople();
    near(3)(page);
    pressPin(page, 0);
    const group = card("2 people, 3 places here") as HTMLElement;
    await page.doing(() =>
      fireEvent.click(within(group).getByRole("button", { name: /The Bakery/ })),
    );
    const closer = screen.getByRole("button", { name: "Closer" });
    closer.focus();
    await page.doing(() => map.setPlaces(FAKE_PLACES.filter(({ id }) => id !== WORK.id)));
    expect(card("2 people here")).not.toBeNull();
    expect(document.activeElement).toBe(closer);
  });

  it("keeps the card open under the new words when they only changed", async () => {
    const { page, map } = await withPeople();
    close(page);
    pressPin(page, 0);
    await page.doing(() => map.changePlace(HOME.id, { name: "Bea Miller", text: "9 New Lane" }));
    expect(words("Bea Miller")).toContain("9 New Lane");
    expect(document.body.textContent).not.toContain("First Street");
  });

  it("gives the keyboard to whoever takes their place in the list, and to the map from the last", async () => {
    const { page, map } = await withPeople();
    row(/First Street/).focus();
    await page.doing(() => map.setPlaces(FAKE_PLACES.filter(({ id }) => id !== HOME.id)));
    expect(document.activeElement).toBe(row(/The Bakery/));
    row(/Kit Keeper/).focus();
    await page.doing(() => map.setPlaces([WORK]));
    expect(document.activeElement).toBe(row(/The Bakery/));
    await page.doing(() => map.setPlaces([]));
    expect(document.activeElement).toBe(document.querySelector("canvas"));
  });
});

describe("the list", () => {
  it("is walked with the arrow keys, and ends at its ends", async () => {
    await withPeople();
    const all = [/First Street/, /The Bakery/, /Kit Keeper/].map(row);
    const step = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });
    all[0].focus();
    step("ArrowDown");
    expect(document.activeElement).toBe(all[1]);
    step("ArrowDown");
    step("ArrowDown");
    expect(document.activeElement).toBe(all[2]);
    step("ArrowUp");
    expect(document.activeElement).toBe(all[1]);
    step("ArrowUp");
    step("ArrowUp");
    expect(document.activeElement).toBe(all[0]);
  });

  it("is one stop for Tab: the row last on, else the chosen one, else the first", async () => {
    const { page, map } = await withPeople();
    const stops = () =>
      [...shownList().querySelectorAll("li button")]
        .filter((one) => !one.closest("[inert]") && (one as HTMLElement).tabIndex === 0)
        .map(({ textContent }) => textContent);
    expect(stops()).toEqual([expect.stringContaining("First Street")]);
    close(page);
    pressPin(page, 1);
    expect(stops()).toEqual([expect.stringContaining("The Bakery")]);
    act(() => row(/Kit Keeper/).focus());
    expect(stops()).toEqual([expect.stringContaining("Kit Keeper")]);
    // Whoever has gone is no place to stop at.
    screen.getByRole("switch", { name: "Now" }).focus();
    await page.doing(() => map.removePerson(NOW.person));
    expect(stops()).toEqual([expect.stringContaining("The Bakery")]);
  });

  it("names who couldn't be placed, asks once for the postcodes whatever the country, and opens PM on them", async () => {
    const abroad: Place[] = [
      ...FAKE_PLACES,
      place({ person: "x1", id: "x1", name: "Nils Quay", position: null, needs: "NO" }),
      place({ person: "x2", id: "x2", name: "Una Reed", position: null, needs: "GB" }),
      place({ person: "x3", id: "x3", name: "Ivo Sand", position: null, needs: null }),
    ];
    const { page, pm } = await withPeople({ places: abroad });
    const text = shownList().textContent;
    expect(text).toContain("PM needs the world's postcodes to place 3 addresses.");
    expect(text).toContain("PM couldn't place 1 address.");
    await page.press("Get the postcodes");
    expect(pm.of("ui.openMapData")).toEqual([{ country: "GB" }]);
    // Who they are is there to open, and leads to each of them in PM.
    const folds = within(shownList()).getAllByRole("button", { name: /^Who they are/ });
    expect(folds.map(({ textContent }) => textContent?.replace(/^\W+/, ""))).toEqual([
      "Who they are, without the postcodes",
      "Who they are",
    ]);
    await page.doing(() => fireEvent.click(folds[0]));
    await page.doing(() => fireEvent.click(row(/Una Reed/)));
    expect(pm.of("ui.openPerson")).toEqual([{ person: "x2" }]);
  });

  it("gives the keyboard to the map when the postcodes have come and its button goes", async () => {
    const { page, map } = await withPeople();
    const get = screen.getByRole("button", { name: "Get the postcodes" });
    get.focus();
    await page.doing(() => map.changePlace("home-2", { position: WORK.position, needs: null }));
    expect(get.isConnected).toBe(false);
    expect(document.activeElement).toBe(document.querySelector("canvas"));
    expect(rows()).toHaveLength(4);
  });

  it("draws a long list a part at a time", async () => {
    const many = crowd(ROWS_AT_ONCE + 30);
    const { page } = await withPeople({ places: many });
    expect(rows()).toHaveLength(ROWS_AT_ONCE);
    expect(shownList().textContent).toContain(`${many.length} people on the map`);
    await page.press("Show more (30 left)");
    expect(rows()).toHaveLength(many.length);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
    // The button has gone, and the first of the new ones has the keyboard.
    expect(document.activeElement).toBe(rowOf(shownList(), ROWS_AT_ONCE));
  });

  it("keeps the keyboard when whoever stood for its button goes", async () => {
    const { page, map } = await withPeople({ places: crowd(ROWS_AT_ONCE + 2) });
    screen.getByRole("button", { name: "Show more (2 left)" }).focus();
    await page.doing(() => map.setPlaces(crowd(ROWS_AT_ONCE)));
    expect(document.activeElement).toBe(rowOf(shownList(), ROWS_AT_ONCE - 1));
  });

  it("can be hidden, which leaves the pins, and be asked for again", async () => {
    const { page } = await withPeople();
    close(page);
    await page.press("Hide list");
    expect(list()).toBeNull();
    expect(pins(page)).toHaveLength(3);
    await page.press("Show list");
    expect(document.activeElement).toBe(list());
    // It was asked for that once: turned off and on, the switch keeps the keyboard.
    const toggle = screen.getByRole("switch", { name: "Show people" });
    toggle.focus();
    await page.press("Show people", "switch");
    await page.press("Show people", "switch");
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
    // Nor does it lie over the map when the window is made narrow.
    resize(NARROW);
    expect(list()).toBeNull();
  });
});

describe("in a narrow window", () => {
  it("a line says why nobody is on the map, which beside it the list does", async () => {
    resize(NARROW);
    let answer = (): void => undefined;
    const later = () => new Promise((done) => (answer = () => done({ places: [], next: null })));
    const page = await openPage({ "people.places": later });
    const line = () => screen.getByRole("status");
    await page.press("Show people", "switch");
    expect(line().textContent).toBe("Looking up where people are…");
    await page.doing(answer);
    expect(line().textContent).toBe("Nobody in PM's People tab has an address yet.");
    expect(line().querySelector(".sr-only")).toBeNull();
    // Beside the list it is there to be read out, and not seen twice. It is the same line as before: another one
    // would be read out again.
    const said = line().firstChild;
    resize(1024);
    expect(line().querySelector(".sr-only")?.textContent).toBe(line().textContent);
    expect(line().firstChild).toBe(said);
    expect(shownList().textContent).toContain(line().textContent);
    await page.press("Show people", "switch");
    expect(line().textContent).toBe("");
  });

  it("the list lies over the map only when asked for, and goes once somebody is picked", async () => {
    resize(NARROW);
    const { page, drawing } = await withPeople();
    expect(list()).toBeNull();
    await page.press("Show list");
    expect(list()).not.toBeNull();
    await page.doing(() => fireEvent.click(row(/The Bakery/)));
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(card("Bea Baker"));
    expect(drawing.went).toHaveLength(1);
    // The list has the place to itself: the card is under it, and there again after it.
    await page.press("Show list");
    expect(card("Bea Baker")).toBeNull();
    fireEvent.keyDown(shownList(), { key: "Escape" });
    expect([list(), card("Bea Baker") !== null]).toEqual([null, true]);
    fireEvent.keyDown(card("Bea Baker") as Element, { key: "Escape" });
    expect(card("Bea Baker")).toBeNull();
  });

  it("the list that was asked for doesn't come back after the window was wide", async () => {
    resize(NARROW);
    const { page } = await withPeople();
    await page.press("Show list");
    resize(1024);
    expect(list()).not.toBeNull();
    const closer = screen.getByRole("button", { name: "Closer" });
    closer.focus();
    resize(NARROW);
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(closer);
  });

  it("the list has the page to itself but for the credit, with a way back", async () => {
    resize(NARROW);
    const { page } = await withPeople();
    await page.press("Show list");
    expect(screen.queryByRole("button", { name: "Map data" })).toBeNull();
    expect(document.querySelector("[data-help=world-map-credit]")).not.toBeNull();
    await page.press("Hide list");
    expect(list()).toBeNull();
    expect(screen.getByRole("button", { name: "Map data" })).toBeTruthy();
    expect(document.activeElement).toBe(document.querySelector("canvas"));
  });

  it.each([1024, NARROW])(
    "%i wide, people are there without a picture of the map",
    async (width) => {
      resize(width);
      const map = fakeMapData({ streaming: true });
      const seed = { settings: { showPeople: true } };
      const page = await openPage({}, { map, seed, broken: true });
      expect(screen.getByRole("alert").textContent).toMatch(/^The map can't be drawn/);
      if (width === NARROW) await page.press("Show list");
      await page.doing(() => fireEvent.click(row(/The Bakery/)));
      expect(words("Bea Baker")).toContain("Open in People");
      // There is nothing to go anywhere on.
      expect(screen.queryByRole("button", { name: "Go there" })).toBeNull();
    },
  );

  it("larger text needs a wider window for both", async () => {
    resize(WIDE_REM * 16);
    const { page } = await withPeople();
    expect(list()).not.toBeNull();
    await page.tell("theme.changed", { vars: { "--font-scale": "1.3" }, mode: "dark" });
    expect(list()).toBeNull();
    resize(WIDE_REM * 16 * 1.3);
    expect(list()).not.toBeNull();
  });
});

// Names, labels and addresses are whatever somebody's address book, or a card they were sent, says.
/** "Show on map" was pressed on somebody's record in PM. */
describe("somebody PM is asked to show", () => {
  const SAILOR = FAKE_PLACES[3];
  const went = (page: Page) => page.drawing.went;
  afterEach(() => void Reflect.deleteProperty(Element.prototype, "scrollIntoView"));
  const isOn = (name: string) =>
    screen.getByRole("switch", { name }).getAttribute("aria-checked") === "true";
  const SAM = /^Sam Sailor/;
  /** What the group is called that Sam's row stands in, and what is said about it. */
  const LIST = "Get the postcodes";
  const PLACED = {
    position: { ...WORK.position!, lon: -31, precision: "town" as const },
    needs: null,
  };

  it("has their card open, on their pin, with people turned on for it", async () => {
    const map = fakeMapData({ streaming: true });
    const page = await openPage({}, { map });
    await rest(page);
    expect([isOn("Show people"), went(page)]).toEqual([false, []]);
    await page.doing(() => map.showPlace(WORK));
    expect(isOn("Show people")).toBe(true);
    expect(words("Bea Baker")).toContain("The Bakery");
    expect(document.activeElement).toBe(card("Bea Baker"));
    // The town, and not the street: no downloaded area covers it.
    const { lon, lat } = WORK.position!;
    expect(went(page)).toEqual([{ lng: lon, lat, zoom: 10 }]);
    expect(row(/The Bakery/).getAttribute("aria-current")).toBe("true");
    // Once: what changes later doesn't take the map there again.
    await page.doing(() => map.changePlace(WORK.id, { name: "Bea Miller" }));
    await page.press("Close");
    await page.doing(() => map.changePlace(WORK.id, { name: "Bea Baker" }));
    expect([went(page).length, card("Bea Baker")]).toEqual([1, null]);
  });

  it("does too when it was pressed before this tab was open", async () => {
    const map = fakeMapData({ streaming: true });
    map.showPlace(NOW);
    const page = await openPage({}, { map, seed: { settings: { hidden: ["now"] } } });
    await rest(page);
    expect([isOn("Show people"), isOn("Now")]).toEqual([true, true]);
    expect(words("Kit Keeper")).toContain("Staying at the lighthouse");
    expect(went(page)).toHaveLength(1);
  });

  it("is gone to as close as a downloaded area is there for", async () => {
    const { page, map } = await withPeople({ areas: [townArea()] });
    await page.doing(() => map.showPlace(HOME));
    await page.doing(() => map.showPlace(HOME));
    expect(went(page).map(({ zoom }) => zoom)).toEqual([16, 16]);
  });

  it("is gone to only once it is known how close the map may go", async () => {
    const map = fakeMapData();
    const page = await openPage({}, { map });
    // PM may have kept some of the map from before, and hasn't looked yet.
    await page.doing(() => map.showPlace(HOME));
    expect([rows().length, card("Bea Baker"), went(page)]).toEqual([3, null, []]);
    await rest(page, 4);
    // It has none, so only the outline is there to see.
    expect(went(page).map(({ zoom }) => zoom)).toEqual([4]);
    expect(card("Bea Baker")).not.toBeNull();
  });

  it("has their card where the map can't be drawn", async () => {
    const map = fakeMapData();
    const page = await openPage({}, { map, broken: true });
    await page.doing(() => map.showPlace(HOME));
    expect(words("Bea Baker")).toContain("First Street");
    expect(went(page)).toEqual([]);
  });

  it("has their card too when PM can't say what there is to draw from", async () => {
    const page = await openPage({
      "map.status": refuse("MOD-9001"),
      "people.places": { places: [HOME], next: null },
    });
    await page.tell("map.showPlace", { person: HOME.person, kind: HOME.kind, id: HOME.id });
    expect(words("Bea Baker")).toContain("First Street");
  });

  it("takes the place of a card that is open, and of the list where that lies over the map", async () => {
    resize(NARROW);
    const { page, map } = await withPeople();
    close(page);
    await page.press("Show list");
    await page.doing(() => map.showPlace(NOW));
    expect([list(), words("Kit Keeper") !== undefined]).toEqual([null, true]);
    await page.doing(() => map.showPlace(HOME));
    expect([card("Kit Keeper"), words("Bea Baker") !== undefined]).toEqual([null, true]);
    // Beside the list too, for somebody who has no pin and so no card.
    resize(1024);
    await page.doing(() => map.showPlace(SAILOR));
    expect(card("Bea Baker")).toBeNull();
  });

  it.each([
    ["beside the map", 1024],
    ["over it in a narrow window", NARROW],
  ])("without a pin has the list open on them, %s, with what would help", async (_, width) => {
    resize(width);
    const others = crowd(3).map((one) => ({ ...one, position: null, needs: "GB" }));
    const map = fakeMapData({ streaming: true, places: [...others, ...FAKE_PLACES] });
    const page = await openPage({}, { map });
    // jsdom has no layout, and none of this.
    const brought = vi.fn(function (this: Element) {
      return this.textContent;
    });
    Element.prototype.scrollIntoView = brought;
    await page.doing(() => map.showPlace(SAILOR));
    const sam = row(SAM);
    expect(brought.mock.results.map(({ value }) => value)).toEqual([sam.textContent]);
    expect(document.activeElement).toBe(sam);
    expect(sam.getAttribute("aria-current")).toBe("true");
    const said = document.getElementById(sam.getAttribute("aria-describedby") ?? "");
    expect(said?.textContent).toBe("PM needs the world's postcodes to place 4 addresses.");
    // First in their group, right under the button; the map stays where it was.
    const fold = sam.closest("ul") as HTMLElement;
    expect(within(fold).getAllByRole("button")[0]).toBe(sam);
    expect(within(fold).getAllByRole("button")).toHaveLength(4);
    expect(shownList().textContent).toContain("They're lists, not the map.");
    expect(went(page)).toEqual([]);
    // Asked for again, it opens again, whatever was folded away since.
    await page.press("Who they are, without the postcodes");
    await page.doing(() => map.showPlace(SAILOR));
    expect(document.activeElement).toBe(row(SAM));
  });

  it("is shown as soon as the list that was fetched for them has come", async () => {
    resize(NARROW);
    const { page, pm, map } = await withPeople();
    await page.doing(() => map.showPlace(SAILOR));
    await page.press(LIST);
    expect(pm.of("ui.openMapData")).toEqual([{ country: SAILOR.needs }]);
    await page.doing(() => map.changePlace(SAILOR.id, PLACED));
    expect(list()).toBeNull();
    expect(words("Sam Sailor")).toContain("Pinned to the town, not the address.");
    expect(went(page)).toEqual([expect.objectContaining({ lng: -31, zoom: 10 })]);
  });

  it("leaves the keyboard in PM's window until the person is back from there", async () => {
    const { page, map } = await withPeople();
    await page.doing(() => map.showPlace(SAILOR));
    await page.press(LIST);
    (document.activeElement as HTMLElement).blur();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    await page.doing(() => map.changePlace(SAILOR.id, PLACED));
    expect(card("Sam Sailor")).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    fireEvent.focus(window);
    expect(document.activeElement).toBe(card("Sam Sailor"));
  });

  it("leaves the keyboard to whoever takes their place when they go", async () => {
    const other = place({ person: "x4", id: "x4", name: "Ida Vale", position: null, needs: "GB" });
    const { page, map } = await withPeople({ places: [...FAKE_PLACES, other] });
    await page.doing(() => map.showPlace(SAILOR));
    expect(document.activeElement).toBe(row(SAM));
    await page.doing(() => map.removePerson(SAILOR.person));
    expect(document.activeElement).toBe(row(/^Ida Vale/));
  });

  it.each<[string, (page: Page) => Promise<void>]>([
    ["picked somebody else", (page) => page.doing(() => fireEvent.click(row(/The Bakery/)))],
    ["hid the list", (page) => page.press("Hide list")],
    ["pressed the map", async (page) => pressPin(page, null)],
    [
      "turned people off and on",
      async (page) => {
        await page.press("Show people", "switch");
        await page.press("Show people", "switch");
      },
    ],
  ])("is let go of once the person %s", async (_, turnsAway) => {
    const { page, map } = await withPeople();
    await page.doing(() => map.showPlace(SAILOR));
    await turnsAway(page);
    const before = went(page).length;
    await page.doing(() => map.changePlace(SAILOR.id, PLACED));
    expect([card("Sam Sailor"), went(page).length]).toEqual([null, before]);
  });

  it("that no list would help stands with the others like that", async () => {
    const lost = place({ person: "x3", id: "x3", name: "Ivo Sand", position: null, needs: null });
    const { page, map } = await withPeople({ places: [...FAKE_PLACES, lost] });
    await page.doing(() => map.showPlace(lost));
    expect(document.activeElement).toBe(row(/^Ivo Sand/));
    expect(screen.getByText("PM couldn't place 1 address.")).toBeTruthy();
    // The other group is as it was.
    expect(rows().some((words) => words?.startsWith("Sam Sailor"))).toBe(false);
  });

  it("who has gone meanwhile leaves the plain map", async () => {
    const map = fakeMapData({ streaming: true });
    const page = await openPage({}, { map });
    await page.doing(() => {
      map.removePerson(HOME.person);
      map.showPlace(HOME);
    });
    expect(isOn("Show people")).toBe(true);
    expect([screen.queryByRole("button", { name: "Open in People" }), went(page)]).toEqual([
      null,
      [],
    ]);
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("hostile words", () => {
  const MARKUP = '<img src=x onerror="alert(1)">';
  const TURNED = "\u202eevil\u202c \u2067txet\u2069";
  const LONG = "n".repeat(200);
  const hostile = [
    place({ person: "h1", id: "h1", name: MARKUP, label: MARKUP, text: MARKUP }),
    place({ person: "h2", id: "h2", name: TURNED, label: TURNED, text: TURNED }),
    place({ person: "h3", id: "h3", name: LONG, label: LONG, text: LONG }),
    place({ person: "h4", id: "h4", name: "{name}[get](x)**", label: "](", text: "\n\n" }),
    place({ person: "h5", id: "h5", name: MARKUP, position: null, needs: "GB" }),
    place({ person: "h6", id: "h6", name: " ", label: "", text: "" }),
  ];

  it("are drawn as they are, as plain text, each in a direction of its own", async () => {
    const { page, drawing } = await withPeople({ places: hostile });
    pressPin(page, 0);
    const own = [...document.querySelectorAll("bdi")].map(({ textContent }) => textContent);
    for (const { name, label } of hostile.slice(0, 4)) {
      // In the list and in the group's card.
      expect(own.filter((words) => words === name).length).toBeGreaterThanOrEqual(2);
      expect(own.filter((words) => words === label).length).toBeGreaterThanOrEqual(2);
    }
    expect(document.querySelector("img, script, [onerror]")).toBeNull();
    // Whoever has no name can still be picked.
    expect(row(/No name/)).toBeTruthy();
    await page.doing(() => fireEvent.click(row(new RegExp(LONG))));
    const long = card(LONG) as HTMLElement;
    expect(long.querySelector("h2")?.className).toMatch(/\bbreak-words\b/);
    for (const { textContent } of long.querySelectorAll("p bdi")) expect(textContent).toBe(LONG);
    // The drawing library is told none of it.
    const told = JSON.stringify(drawing.scenes);
    for (const { person, name, text } of hostile.slice(0, 4)) {
      for (const word of [person, name.trim(), text.trim()].filter(Boolean)) {
        expect(told).not.toContain(JSON.stringify(word).slice(1, -1));
      }
    }
  });

  it("and everybody else's are never stored, whatever the person does", async () => {
    const everyone = [...hostile, ...FAKE_PLACES];
    const { page, pm, drawing } = await withPeople({ places: everyone });
    await page.doing(() => fireEvent.click(row(/First Street/)));
    const [{ lng, lat }] = drawing.went;
    act(() => drawing.options().events.moved({ lng, lat, zoom: 10, bearing: 0 }, false));
    await page.press("Home", "switch");
    await page.press("Hide list");
    await act(async () => {
      await new Promise((done) => setTimeout(done, VIEW_SAVE_MS + 50));
      await pm.quiet();
    });
    await page.press("Show people", "switch");
    const kept = pm.of("storage.set") as { key: string; value: Record<string, unknown> }[];
    expect(new Set(kept.map(({ key }) => key))).toEqual(new Set(["settings", "view"]));
    for (const { key, value } of kept) {
      expect(Object.keys(value).sort()).toEqual(
        key === "view"
          ? ["bearing", "lat", "lng", "zoom"]
          : [
              "hidden",
              "look",
              "showAreas",
              "showOwn",
              "showPeople",
              "showRoutes",
              "showSaved",
              "showSpots",
            ],
      );
    }
    // The frame has no storage of its own; the kit's theme is all that would be in it.
    const written = JSON.stringify([kept, { ...localStorage }]);
    for (const { person, id, name, text, position } of everyone) {
      const known = [person, id, name.trim(), text.trim(), position?.lat, position?.lon];
      for (const word of known.filter((one) => one !== undefined && String(one).length > 3)) {
        expect(written).not.toContain(JSON.stringify(word));
      }
    }
  });
});
