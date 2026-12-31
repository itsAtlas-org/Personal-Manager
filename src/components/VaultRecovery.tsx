// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The two small recovery pieces shared by every vault surface (issue #343):
//
//  - RepairAccessButton — the one-click way out of an access-DENIED vault folder. It
//    drives `repair_vault_access` (re-grant this account, restore the lockdown, reopen);
//    when even that fails, it reveals a copyable run-as-Administrator recipe instead of
//    a dead end — PM itself never elevates.
//  - DetachConfirm — the consent gate in front of "use a vault on this account instead".
//    Detaching an owner whose vault moved into the shared folder lands on a fresh EMPTY
//    vault; doing that silently is how the lockout incident read as total data loss. The
//    copy states exactly which vault the user is about to get, and that nothing in the
//    shared folder is deleted.
//  - LeaveConfirm — the same before leaving a vault that a stopped change left broken.

import { useState } from "react";
import { acknowledgeDeletedSharedVault, repairVaultAccess } from "../lib/ipc";
import type { DeletedVaultNotice as DeletedNotice, VaultStatus } from "../lib/types";
import { formatDateOnly } from "../lib/format";
import { PLATFORM } from "../lib/setupGuide";
import { GateScreen } from "./GateScreen";
import { Button, Callout, Dialog } from "./ui";
import { say, sayWith } from "../kit/lib/words";

/** The admin fallback recipe for `path`, shown when in-app repair fails. `%USERNAME%`
 *  is expanded by the user's own shell, so the line is copyable as-is. */
function repairRecipe(path: string): { grant: string; takeown: string } {
  return {
    grant: `icacls "${path}" /grant "%USERNAME%:(OI)(CI)F" /T /C`,
    takeown: `takeown /f "${path}" /r /d y`,
  };
}

/** A copyable one-liner in a monospace block (the wizard's `pre` treatment). */
function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-[var(--radius-sm)] border border-border bg-bg px-3 py-2 font-mono text-xs text-ink3">
        {command}
      </pre>
      <Button
        variant="tertiary"
        onClick={() => {
          // `?.` short-circuits the whole chain, so a webview without a clipboard leaves the button
          // inert instead of throwing out of the handler. Not in this release's range, but it is the
          // same one-character omission as the reader's Copy — and this one is on the recovery path,
          // which is the worst possible place for a click to raise.
          void navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? say("Copied ✓") : say("Copy")}
      </Button>
    </div>
  );
}

