// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mods disclaimer's gate (spec §1.13), in front of the Mods tab and of a running mod's own tab
// (#1213): nothing behind it shows until the backend says this device has accepted the disclaimer in
// this vault. "I understand" is `accept_mods_disclaimer`; a "Turn on" elsewhere writes the same
// record, and the next `mods://changed` lifts the gate.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetModActions } from "../../lib/modActions";
import { readShown } from "../../lib/modsDisclaimerShown";
import type { ModsChanged, ModsDisclaimerState } from "../../lib/modsTypes";

const modsDisclaimerState = vi.fn();
const acceptModsDisclaimer = vi.fn();
let changed: ((e: ModsChanged) => void) | null = null;

const vaultStatus = vi.fn();

vi.mock("../../lib/ipc", () => ({
  vaultStatus: () => vaultStatus(),
  modsDisclaimerState: () => modsDisclaimerState(),
  acceptModsDisclaimer: () => acceptModsDisclaimer(),
  onModsChanged: (h: (e: ModsChanged) => void) => {
    changed = h;
    return Promise.resolve(() => {});
  },
}));

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { ModsDisclaimerGate } from "./ModsDisclaimerGate";

const state = (accepted: boolean, problem: string | null = null): ModsDisclaimerState => ({
  accepted,
  problem,
});

function gate() {
  return render(
    <ModsDisclaimerGate>
      <p>the sections</p>
    </ModsDisclaimerGate>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetModActions();
  changed = null;
  localStorage.clear();
  vaultStatus.mockResolvedValue({ vault_id: "vault-a" });
});
afterEach(cleanup);

