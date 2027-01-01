// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// What the export chooser (#712) must never get wrong, all of it invisible in the markup:
//
//   - the two axes route to three DIFFERENT backends, and picking the wrong one either writes an
//     unreadable archive or writes a readable one where the user asked for a locked file;
//   - the plain/everything cell must not claim to be readable — PM's store stays SQLCipher-encrypted
//     inside that zip, and DECISIONS.md refuses an unencrypted copy. A dialog implying otherwise
//     would be a security claim PM does not make;
//   - the fourth cell does not exist, and must SAY so rather than silently doing something else.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const exportAllData = vi.fn();
const exportPlaintextMarkdown = vi.fn();
const createLocalBackup = vi.fn();
const saveFileDialog = vi.fn();
const stopBackup = vi.fn(async () => {});

vi.mock("../lib/ipc", () => ({
  stopBackup: () => stopBackup(),
  exportAllData: (dest: string) => exportAllData(dest),
  exportPlaintextMarkdown: () => exportPlaintextMarkdown(),
  createLocalBackup: (dest: string, pass: string) => createLocalBackup(dest, pass),
  // The strength meter's own call.
  scorePassphrase: vi.fn(async () => ({
    score: 4,
    acceptable: true,
    too_short: false,
    padded: false,
    warning: null,
    suggestions: [],
  })),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: (opts: unknown) => saveFileDialog(opts) }));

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

import { dismissFileRun, fileRunHeard } from "../lib/fileRun";
import type { BackupEvent } from "../lib/types";
import { ExportDataDialog } from "./ExportDataDialog";
import { FileRunStrip } from "./FileRunStrip";

const PASS = "correct horse battery staple";
const disabled = (el: HTMLElement) => (el as HTMLButtonElement).disabled;

function open() {
  render(<ExportDataDialog open onClose={() => {}} />);
}

const pick = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
  saveFileDialog.mockResolvedValue("D:\\out.zip");
  exportAllData.mockResolvedValue(undefined);
  createLocalBackup.mockResolvedValue(undefined);
  exportPlaintextMarkdown.mockResolvedValue({ count: 12, dest: "D:\\md" });
});

afterEach(() => {
  cleanup();
  // The run is the window's, not the dialog's.
  fileRunHeard({ type: "failed", kind: "export", dest: "", stopping: false, message: "" });
  dismissFileRun();
});

describe("the two axes", () => {
  it("defaults to everything + plain, and writes the zip", async () => {
    open();
    fireEvent.click(pick(/^export…$/i));
    await waitFor(() => expect(exportAllData).toHaveBeenCalledWith("D:\\out.zip"));
    expect(createLocalBackup).not.toHaveBeenCalled();
    expect(exportPlaintextMarkdown).not.toHaveBeenCalled();
  });

  it("never claims the whole archive is readable", async () => {
    // The store stays SQLCipher-encrypted inside that zip, by decision. A dialog that said
    // "readable" without qualification would be a security claim PM does not make.
    open();
    expect(screen.getByText(/store stays encrypted inside the archive/i)).toBeTruthy();
  });

  it("sends the documents-only plain export to the backend's own folder picker", async () => {
    // It writes DECRYPTED content, so the destination must not be a path a compromised webview
    // could fabricate — the backend picks the folder itself (L-5). A save dialog here would be the
    // bug, not a shortcut.
    open();
    fireEvent.click(pick(/just my documents/i));
    fireEvent.click(pick(/^export…$/i));
    await waitFor(() => expect(exportPlaintextMarkdown).toHaveBeenCalledTimes(1));
    expect(saveFileDialog).not.toHaveBeenCalled();
    expect(exportAllData).not.toHaveBeenCalled();
    expect(await screen.findByText(/Exported 12 Markdown files/)).toBeTruthy();
  });

  it("writes a .pmbackup for the encrypted cell, and says it is the same thing as a backup", async () => {
    open();
    fireEvent.click(pick(/^encrypted$/i));
    expect(screen.getByText(/exactly what PM's backup writes/i)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Passphrase for this archive"), {
      target: { value: PASS },
    });
    fireEvent.change(screen.getByPlaceholderText("Confirm passphrase"), {
      target: { value: PASS },
    });
    await waitFor(() => expect(disabled(pick(/^export…$/i))).toBe(false));
    fireEvent.click(pick(/^export…$/i));
    await waitFor(() => expect(createLocalBackup).toHaveBeenCalledWith("D:\\out.zip", PASS));
    const { defaultPath } = saveFileDialog.mock.calls[0][0] as { defaultPath: string };
    expect(defaultPath).toMatch(/^personal-manager-backup-\d{8}T\d{6}Z.*\.pmbackup$/);
    expect(exportAllData).not.toHaveBeenCalled();
    // It is there by now, so that is what it says.
    expect(await screen.findByText("Backup saved to D:\\out.zip")).toBeTruthy();
    expect(screen.queryByText(/Writing your backup/)).toBeNull();
  });

  it("will not write an encrypted archive until the passphrase is confirmed", async () => {
    // An archive locked with a passphrase the user mistyped is a file nobody can ever open.
    open();
    fireEvent.click(pick(/^encrypted$/i));
    expect(disabled(pick(/^export…$/i))).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("Passphrase for this archive"), {
      target: { value: PASS },
    });
    fireEvent.change(screen.getByPlaceholderText("Confirm passphrase"), {
      target: { value: "something else" },
    });
    expect(disabled(pick(/^export…$/i))).toBe(true);
  });
});

