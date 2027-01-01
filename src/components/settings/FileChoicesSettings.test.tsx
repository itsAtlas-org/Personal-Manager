// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Search > Your files: what PM reads and keeps of files. The numbers it shows are what somebody
// chooses by, so they are checked with the choice they belong to.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  fileChoices: vi.fn(),
  setFileChoices: vi.fn(),
  installOptionalOcr: vi.fn(),
  onOcrInstall: vi.fn(),
  onReadingAgain: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import type { FileChoices, FileReadingChoices, ReadingAgain } from "../../lib/types";
import { FileChoicesSettings } from "./FileChoicesSettings";

const UNSET: FileReadingChoices = { scans: true, photos: true, sheet_rows: true, keep: "words" };
// Each number is its place, so a mixed-up one shows.
const FOUND = [
  [
    [10, 11, 12],
    [20, 21, 22],
  ],
  [
    [30, 31, 32],
    [40, 41, 42],
  ],
];
let state: FileChoices;
let sayAgain: (progress: ReadingAgain) => void;

const words = () => document.body.textContent!.replace(/\s+/g, " ");
const press = (role: "button" | "switch", name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole(role, { name })));
const open = async () => {
  render(<FileChoicesSettings />);
  await act(async () => {});
};

beforeEach(() => {
  vi.resetAllMocks();
  state = {
    choices: UNSET,
    unset: UNSET,
    found: FOUND,
    can_read_scans: true,
    connected_files: 3,
    reading_again: { running: false, done: 0, total: 0 },
  };
  ipc.fileChoices.mockImplementation(async () => state);
  ipc.setFileChoices.mockImplementation(
    async (choices: FileReadingChoices) => void (state = { ...state, choices }),
  );
  ipc.installOptionalOcr.mockImplementation(
    async () => void (state = { ...state, can_read_scans: true }),
  );
  ipc.onOcrInstall.mockResolvedValue(() => {});
  ipc.onReadingAgain.mockImplementation(async (handler: typeof sayAgain) => {
    sayAgain = handler;
    return () => {};
  });
});
afterEach(cleanup);

describe("Settings > Search > Your files: reading and keeping", () => {
  it("says how well these choices find things, and how each other one would", async () => {
    await open();
    expect(words()).toContain("finds the right passage for about 41 of 100 questions");
    expect(words()).toContain("Without scanned PDFs: about 21 of 100");
    expect(words()).toContain("Without the rows of Google Sheets: about 31 of 100");
    expect(words()).toContain("Keeping “Only a summary”: about 40 of 100");
    expect(words()).toContain("Keeping “The whole text”: about 42 of 100");
    expect(words()).toContain("An estimate, measured on made-up files");
  });

  it("stores each choice with the others as they are, and its numbers follow", async () => {
    await open();
    await press("switch", "Read scanned PDFs");
    expect(ipc.setFileChoices).toHaveBeenLastCalledWith({ ...UNSET, scans: false });
    expect(words()).toContain("about 21 of 100 questions");
    expect(words()).toContain("With scanned PDFs: about 41 of 100");
    await press("button", "The whole text");
    expect(ipc.setFileChoices).toHaveBeenLastCalledWith({ ...UNSET, scans: false, keep: "text" });
    expect(words()).toContain("about 22 of 100 questions");
    await press("switch", "Read the rows of Google Sheets");
    expect(words()).toContain("about 12 of 100 questions");
  });

  it("says plainly what the words that are kept can give away", async () => {
    await open();
    expect(words()).toContain(
      "somebody with the key to PM's database could piece much of the text together",
    );
  });

  it("goes back to what is stored when a choice can't be", async () => {
    ipc.setFileChoices.mockRejectedValue("The vault is read-only.");
    await open();
    await press("button", "Only a summary");
    expect(words()).toContain("The vault is read-only.");
    expect(words()).toContain("about 41 of 100 questions");
  });

  it("reads photos or not, which changes none of the numbers", async () => {
    await open();
    await press("switch", "Read text in photos");
    expect(ipc.setFileChoices).toHaveBeenLastCalledWith({ ...UNSET, photos: false });
    expect(words()).toContain("about 41 of 100 questions");
  });

  it("offers the text recognition only where scans or photos are to be read without it", async () => {
    state = { ...state, can_read_scans: false };
    await open();
    expect(words()).toContain("about 21 of 100 questions");
    expect(words()).toContain("With scanned PDFs: about 41 of 100");
    await press("button", "Download");
    expect(words()).toContain("about 41 of 100 questions");
    expect(ipc.installOptionalOcr).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();

    cleanup();
    state = { ...state, can_read_scans: false, choices: { ...UNSET, scans: false } };
    await open();
    expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
    await press("switch", "Read text in photos");
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("says how far reading the files again is, while it runs", async () => {
    await open();
    expect(words()).not.toContain("Reading your connected files again");
    act(() => sayAgain({ running: true, done: 1, total: 3 }));
    expect(words()).toContain("Reading your connected files again: 1 of 3");
    act(() => sayAgain({ running: false, done: 0, total: 0 }));
    expect(words()).not.toContain("Reading your connected files again");
  });
});
