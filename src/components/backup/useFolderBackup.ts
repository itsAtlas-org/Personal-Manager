// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The backup folder's own state and actions: a folder on this computer or on a USB drive.
//
// Instantiated by `BackupSettings` for the same reasons as its two cloud twins: `folderBusy` feeds the
// panel-wide `busy` gate, `folderHere` is read by another section, and `doForgetFolder` is needed by the
// dialog at the panel root. The page is shown the folder's path and never gives one: Rust opens the
// system's window for it.

import { useCallback, useEffect, useState } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  backupFolderStatus,
  backupToFolder,
  chooseBackupFolder,
  forgetBackupFolder,
  listFolderBackups,
  restoreFromFolder,
} from "../../lib/ipc";
import type { BackupEntry, BackupFolderStatus, RestoreSummary } from "../../lib/types";
import { say } from "../../kit/lib/words";

/** The panel-wide sinks these handlers write into, plus the schedule reload a manual backup owes
 *  (it stamps "last backup" too). All owned by `BackupSettings`. */
export interface FolderBackupDeps {
  setError: (m: string | null) => void;
  setMessage: (m: string | null) => void;
  setRunning: (v: boolean) => void;
  setRestored: (s: RestoreSummary | null) => void;
  refreshSchedule: () => Promise<void>;
}

export type UseFolderBackup = ReturnType<typeof useFolderBackup>;

export function useFolderBackup({
  setError,
  setMessage,
  setRunning,
  setRestored,
  refreshSchedule,
}: FolderBackupDeps) {
  // `folder` = null while looking. A drive that sleeps takes some seconds to say it is there.
  const [folder, setFolder] = useState<BackupFolderStatus | null>(
    useLastRead("backup.folder", null),
  );
  useKeepRead("backup.folder", folder);
  const [folderStatusError, setFolderStatusError] = useState<string | null>(null);
  const [folderBackups, setFolderBackups] = useState<BackupEntry[] | null>(null);
  // How many of them are this vault's, for "keep the last few". Null along with the list.
  const [folderOwn, setFolderOwn] = useState<number | null>(null);
  const [folderListError, setFolderListError] = useState<string | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  // Its window is open, or PM is looking for it again: what the button says meanwhile.
  const [choosing, setChoosing] = useState(false);
  const [looking, setLooking] = useState(false);
  const [folderRestoreName, setFolderRestoreName] = useState<string | null>(null);
  const [folderRestorePass, setFolderRestorePass] = useState("");

  const refreshFolder = useCallback(async () => {
    setLooking(true);
    try {
      const s = await backupFolderStatus();
      setFolder(s);
      setFolderStatusError(null);
      setFolderListError(null);
      if (!s.here) {
        setFolderBackups(null);
        setFolderOwn(null);
        return;
      }
      try {
        const there = await listFolderBackups();
        setFolderBackups(there.backups);
        setFolderOwn(there.own);
      } catch (e) {
        setFolderBackups(null);
        setFolderOwn(null);
        setFolderListError(String(e));
      }
    } catch (e) {
      setFolder(null);
      setFolderStatusError(String(e));
    } finally {
      setLooking(false);
    }
  }, []);

  useEffect(() => {
    void refreshFolder();
  }, [refreshFolder]);

  const folderHere = !!folder?.folder && folder.here;

  async function doChooseFolder() {
    setError(null);
    setMessage(null);
    setFolderBusy(true);
    setChoosing(true);
    try {
      const chosen = await chooseBackupFolder();
      if (!chosen) return; // cancelled
      setFolderRestoreName(null);
      setFolderRestorePass("");
      await refreshFolder();
      await refreshSchedule();
      setMessage(say("Your backups go to {folder} from now on.", { folder: chosen.folder }));
    } catch (e) {
      setError(String(e));
    } finally {
      setChoosing(false);
      setFolderBusy(false);
    }
  }

  async function doForgetFolder() {
    setError(null);
    setMessage(null);
    setFolderBusy(true);
    const was = folder?.folder;
    try {
      await forgetBackupFolder();
      setFolderRestoreName(null);
      setFolderRestorePass("");
      await refreshFolder();
      await refreshSchedule();
      if (was)
        setMessage(say("PM stopped using {was}. The backups in it are still there.", { was }));
    } catch (e) {
      setError(String(e));
    } finally {
      setFolderBusy(false);
    }
  }

  // The typed passphrase is supplied by the caller rather than held here — see the note on
  // `doProtonBackup`.
  async function doFolderBackup(passphrase: string) {
    setError(null);
    setMessage(null);
    try {
      setRunning(true);
      await backupToFolder(passphrase);
      setMessage(
        say(
          "Backup saved to your backup folder. Keep your passphrase safe: you need it to restore.",
        ),
      );
      await refreshSchedule(); // a manual backup stamps "last backup" too
    } catch (e) {
      setError(String(e));
    } finally {
      // Also when it failed: a drive that was pulled out shows as that.
      await refreshFolder();
      setRunning(false);
    }
  }

  async function doFolderRestore() {
    if (!folderRestoreName || folderRestorePass.length === 0) return;
    setError(null);
    setMessage(null);
    setRestored(null);
    try {
      setRunning(true);
      const summary = await restoreFromFolder(folderRestoreName, folderRestorePass);
      setRestored(summary);
      setFolderRestorePass("");
      setFolderRestoreName(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  return {
    folder,
    folderStatusError,
    folderBackups,
    folderOwn,
    folderListError,
    folderBusy,
    // Taken by the panel root's "Delete oldest" action, which every destination shares.
    setFolderBusy,
    choosing,
    looking,
    folderRestoreName,
    setFolderRestoreName,
    folderRestorePass,
    setFolderRestorePass,
    refreshFolder,
    folderHere,
    doChooseFolder,
    doForgetFolder,
    doFolderBackup,
    doFolderRestore,
  };
}
