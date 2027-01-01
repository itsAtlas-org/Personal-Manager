// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the copies' settings save, and when they ask first: before a download of everything, with its size,
// and before copies are deleted.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CopySettings, FileCopies } from "../lib/types";

const ipc = vi.hoisted(() => ({
  fileCopies: vi.fn(),
  setFileCopies: vi.fn(),
  deleteFileCopies: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { DriveCopies } from "./DriveCopies";

const ACCOUNT = "gdrive:me@example.com";
const DRIVE = { account: ACCOUNT, place: "Google Drive", company: "Google", shared: true };
const MB = 1024 * 1024;
const SETTINGS: CopySettings = {
  keep: "opened",
  largest_mb: 25,
  media: false,
  shared: false,
  space_mb: 5120,
  gone: "a_month",
  both_changed: "join",
  turn: false,
  earlier: "a_month",
};
const copies = (
  sizes: Partial<FileCopies["sizes"]> = {},
  settings: Partial<CopySettings> = {},
  on_battery = false,
): FileCopies => ({
  settings: { ...SETTINGS, ...settings },
  sizes: {
    kept: { files: 0, bytes: 0 },
    everything: { files: 1200, bytes: 3072 * MB },
    unknown: 0,
    too_large: 0,
    media: 0,
    shared: 0,
    waiting: 0,
    no_room: 0,
    refused: 0,
    ...sizes,
  },
  on_battery,
});

const keep = () => screen.findByRole("combobox", { name: "Keep copies of" });
const choose = async (value: CopySettings["keep"]) =>
  fireEvent.change(await keep(), { target: { value } });
const press = (within_: HTMLElement, name: string) =>
  fireEvent.click(within(within_).getByRole("button", { name }));

beforeEach(() => {
  ipc.setFileCopies.mockImplementation(async (_: string, settings: CopySettings) =>
    copies({}, settings),
  );
  ipc.deleteFileCopies.mockResolvedValue(copies());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("the copies PM keeps of a Drive account", () => {
  it("saves a change as it is made", async () => {
    ipc.fileCopies.mockResolvedValue(copies());
    render(<DriveCopies {...DRIVE} />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Largest file" }), {
      target: { value: "100" },
    });
    await waitFor(() =>
      expect(ipc.setFileCopies).toHaveBeenCalledWith(ACCOUNT, { ...SETTINGS, largest_mb: 100 }),
    );
  });

  it("asks what becomes of a document that both sides changed, copies or not", async () => {
    ipc.fileCopies.mockResolvedValue(copies({}, { keep: "nothing" }));
    render(<DriveCopies {...DRIVE} />);
    const box = (name: RegExp) => screen.findByRole("combobox", { name });
    fireEvent.change(await box(/change the same document/), { target: { value: "ask" } });
    await waitFor(() =>
      expect(ipc.setFileCopies).toHaveBeenLastCalledWith(ACCOUNT, {
        ...SETTINGS,
        keep: "nothing",
        both_changed: "ask",
      }),
    );
    fireEvent.change(await box(/before my edits/), { target: { value: "for_good" } });
    await waitFor(() =>
      expect(ipc.setFileCopies).toHaveBeenLastCalledWith(
        ACCOUNT,
        expect.objectContaining({ both_changed: "ask", earlier: "for_good" }),
      ),
    );
  });

  it("says what everything would take before it keeps everything", async () => {
    ipc.fileCopies.mockResolvedValue(copies());
    render(<DriveCopies {...DRIVE} />);
    await choose("everything");
    const ask = await screen.findByRole("dialog");
    expect(ipc.fileCopies).toHaveBeenLastCalledWith(ACCOUNT, { ...SETTINGS, keep: "everything" });
    expect(ask.textContent).toContain("1,200 files, about 3.0 GB");
    expect(ask.textContent).not.toContain("You allow");
    expect(ipc.setFileCopies).not.toHaveBeenCalled();
    press(ask, "Keep everything");
    await waitFor(() =>
      expect(ipc.setFileCopies).toHaveBeenCalledWith(ACCOUNT, { ...SETTINGS, keep: "everything" }),
    );
  });

  it("says when everything is more than it may take", async () => {
    ipc.fileCopies.mockResolvedValue(
      copies({ everything: { files: 9000, bytes: 9 * 1024 * MB }, unknown: 4 }),
    );
    render(<DriveCopies {...DRIVE} />);
    await choose("everything");
    const ask = await screen.findByRole("dialog");
    expect(ask.textContent).toContain("You allow 5.0 GB");
    expect(ask.textContent).toContain("4 files of unknown size");
  });

  it("asks before it deletes what is there", async () => {
    ipc.fileCopies.mockResolvedValue(copies({ kept: { files: 3, bytes: 12 * MB } }));
    render(<DriveCopies {...DRIVE} />);
    await choose("nothing");
    const ask = await screen.findByRole("dialog");
    expect(ask.textContent).toContain("3 files (12 MB)");
    expect(ipc.setFileCopies).not.toHaveBeenCalled();
    press(ask, "Delete the copies");
    await waitFor(() =>
      expect(ipc.setFileCopies).toHaveBeenCalledWith(ACCOUNT, { ...SETTINGS, keep: "nothing" }),
    );
  });

  it("stops without asking when there is nothing to delete", async () => {
    ipc.fileCopies.mockResolvedValue(copies());
    render(<DriveCopies {...DRIVE} />);
    await choose("nothing");
    await waitFor(() => expect(ipc.setFileCopies).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Largest file" })).toBeNull();
  });

  it("deletes the copies and keeps the settings", async () => {
    ipc.fileCopies.mockResolvedValue(copies({ kept: { files: 1, bytes: MB } }));
    render(<DriveCopies {...DRIVE} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete these copies" }));
    press(await screen.findByRole("dialog"), "Delete the copies");
    await waitFor(() => expect(ipc.deleteFileCopies).toHaveBeenCalledWith(ACCOUNT));
    expect(ipc.setFileCopies).not.toHaveBeenCalled();
  });

  it("says what is left out, what is to come and what didn't fit", async () => {
    ipc.fileCopies.mockResolvedValue(
      copies(
        { kept: { files: 2, bytes: MB }, too_large: 1, media: 5, waiting: 7, no_room: 3 },
        { keep: "everything" },
        true,
      ),
    );
    render(<DriveCopies {...DRIVE} />);
    await keep();
    const text = document.body.textContent;
    expect(text).toContain("On this computer: 2 files, 1 MB.");
    expect(text).toContain(
      "7 files still to come. PM waits while this computer is on battery or PM saves power.",
    );
    expect(text).toContain("Left out: 1 too large, 5 pictures and videos.");
    expect(text).toContain("no room for 3 files");
  });

  it("looks again while files are to come", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ipc.fileCopies.mockResolvedValueOnce(copies({ waiting: 1 })).mockResolvedValue(copies());
    render(<DriveCopies {...DRIVE} />);
    await keep();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(ipc.fileCopies).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(ipc.fileCopies).toHaveBeenCalledTimes(2);
  });

  it("speaks of the place the files are in, and only offers what PM reads there", async () => {
    ipc.fileCopies.mockResolvedValue(copies());
    const one = { account: "onedrive:me@example.com", place: "OneDrive", company: "Microsoft" };
    const { container } = render(<DriveCopies {...one} shared={false} />);
    await keep();
    expect(ipc.fileCopies).toHaveBeenCalledWith("onedrive:me@example.com");
    expect(container.textContent).toContain("When a file is deleted in OneDrive");
    expect(container.textContent).not.toMatch(/Google|shared with me/);
  });
});
