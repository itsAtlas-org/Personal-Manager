// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cleanUpVault = vi.fn();
const vaultStatus = vi.fn();
vi.mock("../../lib/ipc", () => ({
  cleanUpVault: (...args: unknown[]) => cleanUpVault(...args),
  vaultStatus: () => vaultStatus(),
  scorePassphrase: async () => ({ score: 4, acceptable: true, warning: null, suggestions: [] }),
}));

import { CleanUp } from "./CleanUp";

const MB = 1024 * 1024;
const PRIVATE = { mode: "device", ownership: "device", markdown_encrypted: false };
const SHARED = { mode: "passphrase", ownership: "owned", markdown_encrypted: true };

async function open() {
  const button = await screen.findByRole("button", { name: "Clean up…" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  return screen.getByRole<HTMLButtonElement>("button", { name: "Clean up" });
}

beforeEach(() => {
  cleanUpVault.mockReset().mockResolvedValue({ before: 221 * MB, after: 160 * MB, warnings: [] });
  vaultStatus.mockReset().mockResolvedValue(PRIVATE);
});

afterEach(cleanup);

describe("cleaning up", () => {
  it("says what it doesn't reach before anything is done, and how it went afterwards", async () => {
    render(<CleanUp onBackUp={() => {}} />);
    const go = await open();
    expect(screen.getByText(/Backups and exports you made before/)).toBeTruthy();
    expect(screen.getByText(/Your documents are readable files/)).toBeTruthy();
    expect(screen.getByText(/Plain .zip exports of everything/)).toBeTruthy();
    expect(cleanUpVault).not.toHaveBeenCalled();
    fireEvent.click(go);
    await screen.findByText(/went from 221 MB to 160 MB/);
    expect(cleanUpVault).toHaveBeenCalledWith(null);
    expect(screen.queryByText("Clean up your vault?")).toBeNull();
  });

  it("leads to the backups first", async () => {
    const onBackUp = vi.fn();
    render(<CleanUp onBackUp={onBackUp} />);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Make a backup first" }));
    expect(onBackUp).toHaveBeenCalled();
    expect(cleanUpVault).not.toHaveBeenCalled();
    expect(screen.queryByText("Clean up your vault?")).toBeNull();
  });

  it("asks for a shared vault's passphrase twice, and passes it on as it was typed", async () => {
    vaultStatus.mockResolvedValue(SHARED);
    render(<CleanUp onBackUp={() => {}} />);
    const go = await open();
    // Its files are encrypted, and it opens with its passphrase wherever a copy of it is.
    expect(screen.queryByText(/Your documents are readable files/)).toBeNull();
    expect(screen.queryByText(/Plain .zip exports of everything/)).toBeNull();
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: " the walrus " } });
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Confirm passphrase"), {
      target: { value: " the walrus " },
    });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(cleanUpVault).toHaveBeenCalledWith(" the walrus "));
  });

  it("is the owner's to do", async () => {
    vaultStatus.mockResolvedValue({ ...SHARED, ownership: "joined" });
    render(<CleanUp onBackUp={() => {}} />);
    await screen.findByText("Only the owner of this shared vault can clean it up.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Clean up…" }).disabled).toBe(
      true,
    );
  });

  it("keeps the dialog open with the reason when it was refused", async () => {
    cleanUpVault.mockRejectedValue("There isn't enough free disk space to clean up.");
    render(<CleanUp onBackUp={() => {}} />);
    fireEvent.click(await open());
    expect((await screen.findByRole("alert")).textContent).toContain("enough free disk space");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Clean up" }).disabled).toBe(
      false,
    );
  });
});
