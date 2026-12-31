// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tab between a trigger and the panel it opens, when that panel is an escape-clipping `Popover`. Such
// a panel is portalled to the end of the page, so on its own Tab from the trigger would pass it by and
// Tab out of it would leave the page. These put it back where it looks to be: after its trigger.
//
// Both are called from React's onKeyDown. React bubbles a portalled panel's keys to the trigger's
// parents, never to the trigger itself, so one press is never read by both.

import type { KeyboardEvent as ReactKeyboardEvent } from "react";

const STOPS = "button:not(:disabled), input:not(:disabled), select:not(:disabled)";

/** What Tab stops at in `panel`, in order. */
export function panelStops(panel: HTMLElement | null): HTMLElement[] {
  return panel ? [...panel.querySelectorAll<HTMLElement>(STOPS)] : [];
}

/** On the trigger, with its panel open: Tab or ↓ goes into the panel. */
export function intoPanel(e: ReactKeyboardEvent, panel: HTMLElement | null): void {
  if (!(e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey))) return;
  const first = panelStops(panel)[0];
  if (!first) return;
  e.preventDefault();
  first.focus();
}

/** In the panel: Tab off either end closes it. Forwards, focus is put on the trigger and the key left
 *  to carry on from there, to whatever follows it (in a dialog, whose panel comes last, the focus trap
 *  has already spent the key, so focus stays on the trigger); backwards, that is where it was going. */
export function outOfPanel(
  e: ReactKeyboardEvent,
  panel: HTMLElement | null,
  trigger: HTMLElement | null,
  close: () => void,
): void {
  if (e.key !== "Tab") return;
  const stops = panelStops(panel);
  if (e.target !== (e.shiftKey ? stops[0] : stops[stops.length - 1])) return;
  if (e.shiftKey) e.preventDefault();
  trigger?.focus();
  close();
}
