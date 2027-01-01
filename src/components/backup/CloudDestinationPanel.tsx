// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The CONNECTED branch of a destination, written once and rendered by Proton Drive, Google Drive and
// the backup folder: the reconciliation banner, the Connected card with its Disconnect, the
// "Back up now" row or the passphrase hint that replaces it, the archive listing, and the
// restore-with-passphrase sub-form.
//
// Only this branch is shared. The setup flows have nothing in common (a CLI install/locate flow, an
// OAuth account picker, a folder window), and the status models are different shapes, so those stay in
// `ProtonDriveSection` / `GoogleDriveSection` / `FolderSection` with their own hooks behind them.

import type { ReactNode } from "react";

import type { BackupEntry, BackupPhase } from "../../lib/types";
import { readArchiveName } from "../../lib/backup";
import { formatBytes, formatDateTime } from "../../lib/format";
import { Button, Input } from "../ui";
import { BackupRunProgress } from "./BackupRunProgress";
import { say, sayWith } from "../../kit/lib/words";

export interface CloudDestinationPanelProps {
  /** "Proton Drive" / "Google Drive" / "your backup folder" — also spoken in the archive-list head and
   *  the hint copy. */
  destinationName: string;
  /** Whose it is, or where: a folder's path. */
  account: string | null;
  /** The words of the card, where it isn't an account that is connected. */
  words?: { connected: string; disconnect: string; list?: string };
  /** A folder that isn't there now, or another one in its place, in the words to say so on the card and in
   *  place of the list. Its backups can be neither made nor listed then. */
  away?: { card: string; list: string } | null;
  /** Further buttons of the card, under it. */
  actions?: ReactNode;
  onDisconnect: () => void;
  /** Already rendered by the caller so the three banner actions stay at the panel root. */
  banner: ReactNode;
  passphraseStored: boolean;
  keepN: number | null;
  running: boolean;
  busy: boolean;
  onBackupNow: () => void;
  /** Live progress for a run started HERE — `null` when the run belongs to another destination.
   *  The tab-level bar sits ~800px above this button, so pressing it produced no visible feedback;
   *  the gate is what stops one destination's run painting under the other's button. */
  progress: { phase: BackupPhase | null; fraction: number; startedAt: number | null } | null;
  listError: string | null;
  onRetryList: () => void;
  backups: BackupEntry[] | null;
  restoreName: string | null;
  setRestoreName: (name: string | null) => void;
  restorePass: string;
  setRestorePass: (pass: string) => void;
  onRestore: () => void;
  /** Clears the shared restored-vault card at the top of the tab. */
  onClearRestored: () => void;
}

