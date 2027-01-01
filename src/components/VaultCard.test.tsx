// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The vault owner gate, at the surface the user actually touches. The backend refuses a joiner's
// re-key without an explicit takeover flag and refuses their "Make private" outright; if this card
// disagreed about either, the user would meet a raw error string instead of a decision they could
// make. Both halves are worth pinning here rather than reading, because the failure modes are
// asymmetric and both bad: a checkbox that doesn't gate hands a joiner a silent takeover in one
// click, and a checkbox shown on an OWNED vault teaches every legitimate owner to tick a warning
// away every time they rotate their own passphrase.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultCard } from "./VaultCard";
import type { VaultStatus } from "../lib/types";

const changeVaultPassphrase = vi.fn(async () => ({ warnings: [] }));
const makeVaultPrivate = vi.fn(async () => ({ warnings: [] }));
const setFilesEncrypted = vi.fn(async () => ({ warnings: [] }));
const vaultStatus = vi.fn();

const PASS = "correct horse battery staple";

/** `jest-dom` is not installed (no `toBeDisabled`), so read the property the suite already has. */
const disabled = (el: HTMLElement) => (el as HTMLButtonElement).disabled;

// The whole module is replaced, so every wrapper this card OR its children import must be present —
// ShareVaultWizard, PassphraseStrengthMeter, VaultRecovery and VaultJoin all reach for their own.
vi.mock("../lib/ipc", () => ({
  adoptSharedVault: vi.fn(),
  changeVaultPassphrase: (...args: unknown[]) => changeVaultPassphrase(...(args as [])),
  deleteSharedVault: vi.fn(),
  detachFromSharedVault: vi.fn(),
  exportPlaintextMarkdown: vi.fn(),
  forgetVaultPassphrase: vi.fn(),
  makeVaultPrivate: (...args: unknown[]) => makeVaultPrivate(...(args as [])),
  setFilesEncrypted: (...args: unknown[]) => setFilesEncrypted(...(args as [])),
  vaultStatus: () => vaultStatus(),
  // Children.
  scorePassphrase: vi.fn(async () => ({
    score: 4,
    acceptable: true,
    too_short: false,
    padded: false,
    warning: null,
    suggestions: [],
  })),
  acknowledgeDeletedSharedVault: vi.fn(),
  repairVaultAccess: vi.fn(),
  vaultFaultOf: () => null,
  createShareableVault: vi.fn(),
  linkVaultAccount: vi.fn(),
  listLocalAccounts: vi.fn(async () => []),
  moveVault: vi.fn(),
  suggestSharedVaultLocation: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));

// Same stub the other component tests use: <Button> reaches for `useTheme`, and the real
// ThemeProvider pulls in IPC.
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

function status(over: Partial<VaultStatus> = {}): VaultStatus {
  return {
    mode: "passphrase",
    needs_unlock: false,
    markdown_encrypted: true,
    location: "D:\\Shared\\PM",
    vault_id: "v1",
    retrieval_rebuild_needed: false,
    fault: null,
    pointed_root: "D:\\Shared\\PM",
    has_set_aside_vault: true,
    retired_root: null,
    deleted_notice: null,
    is_owner: false,
    ownership: "joined",
    ownership_transfer: null,
    meta_warning: null,
    notice: null,
    change_unfinished: false,
    copy_mode: null,
    fresh_start: null,
    ...over,
  };
}

/** Render the card and expand the sharing disclosure the controls now live behind (#712).
 *
 *  Not optional politeness: `Collapsible` keeps its body MOUNTED and marks it `inert`, and jsdom
 *  implements neither `inert` nor the CSS that hides it — so every query below would keep passing
 *  against controls a real user cannot reach until they expand this. */
async function openSharing() {
  render(<VaultCard />);
  fireEvent.click(await screen.findByRole("button", { name: "This shared vault" }));
}

/** Render the card and open its "Change passphrase…" panel with a matching, strong passphrase. */
async function openChangePanel() {
  await openSharing();
  fireEvent.click(await screen.findByRole("button", { name: /change passphrase…/i }));
  fireEvent.change(screen.getByPlaceholderText("New passphrase"), { target: { value: PASS } });
  fireEvent.change(screen.getByPlaceholderText("Confirm new passphrase"), {
    target: { value: PASS },
  });
  return screen.getByRole("button", { name: /^change passphrase$/i });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

// The cover over the change takes focus and hands it back while the pressed button is still disabled, so
// it lands on nothing (or on Settings itself), and the end of the change was said to nobody.
describe("VaultCard, when a change is over", () => {
  /** Press Change passphrase, lose focus as the cover does, and let the change end. */
  async function change(end: () => Promise<{ warnings: never[] }>) {
    vaultStatus.mockResolvedValue(status({ ownership: "owned", is_owner: true }));
    const button = await openChangePanel();
    let finish = () => {};
    changeVaultPassphrase.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve));
      return end();
    });
    button.focus();
    fireEvent.click(button);
    expect(disabled(button)).toBe(true);
    button.blur();
    return { button, finish: () => act(async () => finish()) };
  }

  it("says so in a status line that was there all along, with focus back in the card", async () => {
    const { finish } = await change(async () => ({ warnings: [] }));
    const line = screen.getAllByRole("status").find((e) => e.textContent === "")!;
    await finish();
    expect(line.textContent).toBe("Passphrase changed.");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "This shared vault" }));
  });

  it("says why it failed in an alert that breaks between words, with focus on the button", async () => {
    const why = "io error: Permission denied. Anything you do before then will be undone.";
    const { button, finish } = await change(() => Promise.reject(why));
    await finish();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(why);
    expect(alert.className).toContain("break-words");
    expect(document.activeElement).toBe(button);
  });

  it("leaves focus the person has put somewhere since", async () => {
    const { finish } = await change(() => Promise.reject("no"));
    const other = screen.getByPlaceholderText("New passphrase");
    other.focus();
    await finish();
    expect(document.activeElement).toBe(other);
  });
});

