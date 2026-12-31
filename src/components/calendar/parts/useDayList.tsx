// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A month grid's "+N more": the button, and the list it opens (`DayListPanel`), for Month as
// a grid and as text. A cell that draws the button marks itself `data-month-cell`, which the list sits over.

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import type { CalendarEvent } from "../../../lib/types";
import { cn } from "../../ui";
import { DayListPanel } from "./DayListPanel";
import { dayKey } from "../../../lib/calendar-layout";
import { dayList, longDay } from "./useMonthGrid";
import { say } from "../../../kit/lib/words";

/** "+N more" as a day's button says it. The word goes where the cell (a `@container`) is too narrow
 *  for the line: 3.25rem holds "+NN more" in the mono (8 characters of 0.6 × 0.625rem, and `pl-1`). */
export const moreWords = (hidden: number) => (
  <>
    {`+${hidden}`}
    <span className="hidden @min-[3.25rem]:inline"> {say("more")}</span>
  </>
);

type PanelProps = Omit<
  ComponentProps<typeof DayListPanel>,
  "day" | "cell" | "events" | "onClose" | "onDismiss"
>;

export function useDayList(events: CalendarEvent[]) {
  // The day whose list is open: its cell, which the panel sits over, and the button it was opened
  // from, which takes focus back. Its events are gathered only while it is open.
  const [open, setOpen] = useState<{ day: Date; cell: HTMLElement; button: HTMLElement } | null>(
    null,
  );
  const openEvents = useMemo(() => (open ? dayList(events, open.day) : null), [open, events]);
  const close = useCallback(() => setOpen(null), []);
  const dismiss = useCallback(() => {
    // The button goes when the day no longer overflows; then the day's first event takes focus.
    const back = open?.button.isConnected
      ? open.button
      : open?.cell.querySelector<HTMLElement>('[tabindex="0"]');
    back?.focus();
    setOpen(null);
  }, [open]);
  // A day with nothing left has no list.
  useEffect(() => {
    if (openEvents?.length === 0) setOpen(null);
  }, [openEvents]);

  /** `noCreate` marks a grid a press can start a new event on, which this button must not. */
  const moreButton = (
    day: Date,
    hidden: number,
    label: ReactNode,
    className: string,
    noCreate?: string,
  ) => (
    <button
      type="button"
      // Its line is set, not inherited: the rows make room for exactly it (`monthRoom`).
      className={cn(
        "shrink-0 whitespace-nowrap leading-[0.875rem] text-ink3 hover:underline focus-visible:-outline-offset-2",
        className,
      )}
      aria-label={say("{hidden} more on {day}", { hidden, day: longDay(day) })}
      aria-haspopup="dialog"
      data-no-create={noCreate}
      onClick={(e) => {
        const button = e.currentTarget;
        const cell = button.closest<HTMLElement>("[data-month-cell]");
        if (cell) setOpen({ day, cell, button });
      }}
    >
      {label}
    </button>
  );

  const panel = (props: PanelProps) =>
    open && openEvents && openEvents.length > 0 ? (
      <DayListPanel
        {...props}
        key={dayKey(open.day)}
        day={open.day}
        cell={open.cell}
        events={openEvents}
        onClose={close}
        onDismiss={dismiss}
      />
    ) : null;

  return { openDay: open?.day ?? null, close, moreButton, panel };
}
