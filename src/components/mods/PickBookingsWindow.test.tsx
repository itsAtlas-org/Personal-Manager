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
import { __resetStoredPrefs, hydrateStoredPrefs } from "../../lib/storedPrefs";
import type { BookingHad, MailBooking, MailBookingsLook, ModBooking } from "../../lib/modsTypes";
import {
  BOOKINGS_MAX,
  ModPageHooksContext,
  readBookingsHad,
  type ModPageHooks,
  type ModSource,
} from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";
import { LOOKS_A_PRESS } from "./useMailBookings";

const modBookings = vi.fn();
const modHandBookings = vi.fn();
const mailLookForBookings = vi.fn();
const mailHandBookings = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  calendarOverview: async () => ({ accounts: [], calendars: [] }),
  getPref: async () => null,
  setPref: async () => undefined,
  modBookings: () => modBookings(),
  modHandBookings: (...args: unknown[]) => modHandBookings(...args),
  mailLookForBookings: (...args: unknown[]) => mailLookForBookings(...args),
  mailHandBookings: (...args: unknown[]) => mailHandBookings(...args),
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

const mailed = (id: string, title: string, over: Partial<MailBooking> = {}): MailBooking => ({
  id,
  kind: "flight",
  title,
  place: null,
  from: { day: "2026-07-01", time: "09:00" },
  to: { day: "2026-07-01", time: "14:40" },
  number: "XY 304",
  account: "sam@example.org",
  ...over,
});
const look = (over: Partial<MailBookingsLook> = {}): MailBookingsLook => ({
  ...{ found: [], looked: 0, of: 0, stopped: [], has_mail: true },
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
  mailLookForBookings.mockReset().mockResolvedValue(look());
  mailHandBookings.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  __resetStoredPrefs();
  vi.useRealTimers();
  setRegionLocale(null);
});

async function ask(session = "session-1", have: readonly BookingHad[] = []) {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.pickBookings!(TRAVEL, session, have)));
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
    expect(modHandBookings.mock.calls).toEqual([["session-1", ["mill", "athens"]]]);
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
    const search = (words: string) =>
      fireEvent.change(screen.getByLabelText("Search by title, place or year"), {
        target: { value: words },
      });
    search(" oslo");
    await press(screen.getByRole("button", { name: "Tick all 3" }));
    expect(button().textContent).toBe("Hand over 3");
    await press(screen.getByRole("button", { name: "Untick all of these" }));
    expect(button().disabled).toBe(true);
    search("2026");
    await press(screen.getByRole("button", { name: "Tick all 301" }));
    expect(button().disabled).toBe(true);
    expect(screen.getByText(/more than 300 in one go/)).toBeTruthy();
    search("nowhere");
    expect(screen.getByText("None of them has those words.")).toBeTruthy();
  });

  it("puts what the mod has already apart, folded and unticked", async () => {
    const had = (over: Partial<BookingHad>): BookingHad => ({
      ...{ kind: "flight", from: "2026-07-01", to: "2026-07-01", time: null, number: null },
      ...{ start: [], end: [] },
      ...over,
    });
    await ask("session-1", [
      had({ number: "XY304" }),
      had({ kind: "stay", from: "2026-07-08", to: "2026-07-10", end: ["Leeds"] }),
    ]);
    await wait();
    expect(titles("Coming up")).toEqual(["Flight to RomeFlight · 01-09 · Mine"]);
    expect(screen.queryByRole("region", { name: "Earlier" })).toBeNull();
    const fold = screen.getByRole("button", { name: /^In Travel already/ });
    expect(fold.textContent).toMatch(/2$/);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    // One of them can still be had again.
    await press(fold);
    tick(/^Flight to Athens/);
    await press(button());
    expect(modHandBookings.mock.calls).toEqual([["session-1", ["athens"]]]);
  });

  it("says when the mod has all of them", async () => {
    modBookings.mockResolvedValue([booking("athens", "Flight to Athens (XY 304)")]);
    await ask("session-1", [
      {
        ...{ kind: "flight", from: "2026-07-01", to: "2026-07-01", time: "09:00", number: null },
        ...{ start: [], end: [] },
      },
    ]);
    expect(screen.getByText("Everything here is in Travel already.")).toBeTruthy();
  });

  it("ticks a row of them with Shift and a click", async () => {
    modBookings.mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => booking(`b${i}`, `Flight ${i}`)),
    );
    await ask();
    await wait();
    expect(screen.getByText(/hold Shift and click another/)).toBeTruthy();
    tick(/^Flight 2/);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Flight 6/ }), { shiftKey: true });
    expect(button().textContent).toBe("Hand over 5");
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