describe("VaultCard, encrypting the files of a private vault", () => {
  const files = () => screen.findByRole("switch", { name: "Encrypt your files too" });
  const own = (over: Partial<VaultStatus> = {}) =>
    status({ mode: "device", ownership: "device", markdown_encrypted: false, ...over });

  it("is off, and turning it on asks first and says what is given up", async () => {
    vaultStatus.mockResolvedValue(own());
    render(<VaultCard />);
    const toggle = await files();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(setFilesEncrypted).not.toHaveBeenCalled();
    expect(screen.getByText(/only a PM backup brings your files back/)).toBeTruthy();

    vaultStatus.mockResolvedValue(own({ markdown_encrypted: true }));
    fireEvent.click(screen.getByRole("button", { name: "Encrypt files" }));
    await screen.findByText("Your files are now encrypted.");
    expect(setFilesEncrypted).toHaveBeenCalledWith(true);
    expect((await files()).getAttribute("aria-checked")).toBe("true");
  });

  it("goes back to plain files the same way, and Cancel changes nothing", async () => {
    vaultStatus.mockResolvedValue(own({ markdown_encrypted: true }));
    render(<VaultCard />);
    fireEvent.click(await files());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Stop encrypting" })).toBeNull();
    fireEvent.click(await files());
    fireEvent.click(screen.getByRole("button", { name: "Stop encrypting" }));
    await screen.findByText("Your files are plain Markdown again.");
    expect(setFilesEncrypted.mock.calls).toEqual([[false]]);
  });

  it("is not there on a shared vault, whose files are always encrypted", async () => {
    vaultStatus.mockResolvedValue(status());
    render(<VaultCard />);
    await screen.findByText("Shareable (passphrase-protected)");
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("VaultCard, what is encrypted", () => {
  /** The state of things, once the vault's status has answered. */
  const line = async () => {
    await screen.findByText("Vault");
    return screen.getByLabelText("How your data is kept").textContent;
  };

  it("says the Markdown files are readable on a vault that is private to this device", async () => {
    vaultStatus.mockResolvedValue(status({ mode: "device", markdown_encrypted: false }));
    render(<VaultCard />);
    const said = await line();
    expect(said).toContain("Private to this device");
    expect(said).toContain("PM’s databaseEncrypted");
    expect(said).toMatch(/Not encrypted: any tool can read these Markdown files/);
  });

  it("says they are encrypted too on a vault that encrypts them", async () => {
    vaultStatus.mockResolvedValue(status());
    render(<VaultCard />);
    expect(await line()).toMatch(
      /PM’s databaseEncryptedDocuments and chatsEncrypted Markdown files/,
    );
    // A passphrase vault says there is one, and that losing it loses the vault.
    expect(await line()).toContain("a lost passphrase can’t be recovered");
  });
});

describe("VaultCard — the vault owner gate", () => {
  it("starts with sharing folded away", async () => {
    // #712 demoted it deliberately: sharing one vault between accounts on one PC is niche, and it
    // had been sitting at the same level as "where is my data", which is a question everybody has.
    // The disclosure closed is the demotion — an open one would be the same prominence with extra
    // chrome.
    vaultStatus.mockResolvedValue(status());
    render(<VaultCard />);
    const toggle = await screen.findByRole("button", {
      name: "This shared vault",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // What must NOT fold: the state readout. It says what this vault currently is, and a status
    // hidden behind a click is a status nobody reads.
    expect(screen.getByText(/shareable \(passphrase-protected\)/i)).toBeTruthy();
  });

  it("offers a private vault no sharing, which begins in the Developer tab, but opens a shared one", async () => {
    vaultStatus.mockResolvedValue(status({ mode: "device", ownership: "device" }));
    render(<VaultCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Open a shared vault" }));
    screen.getByRole("button", { name: "Open an existing shared vault…" });
    expect(screen.queryByRole("button", { name: /Share with|Manage sharing/ })).toBeNull();
  });

  it("keeps a joiner's Change disabled until the takeover box is ticked, then sends true", async () => {
    vaultStatus.mockResolvedValue(status({ ownership: "joined" }));
    const change = await openChangePanel();

    // The warning is present and the action is unavailable, even though the passphrase itself is
    // perfectly valid — the block is the ownership decision, not the passphrase.
    expect(screen.getByRole("alert").textContent).toMatch(/created by another account/i);
    expect(disabled(change)).toBe(true);

    fireEvent.click(screen.getByRole("checkbox"));
    expect(disabled(change)).toBe(false);
    fireEvent.click(change);

    await waitFor(() => expect(changeVaultPassphrase).toHaveBeenCalledTimes(1));
    expect(changeVaultPassphrase).toHaveBeenCalledWith(PASS, true);
  });

  it.each(["owned", "unknown"] as const)(
    "shows no checkbox for an %s vault and sends false",
    async (ownership) => {
      // `unknown` is every shared vault off Windows and every vault from before ownership was
      // recorded. It must rotate exactly as it always did — the gate falls open there by design.
      vaultStatus.mockResolvedValue(status({ ownership }));
      const change = await openChangePanel();

      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(disabled(change)).toBe(false);
      fireEvent.click(change);

      await waitFor(() => expect(changeVaultPassphrase).toHaveBeenCalledTimes(1));
      expect(changeVaultPassphrase).toHaveBeenCalledWith(PASS, false);
    },
  );

  it("offers a joiner the leave affordance instead of Make private, and never calls it", async () => {
    vaultStatus.mockResolvedValue(status({ ownership: "joined" }));
    await openSharing();
    fireEvent.click(await screen.findByRole("button", { name: /make private…/i }));

    expect(screen.queryByRole("button", { name: /^make private$/i })).toBeNull();
    expect(
      disabled(screen.getByRole("button", { name: /use a vault on this account instead/i })),
    ).toBe(false);
    expect(makeVaultPrivate).not.toHaveBeenCalled();
  });

  it("offers no dead leave button when a joined vault isn't pointed", async () => {
    // Reachable without any second account: a shareable vault left in this profile's own folder,
    // whose owner's SID has since changed (domain move, account recreated), reads as `joined` on the
    // user's OWN vault. `detachFromSharedVault` retires a POINTER, so with none it silently does
    // nothing — PM must not offer it. The way forward is the re-key hatch, not this panel.
    vaultStatus.mockResolvedValue(status({ ownership: "joined", pointed_root: null }));
    await openSharing();
    fireEvent.click(await screen.findByRole("button", { name: /make private…/i }));

    expect(screen.queryByRole("button", { name: /^make private$/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /use a vault on this account instead/i }),
    ).toBeNull();
    expect(makeVaultPrivate).not.toHaveBeenCalled();
  });

  it("still offers Make private on a vault this account owns", async () => {
    vaultStatus.mockResolvedValue(status({ ownership: "owned", is_owner: true }));
    await openSharing();
    fireEvent.click(await screen.findByRole("button", { name: /make private…/i }));

    expect(disabled(screen.getByRole("button", { name: /^make private$/i }))).toBe(false);
    expect(
      screen.queryByRole("button", { name: /use a vault on this account instead/i }),
    ).toBeNull();
  });

  it("states a recorded takeover, so the field is not written and never read", async () => {
    // The record rides under the vault metadata's MAC; if nothing displayed it, a takeover would be
    // tamper-evident to PM and invisible to the person it happened to.
    vaultStatus.mockResolvedValue(
      status({
        ownership: "joined",
        ownership_transfer: {
          from_sid: "S-1-5-21-1-2-3-1001",
          to_sid: "S-1-5-21-1-2-3-1002",
          // A PAST year, so `formatDate` keeps it (it drops the year within the current one) and
          // this assertion doesn't quietly change meaning on 1 January. Midday UTC, so no timezone
          // the suite runs in can shift the calendar day.
          at: "2025-01-02T12:00:00Z",
        },
      }),
    );
    render(<VaultCard />);
    expect(await screen.findByText(/ownership of this vault was transferred/i)).toBeTruthy();
    expect(screen.getByText("02-01-2025")).toBeTruthy();
  });
});
