// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// iCloud Drive in the Apple row: found and added as a watched folder where Apple's software keeps one,
// said plainly where it doesn't. And its files that are only in iCloud, on the folder's own row: counted,
// and downloaded only after a yes that says how much.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalFolder } from "../lib/types";

const ipc = vi.hoisted(() => ({
  addLocalFolder: vi.fn(),
  icloudDrive: vi.fn(),
  listLocalFolders: vi.fn(),
  listLocalSubfolders: vi.fn(),
  localFolderSyncStatus: vi.fn(),
  onLocalChanged: vi.fn(),
  onLocalSync: vi.fn(),
  removeLocalFolder: vi.fn(),
  setLocalDownload: vi.fn(),
  setLocalExcludes: vi.fn(),
  stopLocalFolderSync: vi.fn(),
  syncLocalFolder: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
// Stubbed so the buttons don't need the full ThemeProvider, which pulls in IPC.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { ICloudDriveConnection } from "./ICloudDriveConnection";
import { LocalFolderConnection } from "./LocalFolderConnection";

const PATH = "/invented/iCloudDrive";
const drive = (over: Partial<LocalFolder> = {}): LocalFolder => ({
  key: "k1",
  path: PATH,
  label: "iCloud Drive",
  state: "ok",
  last_synced_at: null,
  indexed: 3,
  present: true,
  exclude: [],
  inside: null,
  twice: false,
  contains: null,
  icloud: true,
  download: false,
  cloud_only: { files: 0, bytes: 0 },
  ...over,
});

beforeEach(() => {
  ipc.icloudDrive.mockResolvedValue({ system: "macos", path: PATH });
  ipc.listLocalFolders.mockResolvedValue([]);
  ipc.addLocalFolder.mockResolvedValue("k1");
  ipc.syncLocalFolder.mockResolvedValue(0);
  ipc.setLocalDownload.mockResolvedValue(undefined);
  ipc.onLocalChanged.mockResolvedValue(() => {});
  ipc.onLocalSync.mockResolvedValue(() => {});
  ipc.localFolderSyncStatus.mockResolvedValue({
    running: false,
    processed: 0,
    total: null,
    started_at_ms: null,
    last_report: null,
    stopping: false,
    queued: [],
    queued_all: false,
    folder: null,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("in the Apple row", () => {
  it("adds the folder it found and syncs it", async () => {
    render(<ICloudDriveConnection />);
    const add = await screen.findByRole("button", { name: "Add iCloud Drive" });
    ipc.listLocalFolders.mockResolvedValue([drive()]);
    fireEvent.click(add);
    expect(await screen.findByText(/✓ Added, 3 files indexed/)).toBeTruthy();
    expect(ipc.addLocalFolder).toHaveBeenCalledWith(PATH);
    expect(ipc.syncLocalFolder).toHaveBeenCalledWith("k1");
    expect(screen.queryByRole("button", { name: "Add iCloud Drive" })).toBeNull();
  });

  it("shows PM's own words when the folder can't be added", async () => {
    ipc.addLocalFolder.mockRejectedValue("PM already watches “home”.");
    render(<ICloudDriveConnection />);
    fireEvent.click(await screen.findByRole("button", { name: "Add iCloud Drive" }));
    expect(await screen.findByText("PM already watches “home”.")).toBeTruthy();
    expect(ipc.syncLocalFolder).not.toHaveBeenCalled();
  });

  it.each([
    ["linux", /no iCloud Drive for Linux/],
    ["windows", /Install iCloud for Windows/],
    ["macos", /System Settings/],
  ])("says what to do without one on %s", async (system, words) => {
    ipc.icloudDrive.mockResolvedValue({ system, path: null });
    render(<ICloudDriveConnection />);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add iCloud Drive" })).toBeNull();
  });

  it("doesn't say a folder is fine when its last sync went wrong", async () => {
    ipc.listLocalFolders.mockResolvedValue([drive({ state: "error" })]);
    render(<ICloudDriveConnection />);
    expect(await screen.findByText(/couldn’t read all of it/)).toBeTruthy();
  });
});

describe("files that are only in the cloud", () => {
  const show = (over: Partial<LocalFolder>) => {
    ipc.listLocalFolders.mockResolvedValue([drive(over)]);
    render(<LocalFolderConnection />);
    return screen.findByText("iCloud Drive");
  };
  const waiting = { files: 214, bytes: 3 * 1024 ** 3 };

  it("are counted, and downloaded only after a yes that says how much", async () => {
    await show({ cloud_only: waiting });
    expect(screen.getByText(/214 files are only in iCloud/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download them (3.0 GB)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("214 files, 3.0 GB in all, will take up space");
    expect(ipc.setLocalDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(ipc.setLocalDownload).toHaveBeenCalledWith("k1", true));
    await waitFor(() => expect(ipc.syncLocalFolder).toHaveBeenCalledWith("k1"));
  });

  it("can be left alone again, without a sync", async () => {
    await show({ download: true });
    fireEvent.click(screen.getByRole("button", { name: "Stop downloading" }));
    await waitFor(() => expect(ipc.setLocalDownload).toHaveBeenCalledWith("k1", false));
    expect(ipc.syncLocalFolder).not.toHaveBeenCalled();
  });

  it("are said to have failed when PM tried", async () => {
    await show({ download: true, cloud_only: { files: 1, bytes: 10 } });
    expect(screen.getByText(/1 file couldn’t be downloaded from iCloud/)).toBeTruthy();
  });

  it("are not mentioned where there are none, or on a folder PM never asked about", async () => {
    await show({ icloud: false, download: null });
    expect(screen.queryByText(/only in/)).toBeNull();
    cleanup();
    await show({});
    expect(screen.queryByText(/only in/)).toBeNull();
  });
});
