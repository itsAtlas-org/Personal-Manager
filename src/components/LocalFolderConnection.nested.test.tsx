// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One watched folder inside another takes its files in twice (#1212). PM refuses to add such a folder,
// in the backend's own words, and a pair from before is named on the inner folder's row.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalFolder } from "../lib/types";

const ipc = vi.hoisted(() => ({
  addLocalFolder: vi.fn(),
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
const dialog = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
// Stubbed so the buttons don't need the full ThemeProvider, which pulls in IPC.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { LocalFolderConnection } from "./LocalFolderConnection";

const folder = (label: string, over: Partial<LocalFolder> = {}): LocalFolder => ({
  key: label,
  path: `/invented/${label}`,
  label,
  state: "ok",
  last_synced_at: null,
  indexed: 2,
  present: true,
  exclude: [],
  inside: null,
  twice: false,
  contains: null,
  icloud: false,
  download: false,
  cloud_only: { files: 0, bytes: 0 },
  ...over,
});

/** “docs” with “work” inside it, a pair from before PM refused them. */
const pair = (outer: Partial<LocalFolder> = {}, inner: Partial<LocalFolder> = {}) => [
  folder("docs", { contains: "work", ...outer }),
  folder("work", { inside: "docs", twice: true, ...inner }),
];

/** What the Remove dialog says of the folder on row `n`. */
async function removeDialog(n: number) {
  render(<LocalFolderConnection />);
  fireEvent.click((await screen.findAllByRole("button", { name: "Remove" }))[n]);
  return (await screen.findByRole("dialog")).textContent;
}

beforeEach(() => {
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

it("says on the inner folder's row that its files are in twice, and only there", async () => {
  ipc.listLocalFolders.mockResolvedValue(pair());
  render(<LocalFolderConnection />);
  const note = await screen.findByText(/PM has its files twice/);
  expect(note.textContent).toContain("This folder is inside “docs”,");
  expect(note.textContent).toContain(
    "untick it under Choose subfolders on “docs”, then sync “docs”.",
  );
  expect(note.textContent).toContain("remove this folder from the list");
  expect(note.closest("li")?.textContent).toContain("/invented/work");
  expect(screen.getAllByText(/PM has its files twice/)).toHaveLength(1);
});

it("doesn't point to Choose subfolders on a folder whose row doesn't have it", async () => {
  ipc.listLocalFolders.mockResolvedValue(pair({ present: false }));
  render(<LocalFolderConnection />);
  const note = await screen.findByText(/PM has its files twice/);
  expect(note.textContent).toContain("untick it in “docs” once PM can reach that folder again.");
  expect(note.textContent).not.toContain("Choose subfolders");
});

it("still points to Choose subfolders when one file in the outer folder couldn't be read", async () => {
  ipc.listLocalFolders.mockResolvedValue(pair({ state: "error" }));
  render(<LocalFolderConnection />);
  const note = await screen.findByText(/PM has its files twice/);
  expect(note.textContent).toContain("untick it under Choose subfolders on “docs”");
  expect(screen.getAllByRole("button", { name: "Choose subfolders" })).toHaveLength(2);
});

it("doesn't say that nothing is watched while the list is still being read", async () => {
  let answer: (rows: LocalFolder[]) => void = () => {};
  ipc.listLocalFolders.mockReturnValue(new Promise<LocalFolder[]>((r) => (answer = r)));
  render(<LocalFolderConnection />);
  expect(screen.queryByText(/No folders tracked yet/)).toBeNull();
  answer([]);
  expect(await screen.findByText(/No folders tracked yet/)).toBeTruthy();
});

it("keeps the newest list when an older question is answered after it", async () => {
  const waiting: ((rows: LocalFolder[]) => void)[] = [];
  ipc.listLocalFolders.mockImplementation(
    () => new Promise<LocalFolder[]>((r) => void waiting.push(r)),
  );
  let changed: () => void = () => {};
  ipc.onLocalChanged.mockImplementation((heard: () => void) => {
    changed = heard;
    return Promise.resolve(() => {});
  });
  render(<LocalFolderConnection />);
  await waitFor(() => expect(waiting).toHaveLength(1));
  changed();
  await waitFor(() => expect(waiting).toHaveLength(2));
  waiting[1]([folder("docs")]);
  expect(await screen.findByText("/invented/docs")).toBeTruthy();
  waiting[0]([folder("docs"), folder("gone")]);
  await Promise.resolve();
  await waitFor(() => expect(screen.queryByText("/invented/gone")).toBeNull());
  expect(screen.getByText("/invented/docs")).toBeTruthy();
});

it("tells two folders with one name apart by their paths", async () => {
  ipc.listLocalFolders.mockResolvedValue(pair({}, { label: "docs" }));
  render(<LocalFolderConnection />);
  const note = await screen.findByText(/PM has its files twice/);
  expect(note.textContent).toContain("This folder is inside “/invented/docs”,");
  expect(note.textContent).not.toContain("“docs”");
});

it("says of a folder on its own that it can be added again", async () => {
  ipc.listLocalFolders.mockResolvedValue([folder("docs"), folder("photos")]);
  expect(await removeDialog(1)).toContain("Add the folder again to resume.");
  expect(screen.queryByText(/PM has its files twice/)).toBeNull();
});

it.each([
  ["the inner one of a pair", pair(), 1, "“docs” goes on watching the same files."],
  [
    "an inner one that is unticked in the outer",
    pair({ exclude: ["work"] }, { twice: false }),
    1,
    "PM won’t add it again while it watches that one. To watch its files again, tick it under Choose subfolders on “docs”.",
  ],
  [
    "an unticked inner one whose outer folder isn't there",
    pair({ exclude: ["work"], present: false }, { twice: false }),
    1,
    "PM won’t add it again while it watches that one.",
  ],
  [
    "the outer one of a pair",
    pair(),
    0,
    "PM goes on watching “work” inside it, and won’t add this folder again while it does.",
  ],
])("doesn't tell you to add a folder again when PM would refuse it: %s", async (...of) => {
  const [, folders, row, says] = of;
  ipc.listLocalFolders.mockResolvedValue(folders);
  const said = await removeDialog(row);
  expect(said).toContain(says);
  expect(said).not.toContain("Add the folder again");
});

it("shows no note for a folder inside another that leaves it out", async () => {
  ipc.listLocalFolders.mockResolvedValue(pair({ exclude: ["work"] }, { twice: false }));
  render(<LocalFolderConnection />);
  expect(await screen.findByText("/invented/work")).toBeTruthy();
  expect(screen.queryByText(/PM has its files twice/)).toBeNull();
});

it("shows why a folder was refused, and starts no sync for it", async () => {
  const why = "PM already watches “docs” (/invented/docs), and this folder is inside it.";
  ipc.listLocalFolders.mockResolvedValue([folder("docs")]);
  ipc.addLocalFolder.mockRejectedValue(why);
  dialog.open.mockResolvedValue("/invented/docs/work");
  render(<LocalFolderConnection />);
  fireEvent.click(await screen.findByRole("button", { name: "Add another folder" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(why));
  expect(ipc.addLocalFolder).toHaveBeenCalledWith("/invented/docs/work");
  expect(ipc.syncLocalFolder).not.toHaveBeenCalled();
});

it("shows the last sync's summary beside a folder, and drops it with the last folder", async () => {
  const last_report = {
    indexed: 3,
    updated: 0,
    removed: 0,
    skipped: 0,
    failed: 0,
    cancelled: false,
    issues: [],
    issues_truncated: false,
  };
  ipc.localFolderSyncStatus.mockResolvedValue({
    running: false,
    last_report,
    queued: [],
    queued_all: false,
  });
  ipc.listLocalFolders.mockResolvedValue([folder("docs")]);
  ipc.removeLocalFolder.mockResolvedValue(undefined);
  render(<LocalFolderConnection />);
  await screen.findByText("Sync complete.");
  ipc.listLocalFolders.mockResolvedValue([]);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Stop tracking" }));
  await screen.findByText(/No folders tracked yet/);
  expect(screen.queryByText("Sync complete.")).toBeNull();
});
