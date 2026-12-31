// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a calendar sentence sends you to change a setting.
//
// The pop-out Calendar (`?window=calendar`, popout.rs) is a window of its own with no Settings and
// no sidebar, so "Turn it on in Settings › Connectors" there pointed at something that window does
// not have; the way is its Open PM button and then Settings. The sentences are built by pure
// functions that both windows share (editReasons, createTargets, the calendar picker), so the place
// is asked here, once, instead of being threaded through every caller.

import { say } from "../../kit/lib/words";

/** Whether this webview is the pop-out Calendar: the same test `main.tsx` forks on. False where
 *  there is no window at all (the pure suites run without a DOM). */
export function inCalendarPopOut(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("window") === "calendar";
}

/** A place in Settings as a sentence names it: "Settings › Connectors" in the main window, and in
 *  the pop-out the same place with the window it is in, "PM's main window (Settings › Connectors)".
 *  `sep` is the arrow the sentence around it already uses. */
export function settingsPlace(path: string, sep: "›" | "→" = "›"): string {
  const place = say("Settings {sep} {path}", { sep, path });
  return inCalendarPopOut() ? say("PM's main window ({place})", { place }) : place;
}

/** Every place in Settings a calendar sentence names, the longer path first so it stays whole. */
const SETTINGS_PLACES =
  /Settings › Connectors(?: › (?:(?:Google|Outlook) Calendar|Apple \(iCloud\)))?/g;

/** A whole sentence, with any place in Settings it names worded for this window. In the main
 *  window it is the sentence untouched. Two kinds of sentence come through here. One the backend
 *  says too (`read_only_message` in calendar_edit.rs, which a Rust test compares with the literal
 *  in editReasons word for word): the literal stays whole in the source, and only the pop-out
 *  rewords it. And one only the backend says (a refused save's `message`, a held change's `note`),
 *  which cannot know which window will show it. Call it where the words are shown, never on a
 *  stored outcome: `endsRetry` compares a message with the backend's own, letter for letter. */
export function placedForThisWindow(sentence: string): string {
  if (!inCalendarPopOut()) return sentence;
  return sentence.replace(SETTINGS_PLACES, (place) => say("PM's main window ({place})", { place }));
}
