// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The daily question, in its small window and on Focus.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  moodQuestion: vi.fn(),
  answerMoodQuestion: vi.fn(),
  closeMoodQuestion: vi.fn(),
  showInMainWindow: vi.fn(),
  onHealthChanged: vi.fn(),
}));
vi.mock("../../lib/ipc", async (original) => ({ ...(await original<object>()), ...ipc }));
vi.mock("../../theme", () => ({
  ThemeProvider: ({ children }: { children: unknown }) => children,
}));

import { MoodRoot } from "../../MoodRoot";
import { FocusMood } from "./FocusMood";

const ask = (day: string) => ({ day, words: ["Awful", "Low", "Okay", "Good", "Great"] });
let changed: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 2, 12, 20, 0));
  localStorage.clear();
  for (const mock of Object.values(ipc)) mock.mockReset().mockResolvedValue(undefined);
  ipc.moodQuestion.mockResolvedValue(ask("2026-03-12"));
  ipc.onHealthChanged.mockImplementation(async (cb: () => void) => {
    changed = cb;
    return () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the window", () => {
  it("keeps the mood with one press, says so, and goes by itself", async () => {
    render(<MoodRoot />);
    await screen.findByText("How was today?");
    press("Good");
    await screen.findByText("Kept.");
    expect(ipc.answerMoodQuestion).toHaveBeenCalledExactlyOnceWith("2026-03-12", 4);
    // The engine has nothing to ask any more, and the window still says what was kept.
    ipc.moodQuestion.mockResolvedValue(null);
    await act(async () => changed());
    expect(ipc.closeMoodQuestion).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(12_000));
    expect(ipc.closeMoodQuestion).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("opens the Moods tab for the rest of the day", async () => {
    render(<MoodRoot />);
    await screen.findByText("How was today?");
    press("Low");
    await screen.findByText("Kept.");
    press("Add what you did");
    expect(ipc.showInMainWindow).toHaveBeenCalledWith({ view: "moods" });
    expect(ipc.closeMoodQuestion).toHaveBeenCalledWith(false);
  });

  it("comes back in an hour when it is asked to", async () => {
    render(<MoodRoot />);
    await screen.findByText("How was today?");
    press("Ask me in an hour");
    expect(ipc.closeMoodQuestion).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("goes when the day got its mood somewhere else", async () => {
    render(<MoodRoot />);
    await screen.findByText("How was today?");
    ipc.moodQuestion.mockResolvedValue(null);
    await act(async () => changed());
    await waitFor(() => expect(ipc.closeMoodQuestion).toHaveBeenCalledExactlyOnceWith(false));
  });

  it("says when the mood wasn't kept, and still asks", async () => {
    ipc.answerMoodQuestion.mockRejectedValue("PM is locked.");
    render(<MoodRoot />);
    await screen.findByText("How was today?");
    press("Good");
    expect((await screen.findByRole("alert")).textContent).toBe("PM is locked.");
    expect(screen.getByRole("button", { name: "Good" })).toBeTruthy();
  });
});

describe("the line on Focus", () => {
  it("asks in the morning about the day before, by its name", async () => {
    vi.setSystemTime(new Date(2026, 2, 13, 9, 0));
    const open = vi.fn();
    render(<FocusMood onOpenMoods={open} />);
    await screen.findByText("How was Thursday?");
    press("Great");
    await screen.findByText("Great");
    press("Add what you did");
    expect(open).toHaveBeenCalledOnce();
    press("Done");
    expect(screen.queryByText("Great")).toBeNull();
  });

  it("is put away for that day alone", async () => {
    const { unmount } = render(<FocusMood onOpenMoods={() => {}} />);
    await screen.findByText("How was today?");
    press("Not now");
    expect(screen.queryByText("How was today?")).toBeNull();
    unmount();
    ipc.moodQuestion.mockResolvedValue(ask("2026-03-13"));
    vi.setSystemTime(new Date(2026, 2, 13, 20, 0));
    render(<FocusMood onOpenMoods={() => {}} />);
    await screen.findByText("How was today?");
  });

  it("isn't there when there is nothing to ask", async () => {
    ipc.moodQuestion.mockResolvedValue(null);
    const { container } = render(<FocusMood onOpenMoods={() => {}} />);
    await act(async () => {});
    expect(container.innerHTML).toBe("");
  });
});
