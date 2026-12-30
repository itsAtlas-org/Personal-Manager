// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page a person sees, over the real store and a fake PM: adding, changing, stopping and deleting a
// subscription, what the form refuses, and what is said when nothing can be read.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../frame/App";
import { connectPm } from "../lib/pm";
import { createMoneyStore } from "../money/store";
import type { MoneyStore, Subscription } from "../money/types";
import { readPicked } from "../money/waiting";
import { memoryPm, sub, type MemoryPm } from "../testing";

const TODAY = "2026-12-20";
let pm: MemoryPm;
let store: MoneyStore;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 20, 12) });
});
afterEach(() => {
  store.close();
  cleanup();
  connectPm(null);
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await pm.quiet();
    await store.idle();
  });

async function show(items: readonly Subscription[] | null = null, raw?: unknown) {
  const seed = raw ?? (items && { v: 1, items });
  pm = await memoryPm({ seed: seed ? { subscriptions: seed } : {} });
  let ids = 0;
  store = createMoneyStore({
    today: () => TODAY,
    newId: () => `new${(ids += 1)}`,
    setTimer: () => 0,
    clearTimer: () => {},
  });
  render(<App theme={{ get: async () => null, set: async () => {} }} store={store} />);
  void store.start();
  await settle();
}

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const type = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const rows = (section: string) =>
  within(screen.getByRole("region", { name: section }))
    .getAllByRole("listitem")
    .map((row) => row.textContent ?? "");
const keptItems = () =>
  (pm.storage.get("subscriptions")?.value as { items: Subscription[] } | undefined)?.items;

