// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Add another account" refuses an account that is linked already, so one that is signed out, or that
// has to be asked for Sheets, signs in again with its own button, as itself.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveAccount } from "../lib/types";

const ipc = vi.hoisted(() => {
  const known: Record<string, ReturnType<typeof vi.fn>> = {};
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      target[prop] ??= /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      return target[prop];
    },
  });
});
vi.mock("../lib/ipc", () => ipc);
// What an account covers is asked for on its own, and isn't what's under test.
vi.mock("./DriveSharedDrives", () => ({ SharedDrivesManager: () => null }));
vi.mock("./OneDriveFolders", () => ({ OneDriveFolders: () => null }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { CloudDriveConnection } from "./CloudDriveConnection";

const EMAIL = "me@example.com";
const account = (over: Partial<DriveAccount> = {}): DriveAccount => ({
  id: `gdrive:${EMAIL}`,
  email: EMAIL,
  label: EMAIL,
  last_synced_at: "2026-11-26T09:14:00Z",
  state: "ok",
  indexed: 3,
  has_sheets_scope: true,
  ...over,
});
const again = [undefined, undefined, undefined, undefined, EMAIL];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

describe("signing in to Drive and OneDrive", () => {
  it("adds only an account that isn't linked", async () => {
    ipc.driveStatus.mockResolvedValue({ oauth_client_configured: true, accounts: [account()] });
    render(<CloudDriveConnection provider="google" />);
    await press("Add another account");
    await waitFor(() =>
      expect(ipc.connectDrive).toHaveBeenCalledWith(undefined, undefined, undefined, true),
    );
    expect(screen.queryByRole("button", { name: `Reconnect ${EMAIL}` })).toBeNull();
  });

  it("signs an account in again whose sync failed", async () => {
    ipc.driveStatus.mockResolvedValue({
      oauth_client_configured: true,
      accounts: [account({ state: "error" })],
    });
    render(<CloudDriveConnection provider="google" />);
    await press(`Reconnect ${EMAIL}`);
    await waitFor(() => expect(ipc.connectDrive).toHaveBeenCalledWith(...again));
  });

  it("asks for Sheets as the account that lacks them", async () => {
    ipc.driveStatus.mockResolvedValue({
      oauth_client_configured: true,
      accounts: [account({ has_sheets_scope: false })],
    });
    render(<CloudDriveConnection provider="google" />);
    await press("Reconnect for Sheets");
    await waitFor(() => expect(ipc.connectDrive).toHaveBeenCalledWith(...again));
  });

  it("does the same for OneDrive", async () => {
    ipc.oneDriveStatus.mockResolvedValue({
      oauth_client_configured: true,
      accounts: [account({ id: `onedrive:${EMAIL}`, state: "error" })],
    });
    render(<CloudDriveConnection provider="microsoft" />);
    await press(`Reconnect ${EMAIL}`);
    await waitFor(() => expect(ipc.connectOneDrive).toHaveBeenCalledWith(undefined, EMAIL));
    await press("Add another account");
    await waitFor(() => expect(ipc.connectOneDrive).toHaveBeenLastCalledWith(true));
  });
});
