// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ getBackupCopies: vi.fn(), saveBackupCopies: vi.fn() }));
vi.mock("../../lib/ipc", () => ipc);

import { BackupCopiesSection } from "./BackupCopiesSection";

const LABEL = "Also save PM’s copies of cloud files in my backups";
const toggle = () => screen.findByRole("switch", { name: LABEL });

beforeEach(() => {
  ipc.getBackupCopies.mockResolvedValue({ keep: false, files: 3, bytes: 200 * 1024 * 1024 });
  ipc.saveBackupCopies.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("copies of cloud files in backups", () => {
  it("is off at first, with what they come to in all the backups PM keeps", async () => {
    const { container } = render(<BackupCopiesSection busy={false} kept={5} />);
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("3 copies take up 200 MB now.");
    expect(container.textContent).toContain("PM keeps 5 at each place: up to 1000 MB there.");
    expect(container.textContent).toContain("isn’t in Google Drive yet is in every backup");
  });

  it("is saved as it is switched, and stays as it was when that fails", async () => {
    render(<BackupCopiesSection busy={false} kept={5} />);
    fireEvent.click(await toggle());
    await waitFor(() => expect(ipc.saveBackupCopies).toHaveBeenCalledWith(true));
    await waitFor(async () => expect((await toggle()).getAttribute("aria-checked")).toBe("true"));
    ipc.saveBackupCopies.mockRejectedValue("the store is locked");
    fireEvent.click(await toggle());
    expect((await screen.findByRole("alert")).textContent).toContain("the store is locked");
    expect((await toggle()).getAttribute("aria-checked")).toBe("true");
  });

  it("waits for a backup that is running", async () => {
    render(<BackupCopiesSection busy kept={5} />);
    expect(((await toggle()) as HTMLButtonElement).disabled).toBe(true);
  });
});
