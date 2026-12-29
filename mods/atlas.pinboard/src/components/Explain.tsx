// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "?" beside something that wants a few sentences: PM's own (src/components/ui/Explain.tsx), which
// the kit doesn't carry yet. A button and a popover: it opens on a press or a key and stays while read.

import type { ReactNode } from "react";
import { Popover } from "../../../../src/kit";

export function Explain({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Popover
      escapeClipping
      ariaLabel={title}
      rootClassName="inline-flex"
      panelClassName="w-80 max-w-[calc(100vw-1rem)]"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          aria-label={title}
          aria-expanded={open}
          title={title}
          onClick={(e) => {
            // WebKit doesn't focus a button it is clicked on, and Escape gives focus back to it.
            e.currentTarget.focus();
            toggle();
          }}
          className="inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] shrink-0 items-center justify-center"
        >
          <span
            aria-hidden
            className={`inline-flex h-[1.125rem] w-[1.125rem] items-center justify-center rounded-full border text-[0.6875rem] font-semibold leading-none ${
              open ? "border-ink bg-ink text-bg" : "border-ink4 text-ink3"
            }`}
          >
            ?
          </span>
        </button>
      )}
    >
      <div className="max-h-[min(24rem,60vh)] overflow-y-auto px-3 py-2.5">
        <p className="font-head text-sm font-semibold text-ink">{title}</p>
        <div className="mt-1.5 space-y-2 text-sm leading-relaxed text-ink2">{children}</div>
      </div>
    </Popover>
  );
}
