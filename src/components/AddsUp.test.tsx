// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The reminders on Focus that put facts together: their words, their links and how they go. Everyone here is
// invented.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddsUp as Reminder, AddsUpFact } from "../lib/types";

const ipc = vi.hoisted(() => ({
  whatAddsUp: vi.fn(),
  putAwayWhatAddsUp: vi.fn(),
  onCalendarSynced: vi.fn(),
  onEventKeptChanged: vi.fn(),
  onEventProjectsChanged: vi.fn(),
  onMailChanged: vi.fn(),
  onPeopleChanged: vi.fn(),
  onTasksChanged: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { formatClockIso } from "../lib/format";
import { AddsUp } from "./AddsUp";

const sam = { uid: "5".repeat(32), name: "Sam Okafor" };
const letter: AddsUpFact = {
  kind: "letter",
  who: sam,
  waits: "them",
  subject: "Cups",
  on: "2026-11-06",
  days: -5,
  href: "#pm-open/mail/3",
};
const due: AddsUpFact = {
  kind: "due",
  title: "Order the cups",
  project: "Tea house",
  on: "2026-11-13",
  days: 2,
  begun: false,
  href: "#pm-open/task/7",
};
const meeting: AddsUpFact = {
  kind: "meeting",
  who: sam,
  title: "Tasting",
  on: "2026-11-12",
  start: "2026-11-12",
  all_day: true,
  days: 1,
  href: "#pm-open/event/e1",
};
const reminder = (key: string, ...facts: AddsUpFact[]): Reminder => ({
  key,
  facts,
  pressing: false,
});

let mailChanged: () => void = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  for (const on of Object.values(ipc)) on.mockResolvedValue(() => {});
  ipc.onMailChanged.mockImplementation(async (h: () => void) => {
    mailChanged = h;
    return () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
async function show(...found: Reminder[]) {
  ipc.whatAddsUp.mockResolvedValue(found);
  const view = render(<AddsUp />);
  await settle();
  return view;
}
const lines = () => screen.queryAllByRole("listitem").map((l) => l.querySelector("p")?.textContent);

describe("AddsUp", () => {
  it("says each fact as a sentence, and links it to what it is about", async () => {
    await show(reminder("a", letter, due, meeting));
    expect(lines()).toEqual([
      "No reply yet from Sam Okafor to Cups, sent on 06-11-2026. " +
        "Order the cups is due on Friday. You meet Sam Okafor tomorrow: Tasting.",
    ]);
    const links = screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Sam Okafor", `#pm-open/person/${sam.uid}`],
      ["Cups", "#pm-open/mail/3"],
      ["Order the cups", "#pm-open/task/7"],
      ["Sam Okafor", `#pm-open/person/${sam.uid}`],
      ["Tasting", "#pm-open/event/e1"],
    ]);
  });

  it("words a fact by what it stands beside", async () => {
    await show(
      reminder(
        "a",
        { ...meeting, days: 0, all_day: false, start: "2026-11-12T14:00:00" },
        { ...letter, waits: "you", subject: "", days: -1 },
        due,
        { kind: "open", title: "The price list", href: "#pm-open/task/8" },
      ),
      reminder("b", due, { kind: "more", count: 2 }, { kind: "booked", minutes: 490 }),
      reminder("c", letter, { ...due, days: -1 }),
    );
    expect(lines()).toEqual([
      `You meet Sam Okafor today at ${formatClockIso("2026-11-12T14:00:00")}: Tasting. ` +
        "Sam Okafor still waits for your reply to (no subject), " +
        "sent yesterday. You have a task for them: Order the cups, due on Friday. " +
        "You have a task for them: The price list.",
      "Order the cups is due on Friday and not started. 2 more things are due by then and not started. " +
        "Events take 8 hours of your working time until then.",
      "No reply yet from Sam Okafor to Cups, sent on 06-11-2026. Order the cups was due yesterday.",
    ]);
  });

  it("shows three, and the rest when asked", async () => {
    await show(...["a", "b", "c", "d", "e"].map((key) => reminder(key, letter, due)));
    expect(lines()).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(lines()).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(lines()).toHaveLength(3);
  });

  it.each([
    ["Not today", "today"],
    ["Got it", "as_it_is"],
  ])("goes on %s, and comes back on Undo", async (name, going) => {
    await show(reminder("a", letter, due));
    fireEvent.click(screen.getByRole("button", { name }));
    await settle();
    expect(ipc.putAwayWhatAddsUp).toHaveBeenLastCalledWith("a", going);
    expect(lines()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    await settle();
    expect(ipc.putAwayWhatAddsUp).toHaveBeenLastCalledWith("a", "back");
    expect(lines()).toHaveLength(1);
  });

  it("stays when it couldn't be put away, and says so", async () => {
    await show(reminder("a", letter, due));
    ipc.putAwayWhatAddsUp.mockRejectedValueOnce("The store is locked.");
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await settle();
    expect(screen.getByText("The store is locked.")).toBeTruthy();
    expect(lines()).toHaveLength(1);
  });

  it("shows nothing when nothing adds up, and looks again once after a burst of changes", async () => {
    const { container } = await show();
    expect(container.textContent).toBe("");
    ipc.whatAddsUp.mockResolvedValue([reminder("a", letter, due)]);
    for (let i = 0; i < 5; i++) mailChanged();
    await settle(1_000);
    expect(lines()).toHaveLength(1);
    expect(ipc.whatAddsUp).toHaveBeenCalledTimes(2);
  });
});
