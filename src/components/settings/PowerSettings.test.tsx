// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PowerSaving } from "../../lib/types";

const OFF: PowerSaving = {
  why: null,
  auto: false,
  level: 100,
  wait: 5,
  what: ["files", "checks", "models", "backups", "motion", "light"],
  saving: [],
  held: false,
  source: "battery",
  percent: 63,
  has_battery: true,
};
const rust = vi.hoisted(() => ({
  view: null as PowerSaving | null,
  set: vi.fn(),
  now: vi.fn(),
}));
vi.mock("../../lib/ipc", async (original) => ({
  ...(await original<typeof import("../../lib/ipc")>()),
  powerSaving: async () => rust.view,
  setPowerSaving: rust.set,
  savePowerNow: rust.now,
  getBackupSchedule: async () => ({ frequency: "weekly" }),
  getPref: async () => null,
  setPref: async () => {},
}));
vi.mock("./ModelsOnBattery", () => ({ ModelsOnBattery: () => <p>the battery rule</p> }));

import { readPowerSaving } from "../../lib/powerSaving";
import { ThemeProvider } from "../../theme";
import { PowerSign } from "../PowerSign";
import { PowerSettings } from "./PowerSettings";

const onTab = vi.fn();
async function open(view: Partial<PowerSaving> = {}, inSetup = false) {
  rust.view = { ...OFF, ...view };
  await act(() => readPowerSaving());
  render(
    <ThemeProvider>
      <PowerSign />
      <PowerSettings indexing="fast" onTab={onTab} inSetup={inSetup} />
    </ThemeProvider>,
  );
  await act(async () => {});
}
const toggle = (name: string) => screen.getByRole("switch", { name });

beforeEach(() => {
  rust.set.mockResolvedValue(undefined);
  rust.now.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings › Power", () => {
  it("is switched on by hand, and says until when", async () => {
    await open();
    expect(screen.getByText("On battery, 63% left.")).toBeTruthy();
    rust.now.mockImplementation(async () => {
      rust.view = { ...OFF, why: "you", saving: OFF.what };
    });
    fireEvent.click(toggle("Save power now"));
    expect(rust.now).toHaveBeenCalledWith(true);
    await screen.findByText("On until you switch it off. On battery, 63% left.");
    expect(screen.getByRole("status").textContent).toBe("Saving power until you switch it off");
  });

  it("offers how soon only where it starts by itself, and writes it as the battery rule does", async () => {
    await open();
    expect(screen.queryByRole("combobox", { name: "How soon" })).toBeNull();
    rust.set.mockImplementation(async (p: Partial<PowerSaving>) => {
      rust.view = { ...rust.view!, ...p };
    });
    fireEvent.click(toggle("Save power when unplugged"));
    expect(rust.set).toHaveBeenLastCalledWith({ auto: true });
    fireEvent.change(await screen.findByRole("combobox", { name: "How soon" }), {
      target: { value: "40" },
    });
    expect(rust.set).toHaveBeenLastCalledWith({ level: 40 });
    fireEvent.change(screen.getByRole("combobox", { name: "How soon" }), {
      target: { value: "any:0" },
    });
    expect(rust.set).toHaveBeenLastCalledWith({ level: 100, wait: 0 });
  });

  it("writes what is ticked", async () => {
    await open({ what: ["checks", "motion"] });
    fireEvent.click(screen.getByRole("checkbox", { name: /^Animations/ }));
    expect(rust.set).toHaveBeenLastCalledWith({ what: ["checks"] });
    fireEvent.click(screen.getByRole("checkbox", { name: /^Automatic backups/ }));
    expect(rust.set).toHaveBeenLastCalledWith({ what: expect.arrayContaining(["backups"]) });
  });

  it("puts a refused choice back and says why", async () => {
    await open();
    rust.set.mockRejectedValue("the vault is locked");
    fireEvent.click(toggle("Save power when unplugged"));
    await screen.findByText("the vault is locked");
    await waitFor(() =>
      expect(toggle("Save power when unplugged").getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("says that it was switched off for now, and that a desktop has no battery", async () => {
    await open({ auto: true, held: true });
    expect(screen.getByText(/^Off until you have plugged in once\./)).toBeTruthy();
    cleanup();
    await open({ source: "ac", has_battery: false, percent: null });
    expect(screen.getByText("PM found no battery here, so this changes nothing.")).toBeTruthy();
  });

  it("leads to the other settings that cost power, but not from setup", async () => {
    await open();
    expect(await screen.findByText("Weekly")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Change" })[0]);
    expect(onTab).toHaveBeenCalledWith("connectors", "sec-connectors-speed");
    cleanup();
    await open({}, true);
    expect(screen.queryByText("Also uses power")).toBeNull();
    expect(screen.queryByText("the battery rule")).toBeNull();
  });
});

describe("what the window does less of", () => {
  const root = document.documentElement;

  it("stops motion and light while it lasts, and keeps what the person chose", async () => {
    await open();
    expect(root.dataset.motion).toBe("full");
    rust.view = { ...OFF, why: "battery", saving: ["motion", "light"] };
    await act(() => readPowerSaving());
    expect(root.dataset.motion).toBe("off");
    expect(root.dataset.reducedMotion).toBe("on");
    expect(root.style.getPropertyValue("--pm-light")).toBe("off");
    expect(root.style.getPropertyValue("--pm-ripples")).toBe("off");
    expect(localStorage.getItem("pm:theme:motion")).toBe("full");
    expect(localStorage.getItem("pm:theme:glow")).toBe("true");
    rust.view = OFF;
    await act(() => readPowerSaving());
    expect(root.dataset.motion).toBe("full");
    expect(root.dataset.reducedMotion).toBeUndefined();
    expect(root.style.getPropertyValue("--pm-light")).toBe("on");
  });
});
