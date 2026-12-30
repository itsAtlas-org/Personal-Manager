// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sidebar's tab list, end to end through the real right-click menu: what a right-click offers,
// that a choice lands in the sidebar at once, and that the tabs with something extra (Chats' New,
// Review's count) keep it. The rule itself is unit-tested in lib/nav.test.ts.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeContextMenu } from "../lib/contextMenu";

const gates = vi.hoisted(() => ({ depth: "standard", devMode: false }));

const lookedUp = vi.hoisted(() => new Set<() => void>());
const waiting = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock("../lib/ipc", () => ({
  openUrl: vi.fn(() => Promise.resolve()),
  onLookedUp: async (heard: () => void) => {
    lookedUp.add(heard);
    return () => lookedUp.delete(heard);
  },
  assistantWaiting: () => waiting(),
  onAssistantChanged: async () => () => {},
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: gates.depth }),
}));
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: gates.devMode, setDevMode: () => {} }),
}));

import { HELP } from "../lib/help";
import { ModRowsContext } from "../lib/modRows";
import type { ModInfo } from "../lib/modsTypes";
import {
  NAV_PLACEMENT_KEY,
  navMovesBlocked,
  resetNavPlacement,
  writeNavPlacement,
} from "../lib/nav";
import { SidebarNav } from "./SidebarNav";
import { ContextMenuHost } from "./ui/ContextMenuHost";
import { NAV_HOLD_HINT_MS, NAV_HOLD_MS, NAV_SLIP_PX } from "./useNavDrag";

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
  localStorage.clear();
  gates.depth = "standard";
  gates.devMode = false;
});

function renderNav(props: Partial<Parameters<typeof SidebarNav>[0]> = {}) {
  return render(
    <>
      <SidebarNav view="focus" onNavigate={() => {}} reviewCount={0} onNew={() => {}} {...props} />
      <ContextMenuHost />
    </>,
  );
}

/** The tab names, in the order the sidebar shows them. */
const tabs = () =>
  [...document.querySelectorAll("nav [data-nav-id]")].map((row) => row.getAttribute("data-nav-id"));
const last = <T,>(list: T[]) => list[list.length - 1];

function rightClick(el: Element, init: MouseEventInit = {}) {
  fireEvent.contextMenu(el, { clientX: 5, clientY: 5, ...init });
}

