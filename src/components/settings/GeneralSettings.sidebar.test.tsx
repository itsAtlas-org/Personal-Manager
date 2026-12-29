// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > General's "Sidebar tabs" row, the way back from what was done on the tabs themselves.
// Bobby, asking for the hold-and-drag reorder: "the setting reset to defaut should do its job too".
// An order alone is something to reset: both Reset sidebar placement and Reset General are offered
// for it, and each puts the tabs back in their shipped order.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  vaultStatus: () => Promise.resolve({ vault_id: "vault-a" }),
  getPref: () => Promise.resolve(null),
  setPref: () => Promise.resolve(),
  getSettings: () => Promise.resolve({ time_zone: "UTC" }),
  setBriefingWindowVisible: () => Promise.resolve(),
  modsDisclaimerState: () => Promise.resolve({ accepted: false, problem: null }),
  onModsChanged: () => Promise.resolve(() => {}),
}));
vi.mock("./TrayIconRow", () => ({ TrayIconRow: () => null }));
vi.mock("./OpenAnywhereSettings", () => ({ OpenAnywhereSettings: () => null }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    setSystem: () => {},
    mode: "dark",
    modePref: "dark",
    setModePref: () => {},
    modeSource: "pref",
    modeCoords: null,
    modeNextChange: null,
    autoLocation: true,
    setAutoLocation: () => {},
    depth: "standard",
    setDepth: () => {},
    accent: "ink",
    setAccent: () => {},
    fontScale: 1,
    setFontScale: () => {},
    modelsVisible: true,
    setModelsVisible: () => {},
    appearanceIsDefault: true,
    resetAppearance: () => {},
  }),
}));

import { NAV_PLACEMENT_KEY, writeNavPlacement } from "../../lib/nav";
import { GeneralSettings } from "./GeneralSettings";

const resetSidebar = () =>
  screen.getByRole("button", { name: "Reset sidebar placement" }) as HTMLButtonElement;
const resetGeneral = () =>
  screen.getByRole("button", { name: "Reset to defaults" }) as HTMLButtonElement;

async function general() {
  render(<GeneralSettings onRunSetup={() => {}} />);
  await act(async () => {});
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Sidebar tabs", () => {
  it("says the tabs can be dragged, and offers nothing to reset while none were", async () => {
    await general();
    expect(screen.getByText(/hold it for a second and drag it to a new place/)).toBeTruthy();
    expect(resetSidebar().disabled).toBe(true);
    expect(resetGeneral().disabled).toBe(true);
  });

  it("offers Reset sidebar placement for an order alone, as soon as it's written", async () => {
    await general();
    act(() => writeNavPlacement({ hidden: [], pinned: [], order: ["mods", "focus"] }));
    expect(resetSidebar().disabled).toBe(false);
    expect(resetGeneral().disabled).toBe(false);
    fireEvent.click(resetSidebar());
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBeNull();
    expect(resetSidebar().disabled).toBe(true);
  });

  it("puts the order back with Reset General too", async () => {
    writeNavPlacement({ hidden: [], pinned: [], order: ["mods", "focus"] });
    await general();
    fireEvent.click(resetGeneral());
    expect(await screen.findByText(/in their original order/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Reset" }));
    await act(async () => {});
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBeNull();
    expect(resetSidebar().disabled).toBe(true);
  });
});

describe("Run setup again", () => {
  it("says what stays, and hands over to setup", async () => {
    const onRunSetup = vi.fn();
    render(<GeneralSettings onRunSetup={onRunSetup} />);
    await act(async () => {});
    expect(screen.getByText(/Your vault, files and anything saved stay as they are/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Run setup again" }));
    expect(onRunSetup).toHaveBeenCalledOnce();
  });
});
