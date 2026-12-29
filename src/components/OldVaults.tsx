// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The old vaults and copies that PM keeps in a folder of their own and never deletes by itself: a vault
// that made room for another one ("Start fresh", or one PM couldn't put right), and the copy from before
// a change to a vault that was interrupted. Two places show them, with one way to delete one:
//
//  - OldVaults, the list in Settings → Storage, which is drawn only when there are any;
//  - FreshStartStrip, which says once after a fresh start where the old vault is.
//
// The page names one by the id PM gave it, never by a path. The backend finds the folder, and refuses one
// that is in use or that a vault may still need to be put right (vault/old.rs).

import { useCallback, useState, useSyncExternalStore } from "react";
import { deleteOldVault, showOldVault } from "../lib/ipc";
import type { OldVault, SizedVault } from "../lib/types";
import { formatBytes, formatDateOnly } from "../lib/format";
import { Button, Callout, ConfirmDialog, SectionInfo } from "./ui";

// Which ones the person has been told about, or has deleted. For this window only: what PM says about a
// fresh start it says until it is closed, and a reload of the page isn't another one.
const SAID = "pm:freshStart:";
const listeners = new Set<() => void>();
const onSaid = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const wasSaid = (id: string) => sessionStorage.getItem(SAID + id) !== null;
function said(id: string) {
  sessionStorage.setItem(SAID + id, "said");
  listeners.forEach((listener) => listener());
}

/** Ask once, then delete it. An error stays in the question, with the way to try again. */
function DeleteOldVault({
  vault,
  onDeleted,
  onClose,
}: {
  vault: OldVault & Partial<SizedVault>;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const size = vault.size_bytes === undefined ? "" : ` (${formatBytes(vault.size_bytes)})`;

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteOldVault(vault.id);
      said(vault.id);
      onDeleted();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      title={vault.is_copy ? "Delete this copy?" : "Delete this old vault?"}
      confirmLabel="Delete"
      danger
      initialFocus="cancel"
      busy={busy}
      onConfirm={() => void remove()}
      onClose={onClose}
    >
      <div className="space-y-2">
        <p>
          PM deletes this folder{size}, with every note in it. This can&apos;t be undone. If a note
          in there is nowhere else, copy it out first.
        </p>
        <p className="break-all text-xs text-ink4">{vault.folder}</p>
        {error && <Callout>{error}</Callout>}
      </div>
    </ConfirmDialog>
  );
}

/** Whether PM could show the folder, for the line below the button. */
function useShow(): [string | null, (id: string) => void] {
  const [error, setError] = useState<string | null>(null);
  const show = useCallback((id: string) => {
    setError(null);
    showOldVault(id).catch((e) => setError(String(e)));
  }, []);
  return [error, show];
}

const ABOUT = {
  vault: "PM couldn't open this vault or put it right, so it made room for another one.",
  copy: "PM made this copy before a change to a vault, and kept it because the change was interrupted.",
};

/** The list in Settings → Storage. */
export function OldVaults({
  vaults,
  reload,
}: {
  vaults: readonly SizedVault[];
  /** Read the list again, so it shows what is really left. */
  reload: () => void;
}) {
  const [asked, setAsked] = useState<SizedVault | null>(null);
  const [error, show] = useShow();
  return (
    <div data-help="settings-storage-old-vaults">
      {error && <Callout className="mb-3">{error}</Callout>}
      <ul className="divide-y divide-border border-y border-border">
        {vaults.map((vault) => {
          const name = `${vault.is_copy ? "Copy of a vault" : "Old vault"}, ${formatDateOnly(vault.put_there)}`;
          return (
            <li
              key={vault.id}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3"
            >
              <div className="min-w-0 flex-1 basis-64">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="text-sm font-medium text-ink">{name}</span>
                  <span className="shrink-0 font-num text-xs text-ink2">
                    {formatBytes(vault.size_bytes)}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-ink3">
                  {vault.is_copy ? ABOUT.copy : ABOUT.vault}
                </p>
                <p className="mt-0.5 break-all font-mono text-xs text-ink3">{vault.folder}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button
                  variant="secondary"
                  onClick={() => show(vault.id)}
                  aria-label={`Show in folder: ${name}`}
                >
                  Show in folder
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setAsked(vault)}
                  aria-label={`Delete… ${name}`}
                >
                  Delete…
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <SectionInfo title="What are these, and can I still open one?">
        <p>
          PM never deletes one of these by itself, and doesn&apos;t put them in backups or exports.
          Each can hold notes that are nowhere else. If you don&apos;t need one, delete it here.
        </p>
        <p>
          Notes that aren&apos;t encrypted are ordinary files, in the folder called vault inside. If
          the vault had a passphrase and its database isn&apos;t damaged, you can open it: join its
          folder in Settings → Data &amp; Security, as you would a shared vault. PM can&apos;t open
          one without a passphrase from there. If its key was in this computer&apos;s keychain, it
          stays there until you remove PM&apos;s saved keys.
        </p>
      </SectionInfo>

      {asked && (
        <DeleteOldVault
          vault={asked}
          onDeleted={() => {
            setAsked(null);
            reload();
          }}
          onClose={() => {
            setAsked(null);
            // Deleting can fail part-way, and then it is off the list.
            reload();
          }}
        />
      )}
    </div>
  );
}

/** After "Start fresh": where the old vault is, and the way to delete it. Until it is dismissed, or deleted
 *  from here or from the list. */
export function FreshStartStrip({ vault }: { vault: OldVault | null }) {
  const isSaid = useSyncExternalStore(onSaid, () => !vault || wasSaid(vault.id));
  const [asking, setAsking] = useState(false);
  const [error, show] = useShow();
  if (!vault || isSaid) return null;

  return (
    <Callout
      tone="info"
      body="ink"
      variant="strip"
      size="md"
      live
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <div className="min-w-0 flex-1 basis-80">
        <p>
          PM has started a new vault. Your old one is in{" "}
          <span className="break-all font-medium">{vault.folder}</span>. PM won&apos;t delete it by
          itself. You can do that here, or any time in Settings → Storage.
        </p>
        {error && <p className="mt-1 text-st-due">{error}</p>}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button variant="secondary" size="sm" onClick={() => show(vault.id)}>
          Show in folder
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
          Delete it…
        </Button>
        <Button variant="tertiary" size="sm" onClick={() => said(vault.id)}>
          Dismiss
        </Button>
      </div>
      {asking && (
        <DeleteOldVault
          vault={vault}
          onDeleted={() => setAsking(false)}
          onClose={() => setAsking(false)}
        />
      )}
    </Callout>
  );
}
