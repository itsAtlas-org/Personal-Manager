// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One line to tick in the lists that PM shows for a mod: what it is, and a second line that says more.

import type { ChangeEvent, ReactNode } from "react";

import { keepUnmarked } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

/** From how many on it is said that Shift ticks a row of them. */
const HINT_FROM = 6;

export function TickRow({
  checked,
  onTick,
  title,
  about,
  children,
}: {
  checked: boolean;
  onTick: (event: ChangeEvent<HTMLInputElement>, on: boolean) => void;
  title: string;
  about: string;
  /** What stands under the line, outside of what a click ticks. */
  children?: ReactNode;
}) {
  return (
    <li>
      <label onMouseDown={keepUnmarked} className="flex cursor-pointer items-start gap-3 py-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onTick(e, e.target.checked)}
          className="mt-1 accent-[var(--accent)]"
        />
        <span className="min-w-0">
          <span className="block break-words text-sm text-ink">{title}</span>
          <span className="block break-words text-xs text-ink3">{about}</span>
        </span>
      </label>
      {children}
    </li>
  );
}

export function RunHint({ of }: { of: number }) {
  if (of < HINT_FROM) return null;
  return (
    <p className="mt-2 text-xs text-ink3">
      {say("Tick one, then hold Shift and click another: everything between them is ticked too.")}
    </p>
  );
}
