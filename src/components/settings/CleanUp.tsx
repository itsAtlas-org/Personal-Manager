// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import { formatBytes } from "../../lib/format";
import { cleanUpVault, vaultStatus } from "../../lib/ipc";
import type { CleanedUp, PassphraseScore, VaultStatus } from "../../lib/types";
import { PassphraseStrengthMeter } from "../PassphraseStrengthMeter";
import { Button, Callout, Dialog, Explain, Input, SettingRow } from "../ui";
import { say } from "../../kit/lib/words";

/** "Clean up now": PM's database written anew with only what there still is, all of it under a new key. What
 *  it doesn't reach is said before anybody presses it, since it can't be taken back. */
export function CleanUp({ onBackUp }: { onBackUp: () => void }) {
  // The card above reads the same one.
  const [status, setStatus] = useState<VaultStatus | null>(useLastRead("vault", null));
  useKeepRead("vault", status);
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [score, setScore] = useState<PassphraseScore | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<CleanedUp | null>(null);

  function read() {
    vaultStatus()
      .then(setStatus)
      .catch(() => {});
  }
  useEffect(read, []);

  const shared = status?.mode === "passphrase";
  const joined = status?.ownership === "joined";
  // Only the meter's own "too weak" stops it, as elsewhere. Rust has the last word.
  const typed = !shared || (pass.length > 0 && pass === again && score?.acceptable !== false);

  function close() {
    setOpen(false);
    setPass("");
    setAgain("");
    setScore(null);
    setError(null);
  }

  async function start() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await cleanUpVault(shared ? pass : null));
      close();
      read();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SettingRow
        label={say("Clean up now")}
        description={
          joined
            ? say("Only the owner of this shared vault can clean it up.")
            : say("PM writes its database again with only what you still have, under a new key.")
        }
        explain={
          <Explain title={say("What does cleaning up do?")}>
            <p>
              {say(
                "Pieces of what you deleted can stay on a disk for a long time, in free space or in copies the system makes by itself. They are encrypted, but the key that opens them is still in use.",
              )}
            </p>
            <p>
              {say(
                "Cleaning up gives your vault a new key and lets go of the old one. Then nobody can read those pieces any more, not even PM.",
              )}
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Button
            aria-describedby={a11y["aria-describedby"]}
            variant="secondary"
            className="shrink-0"
            disabled={!status || joined}
            onClick={() => {
              setDone(null);
              setOpen(true);
            }}
          >
            {say("Clean up…")}
          </Button>
        )}
      </SettingRow>
      {done && (
        <Callout tone="info" live className="mt-2">
          <p>
            {done.after < done.before
              ? say(
                  "Cleaned up. PM’s database went from {before} to {after} and is under a new key.",
                  { before: formatBytes(done.before), after: formatBytes(done.after) },
                )
              : say("Cleaned up. PM’s database is under a new key.")}
          </p>
          {done.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </Callout>
      )}

      <Dialog
        open={open}
        onClose={busy ? () => {} : close}
        title={say("Clean up your vault?")}
        widthClassName="max-w-lg"
        footer={
          <>
            <Button variant="tertiary" onClick={close} disabled={busy}>
              {say("Cancel")}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                close();
                onBackUp();
              }}
            >
              {say("Make a backup first")}
            </Button>
            <Button variant="primary" onClick={() => void start()} disabled={busy || !typed}>
              {busy ? say("Working…") : say("Clean up")}
            </Button>
          </>
        }
      >
        <div className="mt-2 space-y-3 text-sm leading-relaxed text-ink3">
          <p>
            {say(
              "PM makes a new key, writes its database again with only what you still have, and lets go of the old key. This can’t be undone.",
            )}
          </p>
          <p>
            {say(
              "It can take a few minutes, and you can’t use PM meanwhile. If anything goes wrong before the end, your vault stays as it was.",
            )}
          </p>
          <div>
            <p className="font-medium text-ink">{say("What it doesn’t reach")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>
                {say(
                  "Backups and exports you made before still hold what you have deleted since. Delete the ones you no longer need.",
                )}
              </li>
              {status && !status.markdown_encrypted && (
                <li>
                  {say(
                    "Your documents are readable files, so pieces of deleted ones can stay on the disk. Only disk encryption covers those.",
                  )}
                </li>
              )}
              <li>
                {say("Old vaults that PM has put aside keep their key. Delete them in Storage.")}
              </li>
            </ul>
          </div>
          {status && !shared && (
            <Callout tone="warning">
              {say(
                "Plain .zip exports of everything, and copies you made of PM’s folder, won’t open any more: they need the old key. Encrypted backups (.pmbackup) keep working.",
              )}
            </Callout>
          )}
          {shared && (
            <div className="space-y-2">
              <p>
                {say(
                  "Type a passphrase for this vault, a new one or the one you have now. Everyone who uses it types it once on their account.",
                )}
              </p>
              <Input
                type="password"
                placeholder={say("Passphrase")}
                aria-label={say("Passphrase")}
                value={pass}
                onChange={(e) => setPass(e.target.value)}
              />
              <Input
                type="password"
                placeholder={say("Confirm passphrase")}
                aria-label={say("Confirm passphrase")}
                value={again}
                onChange={(e) => setAgain(e.target.value)}
              />
              <PassphraseStrengthMeter passphrase={pass} onScored={setScore} />
            </div>
          )}
          {error && <Callout tone="danger">{error}</Callout>}
        </div>
      </Dialog>
    </>
  );
}
