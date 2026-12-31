// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The people PM expects at a meeting, offered when Google Meet is chosen: a press puts one on the guest
// list, and nobody is on it, or emailed, without one.

import type { GuestSuggestion } from "../../../lib/calendarEdit/guests";
import { say } from "../../../kit/lib/words";

/** As many as fit on a line or two. */
const SHOWN = 4;

export function ExpectedChips({
  offered,
  disabled,
  onAdd,
}: {
  offered: readonly GuestSuggestion[];
  disabled: boolean;
  onAdd: (guest: GuestSuggestion) => void;
}) {
  if (offered.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={say("Suggested guests")}
      className="flex flex-wrap items-center gap-1.5"
    >
      <span aria-hidden className="text-xs text-ink3">
        {say("Add guests")}
      </span>
      {offered.slice(0, SHOWN).map((s) => (
        <button
          key={s.email}
          type="button"
          disabled={disabled}
          aria-label={say("Add {x} as a guest", { x: s.name ?? s.email })}
          title={[s.name && s.email, s.detail].filter(Boolean).join(" · ")}
          onClick={() => onAdd(s)}
          className="inline-flex max-w-full items-center gap-1 rounded-[var(--radius-sm)] border border-ink4 px-1.5 py-0.5 text-xs text-ink2 transition-colors enabled:hover:text-ink focus-visible:outline-2 focus-visible:outline-accent-text disabled:cursor-not-allowed disabled:border-border2 disabled:text-ink4 motion-reduce:transition-none"
        >
          <span aria-hidden>+</span>
          <span className="truncate">{s.name ?? s.email}</span>
        </button>
      ))}
    </div>
  );
}
