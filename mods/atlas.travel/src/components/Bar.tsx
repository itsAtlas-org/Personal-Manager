// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A bar that fills up towards a goal. What it says is written beside it.

import { cn } from "../../../../src/kit";

export function Bar({
  share,
  over = false,
  label,
  className,
}: {
  /** From 0 to 1. */
  share: number;
  /** It went over its end, such as a budget that is spent. */
  over?: boolean;
  /** What it measures, where no heading says so. */
  label?: string;
  className?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      role={label === undefined ? undefined : "progressbar"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      aria-valuenow={label === undefined ? undefined : percent}
      aria-valuemin={label === undefined ? undefined : 0}
      aria-valuemax={label === undefined ? undefined : 100}
      className={cn("h-1.5 overflow-hidden rounded-full bg-rule", className)}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-300",
          over ? "bg-st-due" : "bg-accent",
        )}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
