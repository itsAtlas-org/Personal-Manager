// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The keyboard's way round the board (#1197), on the whole view: one Tab stop for the cards, the arrow
// keys between them, a card's menu from the card, moving and filing from that menu, and where focus
// ends up afterwards. jsdom moves no focus on Tab, so "Tab reaches it" is read off the tabindex.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PinboardView } from "./PinboardView";
import { ContextMenuHost } from "../../../../src/kit/ui/ContextMenuHost";
import { closeContextMenu } from "../../../../src/kit/lib/contextMenu";
import { BOARD_VERSION, type Board, type Widget } from "../lib/pinboard/types";
import { resetPrefs, writeConfirmDelete } from "../lib/pinboard/prefs";
import { TaskDataProvider } from "../../../../src/kit/taskData";
import { frameTaskData } from "../frame/taskData";
import { memoryPm } from "../testing";

const ipc = vi.hoisted(() => ({
  getPref: vi.fn(),
  setPref: vi.fn<(key: string, value: string) => Promise<void>>(() => Promise.resolve()),
  noteStatuses: vi.fn(() => Promise.resolve(new Map())),
  listProjects: vi.fn(() => Promise.resolve([])),
  listMilestones: vi.fn(() => Promise.resolve([])),
  openUrl: vi.fn(() => Promise.resolve()),
}));
vi.mock("../lib/pm", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...ipc,
}));

vi.mock("../../../../src/kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

beforeAll(() => {
  const rects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getClientRects = rects;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Element.prototype.getClientRects = rects;
  document.elementFromPoint = () => null;
  Element.prototype.scrollTo = () => {};
  // 1000×800 for everything: the board is 41 cells across less a scrollbar.
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const note = (id: string, title: string, x: number, y: number): Widget => ({
  id,
  kind: "note",
  rect: { x, y, w: 7, h: 5 },
  title,
  text: "hi",
});

// Stored out of reading order on purpose: the order on screen is Plan, Ideas, Games, then the note
// with no title.
const WIDGETS: Widget[] = [
  note("n3", "", 0, 10),
  note("n1", "Plan", 0, 0),
  {
    id: "f1",
    kind: "folder",
    rect: { x: 20, y: 0, w: 3, h: 3 },
    title: "Games",
    children: [note("c1", "Inside", 0, 0), note("c2", "Also", 8, 0)],
  },
  note("n2", "Ideas", 8, 0),
];

function seed(widgets: Widget[] = WIDGETS) {
  const board: Board = { version: BOARD_VERSION, widgets };
  ipc.getPref.mockResolvedValue(JSON.stringify(board));
}

beforeEach(() => {
  resetPrefs();
  seed();
});
afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
});

/** Let React, the menu's refocus and the tab-order watcher finish. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

async function mount() {
  // A task list card asks PM for its tasks.
  const pm = await memoryPm({
    answers: { "tasks.list": { tasks: [], stacks: [], next: null } },
  });
  const utils = render(
    <TaskDataProvider data={frameTaskData(pm.host, window)}>
      <PinboardView />
      <ContextMenuHost />
    </TaskDataProvider>,
  );
  await settle();
  const card = (id: string) =>
    utils.container.querySelector<HTMLElement>(`[data-widget-id="${id}"]`)!;
  return { ...utils, card };
}

async function press(key: string, extra: object = {}) {
  fireEvent.keyDown(document.activeElement!, { key, ...extra });
  await settle();
}

async function focus(el: HTMLElement) {
  act(() => el.focus());
  await settle();
}

/** The Menu key on what has focus. */
const openMenu = () => press("ContextMenu");

async function choose(name: string | RegExp) {
  const item = screen.getByRole("menuitem", { name });
  // By keyboard: Enter on a menu row is a key, then the button's click.
  fireEvent.keyDown(item, { key: "Enter" });
  fireEvent.click(item);
  await settle();
}

const stops = (surface: HTMLElement) =>
  [...surface.querySelectorAll<HTMLElement>(":scope > [data-widget-id]")].filter(
    (el) => el.tabIndex === 0,
  );

/** The controls of a card that Tab would reach. */
const reachable = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>("input, button, [contenteditable=true]")].filter(
    (el) => el.getAttribute("tabindex") !== "-1",
  );

