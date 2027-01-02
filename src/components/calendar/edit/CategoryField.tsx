// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An Outlook event's categories (#1490), in the place of Google's colours: the account's own, each a
// button that is pressed or not, as an event can carry several. One the event carries that the account's
// list doesn't hold (it came with an invitation, or PM couldn't read the list) shows too, so it can be
// taken off. PM makes no category: that is done in Outlook.

import { useId } from "react";
import type { ColourChoice, OutlookCategory } from "../../../lib/types";
import { say } from "../../../kit/lib/words";
import { cn } from "../../ui";

interface Props {
  value: ColourChoice;
  /** The account's categories; none when PM couldn't read them. */
  offered: readonly OutlookCategory[];
  disabled: boolean;
  onChange: (next: ColourChoice) => void;
}

const PILL =
  "inline-flex max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:border-border2 disabled:text-ink4 motion-reduce:transition-none";

export function CategoryField({ value, offered, disabled, onChange }: Props) {
  const labelId = useId();
  const chosen = value.kind === "categories" ? value.names : [];
  const unlisted = chosen.filter((name) => !offered.some((c) => c.name === name));
  const all: OutlookCategory[] = [...unlisted.map((name) => ({ name, color: null })), ...offered];
  if (all.length === 0) return null;

  const toggle = (name: string) => {
    const names = chosen.includes(name) ? chosen.filter((n) => n !== name) : [...chosen, name];
    onChange(names.length > 0 ? { kind: "categories", names } : { kind: "calendar" });
  };

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col items-start gap-1">
      <span id={labelId} className="text-sm text-ink2">
        {say("Categories")}
      </span>
      <div className="flex max-h-40 max-w-full flex-wrap gap-1.5 overflow-y-auto">
        {all.map(({ name, color }) => {
          const on = chosen.includes(name);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => toggle(name)}
              className={cn(
                PILL,
                on ? "border-ink4 bg-surface text-ink" : "border-border2 text-ink3",
                !on && "enabled:hover:text-ink",
              )}
            >
              {/* The category's own colour: data, never a class. Chosen shows by the check too. */}
              <span
                aria-hidden="true"
                style={{ background: color ?? undefined }}
                className="h-2.5 w-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_var(--ink4)]"
              />
              <span className="truncate">{name}</span>
              {on && <span aria-hidden="true">✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
