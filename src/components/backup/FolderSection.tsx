// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A folder or a USB drive: the third place backups go to. None chosen, there, or not there now; the last two
// are the panel it shares with the clouds (`CloudDestinationPanel`). A drive that isn't there is no error: it
// is put away, as it should be.

import type { ReactNode } from "react";

import type { BackupPhase } from "../../lib/types";
import { BACKUP_PLACE_NAME, folderAwayWords } from "../../lib/backup";
import { Button, SectionInfo } from "../ui";
import { BackupPlaceCard } from "./BackupPlaceCard";
import { CloudDestinationPanel } from "./CloudDestinationPanel";
import type { UseFolderBackup } from "./useFolderBackup";
import { say } from "../../kit/lib/words";

export interface FolderSectionProps {
  state: UseFolderBackup;
  /** The panel-wide "any op in flight" gate — `running`, or a destination's own busy flag. */
  busy: boolean;
  running: boolean;
  /** Live progress when the run in flight is THIS destination's; null otherwise. */
  progress: { phase: BackupPhase | null; fraction: number; startedAt: number | null } | null;
  passphraseStored: boolean;
  keepN: number | null;
  banner: ReactNode;
  onForget: () => void;
  onBackupNow: () => void;
  onClearRestored: () => void;
}

export function FolderSection({
  state,
  busy,
  running,
  progress,
  passphraseStored,
  keepN,
  banner,
  onForget,
  onBackupNow,
  onClearRestored,
}: FolderSectionProps) {
  const {
    folder,
    folderStatusError,
    folderBackups,
    folderListError,
    choosing,
    looking,
    folderRestoreName,
    setFolderRestoreName,
    folderRestorePass,
    setFolderRestorePass,
    refreshFolder,
    doChooseFolder,
    doFolderRestore,
  } = state;
  const again = (
    <Button variant="tertiary" onClick={() => void refreshFolder()} disabled={busy || looking}>
      {looking ? say("Looking…") : say("Check again")}
    </Button>
  );

  return (
    <BackupPlaceCard
      name={say("A folder or a USB drive")}
      kind="folder"
      inUse={folder === null || folderStatusError ? null : folder.folder !== null}
      helpId="settings-backup-folder"
    >
      {folderStatusError ? (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-xs text-st-due">
            {say("Couldn’t look for your backup folder.")}
          </span>
          {again}
        </div>
      ) : folder === null ? (
        <p className="mt-2 text-xs text-ink4">{say("Looking for your backup folder…")}</p>
      ) : folder.folder === null ? (
        <div className="mt-2 flex max-w-md flex-col gap-2">
          {/* Said because backups may have stopped there without anyone choosing it. */}
          {folder.unread && (
            <p className="text-xs text-st-due">
              {say(
                "PM couldn’t read which folder your backups go to on this computer. If you had one, choose it again. The backups in it are still there.",
              )}
            </p>
          )}
          <p className="text-xs text-ink4">
            {say(
              "Keep encrypted backups in a folder you choose, on a USB drive for example. This is for this computer only.",
            )}
          </p>
          <div>
            <Button variant="secondary" onClick={() => void doChooseFolder()} disabled={busy}>
              {choosing ? say("Choosing…") : say("Choose a folder…")}
            </Button>
          </div>
        </div>
      ) : (
        <CloudDestinationPanel
          destinationName={BACKUP_PLACE_NAME.folder}
          account={folder.folder}
          words={{
            connected: say("Your backups go here"),
            disconnect: say("Stop using this folder"),
            list: say("In your backup folder"),
          }}
          away={folderAwayWords(folder)}
          actions={
            <div className="flex flex-wrap gap-2">
              {!folder.here && again}
              <Button variant="tertiary" onClick={() => void doChooseFolder()} disabled={busy}>
                {choosing
                  ? say("Choosing…")
                  : folder.not_it
                    ? say("Choose a folder…")
                    : say("Choose another folder…")}
              </Button>
            </div>
          }
          onDisconnect={onForget}
          banner={banner}
          passphraseStored={passphraseStored}
          keepN={keepN}
          running={running}
          progress={progress}
          busy={busy}
          onBackupNow={onBackupNow}
          listError={folderListError}
          onRetryList={() => void refreshFolder()}
          backups={folderBackups}
          restoreName={folderRestoreName}
          setRestoreName={setFolderRestoreName}
          restorePass={folderRestorePass}
          setRestorePass={setFolderRestorePass}
          onRestore={() => void doFolderRestore()}
          onClearRestored={onClearRestored}
        />
      )}
      {/* Never folded: it is what makes the difference between a backup and a second copy on the same disk. */}
      <p className="mt-2 max-w-md text-xs text-ink3">
        {say(
          "A folder on the same disk as PM doesn’t protect you if that disk fails. A USB drive you put away does. Whoever has the drive can see a backup’s name and size, but can’t open it without your backup passphrase.",
        )}
      </p>
      <SectionInfo title={say("How backups to a folder work")}>
        <p>
          {say(
            "PM saves the same encrypted file there as it does anywhere else. If the drive isn’t connected when an automatic backup is due, PM backs up to it once it’s back.",
          )}
        </p>
        <p>
          {say(
            "When there are more than the number you keep, PM deletes this vault’s oldest backups in the folder for good: a folder has no trash. It never touches your other files in there.",
          )}
        </p>
        <p>
          {say(
            "PM leaves one small file of its own in the folder, called .pm-backup-folder, with a random number and nothing about you. That is how it tells your drive from another one, so please leave it there. PM never deletes it, and once no PM backs up there any more you can.",
          )}
        </p>
      </SectionInfo>
    </BackupPlaceCard>
  );
}
