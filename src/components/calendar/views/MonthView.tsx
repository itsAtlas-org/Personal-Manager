// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Month view: a continuously vertically-scrolling stream of Monday-first week rows spanning ten
// years each side of an anchor month, with CSS scroll-snap to each WEEK (never a whole month). Only
// the rows near the viewport are drawn (each absolutely placed in a scroller of the full height, see
// `streamWindow`), so the stream can be that long without a fling reaching its end. The drawn rows
// aren't the snap points: an empty marker per week of the whole stream is (`SnapMarkers`), because a
// list of snap points that changes whenever the drawn rows move makes WebKit carry the scroll to the
// same place in the new list, and that scroll moves the rows again, to the end of the stream. Days
// stay full-emphasis; the month name shows inline at each month's first day and alternating months
// carry a faint tint so boundaries read at a glance. Scrolling reports the month filling the view up
// via onFocusDate so the header label tracks it; the nav arrows, Today and the mini-calendar scroll
// here in turn. The per-week chips + multi-day band overlay reuse buildWeekRows, so they match the
// single-month grid.
// Given an `interaction` (the calendar's Month, C16c), it draws what a drag needs: data attributes the
// drag measures (the stream's weeks, each chip's and band's event), what a press must never create
// on, the ghost over the days it would land on, and the pending look; and it stops snapping to weeks
// while a drag scrolls it. The drag itself is the calendar's (`useCalendarGesture`).
// A day's "+N more" is a button that lists everything on it (`parts/DayListPanel`).
// With `text` it is the table of text's Month: the same stream, set in the mono face and flat, with none
// of the classes the looks dress the grid by.

import { sayCommas } from "../../../kit/lib/words";
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type UIEvent,
} from "react";
import type { CalendarEvent } from "../../../lib/types";
import { drawnSource, drawnTitle } from "../../../lib/ownEvents";
import {
  addDays,
  clampSpanToRange,
  dayDiff,
  dayKey,
  DRAFT_EVENT_CLASS,
  DRAG_ORIGIN_CLASS,
  draftNote,
  eventDaySpan,
  isDraftEvent,
  isEventPast,
  PAST_EVENT_CLASS,
  PENDING_EVENT_CLASS,
  spokenName,
  startOfDay,
} from "../../../lib/calendar-layout";
import { formatClockIso, localFormat } from "../../../lib/format";
import type { DayTint, TintOf } from "../../../lib/moodDays";
import {
  coverSlices,
  focusRow,
  glideOrJump,
  nextSlice,
  ROW_LAYER,
  rowAtTop,
  sliceRows,
  STREAM_OVERSCAN,
  type RowSlice,
} from "../../../lib/streamWindow";
import { useDepth } from "../../../theme";
import { eventColour, eventFill, eventHover, inkOn } from "../../../theme/eventPalette";
import { cn } from "../../ui";
import { declinedName, isDeclined } from "../../../lib/calendarEdit/rsvp";
import { DragGhost, type GhostView } from "../parts/DragGhost";
import { EventChip } from "../parts/EventChip";
import { SnapMarkers } from "../parts/SnapMarkers";
import { SourceDot } from "../parts/SourceDot";
import { useProgrammaticScroll } from "../parts/useProgrammaticScroll";
import { chipsShown, weekRowBuilder, weekStartMonday, weekdayLabels } from "../parts/useMonthGrid";
import { moreWords, useDayList } from "../parts/useDayList";
import {
  chipsThatFit,
  dotsThatFit,
  lanesThatFit,
  leastRowH,
  monthHeights,
  rootRem,
} from "../parts/monthRoom";

const monthShort = localFormat({ month: "short" });

interface Props {
  /** The anchor day; its month is what the view scrolls to when it changes from outside. */
  cursor: Date;
  /** Already filtered to visible (non-hidden) calendars. */
  events: CalendarEvent[];
  colorOf: (calendarId: string) => string;
  /** The source's shape slot, for the colour-blind axis's redundant dot shapes. Optional — the dots
   *  fall back to plain circles without it (and whenever the axis is off). */
  shapeOf?: (calendarId: string) => number | undefined;
  /** Reports the month filling the view as the user scrolls, so the header label can track it. */
  onFocusDate: (d: Date) => void;
  /** The ticking "now" (device-local) so past chips/bands grey back. Defaults to the render clock. */
  now?: Date;
  /** Open an event's detail popup, anchored at the chip/band's on-screen rect. */
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
  /** Events can be dragged here (the calendar's Month, C16c). Absent, the DOM is as it always was. */
  interaction?: MonthInteraction;
  /** Open a day in the Day view, from the date on its "+N more" list. */
  onSelectDay?: (d: Date) => void;
  /** The wash behind a day's number for its mood, when Options has that on. */
  tintOf?: TintOf;
  /** Drawn as text (Options, Show as). */
  text?: boolean;
}

