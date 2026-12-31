// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The vault open-error gate (spec §2; B1-6): shown when the store *failed to open* at boot.
// The carried `VaultFault` decides the story and the actions (issue #343):
//
//  - "denied"   — the computer is refusing this account access to the (usually shared) folder.
//                 The data is intact; Repair access is the primary action, never deletion.
//  - "no-vault"/"not-found" — the pointed folder no longer holds a vault (moved, deleted,
//                 or an unplugged drive). Try again / step back to a vault on this account.
//  - "not-answering" — the pointed folder gave no answer at all (a network drive that has gone, a disk
//                 that sleeps). Nobody knows what is there: the same two ways on as for one that is gone,
//                 and nothing that starts anew in its place (the backend refuses it too).
//  - "store-missing" — the vault is here but pm.sqlite is gone. Its exit leaves the vault where
//                 it is: "Start a new empty store" keeps the Markdown, the metadata and the keys
//                 in place, so a recovered store still opens and a Rebuild can restore the library
//                 from the notes. "Start fresh" is hidden and backend-refused here — it would move
//                 the notes away.
//  - "newer-store" — a newer PM wrote this store. It opened fine and is whole; this build just
//                 can't read it. Update PM is the only way forward, so neither "Start fresh" nor
//                 "Start a new empty store" is offered, and the backend refuses both (I-28).
//  - "half-changed" — a change to the vault's key is part-way through: in another account, whose PM
//                 has to be opened to finish or undo it, or left by this one while somebody else has the
//                 vault now, or its drive isn't there. Try again; nothing destructive (the backend
//                 refuses it too). For a shared one whose other PM is gone, a look through the vault.
//                 And when it is this account's change, a way out that keeps the copy PM made first.
//  - "putting-right" — the same, found by the launch, which leaves it to this page to ask for: it can
//                 take minutes, and nothing could be shown meanwhile. It asks as soon as it is there.
//  - anything else — the transient story as before (antivirus or Windows Search holding
//                 the file, disk I/O): Retry, with db::open's friendly message.
//
// It also offers a last-resort "Start fresh": if the store genuinely can't be opened (its key was
// lost — e.g. an interrupted "Remove PM data" — so a fresh boot key can't decrypt it, and Retry
// loops forever), this puts the whole vault aside and opens a new one, so the user is never trapped.
// It deletes nothing, so it asks once, saying where the old vault goes; the app then says where it is
// (OldVaults' FreshStartStrip). Refused outright by the backend for pointed or access-denied vaults
// (denied is never a brick).

import { useEffect, useRef, useState } from "react";
import { beforeLosingText } from "../lib/docEditor/shown";
import {
  checkHalfChangedVault,
  createReplacementStore,
  detachFromSharedVault,
  leaveVaultKeepCopy,
  resetAfterOpenError,
  retryOpenVault,
  vaultFaultOf,
  vaultStatus,
} from "../lib/ipc";
import type { VaultStatus } from "../lib/types";
import { UnsavedKept } from "./docEditor/UnsavedQuestion";
import { GateScreen } from "./GateScreen";
import { Button, Callout, Field, Input } from "./ui";
import { DetachConfirm, LeaveConfirm, RepairAccessButton } from "./VaultRecovery";
import { say, sayWith } from "../kit/lib/words";

