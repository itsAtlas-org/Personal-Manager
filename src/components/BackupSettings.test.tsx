// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The three one-way doors on the Backup tab, each of which used to fire on a single unguarded click.
//
// These are not render tests. Each one asserts the two halves that make a confirmation worth having:
// the destructive IPC does NOT fire until the user confirms, and the copy in front of them names the
// actual consequence. Copy assertions look like over-testing until you notice what the copy is
// protecting — "Forget" can leave every archive the user owns permanently undecryptable, and it also
// switches automatic backups off, which nothing on screen used to say.
//
// The panel talks to thirty-odd IPC commands; a factory mock REPLACES the module, so every one the
// component imports has to appear below or it is `undefined` at module-eval.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupEvent, BackupSchedule, DriveAccount, GdriveBackupStatus } from "../lib/types";

const backupGdriveDisconnect = vi.fn();
const backupGdriveStatus = vi.fn();
const backupStatus = vi.fn();
const backupArchivePrefix = vi.fn();
const createLocalBackup = vi.fn();
const saveFileDialog = vi.fn();
const forgetBackupPassphrase = vi.fn();
const getBackupSchedule = vi.fn();
const getBackupModData = vi.fn();
const listGdriveBackups = vi.fn();
const listProtonBackups = vi.fn();
const onBackupProgress = vi.fn();
const protonCliStatus = vi.fn();
const protonDisconnect = vi.fn();
const protonStatus = vi.fn();
const scorePassphrase = vi.fn();
const setBackupSchedule = vi.fn();
const setBackupDestinations = vi.fn();
const backupFolderStatus = vi.fn();
const chooseBackupFolder = vi.fn();
const forgetBackupFolder = vi.fn();
const listFolderBackups = vi.fn();
const backupNow = vi.fn();
const backupToFolder = vi.fn();
const pruneOwnBackups = vi.fn();
const restoreFromFolder = vi.fn();
const setBackupFolderEnabled = vi.fn();

vi.mock("../lib/ipc", () => ({
  backupFolderStatus: () => backupFolderStatus(),
  chooseBackupFolder: () => chooseBackupFolder(),
  forgetBackupFolder: () => forgetBackupFolder(),
  listFolderBackups: () => listFolderBackups(),
  backupToFolder: (...a: unknown[]) => backupToFolder(...a),
  restoreFromFolder: (...a: unknown[]) => restoreFromFolder(...a),
  setBackupFolderEnabled: (...a: unknown[]) => setBackupFolderEnabled(...a),
  backupArchivePrefix: () => backupArchivePrefix(),
  backupGdriveConnect: vi.fn(),
  backupGdriveDisconnect: () => backupGdriveDisconnect(),
  backupGdriveStatus: () => backupGdriveStatus(),
  backupNow: (...a: unknown[]) => backupNow(...a),
  backupStatus: () => backupStatus(),
  backupToGdrive: vi.fn(),
  backupToProton: vi.fn(),
  clearBackupReport: vi.fn(),
  createLocalBackup: (...a: unknown[]) => createLocalBackup(...a),
  forgetBackupPassphrase: () => forgetBackupPassphrase(),
  getBackupSchedule: () => getBackupSchedule(),
  getBackupModData: () => getBackupModData(),
  saveBackupModData: vi.fn(),
  getBackupCopies: vi.fn(async () => ({ keep: false, files: 0, bytes: 0 })),
  saveBackupCopies: vi.fn(),
  listGdriveBackups: () => listGdriveBackups(),
  listProtonBackups: () => listProtonBackups(),
  onBackupProgress: (...a: unknown[]) => onBackupProgress(...a),
  openUrl: vi.fn(),
  protonCliStatus: () => protonCliStatus(),
  protonConnect: vi.fn(),
  protonDisconnect: () => protonDisconnect(),
  protonStatus: () => protonStatus(),
  pruneOwnBackups: (...a: unknown[]) => pruneOwnBackups(...a),
  restoreFromGdrive: vi.fn(),
  restoreFromProton: vi.fn(),
  restoreLocalBackup: vi.fn(),
  scorePassphrase: (...a: unknown[]) => scorePassphrase(...a),
  setBackupDestinations: (...a: unknown[]) => setBackupDestinations(...a),
  setBackupPassphrase: vi.fn(),
  setBackupSchedule: (...a: unknown[]) => setBackupSchedule(...a),
  setProtonCliPath: vi.fn(),
  stopBackup: vi.fn(),
  switchToVault: vi.fn(),
}));

