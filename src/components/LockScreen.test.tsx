// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The launch lock prompts by itself ONCE, when it appears. The app behind it re-renders while it is up
// (status polls, the updater, the mod list) and passes a new `onUnlocked` function each time; that
// must not bring the OS prompt back after the person dismissed it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const unlockApp = vi.hoisted(() => vi.fn());
const openWithoutVerifying = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../lib/ipc", () => ({
  unlockApp: () => unlockApp(),
  openWithoutVerifying: () => openWithoutVerifying(),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import { LockScreen } from "./LockScreen";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the launch lock screen", () => {
  it("prompts once by itself, however often the app behind it re-renders", async () => {
    unlockApp.mockResolvedValue(false); // the person dismissed the OS prompt
    const first = vi.fn();
    const view = render(<LockScreen onUnlocked={first} />);
    expect(
      await screen.findByText("Verification was cancelled. Try again to continue."),
    ).toBeTruthy();
    expect(unlockApp).toHaveBeenCalledTimes(1);
    // A dismissed prompt never offers the way in without verifying.
    expect(screen.queryByRole("button", { name: "Open without verifying" })).toBeNull();

    // The app re-renders behind the lock, each time with a new function, as an inline arrow is.
    for (let i = 0; i < 5; i++) {
      view.rerender(<LockScreen onUnlocked={() => {}} />);
      await act(async () => {});
    }
    expect(unlockApp).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Verification was cancelled. Try again to continue.")).toBeTruthy();

    // Unlock is the way to try again, and a success calls the function the app passed LAST.
    const latest = vi.fn();
    view.rerender(<LockScreen onUnlocked={latest} />);
    unlockApp.mockResolvedValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await act(async () => {});
    expect(unlockApp).toHaveBeenCalledTimes(2);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("offers the way in only when the device cannot verify at all", async () => {
    unlockApp.mockRejectedValue(new Error("no verifier on this device"));
    const onUnlocked = vi.fn();
    const view = render(<LockScreen onUnlocked={onUnlocked} />);
    expect(await screen.findByText("Couldn't verify on this device.")).toBeTruthy();
    // A re-render with a new function does not try again here either.
    view.rerender(<LockScreen onUnlocked={() => onUnlocked()} />);
    await act(async () => {});
    expect(unlockApp).toHaveBeenCalledTimes(1);
    // Rust has the last word: it refuses where the system could have asked.
    openWithoutVerifying.mockRejectedValueOnce("PM stays locked.");
    const anyway = () =>
      act(
        async () =>
          void fireEvent.click(screen.getByRole("button", { name: "Open without verifying" })),
      );
    await anyway();
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(screen.getByText("PM stays locked.")).toBeTruthy();
    await anyway();
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });

  it("waits for a press when PM locked itself: nobody may be there", async () => {
    unlockApp.mockResolvedValue(true);
    const onUnlocked = vi.fn();
    render(<LockScreen again onUnlocked={onUnlocked} />);
    await act(async () => {});
    expect(unlockApp).not.toHaveBeenCalled();
    const unlock = screen.getByRole("button", { name: "Unlock" });
    expect(document.activeElement).toBe(unlock);
    await act(async () => void fireEvent.click(unlock));
    expect(onUnlocked).toHaveBeenCalledOnce();
  });
});
