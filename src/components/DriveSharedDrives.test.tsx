// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A ticked shared drive the account can't open any more (#1311) still has a row, or there would be no
// way to untick it short of disconnecting the account.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DriveScope } from "../lib/types";

const ipc = vi.hoisted(() => ({
  driveSharedOwners: vi.fn(),
  driveSwmRootOwners: vi.fn(),
  getDriveScope: vi.fn(),
  listDriveFolders: vi.fn(),
  listDriveSharedDrives: vi.fn(),
  listDriveSharedWithMeRoots: vi.fn(),
  setDriveScope: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { SharedDrivesManager } from "./DriveSharedDrives";

const scope: DriveScope = {
  my_drive: true,
  my_drive_folders: null,
  shared: [
    { drive_id: "D1", name: "Design team", folders: null },
    { drive_id: "D2", name: "Old project", folders: null },
  ],
  shared_with_me: false,
} as unknown as DriveScope;

beforeEach(() => {
  ipc.getDriveScope.mockResolvedValue(scope);
  ipc.driveSharedOwners.mockResolvedValue({});
  ipc.setDriveScope.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const show = () => render(<SharedDrivesManager email="me@example.com" onSaved={vi.fn()} />);

it("keeps a row for a ticked drive that has gone from Google's list, and unticks it", async () => {
  ipc.listDriveSharedDrives.mockResolvedValue([{ id: "D1", name: "Design team" }]);
  show();
  const box = await screen.findByRole("checkbox", { name: "Old project" });
  expect(screen.getAllByText(/can’t open it any more/)).toHaveLength(1);

  fireEvent.click(box);
  await waitFor(() => expect(ipc.setDriveScope).toHaveBeenCalledTimes(1));
  const saved = ipc.setDriveScope.mock.calls[0][1] as DriveScope;
  expect(saved.shared.map((s) => s.drive_id)).toEqual(["D1"]);
  expect(screen.queryByRole("checkbox", { name: "Old project" })).toBeNull();
});

it("shows it even when the account has no shared drives left", async () => {
  ipc.listDriveSharedDrives.mockResolvedValue([]);
  show();
  expect(await screen.findByRole("checkbox", { name: "Old project" })).toBeTruthy();
  expect(screen.queryByText(/No shared drives are available/)).toBeNull();
});

it("calls no drive lost when the list itself didn't come", async () => {
  ipc.listDriveSharedDrives.mockRejectedValue("offline");
  show();
  expect(await screen.findByText(/list shared drives/)).toBeTruthy();
  expect(screen.queryByText(/can’t open it any more/)).toBeNull();
});