const board = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-help=pinboard-board]")!;

/** A card's rect as last written to PM. */
async function saved(id: string) {
  await act(async () => void (await new Promise((done) => setTimeout(done, 600))));
  const [last] = ipc.setPref.mock.calls.filter(([key]) => key === "board").reverse();
  const stored = JSON.parse(last![1]) as Board;
  return stored.widgets.find((w) => w.id === id);
}

describe("the board is one Tab stop", () => {
  it("names each card by its title, else its kind", async () => {
    const { card } = await mount();
    expect(card("n1").getAttribute("aria-label")).toBe("Plan");
    expect(card("n3").getAttribute("aria-label")).toBe("Note");
    expect(card("f1").getAttribute("aria-label")).toBe("Games");
    expect(card("n1").getAttribute("role")).toBe("group");
    expect(screen.getByRole("group", { name: "Cards" }).getAttribute("aria-describedby")).toBe(
      "board-card-keys",
    );
  });

  it("lets Tab stop at the first card in reading order, and only in that card", async () => {
    const { card, container } = await mount();
    expect(stops(board(container))).toEqual([card("n1")]);
    expect(reachable(card("n1")).length).toBeGreaterThan(1);
    for (const id of ["n2", "n3", "f1"]) expect(reachable(card(id))).toEqual([]);
  });

  it("moves the stop, and the reachable controls, to the card that has focus", async () => {
    const { card, container } = await mount();
    // As a click in another card's title does.
    await focus(card("n2").querySelector("input")!);
    expect(stops(board(container))).toEqual([card("n2")]);
    expect(reachable(card("n2")).length).toBeGreaterThan(1);
    expect(reachable(card("n1"))).toEqual([]);
    // Given back as they were, not as tabindex 0.
    expect(card("n2").querySelector("input")!.hasAttribute("tabindex")).toBe(false);
  });

  it("goes card to card with the arrows, Home and End, in reading order", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await press("ArrowRight");
    expect(document.activeElement).toBe(card("n2"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(card("f1"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(card("n3"));
    await press("ArrowDown");
    expect(document.activeElement).toBe(card("n3"));
    await press("Home");
    expect(document.activeElement).toBe(card("n1"));
    await press("End");
    expect(document.activeElement).toBe(card("n3"));
    await press("ArrowUp");
    expect(document.activeElement).toBe(card("f1"));
  });

  it("leaves the arrows and Enter to a field inside a card", async () => {
    const { card } = await mount();
    const title = card("n1").querySelector("input")!;
    await focus(title);
    expect(fireEvent.keyDown(title, { key: "ArrowRight" })).toBe(true);
    expect(fireEvent.keyDown(title, { key: "Enter" })).toBe(true);
    expect(document.activeElement).toBe(title);
  });

  it("makes a card just added the one Tab reaches", async () => {
    const { container } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "+ Note" }));
    await settle();
    const [stop] = stops(board(container));
    expect(["n1", "n2", "n3", "f1"]).not.toContain(stop.dataset.widgetId);
  });
});

describe("Enter on a card", () => {
  it("goes into a note's text", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await press("Enter");
    expect(document.activeElement).toBe(card("n1").querySelector(".ProseMirror"));
  });

  it("opens a folder, goes into it, and Escape comes back to the folder", async () => {
    const { card } = await mount();
    await focus(card("f1"));
    await press("Enter");
    expect(document.activeElement).toBe(card("c1"));
    await press("ArrowRight");
    expect(document.activeElement).toBe(card("c2"));
    expect(card("c2").tabIndex).toBe(0);
    expect(card("c1").tabIndex).toBe(-1);
    await press("Escape");
    expect(card("c1")).toBeNull();
    expect(document.activeElement).toBe(card("f1"));
  });

  it("closes only the games picker on the first Escape, not the folder under it", async () => {
    const { card } = await mount();
    await focus(card("f1"));
    await press("Enter");
    const dice = screen.getByRole("button", { name: "Gamble your next task" });
    await focus(dice);
    fireEvent.click(dice);
    await settle();
    expect(screen.getByRole("group", { name: "Folder games" })).toBeTruthy();
    await press("Escape");
    expect(screen.queryByRole("group", { name: "Folder games" })).toBeNull();
    expect(card("c1")).toBeTruthy();
    await press("Escape");
    expect(card("c1")).toBeNull();
    expect(document.activeElement).toBe(card("f1"));
  });

  it("leaves focus where it is when a folder is opened with the mouse", async () => {
    const { card } = await mount();
    const open = within(card("f1")).getByRole("button", { name: /Open folder/ });
    fireEvent.pointerDown(open);
    fireEvent.click(open);
    await settle();
    expect(card("c1")).toBeTruthy();
    expect(
      card("f1").contains(document.activeElement) || document.activeElement === document.body,
    ).toBe(true);
  });
});