// Imported at eval time, so it is stubbed rather than left to touch a Tauri plugin under jsdom.
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: () => saveFileDialog() }));

// The same stub the other component tests use: the panel's primitives reach for `useTheme`, and the
// real ThemeProvider pulls in IPC.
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
    mapVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import { dismissFileRun, fileRunHeard } from "../lib/fileRun";
import { BackupSettings } from "./BackupSettings";
import { FileRunStrip } from "./FileRunStrip";

const BACKUP_ACCOUNT = "me@example.com";

function schedule(over: Partial<BackupSchedule> = {}): BackupSchedule {
  return {
    frequency: "weekly",
    retention_n: 5,
    passphrase_stored: true,
    last_backup_at: null,
    proton_enabled: true,
    gdrive_enabled: true,
    gdrive_account: BACKUP_ACCOUNT,
    proton_last_backup_at: null,
    gdrive_last_backup_at: null,
    folder: null,
    folder_enabled: false,
    folder_last_backup_at: null,
    ...over,
  };
}

function driveAccount(email: string): DriveAccount {
  return {
    id: email,
    email,
    label: email,
    last_synced_at: null,
    state: "ok",
    indexed: 0,
    has_sheets_scope: true,
  };
}

function gdriveStatus(over: Partial<GdriveBackupStatus> = {}): GdriveBackupStatus {
  return {
    account: BACKUP_ACCOUNT,
    has_write_scope: true,
    enabled: true,
    accounts: [],
    ...over,
  };
}

/** Mount the panel and wait until its five independent loads have landed. */
async function mountPanel() {
  const view = render(<BackupSettings />);
  await waitFor(() =>
    expect(screen.getByText("Passphrase remembered on this device")).toBeTruthy(),
  );
  return view;
}

/** The open ConfirmDialog. */
function dialog(): HTMLElement {
  return screen.getByRole("dialog");
}

/** One destination's block, found by its `SectionLabel` heading — both blocks have a button called
 *  "Disconnect", so the query has to be scoped or it is ambiguous. */
function section(heading: string): HTMLElement {
  return screen.getByRole("heading", { name: heading }).closest("div") as HTMLElement;
}

function clickDisconnect(heading: string) {
  fireEvent.click(within(section(heading)).getByRole("button", { name: "Disconnect" }));
}

beforeEach(() => {
  getBackupSchedule.mockResolvedValue(schedule());
  getBackupModData.mockResolvedValue(true);
  backupGdriveStatus.mockResolvedValue(gdriveStatus());
  listGdriveBackups.mockResolvedValue([]);
  listProtonBackups.mockResolvedValue([]);
  protonCliStatus.mockResolvedValue({ installed: true, path: "/proton", install_url: "" });
  protonStatus.mockResolvedValue({
    connected: true,
    account: "me@proton.me",
    error: null,
    version: null,
  });
  backupFolderStatus.mockResolvedValue({ folder: null, here: false, not_it: false, unread: false });
  listFolderBackups.mockResolvedValue({ backups: [], own: 0 });
  backupArchivePrefix.mockResolvedValue("pm-vault-");
  backupStatus.mockResolvedValue({
    running: false,
    phase: null,
    fraction: 0,
    started_at_ms: null,
    last_error: null,
    last_report: null,
    pending_restore: null,
  });
  onBackupProgress.mockReturnValue(Promise.resolve(() => {}));
  scorePassphrase.mockResolvedValue({
    score: 4,
    acceptable: true,
    too_short: false,
    padded: false,
    warning: null,
    suggestions: [],
  });
  forgetBackupPassphrase.mockResolvedValue(undefined);
  protonDisconnect.mockResolvedValue(undefined);
  backupGdriveDisconnect.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Forget the backup passphrase", () => {
  it("asks first — the click alone destroys nothing", async () => {
    // The regression this exists for: one click used to delete the keychain entry AND write the
    // cadence to off, with no dialog and no message.
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));

    expect(forgetBackupPassphrase).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();
  });

  it("names both consequences: unreadable backups, and the schedule going off", async () => {
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    const body = dialog().textContent ?? "";

    // 1. What is actually lost. Deliberately NOT "gone forever" — on macOS the entry is still
    //    visible in Keychain Access, so the only claim true on every platform is that PM keeps no
    //    other copy and cannot show it.
    expect(body).toContain("PM keeps no other copy");
    expect(body).toContain("permanently unreadable");
    // 2. The silent side effect, in the user's own cadence.
    expect(body).toContain("Weekly");
    expect(body).toContain("switches them to Off");
    // 3. And the reassurance the panel already teaches, so a scary dialog doesn't invite the
    //    wrong fear: the app lock is a different secret.
    expect(body).toContain("app lock is a different secret");
  });

  it("raises no false alarm about a schedule that is already off", async () => {
    getBackupSchedule.mockResolvedValue(schedule({ frequency: "off" }));
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    const body = dialog().textContent ?? "";

    expect(body).toContain("permanently unreadable");
    expect(body).not.toContain("switches them to Off");
  });

  it("cancelling leaves the passphrase alone", async () => {
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    expect(forgetBackupPassphrase).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirming forgets it once, and says what happened", async () => {
    // The success path used to be silent: the only feedback was the UI mutating underneath you.
    await mountPanel();
    fireEvent.click(screen.getByRole("button", { name: "Forget" }));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Forget passphrase" }));

    await waitFor(() => expect(forgetBackupPassphrase).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Passphrase forgotten\. Automatic backups are off/)).toBeTruthy(),
    );
  });
});

