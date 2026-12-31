// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every sentence the Map shows, in one place and as plain functions, so a test can hold the words (the
// core Map's where it had them) and a reviewer reads them together. Nothing here takes text from PM or
// from a document except a count: a failure is always one of these sentences, never PM's own words.

import type { ChangeNotice } from "./changes";
import type { LayoutMode } from "./settings";
import type { ProjectPhase } from "./projectLayout";
import type { LayoutMethod, SemanticPhase, StoppedReason } from "./semantic";
import { say, sayCount } from "../../../src/kit/lib/plainWords";

const HINT = say("scroll to zoom, drag to pan");

/** The line under the title. By meaning says how many are placed when the cap left some out. */
export function subtitle(
  mode: LayoutMode,
  documents: number,
  projects: number,
  placed: number,
  method: LayoutMethod = "pca",
): string {
  if (mode === "semantic") {
    // "enhanced" is a fact about the picture on screen (its method), never about the setting.
    const how = method === "tsne" ? say("by meaning, enhanced") : say("by meaning");
    return placed > 0 && placed < documents
      ? say("showing the top {placed} of {documents} documents {how} · {hint}", {
          placed,
          documents,
          how,
          hint: HINT,
        })
      : sayCount(documents, "{n} document {how} · {hint}", "{n} documents {how} · {hint}", {
          how,
          hint: HINT,
        });
  }
  return say("{documents} across {projects} · {hint}, click a document to read it", {
    documents: sayCount(documents, "{n} document", "{n} documents"),
    projects: sayCount(projects, "{n} project", "{n} projects"),
    hint: HINT,
  });
}

/** What the strip says while the map is being worked out; null for the quick check of what is saved
 *  (a saved map opens at once and should not flash a strip). */
export function phaseText(phase: SemanticPhase | ProjectPhase): string | null {
  switch (phase) {
    case "checking":
      return null;
    case "reading":
      return say("Reading what your documents are about…");
    case "reducing":
      return say("Placing documents by meaning…");
    case "computing":
      return say("Arranging your projects…");
    case "sharpening":
      return say("Sharpening clusters…");
    case "saving":
      return say("Saving the map for next time…");
  }
}

/** The notice that documents changed while the map was open. Counts are a floor when PM dropped some
 *  events (`missed`), so then it says only that things changed. */
export function noticeText(notice: ChangeNotice): string {
  if (!notice.missed) {
    if (notice.added > 0 && notice.deleted > 0) {
      return say("{added} added and {deleted} removed.", {
        added: sayCount(notice.added, "{n} document was", "{n} documents were"),
        deleted: notice.deleted,
      });
    }
    if (notice.added > 0)
      return say("{added} added.", {
        added: sayCount(notice.added, "{n} document was", "{n} documents were"),
      });
    if (notice.deleted > 0) {
      return say("{deleted} removed.", {
        deleted: sayCount(notice.deleted, "{n} document was", "{n} documents were"),
      });
    }
  }
  return say("Your documents changed while the map was open.");
}

/** The progress bar's name for a screen reader; the strip's text (the live region) is the phase. */
export const SHARPENING_LABEL = say("Sharpening clusters");
export const CANCEL = say("Cancel");
export const SHARPEN = say("Sharpen");

/** The note that stays after the enhanced layout was not made, so the quick layout is showing. The
 *  Sharpen button beside it (where it makes sense) tries again. */
export function stoppedNote(reason: StoppedReason): string {
  switch (reason) {
    case "cancelled":
      return say("Showing the quick layout. Sharpen to work out the enhanced one.");
    case "deadline":
      return say("The enhanced layout was taking too long, so the quick layout is showing.");
    case "failed":
      return say("The enhanced layout couldn't be worked out, so the quick layout is showing.");
    case "unsaved":
      return say("The layout couldn't be saved, so it will be worked out again next time.");
    case "no-worker":
      return say("The enhanced layout needs a background worker, which this page could not start.");
  }
}

export const TITLE = say("Document Map");
export const NO_DOCUMENTS = say(
  "No documents yet. Ingest some in the Documents view and they'll appear here.",
);
export const NOTHING_TO_PLACE = say(
  "Nothing to place by meaning yet. Documents appear here once PM has read them.",
);
export const PREPARING = say("Preparing the map…");
export const NOT_FRAMED = say("The Map opens inside PM.");

export const LOAD_FAILED = say("The map couldn't be loaded. Your documents are unchanged.");
export const ARRANGE_FAILED = say("The map couldn't be laid out. Your documents are unchanged.");
export const OPEN_FAILED = say("That document couldn't be opened.");
export const SETTINGS_READ_FAILED = say(
  "Your map settings couldn't be read, so the standard ones are showing.",
);
export const SETTINGS_SAVE_FAILED = say(
  "Your map settings couldn't be saved. They will be as they were next time.",
);

/** The cohesion choices, as the core Map offers them. */
export const COHESION_CHOICES: readonly { value: number; label: string }[] = [
  { value: 0, label: say("Off") },
  { value: 0.15, label: say("Low") },
  { value: 0.3, label: say("Medium") },
  { value: 0.5, label: say("High") },
];

/** The choice nearest `cohesion`, for showing a stored value the menu has no exact entry for. */
export function nearestCohesion(cohesion: number): number {
  let best = COHESION_CHOICES[0].value;
  for (const c of COHESION_CHOICES) {
    if (Math.abs(c.value - cohesion) < Math.abs(best - cohesion)) best = c.value;
  }
  return best;
}

export const STARTING = say("Starting the map…");
export const NO_ANSWER = say("PM didn't answer. Close this tab and open it again.");