describe("an export that takes long", () => {
  const event = (e: object) =>
    act(() =>
      fileRunHeard({ kind: "export", dest: "D:\\out.zip", stopping: false, ...e } as BackupEvent),
    );
  const phase = (e: object = {}) => event({ type: "phase", phase: "pack", fraction: 0.4, ...e });

  /** The dialog and the strip, as they are in Settings, and an export begun in it. */
  async function begun() {
    let done: { resolve: () => void; reject: (why: string) => void };
    exportAllData.mockReturnValue(
      new Promise<void>((resolve, reject) => (done = { resolve, reject })),
    );
    const onClose = vi.fn();
    const both = (open: boolean) => (
      <>
        <FileRunStrip />
        <ExportDataDialog open={open} onClose={onClose} />
      </>
    );
    const view = render(both(true));
    fireEvent.click(pick(/^export…$/i));
    await waitFor(() => expect(exportAllData).toHaveBeenCalled());
    phase({ phase: "snapshot", fraction: 0 });
    return {
      onClose,
      close: () => view.rerender(both(false)),
      ends: (how: "resolve" | "reject", why = "") => act(async () => done[how](why)),
    };
  }

  it("can be closed, shows how far it is, and can be stopped", async () => {
    const { onClose } = await begun();
    const dialog = within(screen.getByRole("dialog"));
    expect(
      dialog.getByText(/You can close this and go on working\. The export goes on/),
    ).toBeTruthy();
    phase();
    expect(dialog.getByRole("progressbar", { name: "Compressing" })).toBeTruthy();
    expect(disabled(dialog.getByRole("button", { name: "Exporting…" }))).toBe(true);

    fireEvent.click(dialog.getByRole("button", { name: "Stop" }));
    expect(stopBackup).toHaveBeenCalledTimes(1);
    phase({ phase: "strip", stopping: true });
    expect(disabled(dialog.getByRole("button", { name: "Stopping…" }))).toBe(true);

    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("doesn't call a backup that was begun on the Backup tab an export", () => {
    open();
    phase({ kind: "backup" });
    expect(screen.getByText(/You can export your data when that has ended/)).toBeTruthy();
    expect(screen.queryByText(/The export goes on/)).toBeNull();
    expect(disabled(screen.getByRole("button", { name: "Export…" }))).toBe(true);
  });

  it("is said here when it ends while this is open, and only here", async () => {
    const { ends } = await begun();
    const report = { kind: "export" };
    event({ type: "finished", report });
    await ends("resolve");
    expect(screen.getAllByText(/D:\\out\.zip/).map((el) => el.textContent)).toEqual([
      "Exported to D:\\out.zip",
    ]);
  });

  it("is said by the strip when it ends or fails after this was closed", async () => {
    const { close, ends } = await begun();
    close();
    expect(screen.getByText(/PM is exporting your data\. You can go on working/)).toBeTruthy();
    event({ type: "failed", message: "the export wasn't finished: the disk ran out of space" });
    await ends("reject", "the export wasn't finished: the disk ran out of space");
    expect(screen.getByRole("alert").textContent).toContain(
      "The export wasn't finished: the disk ran out of space",
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the cell that does not exist", () => {
  it("refuses documents-only + encrypted in words, not by quietly doing something else", async () => {
    // Restoring a .pmbackup hard-requires pm.sqlite and vault-meta.json, so a documents-only one
    // would be a file the user could never restore. Falling back to either neighbouring cell would
    // hand them a different archive from the one they asked for.
    open();
    fireEvent.click(pick(/just my documents/i));
    fireEvent.click(pick(/^encrypted$/i));

    expect(screen.getByRole("alert").textContent).toMatch(/can.t make an encrypted archive/i);
    expect(disabled(pick(/^export…$/i))).toBe(true);

    fireEvent.click(pick(/^export…$/i));
    expect(createLocalBackup).not.toHaveBeenCalled();
    expect(exportPlaintextMarkdown).not.toHaveBeenCalled();
    expect(exportAllData).not.toHaveBeenCalled();
  });

  it("clears the refusal as soon as the choice becomes possible again", async () => {
    open();
    fireEvent.click(pick(/just my documents/i));
    fireEvent.click(pick(/^encrypted$/i));
    fireEvent.click(pick(/^everything$/i));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("says on the page, not only in the fold, where the everything zip can be opened", () => {
  open();
  const line = screen.getByText(/^One \.zip with everything/);
  expect(line.textContent).toContain("on a device vault it opens only on this computer");
  expect(line.textContent).toContain("anywhere that passphrase does");
  expect(line.closest("[hidden]")).toBeNull();
});
