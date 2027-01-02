// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in a Notion export: what is in it is shown first and all ticked, it goes on without the window, and
// what didn't come is named. Invented pages only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NotionOutcome, NotionProgress, NotionStatus } from "../../lib/types";

const heard = vi.hoisted(() => ({ tell: () => {} }));
const ipc = vi.hoisted(() => ({
  notionStatus: vi.fn(),
  pickNotionExport: vi.fn(async () => true),
  bringFromNotion: vi.fn(async () => {}),
  stopNotion: vi.fn(async () => {}),
  discardNotionExport: vi.fn(async () => {}),
  chooseNotionFolder: vi.fn(async () => true),
  onNotionChanged: vi.fn(async (tell: () => void) => {
    heard.tell = tell;
    return () => {};
  }),
}));
vi.mock("../../lib/ipc", () => ipc);

import { NotionDialog } from "./NotionDialog";

const PROGRESS: NotionProgress = {
  done: 0,
  known: 0,
  now: null,
  added: 0,
  same: 0,
  inside: 0,
  pictures: 0,
  files: 0,
  failed: [],
  failed_in_all: 0,
  missed: 0,
  missed_in: [],
};
const IDLE: NotionStatus = {
  doing: "nothing",
  read: 0,
  of: 0,
  progress: PROGRESS,
  trouble: null,
  export: null,
  last: null,
  folder: "/home/ada/Documents/Notion files",
};
const page = (n: number, title: string, documents: number, there: number, rows = 0) => ({
  n,
  title,
  database: false,
  documents,
  there,
  rows,
});
const FOUND: NotionStatus = {
  ...IDLE,
  export: {
    id: "e1",
    pages: [page(4, "Recipes", 2, 2), page(0, "Trip", 12, 5, 3), page(9, "Diary", 1, 0)],
    unnamed: 1,
  },
};
const last = (more: Partial<NotionOutcome>, progress: Partial<NotionProgress>): NotionOutcome => ({
  ended: "done",
  at: "2026-05-01T10:00:00.000Z",
  why: null,
  ...more,
  progress: { ...PROGRESS, ...progress },
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const open = async (status: NotionStatus, onClose = vi.fn()) => {
  ipc.notionStatus.mockResolvedValue(status);
  const shown = render(<NotionDialog onClose={onClose} />);
  await act(async () => {});
  return { ...shown, onClose };
};
/** Rust says that something changed. */
const now = (status: NotionStatus) =>
  act(async () => {
    ipc.notionStatus.mockResolvedValue(status);
    heard.tell();
  });

it("says how to get the file, and takes a file or a folder", async () => {
  await open(IDLE);
  expect(screen.getByText(/has no connection to Notion/)).toBeTruthy();
  await act(async () => fireEvent.click(button("Choose the file")));
  expect(ipc.pickNotionExport).toHaveBeenLastCalledWith(false);
  await act(async () => fireEvent.click(button("Choose a folder…")));
  expect(ipc.pickNotionExport).toHaveBeenLastCalledWith(true);
  await now({ ...IDLE, doing: "reading", read: 3, of: 1200 });
  expect(screen.getByText("PM reads what is in the export: 3 of 1,200 pages.")).toBeTruthy();
  await now({ ...IDLE, trouble: "PM found no pages in that file." });
  expect(screen.getByText("PM found no pages in that file.")).toBeTruthy();
  expect(button("Choose the file")).toBeTruthy();
});

it("ticks all that isn't in PM, and brings what is ticked", async () => {
  await open(FOUND);
  expect(box(/Recipes/).disabled).toBe(true);
  expect(box(/Recipes/).checked).toBe(false);
  expect(box(/Trip/).checked && box(/Diary/).checked).toBe(true);
  expect(screen.getByText("12 documents, 3 rows in tables, 5 in PM already")).toBeTruthy();
  expect(screen.getByText(/1 file in the export is on none of its pages/)).toBeTruthy();
  expect(screen.getByText("/home/ada/Documents/Notion files")).toBeTruthy();
  fireEvent.click(box(/Diary/));
  expect(box(/Diary/).checked).toBe(false);
  fireEvent.click(box(/Diary/));
  fireEvent.click(box(/Trip/));
  await act(async () => fireEvent.click(button("Bring into PM")));
  expect(ipc.bringFromNotion).toHaveBeenCalledWith("e1", [9]);
  fireEvent.click(box(/Diary/));
  expect(button("Bring into PM").disabled).toBe(true);
});

it("goes on without the window, and can be stopped", async () => {
  const progress = { ...PROGRESS, done: 2, known: 8, now: "Packing" };
  const { onClose, unmount } = await open({ ...IDLE, doing: "bringing", progress });
  expect(screen.getByText("Bringing in pages: 2 of 8.")).toBeTruthy();
  expect(screen.getByText("Packing")).toBeTruthy();
  fireEvent.click(button("Stop after this page"));
  expect(ipc.stopNotion).toHaveBeenCalled();
  expect(button("Stopping after this page…").disabled).toBe(true);
  fireEvent.click(button("Close"));
  expect(onClose).toHaveBeenCalled();
  unmount();
  expect(ipc.discardNotionExport).toHaveBeenCalled();
});

it("says what came, and names what didn't", async () => {
  await open({ ...IDLE, doing: "bringing", progress: { ...PROGRESS, known: 3 } });
  const named = (title: string, why: string | null = null) => ({ title, doc: null, why });
  await now({
    ...IDLE,
    last: last(
      {},
      {
        added: 2,
        same: 1,
        pictures: 4,
        missed: 1,
        missed_in: [named("Trip")],
        failed: [named("Diary", "It is too long.")],
        failed_in_all: 1,
      },
    ),
  });
  expect(screen.getByText("Import finished")).toBeTruthy();
  expect(screen.getByText("2 new documents, 1 in PM already, 4 pictures")).toBeTruthy();
  fireEvent.click(screen.getByText("1 page couldn’t be brought"));
  expect(screen.getByText(/It is too long/)).toBeTruthy();
  fireEvent.click(screen.getByText(/1 file isn’t in the export/));
  expect(screen.getByText("Trip")).toBeTruthy();
  expect(button("Done")).toBeTruthy();
});

it("says that a run was cut off when it is opened again", async () => {
  await open({ ...IDLE, last: last({ ended: "closed" }, {}) });
  expect(screen.getByText(/because PM was closed/)).toBeTruthy();
  expect(screen.getByText(/Nothing comes twice/)).toBeTruthy();
  expect(button("Choose the file")).toBeTruthy();
});
