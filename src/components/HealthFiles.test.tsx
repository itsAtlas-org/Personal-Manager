// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Health files over a stubbed backend: made-up files only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthFile, HealthHeld } from "../lib/types";

const ipc = vi.hoisted(() => ({
  healthFiles: vi.fn(),
  previewHealthFiles: vi.fn(),
  importHealthFiles: vi.fn(),
  removeHealthFiles: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({ ...ipc, onHealthChanged: vi.fn(async () => () => {}) }));
const pick = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: pick }));

import { HealthFiles } from "./HealthFiles";

const held: HealthHeld = {
  kind: "whoop",
  read_at: 1_767_225_600,
  sleeps: 300,
  workouts: 90,
  days: 310,
  first: "2025-01-02",
  last: "2025-12-29",
};
const file = (over: Partial<HealthFile> = {}): HealthFile => ({
  kind: "strava",
  sleeps: 0,
  workouts: 812,
  days: 0,
  first: "2019-03-02",
  last: "2026-06-01",
  taken: { new: 812, changed: 0, gone: 0, days: 0, left_out: 1 },
  unread: 2,
  ...over,
});
const text = () => document.body.textContent ?? "";
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const show = async (list: HealthHeld[] = []) => {
  ipc.healthFiles.mockResolvedValue(list);
  render(<HealthFiles />);
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.previewHealthFiles.mockResolvedValue([file()]);
  ipc.importHealthFiles.mockResolvedValue([file()]);
  ipc.removeHealthFiles.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("health files in Settings", () => {
  it("says what a file holds and keeps it only after a press", async () => {
    await show();
    pick.mockResolvedValue(["/home/mia/export_1.zip"]);
    await press("Choose files…");
    expect(ipc.previewHealthFiles).toHaveBeenCalledWith(["/home/mia/export_1.zip"]);
    expect(text()).toContain("812 workouts, from 02-03-2019 to 01-06-2026");
    expect(text()).toContain("New to PM: 812 workouts and sleeps.");
    expect(text()).toContain("PM couldn’t read 3 lines of it.");
    expect(ipc.importHealthFiles).not.toHaveBeenCalled();
    await press("Add to PM");
    expect(ipc.importHealthFiles).toHaveBeenCalledWith(["/home/mia/export_1.zip"]);
    expect(text()).toContain("Added. Your files are still where they were.");
    expect(screen.queryByRole("button", { name: "Add to PM" })).toBeNull();
  });

  it("offers nothing to add when PM has it all", async () => {
    const nothing = { new: 0, changed: 0, gone: 0, days: 0, left_out: 0 };
    ipc.previewHealthFiles.mockResolvedValue([file({ taken: nothing, unread: 0 })]);
    await show();
    pick.mockResolvedValue("/home/mia/whoop");
    await press("Choose a folder…");
    expect(ipc.previewHealthFiles).toHaveBeenCalledWith(["/home/mia/whoop"]);
    expect(text()).toContain("PM has all of it already.");
    expect(screen.queryByRole("button", { name: "Add to PM" })).toBeNull();
    await press("Close");
    expect(text()).not.toContain("PM has all of it already.");
  });

  it("does nothing when nothing was chosen, and says why a file is no good", async () => {
    await show();
    pick.mockResolvedValue(null);
    await press("Choose files…");
    expect(ipc.previewHealthFiles).not.toHaveBeenCalled();
    pick.mockResolvedValue(["/home/mia/holiday.zip"]);
    ipc.previewHealthFiles.mockRejectedValue("PM found no steps, sleep or workouts in there.");
    await press("Choose files…");
    expect(text()).toContain("PM found no steps, sleep or workouts in there.");
  });

  it("removes one service's data after a yes", async () => {
    await show([held]);
    expect(text()).toContain("310 days, 90 workouts and 300 sleeps");
    await press("Remove what came from Whoop");
    expect(ipc.removeHealthFiles).not.toHaveBeenCalled();
    await press("Remove");
    expect(ipc.removeHealthFiles).toHaveBeenCalledWith("whoop");
  });
});