/** What a dragging calendar tells Month (C16c). Month has no edges to draw: an event moves by whole
 *  days, keeping its times. */
export interface MonthInteraction {
  /** The event being dragged: dimmed where it is (the weeks don't re-pack mid-drag). */
  originId: string | null;
  /** Where it would go, or the new event a drag across days would make. */
  ghost: GhostView | null;
  /** Moves being asked about or saved, drawn where they were dropped. */
  pendingIds: ReadonlySet<string>;
  /** A drag is under way: the weeks stop snapping, so its scrolling isn't pulled back. */
  live: boolean;
}

/** A band's look on a dragging Month (a chip's is `EventChip`'s): dimmed while dragged, dashed
 *  while its move is asked about or saved, else greyed once past. One look, so one opacity utility. */
function lookOf(
  ev: CalendarEvent,
  interaction: MonthInteraction | undefined,
  past: boolean,
): string | false {
  if (interaction?.originId === ev.id) return DRAG_ORIGIN_CLASS;
  if (interaction?.pendingIds.has(ev.id)) return PENDING_EVENT_CLASS;
  return past && PAST_EVENT_CLASS;
}

// The stream's extent each side of the anchor month: ten years, ~1,045 week rows. It was ±20 months
// (#358) because the event mirror then ended there; PM keeps every event now (#1047), so a bound only
// has to be too far to reach by scrolling. A jump past it (search reveal, the mini-calendar) re-anchors.
const PAST_MONTHS = 120;
const FUTURE_MONTHS = 120;
const VISIBLE_WEEKS = 6; // weeks that fill the pane (a full month) → sets the week-row height
/** Weeks drawn each side of the view in the tab's first frame. */
const FIRST_OVERSCAN = 1;
const MS_PER_WEEK = 7 * 86_400_000;
// A PM-driven scroll farther than a quarter ahead jumps rather than glides (a held ↓ outruns a glide).
const MAX_GLIDE_WEEKS = 13;

/** Every face the grid sets its words in, for the table of text. */
const TEXT_FACE = {
  "--head": "var(--mono)",
  "--num": "var(--mono)",
} as CSSProperties;

const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;
const firstOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
/** A row's representative month = its Thursday (ISO), so a boundary week picks the majority side.
 *  Read from the row's index, not a drawn row: most rows aren't drawn. */
const rowMonthKey = (gridStart: Date, row: number) =>
  monthKey(
    new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + row * 7 + 3),
  );
const sliceOfWeeks = (slice: RowSlice): number[] =>
  Array.from({ length: slice.last - slice.first }, (_, i) => slice.first + i);
/** The stream around an anchor month: its first Monday and its week count. */
function streamBounds(anchor: Date): { gridStart: Date; rows: number } {
  const start = weekStartMonday(new Date(anchor.getFullYear(), anchor.getMonth() - PAST_MONTHS, 1));
  const endExclusive = startOfDay(
    new Date(anchor.getFullYear(), anchor.getMonth() + FUTURE_MONTHS + 1, 1),
  );
  return {
    gridStart: start,
    rows: Math.round((endExclusive.getTime() - start.getTime()) / MS_PER_WEEK),
  };
}
/** A day's wash, over what the look fills the cell with, and as high as the line of its number. */
const washOver = (mood: DayTint, high: number): CSSProperties => ({
  backgroundImage: `linear-gradient(${mood.background}, ${mood.background})`,
  backgroundSize: `100% ${high}px`,
  backgroundRepeat: "no-repeat",
});
/** The row whose week holds the first of `d`'s month, clamped to a stream of `rows`. */
function monthRow(gridStart: Date, rows: number, d: Date): number {
  const target = weekStartMonday(firstOfMonth(d));
  const idx = Math.round((target.getTime() - gridStart.getTime()) / MS_PER_WEEK);
  return Math.max(0, Math.min(rows - 1, idx));
}

