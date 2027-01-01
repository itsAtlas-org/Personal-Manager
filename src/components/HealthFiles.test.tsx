// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Health files over a stubbed backend: made-up files only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthFile, HealthHeld, KeptHealthFile } from "../lib/types";

const ipc = vi.hoisted(() => ({
  healthFiles: vi.fn(),
  previewHealthFiles: vi.fn(),
  importHealthFiles: vi.fn(),
  removeHealthFiles: vi.fn(),
  keptHealthFiles: vi.fn(),
  readKeptHealthFile: vi.fn(),
  saveKeptHealthFile: vi.fn(),
  deleteKeptHealthFile: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({ ...ipc, onHealthChanged: vi.fn(async () => () => {}) }));
const pick = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: pick, save }));

import { HealthFiles } from "./HealthFiles";

const held: HealthHeld = {
  kind: "whoop",
  read_at: 1_767_225_600,
  sleeps: 300,
  workouts: 90,
  days: 310,
  moods: 0,
  first: "2025-01-02",
  last: "2025-12-29",
};
const file = (over: Partial<HealthFile> = {}): HealthFile => ({
  kind: "strava",
  sleeps: 0,
  workouts: 812,
  days: 0,
  moods: 0,
  mood_names: [],
  first: "2019-03-02",
  last: "2026-06-01",
  taken: { new: 812, changed: 0, gone: 0, days: 0, left_out: 1 },
  unread: 2,
  ...over,
});
const NOTHING = { new: 0, changed: 0, gone: 0, days: 0, left_out: 0 };
const keptFile: KeptHealthFile = {
  id: "a1",
  name: "my_whoop_data.zip",
  size: 2_400_000,
  kept_at: 1_767_225_600,
  kinds: ["whoop"],
};
const tick = () => screen.getByRole("checkbox", { name: /^Keep the files in PM too/ });
const text = () => document.body.textContent ?? "";
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const show = async (list: HealthHeld[] = [], kept: KeptHealthFile[] = []) => {
  ipc.healthFiles.mockResolvedValue(list);
  ipc.keptHealthFiles.mockResolvedValue(kept);
  render(<HealthFiles />);
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.previewHealthFiles.mockResolvedValue([file()]);
  ipc.importHealthFiles.mockResolvedValue([file()]);
  ipc.removeHealthFiles.mockResolvedValue(undefined);
  ipc.saveKeptHealthFile.mockResolvedValue(undefined);
  ipc.deleteKeptHealthFile.mockResolvedValue(undefined);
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
    expect(ipc.importHealthFiles).toHaveBeenCalledWith(["/home/mia/export_1.zip"], false, []);
    expect(text()).toContain("Added. Your files are still where they were.");
    expect(screen.queryByRole("button", { name: "Add to PM" })).toBeNull();
  });

  it("offers nothing to add when PM has it all", async () => {
    ipc.previewHealthFiles.mockResolvedValue([file({ taken: NOTHING, unread: 0 })]);
    await show();
    pick.mockResolvedValue("/home/mia/whoop");
    await press("Choose a folder…");
    expect(ipc.previewHealthFiles).toHaveBeenCalledWith(["/home/mia/whoop"]);
    expect(text()).toContain("PM has all of it already.");
    expect(screen.queryByRole("button", { name: "Add to PM" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(text()).toContain("PM can keep a file you downloaded, but not a whole folder.");
    await press("Close");
    expect(text()).not.toContain("PM has all of it already.");
  });

  it("does nothing when nothing was chosen, and says why a file is no good", async () => {
    await show();
    pick.mockResolvedValue(null);
    await press("Choose files…");
    expect(ipc.previewHealthFiles).not.toHaveBeenCalled();
    pick.mockResolvedValue(["/home/mia/holiday.zip"]);
    ipc.previewHealthFiles.mockRejectedValue(
      "PM found no steps, sleep, workouts or moods in there.",
    );
    await press("Choose files…");
    expect(text()).toContain("PM found no steps, sleep, workouts or moods in there.");
  });

  it("removes one service's data after a yes", async () => {
    await show([held]);
    expect(text()).toContain("310 days, 90 workouts and 300 sleeps");
    await press("Remove what came from Whoop");
    expect(ipc.removeHealthFiles).not.toHaveBeenCalled();
    expect(text()).not.toContain("The files of it that PM keeps are deleted too.");
    await press("Remove");
    expect(ipc.removeHealthFiles).toHaveBeenCalledWith("whoop");
  });
});

describe("the files themselves", () => {
  it("are kept only when that is ticked", async () => {
    await show();
    expect(text()).not.toContain("Files PM keeps");
    pick.mockResolvedValue(["/home/mia/export_1.zip"]);
    await press("Choose files…");
    expect(tick()).toHaveProperty("checked", false);
    fireEvent.click(tick());
    await press("Add to PM");
    expect(ipc.importHealthFiles).toHaveBeenCalledWith(["/home/mia/export_1.zip"], true, []);
    expect(text()).toContain("Added, and PM keeps the files too.");
  });

  it("can be kept when PM has all that is in them, and the tick stands for whoever keeps some", async () => {
    ipc.previewHealthFiles.mockResolvedValue([file({ taken: NOTHING, unread: 0 })]);
    await show([held], [keptFile]);
    pick.mockResolvedValue(["/home/mia/export_2.zip"]);
    await press("Choose files…");
    expect(tick()).toHaveProperty("checked", true);
    await press("Keep the files");
    expect(ipc.importHealthFiles).toHaveBeenCalledWith(["/home/mia/export_2.zip"], true, []);
    await press("Choose files…");
    fireEvent.click(tick());
    expect(screen.queryByRole("button", { name: "Keep the files" })).toBeNull();
  });

  it("can be saved, read again and deleted", async () => {
    await show([held], [keptFile]);
    expect(text()).toMatch(/my_whoop_data\.zipWhoop, 2 MB, kept /);
    save.mockResolvedValueOnce(null);
    await press("Save my_whoop_data.zip as a file");
    expect(ipc.saveKeptHealthFile).not.toHaveBeenCalled();
    save.mockResolvedValueOnce("/home/mia/back.zip");
    await press("Save my_whoop_data.zip as a file");
    expect(save).toHaveBeenLastCalledWith({ defaultPath: "my_whoop_data.zip" });
    expect(ipc.saveKeptHealthFile).toHaveBeenCalledWith("a1", "/home/mia/back.zip");

    ipc.readKeptHealthFile.mockResolvedValue([file({ kind: "whoop" })]);
    await press("Read my_whoop_data.zip again");
    expect(text()).toContain("PM read the file again and added what it hadn’t.");

    await press("Delete my_whoop_data.zip");
    expect(ipc.deleteKeptHealthFile).not.toHaveBeenCalled();
    ipc.keptHealthFiles.mockResolvedValue([]);
    await press("Delete");
    expect(ipc.deleteKeptHealthFile).toHaveBeenCalledWith("a1");
    expect(text()).not.toContain("Files PM keeps");
  });

  it("go with the service's data, and the question says so", async () => {
    await show([held], [keptFile]);
    await press("Remove what came from Whoop");
    expect(text()).toContain("The files of it that PM keeps are deleted too.");
  });

  it("says when the figures are in and the file couldn't be kept", async () => {
    await show();
    pick.mockResolvedValue(["/home/mia/export_1.zip"]);
    await press("Choose files…");
    fireEvent.click(tick());
    ipc.importHealthFiles.mockRejectedValue("PM couldn't keep the files themselves.");
    ipc.healthFiles.mockResolvedValue([{ ...held, kind: "strava" }]);
    await press("Add to PM");
    expect(text()).toContain("PM couldn't keep the files themselves.");
    expect(screen.getByRole("button", { name: "Remove what came from Strava" })).toBeTruthy();
  });
});

describe("moods from Daylio", () => {
  const moods = (said: boolean): HealthFile["mood_names"] => [
    { name: "fizzy", entries: 3, step: said ? 5 : null, said },
    { name: "good", entries: 40, step: 4, said },
  ];
  const daylio = (over: Partial<HealthFile> = {}) =>
    file({
      kind: "daylio",
      workouts: 0,
      moods: 43,
      taken: { ...NOTHING, new: 43 },
      unread: 0,
      mood_names: moods(false),
      ...over,
    });
  const choose = async (found: HealthFile) => {
    ipc.previewHealthFiles.mockResolvedValue([found]);
    await show();
    pick.mockResolvedValue(["/home/mia/daylio.csv"]);
    await press("Choose files…");
  };
  const select = (name: RegExp) => screen.getByRole("combobox", { name }) as HTMLSelectElement;
  const add = () => screen.getByRole("button", { name: "Add to PM" }) as HTMLButtonElement;

  it("waits until each mood is a step, and fills in the ones it knows", async () => {
    await choose(daylio());
    expect(text()).toContain("43 moods, from 02-03-2019 to 01-06-2026");
    expect(text()).toContain("New to PM: 43 moods.");
    expect(select(/^good/).value).toBe("4");
    expect(select(/^fizzy/).value).toBe("");
    expect(add().disabled).toBe(true);
    fireEvent.change(select(/^fizzy/), { target: { value: "5" } });
    await press("Add to PM");
    expect(ipc.importHealthFiles).toHaveBeenCalledWith(["/home/mia/daylio.csv"], false, [
      { name: "fizzy", step: 5 },
      { name: "good", step: 4 },
    ]);
  });

  it("asks once, and can be put right later", async () => {
    await choose(daylio({ mood_names: moods(true), taken: NOTHING }));
    expect(text()).toContain("PM remembers which step each mood is.");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to PM" })).toBeNull();
    await press("Change");
    fireEvent.change(select(/^fizzy/), { target: { value: "3" } });
    expect(add().disabled).toBe(false);
  });

  it("says what was changed and deleted in Daylio", async () => {
    const taken = { ...NOTHING, new: 1, changed: 2, gone: 1 };
    await choose(daylio({ mood_names: moods(true), taken }));
    expect(text()).toContain(
      "New to PM: 1 mood. 2 were changed since. 1 isn’t in Daylio any more, so PM takes it out too.",
    );
  });
});
