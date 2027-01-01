// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const desktop = vi.hoisted(() => ({ is: "windows" }));
vi.mock("../../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));
const vaultStatus = vi.fn();
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  vaultStatus: () => vaultStatus(),
}));

import { ShareVaultPanel } from "./ShareVaultPanel";

const button = () => screen.queryByRole("button", { name: "Share with other accounts…" });
afterEach(cleanup);

describe("sharing a vault, in the Developer tab", () => {
  it("is offered for a private vault on Windows alone", async () => {
    vaultStatus.mockResolvedValue({ mode: "device" });
    desktop.is = "windows";
    render(<ShareVaultPanel />);
    expect(button()).not.toBeNull();
    cleanup();
    desktop.is = "linux";
    render(<ShareVaultPanel />);
    await screen.findByText("Only PM on Windows can share a vault.");
    expect(button()).toBeNull();
  });

  it("points a shared one to Settings, where it is managed", async () => {
    desktop.is = "windows";
    vaultStatus.mockResolvedValue({ mode: "passphrase" });
    render(<ShareVaultPanel />);
    await screen.findByText(/This vault is shared/);
    expect(button()).toBeNull();
  });
});
