// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Data & Security, "App lock" on Linux: what opens PM, what is missing, that the switch is off
// and dead where nothing can check, and that it is only turned on after one check that worked.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppLockMethods, AppLockStatus } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  appLockMethods: vi.fn(),
  lockApp: vi.fn(),
  setAppLock: vi.fn(),
  setAppLockRules: vi.fn(),
  setUpAppLock: vi.fn(),
  unlockApp: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  IS_LINUX: true,
}));

import { AppLockSettings } from "./AppLockSettings";

const READY: AppLockStatus = {
  enabled: false,
  available: true,
  why_not: null,
  prove_first: true,
  locked: false,
  rules: { after_minutes: 15, with_computer: true },
};
const onChanged = vi.fn(() => Promise.resolve());
const onError = vi.fn();
const lock = () => screen.getByRole("switch", { name: "App lock" }) as HTMLButtonElement;

async function show(status: AppLockStatus | null, methods?: AppLockMethods) {
  ipc.appLockMethods.mockResolvedValue(methods ?? { fingerprint: "no_reader", face: false });
  render(<AppLockSettings status={status} onChanged={onChanged} onError={onError} />);
  await act(async () => {});
}
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("App lock on Linux", () => {
  it.each([
    [{ fingerprint: "ready", face: false }, "PM opens with your fingerprint or your password."],
    [{ fingerprint: "no_reader", face: true }, "PM opens with your face or your password."],
    [{ fingerprint: "no_reader", face: false }, /the password you sign in/],
    [{ fingerprint: "no_finger", face: false }, /Add a finger/],
    [{ fingerprint: "not_used", face: false }, /authselect enable-feature with-fingerprint/],
  ] as [AppLockMethods, string | RegExp][])("says what opens PM: %j", async (methods, text) => {
    await show(READY, methods);
    expect(screen.getByText(text)).toBeTruthy();
    expect(lock().disabled).toBe(false);
  });

  it("is turned on after the system has checked once", async () => {
    ipc.unlockApp.mockResolvedValue(true);
    await show(READY);
    await press(lock());
    expect(ipc.setAppLock).toHaveBeenCalledWith(true);
    expect(ipc.unlockApp.mock.invocationCallOrder[0]).toBeLessThan(
      ipc.setAppLock.mock.invocationCallOrder[0],
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it("stays off when the check was closed or couldn't run, and says so", async () => {
    ipc.unlockApp.mockResolvedValueOnce(false);
    await show(READY);
    await press(lock());
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining("app lock stays off"));
    ipc.unlockApp.mockRejectedValueOnce("no window to ask in");
    await press(lock());
    expect(onError).toHaveBeenLastCalledWith("no window to ask in");
    expect(ipc.setAppLock).not.toHaveBeenCalled();
  });

  it("asks for nothing when PM was opened with the lock, or when it is turned off", async () => {
    await show({ ...READY, prove_first: false });
    await press(lock());
    cleanup();
    await show({ ...READY, enabled: true });
    await press(lock());
    expect(ipc.unlockApp).not.toHaveBeenCalled();
    expect(ipc.setAppLock.mock.calls).toEqual([[true], [false]]);
  });

  it.each(["needs_setup", "no_service", "always_yes", "always_no", null] as const)(
    "is off and can't be pressed where nothing can check (%s), also when it was turned on elsewhere",
    async (why_not) => {
      await show({ ...READY, enabled: true, available: false, why_not });
      expect(lock().disabled).toBe(true);
      expect(lock().getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText(/You turned app lock on/)).toBeTruthy();
      expect(screen.queryByText("Set it up") !== null).toBe(why_not === "needs_setup");
    },
  );

  it("sets it up on a press, and says when that was refused", async () => {
    ipc.setUpAppLock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await show({ ...READY, available: false, why_not: "needs_setup" });
    await press(screen.getByText("Set it up"));
    expect(onError).toHaveBeenLastCalledWith(expect.stringContaining("cancelled"));
    await press(screen.getByText("Set it up"));
    expect(onError).toHaveBeenLastCalledWith(null);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("can't be pressed before the store has answered", async () => {
    await show(null);
    expect(lock().disabled).toBe(true);
  });
});

describe("when PM locks itself", () => {
  const ON = { ...READY, enabled: true, prove_first: false };

  it("is only asked while the lock is on and works", async () => {
    await show(READY);
    expect(screen.queryByRole("combobox")).toBeNull();
    cleanup();
    await show({ ...ON, available: false });
    expect(screen.queryByRole("button", { name: "Lock PM now" })).toBeNull();
  });

  it("changes one rule and keeps the other", async () => {
    await show(ON);
    const after = screen.getByRole("combobox", { name: "Lock when nobody uses PM" });
    expect((after as HTMLSelectElement).value).toBe("15");
    await act(async () => void fireEvent.change(after, { target: { value: "120" } }));
    expect(ipc.setAppLockRules).toHaveBeenLastCalledWith({
      after_minutes: 120,
      with_computer: true,
    });
    await press(screen.getByRole("switch", { name: "Lock with the computer" }));
    expect(ipc.setAppLockRules).toHaveBeenLastCalledWith({
      after_minutes: 15,
      with_computer: false,
    });
  });

  it("locks at once when asked", async () => {
    ipc.lockApp.mockResolvedValue(true);
    await show(ON);
    await press(screen.getByRole("button", { name: "Lock PM now" }));
    expect(ipc.lockApp).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(null);
    expect(onError).toHaveBeenCalledOnce();
  });
});
