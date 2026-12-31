// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Six dots: this can be dragged. */
export function GripIcon() {
  return (
    <svg width="6" height="14" viewBox="0 0 6 14" fill="currentColor" aria-hidden="true">
      {[1.5, 7, 12.5].map((y) => (
        <g key={y}>
          <circle cx="1" cy={y} r="1" />
          <circle cx="5" cy={y} r="1" />
        </g>
      ))}
    </svg>
  );
}
