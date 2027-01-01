// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One line to tick, or to choose out of a few: what it is, and a second line that says more.

import type { ChangeEvent } from "react";
import { keepUnmarked } from "../../../../src/kit/lib/useTickRun";
import { say } from "../../../../src/kit/lib/words";

export function Choice({
  kind,
  name,
  checked,
  title,
  about,
  onChange,
}: {
  kind: "radio" | "checkbox";
  /** Of the few that belong together. */
  name?: string;
  checked: boolean;
  title: string;
  about: string;
  /** With the click that did it, which says whether Shift was held. */
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label onMouseDown={keepUnmarked} className="flex cursor-pointer items-start gap-2">
      <input
        type={kind}
        name={name}
        checked={checked}
        onChange={onChange}
        className="mt-1 shrink-0 accent-[var(--accent)]"
      />
      <span className="min-w-0">
        <span className="block break-words text-sm text-ink">{title}</span>
        <span className="block break-words font-num text-xs text-ink3">{about}</span>
      </span>
    </label>
  );
}

/** From how many on it is said that Shift ticks a row of them. */
const HINT_FROM = 6;

export function RunHint({ of }: { of: number }) {
  if (of < HINT_FROM) return null;
  return (
    <p className="mb-2 text-xs text-ink3">
      {say("Tick one, then hold Shift and click another: everything between them is ticked too.")}
    </p>
  );
}
