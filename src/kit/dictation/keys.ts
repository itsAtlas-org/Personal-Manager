// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Voice input's shortcut, Ctrl/Cmd+Shift+D, and what every other key means while PM listens.
//
// Press the shortcut and speak, press it again to stop. Or hold it, speak, and let go. The letter's own
// release never comes on a Mac while Cmd is down, so letting go of any key of the three counts.

import { isLetterKey } from "../lib/letterKey";
import { say } from "../lib/plainWords";

/** Held this long, letting go means stop. */
export const HOLD_MS = 500;

export const isDictationKey = (e: KeyboardEvent): boolean =>
  (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && isLetterKey(e, "d");

/** Undo, as every text box has it. */
export const isUndoKey = (e: KeyboardEvent): boolean =>
  (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && isLetterKey(e, "z");

export const isReleaseOf = (e: KeyboardEvent): boolean =>
  e.key === "Control" || e.key === "Meta" || e.key === "Shift" || isLetterKey(e, "d");

const MODIFIERS = new Set([
  say("Shift"),
  say("Control"),
  say("Alt"),
  "AltGraph",
  say("Meta"),
  "CapsLock",
  "NumLock",
  "Fn",
]);

/** What a key means while PM listens. Escape and Enter stop, and do nothing else that once: Enter would
 *  send words the user hasn't read. */
export function meansWhileListening(e: KeyboardEvent): "nothing" | "stop" | "drop" {
  if (MODIFIERS.has(e.key)) return "nothing";
  return e.key === "Escape" || e.key === "Enter" ? "stop" : "drop";
}
