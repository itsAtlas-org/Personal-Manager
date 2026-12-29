// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The open-error gate never offers to start fresh for a store a newer PM wrote (INVARIANTS.md
// I-28). That store opened fine and is whole; "Start fresh" would take the user's library out of
// the way to fix a version gap an update closes. The backend refuses the reset for this code too
// (wipe.rs `reset_refusal`), but the screen must not lead anyone to it in the first place, so this
// pins both halves of the screen: the update story is told, and neither escape hatch is drawn.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkHalfChangedVault,
  leaveVaultKeepCopy,
  resetAfterOpenError,
  retryOpenVault,
  vaultStatus,
} from "../lib/ipc";
import type { VaultFaultCode, VaultStatus } from "../lib/types";
import { VaultOpenError } from "./VaultOpenError";

vi.mock("../lib/ipc", () => ({
  checkHalfChangedVault: vi.fn(),
  createReplacementStore: vi.fn(),
  detachFromSharedVault: vi.fn(),
  leaveVaultKeepCopy: vi.fn(),
  vaultFaultOf: (e: { fault?: unknown }) => e.fault ?? null,
  // Not read, unless a test says what there is to read.
  vaultStatus: vi.fn(() => Promise.reject(new Error("no answer"))),
  resetAfterOpenError: vi.fn(),
  retryOpenVault: vi.fn(),
  acknowledgeDeletedSharedVault: vi.fn(),
  repairVaultAccess: vi.fn(),
}));

// `<Button>` reaches for `useTheme`, and the real provider pulls in IPC. Same stub the other
// component tests use.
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** A locally-owned vault (no pointer) whose boot open failed with `code`. */
function statusWith(code: VaultFaultCode, message: string): VaultStatus {
  return {
    mode: "device",
    needs_unlock: false,
    markdown_encrypted: false,
    location: "/data/pm",
    vault_id: "v-1",
    retrieval_rebuild_needed: false,
    fault: { code, op: "open the vault's database", path: null, message },
    pointed_root: null,
    has_set_aside_vault: false,
    retired_root: null,
    deleted_notice: null,
    is_owner: true,
    ownership: "device",
    ownership_transfer: null,
    meta_warning: null,
    notice: null,
    change_unfinished: false,
    copy_mode: null,
    fresh_start: null,
  };
}

const NEWER = "This data was written by a newer version of PM. Update PM to open it.";

