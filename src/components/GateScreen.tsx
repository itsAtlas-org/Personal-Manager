// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page of a gate in front of the app (lock, unlock, join, curtain, open error): one calm column in
// the middle. It scrolls when the column is taller than the window, and then starts at the top, so a
// long recovery screen never loses its heading above the fold.

import type { ReactNode } from "react";

export function GateScreen({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="pm-page h-full overflow-y-auto">
      <div className="flex min-h-full flex-col items-center justify-center gap-4 px-6 py-8 text-center">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-border text-ink2">
          {icon}
        </div>
        {children}
      </div>
    </div>
  );
}