describe("the person's mail", () => {
  const mail = () => within(screen.getByRole("region", { name: "Your mail" }));
  const pressMail = (name: string) => press(mail().getByRole("button", { name }));
  const ATHENS = mailed("4.0", "Flight XY 304 from London (LHR) to Athens (ATH)");
  const LEEDS = mailed("5.0", "The Olive Yard", {
    ...{ kind: "stay", number: null, place: "Athens" },
    from: { day: "2026-07-01", time: null },
    to: { day: "2026-07-05", time: null },
  });

  it("is looked into on their press alone, some mails at a time", async () => {
    await ask();
    await wait();
    expect(mailLookForBookings).not.toHaveBeenCalled();
    let answer: (now: MailBookingsLook) => void = () => undefined;
    mailLookForBookings
      .mockResolvedValueOnce(look({ found: [ATHENS], looked: 15, of: 20 }))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await pressMail("Look in your mail too");
    expect(mail().getByRole("status").textContent).toBe(
      "Looked into 15 of the 20 mails that look like one, 1 booking found…",
    );
    await act(async () => answer(look({ found: [ATHENS, LEEDS], looked: 20, of: 20 })));
    expect(mail().getByRole("status").textContent).toBe(
      "2 bookings found in the 20 mails that look like one.",
    );
    expect(mailLookForBookings).toHaveBeenCalledTimes(2);
    expect(mail().queryByRole("button")).toBeNull();
    // The flight that the calendar has too is there once, as the mail has it.
    expect(titles("Earlier")).toEqual([
      `${ATHENS.title}Flight · 01-07 at 09:00 · Mail to sam@example.org`,
      "The Olive YardStay · 01-07 to 05-07 · Athens · Mail to sam@example.org",
    ]);
    tick(/^Flight XY 304/);
    tick(/^Flight to Rome/);
    await press(button());
    expect(mailHandBookings.mock.calls).toEqual([["session-1", ["rome"], ["4.0"]]]);
    expect(modHandBookings).not.toHaveBeenCalled();
    expect(list()).toBeNull();
  });

  it("is looked into each time the list opens once they tick that, and no more once they don't", async () => {
    await hydrateStoredPrefs();
    mailLookForBookings.mockResolvedValue(look({ found: [ATHENS], looked: 1, of: 1 }));
    const always = () =>
      mail().getByRole<HTMLInputElement>("checkbox", { name: /^Look in my mail each time/ });
    const close = () => press(screen.getByRole("button", { name: "Cancel" }));
    await ask();
    expect(always().checked).toBe(false);
    await press(always());
    expect(mailLookForBookings).toHaveBeenCalledTimes(1);
    await close();
    await ask();
    expect(always().checked).toBe(true);
    expect(mailLookForBookings).toHaveBeenCalledTimes(2);
    expect(titles("Earlier")).toHaveLength(1);
    await press(always());
    await close();
    await ask();
    expect(mailLookForBookings).toHaveBeenCalledTimes(2);
  });

  it("a tick on the calendar's stays when the mail has it as well", async () => {
    await ask();
    await wait();
    tick(/^Flight to Athens/);
    mailLookForBookings.mockResolvedValue(look({ found: [ATHENS], looked: 1, of: 1 }));
    await pressMail("Look in your mail too");
    expect(button().textContent).toBe("Hand over 1");
    tick(/^Flight XY 304/);
    expect(button().disabled).toBe(true);
  });

  it("goes on after an account that didn't answer, and says which", async () => {
    const silent = { source: "gmail:a", account: "sam@example.org", why: "No answer." };
    mailLookForBookings
      .mockResolvedValueOnce(look({ looked: 0, of: 9, stopped: [silent] }))
      .mockResolvedValueOnce(look({ looked: 4, of: 4 }));
    await ask();
    await pressMail("Look in your mail too");
    expect(mailLookForBookings.mock.calls).toEqual([[[]], [["gmail:a"]]]);
    expect(mail().getByText("sam@example.org: No answer.")).toBeTruthy();
    mailLookForBookings.mockResolvedValue(look({ looked: 9, of: 9 }));
    await pressMail("Try again");
    expect(mailLookForBookings.mock.calls[2]).toEqual([[]]);
    expect(mail().queryByText("sam@example.org: No answer.")).toBeNull();
  });

  it("waits to be asked again after many, and ends when it is stopped or closed", async () => {
    let looked = 0;
    mailLookForBookings.mockImplementation(async () => look({ looked: (looked += 15), of: 9000 }));
    await ask();
    await pressMail("Look in your mail too");
    expect(mailLookForBookings).toHaveBeenCalledTimes(1 + LOOKS_A_PRESS / 15);
    mailLookForBookings.mockReturnValue(new Promise(() => undefined));
    await pressMail("Look further back");
    await pressMail("Stop");
    expect(mail().getByRole("button", { name: "Look further back" })).toBeTruthy();
    const calls = mailLookForBookings.mock.calls.length;
    let answer: (now: MailBookingsLook) => void = () => undefined;
    mailLookForBookings.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await pressMail("Look further back");
    await press(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => answer(look({ looked: 300, of: 9000 })));
    expect(mailLookForBookings).toHaveBeenCalledTimes(calls + 1);
  });

  it("says when there is no mail, none that fits, or it can't be read", async () => {
    await ask();
    mailLookForBookings.mockRejectedValueOnce("Mail in a shared vault is only for its owner.");
    await pressMail("Look in your mail too");
    expect(mail().getByText("Mail in a shared vault is only for its owner.")).toBeTruthy();
    mailLookForBookings.mockResolvedValueOnce(look());
    await pressMail("Try again");
    expect(mail().getByRole("status").textContent).toBe(
      "PM found no mail that looks like a booking.",
    );
    await press(screen.getByRole("button", { name: "Cancel" }));
    await ask();
    mailLookForBookings.mockResolvedValueOnce(look({ has_mail: false }));
    await pressMail("Look in your mail too");
    expect(mail().getByRole("status").textContent).toMatch(/^No mail is connected/);
  });
});

it("reads what a mod has as untrusted", () => {
  const good = {
    ...{ kind: "train", from: "2026-07-01", to: "2026-07-01", time: null, number: "9014" },
    ...{ start: ["Leeds"], end: ["York"] },
  };
  expect(readBookingsHad({ have: [good] })).toEqual([good]);
  for (const bad of [undefined, { have: {} }, { have: [{ ...good, kind: "boat" }] }]) {
    expect(() => readBookingsHad(bad)).toThrow("not what a mod has");
  }
  expect(() => readBookingsHad({ have: [{ ...good, end: [3] }] })).toThrow();
});