describe("Proton's own usage reporting", () => {
  // PM can't switch off what Proton's CLI reports: it follows the Proton account's own setting.
  // So the section says where that setting is, connected or not, once the CLI is there.
  it("says where to turn it off, connected or not", async () => {
    await mountPanel();
    expect(await screen.findByText(/Collect usage diagnostics/)).toBeTruthy();
    // The CLI reads the setting only when it signs in, so a connected user has to sign in again.
    expect(screen.getByText(/disconnect it and connect it again/)).toBeTruthy();
    expect(screen.getByText(/reads that setting\s+only when it signs in/)).toBeTruthy();
    // And what reconnecting can't stop: a crash before the tool has read the setting.
    expect(screen.getByText(/fails while starting up/)).toBeTruthy();
    cleanup();
    protonStatus.mockResolvedValue({ connected: false, account: null, error: null, version: null });
    await mountPanel();
    expect(await screen.findByText(/Collect usage diagnostics/)).toBeTruthy();
    expect(screen.getByText(/Privacy and data collection/)).toBeTruthy();
  });

  it("says nothing about it before the CLI is installed", async () => {
    protonCliStatus.mockResolvedValue({ installed: false, path: null, install_url: "https://x" });
    await mountPanel();
    await screen.findByText(/isn.t installed/);
    expect(screen.queryByText(/Collect usage diagnostics/)).toBeNull();
  });
});

describe("The proton-drive tool", () => {
  it("shows its version once it is there", async () => {
    protonStatus.mockResolvedValue({
      connected: true,
      account: "me@proton.me",
      error: null,
      version: "0.6.0",
    });
    await mountPanel();
    expect(await screen.findByText(/tool on this computer is version 0\.6\.0/)).toBeTruthy();
  });

  // A tool too old for Proton's servers isn't a sign-out, so signing in is not what is offered first.
  it("says it may be out of date when it fails, and offers the newest one", async () => {
    protonCliStatus.mockResolvedValue({
      installed: true,
      path: "/proton",
      install_url: "https://x",
    });
    protonStatus.mockResolvedValue({
      connected: false,
      account: null,
      error: "Proton Drive CLI error: unsupported",
      version: "0.6.0",
    });
    await mountPanel();
    expect(await screen.findByText(/the tool may be out of date/)).toBeTruthy();
    const proton = within(section("Proton Drive"));
    expect(proton.getByRole("button", { name: /Get the newest tool/ })).toBeTruthy();
    expect(proton.queryByRole("button", { name: "Connect Proton Drive" })).toBeNull();
    expect(proton.getByText(/Proton Drive CLI error: unsupported/)).toBeTruthy();
    const asked = protonStatus.mock.calls.length;
    fireEvent.click(proton.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(protonStatus.mock.calls.length).toBe(asked + 1));
  });
});

