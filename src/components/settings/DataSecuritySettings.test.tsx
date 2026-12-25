// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Data & Security, "Wipe deleted data": shows what the store says, saves a change, keeps
// the old position when the save is refused, and says what wiping does not reach.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getWipeOnDelete = vi.fn<() => Promise<boolean>>();
const setWipeOnDelete = vi.fn<(enabled: boolean) => Promise<void>>();

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  appLockStatus: () => Promise.resolve({ available: false, enabled: false }),
  dataLocations: () => Promise.resolve(null),
  getWipeOnDelete: () => getWipeOnDelete(),
  setWipeOnDelete: (enabled: boolean) => setWipeOnDelete(enabled),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ depth: "standard" }),
}));
vi.mock("../VaultCard", () => ({ VaultCard: () => null }));
vi.mock("../RemovePmData", () => ({ RemovePmData: () => null }));
vi.mock("../ExportDataDialog", () => ({ ExportDataDialog: () => null }));
vi.mock("./ConnectedApps", () => ({ ConnectedApps: () => null }));

import { DataSecuritySettings } from "./DataSecuritySettings";

const wipe = () => screen.getByRole("switch", { name: "Wipe deleted data" }) as HTMLButtonElement;

async function settings() {
  render(<DataSecuritySettings />);
  await act(async () => {});
}

beforeEach(() => {
  getWipeOnDelete.mockResolvedValue(true);
  setWipeOnDelete.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Wipe deleted data", () => {
  it("shows the store's choice and saves a change", async () => {
    await settings();
    expect(wipe().getAttribute("aria-checked")).toBe("true");
    await act(async () => void fireEvent.click(wipe()));
    expect(setWipeOnDelete).toHaveBeenCalledWith(false);
    expect(wipe().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps its position and says why when the save is refused", async () => {
    setWipeOnDelete.mockRejectedValue("the store is busy");
    await settings();
    await act(async () => void fireEvent.click(wipe()));
    expect(wipe().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("the store is busy")).toBeTruthy();
  });

  it("can't be moved before the store has answered", async () => {
    getWipeOnDelete.mockReturnValue(new Promise(() => {}));
    await settings();
    expect(wipe().disabled).toBe(true);
  });

  it("says what it doesn't cover", async () => {
    await settings();
    expect(screen.getByText(/Backups made earlier and your files are not covered/)).toBeTruthy();
    fireEvent.click(screen.getByText("What does wiping cover?"));
    expect(screen.getByText(/deleted while it was off/)).toBeTruthy();
    // The keyword index is not cleared on the minute, and the text must not say it is.
    expect(screen.getByText(/does not do one for every small delete/)).toBeTruthy();
  });
});