describe("a card the keyboard is in", () => {
  // The stylesheet raises a card marked so while focus is anywhere in it.
  const marked = (el: HTMLElement) => el.hasAttribute("data-key-focus");

  it("stays marked while focus is inside it, and a press raises nothing", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await press("Enter");
    expect(document.activeElement).toBe(card("n1").querySelector(".ProseMirror"));
    expect(marked(card("n1"))).toBe(true);

    const title = card("n1").querySelector("input")!;
    fireEvent.pointerDown(title);
    await focus(title);
    // A click inside a raised card doesn't drop it.
    expect(marked(card("n1"))).toBe(true);

    const other = card("n2").querySelector("input")!;
    fireEvent.pointerDown(other);
    await focus(other);
    expect(marked(card("n2"))).toBe(false);

    // Nor is the first raised again by a click back into it.
    fireEvent.pointerDown(title);
    await focus(title);
    expect(marked(card("n1"))).toBe(false);
  });
});

describe("a card's menu from the keyboard", () => {
  const STEP_ROW = /^(Move (left|right|up|down)|Wider|Narrower|Taller|Shorter)$/;
  const stepRows = () => screen.queryAllByRole("menuitem", { name: STEP_ROW });

  it("has move and size rows only when it was asked for without a mouse", async () => {
    const { card } = await mount();
    const rightClick = async (id: string) => {
      fireEvent.pointerDown(card(id), { button: 2 });
      fireEvent.contextMenu(card(id), { clientX: 5, clientY: 5 });
      await settle();
    };
    await rightClick("n1");
    expect(stepRows()).toEqual([]);
    // Filing is offered either way.
    expect(screen.getByRole("menuitem", { name: "Move into Games" })).toBeTruthy();
    await press("Escape");
    await rightClick("f1");
    expect(screen.getByRole("menuitem", { name: "Ungroup" })).toBeTruthy();
    expect(stepRows()).toEqual([]);
    await press("Escape");

    await openMenu();
    expect(stepRows()).toHaveLength(8);
    await press("Escape");

    // A screen reader after a click: no key, and nowhere on the screen.
    fireEvent.pointerDown(card("n2"));
    fireEvent.contextMenu(card("n2"));
    await settle();
    expect(stepRows()).toHaveLength(8);
  });

  it.each([
    ["the Menu key", "ContextMenu", {}],
    ["Shift+F10", "F10", { shiftKey: true }],
  ])("opens on %s, and Escape puts focus back on the card", async (_name, key, extra) => {
    const { card } = await mount();
    await focus(card("n1"));
    await press(key, extra);
    expect(screen.getByRole("menu", { name: "Plan" })).toBeTruthy();
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);
    await press("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(card("n1"));
  });

  it("puts focus on the card after a right-click and Escape", async () => {
    const { card } = await mount();
    fireEvent.pointerDown(card("n2"), { button: 2 });
    fireEvent.contextMenu(card("n2"), { clientX: 5, clientY: 5 });
    await settle();
    await press("Escape");
    expect(document.activeElement).toBe(card("n2"));
  });

  it("comes back to the card after a right-click that focused a button on it", async () => {
    const { card } = await mount();
    // WebKit focuses a button on the press, before the menu is asked for.
    const ingest = within(card("n2")).getByRole("button", { name: "Delete" });
    fireEvent.pointerDown(ingest, { button: 2 });
    await focus(ingest);
    fireEvent.contextMenu(ingest, { clientX: 5, clientY: 5 });
    await settle();
    await press("Escape");
    expect(document.activeElement).toBe(card("n2"));
  });

  it("comes back to the button when the Menu key was pressed on it", async () => {
    const { card } = await mount();
    const remove = within(card("n2")).getByRole("button", { name: "Delete" });
    await focus(remove);
    await openMenu();
    await press("Escape");
    expect(document.activeElement).toBe(remove);
  });

  it("marks the page while the mouse was used last, so a card is ringed for keys only", async () => {
    const { card, unmount } = await mount();
    const marked = () => document.documentElement.hasAttribute("data-by-mouse");
    fireEvent.pointerDown(card("n1"));
    expect(marked()).toBe(true);
    fireEvent.keyDown(card("n1"), { key: "ArrowRight" });
    expect(marked()).toBe(false);
    fireEvent.pointerDown(card("n1"));
    unmount();
    expect(marked()).toBe(false);
  });

  it("moves a card one square and saves it, keeping focus on the card", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    await openMenu();
    await choose("Move down");
    expect(card("n2").style.top).toBe("24px");
    expect(card("n2").style.left).toBe(`${8 * 24}px`);
    expect(document.activeElement).toBe(card("n2"));
    expect(screen.getByRole("status").textContent).toBe("Ideas moved to column 9, row 2.");
    expect((await saved("n2"))!.rect).toEqual({ x: 8, y: 1, w: 7, h: 5 });
  });

  it("is one undo step", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    await openMenu();
    await choose("Move right");
    expect(card("n2").style.left).toBe(`${9 * 24}px`);
    await press("z", { ctrlKey: true });
    expect(card("n2").style.left).toBe(`${8 * 24}px`);
  });

  it("greys out a step off the board's edge", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await openMenu();
    const disabled = (name: string) =>
      screen.getByRole("menuitem", { name }).getAttribute("aria-disabled") === "true";
    expect(disabled("Move left")).toBe(true);
    expect(disabled("Move up")).toBe(true);
    expect(disabled("Move right")).toBe(false);
    expect(disabled("Narrower")).toBe(false);
  });

  it("does not fold two cards together while one is stepped over the other", async () => {
    seed([note("a", "A", 0, 0), note("b", "B", 1, 0)]);
    const { card, container } = await mount();
    await focus(card("a"));
    await openMenu();
    await choose("Move right");
    expect(container.querySelectorAll("[data-widget-id]")).toHaveLength(2);
    expect(card("a").style.left).toBe("24px");
  });

  it("resizes a card", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await openMenu();
    await choose("Wider");
    expect(card("n1").style.width).toBe(`${8 * 24}px`);
    expect(screen.getByRole("status").textContent).toBe("Plan is now 8 squares wide and 5 tall.");
  });

  it("puts a card into a folder, and focus goes to the folder", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await openMenu();
    await choose("Move into Games");
    expect(card("n1")).toBeNull();
    expect(document.activeElement).toBe(card("f1"));
    expect(screen.getByRole("status").textContent).toBe("Plan moved into Games.");
    expect((await saved("f1"))!.children!.map((c) => c.id)).toEqual(["c1", "c2", "n1"]);
  });

  it("takes a card out of an open folder, and stays in the folder", async () => {
    const { card, container } = await mount();
    await focus(card("f1"));
    await press("Enter");
    await openMenu();
    expect(screen.getByRole("menu", { name: "Inside" })).toBeTruthy();
    // No positions in the grid, so nothing to move by.
    expect(screen.queryByRole("menuitem", { name: "Move left" })).toBeNull();
    await choose("Move out to the board");
    expect(card("c1").parentElement).toBe(board(container));
    expect(document.activeElement).toBe(card("c2"));
  });

  it("gives a card inside a folder no menu on a right-click, as before", async () => {
    const { card } = await mount();
    const open = within(card("f1")).getByRole("button", { name: /Open folder/ });
    fireEvent.pointerDown(open);
    fireEvent.click(open);
    await settle();
    fireEvent.pointerDown(card("c1"), { button: 2 });
    fireEvent.contextMenu(card("c1"), { clientX: 5, clientY: 5 });
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("gives it to a screen reader that asks without sending a key", async () => {
    const { card } = await mount();
    await focus(card("f1"));
    await press("Enter");
    cleanup();
    const again = await mount();
    act(() => again.card("f1").querySelector<HTMLElement>("[aria-label^='Open folder']")!.click());
    await settle();
    fireEvent.contextMenu(again.card("c1"));
    await settle();
    expect(screen.getByRole("menu", { name: "Inside" })).toBeTruthy();
  });

  it("says when a folder can't step there, and leaves it", async () => {
    const folder = (id: string, x: number, y: number): Widget => ({
      id,
      kind: "folder",
      rect: { x, y, w: 3, h: 3 },
      title: id.toUpperCase(),
      children: [],
    });
    // The board's width in squares, which the window decides.
    seed([]);
    const empty = await mount();
    const right = Math.floor(Number.parseInt(board(empty.container).style.minWidth) / 24) - 3;
    cleanup();
    // Up from A is B's own spot, and the nudge off it has nowhere to go at the right-hand edge.
    seed([folder("a", right, 1), folder("b", right, 0)]);
    const { card } = await mount();
    await focus(card("a"));
    await openMenu();
    await choose("Move up");
    expect(card("a").style.top).toBe("24px");
    expect(screen.getByRole("status").textContent).toBe(
      "A can\u2019t go there: another folder is in the way.",
    );
  });

  it("leaves the Tab stop with the card focus is in when a card is added from the menu", async () => {
    const { card, container } = await mount();
    const title = card("n2").querySelector("input")!;
    await focus(title);
    fireEvent.pointerDown(board(container), { button: 2 });
    fireEvent.contextMenu(board(container), { clientX: 600, clientY: 600 });
    await settle();
    await choose("New note here");
    expect(document.activeElement).toBe(title);
    expect(stops(board(container))).toEqual([card("n2")]);
    expect(reachable(card("n2")).length).toBeGreaterThan(1);
  });

  it("offers a task list no folder to move into", async () => {
    seed([...WIDGETS, { id: "t", kind: "tasklist", rect: { x: 0, y: 20, w: 9, h: 8 } }]);
    const { card } = await mount();
    await focus(card("t"));
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Move down" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^Move into/ })).toBeNull();
  });

  it("moves a card on a folder's own board too", async () => {
    seed(WIDGETS.map((w) => (w.id === "f1" ? { ...w, expandMode: "overlay" as const } : w)));
    const { card } = await mount();
    await focus(card("f1"));
    await press("Enter");
    const dialog = screen.getByRole("dialog", { name: "Games" });
    expect(stops(card("c1").parentElement!)).toEqual([card("c1")]);
    await focus(card("c1"));
    await openMenu();
    await choose("Move down");
    expect(card("c1").style.top).toBe("24px");
    expect(document.activeElement).toBe(card("c1"));
    expect(dialog.querySelector("[aria-live]")!.textContent).toBe(
      "Inside moved to column 1, row 2.",
    );
    await press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(card("f1"));
  });
});

