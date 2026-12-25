// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An automatic backup that missed a ticked destination is said on every tab, until it is read, or the
// destination has had a backup.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BackupEvent, BackupMissedNote } from "../lib/types";

const ipc = vi.hoisted(() => ({
  backupMissed: vi.fn(),
  dismissBackupMissed: vi.fn(async () => {}),
  onBackupMissed: vi.fn(),
  onBackupProgress: vi.fn(),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => ipc);

import { ThemeProvider } from "../theme";
import { BackupMissedStrip } from "./BackupMissedStrip";

const show = (open = vi.fn()) =>
  render(
    <ThemeProvider>
      <BackupMissedStrip onOpenBackup={open} />
    </ThemeProvider>,
  );

const note: BackupMissedNote = {
  at: "2025-12-08T09:00:00Z",
  missed: [{ kind: "proton", why: "signed_out" }],
};
let missedNow: () => void;
let progress: (e: BackupEvent) => void;

beforeEach(() => {
  ipc.backupMissed.mockResolvedValue(null);
  ipc.onBackupMissed.mockImplementation(async (h: () => void) => {
    missedNow = h;
    return () => {};
  });
  ipc.onBackupProgress.mockImplementation(async (h: (e: BackupEvent) => void) => {
    progress = h;
    return () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows a note written while PM is open, and goes to the Backup settings", async () => {
  const open = vi.fn();
  show(open);
  await act(async () => {});
  expect(screen.queryByText(/didn’t reach/)).toBeNull();

  ipc.backupMissed.mockResolvedValue(note);
  await act(async () => missedNow());
  expect(screen.getByText(/didn’t reach Proton Drive \(you’re signed out/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Backup settings" }));
  expect(open).toHaveBeenCalledTimes(1);
});

it("goes once a backup has reached the place", async () => {
  ipc.backupMissed.mockResolvedValue(note);
  show();
  await screen.findByText(/didn’t reach/);
  ipc.backupMissed.mockResolvedValue(null);
  await act(async () => progress({ type: "finished" } as BackupEvent));
  await waitFor(() => expect(screen.queryByText(/didn’t reach/)).toBeNull());
});

it("is put away by Dismiss", async () => {
  ipc.backupMissed.mockResolvedValue(note);
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(ipc.dismissBackupMissed).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/didn’t reach/)).toBeNull();
});
