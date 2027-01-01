// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The export chooser (#712): what to take out of PM, and in what form.
//
// It replaces a single "Export all data…" button whose one behaviour — a zip whose Markdown is
// readable and whose database is still SQLCipher-encrypted — was described nowhere, so the user had
// to guess whether they were holding something readable or something safe. Naming the two axes makes
// that answer explicit instead of implied.
//
// Three of the four cells exist, and the fourth is refused rather than faked:
//
//             plain                                    encrypted
//   everything  today's zip: readable Markdown +        the existing .pmbackup — the same file a
//               the store still encrypted               backup writes, said plainly
//   documents   plaintext Markdown, decrypted           NOT OFFERED — restore hard-requires
//               (the "never locked in" escape hatch)    pm.sqlite and vault-meta.json, so a
//                                                       database-less archive needs a manifest
//                                                       schema decision, not a checkbox
//
// **An in-app modal, never a second OS window.** `WebviewWindowBuilder::build()` deadlocks Windows
// from a synchronous command or event handler, and a second window changes app-exit semantics (Tauri
// exits only when every window is DESTROYED). A chooser is not worth either.

//
// **It can be closed while it runs.** An export takes minutes in a big vault, and PM stays usable
// meanwhile, so nobody has to sit in front of this. How far it is, and Stop, are here for as long as it is
// open; after that `FileRunStrip` has them, and says how it ended.

import { useEffect, useRef, useState } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";

import { localBackupName } from "../lib/backup";
import { dismissFileRun, useFileRun } from "../lib/fileRun";
import { createLocalBackup, exportAllData, exportPlaintextMarkdown } from "../lib/ipc";
import { BackupRunProgress } from "./backup/BackupRunProgress";
import { Button, Dialog, Input, SectionInfo, SegmentedControl } from "./ui";
import { PassphraseStrengthMeter } from "./PassphraseStrengthMeter";
import type { PassphraseScore } from "../lib/types";
import { say, sayCount, sayWith } from "../kit/lib/words";

type Scope = "everything" | "documents";
type Format = "plain" | "encrypted";

const SCOPES = [
  { value: "everything" as const, label: say("Everything") },
  { value: "documents" as const, label: say("Just my documents") },
];

const FORMATS = [
  { value: "plain" as const, label: say("Plain") },
  { value: "encrypted" as const, label: say("Encrypted") },
];

/** The one line under the two pickers: what the file is, and who can read it. The rest is in
 *  `describe`, one press away. */
function summary(scope: Scope, format: Format): string {
  if (format === "encrypted") {
    return say("One .pmbackup file, locked with a passphrase you choose.");
  }
  if (scope === "everything") {
    return say(
      "One .zip with everything a restore needs. PM’s database stays encrypted in it, so on a device vault it opens only on this computer, and on a passphrase vault anywhere that passphrase does. Your documents are readable in it unless your vault encrypts them.",
    );
  }
  return say(
    "A folder of plain .md files, decrypted and readable by anything. No projects, chats or search index.",
  );
}

/** What the chosen combination actually produces, in the words the file will deserve.
 *
 *  Written per cell rather than assembled from two half-sentences: "plain" means something different
 *  either side of the scope switch — readable Markdown beside a still-encrypted database, versus
 *  Markdown with its at-rest protection deliberately stripped — and a generated sentence would have
 *  to hedge across both. */
function describe(scope: Scope, format: Format): string {
  if (format === "encrypted") {
    return say(
      "A single .pmbackup file, locked with a passphrase you choose. This is exactly what PM's backup writes: you can restore it on any machine, and PM cannot open it without that passphrase.",
    );
  }
  if (scope === "everything") {
    // Kept true for BOTH vault modes, and rewritten when the archive stopped being store + Markdown:
    // it now also carries the vault's own settings file, without which a restore is impossible. On a
    // passphrase vault that file holds the salt and verifier the passphrase derives against, which
    // makes the .zip a complete, portable copy of the library rather than one pinned to this
    // machine's keychain — and on such a vault the Markdown inside is encrypted too, so the old
    // promise of "readable anywhere" was wrong in the same breath. This is the sentence a user reads
    // while deciding where to put the file, so it says what the file actually is.
    return say(
      "A single .zip holding everything a restore needs: PM's store, your documents, and the vault's own settings file. The store stays encrypted inside the archive. On a device vault that means it opens only on this computer, whose keychain holds the key. On a vault you protect with a passphrase it opens anywhere that passphrase does, so keep the file as closely as you keep the passphrase. Your documents travel as readable Markdown, unless your vault keeps them encrypted at rest. Then they stay encrypted here too.",
    );
  }
  return say(
    "A folder of plain .md files, decrypted. Nothing else: no projects, no chats, no search index. This is the way out: your writing, readable by anything, with no PM needed.",
  );
}