describe("Disconnect a backup destination", () => {
  it("asks first for Proton, and says what survives and what stops", async () => {
    await mountPanel();
    clickDisconnect("Proton Drive");

    expect(protonDisconnect).not.toHaveBeenCalled();
    const body = dialog().textContent ?? "";
    expect(body).toContain("are kept — nothing is deleted");
    expect(body).toContain("can’t restore from Proton until you sign in again");
    // The machine-wide effect nothing else warns about: this is a CLI sign-out, not a PM-local one.
    expect(body).toContain("signs the Proton Drive command-line tool out on this computer");
    // And the flag the backend does NOT clear, so the schedule keeps advertising a dead destination.
    expect(body).toContain("keep listing Proton Drive");
  });

  it("cancelling a Proton disconnect leaves the session alone", async () => {
    await mountPanel();
    clickDisconnect("Proton Drive");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    expect(protonDisconnect).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("confirming a Proton disconnect runs it exactly once", async () => {
    await mountPanel();
    clickDisconnect("Proton Drive");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Disconnect" }));

    await waitFor(() => expect(protonDisconnect).toHaveBeenCalledTimes(1));
    expect(backupGdriveDisconnect).not.toHaveBeenCalled();
  });

  it("asks first for Google Drive, and warns about the fresh grant when it is backup-only", async () => {
    // The account is NOT also a read connector, so `backup_gdrive_disconnect` deletes the keychain
    // token — and PM's own Drive code treats a later re-consent as a NEW grant with no authority
    // over files the old one uploaded. Hedged, because disconnect never calls Google's revoke.
    backupGdriveStatus.mockResolvedValue(gdriveStatus({ accounts: [] }));
    await mountPanel();
    clickDisconnect("Google Drive");

    expect(backupGdriveDisconnect).not.toHaveBeenCalled();
    const body = dialog().textContent ?? "";
    expect(body).toContain("are kept — nothing is deleted");
    expect(body).toContain("may no longer be able to trim or replace");
    expect(body).not.toContain("also connected as a read-only source");
  });

  it("reassures instead when the same account is also a read connector", async () => {
    // The #600 cross-wiring is fixed in both directions: the backend keeps the token when the
    // account is also a connector. This is the assertion that pins that behaviour to the UI.
    backupGdriveStatus.mockResolvedValue(
      gdriveStatus({ accounts: [driveAccount(BACKUP_ACCOUNT.toUpperCase())] }),
    );
    await mountPanel();
    clickDisconnect("Google Drive");

    const body = dialog().textContent ?? "";
    expect(body).toContain("also connected as a read-only source");
    expect(body).not.toContain("may no longer be able to trim or replace");
  });

  it("confirming a Google disconnect runs it exactly once", async () => {
    await mountPanel();
    clickDisconnect("Google Drive");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Disconnect" }));

    await waitFor(() => expect(backupGdriveDisconnect).toHaveBeenCalledTimes(1));
    expect(protonDisconnect).not.toHaveBeenCalled();
  });
});

// Settings has no Save button: the schedule saves as it changes, and "Keep last" once it's typed.
describe("Where backups go", () => {
  it("has a card for each place, Google Drive first", async () => {
    await mountPanel();
    const cards = [...document.querySelectorAll(".backup-place")];
    expect(cards.map((c) => c.querySelector("h3")?.textContent)).toEqual([
      "Google Drive",
      "Proton Drive",
      expect.stringMatching(/folder/i),
    ]);
  });
});

describe("A folder or a USB drive", () => {
  const USB = "/media/usb/backups";
  const HEADING = "A folder or a USB drive";
  const OLDEST = "pm-vault-20260301T101010Z.pmbackup";
  const NEWEST = "pm-vault-20260304T101010Z.pmbackup";
  const card = () => within(section(HEADING));
  const press = (name: string) => fireEvent.click(card().getByRole("button", { name }));

  function chosen(here = true, not_it = false) {
    backupFolderStatus.mockResolvedValue({ folder: USB, here, not_it, unread: false });
    getBackupSchedule.mockResolvedValue(schedule({ folder: USB, folder_enabled: true }));
  }

  it("offers to choose one, and says what a folder does and doesn't protect", async () => {
    await mountPanel();
    expect(await card().findByRole("button", { name: "Choose a folder…" })).toBeTruthy();
    const said = section(HEADING).textContent ?? "";
    expect(said).toContain(
      "A folder on the same disk as PM doesn’t protect you if that disk fails. A USB drive you put away does.",
    );
    expect(said).toContain("can’t open it without your backup passphrase");
    expect(card().queryByRole("button", { name: "Back up now" })).toBeNull();
    expect(listFolderBackups).not.toHaveBeenCalled();
    expect(section(HEADING).getAttribute("data-help")).toBe("settings-backup-folder");
  });

  it("says when the choice couldn't be read, instead of looking as if there never was one", async () => {
    backupFolderStatus.mockResolvedValue({ folder: null, here: false, unread: true });
    await mountPanel();
    expect(await card().findByText(/couldn.t read which folder your backups go to/)).toBeTruthy();
  });

  it("shows the folder that was chosen, and nothing when the window was closed", async () => {
    await mountPanel();
    await card().findByRole("button", { name: "Choose a folder…" });
    chooseBackupFolder.mockResolvedValue(null);
    press("Choose a folder…");
    await waitFor(() => expect(chooseBackupFolder).toHaveBeenCalledTimes(1));
    await card().findByRole("button", { name: "Choose a folder…" });
    expect(screen.queryByText(/from now on/)).toBeNull();

    chooseBackupFolder.mockResolvedValue({
      folder: USB,
      here: true,
      not_it: false,
      unread: false,
    });
    chosen();
    press("Choose a folder…");
    expect(await card().findByText(USB)).toBeTruthy();
    expect(screen.getByText(`Your backups go to ${USB} from now on.`)).toBeTruthy();
  });

  it("says in its own words why a folder was refused", async () => {
    await mountPanel();
    await card().findByRole("button", { name: "Choose a folder…" });
    chooseBackupFolder.mockRejectedValue("That's inside your vault.");
    press("Choose a folder…");
    expect(await screen.findByText("That's inside your vault.")).toBeTruthy();
  });

  it("lists what is in it, backs up there and restores from there", async () => {
    chosen();
    listFolderBackups.mockResolvedValue({ backups: [{ name: NEWEST, size: 2048 }], own: 1 });
    backupNow.mockResolvedValue(undefined);
    restoreFromFolder.mockResolvedValue(null);
    await mountPanel();
    expect(await card().findByTitle(NEWEST)).toBeTruthy();
    expect(card().getByText("In your backup folder")).toBeTruthy();
    press("Back up now");
    expect(await screen.findByText("Backed up to your backup folder.")).toBeTruthy();
    expect(backupNow).toHaveBeenCalledWith("folder");

    press("Restore");
    fireEvent.change(card().getByPlaceholderText("Backup passphrase"), {
      target: { value: "long enough words" },
    });
    press("Restore…");
    await waitFor(() =>
      expect(restoreFromFolder).toHaveBeenCalledWith(NEWEST, "long enough words"),
    );
  });

  it("shows a drive that is put away as that, never as an error, and finds it again", async () => {
    chosen(false);
    await mountPanel();
    expect(
      await card().findByText(`PM can’t find ${USB} now. If it’s on a drive, connect the drive.`),
    ).toBeTruthy();
    const backUp = card().getByRole("button", { name: "Back up now" }) as HTMLButtonElement;
    expect(backUp.disabled).toBe(true);
    expect(listFolderBackups).not.toHaveBeenCalled();
    expect(card().queryByText(/Couldn.t load/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Being away is how it is meant to be used, so nobody is told that their backups won't run.
    expect(screen.getByText(/your backup folder \(not there now\)/)).toBeTruthy();
    expect(screen.queryByText(/scheduled backups won.t run/)).toBeNull();

    chosen();
    press("Check again");
    expect(await card().findByText("Your backups go here")).toBeTruthy();
  });

  it("says when PM couldn't look or list, and tries again", async () => {
    chosen();
    listFolderBackups.mockRejectedValueOnce("it broke");
    await mountPanel();
    expect(await card().findByText(/Couldn.t load your backups/)).toBeTruthy();
    press("Retry");
    expect(await card().findByText("No backups yet.")).toBeTruthy();
    cleanup();
    backupFolderStatus.mockRejectedValueOnce("it broke");
    await mountPanel();
    expect(await card().findByText(/Couldn.t look for your backup folder/)).toBeTruthy();
    press("Check again");
    expect(await card().findByText(USB)).toBeTruthy();
  });

  it("shows when its last backup was, beside the others", async () => {
    chosen();
    getBackupSchedule.mockResolvedValue(
      schedule({
        folder: USB,
        folder_enabled: true,
        folder_last_backup_at: "2026-03-04T12:00:00Z",
      }),
    );
    await mountPanel();
    const last = await screen.findByText("to your backup folder");
    expect(last.nextSibling?.textContent).toMatch(/^04-03/);
  });

  it("has its own tick, which only a chosen folder can have", async () => {
    await mountPanel();
    const tick = () =>
      screen.getByRole("checkbox", { name: /Back up to your backup folder/ }) as HTMLInputElement;
    expect(tick().disabled).toBe(true);
    cleanup();
    chosen();
    setBackupFolderEnabled.mockResolvedValue(undefined);
    await mountPanel();
    expect(tick().checked).toBe(true);
    fireEvent.click(tick());
    await waitFor(() => expect(setBackupFolderEnabled).toHaveBeenCalledWith(false));
    // What this computer does with its folder is not written into the vault.
    expect(setBackupDestinations).not.toHaveBeenCalled();
  });

  it("says that trimming a folder is for good, where a cloud has a trash", async () => {
    chosen();
    getBackupSchedule.mockResolvedValue(
      schedule({ folder: USB, folder_enabled: true, retention_n: 1 }),
    );
    const two = [NEWEST, OLDEST].map((name) => ({ name, size: 2048 }));
    listFolderBackups.mockResolvedValue({ backups: two, own: 2 });
    listGdriveBackups.mockResolvedValue(two);
    pruneOwnBackups.mockResolvedValue({ trashed: 1, skipped: 0 });
    await mountPanel();
    expect(await card().findByText(/deletes the oldest ones for good/)).toBeTruthy();
    const drive = within(section("Google Drive"));
    expect((await drive.findByText(/more than your keep-last-/)).textContent).not.toContain(
      "for good",
    );
    press("Delete oldest, keep 1");
    expect(await card().findByText("Deleted 1 older backup.")).toBeTruthy();
    expect(pruneOwnBackups).toHaveBeenCalledWith("folder");
    fireEvent.click(drive.getByRole("button", { name: "Delete oldest, keep 1" }));
    expect(await drive.findByText("Moved 1 older backup to the trash.")).toBeTruthy();
  });

  it("says which version of PM made a backup, and lists those that don't say", async () => {
    chosen();
    const WITH = "pm-backup-abc-20270102T101010Z-v3.420.0.pmbackup";
    listFolderBackups.mockResolvedValue({
      backups: [WITH, NEWEST].map((name) => ({ name, size: 2048 })),
      own: 2,
    });
    await mountPanel();
    const row = (name: string) => card().getByTitle(name).closest("li")!;
    await card().findByTitle(WITH);
    expect(row(WITH).textContent).toContain("· PM 3.420.0");
    expect(row(NEWEST).textContent).not.toContain("· PM");
    // The whole name goes back to the restore.
    fireEvent.click(within(row(WITH)).getByRole("button", { name: "Restore" }));
    expect(await card().findByText(WITH, { selector: ".break-all" })).toBeTruthy();
  });

  // A copy somebody made is listed, since it can be restored, but Rust knows it isn't one to trim.
  it("offers to delete no more than the backups Rust counts", async () => {
    chosen();
    getBackupSchedule.mockResolvedValue(
      schedule({ folder: USB, folder_enabled: true, retention_n: 1 }),
    );
    const names = [NEWEST, "pm-vault-20260301T101010Z (1).pmbackup"];
    listFolderBackups.mockResolvedValue({
      backups: names.map((name) => ({ name, size: 2048 })),
      own: 1,
    });
    await mountPanel();
    expect(await card().findByTitle(NEWEST)).toBeTruthy();
    expect(card().queryByRole("button", { name: /Delete oldest/ })).toBeNull();
  });

  it("says when another folder is at that path, and lets the right one be chosen again", async () => {
    chosen(false, true);
    await mountPanel();
    expect(
      await card().findByText(
        "This isn’t the folder you chose, or its drive isn’t connected. If it is the right one, choose it again.",
      ),
    ).toBeTruthy();
    expect(card().queryByText(/PM can.t find/)).toBeNull();
    expect(card().queryByText("You’ll see them here once it’s back.")).toBeNull();
    expect(
      card().getByText("You’ll see them here once PM finds the folder you chose."),
    ).toBeTruthy();
    expect(listFolderBackups).not.toHaveBeenCalled();
    chooseBackupFolder.mockResolvedValue(null);
    press("Choose a folder…");
    await waitFor(() => expect(chooseBackupFolder).toHaveBeenCalledTimes(1));
  });

  it("asks before it stops using the folder, and says that the backups stay", async () => {
    chosen();
    forgetBackupFolder.mockResolvedValue(undefined);
    await mountPanel();
    await card().findByText(USB);
    press("Stop using this folder");
    expect(forgetBackupFolder).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain("The backups in it stay: nothing is deleted.");
    expect(dialog().textContent).toMatch(
      /small file, \.pm-backup-folder, stays there too: .*can delete it\./,
    );

    backupFolderStatus.mockResolvedValue({
      folder: null,
      here: false,
      not_it: false,
      unread: false,
    });
    getBackupSchedule.mockResolvedValue(schedule());
    fireEvent.click(within(dialog()).getByRole("button", { name: "Stop using it" }));
    expect(await card().findByRole("button", { name: "Choose a folder…" })).toBeTruthy();
    expect(forgetBackupFolder).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(`PM stopped using ${USB}. The backups in it are still there.`),
    ).toBeTruthy();
    expect(protonDisconnect).not.toHaveBeenCalled();
    expect(backupGdriveDisconnect).not.toHaveBeenCalled();
  });

  it("takes a backup with the passphrase typed at the top", async () => {
    chosen();
    backupToFolder.mockResolvedValue(undefined);
    await mountPanel();
    await card().findByText(USB);
    const passphrase = { target: { value: "correct horse battery staple" } };
    fireEvent.change(screen.getByPlaceholderText("Backup passphrase"), passphrase);
    fireEvent.change(screen.getByPlaceholderText("Confirm passphrase"), passphrase);
    fireEvent.click(screen.getByRole("button", { name: "Save to your backup folder…" }));
    expect(await screen.findByText(/Backup saved to your backup folder\./)).toBeTruthy();
    expect(backupToFolder).toHaveBeenCalledWith("correct horse battery staple");
  });
});

describe("the automatic schedule saves as it changes", () => {
  it("saves a frequency the moment it's chosen, with no Save schedule to press", async () => {
    await mountPanel();
    expect(screen.queryByRole("button", { name: /Save schedule/ })).toBeNull();
    fireEvent.change(screen.getByDisplayValue("Weekly"), { target: { value: "daily" } });
    await waitFor(() => expect(setBackupSchedule).toHaveBeenCalledWith("daily", 5));
  });

  it("saves Keep last when you leave it, not on the way to the number", async () => {
    // Saving 1 on the way to 15 would make one backup the live schedule for a moment.
    await mountPanel();
    const keep = screen.getByDisplayValue("5");
    fireEvent.change(keep, { target: { value: "1" } });
    fireEvent.change(keep, { target: { value: "15" } });
    expect(setBackupSchedule).not.toHaveBeenCalled();
    fireEvent.blur(keep);
    await waitFor(() => expect(setBackupSchedule).toHaveBeenCalledWith("weekly", 15));
    expect(setBackupSchedule).toHaveBeenCalledTimes(1);
  });

  // A restored or copied vault brings "Back up to Google Drive" ticked without the access. The box
  // was greyed out whenever access was missing, so the tick could not be cleared, and the backend
  // refuses every destination change (Proton's too) while a ticked Drive has no grant.
  it("lets a ticked Google Drive box be cleared when this computer has no access to it", async () => {
    backupGdriveStatus.mockResolvedValue(gdriveStatus({ has_write_scope: false }));
    setBackupDestinations.mockResolvedValue(undefined);
    await mountPanel();
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: /Back up to Google Drive/ });
    expect(screen.getByText("(grant access above to use)")).toBeTruthy();
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(setBackupDestinations).toHaveBeenCalledWith(true, false));
  });

  it("still won't let Google Drive be ticked without access", async () => {
    getBackupSchedule.mockResolvedValue(schedule({ gdrive_enabled: false }));
    backupGdriveStatus.mockResolvedValue(gdriveStatus({ has_write_scope: false }));
    await mountPanel();
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: /Back up to Google Drive/ });
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });

  it("marks a ticked destination this computer can't use, and shows when each last ran", async () => {
    getBackupSchedule.mockResolvedValue(
      schedule({ proton_last_backup_at: "2026-03-04T12:00:00Z" }),
    );
    backupGdriveStatus.mockResolvedValue(gdriveStatus({ has_write_scope: false }));
    await mountPanel();
    expect(
      await screen.findByText("Weekly → Google Drive (no access on this computer), Proton Drive"),
    ).toBeTruthy();
    expect(screen.getByText("to Proton Drive").nextSibling?.textContent).toMatch(/^04-03/);
    expect(screen.getByText("to Google Drive").nextSibling?.textContent).toBe("None yet");
    // Proton still works, so scheduled backups do run.
    expect(screen.queryByText(/scheduled backups won.t run/)).toBeNull();
  });

  it("warns when nothing ticked can be used on this computer", async () => {
    protonStatus.mockResolvedValue({ connected: false, account: null, error: null, version: null });
    backupGdriveStatus.mockResolvedValue(gdriveStatus({ has_write_scope: false }));
    await mountPanel();
    expect(await screen.findByText(/scheduled backups won.t run/)).toBeTruthy();
    expect(screen.getByText(/Proton Drive \(not connected on this computer\)/)).toBeTruthy();
  });

  it("marks and warns about nothing while the destinations are still being checked", async () => {
    protonCliStatus.mockReturnValue(new Promise(() => {}));
    backupGdriveStatus.mockReturnValue(new Promise(() => {}));
    await mountPanel();
    expect(screen.getByText("Weekly → Google Drive, Proton Drive")).toBeTruthy();
    expect(screen.queryByText(/scheduled backups/)).toBeNull();
  });

  it("offers only Off until a passphrase is remembered, and says why", async () => {
    getBackupSchedule.mockResolvedValue(schedule({ frequency: "off", passphrase_stored: false }));
    render(<BackupSettings />);
    const daily = await screen.findByRole<HTMLOptionElement>("option", { name: "Daily" });
    expect(daily.disabled).toBe(true);
    expect(screen.getByRole<HTMLOptionElement>("option", { name: "Off" }).disabled).toBe(false);
    expect(screen.getByText(/to turn on automatic backups/)).toBeTruthy();
  });
});

