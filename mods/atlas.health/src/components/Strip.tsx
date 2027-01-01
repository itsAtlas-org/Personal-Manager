// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A figure as a dot on a line, with the person's usual range as the thicker part of it. The words beside it say the
// same, so it is only for the eye.

import { SERIES } from "../health/palette";
import type { Usual } from "../health/usual";

export function Strip({ value, usual: { from, to } }: { value: number; usual: Usual }) {
  // The usual range takes the middle half, unless the figure lies further out than that leaves room for.
  const wide = Math.max(to - from, Math.abs(to) * 0.01, 0.1);
  const low = Math.min(from - wide / 2, value - wide * 0.1);
  const high = Math.max(to + wide / 2, value + wide * 0.1);
  const at = (n: number) => ((n - low) / (high - low)) * 100;
  return (
    <div aria-hidden className="relative my-1 h-3">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-ink/20" />
      <div
        data-usual
        className="absolute top-1/2 h-1.5 min-w-1 -translate-y-1/2 rounded-full bg-ink/30"
        style={{ left: `${at(from)}%`, width: `${at(to) - at(from)}%` }}
      />
      <div
        data-value
        className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
        style={{ left: `${at(value)}%`, background: SERIES }}
      />
    </div>
  );
}
