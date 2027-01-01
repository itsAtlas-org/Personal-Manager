// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Section 2 · Save a backup now. The buttons spend the TYPED passphrase, so the handlers are
// bound at the panel root where that draft lives and this component never sees it. (Distinct from
// the "Back up now" inside a connected destination panel, which uses the STORED passphrase and
// prunes to keep-last-N.)

import { Button, Explain, SectionLabel } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

export interface SaveBackupNowSectionProps {
  backupValid: boolean;
  running: boolean;
  busy: boolean;
  protonConnected: boolean;
  gdriveGranted: boolean;
  /** A backup folder is chosen, and it is there now. */
  folderHere: boolean;
  onSaveLocal: () => void;
  onSaveProton: () => void;
  onSaveGdrive: () => void;
  onSaveFolder: () => void;
}

export function SaveBackupNowSection({
  backupValid,
  running,
  busy,
  protonConnected,
  gdriveGranted,
  folderHere,
  onSaveLocal,
  onSaveProton,
  onSaveGdrive,
  onSaveFolder,
}: SaveBackupNowSectionProps) {
  return (
    <div className="mt-6">
      <SectionLabel
        explain={
          <Explain title={say("What gets saved?")}>
            <p>
              {sayWith(
                "Your whole vault, compressed into one encrypted <span>.pmbackup</span> file and locked with the passphrase above.",
                { span: (c) => <span className="font-mono">{c}</span> },
              )}
            </p>
            <p>{say("That file is your data, not your passphrase. You need both to restore.")}</p>
          </Explain>
        }
      >
        {say("Save a backup now")}
      </SectionLabel>
      <div className="mt-2 flex max-w-md flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={onSaveLocal} disabled={!backupValid}>
            {say("Save to this computer…")}
          </Button>
          {gdriveGranted && (
            <Button variant="secondary" onClick={onSaveGdrive} disabled={!backupValid || busy}>
              {say("Save to Google Drive…")}
            </Button>
          )}
          {protonConnected && (
            <Button variant="secondary" onClick={onSaveProton} disabled={!backupValid || busy}>
              {say("Save to Proton Drive…")}
            </Button>
          )}
          {folderHere && (
            <Button variant="secondary" onClick={onSaveFolder} disabled={!backupValid || busy}>
              {say("Save to your backup folder…")}
            </Button>
          )}
        </div>
        {!backupValid && !running && (
          <p className="text-xs text-ink4">
            {say(
              "Enter a matching, strong passphrase (10+ characters) above to enable these buttons.",
            )}
          </p>
        )}
        {backupValid && !protonConnected && !gdriveGranted && !folderHere && (
          <p className="text-xs text-ink4">
            {say(
              "Connect Google Drive or Proton Drive below, or choose a folder on a USB drive, to also keep backups away from this computer.",
            )}
          </p>
        )}
      </div>
    </div>
  );
}
