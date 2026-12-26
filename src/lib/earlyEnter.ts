// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an Enter opens can have focus where the next Enter acts at once: on the title of a form that
// is filled in already, on the first tab of a page, on a dialog's Close. A doubled Enter, the one that
// asked for it pressed twice, would then save, leave or close it unseen. So once an Enter has opened
// something, the ones that follow at once are ignored, wherever focus went. It compares times, so there
// is no timer to leave running.

export const EARLY_ENTER_MS = 400;

/** When a key was pressed. What the first Enter opened can take longer to draw than that moment is, and
 *  the second one waits for it, so the event's own time counts. The engine takes that from the system, so
 *  it is only believed where it can be right. */
function pressedAt(e: KeyboardEvent, opened: number): number {
  const now = performance.now();
  return e.timeStamp >= opened && e.timeStamp <= now ? e.timeStamp : now;
}

/** Call it as an Enter opens something. The Enters of the next moment do nothing, nor do the repeats
 *  of a held one, however long it is held. Any other key ends it: whoever types on has seen what
 *  opened. */
export function ignoreEnterForAMoment(): void {
  const opened = performance.now();
  const ignore = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.repeat || pressedAt(e, opened) - opened < EARLY_ENTER_MS)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    } else {
      window.removeEventListener("keydown", ignore, true);
    }
  };
  // Capturing at the window, so it comes before any control and any other key handler.
  window.addEventListener("keydown", ignore, true);
}
