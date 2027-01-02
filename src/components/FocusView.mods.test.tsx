// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The panels mods put on Focus (#1309): in the page and the Panels list like PM's own, drawn as plain
// text, gone while a mod is paused, and what a press on a line does.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry, FocusModPanel, FocusStripLine } from "../lib/types";

const ipc = vi.hoisted(() => ({
  focusPanels: vi.fn(),
  focusStrip: vi.fn(),
  openFocusLine: vi.fn(),
  suspendModFrames: vi.fn(async () => {}),
  modsDisclaimerState: vi.fn(),
  onFocusPanelsChanged: vi.fn(),
  sendFocusLineAway: vi.fn(),
  focusPickTask: vi.fn(),
  decideAssistantChanges: vi.fn(),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});
// The sealed frame has its own test (ModFrame.test.tsx).
vi.mock("./mods/ModFrame", () => ({
  ModFrame: ({ modId, onFocus }: { modId: string; onFocus?: { line: string } }) => (
    <p>{`${modId} opened by ${onFocus?.line}`}</p>
  ),
}));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: vi.fn(async () => {}) }),
}));

import {
  FOCUS_PANELS,
  focusViewPrefsAreDefault,
  readFocusArrangement,
  readFocusHiddenPanels,
  resetFocusViewPrefs,
} from "../lib/focusPrefs";
import { ModRowsContext } from "../lib/modRows";
import { useTargetOpener } from "../lib/targets";
import { ThemeProvider } from "../theme";
import { FocusView } from "./FocusView";
import { mod } from "./mods/modFixtures";
import { PROMPT_GUARD_MS } from "./mods/ModPermissionPrompt";

const news: FocusModPanel = {
  mod_id: "acme.news",
  label: "Headlines",
  tab: "News",
  updated_at: "2026-12-01T09:30:00.000Z",
  lines: [
    {
      ...{ id: "a", text: "A <b>bold</b> headline", detail: "Example Times" },
      ...{ site: "example.com", from: null, until: null },
    },
    { id: "b", text: "One with no address", detail: null, site: null, from: null, until: null },
  ],
  opens_here: false,
};
const bins: FocusModPanel = {
  mod_id: "acme.bins",
  label: "Bin days",
  tab: null,
  updated_at: null,
  lines: [],
  opens_here: false,
};

