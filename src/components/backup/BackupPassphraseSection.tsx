// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Section 1 · Backup passphrase. The draft itself stays in `BackupSettings`' own closure — it is
// plaintext, it is never persisted, and three buttons one section below spend it — so this
// component renders it rather than owning it.

import type { PassphraseScore } from "../../lib/types";
import { Button, Explain, Input, SectionLabel } from "../ui";
import { PassphraseStrengthMeter } from "../PassphraseStrengthMeter";
import { say } from "../../kit/lib/words";

export interface BackupPassphraseSectionProps {
  pass: string;
  setPass: (v: string) => void;
  confirm: string;
  setConfirm: (v: string) => void;
  setPassScore: (s: PassphraseScore | null) => void;
  passphraseStored: boolean;
  /** A schedule write is in flight — Forget is one, so it must not be re-clickable. */
  savingSchedule: boolean;
  busy: boolean;
  backupValid: boolean;
  onRemember: () => void;
  onForget: () => void;
}

export function BackupPassphraseSection({
  pass,
  setPass,
  confirm,
  setConfirm,
  setPassScore,
  passphraseStored,
  savingSchedule,
  busy,
  backupValid,
  onRemember,
  onForget,
}: BackupPassphraseSectionProps) {
  return (
    <div className="mt-5">
      <SectionLabel
        explain={
          <Explain title={say("How the backup passphrase works")}>
            <p>{say("It locks your backups. It is a separate secret from your app lock.")}</p>
            <p>
              {say(
                "Remember on this device stores only the passphrase, in your computer’s keychain, never your data, so automatic backups can run without asking.",
              )}
            </p>
          </Explain>
        }
      >
        {say("Backup passphrase")}
      </SectionLabel>
      <p className="mt-1 text-xs text-ink3">
        {say("Keep it in a password manager. There’s no recovery if you lose it.")}
      </p>
      <div className="mt-2 flex max-w-md flex-col gap-2">
        <Input
          type="password"
          autoComplete="new-password"
          placeholder={say("Backup passphrase")}
          value={pass}
          onChange={(e) => setPass(e.currentTarget.value)}
        />
        <Input
          type="password"
          autoComplete="new-password"
          placeholder={say("Confirm passphrase")}
          value={confirm}
          onChange={(e) => setConfirm(e.currentTarget.value)}
        />
        <PassphraseStrengthMeter passphrase={pass} onScored={setPassScore} />
        {confirm.length > 0 && pass !== confirm && (
          <span className="text-xs text-st-due">{say("Passphrases don’t match")}</span>
        )}

        {/* "Remember" stores the KEY (not the data) in the OS keychain — the distinction the
            tab has to make unmistakable, since a passphrase and a .pmbackup are different things. */}
        {passphraseStored ? (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-st-quick">{say("Passphrase remembered on this device")}</span>
            <Button variant="tertiary" onClick={onForget} disabled={savingSchedule || busy}>
              {say("Forget")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div>
              <Button variant="secondary" onClick={onRemember} disabled={!backupValid}>
                {say("Remember on this device")}
              </Button>
            </div>
            <p className="text-xs text-ink4">
              {say("Optional, but needed to turn on a schedule below.")}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
