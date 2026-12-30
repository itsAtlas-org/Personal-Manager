// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One of Focus's sections in its place on the tab: what lets it be picked up. The heading is the
// handle, with a grip in the gutter beside it for the sections that have none and to show that it can
// be done. The grip is for the pointer alone and out of the tab order: from the keyboard the same
// steps are in the section's menu (Shift+F10 on anything in it) and, with Alt and the arrows, in the
// header's Panels list.

import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { openContextMenu, wantsAppMenu, type MenuItem } from "../lib/contextMenu";
import type { FocusColumn, FocusPanel } from "../lib/focusPrefs";

/** What a press picks the section up by. The lead has no heading but its own sentence. */
const HANDLE = "h2, .pm-lead-head, [data-focus-grip]";

export function FocusSection({
  id,
  column,
  label,
  lifted,
  onPointerDown,
  menu,
  children,
}: {
  id: FocusPanel;
  column: FocusColumn;
  label: string;
  /** Picked up: dimmed where it is until it is dropped. */
  lifted: boolean;
  onPointerDown: (e: ReactPointerEvent, id: FocusPanel) => void;
  menu: () => MenuItem[];
  children: ReactNode;
}) {
  // A dialog opened from in here is drawn elsewhere, but React still brings its events this way.
  const ours = (e: { target: EventTarget; currentTarget: Element }) =>
    e.target instanceof Element &&
    e.currentTarget.contains(e.target) &&
    e.target.closest("[role='dialog']") === null;
  const onHandle = (target: EventTarget) =>
    target instanceof Element && target.closest(HANDLE) !== null;
  return (
    <div
      data-focus-panel={id}
      data-focus-column={column}
      data-lifted={lifted || undefined}
      className="pm-focus-sec relative"
      onPointerDown={(e) => {
        if (ours(e) && onHandle(e.target)) onPointerDown(e, id);
      }}
      onContextMenu={(e) => {
        // By the pointer only on the heading or the grip, so the words keep the system menu. From
        // the keyboard on any control in here: a row with a menu of its own has already taken it.
        const byKey = e.target instanceof Element && e.target === document.activeElement;
        if (!wantsAppMenu(e) || !ours(e) || !(byKey || onHandle(e.target))) return;
        openContextMenu(e, label, menu());
      }}
    >
      <span
        data-focus-grip=""
        className="pm-focus-grip"
        title={`Drag to move ${label}`}
        aria-hidden
      >
        <svg width="6" height="14" viewBox="0 0 6 14" fill="currentColor">
          {[1.5, 7, 12.5].map((y) => (
            <g key={y}>
              <circle cx="1" cy={y} r="1" />
              <circle cx="5" cy={y} r="1" />
            </g>
          ))}
        </svg>
      </span>
      {children}
    </div>
  );
}
