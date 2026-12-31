// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Leaving a note with the keyboard (#1234). Both note editors keep Tab for what it does in a table
// or a list, which would trap a keyboard-only person in the text (WCAG 2.1.2). The way out is the
// usual one for a text box that uses Tab: Escape, then Tab. Escape only arms it; the next Tab or
// Shift+Tab is left to the browser, which moves focus on. Any other key disarms it, and so does
// the editor losing focus.

import { isTabKey } from "../../../../../src/kit/lib/tabKey";
import {
  indentLines,
  matchMarker,
  outdentLines,
  selectedLines,
  type TextEdit,
} from "./notesMarkdown";
import { moveCell } from "./noteTables";
import { say } from "../../../../../src/kit/lib/words";

/** What the note's text tells a person who cannot see the page, said once for both editors. */
export const LEAVE_NOTE_HINT = say("Esc then Tab leaves the note");

const MODIFIERS = new Set([say("Shift"), say("Control"), say("Alt"), say("Meta"), "AltGraph"]);

/** Whether Escape-then-Tab is armed after the key press `e`, given whether it was armed before it.
 *  Escape arms it; Tab leaves it as it was (it is the key it is for, and `isTabKey` knows WebKitGTK's
 *  Shift+Tab); a bare modifier changes nothing, since Shift goes down before the Tab of Shift+Tab; any
 *  other key disarms it. */
export function leaveArmedAfter(armed: boolean, e: { key: string; code: string }): boolean {
  if (e.key === "Escape") return true;
  if (isTabKey(e) || MODIFIERS.has(e.key)) return armed;
  return false;
}

/** Tab (or Shift+Tab) in the Markdown editor: the edit it makes, or null to let the key through to
 *  the browser, which moves focus on. It has a job in a table (the next or previous cell), on a list
 *  line or across several lines (indent or outdent them), and for Shift+Tab on a line that has an
 *  indent to take off. On a plain line it would only put spaces in the text, which is no reason to
 *  hold on to the key. */
export function tabEdit(
  value: string,
  selStart: number,
  selEnd: number,
  shift: boolean,
): TextEdit | null {
  const cell = moveCell(value, selStart, shift ? -1 : 1);
  if (cell) return cell;
  if (shift) {
    const out = outdentLines(value, selStart, selEnd);
    return out.text === value ? null : out;
  }
  const { lines } = selectedLines(value, selStart, selEnd);
  if (lines.length === 1 && !matchMarker(lines[0])) return null;
  return indentLines(value, selStart, selEnd);
}
