// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The project-status badge (spec §4.1 / DESIGN_TOKENS.md §7): a mark whose shape says which status it is,
// and its name. The shape carries the meaning, so nothing rests on telling two hues apart, and it is the
// same shape in every look. The colour comes from the semantic --st-* tokens. STATUS_LABEL is the single
// source for the human strings (CommandPalette imports it too).

import type { ReactNode } from "react";
import type { StatusKey } from "../../theme";
import type { ProjectStatus } from "../../lib/types";
import { cn } from "./cn";
import { say } from "../../kit/lib/words";

const STATUS_KEY: Record<ProjectStatus, StatusKey> = {
  due_soon: "due",
  blocked: "blocked",
  quick_win: "quick",
  take_a_look: "look",
  on_track: "track",
};

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  due_soon: say("Due soon"),
  blocked: say("Blocked"),
  quick_win: say("Quick win"),
  take_a_look: say("Take a look"),
  on_track: say("On track"),
};

const OPEN = { fill: "none", stroke: "currentColor", strokeWidth: 2 } as const;
const SHAPE: Record<ProjectStatus, ReactNode> = {
  due_soon: <circle cx="8" cy="8" r="7" fill="currentColor" />,
  quick_win: <path d="M8 1 15 8 8 15 1 8Z" fill="currentColor" />,
  blocked: <path d="M2 2h12v12H2zM3 13 13 3" {...OPEN} />,
  take_a_look: (
    <>
      <circle cx="8" cy="8" r="6" {...OPEN} />
      <circle cx="8" cy="8" r="2" fill="currentColor" />
    </>
  ),
  on_track: <circle cx="8" cy="8" r="6" {...OPEN} />,
};

/** The shape on its own, in its status's colour unless `plain`, which takes the text's (on the card of
 *  the project that needs you, whose ground is a colour already). Decorative: the name is beside it. */
export function StatusMark({
  status,
  plain = false,
  className,
}: {
  status: ProjectStatus;
  plain?: boolean;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={cn("shrink-0", className ?? "h-3 w-3")}
      style={plain ? undefined : { color: `var(--st-${STATUS_KEY[status]})` }}
    >
      {SHAPE[status]}
    </svg>
  );
}

export interface StatusBadgeProps {
  status: ProjectStatus;
  /** Override the label, when a caller has more context than the status name alone. */
  label?: string;
  className?: string;
}

export function StatusBadge({ status, label, className }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "pm-badge inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-ink3",
        className,
      )}
    >
      <StatusMark status={status} />
      {label ?? STATUS_LABEL[status]}
    </span>
  );
}