describe("the arrows with Alt or Shift, on a card", () => {
  const said = () => screen.getByRole("status").textContent;

  it("move it a square at a time, keep focus on it, and are saved", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    await press("ArrowDown", { altKey: true });
    await press("ArrowDown", { altKey: true });
    await press("ArrowRight", { altKey: true });
    expect(document.activeElement).toBe(card("n2"));
    expect(said()).toBe("Ideas moved to column 10, row 3.");
    expect((await saved("n2"))!.rect).toEqual({ x: 9, y: 2, w: 7, h: 5 });
  });

  it("resize it from its bottom right corner", async () => {
    const { card } = await mount();
    await focus(card("n1"));
    await press("ArrowRight", { shiftKey: true });
    await press("ArrowDown", { shiftKey: true });
    expect(said()).toBe("Plan is now 8 squares wide and 6 tall.");
    await press("ArrowLeft", { shiftKey: true });
    await press("ArrowUp", { shiftKey: true });
    expect((await saved("n1"))!.rect).toEqual({ x: 0, y: 0, w: 7, h: 5 });
  });

  it("undo a run of steps in one go", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    for (let i = 0; i < 3; i++) await press("ArrowRight", { altKey: true });
    expect(card("n2").style.left).toBe(`${11 * 24}px`);
    await press("z", { ctrlKey: true });
    expect(card("n2").style.left).toBe(`${8 * 24}px`);
  });

  it("say so when there is no room, and change nothing", async () => {
    seed([{ ...note("a", "A", 0, 0), rect: { x: 0, y: 0, w: 4, h: 3 } }]);
    const { card } = await mount();
    await focus(card("a"));
    await press("ArrowLeft", { altKey: true });
    expect(said()).toBe("A is at the edge of the board.");
    await press("ArrowLeft", { shiftKey: true });
    expect(said()).toBe("A can\u2019t be any narrower.");
    expect([card("a").style.left, card("a").style.width]).toEqual(["0px", "96px"]);
  });

  it("belong to the text inside a card, and to nothing with Ctrl", async () => {
    const { card } = await mount();
    const title = card("n2").querySelector("input")!;
    await focus(title);
    expect(fireEvent.keyDown(title, { key: "ArrowRight", shiftKey: true })).toBe(true);
    await focus(card("n2"));
    await press("ArrowRight", { altKey: true, ctrlKey: true });
    await press("ArrowRight", { altKey: true, shiftKey: true });
    expect([card("n2").style.left, card("n2").style.width]).toEqual(["192px", "168px"]);
  });

  it("work on a folder's own board too", async () => {
    seed(WIDGETS.map((w) => (w.id === "f1" ? { ...w, expandMode: "overlay" as const } : w)));
    const { card } = await mount();
    await focus(card("f1"));
    await press("Enter");
    await focus(card("c1"));
    await press("ArrowDown", { altKey: true });
    await press("ArrowRight", { shiftKey: true });
    expect([card("c1").style.top, card("c1").style.width]).toEqual(["24px", "192px"]);
    expect(document.activeElement).toBe(card("c1"));
  });
});

