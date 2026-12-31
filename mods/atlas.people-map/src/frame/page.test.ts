// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page over a fake PM: the map, somebody's card, the search, the labels, the list, the switches,
// and what happens when there is nobody or PM won't say. Every person is invented.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../../../../src/kit/host";
import { connectPm } from "../lib/pm";
import { PEOPLE } from "../people/testing";
import { memoryPm, refuse, type Answers, type MemoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED } from "./boot";

beforeEach(() => {
  // jsdom lays nothing out.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: 800,
    height: 600,
    left: 0,
    top: 0,
  } as DOMRect);
  // Nor does it know of a pointer that nobody holds.
  vi.spyOn(Element.prototype, "setPointerCapture").mockReturnValue(undefined);
});
afterEach(() => {
  act(() => void window.dispatchEvent(new Event("pagehide")));
  cleanup();
  connectPm(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(settings?: unknown, answers: Answers = {}): Promise<MemoryPm> {
  document.body.innerHTML = '<div id="root"></div>';
  const pm = await memoryPm({
    seed: settings === undefined ? {} : { settings },
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "people.relations": { people: PEOPLE, next: null, others: 4 },
      "ui.openContact": { opened: true },
      ...answers,
    },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => pm.host });
    await pm.quiet();
  });
  return pm;
}
/** Wait until the places are worked out, which the page does a little at a time. */
const drawn = async () => {
  for (let n = 0; n < 200 && dots().length === 0; n += 1) {
    await act(() => new Promise<void>((done) => setTimeout(done, 10)));
  }
  expect(dots().length).toBeGreaterThan(0);
};
const dots = () =>
  Array.from(document.querySelectorAll("g[data-dot]")).map((g) => g.getAttribute("data-dot"));
const lit = () =>
  Array.from(document.querySelectorAll('g[data-dot][opacity="1"]')).map((g) =>
    g.getAttribute("data-dot"),
  );
const beside = () => within(screen.getByRole("complementary"));
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(beside().getByRole("button", { name })));
const pressDot = (id: string) => {
  const dot = document.querySelector(`g[data-dot="${id}"]`) as Element;
  act(() => {
    fireEvent.pointerDown(dot, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(dot, { button: 0, clientX: 5, clientY: 5 });
  });
};
const search = (value: string) =>
  act(() => void fireEvent.change(screen.getByRole("searchbox"), { target: { value } }));

describe("the map", () => {
  it("draws everybody, and a pressed dot shows whom they know and opens in People", async () => {
    const pm = await open();
    await drawn();
    expect(dots()).toEqual(["you", "ada", "bea", "cy", "dee", "dee:0", "dee:1"]);
    expect(lit()).toHaveLength(7);
    pressDot("bea");
    expect(lit()).toEqual(["ada", "bea", "cy"]);
    expect(beside().getByRole("heading", { name: "Bea Example" })).toBeTruthy();
    expect(beside().getByRole("button", { name: "Cy Sample Boss" })).toBeTruthy();
    await press("Open in People");
    await act(() => pm.quiet());
    expect(pm.of("ui.openContact").map((c) => c.args)).toEqual([{ person: "bea" }]);
    await press("Cy Sample Boss");
    expect(beside().getByRole("button", { name: "Bea Example Boss of" })).toBeTruthy();
    await press("Close");
    expect(lit()).toHaveLength(7);
  });

  it("a typed name says whose record it is on, and that record is what opens", async () => {
    const pm = await open();
    await drawn();
    pressDot("dee:0");
    expect(beside().getByText(/written on Dee Sample's record/)).toBeTruthy();
    await press("Open Dee Sample in People");
    await act(() => pm.quiet());
    expect(pm.of("ui.openContact").map((c) => c.args)).toEqual([{ person: "dee" }]);
    // You have no record PM knows of, so there is nothing to open.
    pressDot("you");
    expect(beside().queryByRole("button", { name: /in People/ })).toBeNull();
  });

  it("a search and a label show who they are", async () => {
    await open();
    await drawn();
    search("example");
    expect(lit()).toEqual(["ada", "bea"]);
    await press("Friends / Choir 1");
    expect(lit()).toEqual(["ada"]);
    search("nobody");
    expect(beside().getByRole("heading", { name: "Nobody by that name" })).toBeTruthy();
    search("");
    await press("Friends / Choir 1");
    expect(lit()).toHaveLength(7);
  });

  it("moves and zooms by keys, and shows everybody again", async () => {
    await open();
    await drawn();
    const map = screen.getByRole("group", { name: /Map of who knows whom/ });
    const at = () => map.querySelector("svg > g")?.getAttribute("transform");
    const first = at();
    act(() => void fireEvent.keyDown(map, { key: "ArrowLeft" }));
    const moved = at();
    expect(moved).not.toBe(first);
    act(() => void fireEvent.keyDown(map, { key: "+" }));
    expect(at()).not.toBe(moved);
    act(() => void fireEvent.keyDown(map, { key: "0" }));
    expect(at()).toBe(first);
  });
});

describe("the list and the switches", () => {
  it("say the same in words, and are kept", async () => {
    const pm = await open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "List" }));
      await pm.quiet();
    });
    const list = screen.getByRole("list", { name: "Who knows whom" });
    expect(list.textContent).toContain("Close friend of You");
    expect(list.textContent).toContain("Boss: Cy Sample");
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Names that aren't contacts" }));
      await pm.quiet();
    });
    expect(list.textContent).not.toContain("Theo");
    expect(pm.storage.get("settings")?.value).toEqual({ you: true, names: false, as: "list" });
    expect(JSON.stringify([...pm.storage])).not.toContain("Example");
  });

  it("are as they were left, and both off leave nobody", async () => {
    await open({ you: false, names: false, as: "map" });
    await drawn();
    expect(dots()).toEqual(["ada", "bea", "cy"]);
    expect(beside().getByText(/^4 contacts aren't here/)).toBeTruthy();
  });
});

describe("when PM", () => {
  it("says the address book changed, the map is asked for again", async () => {
    const pm = await open();
    await drawn();
    pm.answer("people.relations", { people: [], next: null, others: 9 });
    await act(async () => {
      pm.emit("people.relationsChanged");
      await pm.quiet();
    });
    expect(screen.getByText(/^Nobody is here yet/)).toBeTruthy();
  });

  it("won't say who knows whom, the page says where to allow it, and tries again", async () => {
    const pm = await open(undefined, { "people.relations": refuse("MOD-2001") });
    expect(screen.getByRole("alert").textContent).toMatch(/Mods tab/);
    pm.answer("people.relations", { people: PEOPLE, next: null, others: 0 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await pm.quiet();
    });
    await drawn();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is about to take the page down, it hears that nothing is left to keep", async () => {
    const pm = await open();
    pm.emit("lifecycle.suspend", { reason: "tab" });
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("isn't there, the page says so", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const start = (error: Error) =>
      boot({ doc: document, win: window, connect: () => Promise.reject(error) });
    expect(await start(new HostError("not-framed", "No PM."))).toBeNull();
    expect(document.body.textContent).toBe(NOT_FRAMED);
    expect(await start(new HostError("no-port", "Late."))).toBeNull();
    expect(document.body.textContent).toBe(NO_ANSWER);
  });
});
