// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import {
  addLocalFolder,
  icloudDrive,
  listLocalFolders,
  onLocalChanged,
  onLocalSync,
} from "../lib/ipc";
import type { ICloudDrive, LocalFolder } from "../lib/types";
import { Button, Callout, Explain } from "./ui";
import { useConnectorSummary } from "./connectorSummary";
import { PartBar } from "./connectors/ServiceParts";
import { SyncButton } from "./connectors/SyncButton";
import { enqueueSync, syncItem } from "../lib/syncQueue";
import { say, sayCount } from "../kit/lib/words";

const syncOf = (key: string) => syncItem("folder", key, "iCloud Drive");

/** What someone without iCloud Drive on this computer can do about it. */
const WITHOUT: Record<ICloudDrive["system"], string> = {
  macos: say("It isn’t on here yet. Turn it on in System Settings, under your name and iCloud."),
  windows: say("It isn’t on here yet. Install iCloud for Windows and turn on iCloud Drive in it."),
  linux: say(
    "Apple has no iCloud Drive for Linux, so PM can’t read it here. On a Mac or a PC it can.",
  ),
};

/**
 * **iCloud Drive**, in the Apple row. Apple offers other apps no sign-in for it, so PM reads the folder
 * Apple's own software keeps on a Mac or a PC, as one of the watched folders: this finds that folder and
 * adds it, and the row it then has (sync, subfolders, downloading, remove) is in "Folders on this
 * computer" with the others ({@link LocalFolderConnection}).
 */
export function ICloudDriveConnection({
  listedAbove = false,
}: {
  /** The list of folders is right above, as when the page is sorted by kind. */
  listedAbove?: boolean;
}) {
  const [drive, setDrive] = useState<ICloudDrive | null>(null);
  const [folder, setFolder] = useState<LocalFolder | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [found, folders] = await Promise.all([icloudDrive(), listLocalFolders()]);
      setDrive(found);
      setFolder(folders.find((f) => f.icloud) ?? null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const again = () => void refresh();
    const listening = [
      onLocalChanged(again),
      onLocalSync((e) => {
        if (e.type === "finished") again();
      }),
    ];
    // Someone sent to their system's settings comes back to this page.
    window.addEventListener("focus", again);
    return () => {
      window.removeEventListener("focus", again);
      for (const l of listening) void l.then((stop) => stop());
    };
  }, [refresh]);

  useConnectorSummary(
    "apple-drive",
    drive === null && error === null
      ? null
      : {
          names: folder ? ["iCloud Drive"] : [],
          lastSync: folder?.last_synced_at,
          syncs: folder?.present ? [syncOf(folder.key)] : [],
        },
  );

  async function add(path: string) {
    setAdding(true);
    setError(null);
    try {
      const key = await addLocalFolder(path);
      await refresh();
      // Detached: how it went shows on the folder's row and in its report.
      enqueueSync([syncOf(key)]);
    } catch (e) {
      setError(String(e));
    } finally {
      setAdding(false);
    }
  }

  const path = drive?.path ?? null;
  return (
    <div data-help="settings-icloud-drive">
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">{say("iCloud Drive")}</h4>
        <Explain title={say("How does PM read iCloud Drive?")}>
          <p>
            {say(
              "Apple offers other apps no sign-in for iCloud Drive. PM reads the folder that your Mac, or iCloud for Windows, keeps on this computer. It never changes anything in it.",
            )}
          </p>
          <p>
            {say(
              "Files that are only in iCloud, and not on this computer, are left alone until you choose to download them. PM shows how many there are.",
            )}
          </p>
          <p>
            {say(
              "A Mac may ask whether PM can read files in iCloud Drive. If you said no, change it in System Settings, under Privacy & Security, then Files & Folders.",
            )}
          </p>
          <p>
            {say(
              "Your Desktop and Documents, and folders that some apps keep in iCloud, can be somewhere else on your computer. If their files don’t turn up, or you moved the iCloud Drive folder, add them under “Folders on this computer”.",
            )}
          </p>
        </Explain>
      </div>
      {folder ? (
        <PartBar
          status={
            <>
              {folder.state === "ok"
                ? sayCount(
                    folder.indexed,
                    "✓ Added, {n} file indexed.",
                    "✓ Added, {n} files indexed.",
                  )
                : say("PM couldn’t read all of it at the last sync.")}{" "}
              {listedAbove
                ? say("It is in the list of folders above.")
                : say("It is in the list under “Folders on this computer”.")}
            </>
          }
        >
          <SyncButton item={syncOf(folder.key)} disabled={!folder.present} />
        </PartBar>
      ) : path !== null ? (
        <>
          <p className="mt-1 text-xs text-ink3">
            {say("No sign-in: PM reads its folder on this computer.")}
          </p>
          <div className="mt-3">
            <Button onClick={() => void add(path)} disabled={adding}>
              {adding ? say("Adding…") : say("Add iCloud Drive")}
            </Button>
          </div>
        </>
      ) : (
        drive && <p className="mt-1 text-xs text-ink3">{WITHOUT[drive.system]}</p>
      )}
      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}
    </div>
  );
}
