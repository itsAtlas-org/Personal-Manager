// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Remove PM data's finish screen names the linked Apple IDs: PM deletes its copy of each app-specific
// password, Apple has no revoke call, and the screen links to account.apple.com so the user can delete
// the password there. Invented Apple IDs only.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WipeReport } from "../lib/types";

const ipc = vi.hoisted(() => ({
  confirmWipeIdentity: vi.fn(),
  destroyBriefingWindow: vi.fn(async () => {}),
  destroyCalendarWindow: vi.fn(async () => {}),
  launchUninstaller: vi.fn(async () => {}),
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
    system: "slate",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "mono",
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

/** Walk the confirmation ladder to a finished wipe of the saved keys. */
async function wipeKeys() {
  render(<RemovePmData biometricAvailable={false} />);
  fireEvent.click(screen.getByRole("button", { name: /Remove PM data…/ }));
  fireEvent.click(screen.getByLabelText(/Saved keys & sign-ins/));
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
});
