// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Also save PM's copies of cloud files in my backups". Off at first: the cloud has those files, and every
// backup that is kept holds all of them once more, so what that comes to stands beside the switch. What is
// only on this computer of an edited document is in every backup and no choice.

import { useEffect, useState } from "react";

import { getBackupCopies, saveBackupCopies } from "../../lib/ipc";
import type { BackupCopies } from "../../lib/types";
import { formatBytes, formatNumber } from "../../lib/format";
import { SectionLabel, SettingRow, Toggle } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

export function BackupCopiesSection({
  busy,
  kept,
}: {
  /** A run is on its way, and reads the switch when it begins. */
  busy: boolean;
  /** How many backups PM keeps at each place, once that is read. */
  kept: number | null;
}) {
  const [got, setGot] = useState<BackupCopies | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    getBackupCopies().then(
      (now) => void (!gone && setGot(now)),
      (e) => void (!gone && setError(say("Couldn't read this setting: {e}", { e: String(e) }))),
    );
    return () => {
      gone = true;
    };
  }, []);

  async function change(keep: boolean) {
    setSaving(true);
    setError(null);
    try {
      await saveBackupCopies(keep);
      setGot((was) => was && { ...was, keep });
      window.dispatchEvent(new Event("pm:settings-changed"));
    } catch (e) {
      setError(say("Couldn't save this setting: {e}", { e: String(e) }));
    }
    setSaving(false);
  }

  return (
    <div
      id="sec-backup-copies"
      data-settings-section
      className="mt-6"
      data-help="settings-backup-copies"
    >
      <SectionLabel>{say("Copies of cloud files in your backups")}</SectionLabel>
      {got === null ? (
        !error && <p className="mt-2 text-xs text-ink4">{say("Loading…")}</p>
      ) : (
        <div className="max-w-md">
          <SettingRow
            spacing="row"
            label={say("Also save PM’s copies of cloud files in my backups")}
            description={
              got.keep
                ? say("A restored PM then opens them without fetching them again.")
                : say(
                    "Backups leave them out, because Google Drive has these files: a restored PM fetches them again. An edit that isn’t in Google Drive yet is in every backup.",
                  )
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={got.keep}
                onChange={(on) => void change(on)}
                disabled={saving || busy}
              />
            )}
          </SettingRow>
          <p className="mt-1 text-xs text-ink3">
            {got.files === 0
              ? say("PM has no copies of cloud files yet.")
              : sayCount(
                  got.files,
                  "{n} copy takes up {size} now.",
                  "{n} copies take up {size} now.",
                  { n: formatNumber(got.files), size: formatBytes(got.bytes) },
                )}{" "}
            {got.files > 0 &&
              kept != null &&
              say(
                "Every backup holds them all, and PM keeps {n} at each place: up to {size} there.",
                { n: formatNumber(kept), size: formatBytes(got.bytes * kept) },
              )}
          </p>
        </div>
      )}
      {error && (
        <p className="mt-2 break-words text-xs text-st-due" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
