// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Proton Drive (off-machine destination + automatic backups). A five-way state machine — checking
// for the CLI, not installed, checking the session, not connected, connected — of which only the
// last is shared with Google Drive (`CloudDestinationPanel`).
//
// It draws its own card (`BackupPlaceCard`), which the tests scope its "Disconnect" by.

import type { ReactNode } from "react";

import type { BackupPhase } from "../../lib/types";
import { openLink } from "../../lib/linkFailure";
import { Button, CopyLinkButton, SectionInfo } from "../ui";
import { BackupPlaceCard } from "./BackupPlaceCard";
import { CloudDestinationPanel } from "./CloudDestinationPanel";
import type { UseProtonBackup } from "./useProtonBackup";
import { say, sayWith } from "../../kit/lib/words";

export interface ProtonDriveSectionProps {
  state: UseProtonBackup;
  /** The panel-wide "any op in flight" gate — `running || protonBusy || gdriveBusy`. */
  busy: boolean;
  running: boolean;
  /** Live progress when the run in flight is THIS destination's; null otherwise. Passed straight
   *  to `CloudDestinationPanel`, which renders the bar beside the button that started it. */
  progress: { phase: BackupPhase | null; fraction: number; startedAt: number | null } | null;
  passphraseStored: boolean;
  keepN: number | null;
  banner: ReactNode;
  onDisconnect: () => void;
  onBackupNow: () => void;
  onClearRestored: () => void;
}

export function ProtonDriveSection({
  state,
  busy,
  running,
  progress,
  passphraseStored,
  keepN,
  banner,
  onDisconnect,
  onBackupNow,
  onClearRestored,
}: ProtonDriveSectionProps) {
  const {
    proton,
    conn,
    protonBackups,
    protonBusy,
    protonRestoreName,
    setProtonRestoreName,
    protonRestorePass,
    setProtonRestorePass,
    protonListError,
    locateError,
    locating,
    refreshProton,
    locateCli,
    doProtonConnect,
    doProtonRestore,
  } = state;

  return (
    <BackupPlaceCard
      name="Proton Drive"
      kind="cloud"
      inUse={
        proton === null
          ? null
          : !proton.installed
            ? false
            : conn && !conn.error
              ? conn.connected
              : null
      }
    >
      {proton === null ? (
        <p className="mt-2 text-xs text-ink4">{say("Checking for the Proton Drive CLI…")}</p>
      ) : !proton.installed ? (
        <div className="mt-2 flex max-w-md flex-col gap-2">
          <p className="text-xs text-ink4">
            {sayWith(
              "The Proton Drive CLI isn’t installed. Download the official build: it’s a single program you can keep anywhere. If it’s in your Downloads or on your PATH, just <span>Check again</span>. Otherwise point PM straight at it.",
              { span: (c) => <span className="text-ink3">{c}</span> },
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => openLink(proton.install_url)}>
              {say("Get the Proton Drive CLI…")}
            </Button>
            <CopyLinkButton url={proton.install_url} to={say("the Proton Drive CLI")} size="md" />
            <Button variant="secondary" onClick={() => void locateCli()} disabled={locating}>
              {locating ? say("Locating…") : say("Locate manually…")}
            </Button>
            <Button variant="tertiary" onClick={() => void refreshProton()} disabled={locating}>
              {say("Check again")}
            </Button>
          </div>
          {locateError && <p className="break-words text-xs text-st-due">{locateError}</p>}
        </div>
      ) : conn === null ? (
        <p className="mt-2 text-xs text-ink4">{say("Checking your Proton Drive connection…")}</p>
      ) : conn.error ? (
        // Not a sign-out, so "Connect" isn't the way out of it. A tool too old for Proton's servers
        // fails here as well, and nothing in its own words need say so.
        <div className="mt-2 flex max-w-md flex-col gap-2">
          <p className="text-xs text-ink3">
            {say(
              "The proton-drive tool didn’t work just now. Check your internet connection first. If that’s fine, the tool may be out of date: get the newest one from Proton, put it where the old one is, and try again.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void refreshProton()} disabled={busy}>
              {say("Try again")}
            </Button>
            <Button variant="secondary" onClick={() => openLink(proton.install_url)}>
              {say("Get the newest tool…")}
            </Button>
            <Button variant="tertiary" onClick={doProtonConnect} disabled={busy}>
              {protonBusy ? say("Connecting… finish in your browser") : say("Sign in again")}
            </Button>
          </div>
          <p className="break-words text-xs text-ink4">
            {say("What the tool said: {error}", { error: conn.error })}
          </p>
        </div>
      ) : !conn.connected ? (
        <div className="mt-2 flex max-w-md flex-col gap-2">
          <p className="text-xs text-ink4">
            {say(
              "Sign in to your Proton account to push and pull backups. PM opens your browser; your login is handled entirely by Proton.",
            )}
          </p>
          <div>
            <Button variant="secondary" onClick={doProtonConnect} disabled={busy}>
              {protonBusy ? say("Connecting… finish in your browser") : say("Connect Proton Drive")}
            </Button>
          </div>
        </div>
      ) : (
        <CloudDestinationPanel
          destinationName="Proton Drive"
          account={conn.account}
          onDisconnect={onDisconnect}
          banner={banner}
          passphraseStored={passphraseStored}
          keepN={keepN}
          running={running}
          progress={progress}
          busy={busy}
          onBackupNow={onBackupNow}
          listError={protonListError}
          onRetryList={() => void refreshProton()}
          backups={protonBackups}
          restoreName={protonRestoreName}
          setRestoreName={setProtonRestoreName}
          restorePass={protonRestorePass}
          setRestorePass={setProtonRestorePass}
          onRestore={doProtonRestore}
          onClearRestored={onClearRestored}
        />
      )}
      {conn?.version && (
        <p className="mt-2 text-xs text-ink4">
          {say("The proton-drive tool on this computer is version {version}.", {
            version: conn.version,
          })}
        </p>
      )}
      {proton?.installed && (
        <div className="mt-2 max-w-md">
          {/* The fact stays on the page; the steps to stop it are one press away. */}
          <p className="text-xs text-ink3">
            {say(
              "Proton’s tool may send Proton usage statistics and error reports. PM can’t switch that off.",
            )}
          </p>
          <SectionInfo title={say("What it sends, and how to stop it")}>
            <p>
              {say(
                "Proton’s command-line tool sends Proton usage statistics and crash and error reports if your Proton account allowed it when the tool last signed in, as accounts do by default. It can also send a crash report if it fails while starting up, before it has read that setting.",
              )}
            </p>
            <p>
              {sayWith(
                "To stop the rest, sign in to Proton on the web and turn off <span>Collect usage diagnostics</span> under Settings → All settings → Security and privacy → Privacy and data collection. Then, if Proton Drive is connected here, disconnect it and connect it again: the tool reads that setting only when it signs in.",
                { span: (c) => <span className="text-ink2">{c}</span> },
              )}
            </p>
          </SectionInfo>
        </div>
      )}
      <SectionInfo title={say("How Proton Drive backups work")}>
        <p>
          {say(
            "Keep your encrypted backups off-machine on your own Proton Drive: end-to-end-encrypted cold storage. PM uses Proton’s official command-line tool and never sees your Proton login.",
          )}
        </p>
      </SectionInfo>
    </BackupPlaceCard>
  );
}
