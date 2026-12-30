// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's window for a mod's list in Google Calendar (#1405): nothing is written before the person has seen it
// and pressed the button, exactly what was shown is what may be written, and turning it off asks what becomes
// of the events. And the main window's part, which keeps a sync going.

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ModCalendarSyncView } from "../../lib/modsTypes";
import { ModPageHooksContext, type ModPageHooks, type ModSource } from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";
import {
  DUE_AFTER_MS,
  FIRST_LOOK_MS,
  LOOK_EVERY_MS,
  useModCalendarSyncRuns,
} from "./useModCalendarSync";

const ipc = vi.hoisted(() => ({
  modCalendarSyncView: vi.fn(),
  turnOnModCalendarSync: vi.fn(),
  runModCalendarSync: vi.fn(),
  turnOffModCalendarSync: vi.fn(),
  checkGoogleCalendars: vi.fn(),
}));
const heard = vi.hoisted(() => ({ due: () => {}, synced: () => {} }));
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  ...ipc,
  onModCalendarSyncDue: async (handler: () => void) => {
    heard.due = handler;
    return () => {
      heard.due = () => {};
    };
  },
  onCalendarSynced: async (handler: () => void) => {
    heard.synced = handler;
    return () => {
      heard.synced = () => {};
    };
  },
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));

const FINANCES: ModSource = { modId: "atlas.finances", name: "Finances", tier: "first" };
const item = (key: string, title: string, own: string | null = null) => ({
  key,
  title,
  start: "2027-01-15",
  repeat: { every: 1, unit: "month" as const },
  text: `[Finances, kept up to date by PM]\nAmount: 10.99 GBP\n[end of the part PM writes]`,
  own,
});
const view = (over: Partial<ModCalendarSyncView> = {}): ModCalendarSyncView => ({
  on: null,
  leaving: false,
  calendars: [
    { id: "bills", name: "Bills", account: "me@example.com", blocked: null },
    { id: "team", name: "Team", account: "work@example.com", blocked: "Editing isn't on." },
    { id: "home", name: "Home", account: "me@example.com", blocked: null },
  ],
  items: [item("a", "Example Music"), item("b", "Example Gym", "Gym (card)")],
  digest: "d1",
  events: 0,
  changed: 0,
  asks: 0,
  problem: null,
  last: null,
  ...over,
});
const running = (over: Partial<ModCalendarSyncView> = {}) =>
  view({ on: "bills", events: 2, last: "2026-12-30T01:00:00Z", ...over });

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  ipc.modCalendarSyncView.mockReset().mockResolvedValue(view());
  ipc.turnOnModCalendarSync.mockReset().mockResolvedValue(true);
  ipc.runModCalendarSync.mockReset().mockResolvedValue(false);
  ipc.turnOffModCalendarSync.mockReset().mockResolvedValue(true);
  ipc.checkGoogleCalendars.mockReset().mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(shown: ModCalendarSyncView = view()) {
  ipc.modCalendarSyncView.mockResolvedValue(shown);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.openCalendarSync!(FINANCES)));
  return opened;
}
const choose = (id: string) =>
  act(
    async () => void fireEvent.change(screen.getByLabelText("Calendar"), { target: { value: id } }),
  );
const wait = (ms = PROMPT_GUARD_MS) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));

describe("turning it on", () => {
  it("shows every event as it will be written, and writes what was shown on the button alone", async () => {
    expect(await open()).toBe(true);
    const list = screen.getByRole("list", { name: "What PM will write" });
    expect(list.textContent).toContain("Example Music");
    expect(list.textContent).toContain("Amount: 10.99 GBP");
    expect(button("Write 2 events").disabled).toBe(true);
    await choose("bills");
    expect(ipc.modCalendarSyncView).toHaveBeenLastCalledWith("atlas.finances", "bills");
    // A mod can't have the person press it by opening the window under their hand.
    expect(button("Write 2 events").disabled).toBe(true);
    await wait();
    expect(ipc.turnOnModCalendarSync).not.toHaveBeenCalled();
    ipc.modCalendarSyncView.mockResolvedValue(running());
    await press("Write 2 events");
    expect(ipc.turnOnModCalendarSync).toHaveBeenCalledWith("atlas.finances", "bills", "d1", ["b"]);
    expect(ipc.checkGoogleCalendars).toHaveBeenCalled();
    expect(screen.getByText(/PM keeps 2 events in/).textContent).toContain("Bills");
  });

  it("leaves the person's own event alone when they take the tick away", async () => {
    await open();
    await choose("bills");
    await wait();
    await act(async () => void fireEvent.click(screen.getByRole("checkbox")));
    await press("Write 2 events");
    expect(ipc.turnOnModCalendarSync.mock.calls[0][3]).toEqual([]);
  });

  it("writes nothing when the list changed meanwhile, and says so", async () => {
    await open();
    await choose("bills");
    await wait();
    ipc.turnOnModCalendarSync.mockResolvedValue(false);
    ipc.modCalendarSyncView.mockResolvedValue(view({ digest: "d2" }));
    await press("Write 2 events");
    expect(screen.getByText(/The list changed while this was open/)).toBeTruthy();
    await wait();
    ipc.turnOnModCalendarSync.mockResolvedValue(true);
    await press("Write 2 events");
    expect(ipc.turnOnModCalendarSync.mock.calls[1][2]).toBe("d2");
  });

  it("says why a calendar can't be written, and an empty list writes nothing", async () => {
    await open();
    await choose("team");
    await wait();
    expect(screen.getByText("Editing isn't on.")).toBeTruthy();
    expect(button("Write 2 events").disabled).toBe(true);
    cleanup();
    await open(view({ items: [], calendars: [view().calendars[0]] }));
    await wait();
    // The only one there is, is chosen already.
    expect(screen.getByLabelText<HTMLSelectElement>("Calendar").value).toBe("bills");
    expect(button("Write 0 events").disabled).toBe(true);
    cleanup();
    await open(view({ calendars: [] }));
    expect(screen.getByText(/PM has no Google calendar yet/)).toBeTruthy();
  });
});