export function RepairAccessButton({
  path,
  onRepaired,
  variant = "primary",
}: {
  /** The vault folder being repaired (for the fallback recipe). */
  path: string | null;
  /** Called when the folder answers again — reload vault status; a repaired-but-still-
   *  locked vault falls through to the unlock prompt from there. */
  onRepaired: () => void;
  variant?: "primary" | "secondary";
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  async function repair() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const outcome = await repairVaultAccess();
      setWarnings(outcome.warnings);
      onRepaired();
    } catch (e) {
      setFailure(String(e));
    } finally {
      setBusy(false);
    }
  }

  const recipe = path ? repairRecipe(path) : null;
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-2">
      <Button variant={variant} disabled={busy} onClick={() => void repair()}>
        {busy ? say("Repairing…") : say("Repair access")}
      </Button>
      {warnings.map((w, i) => (
        <p key={i} className="break-words text-xs text-ink3">
          {w}
        </p>
      ))}
      {failure && (
        <div className="w-full rounded-[var(--radius)] border border-border bg-surface p-3 text-left">
          <p className="break-words text-xs text-st-due">{failure}</p>
          {/* The recipe is PowerShell and the re-add path is the Windows-only "Manage sharing", so
              a Mac or Linux is told what has to change and not handed commands that can't run. */}
          {PLATFORM === "windows" ? (
            <>
              <p className="mt-2 text-xs text-ink3">
                {sayWith(
                  "PM couldn't repair it from this account. If this vault is <b>yours</b>, open PowerShell as Administrator (Win+X → Terminal (Admin)), run the line below, then try again:",
                  { b: (c) => <strong>{c}</strong> },
                )}
              </p>
              {recipe && (
                <div className="mt-2 space-y-2">
                  <CommandLine command={recipe.grant} />
                  <p className="text-xs text-ink3">
                    {say(
                      "If Windows still says access is denied, take ownership first, then re-run the line above:",
                    )}
                  </p>
                  <CommandLine command={recipe.takeown} />
                </div>
              )}
              <p className="mt-2 text-xs text-ink3">
                {say(
                  "If someone else set the vault up, ask them to open PM on their account and re-add you: Settings → Data & Security → Manage sharing.",
                )}
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-xs text-ink3">
                {sayWith(
                  "PM couldn't repair it from this account. If this vault is <b>yours</b>, give this account read and write access to the vault's folder again, from the account that owns the folder or as an administrator, then try again.",
                  { b: (c) => <strong>{c}</strong> },
                )}
              </p>
              <p className="mt-2 text-xs text-ink3">
                {say(
                  "If someone else set the vault up, ask them to give your account access to the folder again.",
                )}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function DeletedVaultNotice({
  notice,
  onAcknowledged,
}: {
  /** The tombstone record: which shared folder was deleted, and when. */
  notice: DeletedNotice;
  /** Called after the switch-to-local completes — reload boot state; this screen unmounts. */
  onAcknowledged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when = notice.deleted_at ? formatDateOnly(notice.deleted_at) : null;

  async function acknowledge() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await acknowledgeDeletedSharedVault();
      onAcknowledged();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <GateScreen
      icon={
        <>
          {/* Info glyph — no icon dependency (matches the other vault gates). */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
            <path d="M12 11v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="12" cy="7.6" r="0.9" fill="currentColor" />
          </svg>
        </>
      }
    >
      <div>
        <h1 className="pm-h1">{say("The shared vault was deleted")}</h1>
        <p className="mt-1 max-w-sm text-sm text-ink3">
          {when
            ? say(
                "The shared vault was deleted by its owner on {when}. PM will switch you back to the vault on this account — anything that was only in the shared vault is no longer available here.",
                { when },
              )
            : say(
                "The shared vault was deleted by its owner. PM will switch you back to the vault on this account — anything that was only in the shared vault is no longer available here.",
              )}
        </p>
      </div>
      {error && (
        <Callout as="p" className="max-w-xs break-words">
          {error}
        </Callout>
      )}
      <Button variant="primary" disabled={busy} onClick={() => void acknowledge()}>
        {busy ? say("Switching…") : say("Continue")}
      </Button>
      <p className="max-w-sm break-all text-xs text-ink3">{notice.folder}</p>
    </GateScreen>
  );
}

/** What becomes of the copy from before the change, and what it takes to open it. */
const ABOUT_THE_COPY = {
  passphrase: say(
    "The copy PM made of it before the change stays on this computer, and PM never deletes it by itself. To open it, join its folder in Settings as you would a shared vault, with the passphrase from before the change. Then move the vault to a folder of your own.",
  ),
  device: say(
    "The copy PM made of it before the change stays on this computer, and PM never deletes it by itself. But PM can't open it from there yet: its key is only on this device. Don't remove PM's saved keys for as long as you want to keep the copy.",
  ),
  none: say(
    "The copy PM made of it before the change isn't in its place. If PM has put it aside before, it stays there.",
  ),
};

/** Before PM gives up on a vault it can't put right (`leaveVaultKeepCopy`): what stays, and where. */
export function LeaveConfirm({
  open,
  onClose,
  status,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  status: VaultStatus;
  onConfirm: () => void;
}) {
  const folder = status.pointed_root;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      widthClassName="max-w-md"
      title={say("Leave this vault and keep the copy?")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {say("Leave this vault")}
          </Button>
        </>
      }
    >
      <p className="mt-2 text-sm text-ink2">
        {status.has_set_aside_vault
          ? say(
              "PM will stop trying to put this vault right, and switch back to the vault that was set aside on this account. Nothing is deleted:",
            )
          : say(
              "PM will stop trying to put this vault right, and start a new, empty vault on this account. Nothing is deleted:",
            )}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink2">
        <li>
          {folder
            ? say(
                "The vault stays in {folder}, as the change left it. PM may not be able to open it.",
                { folder },
              )
            : say(
                "The vault is put in a folder of its own on this computer, as the change left it. PM may not be able to open it.",
              )}
        </li>
        {folder && (
          <li>
            {say(
              "If other accounts share this vault, they may not be able to open it either. They can have PM look through it with its passphrase, and get it back if everything in it opens.",
            )}
          </li>
        )}
        <li>{ABOUT_THE_COPY[status.copy_mode ?? "none"]}</li>
      </ul>
      <p className="mt-3 text-xs text-ink3">
        {say(
          "PM will say where both are. If you only have to connect a drive, or close PM in another account, do that and choose Try again instead.",
        )}
      </p>
    </Dialog>
  );
}

export function DetachConfirm({
  open,
  onClose,
  status,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  /** Drives the copy: which vault the user is about to land on, and the folder left behind. */
  status: VaultStatus | null;
  /** The caller runs the actual detach (each gate reloads differently afterwards). */
  onConfirm: () => void;
}) {
  const setAside = status?.has_set_aside_vault ?? false;
  const folder = status?.pointed_root;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      widthClassName="max-w-md"
      title={say("Switch to a vault on this account?")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {say("Switch vault")}
          </Button>
        </>
      }
    >
      <p className="mt-2 text-sm text-ink2">
        {setAside
          ? say(
              "PM will switch back to the vault that was set aside on this account when you joined the shared one.",
            )
          : say(
              "PM will start a new, empty vault on this account — the shared vault's contents won't be in it.",
            )}
      </p>
      <p className="mt-3 text-xs text-ink3">
        {folder
          ? say(
              "Nothing in {folder} is deleted. You can rejoin it any time from Settings → Data & Security with the passphrase.",
              { folder },
            )
          : say(
              "Nothing in the shared folder is deleted. You can rejoin it any time from Settings → Data & Security with the passphrase.",
            )}
      </p>
    </Dialog>
  );
}
