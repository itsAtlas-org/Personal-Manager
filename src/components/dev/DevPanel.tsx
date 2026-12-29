// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The shared shell for every Developer-mode surface (issue #78): a heading and its body under a rule.
// Cross-cutting diagnostics live in DevView; in-context ones (PR 2) wrap their body in this same
// shell behind `useDevMode()`. Read-only: a DevPanel only displays state.

import type { ReactNode } from "react";
import { Card, SectionLabel } from "../ui";

export interface DevPanelProps {
  title: string;
  subtitle?: string;
  /** An `<Explain>` beside the title, for what needs more than the subtitle's one line. */
  explain?: ReactNode;
  /** Optional right-aligned controls (e.g. a refresh button or a table picker). */
  actions?: ReactNode;
  helpId?: string;
  children: ReactNode;
  className?: string;
}

export function DevPanel({
  title,
  subtitle,
  explain,
  actions,
  helpId,
  children,
  className,
}: DevPanelProps) {
  return (
    <Card variant="rule" className={className}>
      <div className="flex items-start justify-between gap-3" data-help={helpId}>
        <div className="min-w-0">
          <SectionLabel as="h3" explain={explain}>
            {title}
          </SectionLabel>
          {subtitle && <p className="mt-0.5 text-xs text-ink3">{subtitle}</p>}
        </div>
        {actions && <div className="shrink-0">{actions}</div>}
      </div>
      <div className="mt-2">{children}</div>
    </Card>
  );
}
