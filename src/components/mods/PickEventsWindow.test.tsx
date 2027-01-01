// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own list of repeating events (#1405): what is handed over is what was ticked, to the frame that asked,
// and only when the button is pressed.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RepeatingEvent } from "../../lib/modsTypes";
import { Modal } from "../ui";
import { ModPageHooksContext, PICK_MAX, type ModPageHooks, type ModSource } from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";
import { repeatWords } from "./PickEventsWindow";

const calendarOverview = vi.fn();
const modRepeatingEvents = vi.fn();
const modHandEvents = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  calendarOverview: () => calendarOverview(),
  modRepeatingEvents: (calendar: string) => modRepeatingEvents(calendar),
  modHandEvents: (...args: unknown[]) => modHandEvents(...args),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));

const FINANCES: ModSource = { modId: "atlas.finances", name: "Finances", tier: "first" };
const event = (id: string, title: string, over: Partial<RepeatingEvent> = {}): RepeatingEvent => ({
  id,
  title,
  next: "2027-05-09",
  repeat: { every: 1, unit: "month" },
  ...over,
});
const calendar = (id: string, source: string, selected = true) => ({
  id,
  source_id: source,
  name: `Calendar ${id}`,
  selected,
});

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  // A date in the current year is written without the year.
  vi.setSystemTime(new Date("2026-06-15T12:00:00"));
  calendarOverview.mockReset().mockResolvedValue({
    accounts: [
      { id: "s1", label: "Home" },
      { id: "s2", label: "Work" },
    ],
    calendars: [calendar("bills", "s1"), calendar("team", "s2"), calendar("off", "s2", false)],
  });
  modRepeatingEvents
    .mockReset()
    .mockResolvedValue([
      event("film", "Film box", { repeat: { every: 1, unit: "year" } }),
      event("gym", "Gym"),
      event("odd", "Odd one", { repeat: null }),
    ]);
  modHandEvents.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function ask(session = "session-1") {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.pickCalendarEvents!(FINANCES, session)));
  return opened;
}
const choose = (id: string) =>
  act(
    async () => void fireEvent.change(screen.getByLabelText("Calendar"), { target: { value: id } }),
  );
const tick = (title: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name: title }));
const wait = () => act(async () => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Hand over/ });
const press = () => act(async () => button().click());
const list = () => screen.queryByRole("dialog", { name: "Choose repeating events" });

describe("PM's list of repeating events", () => {
  it("hands over the ticked ones to the frame that asked, and closes", async () => {
    expect(await ask()).toBe(true);
    // Nothing is read before the person has picked a calendar.
    expect(modRepeatingEvents).not.toHaveBeenCalled();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Choose a calendar",
      "Calendar bills",
      "Calendar team",
    ]);
    await choose("bills");
    expect(modRepeatingEvents.mock.calls).toEqual([["bills"]]);
    expect(screen.getByText("every year, next on 09-05-2027")).toBeTruthy();
    tick(/^Film box/);
    tick(/^Gym/);
    tick(/^Gym/);
    tick(/^Odd one/);
    await wait();
    expect(button().textContent).toBe("Hand over 2");
    await press();
    expect(modHandEvents.mock.calls).toEqual([["session-1", "bills", ["film", "odd"]]]);
    expect(list()).toBeNull();
  });

  it("waits before its button works, and with nothing ticked it doesn't", async () => {
    await ask();
    await choose("bills");
    tick(/^Gym/);
    expect(button().disabled).toBe(true);
    await wait();
    expect(button().disabled).toBe(false);
    tick(/^Gym/);
    expect(button().disabled).toBe(true);
  });

  it("forgets the ticks of another calendar", async () => {
    await ask();
    await choose("bills");
    tick(/^Gym/);
    await choose("team");
    await wait();
    expect(button().disabled).toBe(true);
    tick(/^Film box/);
    await press();
    expect(modHandEvents.mock.calls).toEqual([["session-1", "team", ["film"]]]);
  });

  it("tells the mod nothing when it is closed", async () => {
    await ask();
    await choose("bills");
    tick(/^Gym/);
    await act(async () => screen.getByRole("button", { name: "Cancel" }).click());
    expect(list()).toBeNull();
    expect(modHandEvents).not.toHaveBeenCalled();
    expect(await ask()).toBe(true);
  });

  it("is for one frame at a time, and not beside another of PM's dialogs", async () => {
    const other = render(
      <Modal open onClose={vi.fn()} label="Settings">
        <p>Settings</p>
      </Modal>,
    );
    expect(await ask()).toBe(false);
    other.unmount();
    expect(await ask("session-1")).toBe(true);
    expect(await ask("session-1")).toBe(true);
    expect(await ask("session-2")).toBe(false);
  });

  it("says when the mod isn't there any more, and stays", async () => {
    modHandEvents.mockResolvedValue(false);
    await ask();
    await choose("bills");
    tick(/^Gym/);
    await wait();
    await press();
    expect(screen.getByText(/^Finances isn't open any more/)).toBeTruthy();
    expect(button().disabled).toBe(false);
  });

  it("opens on the only calendar there is, and says when nothing repeats or none is connected", async () => {
    modRepeatingEvents.mockResolvedValue([]);
    calendarOverview.mockResolvedValue({
      accounts: [{ id: "s1", label: "Home" }],
      calendars: [calendar("bills", "s1")],
    });
    await ask();
    expect(modRepeatingEvents.mock.calls).toEqual([["bills"]]);
    expect(screen.getByText("Nothing in this calendar repeats.")).toBeTruthy();
    await act(async () => screen.getByRole("button", { name: "Cancel" }).click());
    calendarOverview.mockResolvedValue({ accounts: [], calendars: [] });
    await ask();
    expect(screen.getByText(/^PM has no calendars yet/)).toBeTruthy();
  });

  it("can be searched when it is long, and takes only so many", async () => {
    modRepeatingEvents.mockResolvedValue(
      Array.from({ length: PICK_MAX + 1 }, (_, i) => event(`e${i}`, `Bill ${i}`)),
    );
    await ask();
    await choose("bills");
    fireEvent.change(screen.getByLabelText("Search the repeating events"), {
      target: { value: " bill 200" },
    });
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Search the repeating events"), {
      target: { value: "" },
    });
    await wait();
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    expect(button().disabled).toBe(true);
    expect(screen.getByText(/more than 200 in one go/)).toBeTruthy();
  });

  it("says how often in words", () => {
    expect(repeatWords({ every: 1, unit: "week" })).toBe("every week");
    expect(repeatWords({ every: 3, unit: "month" })).toBe("every 3 months");
    expect(repeatWords(null)).toBe("repeats, PM can't tell how often");
  });
});
