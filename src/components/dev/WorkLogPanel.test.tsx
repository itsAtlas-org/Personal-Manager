// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkLog } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  workLogState: vi.fn(),
  chooseWorkLog: vi.fn(),
  readWorkLog: vi.fn(),
  stopWorkLog: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { WorkLogPanel } from "./WorkLogPanel";

const LINK = "https://docs.google.com/document/d/abc/edit";
const LOG: WorkLog = {
  file: "gdrive-file:abc",
  document: { id: 4, title: "Claude daily work log" },
  app: "Claude",
  updated: "2026-12-29T21:45:00+00:00",
  read_at: "2026-12-29T22:00:00+00:00",
  lines: [
    { part: "finished", text: "Poster: **colours** picked." },
    { part: "waiting", text: "Boat: choose the sail.", since: "2025-12-27" },
  ],
  remembered: 7,
  remembered_since: "2025-12-20",
  age: null,
  error: null,
};

beforeEach(() => {
  ipc.workLogState.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Work in other AI apps", () => {
  it("reads the document at a link, and shows its lines as plain text, what waits first", async () => {
    ipc.chooseWorkLog.mockResolvedValue([LOG]);
    render(<WorkLogPanel />);
    const field = await screen.findByLabelText("Link to the document");
    fireEvent.change(field, { target: { value: LINK } });
    fireEvent.click(screen.getByRole("button", { name: "Use this document" }));

    await screen.findByText("Claude daily work log");
    expect(ipc.chooseWorkLog).toHaveBeenCalledWith(LINK);
    const headings = screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent);
    expect(headings).toEqual(["Waiting on you", "Finished"]);
    screen.getByText("Poster: **colours** picked.");
    screen.getByText("27-12-2025");
    screen.getByText("20-12-2025");
  });

  it("keeps the link when PM doesn't have the document", async () => {
    ipc.chooseWorkLog.mockRejectedValue("PM doesn't have that document yet.");
    render(<WorkLogPanel />);
    const field = await screen.findByLabelText<HTMLInputElement>("Link to the document");
    fireEvent.change(field, { target: { value: LINK } });
    fireEvent.click(screen.getByRole("button", { name: "Use this document" }));
    await screen.findByText("PM doesn't have that document yet.");
    expect(field.value).toBe(LINK);
  });

  it("says why the last try failed, with the last text still there, and stops", async () => {
    ipc.workLogState.mockResolvedValue([{ ...LOG, error: "You are offline." }]);
    ipc.stopWorkLog.mockResolvedValue([]);
    render(<WorkLogPanel />);
    await screen.findByText(/You are offline\./);
    screen.getByText("Boat: choose the sail.");
    fireEvent.click(screen.getByRole("button", { name: /^Stop and forget/ }));
    await waitFor(() => screen.getByLabelText("Link to the document"));
    expect(ipc.stopWorkLog).toHaveBeenCalledWith(LOG.file);
  });

  it("offers no reading of a document that has left PM", async () => {
    ipc.workLogState.mockResolvedValue([{ ...LOG, document: null, lines: [], updated: null }]);
    render(<WorkLogPanel />);
    await screen.findByText("PM no longer has this document.");
    expect(screen.queryByRole("button", { name: /^Read now/ })).toBeNull();
    screen.getByRole("button", { name: /^Stop and forget/ });
  });

  it("has a log for each app, read and stopped by itself", async () => {
    const other: WorkLog = { ...LOG, file: "gdrive-file:def", app: "Gemini" };
    ipc.workLogState.mockResolvedValue([LOG, other]);
    ipc.readWorkLog.mockResolvedValue([LOG, other]);
    render(<WorkLogPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Read now: Gemini" }));
    expect(ipc.readWorkLog).toHaveBeenCalledWith("gdrive-file:def");
    expect(screen.queryByLabelText("Link to the document")).toBeNull();
    await waitFor(() => screen.getByRole("button", { name: "Read now: Claude" }));
    fireEvent.click(screen.getByRole("button", { name: "Add another app" }));
    screen.getByLabelText("Link to the document");
  });

  it("copies the prompt for the chosen app, and waits for the name of another one", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<WorkLogPanel />);
    const app = await screen.findByLabelText("Which app");
    fireEvent.change(app, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(writeText.mock.calls[0][0]).toContain("Write its first line: Work in Gemini\n");
    await screen.findByText("Copied ✓");

    fireEvent.change(app, { target: { value: "3" } });
    const copy = screen.getByRole<HTMLButtonElement>("button", { name: /^Cop/ });
    expect(copy.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("The app's name"), { target: { value: "Mistral" } });
    fireEvent.click(copy);
    expect(writeText.mock.calls[1][0]).toContain("Work in Mistral\n");
  });
});
