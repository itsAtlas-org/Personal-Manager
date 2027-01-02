// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar's top bar: the same five things in the same places in every view (Bobby: "text and
// function differs but design the same across the whole calendar tab, make it nice and clean").
//
// LEFT: ‹ Today › first, where the eye starts, then the period shown, which opens the month picker.
// The Agenda's Runway always runs from today, so there is nothing to page or pick there: "From today"
// stands in their place, in the label's own type.
//
// RIGHT, in this order in every view: the view switcher, Options ▾, the add button and its ▾, then Pop
// out (main window) or Calendars n/m (the pop-out, which has no sidebar to hold the list), then Refresh
// in the corner. What differs between views is inside: Options lists what that view can change
// (`CalendarOptions`), and the add button makes an event or, in the Agenda, a task, with the rest
// behind its arrow (`CalendarAddButton`). A new control for one view goes in one of those two, not on
// the bar. Refresh always takes the last corner because that is where a hand goes for it (Bobby: "i
// instinctively click top right for refresh").
//
// LAYOUT: a grid, not one wrapping row, because a wrapping row cannot promise the corner. Refresh
// has its own cell at the first row's right end; the controls group is the part that wraps. Wide
// (56rem inside the header's padding, in every view) that group is the middle column, in line with the
// nav and the date label; narrower (the pop-out's 480 px minimum, a narrow main window) it drops to a
// full-width second row, right-aligned, and wraps there, while Refresh stays beside the nav on the
// first row. DOM order stays nav, controls, Refresh, so Tab ends on Refresh in either layout.
//
// 56rem is measured, not guessed: the widest bar, a week of another year with the dates in full,
// needed 55.3rem at Standard density, so it fits on one line from the moment it is put on one.
// Wider faces need more, and Comfortable's taller targets sometimes do;
// there the group wraps in its own column, which is why the cells sit at the top, not the middle: a
// second line under the controls must not push Refresh down.
//
// ONE HEIGHT: every control in the row is the height of a SegmentedControl (Button's "bar" size, and
// SplitButton's), so they line up at every Text size and Density, even an icon-only one (Pop out,
// Refresh). Button.test.tsx pins the arithmetic. The date label and "From today" are a text-sm
// heading, not a text-xs control, but carry the same height floor, so the bar is as tall with either.
//
// Refresh is an icon (circular arrows) at every Depth. When it last synced is the one fact that
// tells you whether pressing it is worth it, so it is in the tooltip (hover and keyboard focus) and
// in a hidden description a screen reader reads, never in the button's name: see `calendarRefresh`.

import { useId, type ReactNode } from "react";
import type { CalendarViewMode } from "../../lib/calendarPrefs";
import { pageKeyHint, todayKeyHint } from "../../lib/calendarNavKey";
import { useCharacterShortcuts } from "../../lib/keyboardPrefs";
import { refreshDescription, refreshTip } from "../../lib/calendarRefresh";
import {
  Button,
  PopOutIcon,
  RefreshIcon,
  SegmentedControl,
  Tooltip,
  VisuallyHidden,
  type SegOption,
} from "../ui";
import { CalendarAddButton, type CalendarAddProps } from "./CalendarAddButton";
import { CalendarOptions, type CalendarOptionsProps } from "./CalendarOptions";
import { MiniCalendarPopover } from "./MiniCalendarPopover";
import { say, sayAs, sayCount } from "../../kit/lib/words";

interface Props {
  view: CalendarViewMode;
  availableViews: readonly CalendarViewMode[];
  onViewChange: (v: CalendarViewMode) => void;
  /** The current period label (e.g. "July 2026") shown after the nav arrows. */
  label: string;
  /** The anchor day, for the mini-calendar picker. */
  cursor: Date;
  onPickDate: (d: Date) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onRefresh: () => void;
  syncing: boolean;
  lastSync: string | null;
  /** What Options can change; which of it shows is the view's (`CalendarOptions`). */
  options: Omit<CalendarOptionsProps, "view" | "cursor">;
  /** What the add button can make, and how. */
  add: CalendarAddProps;
  /** Open the Calendar in a window of its own (#1039), or bring that window forward. Absent in the
   *  pop-out itself. */
  onPopOut?: () => void;
  /** The pop-out's "Calendars n/m" button, where Pop out sits in the main window, whose sidebar is the
   *  one home of that list. */
  roster?: ReactNode;
  /** The changes that aren't sent yet (#1723), when there are any. */
  waiting?: ReactNode;
}

const VIEW_LABEL: Record<CalendarViewMode, string> = {
  month: say("Month"),
  week: say("Week"),
  day: say("Day"),
  year: say("Year"),
  agenda: say("Agenda"),
};

