// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Planning } from "./types";

/** What reading takes of the bar, and where the last request starts when projects came before it. */
const READING = 0.05;
const AFTER_PROJECTS = 0.75;
/** Where the bar waits for a plan that takes longer than the last one. */
const NEARLY = 0.97;
/** What the last request is taken to last while PM hasn't seen one. */
const USUAL_SECONDS = 40;

/** How full the bar is, 0 to 1. While the model writes it goes by the time the last plan took. */
export function planningShare(at: Planning, now: number): number {
  if (at.step === "reading") return READING;
  if (at.step === "project")
    return READING + ((AFTER_PROJECTS - READING) * (at.number - 1)) / Math.max(1, at.of);
  const from = at.of > 0 ? AFTER_PROJECTS : READING;
  const gone = Math.max(0, now - Date.parse(at.since)) / 1000;
  // Four fifths of the way when the usual time is up, and slower from there.
  const done = 1 - Math.exp((-1.6 * gone) / (at.usual_seconds || USUAL_SECONDS));
  return from + (NEARLY - from) * done;
}