describe("while it is on", () => {
  it("syncs when asked, and lets many deletes go only on a yes", async () => {
    await open(running({ asks: 7, changed: 1, problem: "Google is busy." }));
    expect(screen.getByText("Google is busy.")).toBeTruthy();
    expect(screen.getByText(/1 event changed in Google Calendar/)).toBeTruthy();
    await press("Sync now");
    expect(ipc.runModCalendarSync).toHaveBeenLastCalledWith("atlas.finances", false);
    await press("Delete 7 events");
    expect(ipc.runModCalendarSync).toHaveBeenLastCalledWith("atlas.finances", true);
  });

  it("asks what becomes of the events before it is turned off", async () => {
    for (const [name, remove] of [
      ["Leave them there", false],
      ["Remove PM's events", true],
    ] as const) {
      await open(running());
      await press("Turn off");
      expect(ipc.turnOffModCalendarSync).not.toHaveBeenCalled();
      ipc.modCalendarSyncView.mockResolvedValue(view());
      await press(name);
      expect(ipc.turnOffModCalendarSync).toHaveBeenCalledWith("atlas.finances", remove);
      expect(button(/^Write/)).toBeTruthy();
      ipc.turnOffModCalendarSync.mockClear();
      cleanup();
    }
  });

  it("says when some are still there, with the way to try again", async () => {
    await open(running());
    await press("Turn off");
    ipc.turnOffModCalendarSync.mockResolvedValue(false);
    ipc.modCalendarSyncView.mockResolvedValue(running({ leaving: true, events: 1 }));
    await press("Remove PM's events");
    expect(screen.getByText(/1 event still to go/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave them there" })).toBeNull();
    expect(button("Remove PM's events").disabled).toBe(false);
  });

  it("shows what went wrong and stays open", async () => {
    await open(running());
    ipc.runModCalendarSync.mockRejectedValue("The vault is locked.");
    await press("Sync now");
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
    expect(button("Sync now").disabled).toBe(false);
  });
});

it("one window at a time, and only for the mod it opened for", async () => {
  await open();
  expect(hooks.openCalendarSync!(FINANCES)).toBe(true);
  expect(hooks.openCalendarSync!({ ...FINANCES, modId: "acme.other" })).toBe(false);
  expect(hooks.pickCalendarEvents!(FINANCES, "s")).toBe(false);
});

describe("the main window's part", () => {
  const start = async () => {
    const hook = renderHook(({ on }) => useModCalendarSyncRuns(on), { initialProps: { on: true } });
    await wait(0);
    return hook;
  };

  it("sends a changed list soon after, once for several changes", async () => {
    await start();
    heard.due();
    heard.due();
    await wait(DUE_AFTER_MS - 1);
    expect(ipc.runModCalendarSync).not.toHaveBeenCalled();
    ipc.runModCalendarSync.mockResolvedValue(true);
    await wait(1);
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(1);
    expect(ipc.runModCalendarSync).toHaveBeenCalledWith(null, false);
    // Written events come back the way every event does.
    expect(ipc.checkGoogleCalendars).toHaveBeenCalledTimes(1);
  });

  it("looks after the start, and after the calendars were read but not each time", async () => {
    await start();
    await wait(FIRST_LOOK_MS);
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(1);
    expect(ipc.checkGoogleCalendars).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) {
      heard.synced();
      await wait(30_000);
    }
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(1);
    await wait(LOOK_EVERY_MS);
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(2);
  });

  it("does nothing once it is off, and outlives a failure", async () => {
    const hook = await start();
    ipc.runModCalendarSync.mockRejectedValue("offline");
    heard.due();
    await wait(DUE_AFTER_MS);
    heard.due();
    await wait(DUE_AFTER_MS);
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(2);
    hook.rerender({ on: false });
    heard.due();
    await wait(LOOK_EVERY_MS);
    expect(ipc.runModCalendarSync).toHaveBeenCalledTimes(2);
  });
});
