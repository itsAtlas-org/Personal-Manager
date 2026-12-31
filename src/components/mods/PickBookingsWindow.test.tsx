// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own list of flights, trains and stays: what is handed over is what was ticked, to the frame that asked,
// and only when the button is pressed.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BRITISH, setRegionLocale } from "../../kit/lib/region";
import type { ModBooking } from "../../lib/modsTypes";
import {
  BOOKINGS_MAX,
  ModPageHooksContext,
  type ModPageHooks,
  type ModSource,
} from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";

const modBookings = vi.fn();
const modHandBookings = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  calendarOverview: async () => ({ accounts: [], calendars: [] }),
  modBookings: () => modBookings(),
  modHandBookings: (...args: unknown[]) => modHandBookings(...args),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));

const TRAVEL: ModSource = { modId: "atlas.travel", name: "Travel", tier: "first" };
const booking = (id: string, title: string, over: Partial<ModBooking> = {}): ModBooking => ({
  id,
  kind: "flight",
  title,
  place: "London LHR",
  from: { day: "2026-07-01", time: "09:00" },
  to: { day: "2026-07-01", time: "14:40" },
  gmail: true,
  calendar: "Mine",
  ...over,
});

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  setRegionLocale(BRITISH);
  vi.useFakeTimers({ now: new Date("2026-07-10T12:00:00") });
  modBookings.mockReset().mockResolvedValue([
    booking("rome", "Flight to Rome", {
      from: { day: "2026-09-01", time: null },
      to: { day: "2026-09-01", time: null },
      place: null,
      gmail: false,
    }),
    booking("mill", "Stay at The Old Mill", {
      kind: "stay",
      from: { day: "2026-07-08", time: null },
      to: { day: "2026-07-12", time: null },
      place: "1 Mill Lane, Leeds",
    }),
    booking("athens", "Flight to Athens (XY 304)"),
  ]);
  modHandBookings.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setRegionLocale(null);
});

async function ask(session = "session-1") {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.pickBookings!(TRAVEL, session)));
  return opened;
}
const tick = (title: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name: title }));
const wait = () => act(async () => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Hand over/ });
const press = (one: HTMLElement) => act(async () => one.click());
const list = () => screen.queryByRole("dialog", { name: "Choose flights, trains and stays" });
const titles = (group: string) =>
  within(screen.getByRole("region", { name: group }))
    .getAllByRole("checkbox")
    .map((box) => box.closest("label")?.textContent);

describe("PM's list of flights, trains and stays", () => {
  it("hands over the ticked ones to the frame that asked, and closes", async () => {
    expect(await ask()).toBe(true);
    // The next one first. A stay goes on until its last day.
    expect(titles("Coming up")).toEqual([
      "Stay at The Old MillStay · 08-07 to 12-07 · 1 Mill Lane, Leeds · Mine, from Gmail",
      "Flight to RomeFlight · 01-09 · Mine",
    ]);
    expect(titles("Earlier")).toEqual([
      "Flight to Athens (XY 304)Flight · 01-07 at 09:00 · London LHR · Mine, from Gmail",
    ]);
    tick(/^Flight to Athens/);
    tick(/^Flight to Rome/);
    tick(/^Flight to Rome/);
    tick(/^Stay/);
    expect(button().disabled).toBe(true);
    await wait();
    expect(button().textContent).toBe("Hand over 2");
    await press(button());
    expect(modHandBookings.mock.calls).toEqual([["session-1", ["athens", "mill"]]]);
    expect(list()).toBeNull();
  });

  it("ticks all that is on show", async () => {
    modBookings.mockResolvedValue(
      Array.from({ length: BOOKINGS_MAX + 1 }, (_, i) =>
        booking(`b${i}`, `Flight ${i}`, { place: i < 3 ? "Oslo OSL" : null }),
      ),
    );
    await ask();
    await wait();
    const look = (words: string) =>
      fireEvent.change(screen.getByLabelText("Search by title, place or year"), {
        target: { value: words },
      });
    look(" oslo");
    await press(screen.getByRole("button", { name: "Tick all 3" }));
    expect(button().textContent).toBe("Hand over 3");
    await press(screen.getByRole("button", { name: "Untick all of these" }));
    expect(button().disabled).toBe(true);
    look("2026");
    await press(screen.getByRole("button", { name: "Tick all 301" }));
    expect(button().disabled).toBe(true);
    expect(screen.getByText(/more than 300 in one go/)).toBeTruthy();
    look("nowhere");
    expect(screen.getByText("None of them has those words.")).toBeTruthy();
  });

  it("tells the mod nothing when it is closed", async () => {
    await ask();
    tick(/^Stay/);
    await press(screen.getByRole("button", { name: "Cancel" }));
    expect(list()).toBeNull();
    expect(modHandBookings).not.toHaveBeenCalled();
    expect(await ask()).toBe(true);
  });

  it("is for one frame at a time, and not beside the other list", async () => {
    expect(await ask("session-1")).toBe(true);
    expect(await ask("session-1")).toBe(true);
    expect(await ask("session-2")).toBe(false);
    expect(hooks.pickCalendarEvents!(TRAVEL, "session-1")).toBe(false);
  });

  it("says when the mod isn't there any more, when nothing is found and when it fails", async () => {
    modHandBookings.mockResolvedValue(false);
    await ask();
    tick(/^Stay/);
    await wait();
    await press(button());
    expect(screen.getByText(/^Travel isn't open any more/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Cancel" }));
    modBookings.mockResolvedValue([]);
    await ask();
    expect(screen.getByText(/^PM found none/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Cancel" }));
    modBookings.mockRejectedValue("The vault is locked.");
    await ask();
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
  });
});