export function MonthView({
  cursor,
  events,
  colorOf,
  shapeOf,
  onFocusDate,
  now,
  onEventClick,
  interaction,
  onSelectDay,
  tintOf,
  text = false,
}: Props) {
  const look = (names: string) => !text && names;
  const { minimal, showMeta, showPower } = useDepth();
  const nowDate = now ?? new Date();
  // What a press on the grid must never create on: the day number, the month's name, the counts.
  const noCreate = interaction ? "" : undefined;
  const ghost = interaction?.ghost ?? null;
  const ghostSpan = useMemo(() => (ghost ? eventDaySpan(ghost.event) : null), [ghost]);

  // The stream is anchored on a month and rebuilt only when the cursor jumps outside it.
  const [anchor, setAnchor] = useState(() => firstOfMonth(cursor));
  const { gridStart, rows } = useMemo(() => streamBounds(anchor), [anchor]);
  // The rows drawn. Seeded from the cursor's own row (the pane isn't measured yet, so a row is one
  // unit tall here), and moved as the view scrolls or PM scrolls it.
  const [slice, setSlice] = useState<RowSlice>(() => {
    const b = streamBounds(anchor);
    return sliceRows(monthRow(b.gridStart, b.rows, cursor), VISIBLE_WEEKS + 1, 1, b.rows);
  });
  // The week-row height, and the root font size it was measured at (Text size), which every part of
  // a row is drawn in.
  const [weekH, setWeekH] = useState(0);
  const [rem, setRem] = useState(16);
  // The pane's width, for how many dots a day has room for. 0 until measured.
  const [paneW, setPaneW] = useState(0);
  const heights = monthHeights(rem);
  // (Nothing measured yet: all three lanes.)
  const lanes = weekH > 0 ? lanesThatFit(weekH, rem) : undefined;
  // Lanes are packed over the whole stream; only the drawn rows are built, so a keystroke in quick create's draft doesn't rebuild a decade.
  const weekAt = useMemo(
    () => weekRowBuilder(gridStart, rows, events, undefined, lanes),
    [gridStart, rows, events, lanes],
  );
  // Each drawn week with what it was drawn from; those scrolled away are forgotten.
  const drawnWeeks = useRef(new Map<number, { from: unknown[]; week: ReactNode }>());
  useEffect(() => {
    for (const row of drawnWeeks.current.keys()) {
      if (row < slice.first || row >= slice.last) drawnWeeks.current.delete(row);
    }
  }, [slice]);
  const labels = useMemo(() => weekdayLabels(), []);

  // A day's "+N more" and the list it opens.
  const { openDay, close: closeList, moreButton, panel: listPanel } = useDayList(events);

  const scrollRef = useRef<HTMLDivElement>(null);
  // The month the scroll last reported / was last driven to — the guard that breaks the feedback loop
  // between "scroll updates the cursor" and "a cursor change scrolls the view".
  const focusKeyRef = useRef(monthKey(cursor));
  const { programmaticRef, scrollTo } = useProgrammaticScroll(() => settleAfterCut());
  const rafRef = useRef(0);
  // PM was scrolling when an event of the frame asked for came in: see `onScroll`.
  const ownScrollRef = useRef(false);
  const didInitRef = useRef(false);
  // The first frame draws the month and little more; the weeks around it, five times as many, come
  // right after, when they no longer hold the tab's opening up.
  const openedRef = useRef(false);
  const prevAnchorRef = useRef(anchor);
  // The week the user means to have at the top (a row, fractional while half-scrolled), kept when the
  // rows change height; and the offset PM's own write landed on, so its scroll event, which may have
  // landed short of the week (the engine clamps), isn't taken for the user moving it. As the day
  // grids' `topHourRef`.
  const topRowRef = useRef(0);
  const ownTopRef = useRef<number | null>(null);

  const weekIndexOfMonth = useCallback(
    (d: Date) => monthRow(gridStart, rows, d),
    [gridStart, rows],
  );

  const inWindow = useCallback(
    (d: Date) => {
      const f = firstOfMonth(d).getTime();
      const last = addDays(gridStart, rows * 7 - 1).getTime();
      return f >= gridStart.getTime() && f <= last;
    },
    [gridStart, rows],
  );

  const scrollToIndex = useCallback(
    (idx: number, smooth: boolean) => {
      const el = scrollRef.current;
      if (!el || weekH === 0) return;
      // Draw the target's rows before scrolling to them, so a search reveal finds its piece, and a
      // glide keeps what it starts from until the scroll events trim it (a jump drops it at once).
      const lead = openedRef.current ? STREAM_OVERSCAN : FIRST_OVERSCAN;
      const target = sliceRows(idx * weekH, el.clientHeight, weekH, rows, lead);
      setSlice((cur) => (smooth ? coverSlices(cur, target) : target));
      topRowRef.current = idx;
      ownTopRef.current = null;
      scrollTo(el, idx * weekH, smooth);
      if (!smooth) ownTopRef.current = el.scrollTop;
    },
    [weekH, rows, scrollTo],
  );

  // Measure the pane → week-row height (a full month fills it) and width, first synchronously to
  // avoid a flash, then track resizes. A change of Text size resizes the pane too (the weekday header
  // above it is in rem), so the rem is read here with it.
  const measure = useCallback((paneH: number, width: number) => {
    const at = rootRem();
    setRem(at);
    setPaneW(width);
    setWeekH(Math.max(leastRowH(at), Math.round(paneH / VISIBLE_WEEKS)));
  }, []);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && el.clientHeight > 0) measure(el.clientHeight, el.clientWidth);
  }, [measure]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box && box.height > 0) measure(box.height, box.width || 0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Keep the WEEK at the top, not the pixel, when the rows change height: the strip above the grid
  // appearing, a window resize, the header wrapping. Ten years out, the same few pixels of row height
  // would otherwise slide the view by months (the offset is rows × height). Before paint, from
  // `topRowRef` (the row the user left at the top), not from `scrollTop`, which holds the old rows'
  // offset by now. As TimeGridView does for its hour.
  const laidOutWeekHRef = useRef(weekH);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const was = laidOutWeekHRef.current;
    laidOutWeekHRef.current = weekH;
    if (!el || was === weekH || was === 0 || weekH === 0 || !didInitRef.current) return;
    el.scrollTop = topRowRef.current * weekH;
    ownTopRef.current = el.scrollTop;
    setSlice((cur) => nextSlice(cur, sliceRows(el.scrollTop, el.clientHeight, weekH, rows), rows));
  }, [weekH, rows]);

  // Position the view: first paint (instant), a window rebuild (instant), and an external cursor move
  // (a glide when it's near, else a jump). A scroll-driven cursor value has key === focusKeyRef and is
  // skipped — no feedback loop.
  useLayoutEffect(() => {
    if (weekH === 0) return;
    const key = monthKey(cursor);
    const anchorChanged = prevAnchorRef.current !== anchor;
    if (!anchorChanged && didInitRef.current && key === focusKeyRef.current) return;
    if (!inWindow(cursor)) {
      setAnchor(firstOfMonth(cursor)); // rebuild around the jumped-to month; repositions next pass
      return;
    }
    closeList(); // the month was changed from outside: its list goes with it
    const target = weekIndexOfMonth(cursor);
    const from = rowAtTop(scrollRef.current?.scrollTop ?? 0, weekH);
    const smooth =
      didInitRef.current &&
      !anchorChanged &&
      glideOrJump(from, target, MAX_GLIDE_WEEKS) === "smooth";
    didInitRef.current = true;
    prevAnchorRef.current = anchor;
    focusKeyRef.current = key;
    scrollToIndex(target, smooth);
  }, [cursor, anchor, weekH, inWindow, weekIndexOfMonth, scrollToIndex, closeList]);

  const followScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || weekH === 0) return;
    setSlice((cur) => nextSlice(cur, sliceRows(el.scrollTop, el.clientHeight, weekH, rows), rows));
  }, [weekH, rows]);
  useEffect(() => {
    if (weekH === 0 || openedRef.current) return;
    // Two frames: the first is the one being painted.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        openedRef.current = true;
        startTransition(followScroll);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [weekH, followScroll]);

  // Tells the header which month fills the view, if it isn't the one it already has.
  const reportFocus = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const key = rowMonthKey(gridStart, focusRow(el.scrollTop, el.clientHeight, weekH, rows));
    if (key === focusKeyRef.current) return;
    focusKeyRef.current = key;
    const [y, m] = key.split("-").map(Number);
    onFocusDate(new Date(y, m, 1));
  }, [weekH, rows, gridStart, onFocusDate]);

  // A glide the user took over ended nowhere near its target (see `useProgrammaticScroll`): take
  // where the view sits as the user's own, as the scroll events held back by the guard would have.
  const settleAfterCut = useCallback(() => {
    const el = scrollRef.current;
    if (!el || weekH === 0) return;
    ownTopRef.current = null;
    topRowRef.current = rowAtTop(el.scrollTop, weekH);
    reportFocus();
  }, [weekH, reportFocus]);

  const onScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      if (weekH === 0) return;
      // Where the user has put the top: not PM's own write (see `ownTopRef`), nor a glide's passing
      // frames (the target is already `topRowRef`; a resize mid-glide must land there, not between).
      const top = e.currentTarget.scrollTop;
      // A day's list goes once its week is scrolled out of sight.
      if (openDay) {
        const at = Math.floor(dayDiff(gridStart, openDay) / 7) * weekH;
        if (at + weekH <= top || at >= top + e.currentTarget.clientHeight) closeList();
      }
      if (!programmaticRef.current && top !== ownTopRef.current) {
        ownTopRef.current = null;
        topRowRef.current = rowAtTop(top, weekH);
      }
      // Whether PM was scrolling when the frame's events came in, not only when the frame runs: a
      // glide's last scroll event and its `scrollend` arrive together, ahead of the frame the event
      // asked for (#1233). Read on EVERY event, including those that join a frame already asked for.
      if (programmaticRef.current) ownScrollRef.current = true;
      if (rafRef.current) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = 0;
        const own = ownScrollRef.current;
        ownScrollRef.current = false;
        const el = scrollRef.current;
        if (!el) return;
        // The rows drawn follow every scroll, PM's own included (a drag's auto-scroll needs its rows).
        // (Not where PM put the view as the tab opens: the rows around it are on their way.)
        if (el.scrollTop !== ownTopRef.current) openedRef.current = true;
        if (openedRef.current) followScroll();
        // The focus isn't reported while PM scrolls: the cursor it was sent to is already right.
        if (own || programmaticRef.current) return;
        reportFocus();
      });
    },
    [weekH, reportFocus, programmaticRef, openDay, closeList, gridStart, followScroll],
  );

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  return (
    <div
      className={cn("flex h-full min-h-0 flex-1 flex-col", text && "font-mono")}
      style={text ? TEXT_FACE : undefined}
    >
      {/* Weekday header (fixed above the scroll) */}
      <div className={cn(look("pm-cal-week-head"), "grid grid-cols-7 border-b border-rule")}>
        {labels.map((w, i) => (
          <div
            key={i}
            className={cn(
              look("pm-cal-wd"),
              "px-2 py-1 text-center font-head text-[0.6875rem] text-ink3",
              text && "lowercase tracking-wide",
            )}
          >
            {w}
          </div>
        ))}
      </div>

      {/* Scrolling week stream. On a calendar that drags, the drag reads its weeks here; it isn't
          selectable, and while a drag is under way it stops snapping to weeks, which would pull
          the drag's own scrolling back. `relative` places the snap markers, which scroll with it. */}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={cn(
          // Years long, so its scrollbar is no use to anybody: where it floats, a press on what is under
          // it (the end of a Sunday) would jump years, and where it takes room the days no longer
          // line up with the weekday names.
          "relative min-h-0 flex-1 overflow-y-auto pm-no-scrollbar",
          interaction?.live ? "snap-none" : "snap-y snap-proximity",
          interaction && "select-none",
        )}
        data-surface={interaction ? "month" : undefined}
        data-grid-start={interaction ? dayKey(gridStart) : undefined}
        data-week-h={interaction ? weekH : undefined}
        data-weeks={interaction ? rows : undefined}
        // Rows come and go around the viewport; the browser mustn't shift the scroll to follow them.
        style={{ overflowAnchor: "none" }}
      >
        {/* The whole stream's height, so every offset is the stream's, with only the drawn rows
            in it, each placed at its own row. */}
        <div className="relative" style={{ height: `${rows * weekH}px` }}>
          {weekH > 0 &&
            sliceOfWeeks(slice).map((row) => {
              const week = weekAt(row);
              // The ghost's days in this week, if any.
              const ghostHere =
                ghost && ghostSpan
                  ? clampSpanToRange(
                      dayDiff(week.cells[0].date, ghostSpan.startDay),
                      dayDiff(week.cells[0].date, ghostSpan.endDay),
                      6,
                    )
                  : null;
              // A week already drawn from the same things is left as it is. Scrolling moves the drawn
              // rows and changes the month named above, and only a few of the thirty weeks with either.
              const from: unknown[] = [
                week,
                weekH,
                rem,
                paneW,
                minimal,
                showMeta,
                showPower,
                colorOf,
                shapeOf,
                nowDate,
                onEventClick,
                interaction !== undefined,
                interaction?.originId,
                interaction?.pendingIds,
                ghostHere && ghost,
                week.cells.some((c) => monthKey(c.date) === monthKey(cursor)) && monthKey(cursor),
                text,
                tintOf,
              ];
              const drawn = drawnWeeks.current.get(row);
              if (drawn && from.every((v, i) => Object.is(v, drawn.from[i]))) return drawn.week;
              const made = (
                <div
                  key={dayKey(week.cells[0].date)}
                  className={cn(
                    look("pm-cal-week"),
                    "absolute inset-x-0 grid grid-cols-7 border-b border-rule",
                    ROW_LAYER,
                  )}
                  style={{ top: `${row * weekH}px`, height: `${weekH}px` }}
                >
                  {week.cells.map((cell) => {
                    const fit = chipsThatFit({
                      rowPx: weekH,
                      rem,
                      lanes: week.laneCount,
                      count: cell.chips.length,
                      othersHidden: cell.hiddenBands > 0,
                    });
                    // The new event's ghost is drawn even where no chip fits: it takes the "+N
                    // more" line's room while it is typed, and the count goes up beside the day
                    // number.
                    const drafting = cell.chips.some(isDraftEvent);
                    const chips = chipsShown(cell.chips, drafting ? Math.max(1, fit) : fit);
                    const hidden = cell.chips.length - chips.length + cell.hiddenBands;
                    const countUp = !minimal && drafting && fit === 0 && hidden > 0;
                    // At Glance, the whole dots the day is wide enough for.
                    const dotRoom = dotsThatFit({
                      cellPx: paneW / 7,
                      rem,
                      count: cell.chips.length,
                      othersHidden: cell.hiddenBands,
                    });
                    const dots = chipsShown(cell.chips, drafting ? Math.max(1, dotRoom) : dotRoom);
                    const dotsHidden = cell.chips.length - dots.length + cell.hiddenBands;
                    const firstOfM = cell.date.getDate() === 1;
                    const tint = (cell.date.getFullYear() * 12 + cell.date.getMonth()) % 2 === 1;
                    const mood = tintOf?.(cell.date);
                    return (
                      <div
                        key={dayKey(cell.date)}
                        className={cn(
                          look("pm-cal-cell"),
                          "@container flex min-h-0 flex-col overflow-hidden border-l border-rule px-1 py-1 first:border-l-0",
                          tint && "bg-panel",
                        )}
                        data-day={interaction ? dayKey(cell.date) : undefined}
                        data-month-cell=""
                        data-tint={tint ? "" : undefined}
                        // Not the month the header names: some looks leave these days unfilled.
                        data-outside={monthKey(cell.date) !== monthKey(cursor) ? "" : undefined}
                        data-today={cell.isToday ? "" : undefined}
                        // Behind the number only: what is written on an event is read on its own colour,
                        // which a wash under it would change.
                        style={mood && washOver(mood, heights.pad + heights.num)}
                      >
                        <div
                          className="flex shrink-0 items-start justify-between"
                          style={{ height: `${heights.num}px` }}
                          title={mood?.words}
                        >
                          <span className="flex items-center gap-1 overflow-hidden">
                            {firstOfM && (
                              <span
                                className={cn(
                                  look("pm-cal-first"),
                                  "truncate font-head text-[0.625rem]",
                                  mood ? "text-ink" : "text-accent-text",
                                  text && "lowercase",
                                )}
                                data-no-create={noCreate}
                              >
                                {monthShort(cell.date)}
                                {cell.date.getMonth() === 0 ? ` ${cell.date.getFullYear()}` : ""}
                              </span>
                            )}
                            <span
                              className={cn(
                                look("pm-cal-num"),
                                "flex h-5 w-5 shrink-0 items-center justify-center font-num text-xs",
                                cell.isToday
                                  ? "bg-accent font-medium text-accent-ink"
                                  : "text-ink2",
                                text ? "rounded-[var(--radius-sm)]" : "rounded-full",
                              )}
                              data-no-create={noCreate}
                              data-today={cell.isToday ? "" : undefined}
                            >
                              {cell.date.getDate()}
                            </span>
                            {mood && <span className="sr-only">{mood.words}</span>}
                          </span>
                          {countUp
                            ? moreButton(
                                cell.date,
                                hidden,
                                `+${hidden}`,
                                "font-num text-[0.625rem]",
                                noCreate,
                              )
                            : showPower &&
                              cell.chips.length > 0 && (
                                <span
                                  className={cn(
                                    "font-num text-[0.625rem]",
                                    mood ? "text-ink2" : "text-ink3",
                                  )}
                                  data-no-create={noCreate}
                                >
                                  {cell.chips.length}
                                </span>
                              )}
                        </div>

                        {/* Reserve room so chips clear the band overlay. */}
                        <div
                          className="shrink-0"
                          style={{ height: `${week.laneCount * heights.band}px` }}
                        />

                        {minimal ? (
                          // One line, so "+N" is never wrapped out of a low row. Only the dots
                          // that fit are drawn; the clipping is a guard, the ghost's drawn first.
                          <div className="flex shrink-0 items-center gap-0.5">
                            <span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
                              {dots.map((ev) => {
                                const note = draftNote(ev);
                                const dot = (
                                  <SourceDot
                                    key={ev.id}
                                    // The event's own colour when it has one; the shape stays its
                                    // calendar's.
                                    color={
                                      eventColour(ev.color_id)?.hex ?? colorOf(drawnSource(ev))
                                    }
                                    shapeIndex={shapeOf?.(ev.calendar_id)}
                                    ghost={note !== null}
                                    className="h-2 w-2"
                                  />
                                );
                                if (note === null) return dot;
                                // The ghost's ring keeps a click on it from closing quick create, and is
                                // the one dot with a name: the others are saved events, this isn't one.
                                return (
                                  <span
                                    key={ev.id}
                                    data-draft-event=""
                                    className="order-first inline-flex shrink-0"
                                  >
                                    {dot}
                                    <span className="sr-only">
                                      {spokenName(note, drawnTitle(ev))}
                                    </span>
                                  </span>
                                );
                              })}
                            </span>
                            {dotsHidden > 0 &&
                              moreButton(
                                cell.date,
                                dotsHidden,
                                `+${dotsHidden}`,
                                "font-num text-[0.5625rem]",
                                noCreate,
                              )}
                          </div>
                        ) : (
                          <div className="flex min-h-0 flex-col gap-0.5 overflow-hidden">
                            {chips.map((ev) => (
                              <EventChip
                                key={ev.id}
                                summary={drawnTitle(ev)}
                                color={colorOf(drawnSource(ev))}
                                own={eventColour(ev.color_id)}
                                timeLabel={ev.all_day ? "" : formatClockIso(ev.start)}
                                showTime={showMeta}
                                isPast={isEventPast(ev, nowDate)}
                                ghost={draftNote(ev)}
                                declined={isDeclined(ev)}
                                pieceOf={ev.id}
                                flat={text}
                                onClick={
                                  onEventClick && !ev.inert
                                    ? (rect) => onEventClick(ev, rect)
                                    : undefined
                                }
                                drag={
                                  interaction
                                    ? {
                                        eventId: ev.id,
                                        dimmed: interaction.originId === ev.id,
                                        pending: interaction.pendingIds.has(ev.id),
                                      }
                                    : undefined
                                }
                              />
                            ))}
                            {hidden > 0 &&
                              !countUp &&
                              moreButton(
                                cell.date,
                                hidden,
                                moreWords(hidden),
                                "self-start pl-1 font-num text-[0.625rem]",
                                noCreate,
                              )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Multi-day band overlay for this week row, aligned to the in-cell reserved spacer. */}
                  <div
                    className="pointer-events-none absolute inset-x-0"
                    style={{ top: `${heights.num + heights.pad}px` }}
                  >
                    {week.bands.map((b) => {
                      const color = colorOf(drawnSource(b.ev));
                      const own = eventColour(b.ev.color_id);
                      const leftPct = (b.startIdx / 7) * 100;
                      const widthPct = ((b.endIdx - b.startIdx + 1) / 7) * 100;
                      const draft = draftNote(b.ev);
                      const declined = isDeclined(b.ev);
                      return (
                        <div
                          key={b.ev.id}
                          className={cn(
                            // The band overlay is pointer-events-none so day cells stay clickable; a band
                            // re-enables its own pointer events to open the event popup.
                            look("pm-ev pm-ev-band"),
                            "absolute overflow-hidden px-1.5 text-[0.6875rem] leading-[0.875rem]",
                            onEventClick && `pointer-events-auto cursor-pointer ${eventHover(own)}`,
                            draft !== null
                              ? DRAFT_EVENT_CLASS
                              : lookOf(b.ev, interaction, isEventPast(b.ev, nowDate)),
                          )}
                          data-draft-event={draft !== null ? "" : undefined}
                          data-event-id={interaction ? b.ev.id : undefined}
                          data-own={own ? "" : undefined}
                          style={{
                            ["--ev" as string]: color,
                            top: `${b.lane * heights.band}px`,
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            height: `${heights.band - 2}px`,
                            background: eventFill(own, color, text ? 14 : 20),
                            borderLeft: b.continuesLeft ? undefined : `3px solid ${color}`,
                            borderTopLeftRadius: b.continuesLeft ? 0 : "var(--radius-sm)",
                            borderBottomLeftRadius: b.continuesLeft ? 0 : "var(--radius-sm)",
                            borderTopRightRadius: b.continuesRight ? 0 : "var(--radius-sm)",
                            borderBottomRightRadius: b.continuesRight ? 0 : "var(--radius-sm)",
                          }}
                          title={drawnTitle(b.ev)}
                          // A band's name is its text; the ghost's says first that it's the new event,
                          // and a declined one's says so last.
                          aria-label={
                            draft !== null || declined
                              ? declinedName(
                                  spokenName(
                                    draft,
                                    sayCommas(
                                      [
                                        b.ev.all_day ? "" : formatClockIso(b.ev.start),
                                        drawnTitle(b.ev),
                                      ].filter(Boolean),
                                    ),
                                  ),
                                  declined,
                                )
                              : undefined
                          }
                          data-piece-of={b.ev.id}
                          role={onEventClick ? "button" : undefined}
                          tabIndex={onEventClick ? 0 : undefined}
                          onClick={
                            onEventClick
                              ? (e) => onEventClick(b.ev, e.currentTarget.getBoundingClientRect())
                              : undefined
                          }
                          onKeyDown={
                            onEventClick
                              ? (e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    onEventClick(b.ev, e.currentTarget.getBoundingClientRect());
                                  }
                                }
                              : undefined
                          }
                        >
                          <span className="truncate font-head text-ink" style={inkOn(own)}>
                            {b.continuesLeft ? "‹ " : ""}
                            {/* A timed event across days says when it starts, so it doesn't read as
                            an all-day one. --ink2: small text on the tint needs it for 4.5:1. */}
                            {!b.ev.all_day && !b.continuesLeft && (
                              <span className="font-num text-ink2" style={inkOn(own)}>
                                {formatClockIso(b.ev.start)}{" "}
                              </span>
                            )}
                            <span className={declined ? "line-through" : undefined}>
                              {drawnTitle(b.ev)}
                            </span>
                          </span>
                        </div>
                      );
                    })}
                    {/* Where a drag would put it, over the days in this week, above the bands (the
                    weeks don't re-pack mid-drag). */}
                    {ghost && ghostHere && (
                      <DragGhost
                        ghost={ghost}
                        color={colorOf(drawnSource(ghost.event))}
                        band
                        box={{
                          top: 0,
                          // The ghost's one line is a little taller than a band's.
                          height: `${heights.band + 2}px`,
                          left: `${(ghostHere.startDay / 7) * 100}%`,
                          width: `${((ghostHere.endDay - ghostHere.startDay + 1) / 7) * 100}%`,
                        }}
                      />
                    )}
                  </div>
                </div>
              );
              drawnWeeks.current.set(row, { from, week: made });
              return made;
            })}
        </div>
        {/* What the weeks settle onto: a marker per week of the whole stream, not the drawn rows,
            so the snap points stay put when the drawn rows move. After the stream, so the drawn
            rows stay the scroller's first child. See SnapMarkers. */}
        {weekH > 0 && <SnapMarkers rows={rows} stride={weekH} height={weekH} />}
      </div>

      {listPanel({
        colorOf,
        now: nowDate,
        pendingIds: interaction?.pendingIds,
        onEventClick,
        onSelectDay,
      })}
    </div>
  );
}