const onOpenMod = vi.fn();
const heard = new Set<() => void>();
const changed = () => heard.forEach((h) => h());
const mount = async (more: Parameters<typeof mod>[0] = {}) => {
  const rows = [mod({ id: "acme.news", name: "Acme News", tier: "third", ...more })];
  render(
    <ThemeProvider>
      <ModRowsContext.Provider
        value={{ rows, loaded: true, problem: null, refresh: async () => {} }}
      >
        <FocusView onOpenProject={() => {}} onAsk={() => {}} onOpenMod={onOpenMod} zone="Etc/UTC" />
      </ModRowsContext.Provider>
    </ThemeProvider>,
  );
  await act(async () => {});
};
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-focus-panel]")].map(
    (el) => `${el.dataset.focusColumn}:${el.dataset.focusPanel}`,
  );
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const panel = () => within(screen.getByRole("region", { name: "Headlines" }));
const now = (panels: FocusModPanel[]) => {
  ipc.focusPanels.mockResolvedValue(panels);
  return act(async () => changed());
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  ipc.focusPanels.mockResolvedValue([news, bins]);
  ipc.focusStrip.mockResolvedValue(null);
  ipc.modsDisclaimerState.mockResolvedValue({ accepted: true, problem: null });
  ipc.onFocusPanelsChanged.mockImplementation(async (h: () => void) => {
    heard.add(h);
    return () => void heard.delete(h);
  });
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("mods' panels on Focus", () => {
  it("open the mod in place when it says so, behind the notice, and let it save before it goes", async () => {
    ipc.focusPanels.mockResolvedValue([{ ...news, opens_here: true }]);
    await mount();
    const press = (name: string) =>
      act(async () => fireEvent.click(panel().getByRole("button", { name })));
    expect(panel().queryByText(/opened by/)).toBeNull();
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    await press("One with no address");
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    expect(shown).toHaveBeenCalledWith({ block: "nearest" });
    expect(panel().getByText("acme.news opened by b")).toBeTruthy();
    expect(panel().queryByText("One with no address")).toBeNull();
    expect(onOpenMod).not.toHaveBeenCalled();
    await press("Close");
    expect(ipc.suspendModFrames).toHaveBeenCalledWith("hidden", "acme.news");
    expect(panel().getByText("One with no address")).toBeTruthy();
    // On a computer that hasn't accepted the notice about mods, it stands there and the mod doesn't run.
    ipc.modsDisclaimerState.mockResolvedValue({ accepted: false, problem: null });
    await press("One with no address");
    expect(panel().queryByText(/opened by/)).toBeNull();
    expect(panel().getByText("Before you use mods")).toBeTruthy();
  });

  it("don't open a mod in place that may not run now, and go to its tab, which says why", async () => {
    ipc.focusPanels.mockResolvedValue([{ ...news, opens_here: true }]);
    const { state } = mod({ id: "acme.news" });
    await mount({ state: { ...state, kind: "paused-by-you", running: false } });
    await act(async () =>
      fireEvent.click(panel().getByRole("button", { name: "One with no address" })),
    );
    expect(panel().queryByText(/opened by/)).toBeNull();
    expect(onOpenMod).toHaveBeenCalledWith("mod:acme.news");
  });

  it("draw a line only for the time it is for, without the mod or PM sending it again", async () => {
    vi.useFakeTimers({
      now: new Date("2026-12-01T09:59:30.000Z"),
      toFake: ["Date", "setInterval"],
    });
    const line = { id: "r", text: "Get ready for the review", detail: null, site: null };
    const from = "2026-12-01T10:00:00.000Z";
    const until = "2026-12-01T10:01:00.000Z";
    ipc.focusPanels.mockResolvedValue([{ ...news, lines: [{ ...line, from, until }] }]);
    await mount();
    expect(panel().getByText("Nothing here yet.")).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(panel().getByText("Get ready for the review")).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(panel().queryByText("Get ready for the review")).toBeNull();
  });

  it("come after PM's own on the left, and are told apart from them", async () => {
    await mount();
    expect(
      order()
        .filter((x) => x.startsWith("left:"))
        .slice(-2),
    ).toEqual(["left:mod:acme.news", "left:mod:acme.bins"]);
    // Text, not markup, and whose it is.
    expect(panel().getByText("A <b>bold</b> headline")).toBeTruthy();
    expect(panel().getByText(/^From/).textContent).toMatch(/Acme News.*01-12/);
    expect(
      within(screen.getByRole("region", { name: "Bin days" })).getByText("Nothing here yet."),
    ).toBeTruthy();
  });

  it("are hidden and moved from the Panels list like the others", async () => {
    await mount();
    const n = FOCUS_PANELS.length + 2;
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Panels\\s*${n}/${n}`) }));
    fireEvent.keyDown(box("Headlines"), { key: "ArrowRight", altKey: true });
    expect(readFocusArrangement("day")?.right).toContain("mod:acme.news");
    fireEvent.click(box("Headlines"));
    expect(readFocusHiddenPanels()).toEqual(new Set(["mod:acme.news"]));
    expect(screen.queryByRole("region", { name: "Headlines" })).toBeNull();
    // Paused, it is neither on the page nor in the list; back, it is as it was left.
    await now([bins]);
    expect(screen.queryByRole("checkbox", { name: "Headlines" })).toBeNull();
    await now([news, bins]);
    expect(box("Headlines").checked).toBe(false);
  });

  it("leave the page something to show when the last one goes", async () => {
    localStorage.setItem("pm.focus.hidden", JSON.stringify(FOCUS_PANELS.map((p) => p.id)));
    ipc.focusPanels.mockResolvedValue([news]);
    await mount();
    expect(order()).toEqual(["left:mod:acme.news"]);
    await now([]);
    expect(order()).toEqual(["right:projects"]);
    fireEvent.click(screen.getByRole("button", { name: /^Panels\s*1\// }));
    fireEvent.click(box("Upcoming"));
    expect(box("Projects").checked).toBe(true);
    expect(readFocusHiddenPanels().has("projects")).toBe(false);
  });

  it("open a line's address through PM, which may ask first", async () => {
    vi.useFakeTimers();
    await mount();
    const ask = { address: "https://example.com/a", summary: "Open this?\nhttps://example.com/a" };
    ipc.openFocusLine.mockResolvedValueOnce({ opened: false, ask });
    const line = panel().getByRole("button", { name: /headline/ });
    expect(line.title).toBe("Open on example.com");
    await act(async () => fireEvent.click(line));
    expect(ipc.openFocusLine).toHaveBeenLastCalledWith("acme.news", "a", null);
    const dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByText("https://example.com/a")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
    ipc.openFocusLine.mockResolvedValueOnce({ opened: true, ask: null });
    await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Accept" })));
    expect(ipc.openFocusLine).toHaveBeenLastCalledWith("acme.news", "a", ask.address);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("say so when an address didn't open", async () => {
    await mount();
    ipc.openFocusLine.mockRejectedValueOnce({ code: "changed", message: "Nothing to open." });
    await act(async () => fireEvent.click(panel().getByRole("button", { name: /headline/ })));
    expect(panel().getByText("Nothing to open.")).toBeTruthy();
  });

  it("open the mod's tab from a line with no address", async () => {
    await mount();
    fireEvent.click(panel().getByRole("button", { name: "One with no address" }));
    expect(onOpenMod).toHaveBeenCalledWith("mod:acme.news");
    expect(ipc.openFocusLine).not.toHaveBeenCalled();
  });
});

describe("the line of the day", () => {
  const quote: FocusStripLine = {
    from: { mod_id: "acme.news", label: "Quotes", tab: "News" },
    line: {
      id: "q",
      text: "A <i>plain</i> thought",
      detail: "Someone",
      site: null,
      from: null,
      until: null,
    },
    key: "k",
    pick: null,
  };
  const strip = () => screen.queryByRole("region", { name: "Line of the day" });
  const show = (line: FocusStripLine | null) => {
    ipc.focusStrip.mockResolvedValue(line);
    return act(async () => changed());
  };

  it("stands over the panels as plain text, says whose it is and opens the mod's tab", async () => {
    ipc.focusStrip.mockResolvedValue(quote);
    await mount();
    const bar = strip()!;
    expect(bar.textContent).toMatch(/^A <i>plain<\/i> thoughtSomeone.*From.*Acme News/);
    const first = document.querySelector("[data-focus-panel]")!;
    expect(bar.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: /thought/ }));
    expect(onOpenMod).toHaveBeenCalledWith("mod:acme.news");
    await show(null);
    expect(strip()).toBeNull();
  });

  it("asks first about another maker's address, like a line of a panel", async () => {
    ipc.focusStrip.mockResolvedValue({ ...quote, line: { ...quote.line, site: "example.com" } });
    ipc.openFocusLine.mockResolvedValue({
      opened: false,
      ask: { address: "https://example.com/", summary: "Open https://example.com/?" },
    });
    await mount();
    await act(async () => {
      fireEvent.click(within(strip()!).getByRole("button", { name: /thought/ }));
    });
    expect(ipc.openFocusLine).toHaveBeenCalledWith("acme.news", "q", null);
    expect(screen.getByText(/Open https:\/\/example\.com/)).toBeTruthy();
  });

  const picked: FocusStripLine = {
    from: null,
    line: {
      id: "k",
      text: "Try <b>this</b>",
      detail: "It says so.",
      site: "example.org",
      from: null,
      until: null,
    },
    key: "k",
    pick: {
      why: "",
      check: "By hand.",
      source: "A list.",
      place: "Ideas",
      document: "#pm-open/document/3",
      link: "https://example.org/a",
    },
  };
  const suggested: AssistantEntry = {
    id: 5,
    batch: 1,
    origin: { from: "pick", conversation: null, message: null },
    said: "The line of the day",
    small: false,
    state: "proposed",
    change: {
      kind: "add_task",
      title: "Try <b>this</b>",
      why: null,
      project: null,
      milestone_id: null,
      do_start: null,
      do_end: null,
      deadline: null,
    },
    about: "Try <b>this</b>",
    project: null,
    fields: [],
    becomes: null,
    reason: "",
    by_model: false,
    based_on: ["Ideas"],
    since: [],
    at: "2026-12-30T10:00:00.000Z",
    undone_at: null,
    carrier: null,
  };
  const press = (name: string) =>
    act(async () => fireEvent.click(within(strip()!).getByRole("button", { name })));

  it("can be PM's pick, which shows what its entry says of itself and opens its address", async () => {
    ipc.focusStrip.mockResolvedValue(picked);
    await mount();
    expect(strip()!.textContent).toMatch(
      /^Try <b>this<\/b>It says so\.Check: By hand\. · Source: A list\. · From Ideas/,
    );
    await press("Open");
    expect(ipc.openUrl).toHaveBeenCalledWith("https://example.org/a");
    expect(ipc.openFocusLine).not.toHaveBeenCalled();
  });

  it("opens the document where the entry has no address, and nothing where that is gone", async () => {
    const open = vi.fn();
    const Opener = () => (useTargetOpener(open), null);
    render(<Opener />);
    ipc.focusStrip.mockResolvedValue({ ...picked, pick: { ...picked.pick!, link: null } });
    await mount();
    await press("Open");
    expect(open).toHaveBeenCalledWith("#pm-open/document/3");
    await show({ ...picked, pick: { ...picked.pick!, link: null, document: null } });
    expect(within(strip()!).queryByRole("button", { name: "Open" })).toBeNull();
  });

  it("goes for a week or for good, with Undo even when nothing takes its place", async () => {
    ipc.focusStrip.mockResolvedValue(picked);
    ipc.sendFocusLineAway.mockResolvedValue(undefined);
    await mount();
    await press("Later");
    expect(ipc.sendFocusLineAway).toHaveBeenLastCalledWith("k", "later");
    await press("Don't show again");
    expect(ipc.sendFocusLineAway).toHaveBeenLastCalledWith("k", "for_good");
    await show(null);
    expect(strip()).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Undo: It won't be shown again." })),
    );
    expect(ipc.sendFocusLineAway).toHaveBeenLastCalledWith("k", "back");
  });

  it("says so when it couldn't be sent away", async () => {
    ipc.focusStrip.mockResolvedValue(quote);
    ipc.sendFocusLineAway.mockRejectedValue("The vault is locked.");
    await mount();
    await press("Later");
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  });

  it("becomes a task only after a yes", async () => {
    ipc.focusStrip.mockResolvedValue(picked);
    ipc.focusPickTask.mockResolvedValueOnce({ entries: [], dropped: 1, offer: false });
    await mount();
    await press("Make it a task");
    expect(screen.getByText("PM couldn't make a task of this.")).toBeTruthy();
    ipc.focusPickTask.mockResolvedValueOnce({ entries: [suggested], dropped: 0, offer: false });
    ipc.decideAssistantChanges.mockResolvedValue([{ result: "done", id: 5 }]);
    await press("Make it a task");
    expect(ipc.decideAssistantChanges).not.toHaveBeenCalled();
    await press("Yes");
    expect(ipc.decideAssistantChanges).toHaveBeenCalledWith([5], true, false);
  });

  it("is switched off in the Panels list, which names it only while there is one", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /^Panels/ }));
    expect(screen.queryByRole("checkbox", { name: "Line of the day" })).toBeNull();
    await show(quote);
    fireEvent.click(box("Line of the day"));
    expect(strip()).toBeNull();
    expect(focusViewPrefsAreDefault()).toBe(false);
    act(resetFocusViewPrefs);
    expect(strip()).toBeTruthy();
    expect(focusViewPrefsAreDefault()).toBe(true);
  });

  it("asks again when tomorrow comes in the person's zone", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-30T23:58:30Z") });
    await mount();
    const asked = ipc.focusStrip.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(ipc.focusStrip.mock.calls.length).toBe(asked);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(ipc.focusStrip.mock.calls.length).toBe(asked + 1);
  });
});