describe("VaultOpenError — a newer PM's store", () => {
  it("tells the update story and offers no destructive recovery", () => {
    render(<VaultOpenError status={statusWith("newer-store", NEWER)} onResolved={() => {}} />);
    expect(screen.getByRole("heading", { name: "This vault needs a newer PM" })).toBeTruthy();
    expect(screen.getByText(NEWER)).toBeTruthy();
    // Neither escape hatch is drawn: no "Start fresh" reveal, no empty-store replacement.
    expect(screen.queryByText("Still won't open?")).toBeNull();
    expect(screen.queryByText(/start fresh/i)).toBeNull();
    expect(screen.queryByText("Start a new empty store")).toBeNull();
    // Trying again stays harmless and available.
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("says whose PM to open for a half-changed vault, and offers no destructive recovery", () => {
    const words = "PM in the account Ramit is part-way through changing this vault.";
    render(<VaultOpenError status={statusWith("half-changed", words)} onResolved={() => {}} />);
    expect(
      screen.getByRole("heading", { name: "This vault is part-way through a change" }),
    ).toBeTruthy();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText("Still won't open?")).toBeNull();
    expect(screen.queryByText(/antivirus/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("looks through a half-changed shared vault when its other PM is gone, and then opens it", async () => {
    const status = statusWith("half-changed", "PM in the account Ramit is changing this vault.");
    const { rerender } = render(<VaultOpenError status={status} onResolved={() => {}} />);
    expect(screen.queryByText(/Can't open PM there/)).toBeNull();

    const onResolved = vi.fn();
    rerender(<VaultOpenError status={{ ...status, mode: "passphrase" }} onResolved={onResolved} />);
    fireEvent.click(screen.getByText(/Can't open PM there/));
    fireEvent.change(screen.getByLabelText("The vault's passphrase"), {
      target: { value: "a passphrase" },
    });
    const look = screen.getByRole("button", { name: "Look through the vault" });
    vi.mocked(checkHalfChangedVault).mockRejectedValueOnce("It isn't whole.");
    fireEvent.click(look);
    expect(await screen.findByText("It isn't whole.")).toBeTruthy();
    expect(retryOpenVault).not.toHaveBeenCalled();

    fireEvent.click(look);
    await waitFor(() => expect(onResolved).toHaveBeenCalled());
    expect(checkHalfChangedVault).toHaveBeenLastCalledWith("a passphrase");
    expect(retryOpenVault).toHaveBeenCalledTimes(1);
  });

  it("asks for what the launch left to it, once, and says what PM is doing meanwhile", async () => {
    let done = () => {};
    vi.mocked(retryOpenVault).mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    const onResolved = vi.fn();
    const status = { ...statusWith("putting-right", "It stopped."), change_unfinished: true };
    render(
      <StrictMode>
        <VaultOpenError status={status} onResolved={onResolved} />
      </StrictMode>,
    );
    expect(screen.getByRole("heading", { name: "Putting your vault back…" })).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(retryOpenVault).toHaveBeenCalledTimes(1);
    done();
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
  });

  it("shows why it couldn't be put right, with the ways out for that", async () => {
    const message = "The vault isn't at /mnt/drive right now.";
    const fault = { code: "half-changed", op: "", path: null, message };
    const refused = Object.assign(new Error(message), { fault, toString: () => message });
    vi.mocked(retryOpenVault).mockRejectedValueOnce(refused);
    const status = { ...statusWith("putting-right", "It stopped."), change_unfinished: true };
    render(<VaultOpenError status={status} onResolved={() => {}} />);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "This vault is part-way through a change" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Leave this vault/ })).toBeTruthy();
    // Not by itself again.
    expect(retryOpenVault).toHaveBeenCalledTimes(1);

    // The next try can find something else, which has another way out.
    const other = { ...fault, code: "store-missing", message: "The database isn't there." };
    const missing = Object.assign(new Error(other.message), { fault: other });
    vi.mocked(retryOpenVault).mockRejectedValueOnce(missing);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Start a new empty store")).toBeTruthy();
  });

  it("says before leaving what it takes to open the copy, and what it means for others", () => {
    const base = { ...statusWith("half-changed", "It stopped."), change_unfinished: true };
    const show = (over: Partial<VaultStatus>) => {
      cleanup();
      render(<VaultOpenError status={{ ...base, ...over }} onResolved={() => {}} />);
      fireEvent.click(screen.getByRole("button", { name: "Leave this vault and keep the copy" }));
    };
    show({ pointed_root: "/mnt/drive/vault", copy_mode: "passphrase" });
    expect(screen.getByText(/other accounts share this vault/)).toBeTruthy();
    expect(screen.getByText(/join its folder in Settings/)).toBeTruthy();
    show({ copy_mode: "device" });
    expect(screen.queryByText(/other accounts share this vault/)).toBeNull();
    expect(screen.getByText(/PM can't open it from there yet/)).toBeTruthy();
    show({ copy_mode: null });
    expect(screen.queryByText(/PM never deletes it/)).toBeNull();
    expect(screen.getByText(/isn't in its place/)).toBeTruthy();
  });

  it("leaves a vault that can't be put right only after saying what stays where", async () => {
    const status: VaultStatus = {
      ...statusWith("half-changed", "The vault isn't there."),
      pointed_root: "/mnt/drive/vault",
      change_unfinished: true,
      copy_mode: "passphrase",
    };
    const { rerender } = render(<VaultOpenError status={status} onResolved={() => {}} />);
    // The ordinary step back would be refused.
    expect(screen.queryByText(/Use a vault on this account instead/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave this vault and keep the copy" }));
    expect(screen.getByText(/Nothing is deleted:/)).toBeTruthy();
    expect(screen.getByText(/stays in \/mnt\/drive\/vault/)).toBeTruthy();
    expect(screen.getByText(/PM never deletes it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(leaveVaultKeepCopy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Leave this vault and keep the copy" }));
    vi.mocked(leaveVaultKeepCopy).mockRejectedValueOnce("The disk is full.");
    fireEvent.click(screen.getByRole("button", { name: "Leave this vault" }));
    expect(await screen.findByText("The disk is full.")).toBeTruthy();
    expect(leaveVaultKeepCopy).toHaveBeenCalledTimes(1);

    // Somebody else's change is theirs: there is no copy here, and the step back works.
    rerender(
      <VaultOpenError status={{ ...status, change_unfinished: false }} onResolved={() => {}} />,
    );
    expect(screen.queryByText("Leave this vault and keep the copy")).toBeNull();
    expect(screen.getByText(/Use a vault on this account instead/)).toBeTruthy();
  });
});

describe("VaultOpenError — a folder that doesn't answer", () => {
  const PLACE = "/mnt/drive/vault";
  const NO_ANSWER = `PM asked for the vault's folder, ${PLACE}, and got no answer.`;
  const silent: VaultStatus = {
    ...statusWith("not-answering", NO_ANSWER),
    pointed_root: PLACE,
  };
  const heading = () => screen.getByRole("heading").textContent;
  const buttons = () => screen.getAllByRole("button").map((button) => button.textContent);

  it("says so, names the folder, and offers what a missing vault does", () => {
    render(<VaultOpenError status={silent} onResolved={() => {}} />);
    expect(heading()).toBe("Your vault's folder isn't answering");
    expect(screen.getByText(NO_ANSWER)).toBeTruthy();
    expect(screen.getByText(/Make sure its drive is on and connected/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/antivirus/);
    const offered = buttons();
    expect(offered).toEqual(["Try again", "Use a vault on this account instead"]);
    cleanup();
    const missing = { ...statusWith("not-found", "It isn't there."), pointed_root: PLACE };
    render(<VaultOpenError status={missing} onResolved={() => {}} />);
    expect(buttons()).toEqual(offered);
  });

  it("is busy while it asks again, comes back with the answer, and opens once there is one", async () => {
    const onResolved = vi.fn();
    render(<VaultOpenError status={silent} onResolved={onResolved} />);
    const fault = silent.fault!;
    const refused = Object.assign(new Error(NO_ANSWER), { fault, toString: () => NO_ANSWER });
    let refuse = () => {};
    vi.mocked(retryOpenVault).mockReturnValueOnce(
      new Promise((_, reject) => (refuse = () => reject(refused))),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    const busy = screen.getByRole("button", { name: "Trying again…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(retryOpenVault).toHaveBeenCalledTimes(1);

    refuse();
    const again = (await screen.findByRole("button", { name: "Try again" })) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(screen.getByText(NO_ANSWER)).toBeTruthy();
    expect(onResolved).not.toHaveBeenCalled();

    // It answers, and what is there is another story.
    const gone = { ...fault, code: "no-vault", message: "There is no vault in there." };
    const found = Object.assign(new Error(gone.message), { fault: gone });
    vi.mocked(retryOpenVault).mockRejectedValueOnce(found);
    fireEvent.click(again);
    await waitFor(() => expect(heading()).toBe("Couldn't open your vault"));

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
  });

  it("offers the look with the passphrase once the drive is back and the vault half-changed", async () => {
    // Nobody could say yet that the vault has a passphrase.
    render(<VaultOpenError status={silent} onResolved={() => {}} />);
    expect(screen.queryByText("Can't open PM there any more?")).toBeNull();
    const message = "PM in the account Ramit is part-way through changing this vault.";
    const fault = { ...silent.fault!, code: "half-changed" as const, message };
    const refused = Object.assign(new Error(message), { fault, toString: () => message });
    vi.mocked(retryOpenVault).mockRejectedValueOnce(refused);
    vi.mocked(vaultStatus).mockResolvedValueOnce({ ...silent, fault, mode: "passphrase" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(await screen.findByText("Can't open PM there any more?"));
    expect(screen.getByLabelText("The vault's passphrase")).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("says what leaving means while a change is unfinished", () => {
    render(
      <VaultOpenError status={{ ...silent, change_unfinished: true }} onResolved={() => {}} />,
    );
    expect(buttons()).toEqual(["Try again", "Leave this vault and keep the copy"]);
    expect(screen.getByText(/PM then stops trying to put this vault right/)).toBeTruthy();
  });
});

describe("VaultOpenError — Start fresh", () => {
  const BRICK = "could not open database (wrong key or corrupt file)";
  const open = (onResolved = () => {}) => {
    render(<VaultOpenError status={statusWith("other", BRICK)} onResolved={onResolved} />);
    fireEvent.click(screen.getByText("Still won't open?"));
  };
  const freshButton = () => screen.queryByRole("button", { name: "Start fresh" });

  it("says that nothing is deleted and where the vault goes, and asks for no phrase", () => {
    open();
    expect(resetAfterOpenError).not.toHaveBeenCalled();
    const said = screen.getByText("Nothing is deleted.").parentElement!.textContent;
    expect(said).toContain("to a new folder called vault-put-aside-… in /data/pm.");
    expect(said).toContain("You can delete it later in Settings → Storage.");
    expect(document.body.textContent).not.toMatch(/permanently deletes|to confirm/);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(freshButton()).toBeNull();
    expect(resetAfterOpenError).not.toHaveBeenCalled();
  });

  it("starts over in the new vault once the old one is out of the way", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    open();
    fireEvent.click(freshButton()!);
    fireEvent.click(screen.getByRole("button", { name: "Starting fresh…" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(resetAfterOpenError).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("stays on the page with the reason when the vault couldn't be moved", async () => {
    vi.mocked(resetAfterOpenError).mockRejectedValueOnce("Nothing was deleted. Try again.");
    open();
    fireEvent.click(freshButton()!);
    expect(await screen.findByText("Nothing was deleted. Try again.")).toBeTruthy();
    expect((freshButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("goes on with Try again when part of the vault isn't back in its place", async () => {
    const fault = {
      code: "half-changed",
      op: "",
      path: null,
      message: "Nothing has been deleted.",
    };
    const half = Object.assign(new Error(fault.message), { fault });
    vi.mocked(resetAfterOpenError).mockRejectedValueOnce(half);
    open();
    fireEvent.click(freshButton()!);
    expect(await screen.findByText(/Nothing has been deleted/)).toBeTruthy();
    expect(freshButton()).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
