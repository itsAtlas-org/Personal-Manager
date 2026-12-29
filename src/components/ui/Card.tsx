// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { HTMLAttributes } from "react";
import { cn } from "./cn";

// A raised surface. What it is made of is the look's own (`.pm-card`, looks.css): a soft panel in Daybook,
// a paper strip in Strip Bay, a pane of glass in Skylight, only a rule above it in Front Page and Plain.
// `variant="rule"` is that rule in every look.
export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "card" | "rule";
}

export function Card({ variant = "card", className, children, ...rest }: CardProps) {
  return (
    <div
      className={cn(
        variant === "card"
          ? "pm-card rounded-[var(--radius)] border border-border bg-surface"
          : "border-t border-border pt-3",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
