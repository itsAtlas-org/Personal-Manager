// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How sharing a vault ends, for someone who can't see the step change: PM covers the window while it
// moves the vault, and what follows the cover was drawn and never said.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VaultStatus } from "../lib/types";

const moveVault = vi.hoisted(() => vi.fn(async () => ({ warnings: [] })));
vi.mock("../lib/ipc", () => ({
  createShareableVault: vi.fn(),
  linkVaultAccount: vi.fn(),
  listLocalAccounts: vi.fn(async () => []),
  moveVault,
  suggestSharedVaultLocation: vi.fn(async () => ({ path: null, writable: true })),
  vaultFaultOf: () => null,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => "/srv/other") }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { ShareVaultWizard } from "./ShareVaultWizard";

afterEach(cleanup);

/** Open it on a vault that is shared already, pick another folder and press Continue. */
async function move() {
  const status = { mode: "passphrase", pointed_root: "/srv/pm", location: "/srv/pm" };
  render(
    <ShareVaultWizard
      open
      onClose={() => {}}
      onChanged={() => {}}
      status={status as unknown as VaultStatus}
    />,
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /folder/i })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue" })));
}

describe("ShareVaultWizard, when the vault has moved", () => {
  it("says the step that follows", async () => {
    await move();
    expect(moveVault).toHaveBeenCalledWith("/srv/other");
    expect(screen.getByRole("status").textContent).toBe("Who can open it");
  });

  it("says why it couldn't", async () => {
    moveVault.mockRejectedValueOnce("io error: Permission denied");
    await move();
    expect(screen.getByRole("alert").textContent).toBe("io error: Permission denied");
    expect(screen.getByRole("status").textContent).toBe("Where it lives");
  });
});