describe("SidebarNav", () => {
  it("gives the Chats row's New its own help entry, since it is not inside the tab's button", () => {
    renderNav();
    const plus = screen.getByRole("button", { name: "New conversation" });
    expect(plus.closest("[data-help]")?.getAttribute("data-help")).toBe("sidebar-new-chat");
    expect(HELP["sidebar-new-chat"]).toBeDefined();
  });

  it("draws the tabs it always had, in order", () => {
    renderNav();
    expect(tabs()).toEqual([
      "focus",
      "chat",
      "assistant",
      "calendar",
      "mail",
      "people",
      "documents",
      "review",
      "teach",
      "mods",
    ]);
  });

  it("lights Focus while a project is open, and keeps Chats' New and Review's count", () => {
    const onNew = vi.fn();
    renderNav({ view: "project", reviewCount: 3, onNew });
    expect(screen.getByRole("button", { name: "Focus" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onNew).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: /Review/ }).textContent).toContain("3");
  });

  it("marks Focus when a lookup comes back while another tab is open", async () => {
    const dot = () => screen.queryByLabelText(/waiting in Focus/);
    const back = () => act(async () => lookedUp.forEach((heard) => heard()));
    renderNav({ view: "focus" });
    await back();
    expect(dot()).toBeNull();
    cleanup();
    renderNav({ view: "chat" });
    expect(dot()).toBeNull();
    await back();
    expect(screen.getByRole("button", { name: /^Focus/ }).contains(dot())).toBe(true);
  });

  it("marks Assistant while another app's suggestion waits", async () => {
    waiting.mockResolvedValueOnce([{ origin: { from: "app" } }]);
    renderNav({ view: "chat" });
    const dot = await screen.findByLabelText(/suggestion is waiting/);
    expect(screen.getByRole("button", { name: /^Assistant/ }).contains(dot)).toBe(true);
  });

  it("counts the meetings waiting for an answer on the People row, and only there", () => {
    renderNav({ peopleCount: 4, reviewCount: 2 });
    expect(screen.getByRole("button", { name: /People/ }).textContent).toBe("People4");
    expect(screen.getByRole("button", { name: /Review/ }).textContent).toBe("Review2");
    expect(screen.getByRole("button", { name: "Calendar" }).textContent).toBe("Calendar");
  });

  it("shows no badge on People with nothing waiting", () => {
    renderNav({ peopleCount: 0 });
    expect(screen.getByRole("button", { name: "People" }).textContent).toBe("People");
    cleanup();
    renderNav();
    expect(screen.getByRole("button", { name: "People" }).textContent).toBe("People");
  });

  it("navigates to a tab's own view", () => {
    const onNavigate = vi.fn();
    renderNav({ onNavigate });
    fireEvent.click(screen.getByRole("button", { name: "Documents" }));
    expect(onNavigate).toHaveBeenCalledWith("documents");
  });

  it("hides a tab from its right-click menu, and shows it again from another tab's", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Documents" }));
    const menu = screen.getByRole("menu", { name: "Documents tab" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Hide" }));
    expect(tabs()).not.toContain("documents");

    rightClick(screen.getByRole("button", { name: "Focus" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Documents" }));
    expect(tabs()).toContain("documents");
  });

  it("lists every tab with a tick, and stays open while several are changed", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Documents" }));
    const box = (name: string) => screen.getByRole("menuitemcheckbox", { name });
    const ticked = () =>
      screen
        .getAllByRole("menuitemcheckbox")
        .filter((el) => el.getAttribute("aria-checked") === "true").length;
    const all = ticked();
    expect(all).toBe(screen.getAllByRole("menuitemcheckbox").length);
    // Focus can't go.
    expect(box("Focus").getAttribute("aria-disabled")).toBe("true");
    const rows = screen.getByRole("menu").querySelectorAll("[role^=menuitem]").length;
    fireEvent.click(box("Documents"));
    fireEvent.click(box("Calendar"));
    expect(tabs()).not.toContain("documents");
    expect(tabs()).not.toContain("calendar");
    expect(ticked()).toBe(all - 2);
    // The hidden tab's own rows stay, greyed, so nothing moved under the pointer.
    expect(screen.getByRole("menu").querySelectorAll("[role^=menuitem]")).toHaveLength(rows);
    expect(screen.getByRole("menuitem", { name: "Hide" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(box("Documents"));
    expect(tabs()).toContain("documents");
    expect(box("Documents").getAttribute("aria-checked")).toBe("true");
  });

  it("pins a tab to the top, and unpins it", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Documents" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin to the top" }));
    expect(tabs()[0]).toBe("documents");

    rightClick(screen.getByRole("button", { name: "Documents" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    // Back in its own place, after People and before the learning tools.
    expect(tabs().slice(0, 8)).toEqual([
      "focus",
      "chat",
      "assistant",
      "calendar",
      "mail",
      "people",
      "documents",
      "review",
    ]);
  });

  it("greys the menu's Move up and Move down until the installed mods are read", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Documents" }));
    const menu = screen.getByRole("menu", { name: "Documents tab" });
    for (const name of ["Move up", "Move down"]) {
      expect(within(menu).getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe(
        "true",
      );
    }
    // A greyed item with no word on why reads as broken: the menu says what it waits for.
    expect(
      within(menu)
        .getByRole("menuitem", { name: navMovesBlocked(false, false)! })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("moves a tab a step from its menu, and gives it the keyboard focus back", async () => {
    render(
      <ModRowsContext.Provider
        value={{ rows: [], loaded: true, problem: null, refresh: () => Promise.resolve() }}
      >
        <SidebarNav view="focus" onNavigate={() => {}} reviewCount={0} onNew={() => {}} />
        <ContextMenuHost />
      </ModRowsContext.Provider>,
    );
    const documents = screen.getByRole("button", { name: "Documents" });
    documents.focus();
    rightClick(documents);
    const menu = screen.getByRole("menu", { name: "Documents tab" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Pin to the top", "Move up", "Move down", "Hide"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move up" }));
    expect(tabs().slice(4, 7)).toEqual(["mail", "documents", "people"]);
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Documents" }));

    rightClick(screen.getByRole("button", { name: "Focus" }));
    const top = screen.getByRole("menu", { name: "Focus tab" });
    const up = within(top).getByRole("menuitem", { name: "Move up" });
    expect(up.getAttribute("aria-disabled")).toBe("true");
  });

  it("hides the learning tools together", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Teach" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide Review and Teach" }));
    expect(tabs()).not.toContain("review");
    expect(tabs()).not.toContain("teach");
  });

  it("gives Chats' New the Chats menu, and offers no Hide on Focus", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "New conversation" }));
    expect(screen.getByRole("menu", { name: "Chats tab" })).toBeTruthy();
    act(() => closeContextMenu());

    rightClick(screen.getByRole("button", { name: "Focus" }));
    const menu = screen.getByRole("menu", { name: "Focus tab" });
    expect(within(menu).queryByRole("menuitem", { name: "Hide" })).toBeNull();
  });

  it("on Minimal, leaves the learning tools out until shown, which pins", () => {
    gates.depth = "min";
    renderNav();
    expect(tabs()).toEqual([
      "focus",
      "chat",
      "assistant",
      "calendar",
      "mail",
      "people",
      "documents",
      "mods",
    ]);
    rightClick(screen.getByRole("button", { name: "Focus" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Review and Teach" }));
    expect(tabs().slice(0, 2)).toEqual(["review", "teach"]);
  });

  it("adds Dev only in developer mode, and never offers to hide it", () => {
    renderNav();
    expect(tabs()).not.toContain("dev");
    cleanup();
    gates.devMode = true;
    renderNav();
    expect(last(tabs())).toBe("dev");
    rightClick(screen.getByRole("button", { name: "Dev" }));
    expect(screen.queryByRole("menuitem", { name: "Hide" })).toBeNull();
  });

  it("leaves Shift+right-click to the system menu", () => {
    renderNav();
    rightClick(screen.getByRole("button", { name: "Documents" }), { shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

// The mod tabs: installed mods' own entries, appended after PM's (spec §1.17) from the rows
// `lib/modRows` shares, reachable from the same right-click menu as every other tab.
describe("SidebarNav: mod tabs", () => {
  const CORE = [
    "focus",
    "chat",
    "assistant",
    "calendar",
    "mail",
    "people",
    "documents",
    "review",
    "teach",
    "mods",
  ];
  const row = (id: string, navTab: string | null, name = "Acme Tool"): ModInfo =>
    ({ id, name, navTab }) as ModInfo;

  function renderWithMods(rows: ModInfo[], onNavigate: (view: string) => void = () => {}) {
    return render(
      <ModRowsContext.Provider
        value={{ rows, loaded: true, problem: null, refresh: () => Promise.resolve() }}
      >
        <SidebarNav view="focus" onNavigate={onNavigate} reviewCount={0} onNew={() => {}} />
        <ContextMenuHost />
      </ModRowsContext.Provider>,
    );
  }

  it("appends an installed mod's tab after PM's own, marked as a mod's, and opens it", () => {
    const onNavigate = vi.fn();
    renderWithMods([row("acme.tool", "Acme Tool")], onNavigate);
    expect(tabs()).toEqual([...CORE, "mod:acme.tool"]);
    const tab = screen.getByRole("button", { name: /Acme Tool/ });
    expect(tab.textContent).toContain("mod");
    // The help id is the one literal every mod tab shares (help mode can't see inside a frame).
    expect(tab.getAttribute("data-help")).toBe("nav-mod-tab");
    fireEvent.click(tab);
    expect(onNavigate).toHaveBeenCalledWith("mod:acme.tool");
  });

  it("gives a mod that names no tab none", () => {
    renderWithMods([row("acme.quiet", null)]);
    expect(tabs()).toEqual(CORE);
  });

  it("draws the name a mod chose as plain, cleaned text, so it can't pass for one of PM's", () => {
    // A tab called "Settings" is still marked "mod"; a right-to-left override and a line break in the
    // name can't reorder or split the row.
    renderWithMods([row("acme.tool", "Sett‮ings\nnow")]);
    const tab = document.querySelector('[data-nav-id="mod:acme.tool"] button') as HTMLElement;
    expect(tab.textContent).toContain("Sett ings now");
    expect(tab.textContent).not.toContain("‮");
    expect(tab.textContent).toContain("mod");
  });

  it("pins and hides a mod's tab from its right-click menu, and shows it again from another's", () => {
    renderWithMods([row("acme.tool", "Acme Tool")]);
    rightClick(screen.getByRole("button", { name: /Acme Tool/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin to the top" }));
    expect(tabs()[0]).toBe("mod:acme.tool");

    rightClick(screen.getByRole("button", { name: /Acme Tool/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide" }));
    expect(tabs()).not.toContain("mod:acme.tool");

    rightClick(screen.getByRole("button", { name: "Focus" }));
    // Named as a mod's tab (quoted and marked), so it can't pass for one of PM's own.
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "“Acme Tool” (mod)" }));
    expect(tabs()).toContain("mod:acme.tool");
  });

  it("never offers to hide the Mods tab", () => {
    renderWithMods([row("acme.tool", "Acme Tool")]);
    rightClick(screen.getByRole("button", { name: "Mods" }));
    const menu = screen.getByRole("menu", { name: "Mods tab" });
    expect(within(menu).queryByRole("menuitem", { name: "Hide" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Pin to the top" })).toBeTruthy();
  });

  it("follows the rows as they change, with no provider drawing PM's own tabs alone", () => {
    const { rerender } = renderWithMods([row("acme.tool", "Acme Tool")]);
    expect(tabs()).toContain("mod:acme.tool");
    rerender(
      <ModRowsContext.Provider
        value={{ rows: [], loaded: true, problem: null, refresh: () => Promise.resolve() }}
      >
        <SidebarNav view="focus" onNavigate={() => {}} reviewCount={0} onNew={() => {}} />
        <ContextMenuHost />
      </ModRowsContext.Provider>,
    );
    expect(tabs()).toEqual(CORE);
  });
});

// Hold a tab for a second, then drag it (Bobby: "Give it a second of holding before dragging so
// theres no accidents"). jsdom lays nothing out, so the rows are given boxes: each 30px tall with a
// 4px gap, in the order they are drawn, in a list 200px wide. The rules of where a drop lands are
// lib/nav's (nav.test.ts); these pin the gesture.
describe("SidebarNav: hold and drag to reorder", () => {
  const ROW = 34;
  const box = (left: number, top: number, right: number, bottom: number) =>
    ({
      left,
      top,
      right,
      bottom,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      toJSON: () => ({}),
    }) as DOMRect;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.tagName === "NAV") return box(0, 0, 200, 600);
      const rows = [...document.querySelectorAll("nav [data-nav-id]")];
      const i = rows.indexOf(this);
      return i < 0 ? box(0, 0, 0, 0) : box(0, i * ROW, 200, i * ROW + 30);
    });
  });
  afterEach(() => {
    // A drop's click-swallow is let go on the next tick: let it go before the clock is real again.
    act(() => void vi.runOnlyPendingTimers());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function renderDrag(loaded = true, problem: string | null = null) {
    const onNavigate = vi.fn();
    const onNew = vi.fn();
    render(
      <ModRowsContext.Provider
        value={{ rows: [], loaded, problem, refresh: () => Promise.resolve() }}
      >
        <SidebarNav view="focus" onNavigate={onNavigate} reviewCount={0} onNew={onNew} />
        <ContextMenuHost />
      </ModRowsContext.Provider>,
    );
    return { onNavigate, onNew };
  }

  const at = (y: number, x = 20) => ({
    pointerId: 1,
    pointerType: "mouse",
    // jsdom's pointer events default to a secondary pointer; a mouse's is the primary one.
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: y,
  });
  const tab = (name: string) => screen.getByRole("button", { name });
  // The middle of the row drawn `i`-th.
  const mid = (i: number) => i * ROW + 15;
  const press = (name: string) => {
    const id = tab(name).closest("[data-nav-id]")?.getAttribute("data-nav-id") ?? null;
    fireEvent.pointerDown(tab(name), at(mid(tabs().indexOf(id))));
  };
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const moveTo = (y: number, x?: number) => fireEvent.pointerMove(document.body, at(y, x));
  const release = (y: number, x?: number) =>
    fireEvent.pointerUp(document.body, { ...at(y, x), buttons: 0 });
  const said = () => document.querySelector("nav [role='status']")?.textContent ?? "";
  const dropLine = () => document.querySelector<HTMLElement>("[data-nav-drop-line]");
  const pinLine = () => document.querySelector<HTMLElement>("[data-nav-pin-line]");
  const stored = () => localStorage.getItem(NAV_PLACEMENT_KEY);
  const CANON = [
    "focus",
    "chat",
    "assistant",
    "calendar",
    "mail",
    "people",
    "documents",
    "review",
    "teach",
    "mods",
  ];

  it("lets a press go before the second as the click it always was", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS - 100);
    release(mid(5));
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledWith("documents");
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
    expect(tabs()).toEqual(CANON);
    expect(stored()).toBeNull();
  });

  it("shows the hold registering and running before the pick-up, and picks the tab up at a second", () => {
    renderDrag();
    press("Documents");
    const row = () => document.querySelector('[data-nav-id="documents"]')!;
    wait(NAV_HOLD_HINT_MS - 50);
    expect(tab("Documents").className).not.toContain("pm-nav-hold");
    wait(100);
    // A bar that fills until the pick-up, timed to be full as the tab lifts; no outline, which is
    // the picked-up tab's look alone (an outline here read as "picked up", and a hand that moved on
    // seeing it lost the press).
    expect(tab("Documents").className).toContain("pm-nav-hold");
    expect(tab("Documents").className).not.toContain("ring-");
    expect(document.querySelector("nav")!.style.getPropertyValue("--pm-nav-hold")).toBe(
      `${NAV_HOLD_MS - NAV_HOLD_HINT_MS}ms`,
    );
    expect(said()).toBe("");
    wait(NAV_HOLD_MS);
    expect(tab("Documents").className).not.toContain("pm-nav-hold");
    expect(said()).toBe(
      "Documents picked up. Move to place it, release to drop, Escape to cancel.",
    );
    expect(row().className).toContain("opacity-50");
    expect(tab("Documents").className).toContain("ring-accent");
    expect(document.querySelector("nav")!.className).toContain("cursor-grabbing");
    // Nothing to drop on until it moves: a release now is still a click.
    expect(dropLine()).toBeNull();
    release(mid(5));
  });

  it("gives the press back when the pointer strays before the second, and says why once the hold showed", () => {
    renderDrag();
    press("Documents");
    wait(500);
    moveTo(mid(5) + NAV_SLIP_PX + 1);
    // The bar goes, and the live region says what the eye sees.
    expect(tab("Documents").className).not.toContain("pm-nav-hold");
    expect(said()).toBe("Documents wasn't picked up: hold it still for a second.");
    wait(NAV_HOLD_MS);
    expect(document.querySelector('[data-nav-id="documents"]')!.className).not.toContain("opacity");
    moveTo(mid(1));
    release(mid(1));
    expect(tabs()).toEqual(CANON);
    expect(stored()).toBeNull();
    act(() => void vi.runOnlyPendingTimers());

    // Before the hold has shown, a press that moves off was never meant as one: nothing to say.
    press("Documents");
    wait(NAV_HOLD_HINT_MS - 100);
    moveTo(mid(5) + NAV_SLIP_PX + 1);
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
    release(mid(5));
  });

  it("keeps the hold through a hand's creep short of the slip", () => {
    renderDrag();
    press("Documents");
    // A hand held still for a second still wanders, here and back and on. 8 px of creep is what
    // lost the press with real input at the 6 px the slip was.
    for (const [dx, dy] of [
      [2, 3],
      [6, 6],
      [-3, 1],
      [0, 8],
      [0, NAV_SLIP_PX],
    ]) {
      wait(150);
      moveTo(mid(6) + dy, 20 + dx);
    }
    wait(NAV_HOLD_MS);
    expect(said()).toMatch(/^Documents picked up\./);
    moveTo(mid(0) + 20);
    release(mid(0) + 20);
    expect(tabs().slice(0, 3)).toEqual(["focus", "documents", "chat"]);
  });

  it("lands a tab dropped on Review and Teach at whichever end of the pair is nearer, never between", () => {
    renderDrag();
    // Review is row 7 (238 to 268), Teach row 8 (272 to 302): the pair's middle is 270.
    press("Chats");
    wait(NAV_HOLD_MS);
    moveTo(266);
    release(266);
    expect(tabs()).toEqual([
      "focus",
      "assistant",
      "calendar",
      "mail",
      "people",
      "documents",
      "chat",
      "review",
      "teach",
      "mods",
    ]);
    act(() => void vi.runOnlyPendingTimers());

    press("Calendar");
    wait(NAV_HOLD_MS);
    moveTo(274);
    const line = parseFloat(dropLine()!.style.top);
    release(274);
    expect(tabs()).toEqual([
      "focus",
      "assistant",
      "mail",
      "people",
      "documents",
      "chat",
      "review",
      "teach",
      "calendar",
      "mods",
    ]);
    // The line showed it under Teach, not between the two.
    expect(line).toBeGreaterThan(8 * ROW + 30 - 2);
  });

  it("drops a held tab where the line shows, keeps the order, and swallows the release's click", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    // Between Focus and Chats; the rows don't move under the pointer meanwhile.
    moveTo(mid(0) + 20);
    expect(dropLine()).not.toBeNull();
    expect(tabs()).toEqual(CANON);
    release(mid(0) + 20);
    expect(tabs()).toEqual([
      "focus",
      "documents",
      "chat",
      "assistant",
      "calendar",
      "mail",
      "people",
      "review",
      "teach",
      "mods",
    ]);
    expect(said()).toBe("Documents moved to position 2 of 10.");
    expect(dropLine()).toBeNull();
    expect(JSON.parse(stored()!).order.slice(0, 3)).toEqual(["focus", "documents", "chat"]);
    // The click that follows the release is the drop's, not a navigation.
    fireEvent.click(tab("Documents"));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("moves Review and Teach together", () => {
    renderDrag();
    press("Teach");
    wait(NAV_HOLD_MS);
    expect(said()).toMatch(/^Review and Teach picked up\./);
    moveTo(mid(1) - 20);
    release(mid(1) - 20);
    expect(tabs().slice(0, 4)).toEqual(["focus", "review", "teach", "chat"]);
  });

  it("puts the tab back on Escape, with nothing written", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(said()).toBe("Documents put back.");
    expect(dropLine()).toBeNull();
    expect(document.querySelector('[data-nav-id="documents"]')!.className).not.toContain("opacity");
    release(mid(0) + 20);
    fireEvent.click(tab("Documents"));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(tabs()).toEqual(CANON);
    expect(stored()).toBeNull();
  });

  it("puts the tab back when let go off to the side of the list", () => {
    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20, 400);
    expect(dropLine()).toBeNull();
    release(mid(0) + 20, 400);
    expect(said()).toBe("Documents put back.");
    expect(stored()).toBeNull();
  });

  it("never picks a tab up from Chats' New, which still makes a new chat", () => {
    const { onNew } = renderDrag();
    fireEvent.pointerDown(screen.getByRole("button", { name: "New conversation" }), at(mid(1)));
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
    expect(document.querySelector('[data-nav-id="chat"]')!.className).not.toContain("opacity");
    release(mid(1));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onNew).toHaveBeenCalledOnce();
  });

  it("still navigates when a picked-up tab is let go without moving", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(6) + 1);
    release(mid(6) + 1);
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledWith("documents");
    expect(stored()).toBeNull();
  });

  it("pins a tab dropped just above the dashed line, and not one dropped just below it", () => {
    writeNavPlacement({ hidden: [], pinned: ["calendar"] });
    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    // Calendar, then the line between the groups (at 32), then Focus.
    expect(pinLine()?.style.top).toBe("32px");
    moveTo(mid(0) + 12);
    const above = dropLine()!.style.top;
    moveTo(mid(1) - 12);
    const below = dropLine()!.style.top;
    expect(parseFloat(above)).toBeLessThan(32);
    expect(parseFloat(below)).toBeGreaterThan(32);
    release(mid(1) - 12);
    expect(JSON.parse(stored()!).pinned).toEqual(["calendar"]);
    expect(tabs().slice(0, 3)).toEqual(["calendar", "documents", "focus"]);

    act(() => void vi.runOnlyPendingTimers());
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 12);
    release(mid(0) + 12);
    expect(JSON.parse(stored()!).pinned).toEqual(["calendar", "documents"]);
  });

  it("picks nothing up until the mods have been read, and says why the hold did nothing", () => {
    const { onNavigate } = renderDrag(false);
    press("Documents");
    wait(NAV_HOLD_MS);
    expect(said()).toBe(navMovesBlocked(false, false));
    expect(tab("Documents").className).not.toContain("ring-");
    moveTo(mid(0) + 20);
    release(mid(0) + 20);
    expect(stored()).toBeNull();
    // The press was only ever a click.
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledWith("documents");
  });

  it("says the read failed, not that it is loading, when the mods can't be read", () => {
    renderDrag(false, "PM couldn't read the list of mods.");
    press("Documents");
    wait(NAV_HOLD_MS);
    expect(said()).toBe(navMovesBlocked(false, true));
    expect(said()).toMatch(/couldn't read/);
    // The menu's greyed Moves say the same.
    rightClick(tab("Documents"));
    const menu = screen.getByRole("menu", { name: "Documents tab" });
    expect(
      within(menu).getByRole("menuitem", { name: navMovesBlocked(false, true)! }),
    ).toBeTruthy();
  });

  it("gives the press back on Escape during the hold, and the click still navigates", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(500);
    act(() => void fireEvent.keyDown(window, { key: "Escape" }));
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
    expect(document.querySelector('[data-nav-id="documents"]')!.className).not.toContain("opacity");
    release(mid(5));
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledWith("documents");
    expect(stored()).toBeNull();
  });

  it("gives the press back when the window loses focus, or a scroll moves the list, mid-hold", () => {
    renderDrag();
    press("Documents");
    wait(500);
    act(() => void fireEvent.blur(window));
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");

    press("Documents");
    wait(500);
    act(() => void fireEvent.scroll(document));
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
    expect(tab("Documents").className).not.toContain("ring-");
    release(mid(5));
    expect(stored()).toBeNull();
  });

  it("puts a picked-up tab back on pointercancel, writes nothing, and leaves the click alone", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    act(() => void fireEvent.pointerCancel(document.body, at(mid(0) + 20)));
    expect(said()).toBe("Documents put back.");
    expect(dropLine()).toBeNull();
    expect(document.querySelector('[data-nav-id="documents"]')!.className).not.toContain("opacity");
    release(mid(0) + 20);
    expect(stored()).toBeNull();
    // A cancelled gesture sends no click of its own, so none is swallowed either.
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledWith("documents");
  });

  it("puts a picked-up tab back when the window loses focus", () => {
    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    act(() => void fireEvent.blur(window));
    expect(said()).toBe("Documents put back.");
    expect(dropLine()).toBeNull();
    release(mid(0) + 20);
    expect(stored()).toBeNull();
  });

  it("announces a second identical put-back again, by clearing the line between gestures", () => {
    renderDrag();
    for (let i = 0; i < 2; i++) {
      press("Documents");
      expect(said()).toBe("");
      wait(NAV_HOLD_MS);
      moveTo(mid(0) + 20);
      act(() => void fireEvent.keyDown(window, { key: "Escape" }));
      expect(said()).toBe("Documents put back.");
      release(mid(0) + 20);
      act(() => void vi.runOnlyPendingTimers());
    }
  });

  it("gives a dropped tab's button the keyboard focus again", () => {
    renderDrag();
    tab("Documents").focus();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    release(mid(0) + 20);
    wait(1);
    expect(document.activeElement).toBe(tab("Documents"));
  });

  it("starts nothing from a Ctrl, Shift or Alt press or a right-button press", () => {
    renderDrag();
    for (const extra of [
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { metaKey: true },
      { button: 2, buttons: 2 },
    ]) {
      fireEvent.pointerDown(tab("Documents"), { ...at(mid(5)), ...extra });
      wait(NAV_HOLD_MS);
      expect(said()).toBe("");
      expect(document.querySelector('[data-nav-id="documents"]')!.className).not.toContain(
        "opacity",
      );
    }
    release(mid(5));
    expect(stored()).toBeNull();
  });

  it("starts nothing from a secondary pointer, such as a second finger", () => {
    renderDrag();
    fireEvent.pointerDown(tab("Documents"), { ...at(mid(5)), isPrimary: false });
    wait(NAV_HOLD_MS);
    expect(said()).toBe("");
  });

  it("leaves nothing behind when the sidebar goes away mid-hold or mid-drag", () => {
    renderDrag();
    press("Documents");
    wait(500);
    cleanup();
    // The hold's timer is gone with it: no pick-up, no write, no listener left to hear the release.
    expect(() => {
      wait(NAV_HOLD_MS);
      release(mid(5));
    }).not.toThrow();

    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    cleanup();
    expect(() => {
      moveTo(mid(1) + 20);
      release(mid(1) + 20);
    }).not.toThrow();
    expect(stored()).toBeNull();
  });

  it("unpins a pinned tab dragged below the dashed line, through the gesture", () => {
    writeNavPlacement({ hidden: [], pinned: ["calendar", "documents"] });
    renderDrag();
    expect(tabs().slice(0, 3)).toEqual(["calendar", "documents", "focus"]);
    press("Calendar");
    wait(NAV_HOLD_MS);
    // Documents stays pinned, then the line, then Focus: below the line is the top of the rest.
    moveTo(mid(2) - 8);
    release(mid(2) - 8);
    expect(JSON.parse(stored()!).pinned).toEqual(["documents"]);
    expect(tabs().slice(0, 3)).toEqual(["documents", "calendar", "focus"]);
    expect(said()).toBe("Calendar moved to position 2 of 10, unpinned.");
  });

  it("says a drop into the pinned group pinned the tab", () => {
    writeNavPlacement({ hidden: [], pinned: ["calendar"] });
    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 12);
    release(mid(0) + 12);
    expect(said()).toBe("Documents moved to position 2 of 10, pinned.");
  });

  it("swallows only the drop's own click, not the one after it", () => {
    const { onNavigate } = renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    release(mid(0) + 20);
    fireEvent.click(tab("Documents"));
    act(() => void vi.runOnlyPendingTimers());
    fireEvent.click(tab("Documents"));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("goes back to the shipped order when the placement is reset", () => {
    renderDrag();
    press("Documents");
    wait(NAV_HOLD_MS);
    moveTo(mid(0) + 20);
    release(mid(0) + 20);
    expect(tabs()[1]).toBe("documents");
    act(() => resetNavPlacement());
    expect(tabs()).toEqual(CANON);
  });
});