describe("the page", () => {
  it("goes from nothing to a subscription with its total and dates", async () => {
    await show();
    expect(screen.getByRole("heading", { name: "No subscriptions yet" })).toBeTruthy();
    await press("Add a subscription");
    type("Name", "Example Gym");
    type("Amount", "24,50");
    type("Next charge", "02-01-2027");
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "EUR" } });
    type("Days ahead you have to cancel (optional)", "14");
    type("Note (optional)", "Student price");
    await press("Add");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(keptItems()).toEqual([
      sub({
        id: "new1",
        name: "Example Gym",
        amount: 2450,
        currency: "EUR",
        from: "2027-01-02",
        cancelDays: 14,
        note: "Student price",
      }),
    ]);
    const [row] = rows("Coming up");
    expect(row).toContain("02-01-2027, in 13 days");
    // 14 days before the 2nd of January is past, so it is February's.
    expect(row).toContain("Last day to cancel: 19-01-2027, in 30 days");
    expect(row).toContain("Every month");
    expect(row).toContain("Student price");
    expect(screen.getByText("All together").parentElement?.textContent).toContain("294.00 a year");
  });

  it("lists the next charge first, and a total for each currency", async () => {
    await show([
      sub({ id: "late", name: "Later", from: "2027-06-01", every: 1, unit: "year" }),
      sub({ id: "soon", name: "Sooner", from: "2026-12-20", currency: "USD" }),
      sub({ id: "gone", name: "Gone", stopped: "2026-11-02" }),
    ]);
    expect(rows("Coming up").map((r) => /Later|Sooner/.exec(r)?.[0])).toEqual(["Sooner", "Later"]);
    expect(rows("Coming up")[0]).toContain("20-12, today");
    expect(rows("Stopped")).toEqual([expect.stringContaining("since 02-11")]);
    expect(screen.getByText(/^All in GBP/)).toBeTruthy();
    expect(screen.getByText(/^All in USD/)).toBeTruthy();
  });

  it("says what is wrong in the form, and adds nothing until it is right", async () => {
    await show();
    await press("Add a subscription");
    await press("Add");
    for (const words of [/^Give it a name/, /^Type an amount/, /^Type a date/]) {
      expect(screen.getByText(words)).toBeTruthy();
    }
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
    type("Name", "Example Paper");
    type("Amount", "free");
    type("Next charge", "31-02-2027");
    type("Days ahead you have to cancel (optional)", "a week");
    await press("Add");
    expect(screen.queryByText(/^Give it a name/)).toBeNull();
    expect(screen.getByText(/^Type a number of days/)).toBeTruthy();
    expect(screen.getByText(/^Type a date/)).toBeTruthy();
    expect(keptItems()).toBeUndefined();
  });

  it("changing the price of one from the 31st keeps it the 31st's", async () => {
    vi.setSystemTime(new Date(2027, 1, 10, 12));
    await show([sub({ from: "2026-12-31" })]);
    await press("Edit Example Music");
    expect((screen.getByLabelText("Next charge") as HTMLInputElement).value).toBe("28-02-2027");
    type("Amount", "12");
    await press("Save");
    expect(keptItems()).toEqual([sub({ from: "2026-12-31", amount: 1200 })]);

    // Another date, or another rhythm, is counted from the date in the form.
    await press("Edit Example Music");
    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "1-year" } });
    await press("Save");
    expect(keptItems()?.[0]).toMatchObject({ from: "2027-02-28", every: 1, unit: "year" });
  });

  it("keeps a rhythm the form doesn't offer", async () => {
    await show([sub({ every: 5, unit: "week" })]);
    await press("Edit Example Music");
    const often = screen.getByLabelText("How often") as HTMLSelectElement;
    expect(often.selectedOptions[0].textContent).toBe("Every 5 weeks");
    await press("Save");
    expect(keptItems()?.[0]).toMatchObject({ every: 5, unit: "week" });
  });

  it("stops one, starts it again, and deletes one only after a yes", async () => {
    await show([sub()]);
    await press("Mark Example Music as stopped");
    expect(screen.queryByRole("region", { name: "Coming up" })).toBeNull();
    expect(screen.getByText("Nothing goes on at the moment.")).toBeTruthy();

    await press("Start Example Music again");
    await press("Start again");
    expect(rows("Coming up")).toHaveLength(1);

    await press("Mark Example Music as stopped");
    await press("Delete Example Music");
    await press("Cancel");
    expect(rows("Stopped")).toHaveLength(1);
    await press("Delete Example Music");
    await press("Delete");
    expect(keptItems()).toEqual([]);
  });

  it("offers nothing to change when what is kept can't be read", async () => {
    await show(null, { v: 9 });
    expect(screen.getByText(/^Finances couldn't read your subscriptions/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("says what went wrong until it is dismissed", async () => {
    await show([sub()]);
    pm.answer("storage.set", { refuse: { code: "MOD-4002", message: "There is no room." } });
    await press("Mark Example Music as stopped");
    expect(screen.getByRole("status").textContent).toContain("There is no room.");
    await press("Dismiss");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("bringing in from a calendar", () => {
  const FILM = {
    uid: "film@example.com",
    title: "Example Film",
    next: "2027-05-09",
    repeat: { every: 1, unit: "year" },
  };
  const bring = async (...events: object[]) => {
    store.bringIn(readPicked({ events }));
    await settle();
  };

  it("asks PM for its list, and types only what the calendar doesn't say", async () => {
    await show();
    pm.answer("ui.pickCalendarEvents", { opened: true });
    await press("Bring in from a calendar");
    expect(pm.of("ui.pickCalendarEvents")).toHaveLength(1);
    await bring(FILM);
    expect(rows("From your calendar")[0]).toContain("Every year · 09-05-2027");
    await press("Add Example Film");
    expect(screen.getByText(/^Type an amount/)).toBeTruthy();
    expect(keptItems()).toBeUndefined();
    type("What Example Film costs", "49");
    await press("Add Example Film");
    expect(keptItems()).toEqual([
      sub({
        id: "new2",
        name: "Example Film",
        amount: 4900,
        currency: "USD",
        unit: "year",
        from: "2027-05-09",
        source: "film@example.com",
      }),
    ]);
    expect(screen.queryByRole("region", { name: "From your calendar" })).toBeNull();
    expect(rows("Coming up")).toHaveLength(1);
  });

  it("asks how often when PM can't tell, and never picks for them", async () => {
    await show();
    await bring({ ...FILM, repeat: null });
    expect(rows("From your calendar")[0]).toContain("PM can't tell how often");
    await press("Fill in more of Example Film");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Example Film");
    type("Amount", "5");
    await press("Add");
    expect(screen.getByText("Choose how often.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "3-month" } });
    await press("Add");
    expect(keptItems()).toEqual([
      expect.objectContaining({ every: 3, unit: "month", from: "2027-05-09" }),
    ]);
    expect(screen.queryByRole("region", { name: "From your calendar" })).toBeNull();
  });

  it("adds nothing when an amount is typed and More or Leave out is pressed", async () => {
    await show();
    await bring(FILM);
    type("What Example Film costs", "49");
    await press("Fill in more of Example Film");
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(keptItems()).toBeUndefined();
    await press("Cancel");
    await press("Leave out Example Film");
    expect(keptItems()).toBeUndefined();
  });

  it("leaves one out", async () => {
    await show([sub()]);
    await bring(FILM);
    await press("Leave out Example Film");
    expect(screen.queryByRole("region", { name: "From your calendar" })).toBeNull();
    expect(keptItems()).toEqual([sub()]);
  });
});

describe("Google Calendar", () => {
  const changed = (over: object) => ({
    on: true,
    problem: false,
    changes: [
      { key: "a1", gone: false, title: null, start: null, repeat: null, lines: null, ...over },
    ],
  });
  const hear = async (answer: object) => {
    pm.answer("calendar.sync.get", answer);
    pm.answer("calendar.sync.keep", { kept: true });
    pm.answer("ui.openCalendarSync", { opened: true });
    store.googleChanged();
    await settle();
  };

  it("is offered in PM's own window, and the amounts can stay out", async () => {
    await show([sub()]);
    expect(screen.getByText(/on PM's Calendar only/)).toBeTruthy();
    await hear({ on: false, problem: false, changes: [] });
    await press("Set up Google Calendar");
    expect(pm.of("ui.openCalendarSync")).toHaveLength(1);
    fireEvent.click(screen.getByRole("switch", { name: "Leave the amounts out there" }));
    await settle();
    expect(JSON.stringify(pm.of("calendar.sync.set").at(-1)?.args)).not.toContain("10.99");
    await hear({ on: true, problem: true, changes: [] });
    expect(screen.getByText(/isn't up to date/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Google Calendar" })).toBeTruthy();
  });

  it("a change there is said, and taken over only when the person says so", async () => {
    await show([sub()]);
    await hear(changed({ title: "Music for all", lines: ["Amount: 12.99 GBP"] }));
    const group = screen.getByRole("region", { name: "Changed in Google Calendar" });
    expect(group.textContent).toContain("It is called Music for all.");
    expect(group.textContent).toContain("12.99");
    expect(store.get().subscriptions).toEqual([sub()]);
    pm.answer("calendar.sync.get", { on: true, problem: false, changes: [] });
    await press("Use this for Example Music");
    expect(store.get().subscriptions).toEqual([sub({ name: "Music for all", amount: 1299 })]);
    expect(screen.queryByRole("region", { name: "Changed in Google Calendar" })).toBeNull();
  });

  it("one that was deleted there can be marked stopped or put back", async () => {
    await show([sub()]);
    await hear(changed({ gone: true }));
    expect(screen.getByText("Its event was deleted there.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use this/ })).toBeNull();
    await press("Put Example Music back");
    expect(pm.of("calendar.sync.keep")).toHaveLength(1);
    await hear(changed({ repeat: "ends" }));
    await press("Mark Example Music as stopped too");
    expect(store.get().subscriptions[0].stopped).toBe(TODAY);
    expect(screen.queryByRole("region", { name: "Changed in Google Calendar" })).toBeNull();
  });
});
