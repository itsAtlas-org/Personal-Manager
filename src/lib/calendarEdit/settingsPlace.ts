// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a calendar sentence sends you to change a setting.
//
// The pop-out Calendar (`?window=calendar`, popout.rs) is a window of its own with no Settings and
// no sidebar, so "Turn it on in Settings › Connectors" there pointed at something that window does
// not have; the way is its Open PM button and then Settings. The sentences are built by pure
// functions that both windows share (editReasons, createTargets, the calendar picker), so the place
// is asked here, once, instead of being threaded through every caller.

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
  const place = `Settings ${sep} ${path}`;
  return inCalendarPopOut() ? `PM's main window (${place})` : place;
}

/** A whole sentence that names `Settings › ${path}`, with that place worded for this window. In the
 *  main window it is the sentence untouched. That matters for a sentence the backend says too
 *  (`read_only_message` in calendar_edit.rs, which a Rust test compares with the literal here word
 *  for word): the literal stays whole in the source, and only the pop-out rewords it. */
export function placedForThisWindow(sentence: string, path: string): string {
  return sentence.replace(`Settings › ${path}`, settingsPlace(path));
}
