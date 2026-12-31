// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Live progress for whichever backup or restore is in flight, plus the Stop button.
//
// Props-only, with no subscription of its own: the single mount snapshot + `backup://progress`
// subscription lives in `BackupSettings`, because the backend runs one op at a time and reports it
// on one global channel. So this may be RENDERED more than once — and needs to be. The tab's copy
// sits near the top, which on any normal window is roughly 800px above the "Back up now" button
// five sections down: pressing the button produced feedback that was off-screen, and the run read
// as though nothing had happened.
//
// A second instance therefore renders inside the destination panel that started the run, gated on
// `activeDest` — `BackupEvent` carries no destination and running/phase/fraction are global, so
// without that gate a Proton-only run would paint its progress under Google Drive's button too.
// `showStop` keeps exactly one Stop button on the page: two would be ambiguous both to a user and
// to the section-scoped tests, which find controls by walking up from a section heading.

import type { BackupKind, BackupPhase } from "../../lib/types";
import { isOpaquePhase } from "../../lib/backup";
import { stopBackup } from "../../lib/ipc";
import { Button } from "../ui";
import { IngestProgress } from "../IngestProgress";
import { say } from "../../kit/lib/words";

const PHASE_LABEL: Record<BackupPhase, string> = {
  // The words PM turns a change of the vault away with meanwhile, so that it shows when that is over.
  snapshot: say("Copying your vault"),
  // The keys typed into mods, the apps that are connected, test mods. Not "deleted data": with wiping off
  // deleted words can stay in the search index, and a backup does hold the vault's own key.
  strip: say("Leaving out what stays on this computer"),
  pack: say("Compressing & encrypting"),
  // To every place there is, a folder too, which nothing is uploaded to.
  upload: say("Saving your backup"),
  download: say("Downloading"),
  restore: say("Decrypting & unpacking"),
  validate: say("Verifying"),
};

export interface BackupRunProgressProps {
  running: boolean;
  phase: BackupPhase | null;
  fraction: number;
  startedAt: number | null;
  /** What runs, where it can be an export: that one is compressed and not encrypted. */
  kind?: BackupKind | null;
  /** Stop was pressed. Not every step can be stopped part-way, so it is said until the run has ended. */
  stopping?: boolean;
  /** Render the Stop button. Exactly one instance on the page should — the tab-level one. */
  showStop?: boolean;
}

function label(phase: BackupPhase | null, kind: BackupKind | null): string {
  if (!phase) return say("Working");
  return kind === "export" && phase === "pack" ? say("Compressing") : PHASE_LABEL[phase];
}

export function BackupRunProgress({
  running,
  phase,
  fraction,
  startedAt,
  kind = null,
  stopping = false,
  showStop = true,
}: BackupRunProgressProps) {
  if (!(running || phase)) return null;
  return (
    <div className="mt-3 flex items-start gap-3">
      <IngestProgress
        className="min-w-0 flex-1 pt-1.5"
        processed={Math.round(fraction * 100)}
        // F-45: shimmer rather than a percentage for every phase whose fraction isn't a real
        // measure of the work. `isOpaquePhase` owns that list and documents why each phase is on it.
        total={isOpaquePhase(phase) ? null : 100}
        startedAt={startedAt ?? undefined}
        mode="percent"
        // Written out: the bar fills more than once, and a change of the vault that was turned away can be
        // tried again as soon as this no longer says "Copying your vault".
        label={label(phase, kind)}
        showLabel
      />
      {running && showStop && (
        <Button size="sm" variant="tertiary" disabled={stopping} onClick={() => void stopBackup()}>
          {stopping ? say("Stopping…") : say("Stop")}
        </Button>
      )}
    </div>
  );
}