export function ExportDataDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [scope, setScope] = useState<Scope>("everything");
  const [format, setFormat] = useState<Format>("plain");
  const [pass, setPass] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passScore, setPassScore] = useState<PassphraseScore | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // An export begun here goes on when this closes, and another can't begin before it is over.
  const run = useFileRun();
  const running = run?.phase ? run : null;
  // One that was begun before Settings was closed and opened again: nobody here waits for its answer.
  const ended = run && !run.phase && !busy ? run : null;
  // Whether anybody sees what is said here by the time there is something to say.
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  // The one refused cell. Disabling the segment would leave the user guessing why; saying it is the
  // whole difference between a limitation and a bug.
  const refused = scope === "documents" && format === "encrypted";
  const passphrasesMatch = pass.length > 0 && pass === confirm;
  // A scoring hiccup (null) never soft-locks the button — the backend floor is the real gate.
  const strongEnough = passScore?.acceptable !== false;
  const ready = refused ? false : format === "plain" || (passphrasesMatch && strongEnough);

  /** Wait for `work`, and say how it ended: here, or if this was closed meanwhile, in the strip. */
  async function finish(work: () => Promise<string | null>) {
    setBusy(true);
    let said: () => void;
    try {
      const done = await work();
      said = () => setMsg(done);
    } catch (e) {
      said = () => setError(String(e));
    }
    setBusy(false);
    if (!shown.current) return;
    said();
    dismissFileRun();
  }

  async function begin() {
    setError(null);
    setMsg(null);
    dismissFileRun();
    // The plaintext-Markdown path picks its own folder in the BACKEND, deliberately: it writes
    // DECRYPTED content, so the destination must not be a path a compromised webview could
    // fabricate. Everything else takes a file path through the guarded save dialog.
    if (scope === "documents" && format === "plain") {
      await finish(async () => {
        const res = await exportPlaintextMarkdown();
        if (!res) return null; // cancelled
        return sayCount(
          res.count,
          "Exported {n} Markdown file to {dest}",
          "Exported {n} Markdown files to {dest}",
          { dest: res.dest },
        );
      });
      return;
    }

    const encrypted = format === "encrypted";
    let dest: string | null;
    try {
      dest = await saveFileDialog({
        defaultPath: encrypted
          ? await localBackupName("personal-manager-backup")
          : "personal-manager-export.zip",
        filters: encrypted
          ? [{ name: say("PM backup"), extensions: ["pmbackup"] }]
          : [{ name: say("Zip archive"), extensions: ["zip"] }],
      });
    } catch (e) {
      setError(String(e));
      return;
    }
    if (!dest) return; // cancelled
    const to = dest;
    await finish(async () => {
      if (encrypted) {
        await createLocalBackup(to, pass);
        return say("Backup saved to {to}", { to });
      }
      await exportAllData(to);
      return say("Exported to {to}", { to });
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={say("Export your data")}
      subtitle={say("Choose how much to take, and in what form.")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Close")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void begin()}
            disabled={busy || running !== null || !ready}
          >
            {busy || running?.kind === "export" ? say("Exporting…") : say("Export…")}
          </Button>
        </>
      }
    >
      <div className="mt-3 space-y-3">
        {/* A plain label rather than `SectionLabel`: that primitive renders an `<h2>`, and the
            dialog's own title is already one — a second at the same level inside it would be a
            heading outline that says these two pickers are siblings of the dialog itself. The
            group is named through `ariaLabel`, which is the typed half of the primitive's naming
            union and matches the visible words exactly. */}
        <div>
          <p className="text-xs text-ink3">{say("How much")}</p>
          <SegmentedControl
            className="mt-1"
            ariaLabel={say("How much")}
            options={SCOPES}
            value={scope}
            onChange={setScope}
          />
        </div>
        <div>
          <p className="text-xs text-ink3">{say("What form")}</p>
          <SegmentedControl
            className="mt-1"
            ariaLabel={say("What form")}
            options={FORMATS}
            value={format}
            onChange={setFormat}
          />
        </div>

        {!refused && (
          <div>
            <p className="text-sm text-ink2">{summary(scope, format)}</p>
            <SectionInfo title={say("What exactly is in this file?")}>
              <p>{describe(scope, format)}</p>
            </SectionInfo>
          </div>
        )}

        {refused && (
          <p className="text-xs text-[var(--st-due)]" role="alert">
            {sayWith(
              "PM can’t make an encrypted archive of the documents alone. Restoring one needs PM’s store and the vault’s own key file, so an archive without them would be a file you could never restore. Choose <span>Everything</span> for an encrypted copy, or <span2>Plain</span2> for the documents on their own.",
              {
                span: (c) => <span className="font-medium">{c}</span>,
                span2: (c) => <span className="font-medium">{c}</span>,
              },
            )}
          </p>
        )}

        {format === "encrypted" && !refused && (
          <div className="space-y-2">
            <p className="text-xs text-ink4">
              {say(
                "Choose a passphrase for the archive. It is not your vault passphrase and PM does not store it — without it the archive cannot be opened, by anyone, including PM.",
              )}
            </p>
            <Input
              type="password"
              placeholder={say("Passphrase for this archive")}
              value={pass}
              onChange={(e) => setPass(e.target.value)}
            />
            <Input
              type="password"
              placeholder={say("Confirm passphrase")}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
            <PassphraseStrengthMeter passphrase={pass} onScored={setPassScore} />
          </div>
        )}

        {running && (
          <div>
            <p className="text-xs text-ink3">
              {running.kind === "export"
                ? say(
                    "You can close this and go on working. The export goes on, and PM tells you when it has ended.",
                  )
                : say("PM is saving a backup. You can export your data when that has ended.")}
            </p>
            <BackupRunProgress
              running
              kind={running.kind}
              phase={running.phase}
              fraction={running.fraction}
              startedAt={running.startedAt}
              stopping={running.stopping}
            />
          </div>
        )}
        {error && (
          <p role="alert" className="break-all text-xs text-[var(--st-due)]">
            {error}
          </p>
        )}
        {msg && <p className="break-all text-xs text-ink4">{msg}</p>}
        {ended && (
          <p className="break-all text-xs text-ink4">
            {ended.error ??
              (ended.kind === "export"
                ? say("Exported to {dest}", { dest: ended.dest })
                : say("Backup saved to {dest}", { dest: ended.dest }))}
          </p>
        )}
      </div>
    </Dialog>
  );
}