export function CloudDestinationPanel({
  destinationName,
  account,
  words = { connected: say("Connected"), disconnect: say("Disconnect") },
  away = null,
  actions = null,
  onDisconnect,
  banner,
  passphraseStored,
  keepN,
  running,
  busy,
  onBackupNow,
  progress,
  listError,
  onRetryList,
  backups,
  restoreName,
  setRestoreName,
  restorePass,
  setRestorePass,
  onRestore,
  onClearRestored,
}: CloudDestinationPanelProps) {
  return (
    <div className="mt-2 flex max-w-md flex-col gap-3">
      {banner}
      <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border2 bg-surface p-3">
        <div className="min-w-0">
          {away ? (
            <p className="break-words text-sm text-ink3">{away.card}</p>
          ) : (
            <>
              <p className="text-sm text-st-quick">{words.connected}</p>
              {account && (
                // Whole: what tells one folder from another is the end of its path.
                <p className="text-xs text-ink4 [overflow-wrap:anywhere]">{account}</p>
              )}
            </>
          )}
        </div>
        <Button variant="tertiary" className="shrink-0" onClick={onDisconnect} disabled={busy}>
          {words.disconnect}
        </Button>
      </div>
      {actions}
      {passphraseStored ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-ink4">
              {say("Backs up with your remembered passphrase and keeps the last {keepN}.", {
                keepN,
              })}
            </p>
            <Button
              variant="secondary"
              onClick={onBackupNow}
              disabled={busy || away !== null}
              className="shrink-0"
            >
              {running ? say("Backing up…") : say("Back up now")}
            </Button>
          </div>
          {/* Stop lives on the tab-level instance only — two would be ambiguous to a reader and
              to the section-scoped tests, which resolve controls from a section heading. */}
          {progress && (
            <BackupRunProgress
              running={running}
              phase={progress.phase}
              fraction={progress.fraction}
              startedAt={progress.startedAt}
              showStop={false}
            />
          )}
        </div>
      ) : (
        <p className="text-xs text-ink4">
          {sayWith(
            "Enter a passphrase under “Backup passphrase” above, then choose <span>Save to {destinationName}</span> — or set up automatic backups below.",
            { span: (c) => <span className="font-medium">{c}</span>, destinationName },
          )}
        </p>
      )}

      <div>
        <p className="text-xs font-medium text-ink2">
          {words.list ?? say("On {destinationName}", { destinationName })}
        </p>
        {away ? (
          <p className="mt-1 text-xs text-ink4">{away.list}</p>
        ) : listError ? (
          <div className="mt-1 flex items-center gap-2">
            <span className="text-xs text-st-due">{say("Couldn’t load your backups.")}</span>
            <Button variant="tertiary" onClick={onRetryList} disabled={busy}>
              {say("Retry")}
            </Button>
          </div>
        ) : backups === null ? (
          <p className="mt-1 text-xs text-ink4">{say("Loading…")}</p>
        ) : backups.length === 0 ? (
          <p className="mt-1 text-xs text-ink4">{say("No backups yet.")}</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {backups.map((b) => {
              // WHEN leads, because that is the only thing distinguishing one archive from
              // another. The backend name is `pm-backup-<vault-id>-<stamp>-v<version>.pmbackup`, some 75
              // characters with the timestamp near the end, so a truncating span removed precisely the
              // date the row exists to convey. The name is load-bearing (retention sort key and
              // the restore argument) and is not renamed; it is read instead, and demoted to the
              // second line where it may truncate harmlessly.
              const read = readArchiveName(b.name);
              return (
                <li
                  key={b.name}
                  className="flex min-w-0 items-center justify-between gap-2 text-xs"
                >
                  <span className="min-w-0 flex-1">
                    {/* A foreign .pmbackup can sit in the same folder (the listing filters on
                        extension alone), so an unparsed name still renders — never drop a row. */}
                    {read ? (
                      <>
                        {/* Local wall clock from a UTC stamp: near midnight this can show a
                            different date from the one embedded in the name still visible on
                            hover. Harmless — the transform is monotonic, so newest-first holds. */}
                        <span className="block text-ink2">
                          {formatDateTime(read.madeAt)}
                          {read.version && <span className="text-ink4"> · PM {read.version}</span>}
                        </span>
                        <span className="block truncate text-ink4" title={b.name}>
                          {formatBytes(b.size)} · {b.name}
                        </span>
                      </>
                    ) : (
                      <span className="block truncate text-ink3" title={b.name}>
                        {b.name}
                      </span>
                    )}
                  </span>
                  <Button
                    variant="tertiary"
                    className="shrink-0"
                    onClick={() => {
                      setRestoreName(b.name);
                      setRestorePass("");
                      onClearRestored();
                    }}
                    disabled={busy}
                  >
                    {say("Restore")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {restoreName && !away && (
        <div className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-border2 bg-surface p-3">
          <p className="text-xs text-ink4">
            {sayWith(
              "Restore <span>{restoreName}</span> — enter its passphrase. It unpacks into a new folder; your current vault is untouched until you switch.",
              { span: (c) => <span className="break-all font-medium">{c}</span>, restoreName },
            )}
          </p>
          <Input
            type="password"
            autoComplete="off"
            placeholder={say("Backup passphrase")}
            value={restorePass}
            onChange={(e) => setRestorePass(e.currentTarget.value)}
          />
          <div className="flex gap-2">
            <Button
              variant="primary"
              onClick={onRestore}
              disabled={busy || restorePass.length === 0}
            >
              {say("Restore…")}
            </Button>
            <Button
              variant="tertiary"
              onClick={() => {
                setRestoreName(null);
                setRestorePass("");
              }}
            >
              {say("Cancel")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
