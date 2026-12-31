// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Automatic backups — one schedule fans out to every destination you turn on.
//
// The schedule state, its load effect and the unsaved-draft registration all live in
// `useBackupSchedule` at the panel root rather than here, because this section renders NOTHING at
// all while the schedule is loading or failed, and a registration that unmounts with the form is a
// draft guard that dies exactly when it is needed.

import type { BackupSchedule } from "../../lib/types";
import { formatDateTime } from "../../lib/format";
import { noDestinationWarning, type ScheduledDestination } from "../../lib/backup";
import { Button, SectionInfo, SectionLabel, Select } from "../ui";
import type { UseBackupSchedule } from "./useBackupSchedule";
import { say } from "../../kit/lib/words";

export interface AutomaticBackupsSectionProps {
  state: UseBackupSchedule;
  /** The panel-wide "any op in flight" gate — `running`, or a destination's own busy flag. */
  busy: boolean;
  protonConnected: boolean;
  gdriveGranted: boolean;
  destinations: readonly ScheduledDestination[];
}

export function AutomaticBackupsSection({
  state,
  busy,
  protonConnected,
  gdriveGranted,
  destinations,
}: AutomaticBackupsSectionProps) {
  const {
    schedule,
    scheduleError,
    scheduleSaveError,
    freqDraft,
    changeFrequency,
    retentionDraft,
    setRetentionDraft,
    commitRetention,
    savingSchedule,
    refreshSchedule,
    passphraseStored,
    doToggleDestination,
  } = state;
  const warning = noDestinationWarning(destinations);

  return (
    <div className="mt-6 border-t border-border pt-4">
      <SectionLabel>{say("Automatic backups")}</SectionLabel>
      {scheduleError ? (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-xs text-st-due">{say("Couldn’t load the schedule.")}</span>
          <Button variant="tertiary" onClick={() => void refreshSchedule()} disabled={busy}>
            {say("Retry")}
          </Button>
        </div>
      ) : schedule === null ? (
        <p className="mt-2 text-xs text-ink4">{say("Loading…")}</p>
      ) : (
        <div className="mt-2 flex max-w-md flex-col gap-3">
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-xs text-ink3">
              <input
                type="checkbox"
                checked={schedule.proton_enabled}
                onChange={(e) => void doToggleDestination("proton", e.currentTarget.checked)}
                disabled={savingSchedule || busy}
              />
              <span>{say("Back up to Proton Drive")}</span>
              {!protonConnected && (
                <span className="text-ink4">{say("(connect above to use)")}</span>
              )}
            </label>
            <label className="flex items-center gap-2 text-xs text-ink3">
              {/* Without the grant the box can't be ticked, but one that arrives ticked can be
                  cleared: a restored or copied vault brings the tick and not the access, and the
                  backend refuses every destination change while a ticked Drive has no grant. */}
              <input
                type="checkbox"
                checked={schedule.gdrive_enabled}
                onChange={(e) => void doToggleDestination("gdrive", e.currentTarget.checked)}
                disabled={savingSchedule || busy || (!gdriveGranted && !schedule.gdrive_enabled)}
              />
              <span>{say("Back up to Google Drive")}</span>
              {!gdriveGranted && (
                <span className="text-ink4">{say("(grant access above to use)")}</span>
              )}
            </label>
            <label className="flex items-center gap-2 text-xs text-ink3">
              {/* A drive that isn't connected now can be ticked all the same: PM catches up. */}
              <input
                type="checkbox"
                checked={schedule.folder_enabled}
                onChange={(e) => void doToggleDestination("folder", e.currentTarget.checked)}
                disabled={savingSchedule || busy || !schedule.folder}
              />
              <span>{say("Back up to your backup folder")}</span>
              {!schedule.folder && (
                <span className="text-ink4">{say("(choose one above to use)")}</span>
              )}
            </label>
          </div>

          <label className="flex items-center justify-between gap-2 text-xs text-ink3">
            <span>{say("Frequency")}</span>
            {/* Saved as it's chosen. Without a remembered passphrase only Off can be: the backend
                refuses a schedule it couldn't run, and the line below says what's missing. */}
            <Select
              compact
              value={freqDraft}
              onChange={(e) =>
                changeFrequency(e.currentTarget.value as BackupSchedule["frequency"])
              }
              disabled={savingSchedule || busy}
            >
              <option value="off">{say("Off")}</option>
              <option value="daily" disabled={!passphraseStored}>
                {say("Daily")}
              </option>
              <option value="weekly" disabled={!passphraseStored}>
                {say("Weekly")}
              </option>
              <option value="monthly" disabled={!passphraseStored}>
                {say("Monthly")}
              </option>
            </Select>
          </label>

          {freqDraft !== "off" && (
            <label className="flex items-center justify-between gap-2 text-xs text-ink3">
              <span>{say("Keep last")}</span>
              <input
                type="number"
                min={1}
                max={100}
                className="w-20 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-2 py-1 text-ink2 outline-none transition focus:border-accent-text disabled:cursor-not-allowed disabled:border-border2 disabled:bg-transparent disabled:text-ink3"
                value={retentionDraft}
                onChange={(e) => setRetentionDraft(e.currentTarget.value)}
                onBlur={commitRetention}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRetention();
                }}
                disabled={savingSchedule || busy}
              />
            </label>
          )}

          {!passphraseStored && (
            <p className="text-xs text-st-due">
              {say(
                "Remember your backup passphrase above (under “Backup passphrase”) to turn on automatic backups.",
              )}
            </p>
          )}

          {freqDraft !== "off" && passphraseStored && warning && (
            <p className="text-xs text-st-due">{warning}</p>
          )}

          {savingSchedule && <p className="text-xs text-ink4">{say("Saving…")}</p>}

          {scheduleSaveError && (
            <p className="break-words text-xs text-st-due">{scheduleSaveError}</p>
          )}

          {/* One by hand counts as well: the schedule goes on from it. */}
          {schedule.last_backup_at && (
            <p className="text-xs text-ink4">
              {say("Last backup: {lastBackupAt}", {
                lastBackupAt: formatDateTime(schedule.last_backup_at),
              })}
            </p>
          )}
        </div>
      )}
      <SectionInfo title={say("How automatic backups work")}>
        <p>
          {say(
            "PM backs up your current vault on a schedule, using the passphrase you remembered above, to whichever destinations you turn on here.",
          )}
        </p>
        <p>
          {say(
            "If your backup folder is on a drive that isn’t connected then, PM backs up to it once the drive is back.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}
