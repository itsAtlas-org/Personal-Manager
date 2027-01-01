// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Add another account" refuses an account that is linked already, so one that is signed out, or that
// has to be asked for Sheets, signs in again with its own button, as itself.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import { onDocumentsLeft } from "../lib/documentWrites";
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

describe("disconnecting, with documents that stay in step with files there", () => {
  const parted = [
    { id: 4, title: "Garden plan", unsent: false },
    { id: 9, title: "Seed list", unsent: true },
  ];
  const ask = async (provider: "google" | "microsoft" = "google") => {
    const id = `${provider === "google" ? "gdrive" : "onedrive"}:${EMAIL}`;
    const status = { oauth_client_configured: true, accounts: [account({ id })] };
    ipc.driveStatus.mockResolvedValue(status);
    ipc.oneDriveStatus.mockResolvedValue(status);
    ipc.disconnectDrive.mockResolvedValue(undefined);
    ipc.disconnectOneDrive.mockResolvedValue(undefined);
    render(<CloudDriveConnection provider={provider} />);
    await press("Disconnect");
    await waitFor(() => expect(ipc.documentsPartedBy).toHaveBeenCalledWith(id));
    return within(screen.getByRole("dialog"));
  };
  const button = (dialog: ReturnType<typeof within>, name: string) =>
    dialog.findByRole("button", { name }) as Promise<HTMLButtonElement>;

  it("asks nothing when there are none", async () => {
    ipc.documentsPartedBy.mockResolvedValue([]);
    const dialog = await ask();
    await waitFor(async () => expect((await button(dialog, "Disconnect")).disabled).toBe(false));
    expect(dialog.queryByRole("radio")).toBeNull();
    fireEvent.click(await button(dialog, "Disconnect"));
    await waitFor(() => expect(ipc.disconnectDrive).toHaveBeenCalledWith(EMAIL));
    expect(ipc.deletePartedDocuments).not.toHaveBeenCalled();
  });

  it("waits until it knows, names them, and keeps them unless told otherwise", async () => {
    let answer!: (docs: typeof parted) => void;
    ipc.documentsPartedBy.mockReturnValue(new Promise((done) => (answer = done)));
    const dialog = await ask();
    expect((await button(dialog, "Disconnect")).disabled).toBe(true);
    answer(parted);
    expect(await dialog.findByText("Garden plan")).toBeTruthy();
    expect(dialog.getByText("1 of them has changes that aren’t in Google Drive yet.")).toBeTruthy();
    expect((dialog.getByRole("radio", { name: /Keep them/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(await button(dialog, "Disconnect"));
    await waitFor(() => expect(ipc.disconnectDrive).toHaveBeenCalledWith(EMAIL));
    expect(ipc.deletePartedDocuments).not.toHaveBeenCalled();
  });

  it("deletes those it showed, and only after the account is out", async () => {
    ipc.documentsPartedBy.mockResolvedValue(parted);
    const dialog = await ask("microsoft");
    let out!: () => void;
    ipc.disconnectOneDrive.mockReturnValue(new Promise<void>((done) => (out = done)));
    fireEvent.click(await dialog.findByRole("radio", { name: /Delete them/ }));
    fireEvent.click(await button(dialog, "Disconnect and delete"));
    await waitFor(() => expect(ipc.disconnectOneDrive).toHaveBeenCalledWith(EMAIL));
    expect(ipc.deletePartedDocuments).not.toHaveBeenCalled();
    const left = vi.fn();
    const stop = onDocumentsLeft(left);
    let deleted!: () => void;
    ipc.deletePartedDocuments.mockReturnValue(new Promise<void>((done) => (deleted = done)));
    out();
    await waitFor(() => expect(ipc.deletePartedDocuments).toHaveBeenCalledWith([4, 9]));
    expect(left).not.toHaveBeenCalled();
    deleted();
    await waitFor(() => expect(left).toHaveBeenCalledOnce());
    stop();
  });

  it("deletes nothing when the account couldn't be disconnected, or when it can't tell", async () => {
    ipc.documentsPartedBy.mockResolvedValue(parted);
    let dialog = await ask();
    ipc.disconnectDrive.mockRejectedValue("The keychain is locked.");
    fireEvent.click(await dialog.findByRole("radio", { name: /Delete them/ }));
    fireEvent.click(await button(dialog, "Disconnect and delete"));
    expect(await screen.findByText("The keychain is locked.")).toBeTruthy();
    expect(ipc.deletePartedDocuments).not.toHaveBeenCalled();
    cleanup();

    ipc.documentsPartedBy.mockRejectedValue("No answer.");
    dialog = await ask();
    expect(await dialog.findByText(/If there are any, they stay in PM/)).toBeTruthy();
    expect((await button(dialog, "Disconnect")).disabled).toBe(false);
  });
});
