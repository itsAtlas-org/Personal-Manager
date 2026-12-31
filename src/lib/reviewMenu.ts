// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right-click menu of a line under To review in Documents: Open, Approve and "Approve N more from
// this folder too", each calling the handler the row's own control calls, so the gating (an approval waits for
// its own suggestion; nothing files while a commit is in flight) lives in one place. An item the row
// isn't offering right now is left out, never greyed, as the row hides or disables its button.
// There is deliberately no Delete here: this view files things, and deleting is for the tab's other
// views.

import { copyViaHost, type MenuItem } from "../kit/lib/contextMenu";

export interface ReviewMenuHandlers {
  open: () => void;
  /** Absent while the row's Approve is unavailable (its suggestion is awaited, or a commit runs). */
  approve?: () => void;
  /** Absent while the row offers no folder action (no real project yet, or no siblings). */
  applyFolder?: () => void;
  /** How many other files the folder action would file, for its label. */
  applyCount: number;
}

export function reviewRowMenuItems(title: string, h: ReviewMenuHandlers): MenuItem[] {
  return [
    { label: "Open", onSelect: h.open },
    ...(h.approve ? [{ label: "Approve", onSelect: h.approve } satisfies MenuItem] : []),
    ...(h.applyFolder && h.applyCount > 0
      ? [
          {
            label: `Approve it and ${h.applyCount} more from its folder…`,
            onSelect: h.applyFolder,
          } satisfies MenuItem,
        ]
      : []),
    { kind: "separator" },
    { label: "Copy title", onSelect: () => copyViaHost(title, "Title copied") },
  ];
}
