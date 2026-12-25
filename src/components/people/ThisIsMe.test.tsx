// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "This is me" line and its picker (#1307). Invented people only.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  peopleMePrompt: vi.fn(),
  dismissPeopleMePrompt: vi.fn(async () => {}),
  searchPeople: vi.fn(async () => []),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { ThemeProvider } from "../../theme";
import { ThisIsMe } from "./ThisIsMe";

const onChoose = vi.fn();
const run = vi.fn((write: () => Promise<unknown>) => void write());
const onGone = vi.fn();
const line = (version = 0) => (
  <ThemeProvider>
    <ThisIsMe version={version} onChoose={onChoose} run={run} onGone={onGone} />
  </ThemeProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  ipc.peopleMePrompt.mockResolvedValue({ offer: true, suggested: { id: 7, name: "Ada Byron" } });
});
afterEach(cleanup);

describe("ThisIsMe", () => {
  it("opens the picker on the contact the accounts point at, and chooses them", async () => {
    render(line());
    fireEvent.click(await screen.findByRole("button", { name: "Choose yourself" }));
    expect(screen.getByText("Ada Byron")).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "Search for yourself" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "This is me" }));
    expect(onChoose).toHaveBeenCalledWith(7);
  });

  it("says when an answer has taken the line away with the focus on it", async () => {
    for (const answer of ["Don’t ask again", "This is me"]) {
      onGone.mockClear();
      ipc.peopleMePrompt.mockResolvedValue({
        offer: true,
        suggested: { id: 7, name: "Ada Byron" },
      });
      const { rerender } = render(line());
      const opener = await screen.findByRole("button", { name: "Choose yourself" });
      opener.focus();
      if (answer === "This is me") fireEvent.click(opener);
      const button = screen.getByRole("button", { name: answer });
      button.focus();
      fireEvent.click(button);
      ipc.peopleMePrompt.mockResolvedValue({ offer: false, suggested: null });
      rerender(line(1));
      await vi.waitFor(() => expect(onGone).toHaveBeenCalledOnce());
      cleanup();
    }
  });

  it("can be dismissed for good, and says nothing when it isn't offered", async () => {
    render(line());
    fireEvent.click(await screen.findByRole("button", { name: "Don’t ask again" }));
    expect(ipc.dismissPeopleMePrompt).toHaveBeenCalledOnce();
    cleanup();
    ipc.peopleMePrompt.mockResolvedValue({ offer: false, suggested: null });
    const { container } = render(line());
    await vi.waitFor(() => expect(ipc.peopleMePrompt).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });
});
