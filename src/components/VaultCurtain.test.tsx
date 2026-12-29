// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The curtain over a shared vault that isn't this PM's to write: what it offers follows what the backend
// says, not what was pressed, since a request can come to nothing without anybody touching this window.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  continueHere: vi.fn(),
  forceTakeVault: vi.fn(),
  stopWaitingForVault: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import lockRs from "../../src-tauri/src/vault/lock.rs?raw";
import type { VaultLockStatus } from "../lib/types";
import { CHECKED_LONG_ENOUGH_MS, VaultCurtain } from "./VaultCurtain";

beforeEach(() =>
  Object.values(ipc).forEach((command) => command.mockReset().mockResolvedValue(null)),
);
afterEach(cleanup);

const onChange = vi.fn();
const curtain = (now: Partial<VaultLockStatus> = {}) => (
  <VaultCurtain
    status={{
      active: false,
      contended: true,
      stale: false,
      half_changed: false,
      checking: false,
      requesting: false,
      unseen: false,
      problem: null,
      other_profile: "Ramit",
      ...now,
    }}
    reason="other-active"
    onChange={onChange}
  />
);
const button = (name: string) => screen.queryByRole("button", { name });

describe("VaultCurtain", () => {
  it("offers no way in while the vault is half-changed, and does again afterwards", () => {
    const { rerender } = render(curtain({ half_changed: true }));
    expect(screen.getByText(/part-way through changing this vault/).textContent).toContain("Ramit");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Continue here to take over/)).toBeNull();
    rerender(curtain());
    expect(button("Continue here")).toBeTruthy();
  });

  it("can stop waiting, and offers the button again when the request came to nothing", async () => {
    const { rerender } = render(curtain({ requesting: true }));
    const waiting = screen.getByText(/Waiting for the other profile/);
    // An older PM there would never let go of it by itself.
    expect(waiting.textContent).toMatch(/close PM there.*older version.*updated/);
    expect(button("Continue here")).toBeNull();
    onChange.mockClear();
    fireEvent.click(button("Stop waiting")!);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(ipc.stopWaitingForVault).toHaveBeenCalledOnce();

    rerender(curtain({ problem: "The vault went to PM in the account Ada." }));
    expect(screen.getByText(/went to PM in the account Ada/)).toBeTruthy();
    expect(button("Continue here")).toBeTruthy();
  });

  it("says why a take-over failed, and that nobody has the vault then", async () => {
    ipc.continueHere.mockRejectedValue("The disk is full.");
    const { rerender } = render(curtain({ contended: false }));
    expect(screen.getByRole("heading").textContent).toContain("isn't open anywhere");
    expect(screen.queryByText(/active writer/)).toBeNull();
    onChange.mockClear();
    fireEvent.click(button("Continue here")!);
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    rerender(
      curtain({
        contended: false,
        problem: "PM couldn't take the vault over here. The disk is full.",
      }),
    );
    expect(screen.getAllByText(/The disk is full/)).toHaveLength(1);
  });

  it("has nothing to press while PM finds out whether the holder is still there, unless it can't", async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(curtain({ checking: true }));
      expect(screen.getByText(/had it last/).textContent).toContain("Ramit");
      expect(screen.queryByRole("button")).toBeNull();
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await wait(CHECKED_LONG_ENOUGH_MS - 1);
      // App asks again meanwhile, which is no new check.
      rerender(curtain({ checking: true }));
      expect(screen.queryByRole("button")).toBeNull();
      await wait(1);
      expect(button("Continue here")).toBeTruthy();
      rerender(curtain());
      rerender(curtain({ checking: true }));
      expect(screen.queryByRole("button")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives PM as long as a check takes before it offers the button", () => {
    const takes = Number(/CONFIRM_SECS: u64 = (\d+);/.exec(lockRs)?.[1]);
    expect(takes).toBeGreaterThan(0);
    // And the opening that follows, a tick or two later.
    expect(CHECKED_LONG_ENOUGH_MS).toBeGreaterThanOrEqual((takes + 5) * 1000);
  });

  it("can take a request back while the vault is half-changed", async () => {
    render(curtain({ half_changed: true, requesting: true }));
    expect(screen.getByText(/part-way through changing this vault/)).toBeTruthy();
    fireEvent.click(button("Stop waiting")!);
    await waitFor(() => expect(ipc.stopWaitingForVault).toHaveBeenCalledOnce());
  });

  it("says that it can't look, not that nobody has the vault", () => {
    render(curtain({ contended: false, unseen: true, problem: "PM couldn't see it." }));
    expect(screen.getByRole("heading").textContent).toContain("can't see who has the vault");
    expect(screen.queryByText(/isn't open anywhere|Your vault is safe/)).toBeNull();
    expect(button("Continue here")).toBeTruthy();
  });

  it("shows why the button did nothing, over what went wrong before", async () => {
    ipc.continueHere.mockRejectedValue("The folder can't be written to.");
    const { rerender } = render(curtain({ problem: "It went to Ada." }));
    fireEvent.click(button("Continue here")!);
    expect(await screen.findByText("The folder can't be written to.")).toBeTruthy();
    expect(screen.queryByText("It went to Ada.")).toBeNull();
    // PM has found out something since.
    rerender(curtain({ problem: "It went to Grace." }));
    expect(screen.getByText("It went to Grace.")).toBeTruthy();
    expect(screen.queryByText("The folder can't be written to.")).toBeNull();
  });

  it("keeps the keyboard on what there is to press, and says what has changed", async () => {
    const { rerender } = render(curtain());
    expect(document.activeElement).toBe(button("Continue here"));
    fireEvent.click(button("Continue here")!);
    await waitFor(() => expect(button("Continue here")).toBeTruthy());
    rerender(curtain({ requesting: true }));
    expect(document.activeElement).toBe(button("Stop waiting"));
    const said = screen.getByRole("status");
    expect(said.textContent).toContain("Waiting for the other profile");
    rerender(curtain({ checking: true }));
    expect(document.activeElement).toBe(screen.getByRole("heading").parentElement);
    expect(said.textContent).toContain("Checking whether the vault is free");
    expect(said.isConnected).toBe(true);
  });
});
