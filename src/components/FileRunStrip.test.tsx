// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whoever exports their data, or backs up to a file, may be anywhere in PM while it goes on: every tab says
// how far it is and how it ended. A backup to the cloud is the Backup tab's.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BackupEvent, BackupState } from "../lib/types";

const ipc = vi.hoisted(() => ({
  backupStatus: vi.fn(),
  onBackupProgress: vi.fn(),
  stopBackup: vi.fn(async () => {}),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => ipc);

import { dismissFileRun, useFollowFileRun } from "../lib/fileRun";
import { ThemeProvider } from "../theme";
import { FileRunStrip } from "./FileRunStrip";

let hear: (e: BackupEvent) => void;
const event = (e: object) =>
  act(() =>
    hear({ kind: "export", dest: "/home/me/all.zip", stopping: false, ...e } as BackupEvent),
  );
const phase = (e: object = {}) => event({ type: "phase", phase: "strip", fraction: 0, ...e });

const idle: BackupState = {
  running: false,
  kind: null,
  dest: null,
  stopping: false,
  started_at_ms: null,
  phase: null,
  fraction: 0,
  last_report: null,
  last_error: null,
  pending_restore: null,
};

function App({ onBackupTab }: { onBackupTab?: boolean }) {
  useFollowFileRun();
  return <FileRunStrip onBackupTab={onBackupTab} />;
}

async function show(onBackupTab?: boolean) {
  render(
    <ThemeProvider>
      <App onBackupTab={onBackupTab} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  ipc.backupStatus.mockResolvedValue(idle);
  ipc.onBackupProgress.mockImplementation(async (h: (e: BackupEvent) => void) => {
    hear = h;
    return () => {};
  });
});
afterEach(() => {
  event({ type: "failed", message: "" });
  act(dismissFileRun);
  cleanup();
  vi.clearAllMocks();
});

it("says that an export goes on, what it is at, and that it is there", async () => {
  await show();
  expect(screen.queryByRole("progressbar")).toBeNull();
  phase();
  const bar = { name: "Leaving out what stays on this computer" };
  expect(screen.getByRole("progressbar", bar)).toBeTruthy();
  // To be read as well as heard: the bar fills more than once.
  expect(screen.getByText(bar.name)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  phase({ stopping: true });
  expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
  event({ type: "finished", report: { kind: "export" } });
  expect(screen.getByRole("status").textContent).toContain(
    "Your data was exported to /home/me/all.zip",
  );
});

it("says so of a backup to a file", async () => {
  await show();
  phase({ kind: "backup", phase: "pack" });
  expect(screen.getByRole("progressbar", { name: "Compressing & encrypting" })).toBeTruthy();
  event({ type: "finished", kind: "backup", report: { kind: "backup" } });
  expect(screen.getByRole("status").textContent).toContain(
    "Your backup was saved to /home/me/all.zip",
  );
});

it("leaves a backup to the cloud and a restore to the Backup tab", async () => {
  await show();
  for (const kind of ["backup", "restore"]) {
    phase({ kind, dest: null });
    expect(screen.queryByRole("progressbar")).toBeNull();
    event({ type: "failed", kind, dest: null, message: "no" });
    expect(screen.queryByRole("alert")).toBeNull();
  }
});

it("finds one that was running before this window was there", async () => {
  ipc.backupStatus.mockResolvedValue({
    ...idle,
    running: true,
    kind: "export",
    dest: "/home/me/all.zip",
    phase: "snapshot",
    fraction: 0.5,
    started_at_ms: 1_000,
  });
  await show();
  expect(screen.getByRole("progressbar", { name: "Copying your vault" })).toBeTruthy();
});

it("doesn't say twice on the Backup tab what that says itself", async () => {
  await show(true);
  phase();
  expect(screen.queryByRole("progressbar")).toBeNull();
  event({ type: "failed", kind: "backup", message: "the disk is full" });
  expect(screen.queryByText(/the disk is full/)).toBeNull();
});

it("says on the Backup tab what that doesn't", async () => {
  await show(true);
  // How an export ended.
  event({ type: "finished", report: { kind: "export" } });
  expect(screen.getByRole("status").textContent).toContain("Your data was exported to");
  event({ type: "failed", message: "the disk is full" });
  expect(screen.getByRole("alert").textContent).toContain("Export: the disk is full");
  // And that a backup was saved: whoever began it may have been on another tab since.
  event({ type: "finished", kind: "backup", report: { kind: "backup" } });
  expect(screen.getByRole("status").textContent).toContain("Your backup was saved to");
});
