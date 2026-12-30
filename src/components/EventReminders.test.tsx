// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own reminders at the top of Focus. Everyone here is invented.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DueEventReminder } from "../lib/types";

const ipc = vi.hoisted(() => ({
  dueEventReminders: vi.fn(),
  dismissEventReminder: vi.fn(),
  onEventKeptChanged: vi.fn(),
  onPeopleChanged: vi.fn(),
  onCalendarSynced: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { EventReminders } from "./EventReminders";

const concert: DueEventReminder = {
  event_id: "e1",
  title: "Concert",
  start: "2099-11-10T20:00:00Z",
  all_day: false,
  days_left: 7,
  people: [{ id: 1, uid: "u1", name: "Sam Okafor", given: "Sam", only_this: false }],
};

let changed: () => void = () => {};
beforeEach(() => {
  ipc.onEventKeptChanged.mockImplementation(async (h: () => void) => {
    changed = h;
    return () => {};
  });
  ipc.onPeopleChanged.mockResolvedValue(() => {});
  ipc.onCalendarSynced.mockResolvedValue(() => {});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("EventReminders", () => {
  it("names who is coming, as a link to them, and says how far off it is", async () => {
    ipc.dueEventReminders.mockResolvedValue([concert]);
    const onOpenPerson = vi.fn();
    render(<EventReminders onOpenPerson={onOpenPerson} />);
    const line = await screen.findByRole("listitem");
    expect(line.textContent).toContain("Concert with Sam Okafor, in a week");
    fireEvent.click(screen.getByRole("button", { name: "Sam Okafor" }));
    expect(onOpenPerson).toHaveBeenCalledExactlyOnceWith("u1");
  });

  it("goes on Got it, and says so when it couldn't", async () => {
    ipc.dueEventReminders.mockResolvedValue([concert]);
    ipc.dismissEventReminder.mockRejectedValueOnce("The store is locked.");
    render(<EventReminders />);
    fireEvent.click(await screen.findByRole("button", { name: "Got it: Concert" }));
    expect(await screen.findByText("The store is locked.")).toBeTruthy();
    ipc.dismissEventReminder.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Got it: Concert" }));
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    expect(ipc.dismissEventReminder.mock.calls).toEqual([["e1"], ["e1"]]);
  });

  it("shows nothing with none due, and reads again on a change", async () => {
    ipc.dueEventReminders.mockResolvedValueOnce([]);
    const { container } = render(<EventReminders />);
    await act(async () => {});
    expect(container.textContent).toBe("");
    ipc.dueEventReminders.mockResolvedValue([concert]);
    act(() => changed());
    expect(await screen.findByRole("listitem")).toBeTruthy();
  });
});
