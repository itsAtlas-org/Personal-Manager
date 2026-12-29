// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sidebar navigation item (DESIGN_TOKENS.md §7). How the active one is marked is the look's own, and is
// in looks.css (`.pm-nav[aria-current]`): a tab of the page in Daybook, an underline in Front Page, a
// strip in Strip Bay. The fill here is what a look without a rule of its own gets.

import type { ReactNode } from "react";
import { cn } from "./cn";

export interface NavItemProps {
  active?: boolean;
  onClick?: () => void;
  children: ReactNode;
  /** Optional leading slot — e.g. a tab icon. Inherits the item's text colour (active/inactive). */
  leading?: ReactNode;
  trailing?: ReactNode;
  helpId?: string;
  className?: string;
}

export function NavItem({
  active,
  onClick,
  children,
  leading,
  trailing,
  helpId,
  className,
}: NavItemProps) {
  return (
    <button
      type="button"
      data-help={helpId}
      aria-current={active ? "page" : undefined}
      // Settings, opened on one of its pages, begins with the keyboard on that page and not on the first.
      data-autofocus={active || undefined}
      onClick={onClick}
      className={cn(
        "pm-nav relative flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-3 py-1.5 text-left text-sm transition",
        active ? "bg-surface text-ink" : "text-ink3 hover:bg-surface hover:text-ink2",
        className,
      )}
    >
      {leading != null && <span className="shrink-0">{leading}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing != null && <span className="shrink-0">{trailing}</span>}
    </button>
  );
}
