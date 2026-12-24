// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One label in the People sidebar: its fold, when labels sit under it, its own name with how many people
// are in it and in those below, and the ⋯ button that opens its menu. The column is narrow, so a label
// deep down is indented no further than a few steps and a long name is cut short; the whole path is the
// button's title, which screen readers read out too.

import type { MouseEvent } from "react";
import { labelIndent, type LabelRow } from "../../lib/peopleLabels";
import { useTheme } from "../../theme";
import { Button, cn } from "../ui";

interface Props {
  row: LabelRow;
  /** Its people are the ones listed. */
  on: boolean;
  /** Some label is under another, so every row keeps the fold's width and the names line up. */
  nested: boolean;
  /** It is being dragged. */
  lifted: boolean;
  /** Letting go of the label being dragged would put it under this one. */
  target: boolean;
  onPick: () => void;
  onFold: (open: boolean) => void;
  onMenu: (e: MouseEvent) => void;
}

export function LabelItem({ row, on, nested, lifted, target, onPick, onFold, onMenu }: Props) {
  const { system } = useTheme();
  const { label, depth, hasBelow, open } = row;
  return (
    <li
      data-label-drop={label.id}
      style={{ paddingInlineStart: labelIndent(depth) }}
      className={cn(
        "flex items-center gap-0.5 rounded-[var(--radius-sm)]",
        lifted && "opacity-60",
        target && "ring-2 ring-accent-text",
      )}
    >
      {hasBelow ? (
        <button
          type="button"
          data-label-nodrag
          data-help="people-labels"
          aria-expanded={open}
          aria-label={`Labels under ${label.name}`}
          onClick={() => onFold(!open)}
          className="grid min-h-[var(--tap-min,24px)] w-6 shrink-0 place-items-center text-xs text-ink4 hover:text-ink"
        >
          <span
            aria-hidden
            className="inline-block transition-transform duration-200 motion-reduce:transition-none"
            style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }}
          >
            {system === "terminal" ? ">" : "▸"}
          </span>
        </button>
      ) : (
        nested && <span aria-hidden className="w-6 shrink-0" />
      )}
      <button
        type="button"
        data-label-main
        aria-current={on ? "true" : undefined}
        title={label.name}
        onClick={onPick}
        className={cn(
          "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-[var(--radius-sm)] py-1.5 text-left text-sm",
          nested ? "px-1" : "px-2",
          on ? "bg-accent-soft text-ink" : "text-ink2 hover:bg-surface",
        )}
      >
        <span className="min-w-0 truncate">{label.short}</span>
        <span className="shrink-0 text-xs text-ink3">{label.people}</span>
      </button>
      <Button
        variant="tertiary"
        size="xs"
        data-label-nodrag
        data-label-more
        data-help="people-labels"
        aria-haspopup="menu"
        aria-label={`Label options for ${label.name}`}
        className="shrink-0"
        onClick={onMenu}
      >
        ⋯
      </Button>
    </li>
  );
}
