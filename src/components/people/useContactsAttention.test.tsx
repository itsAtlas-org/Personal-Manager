// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the app shell reads about Google Contacts: the sum of "Changes to check" for the People badge,
// the accounts Google signed out for the Settings dot, and the nudge that has the backend read what is
// due, on opening People and on window focus, at most once a minute and only when an account keeps in
// sync. The clock is pinned, so the throttle is tested exactly.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactsSyncStatus } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  contactsSyncStatus: vi.fn(),
  syncContactsIfDue: vi.fn(),
  listeners: [] as (() => void)[],
}));
vi.mock("../../lib/ipc", () => ({
  contactsSyncStatus: () => ipc.contactsSyncStatus(),
  syncContactsIfDue: () => ipc.syncContactsIfDue(),
  onPeopleChanged: vi.fn(async (h: () => void) => {
    ipc.listeners.push(h);
    return () => {};
  }),
}));

import { NUDGE_EVERY_MS, peopleBadgeCount, useContactsAttention } from "./useContactsAttention";

const status = (over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus => ({
  provider: "google",
  account: "me@example.com",
  mode: "live",
  last_synced_at: "2026-11-26T09:14:00Z",
  signed_out: false,
  changes_to_check: 0,
  skipped: 0,
  skipped_lists: 0,
  offline: false,
  backing_off: false,
  syncing: false,
  error: null,
  paused_since: null,
  ...over,
});

const settle = () => act(async () => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
  vi.clearAllMocks();
  ipc.listeners.length = 0;
  ipc.syncContactsIfDue.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the badge and the dot", () => {
  it("adds the changes to check to the meetings owed for the People badge", () => {
    expect(peopleBadgeCount(2, 3, 4)).toBe(9);
    expect(peopleBadgeCount(0, 4, 0)).toBe(4);
    expect(peopleBadgeCount(1, 0, 0)).toBe(1);
  });

  it("adds up every account's changes and names the accounts that were signed out", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([
      status({ changes_to_check: 2 }),
      status({ account: "other@example.com", changes_to_check: 1, signed_out: true }),
    ]);
    const { result } = renderHook(() => useContactsAttention(true, "focus"));
    await settle();
    expect(result.current.changes).toBe(3);
    expect(result.current.signedOut).toEqual(["other@example.com"]);
  });

  it("reads nothing while the store is closed, and drops what it knew when it closes", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([status({ changes_to_check: 2 })]);
    const { result, rerender } = renderHook(({ on }) => useContactsAttention(on, "focus"), {
      initialProps: { on: false },
    });
    await settle();
    expect(ipc.contactsSyncStatus).not.toHaveBeenCalled();
    rerender({ on: true });
    await settle();
    expect(result.current.changes).toBe(2);
    rerender({ on: false });
    await settle();
    expect(result.current.changes).toBe(0);
  });

  it("keeps what it had when a read fails, and reads again on a people change", async () => {
    ipc.contactsSyncStatus.mockResolvedValueOnce([status({ changes_to_check: 2 })]);
    const { result } = renderHook(() => useContactsAttention(true, "focus"));
    await settle();
    ipc.contactsSyncStatus.mockRejectedValueOnce("no");
    act(() => result.current.reload());
    await settle();
    expect(result.current.changes).toBe(2);
    ipc.contactsSyncStatus.mockResolvedValue([status({ changes_to_check: 5 })]);
    act(() => ipc.listeners.forEach((f) => f()));
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await settle();
    expect(result.current.changes).toBe(5);
  });
});

describe("the nudge", () => {
  it("fires on opening People when an account keeps in sync, and not on other tabs", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    const { rerender } = renderHook(({ view }) => useContactsAttention(true, view), {
      initialProps: { view: "focus" },
    });
    await settle();
    expect(ipc.syncContactsIfDue).not.toHaveBeenCalled();
    rerender({ view: "people" });
    await settle();
    expect(ipc.syncContactsIfDue).toHaveBeenCalledTimes(1);
  });

  it("never fires for an account that only copied once, or one Google signed out", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([
      status({ mode: "once" }),
      status({ account: "other@example.com", signed_out: true }),
    ]);
    renderHook(() => useContactsAttention(true, "people"));
    await settle();
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ipc.syncContactsIfDue).not.toHaveBeenCalled();
  });

  it("is asked at most once a minute, across opening People and returning to the window", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    renderHook(() => useContactsAttention(true, "people"));
    await settle();
    expect(ipc.syncContactsIfDue).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ipc.syncContactsIfDue).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + NUDGE_EVERY_MS + 1);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ipc.syncContactsIfDue).toHaveBeenCalledTimes(2);
  });

  it("is not a problem when the backend refuses it", async () => {
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    ipc.syncContactsIfDue.mockRejectedValue("busy");
    const { result } = renderHook(() => useContactsAttention(true, "people"));
    await settle();
    expect(result.current.changes).toBe(0);
  });
});