describe("after a delete from the keyboard", () => {
  it("focuses the next card", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    await openMenu();
    await choose("Delete");
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await settle();
    expect(card("n2")).toBeNull();
    expect(document.activeElement).toBe(card("f1"));
  });

  it("focuses the one before when the last card goes", async () => {
    writeConfirmDelete(false);
    seed([note("a", "A", 0, 0), note("b", "B", 8, 0)]);
    const { card } = await mount();
    await focus(card("b"));
    const remove = within(card("b")).getByRole("button", { name: "Delete" });
    await focus(remove);
    fireEvent.keyDown(remove, { key: "Enter" });
    fireEvent.click(remove);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(card("a"));
  });

  it.each(["inline", "overlay"] as const)(
    "stays in an open folder (%s): the other card, then the folder's ✕",
    async (expandMode) => {
      writeConfirmDelete(false);
      seed(WIDGETS.map((w) => (w.id === "f1" ? { ...w, expandMode } : w)));
      const { card } = await mount();
      await focus(card("f1"));
      await press("Enter");
      await focus(card("c1"));
      await openMenu();
      await choose("Delete");
      expect(document.activeElement).toBe(card("c2"));
      await openMenu();
      await choose("Delete");
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close folder" }));
    },
  );

  it("focuses + Note when the board is left empty", async () => {
    seed([note("a", "A", 0, 0)]);
    const { card } = await mount();
    await focus(card("a"));
    await openMenu();
    await choose("Delete");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Note" }));
  });

  it("moves no focus for a delete with the mouse", async () => {
    const { card } = await mount();
    await focus(card("n2"));
    const remove = within(card("n2")).getByRole("button", { name: "Delete" });
    fireEvent.pointerDown(remove);
    fireEvent.click(remove);
    await settle();
    const yes = within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" });
    fireEvent.pointerDown(yes);
    fireEvent.click(yes);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