describe("ModsDisclaimerGate", () => {
  it("shows nothing of the tab until the backend has answered", async () => {
    let answer!: (s: ModsDisclaimerState) => void;
    modsDisclaimerState.mockReturnValue(
      new Promise<ModsDisclaimerState>((res) => {
        answer = res;
      }),
    );
    gate();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("the sections")).toBeNull();
    expect(screen.queryByRole("button", { name: "I understand" })).toBeNull();
    await act(async () => answer(state(true)));
    expect(screen.getByText("the sections")).toBeTruthy();
  });

  it("shows the sections at once to a device that has accepted", async () => {
    modsDisclaimerState.mockResolvedValue(state(true));
    gate();
    expect(await screen.findByText("the sections")).toBeTruthy();
    expect(screen.queryByText("Before you use mods")).toBeNull();
  });

  it("shows the disclaimer, and not the sections, to a device that hasn't", async () => {
    modsDisclaimerState.mockResolvedValue(state(false));
    gate();
    expect(await screen.findByRole("heading", { name: "Before you use mods" })).toBeTruthy();
    expect(screen.getByText(/Mods are small add-ons made by people/)).toBeTruthy();
    expect(screen.getByText("What PM checks.")).toBeTruthy();
    expect(screen.getByText(/can.t check\./)).toBeTruthy();
    expect(screen.queryByText("the sections")).toBeNull();
  });

  it('"I understand" accepts, reads again, and lets the sections through', async () => {
    modsDisclaimerState.mockResolvedValueOnce(state(false)).mockResolvedValue(state(true));
    acceptModsDisclaimer.mockResolvedValue(undefined);
    gate();
    fireEvent.click(await screen.findByRole("button", { name: "I understand" }));
    expect(await screen.findByText("the sections")).toBeTruthy();
    expect(acceptModsDisclaimer).toHaveBeenCalledTimes(1);
  });

  it("can't be pressed twice while it is being saved", async () => {
    modsDisclaimerState.mockResolvedValueOnce(state(false)).mockResolvedValue(state(true));
    let done!: () => void;
    acceptModsDisclaimer.mockReturnValue(
      new Promise<void>((res) => {
        done = res;
      }),
    );
    gate();
    const button = await screen.findByRole("button", { name: "I understand" });
    fireEvent.click(button);
    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(saving);
    await act(async () => done());
    expect(acceptModsDisclaimer).toHaveBeenCalledTimes(1);
  });

  it("says the backend's sentence when saving is refused, and keeps asking", async () => {
    modsDisclaimerState.mockResolvedValue(state(false));
    acceptModsDisclaimer.mockRejectedValue({ code: "locked", message: "PM is locked." });
    gate();
    fireEvent.click(await screen.findByRole("button", { name: "I understand" }));
    expect(await screen.findByText("PM is locked.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I understand" })).toBeTruthy();
    expect(screen.queryByText("the sections")).toBeNull();
  });

  it("asks again, and says why, when the backend couldn't tell whether it was accepted", async () => {
    modsDisclaimerState.mockResolvedValue(state(false, "The record couldn't be read."));
    gate();
    expect(await screen.findByText(/The record couldn.t be read\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "I understand" })).toBeTruthy();
  });

  it("is not claimed accepted when the read itself fails: the backend's words and Try again", async () => {
    modsDisclaimerState.mockRejectedValueOnce({
      code: "no-store",
      message: "Your vault is closed.",
    });
    modsDisclaimerState.mockResolvedValue(state(true));
    gate();
    expect(await screen.findByText("Your vault is closed.")).toBeTruthy();
    expect(screen.queryByText("the sections")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("the sections")).toBeTruthy();
  });

  it("reads again on mods://changed: a Turn on elsewhere counts as accepting", async () => {
    modsDisclaimerState.mockResolvedValueOnce(state(false)).mockResolvedValue(state(true));
    gate();
    await screen.findByRole("button", { name: "I understand" });
    await waitFor(() => expect(changed).not.toBeNull());
    await act(async () => changed?.({ cause: "consented" }));
    expect(await screen.findByText("the sections")).toBeTruthy();
    expect(acceptModsDisclaimer).not.toHaveBeenCalled();
  });

  describe("counting its showings (for a mod's Don't show this again)", () => {
    const A = "pm.mods.disclaimerShown.vault-a";
    const count = () => readShown(A);

    it("counts the screen once, however often it is read again or redrawn", async () => {
      modsDisclaimerState.mockResolvedValue(state(false));
      gate();
      await screen.findByRole("button", { name: "I understand" });
      await waitFor(() => expect(count().shown).toBe(1));
      await waitFor(() => expect(changed).not.toBeNull());
      await act(async () => changed?.({ cause: "consented" }));
      await act(async () => changed?.({ cause: "recovered" }));
      await act(async () => {});
      expect(modsDisclaimerState.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(count().shown).toBe(1);
    });

    it("counts once under StrictMode", async () => {
      modsDisclaimerState.mockResolvedValue(state(false));
      render(
        <StrictMode>
          <ModsDisclaimerGate>
            <p>the sections</p>
          </ModsDisclaimerGate>
        </StrictMode>,
      );
      await screen.findByRole("button", { name: "I understand" });
      await waitFor(() => expect(count().shown).toBe(1));
      await act(async () => {});
      expect(count().shown).toBe(1);
    });

    it("counts nothing while loading, once accepted, or while the read fails", async () => {
      modsDisclaimerState.mockRejectedValueOnce({ code: "no-store", message: "Closed." });
      modsDisclaimerState.mockResolvedValue(state(true));
      gate();
      await screen.findByText("Closed.");
      await act(async () => {});
      expect(count().shown).toBe(0);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("the sections");
      await act(async () => {});
      expect(count().shown).toBe(0);
    });

    it("counts it again when the disclaimer comes back (a vault that hasn't accepted)", async () => {
      modsDisclaimerState.mockResolvedValueOnce(state(false)).mockResolvedValue(state(true));
      gate();
      await screen.findByRole("button", { name: "I understand" });
      await waitFor(() => expect(count().shown).toBe(1));
      await waitFor(() => expect(changed).not.toBeNull());
      await act(async () => changed?.({ cause: "consented" }));
      await screen.findByText("the sections");
      modsDisclaimerState.mockResolvedValue(state(false));
      await act(async () => changed?.({ cause: "loaded" }));
      await screen.findByRole("button", { name: "I understand" });
      await waitFor(() => expect(count().shown).toBe(2));
    });

    it("always shows the whole text and never offers the box, whatever was chosen", async () => {
      localStorage.setItem(A, JSON.stringify({ v: 1, shown: 6, hide: true }));
      modsDisclaimerState.mockResolvedValue(state(false));
      gate();
      await screen.findByRole("button", { name: "I understand" });
      await waitFor(() => expect(count().shown).toBe(7));
      expect(screen.getByText("What PM checks.")).toBeTruthy();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(count().hide).toBe(true);
    });

    it("counts nothing, and says nothing different, when the vault can't be named", async () => {
      vaultStatus.mockResolvedValue({ vault_id: null });
      modsDisclaimerState.mockResolvedValue(state(false));
      gate();
      await screen.findByRole("button", { name: "I understand" });
      await act(async () => {});
      expect(localStorage.length).toBe(0);
    });
  });

  it("keeps the sections when a later read fails after one that said accepted", async () => {
    modsDisclaimerState.mockResolvedValueOnce(state(true));
    gate();
    await screen.findByText("the sections");
    modsDisclaimerState.mockRejectedValue({ code: "locked", message: "PM is locked." });
    await act(async () => changed?.({ cause: "loaded" }));
    expect(screen.getByText("the sections")).toBeTruthy();
  });

  it("keeps the very same sections when a later answer says it couldn't tell (a problem)", async () => {
    // The backend answers `accepted: false` WITH a problem, without throwing, when this device's
    // record can't be read for a moment: not a withdrawal, so what it guards stays mounted.
    modsDisclaimerState.mockResolvedValueOnce(state(true));
    gate();
    const before = await screen.findByText("the sections");
    modsDisclaimerState.mockResolvedValue(state(false, "PM couldn't read this device's record."));
    await act(async () => changed?.({ cause: "loaded" }));
    expect(modsDisclaimerState).toHaveBeenCalledTimes(2);
    expect(screen.getByText("the sections")).toBe(before);
    expect(screen.queryByRole("button", { name: "I understand" })).toBeNull();
  });

  it("takes the sections away when a later answer says not accepted, with no problem", async () => {
    modsDisclaimerState.mockResolvedValueOnce(state(true));
    gate();
    await screen.findByText("the sections");
    modsDisclaimerState.mockResolvedValue(state(false));
    await act(async () => changed?.({ cause: "loaded" }));
    expect(screen.queryByText("the sections")).toBeNull();
    expect(screen.getByRole("button", { name: "I understand" })).toBeTruthy();
  });

  // A mod's own tab (ModTab, #1213) puts the same gate in front of the mod's frame: nothing while the
  // first answer is on its way, and its own screens inside the mod's panel. The Mods tab passes
  // neither, and keeps its "Loading…" line and its screens as they were.
  describe("in a mod's tab", () => {
    function inTab() {
      return render(
        <ModsDisclaimerGate
          reading={null}
          shell={(screen) => <div data-testid="shell">{screen}</div>}
        >
          <p>the mod</p>
        </ModsDisclaimerGate>,
      );
    }
    const shell = () => document.querySelector("[data-testid=shell]");

    it("draws what it is given while it reads, never the Loading line", async () => {
      let answer!: (s: ModsDisclaimerState) => void;
      modsDisclaimerState.mockReturnValue(
        new Promise<ModsDisclaimerState>((res) => {
          answer = res;
        }),
      );
      const view = inTab();
      expect(view.container.textContent).toBe("");
      expect(shell()).toBeNull();
      await act(async () => answer(state(true)));
      expect(screen.getByText("the mod")).toBeTruthy();
    });

    it("puts the notice in the shell, and what it guards never", async () => {
      modsDisclaimerState.mockResolvedValueOnce(state(false)).mockResolvedValue(state(true));
      acceptModsDisclaimer.mockResolvedValue(undefined);
      inTab();
      const button = await screen.findByRole("button", { name: "I understand" });
      expect(shell()?.textContent).toContain("Before you use mods");
      expect(screen.queryByText("the mod")).toBeNull();
      fireEvent.click(button);
      await screen.findByText("the mod");
      expect(shell()).toBeNull();
    });

    it("puts a read that failed in the shell too, with Try again", async () => {
      modsDisclaimerState.mockRejectedValueOnce({ code: "locked", message: "PM is locked." });
      inTab();
      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(shell()?.contains(retry)).toBe(true);
      expect(screen.queryByText("the mod")).toBeNull();
    });
  });
});
