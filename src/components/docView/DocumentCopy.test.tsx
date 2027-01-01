// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Document } from "../../lib/types";

const ipc = vi.hoisted(() => ({ documentCopy: vi.fn(), saveDocumentCopy: vi.fn() }));
const dialog = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

import { DocumentCopy } from "./DocumentCopy";

const doc = (title: string) => ({ id: 7, title }) as Document;
const copy = (ext: string) => ({ kept_at: "2027-01-01T10:00:00Z", size: 3 * 1024 ** 3, ext });

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  ipc.saveDocumentCopy.mockResolvedValue(undefined);
});

test("nothing is said of a file without a copy", async () => {
  ipc.documentCopy.mockResolvedValue(null);
  const { container } = render(<DocumentCopy doc={doc("plan.txt")} />);
  await waitFor(() => expect(ipc.documentCopy).toHaveBeenCalledWith(7));
  expect(container.textContent).toBe("");
});

test("a copy is saved where the person says, under the file's own name", async () => {
  ipc.documentCopy.mockResolvedValue(copy("mp4"));
  dialog.save.mockResolvedValueOnce(null).mockResolvedValueOnce("/home/mia/film.mp4");
  render(<DocumentCopy doc={doc("film.MP4")} />);
  const button = await screen.findByRole("button", { name: "Save it as a file…" });
  fireEvent.click(button);
  await waitFor(() => expect(dialog.save).toHaveBeenCalledTimes(1));
  expect(dialog.save.mock.calls[0][0].defaultPath).toBe("film.MP4");
  expect(ipc.saveDocumentCopy).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText("Saved.");
  expect(ipc.saveDocumentCopy).toHaveBeenCalledWith(7, "/home/mia/film.mp4");
});

test("a Google Doc's copy is a Word file, and a save that fails says why", async () => {
  ipc.documentCopy.mockResolvedValue(copy("docx"));
  dialog.save.mockResolvedValue("/x");
  ipc.saveDocumentCopy.mockRejectedValue("The disk is full.");
  render(<DocumentCopy doc={doc("Summer fair: plan")} />);
  fireEvent.click(await screen.findByRole("button", { name: "Save it as a file…" }));
  await screen.findByText("The disk is full.");
  expect(dialog.save.mock.calls[0][0].defaultPath).toBe("Summer fair- plan.docx");
});
