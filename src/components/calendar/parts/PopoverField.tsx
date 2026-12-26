// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One labelled line of the event details pop-up. Moved out of CalendarEventPopover (unchanged) so
// its Project line, which has a file of its own, is laid out the same.

import type { ReactNode } from "react";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-20 shrink-0 font-mono uppercase tracking-wide text-ink4">{label}</span>
      <div className="min-w-0 flex-1 text-ink2">{children}</div>
    </div>
  );
}
