// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "?" beside a setting or a heading: what it is, how it works and why, one press away. PM used to
// print all of that under every control, and nobody read it because there was so much of it. So a page
// shows what you can do, and this holds the rest.
//
// It is a button and a popover, not a tooltip: it opens on a press or a key, stays while it is read, can
// be selected and copied, and can hold a link. `SectionInfo` is the same idea for something long enough to
// want the page's width (a list of steps, a table).
//
// What must NOT go in here, as in SectionInfo: a live status, why a control is dead, and a warning that
// something can't be undone. Someone who never presses "?" still has to meet those.

import type { ReactNode } from "react";
import { cn } from "./cn";
import { Popover } from "./Popover";

export interface ExplainProps {
  /** The question it answers, as someone would ask it ("What is a vault?"). The button's name, and the
   *  heading of what opens. */
  title: string;
  /** Short paragraphs. Plain strings and `<p>`s are both fine. */
  children: ReactNode;
  /** Registry id for help mode, as `data-help` elsewhere. */
  helpId?: string;
  align?: "left" | "right";
}

export function Explain({ title, children, helpId, align = "left" }: ExplainProps) {
  return (
    <Popover
      align={align}
      escapeClipping
      // In a dialog (Settings is one) it opens inside, where the Tab key and a screen reader can reach it.
      withinDialog
      ariaLabel={title}
      rootClassName="inline-flex"
      panelClassName="w-80 max-w-[calc(100vw-1rem)]"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          aria-label={title}
          aria-expanded={open}
          title={title}
          data-help={helpId}
          onClick={(e) => {
            // WebKit doesn't focus a button it is clicked on, and Escape gives focus back to it.
            e.currentTarget.focus();
            toggle();
          }}
          className="group/explain inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] shrink-0 items-center justify-center"
        >
          <span
            aria-hidden
            className={cn(
              "inline-flex h-[1.125rem] w-[1.125rem] items-center justify-center rounded-full border text-[0.6875rem] font-semibold leading-none transition-colors",
              open
                ? "border-ink bg-ink text-bg"
                : "border-ink4 text-ink3 group-hover/explain:border-ink group-hover/explain:text-ink",
            )}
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