describe("How a run to a file ended is said once", () => {
  // Every window hears every run: this tab, and the strip through the store that App follows.
  function heard(e: object) {
    const event = { dest: "/home/me/a.pmbackup", stopping: false, ...e } as BackupEvent;
    act(() => {
      fileRunHeard(event);
      for (const [hear] of onBackupProgress.mock.calls) hear(event);
    });
  }
  const said = (words: RegExp) => screen.queryAllByText(words).length;
  const onTab = (tab: "backup" | "another") => (
    <>
      <FileRunStrip onBackupTab={tab === "backup"} />
      {tab === "backup" && <BackupSettings />}
    </>
  );

  /** The tab as it is in Settings, under the strip, and a backup to a file begun on it. */
  async function begun() {
    let end: () => void = () => {};
    saveFileDialog.mockResolvedValue("/home/me/a.pmbackup");
    createLocalBackup.mockReturnValue(new Promise<void>((resolve) => (end = resolve)));
    const view = render(onTab("backup"));
    const passphrase = { target: { value: "correct horse battery staple" } };
    fireEvent.change(await screen.findByPlaceholderText("Backup passphrase"), passphrase);
    fireEvent.change(screen.getByPlaceholderText("Confirm passphrase"), passphrase);
    fireEvent.click(screen.getByRole("button", { name: "Save to this computer…" }));
    await waitFor(() => expect(createLocalBackup).toHaveBeenCalled());
    heard({ type: "phase", kind: "backup", phase: "pack", fraction: 0.5 });
    return {
      go: async (tab: "backup" | "another") => {
        view.rerender(onTab(tab));
        await act(async () => {});
      },
      ends: async () => {
        heard({
          type: "finished",
          kind: "backup",
          report: { kind: "backup", failed_destinations: [], retention_notes: [] },
        });
        await act(async () => end());
      },
    };
  }

  afterEach(() => {
    heard({ type: "failed", kind: "backup", message: "" });
    act(dismissFileRun);
  });

  it("by the tab, if it was open all the while", async () => {
    // At its top, which is out of sight of the button.
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    const { ends } = await begun();
    expect(shown.mock.contexts).toEqual([document.querySelector("[data-help=settings-backup]")]);
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    await ends();
    expect(said(/Backup saved to \/home\/me\/a\.pmbackup/)).toBe(1);
    expect(said(/Your backup was saved to/)).toBe(0);
  });

  it("by the strip, if somebody left the tab and came back", async () => {
    const { go, ends } = await begun();
    await go("another");
    await go("backup");
    await ends();
    expect(said(/Your backup was saved to \/home\/me\/a\.pmbackup/)).toBe(1);
    expect(said(/Backup saved to/)).toBe(0);
  });

  it("by the strip alone, why an export failed", async () => {
    render(onTab("backup"));
    await act(async () => {});
    heard({ type: "failed", kind: "export", message: "the disk is full" });
    expect(said(/the disk is full/)).toBe(1);
    expect(screen.getByRole("alert").textContent).toContain("Export: the disk is full");
    act(dismissFileRun);
    expect(said(/the disk is full/)).toBe(0);
    // Nor when the tab is opened again, which asks what the last run came to.
    cleanup();
    const last = await backupStatus();
    backupStatus.mockResolvedValue({ ...last, kind: "export", last_error: "the disk is full" });
    render(onTab("backup"));
    await act(async () => {});
    expect(said(/the disk is full/)).toBe(0);
  });

  it("by the tab alone, why a backup failed", async () => {
    render(onTab("backup"));
    await act(async () => {});
    heard({ type: "failed", kind: "backup", message: "the disk is full" });
    expect(said(/the disk is full/)).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