/** Look through a half-changed vault with its passphrase, after saying what that does. */
function CheckVault({
  ours,
  disabled,
  onWhole,
  onRefused,
}: {
  /** Whether it was this account that was changing it: then there is the copy from before as well. */
  ours: boolean;
  disabled: boolean;
  onWhole: () => void;
  onRefused: (why: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState("");
  const [checking, setChecking] = useState(false);

  async function check() {
    if (checking || !pass.trim()) return;
    setChecking(true);
    try {
      await checkHalfChangedVault(pass);
      onWhole();
    } catch (e) {
      onRefused(String(e));
    } finally {
      setChecking(false);
    }
  }

  if (!open)
    return (
      <button
        className="text-xs text-ink3 underline underline-offset-2 hover:text-ink"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {ours ? say("Do you have its passphrase?") : say("Can't open PM there any more?")}
      </button>
    );
  return (
    <form
      className="flex w-full max-w-xs flex-col gap-3 rounded-[var(--radius)] border border-border bg-surface p-3 text-left"
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      <p className="text-xs text-ink3">
        {ours
          ? say(
              "PM can look through the whole vault with it. If everything in it opens, you can use the vault again. If its database doesn't open, PM puts back the copy from before the change. Otherwise PM changes nothing and tells you why.",
            )
          : say(
              "PM can look through the whole vault here. If everything in it opens, the change is over and you can use the vault again. If not, PM changes nothing and tells you what it needs. Only do this if PM isn't running in that account.",
            )}
      </p>
      <Field label={say("The vault's passphrase")}>
        {(control) => (
          <Input
            {...control}
            type="password"
            autoComplete="current-password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            disabled={disabled || checking}
          />
        )}
      </Field>
      <Button variant="secondary" type="submit" disabled={disabled || checking || !pass.trim()}>
        {checking ? say("Looking through the vault…") : say("Look through the vault")}
      </Button>
    </form>
  );
}

export function VaultOpenError({
  status: given,
  onResolved,
}: {
  status: VaultStatus;
  onResolved: () => void;
}) {
  // What PM can say about the vault can change with a try as well: of a silent one it knew nothing.
  const [since, setSince] = useState<{ given: VaultStatus; now: VaultStatus } | null>(null);
  const status = since?.given === given ? since.now : given;
  // The latest try can fail for another reason than the launch did, and has other ways out then.
  const [fault, setFault] = useState(status.fault);
  const denied = fault?.code === "denied";
  const gone = fault?.code === "no-vault" || fault?.code === "not-found";
  // The folder never answered, so nothing is known of the vault, not even that it is still there.
  const silent = fault?.code === "not-answering";
  // The store file itself is gone while the vault around it survives. Its recovery is the
  // opposite of every other fault here: nothing may be deleted, and the way forward creates
  // rather than removes — so it gets its own copy and its own action.
  const storeMissing = fault?.code === "store-missing";
  // A newer PM's store: healthy data this build can't read. Nothing here may delete or replace it.
  const newer = fault?.code === "newer-store";
  // A change to the vault is part-way through, here or in another account: the message says what to do.
  const leftToUs = fault?.code === "putting-right";
  const half = fault?.code === "half-changed" || leftToUs;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(leftToUs ? null : (fault?.message ?? null));
  const puttingRight = leftToUs && !error;
  // The last way out, revealed only if the user asks for it.
  const [showReset, setShowReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmDetach, setConfirmDetach] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  async function retry() {
    if (busy || resetting) return;
    setBusy(true);
    setError(null);
    try {
      await retryOpenVault();
      onResolved(); // reload the deferred boot state; this gate unmounts once the store opens
    } catch (e) {
      const now = vaultFaultOf(e);
      if (now) setFault(now);
      setError(String(e));
      setBusy(false);
      // Nobody waits for this: without it the page is as it was.
      if (now) {
        vaultStatus().then(
          (read) => setSince({ given, now: read }),
          () => {},
        );
      }
    }
  }

  const asked = useRef(false);
  useEffect(() => {
    if (!puttingRight || asked.current) return;
    asked.current = true;
    void retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for what the launch left to do
  }, []);

  // Give up on a vault PM can't put right. Nothing is deleted, and where everything is comes with the
  // status of the vault this account has then.
  async function leave() {
    if (busy || resetting) return;
    setBusy(true);
    setError(null);
    try {
      await leaveVaultKeepCopy();
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  // A joined/moved vault that stopped answering: step back to a vault on this account
  // (the pointer is retired, not erased — the shared folder itself is untouched and
  // rejoinable) and reboot the webview on it. Confirmed via DetachConfirm, which states
  // whether a set-aside vault or a fresh empty one is on the other side (issue #337/#343).
  async function detach() {
    if (busy || resetting) return;
    setBusy(true);
    setError(null);
    try {
      await detachFromSharedVault();
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  // Accept a missing store and carry on with an empty one. Deletes nothing: the Markdown
  // vault, the metadata and the saved keys stay put, so a recovered pm.sqlite can still be
  // restored over the top and a Rebuild can reconstruct the index from the Markdown.
  async function createStore() {
    if (busy || resetting) return;
    setBusy(true);
    setError(null);
    try {
      await createReplacementStore();
      onResolved();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  // Put the vault aside and go on in a new one: the only way out when the store can't be decrypted.
  async function startFresh() {
    if (busy || resetting) return;
    setResetting(true);
    setError(null);
    try {
      await resetAfterOpenError();
      window.location.reload();
    } catch (e) {
      // Part of the vault may not be back in its place yet: then "Try again" is the way on.
      const now = vaultFaultOf(e);
      if (now) setFault(now);
      setError(String(e));
      setResetting(false);
    }
  }

  return (
    <GateScreen
      icon={
        <>
          {/* Warning-triangle glyph — no icon dependency (matches the other vault gates). */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 4 3 19h18L12 4Z"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M12 10v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="12" cy="16.6" r="0.9" fill="currentColor" />
          </svg>
        </>
      }
    >
      <div>
        <h1 className="pm-h1">
          {denied
            ? say("PM can't reach your vault right now")
            : storeMissing
              ? say("PM's store is missing")
              : newer
                ? say("This vault needs a newer PM")
                : puttingRight
                  ? say("Putting your vault back…")
                  : half
                    ? say("This vault is part-way through a change")
                    : silent
                      ? say("Your vault's folder isn't answering")
                      : say("Couldn't open your vault")}
        </h1>
        <p className="mt-1 max-w-xs text-sm text-ink3">
          {denied
            ? say(
                "This computer is refusing this account access to the vault folder. Your documents are still there and still encrypted — nothing has been deleted.",
              )
            : newer
              ? say(
                  "A newer version of PM wrote this vault, so this version can't open it. Your data is safe and PM hasn't changed anything. Update PM, then open it again.",
                )
              : storeMissing
                ? say(
                    "The file PM keeps your library in has gone from the vault folder, but the vault itself is still here. PM hasn't deleted or re-created anything — it stopped so you can put the file back first, if you can.",
                  )
                : gone
                  ? say(
                      "The folder PM points at doesn't hold a vault any more — it may have been moved or deleted, or be on a drive that isn't connected.",
                    )
                  : puttingRight
                    ? say(
                        "A change to your vault didn't finish, so PM is putting that right now. With a big vault it can take a few minutes. Leave PM open until it is done.",
                      )
                    : half
                      ? say("Your documents are safe, and nothing needs deleting.")
                      : silent
                        ? say(
                            "PM can't open your vault without it. Make sure its drive is on and connected, then try again.",
                          )
                        : say(
                            "Your documents are safe — the vault file was momentarily unavailable, often because antivirus or Windows Search was scanning it. Try again in a moment.",
                          )}
        </p>
      </div>

      <UnsavedKept />

      {error && (
        <Callout as="p" className="max-w-xs break-words">
          {error}
        </Callout>
      )}

      {/* Denied leads with Repair (the data is fine; the permissions are the problem). */}
      {denied && <RepairAccessButton path={fault?.path ?? null} onRepaired={onResolved} />}

      {!puttingRight && (
        <Button
          variant={denied ? "secondary" : "primary"}
          disabled={busy || resetting}
          onClick={() => void retry()}
        >
          {busy ? say("Trying again…") : storeMissing ? say("Check again") : say("Try again")}
        </Button>
      )}

      {/* For when the PM that was changing it is gone for good: nothing but the vault itself can say
          whether it is whole. The backend refuses while that PM was heard of a short time ago. */}
      {half && !puttingRight && status.mode === "passphrase" && (
        <CheckVault
          ours={status.change_unfinished}
          disabled={busy || resetting}
          onWhole={() => void retry()}
          onRefused={(why) => setError(why)}
        />
      )}

      {/* The one way past a missing store, and deliberately not the primary action: putting
          the file back beats starting empty, so "Check again" leads. This creates and never
          deletes — the Markdown vault is left intact precisely so Rebuild can use it. */}
      {storeMissing && (
        <div className="max-w-xs">
          <Button
            variant="secondary"
            disabled={busy || resetting}
            onClick={() => void createStore()}
          >
            {say("Start a new empty store")}
          </Button>
          <p className="mt-1 text-xs text-ink3">
            {say(
              "Nothing is deleted. Your notes, your vault settings and your saved keys stay exactly where they are — so if the missing file turns up, or you restore a backup, it still opens. If your notes are still in the vault folder, Rebuild in Settings puts your library back from them.",
            )}
          </p>
        </div>
      )}

      {/* The way out when it can't be put right, wherever the vault is. The ordinary step back below is
          refused until then: it would leave behind the only thing that can put the vault back. */}
      {status.change_unfinished && !puttingRight && (
        <div className="max-w-xs">
          <Button
            variant="secondary"
            disabled={busy || resetting}
            onClick={() => setConfirmLeave(true)}
          >
            {say("Leave this vault and keep the copy")}
          </Button>
          <p className="mt-1 text-xs text-ink3">
            {silent
              ? say(
                  "Only for when its drive won't come back: PM then stops trying to put this vault right. Nothing is deleted.",
                )
              : say(
                  "For when this can't be put right: its drive won't come back, or PM can't tell what state it is in. Nothing is deleted.",
                )}
          </p>
        </div>
      )}

      {status.pointed_root && !status.change_unfinished && !puttingRight && (
        <div className="max-w-xs">
          <Button
            variant="secondary"
            disabled={busy || resetting}
            onClick={() => setConfirmDetach(true)}
          >
            {say("Use a vault on this account instead")}
          </Button>
          <p className="mt-1 text-xs text-ink3">
            {say(
              "PM points at a shared folder right now. This steps back to a vault of your own — the shared folder isn't touched, and you can rejoin it any time from Settings.",
            )}
          </p>
        </div>
      )}

      {/* "Start fresh" is only for THIS profile's own vault. A pointed (shared/joined) vault
          belongs to a folder we don't own, and a DENIED vault is intact data behind a
          permissions problem — the backend refuses both; the UI doesn't offer them in the first
          place. A MISSING store is the third: this path would move the Markdown vault away, the
          one copy of the notes that could still rebuild the library. "Start a new empty store" is
          its exit. A NEWER store is the fourth: it is whole, and the only exit is updating PM. A
          HALF-CHANGED one is the fifth: what puts it back is still there. A SILENT one is always
          pointed at. */}
      {status.pointed_root || denied || storeMissing || newer || half ? null : !showReset ? (
        <button
          className="text-xs text-ink3 underline underline-offset-2 hover:text-ink"
          disabled={busy || resetting}
          onClick={() => {
            setError(null);
            setShowReset(true);
          }}
        >
          {say("Still won't open?")}
        </button>
      ) : (
        <div className="w-full max-w-xs rounded-[var(--radius)] border border-border bg-surface p-3 text-left">
          <p className="text-xs text-ink3">
            {say(
              "Try “Try again” a few times first: a vault that's only momentarily locked (often by antivirus or Windows Search) opens once the file is free. If it never opens, its key is gone or its database is damaged, and you can start fresh with a new, empty vault.",
            )}
          </p>
          <p className="mt-2 text-xs text-ink3">
            {sayWith(
              "<span>Nothing is deleted.</span> PM moves this vault, with every note in it, to a new folder called <span2>vault-put-aside-…</span2> in <span3>{location}</span3>. You can delete it later in Settings → Storage. Your saved keys and sign-ins are kept.",
              {
                span: (c) => <span className="font-medium text-ink2">{c}</span>,
                span2: (c) => <span className="font-mono">{c}</span>,
                span3: (c) => <span className="break-all">{c}</span>,
                location: status.location,
              },
            )}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="tertiary" disabled={resetting} onClick={() => setShowReset(false)}>
              {say("Cancel")}
            </Button>
            <Button
              variant="primary"
              disabled={busy || resetting}
              onClick={() => beforeLosingText("restart", () => void startFresh())}
            >
              {resetting ? say("Starting fresh…") : say("Start fresh")}
            </Button>
          </div>
        </div>
      )}

      <DetachConfirm
        open={confirmDetach}
        onClose={() => setConfirmDetach(false)}
        status={status}
        onConfirm={() => beforeLosingText("restart", () => void detach())}
      />
      <LeaveConfirm
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        status={status}
        onConfirm={() => beforeLosingText("restart", () => void leave())}
      />

      {status.location && <p className="max-w-xs break-all text-xs text-ink3">{status.location}</p>}
    </GateScreen>
  );
}
