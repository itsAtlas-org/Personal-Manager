// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Remove PM data's finish screen names the linked Apple IDs: PM deletes its copy of each app-specific
// password, Apple has no revoke call, and the screen links to account.apple.com so the user can delete
// the password there. Invented Apple IDs only.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SizedVault, WipeReport } from "../lib/types";

const ipc = vi.hoisted(() => ({
  checkWipe: vi.fn(async () => {}),
  confirmWipeIdentity: vi.fn(),
  destroyBriefingWindow: vi.fn(async () => {}),
  destroyCalendarWindow: vi.fn(async () => {}),
  closeMoodQuestion: vi.fn(async () => {}),
  destroyMeetingPill: vi.fn(async () => {}),
  launchUninstaller: vi.fn(async () => {}),
  listOldVaults: vi.fn(async (): Promise<SizedVault[]> => []),
  revealAppInFinder: vi.fn(async () => {}),
  wipePmData: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("@tauri-apps/plugin-process", () => ({ exit: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ close: vi.fn() }) }));
// `useTheme` is stubbed so the primitives render without the ThemeProvider (which pulls in IPC).
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import {
  answerUnsavedAsk,
  editorShown,
  newDocument,
  watchUnsavedText,
} from "../lib/docEditor/shown";
import { RemovePmData } from "./RemovePmData";

function report(extra: Partial<WipeReport> = {}): WipeReport {
  return {
    removed: ["Saved keys & sign-ins"],
    freedBytes: 0,
    googleRevoked: 0,
    googleRevokeFailures: 0,
    microsoftAccounts: [],
    appleAccounts: [],
    googleKeptForBackups: [],
    keychainDeleted: 3,
    quitRequired: true,
    fullPurge: false,
    finishStep: "none",
    osLeftoversRemoved: 0,
    couldNotRemove: [],
    ...extra,
  } as WipeReport;
}

/** Walk the confirmation ladder to a finished wipe of the saved keys, and of `also`. */
async function wipeKeys(...also: RegExp[]) {
  render(<RemovePmData biometricAvailable={false} />);
  fireEvent.click(screen.getByRole("button", { name: /Remove PM data…/ }));
  for (const label of [/Saved keys & sign-ins/, ...also])
    fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(await screen.findByRole("button", { name: "Continue to deletion" }));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "Delete PM Data" } });
  fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
}

describe("Remove PM data finish screen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it("names the Apple IDs and links to account.apple.com", async () => {
    ipc.wipePmData.mockResolvedValue(
      report({ appleAccounts: ["ramit@example.org", "sam@example.org"] }),
    );
    await wipeKeys();
    const note = await screen.findByText(/app-specific password for/);
    expect(note.textContent).toContain("ramit@example.org, sam@example.org");
    expect(note.textContent).toContain("Apple can't be told");
    const link = screen.getByRole("link", { name: "account.apple.com" });
    expect(link.getAttribute("href")).toBe("https://account.apple.com");
    await waitFor(() => expect(ipc.wipePmData).toHaveBeenCalledTimes(1));
  });

  it("leaves no text for the quit to ask about again", async () => {
    ipc.wipePmData.mockResolvedValue(report());
    await newDocument();
    const shown = editorShown();
    if (shown.state !== "open") throw new Error(shown.state);
    shown.session.showMarkdown(true);
    shown.session.setPlain("Not saved");
    const reported = vi.fn();
    const stop = watchUnsavedText(reported);
    await wipeKeys();
    // Writing the text down is tried first, and here it can't be.
    await act(async () => {});
    expect(ipc.wipePmData).not.toHaveBeenCalled();
    act(() => answerUnsavedAsk(true));
    await screen.findByText(/saved key\(s\) removed/);
    // What the backend is told, so "Close PM", Alt+F4 and Cmd+Q all go straight through.
    expect(reported.mock.calls).toEqual([[true], [false]]);
    stop();
  });

  it("says nothing about Apple when no Apple account was linked", async () => {
    ipc.wipePmData.mockResolvedValue(report());
    await wipeKeys();
    await screen.findByText(/saved key\(s\) removed/);
    expect(screen.queryByText(/app-specific password/)).toBeNull();
    expect(screen.queryByRole("link", { name: "account.apple.com" })).toBeNull();
  });

  it("holds an Apple password reminder on screen on a full wipe, as it does Microsoft's", async () => {
    ipc.wipePmData.mockResolvedValue(
      report({
        appleAccounts: ["ramit@example.org"],
        fullPurge: true,
        finishStep: "windowsUninstaller",
      }),
    );
    await wipeKeys();
    await screen.findByText(/app-specific password for/);
    // The uninstaller waits for the explicit click while there is something left to do by hand.
    expect(ipc.launchUninstaller).not.toHaveBeenCalled();
  });

  it("says before anything is ticked that old vaults stay, if there are any", async () => {
    const start = () => fireEvent.click(screen.getByRole("button", { name: /Remove PM data…/ }));
    render(<RemovePmData biometricAvailable={false} />);
    expect(ipc.listOldVaults).not.toHaveBeenCalled();
    start();
    await waitFor(() => expect(ipc.listOldVaults).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Old vaults and copies")).toBeNull();
    cleanup();

    const old = { id: "", folder: "", is_copy: false, put_there: "2020-03-04" };
    ipc.listOldVaults.mockResolvedValueOnce([
      { ...old, size_bytes: 1024 * 1024 },
      { ...old, size_bytes: 1024 * 1024 },
    ]);
    render(<RemovePmData biometricAvailable={false} />);
    start();
    const said = (await screen.findByText("Old vaults and copies")).parentElement!.textContent;
    expect(said).toContain("aren't removed here either. PM keeps 2 on this computer (2 MB).");
    expect(said).toContain("go to Settings → Storage and delete them there");
    // Their keys go with PM's saved keys, and that is said while it can still be left.
    const theirKeys = /Nothing can open the database of an old vault or copy without a passphrase/;
    expect(screen.queryByText(theirKeys)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /Saved keys/ }));
    expect(screen.getByText(theirKeys)).toBeTruthy();
  });

  it("clears nothing of its own when PM won't erase right now", async () => {
    localStorage.setItem("pm-theme", "kept");
    ipc.checkWipe.mockRejectedValueOnce("PM is adding files to your vault right now.");
    await wipeKeys(/App preferences/);
    expect(await screen.findByText("PM is adding files to your vault right now.")).toBeTruthy();
    expect(ipc.checkWipe).toHaveBeenCalledWith(
      expect.objectContaining({ keychain: true, vaultAndDb: true, localStorage: true }),
    );
    expect(ipc.wipePmData).not.toHaveBeenCalled();
    expect(ipc.destroyBriefingWindow).not.toHaveBeenCalled();
    expect(localStorage.getItem("pm-theme")).toBe("kept");
  });
});
