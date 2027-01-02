// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ moodDays: vi.fn(), onHealthChanged: vi.fn() }));
vi.mock("./ipc", () => ipc);

import { readShowMoods, useMoodDays, useMoodTint, writeShowMoods } from "./moodDays";

let changed = () => {};
beforeEach(() => {
  localStorage.clear();
  ipc.moodDays.mockReset().mockResolvedValue([{ day: "2026-05-02", average: 3.6667 }]);
  ipc.onHealthChanged.mockReset().mockImplementation((cb: () => void) => {
    changed = cb;
    return Promise.resolve(() => {});
  });
});
afterEach(cleanup);

const tints = (on: boolean) =>
  renderHook((p: { on: boolean }) => useMoodTint(useMoodDays(), p.on), { initialProps: { on } });

it("is off until somebody ticks it, and remembered then", () => {
  expect(readShowMoods()).toBe(false);
  writeShowMoods(true);
  expect(readShowMoods()).toBe(true);
});

it("gives a day with a mood its wash and the same in words, and no other day", async () => {
  const { result, rerender } = tints(true);
  await waitFor(() => expect(result.current).toBeDefined());
  expect(result.current!(new Date(2026, 4, 2, 15))?.words).toBe("Mood 3.7 of 5");
  expect(result.current!(new Date(2026, 4, 2))?.background).toContain("color-mix");
  expect(result.current!(new Date(2026, 4, 3))).toBeUndefined();
  rerender({ on: false });
  expect(result.current).toBeUndefined();
});

it("reads again when PM's health data changes, and stays the same function while the days do", async () => {
  const { result } = tints(true);
  await waitFor(() => expect(result.current).toBeDefined());
  const first = result.current;
  await act(async () => changed());
  expect(ipc.moodDays).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(first);
  ipc.moodDays.mockResolvedValue([]);
  await act(async () => changed());
  expect(result.current).toBeUndefined();
});

it("leaves the calendar as it is when the days can't be read", async () => {
  ipc.moodDays.mockRejectedValue(new Error("locked"));
  const { result } = tints(true);
  await act(async () => {});
  expect(result.current).toBeUndefined();
});
