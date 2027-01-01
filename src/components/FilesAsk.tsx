// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { filesQuestion, keepFilesReadable, setFilesEncrypted } from "../lib/ipc";
import { Button, Callout, Dialog } from "./ui";
import { say } from "../kit/lib/words";

/**
 * Whether PM should encrypt the files of a vault from before new ones did, asked once on every tab. Nothing is
 * changed before a yes, and there is no ✕, because both ways out are an answer. Settings has the same switch,
 * so it waits while that is open (`hidden`).
 */
export function FilesAsk({ hidden, onBackUp }: { hidden: boolean; onBackUp: () => void }) {
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the change had to say once it was done.
  const [done, setDone] = useState<string[] | null>(null);

  useEffect(() => {
    let gone = false;
    // Read again when Settings closes: it may have been answered there.
    if (hidden) return;
    filesQuestion()
      .then((ask) => {
        if (!gone) setAsking(ask);
      })
      .catch(() => {}); // The vault is closed or changing: the next time it is read.
    return () => {
      gone = true;
    };
  }, [hidden]);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setAsking(false);
      setOpen(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (hidden || (!asking && !done)) return null;
  if (done)
    return (
      <Callout
        tone="info"
        variant="strip"
        size="md"
        body="ink"
        live
        className="flex flex-wrap items-start justify-between gap-3"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <p>{say("Your files are now encrypted.")}</p>
          {done.map((line) => (
            <p key={line} className="text-xs">
              {line}
            </p>
          ))}
        </div>
        <Button variant="tertiary" size="sm" onClick={() => setDone(null)}>
          {say("Dismiss")}
        </Button>
      </Callout>
    );
  return (
    <>
      <Callout
        tone="info"
        variant="strip"
        size="md"
        body="ink"
        live
        className="flex flex-wrap items-start justify-between gap-3"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <p>{say("Should PM encrypt your documents?")}</p>
          <p className="text-xs">
            {say(
              "Now they are files that any program can read, and so can anyone who gets hold of this disk, unless the disk itself is encrypted. Encrypted, only PM opens them. You can change this in Settings → Data & Security → Your data.",
            )}
          </p>
          {error && !open && (
            <p role="alert" className="text-xs text-st-due">
              {error}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => void run(keepFilesReadable)}
          >
            {say("Keep them readable")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            {say("Encrypt them…")}
          </Button>
        </div>
      </Callout>
      <Dialog
        open={open}
        onClose={busy ? () => {} : () => setOpen(false)}
        title={say("Encrypt your documents?")}
        widthClassName="max-w-lg"
        footer={
          <>
            <Button variant="tertiary" onClick={() => setOpen(false)} disabled={busy}>
              {say("Cancel")}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                onBackUp();
              }}
            >
              {say("Make a backup first")}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => setDone((await setFilesEncrypted(true)).warnings))
              }
            >
              {busy ? say("Working…") : say("Encrypt files")}
            </Button>
          </>
        }
      >
        <div className="mt-2 space-y-3 text-sm leading-relaxed text-ink3">
          <p>{say("Documents, chats and saved photos. Other tools can no longer open them.")}</p>
          <p>
            {say(
              "PM goes through every file once, which can take a few minutes in a big vault. After that you won’t notice it: there is no password to type. You can turn it off again, or export plain Markdown, at any time.",
            )}
          </p>
          <p>
            {say(
              "The key is kept in this computer’s keychain. If that is ever lost, only a PM backup brings your files back, so make one first.",
            )}
          </p>
          <p>{say("Copies made earlier, by a sync tool or a system snapshot, stay readable.")}</p>
          {error && (
            <p role="alert" className="break-words text-st-due">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