export function CalendarHeader({
  view,
  availableViews,
  onViewChange,
  label,
  cursor,
  onPickDate,
  onPrev,
  onNext,
  onToday,
  onRefresh,
  syncing,
  lastSync,
  options,
  add,
  onPopOut,
  roster,
  waiting,
}: Props) {
  // The Refresh button's description, always mounted (a tooltip exists only while shown, so an
  // aria-describedby at it would dangle).
  const syncedId = useId();
  const now = new Date();

  const viewOptions: SegOption<CalendarViewMode>[] = availableViews.map((v) => ({
    value: v,
    label: VIEW_LABEL[v],
  }));
  const agenda = view === "agenda";
  const runway = agenda && options.agendaMode === "runway";
  // ↑ and ↓ page too where the periods run down the screen (see `calendarNavKey`).
  const vertical = view === "month" || view === "year";
  // The letters are named only while Settings → Accessibility → Keyboard has them on.
  const characterKeys = useCharacterShortcuts();
  const prevKeys = pageKeyHint("prev", vertical);
  const nextKeys = pageKeyHint("next", vertical);
  // In the day grids ← and → go as far as Options says, a day unless changed, while ‹ and › page all
  // that's on screen: there the buttons say how far they go, and name no key.
  const page = view === "week" ? 7 : view === "day" ? options.dayCount : 0;
  const pageWords = page === 1 ? say("a day") : sayCount(page, "{n} day", "{n} days");
  const todayKeys = todayKeyHint(characterKeys);

  return (
    // `relative z-30`: the container makes this its own stacking context, so without a level of its own
    // the add button's "why not" box (hanging below the bar) would be drawn under the hours' columns.
    <header
      className="pm-cal-bar @container relative z-30 border-b border-rule px-4 py-2"
      data-help="calendar-header"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-2 @4xl:grid-cols-[auto_minmax(0,1fr)_auto]">
        <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          {runway ? (
            <span className="pm-cal-period flex min-h-[calc(max(var(--tap-min,24px),1.5rem)_+_0.25rem_+_2px)] items-center px-1 font-head text-sm text-ink">
              {say("From today")}
            </span>
          ) : (
            <>
              <div className="flex items-center gap-1">
                {/* Each says its keys, in the repo's "label · key" form (and aria-keyshortcuts, which a
                screen reader announces): the keys are the only way to them otherwise. */}
                <Tooltip
                  label={
                    page > 0
                      ? say("Back {pageWords}", { pageWords })
                      : say("Previous · {glyphs}", { glyphs: prevKeys.glyphs })
                  }
                >
                  <Button
                    variant="tertiary"
                    size="bar"
                    onClick={onPrev}
                    aria-label={say("Previous")}
                    aria-keyshortcuts={page > 0 ? undefined : prevKeys.shortcuts}
                  >
                    ‹
                  </Button>
                </Tooltip>
                <Tooltip label={todayKeys.tip}>
                  <Button
                    variant="tertiary"
                    size="bar"
                    onClick={onToday}
                    className="pm-cal-today"
                    aria-keyshortcuts={todayKeys.shortcuts}
                  >
                    {say("Today")}
                  </Button>
                </Tooltip>
                <Tooltip
                  label={
                    page > 0
                      ? say("Forward {pageWords}", { pageWords })
                      : say("Next · {glyphs}", { glyphs: nextKeys.glyphs })
                  }
                >
                  <Button
                    variant="tertiary"
                    size="bar"
                    onClick={onNext}
                    aria-label={sayAs("the one after", "Next")}
                    aria-keyshortcuts={page > 0 ? undefined : nextKeys.shortcuts}
                  >
                    ›
                  </Button>
                </Tooltip>
              </div>

              <MiniCalendarPopover label={label} cursor={cursor} onPick={onPickDate} />
            </>
          )}
        </div>

        <div className="col-span-2 row-start-2 flex flex-wrap items-center justify-end gap-x-2.5 gap-y-2 @4xl:col-span-1 @4xl:col-start-2 @4xl:row-start-1">
          {viewOptions.length > 1 && (
            <SegmentedControl
              ariaLabel={say("Calendar view")}
              options={viewOptions}
              value={view}
              onChange={onViewChange}
            />
          )}
          {waiting}
          <CalendarOptions {...options} view={view} cursor={cursor} />
          <CalendarAddButton {...add} agenda={agenda} />
          {/* The main window lists every calendar in its sidebar and gets no button for them here (one
            control, one home per window). The pop-out has no sidebar, so its home is `roster`: a
            stated deviation from Google's sidebar. */}
          {onPopOut && (
            <Tooltip
              label={say("Pop out · keep the calendar in a window of its own")}
              placement="below"
            >
              <Button
                variant="tertiary"
                size="bar"
                onClick={onPopOut}
                aria-label={say("Pop out")}
                data-help="calendar-popout"
              >
                <PopOutIcon />
              </Button>
            </Tooltip>
          )}
          {roster}
        </div>

        {/* Refresh, in the corner: its own grid cell, pinned to the first row's right end, so no
          amount of wrapping in the controls beside it can move it (the controls group is the one
          that drops to a second row when the header is narrow). Its name is constant ("Refresh":
          copy that says "press Refresh" still names a real control, and speech users say it); when
          it last synced is a description, not part of the name. Syncing is aria-busy and
          aria-disabled with clicks ignored, NOT `disabled`: a focused button that turns disabled
          drops keyboard focus. */}
        <div className="col-start-2 row-start-1 flex items-center @4xl:col-start-3">
          <Tooltip label={refreshTip(lastSync, syncing, now)} placement="below">
            <Button
              variant="tertiary"
              size="bar"
              aria-label={say("Refresh")}
              aria-describedby={syncedId}
              aria-busy={syncing || undefined}
              aria-disabled={syncing || undefined}
              className="aria-busy:cursor-progress"
              onClick={() => {
                if (!syncing) onRefresh();
              }}
            >
              <RefreshIcon spinning={syncing} />
            </Button>
          </Tooltip>
          <VisuallyHidden id={syncedId}>
            {refreshDescription(lastSync, syncing, now)}
          </VisuallyHidden>
        </div>
      </div>
    </header>
  );
}
