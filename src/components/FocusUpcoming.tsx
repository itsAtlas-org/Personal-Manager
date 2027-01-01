// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus tab's "Upcoming" card. Two display modes, chosen from the header toggle:
//   • "list"  — the plain agenda: what is next, one per row (the long-standing default).
//   • "week"  — a compact few-day time grid, reusing the exact Calendar Week engine (TimeGridView),
//               capped to 1–4 days so it fits the Focus column at the same width. ‹ / › step the
//               window one day at a time; the window starts at today each time the tab opens and holds
//               where you leave it while you're there (a "Today" chip snaps back). Work / Day frame
//               the visible hours, and the day count sits beside them.
//
// Every one of those controls lives HERE, beside what it changes; Settings no longer mirrors them.
//
// Three things this card does NOT share with the Calendar tab, all because it is a ~26rem pane rather
// than a full page: it offers no 24h range (at this height a whole day's rows can't hold a legible
// event card — the grid still scrolls the full 24h, so nothing is out of reach); it hands
// TimeGridView a much lower row-height floor, so the range it IS showing fills the pane instead of
// bottoming out on the calendar's floor and rendering every wide window identically; and its Work/Day
// hour windows are its OWN (readFocusUpcomingBounds), so tightening Work to suit this pane doesn't
// tighten the full-page week grid. The editor itself is the Calendar tab's RangeControl, reused.
//
// The list uses the focus agenda feed the parent already loads; the grid lazily pulls the mirror
// (listAllCalendarEvents) for the months around the days it shows, so days either side of today are
// populated. Both also show what the Calendar tab lays over the events: open tasks, milestones and the
// dates mods add (`lib/upcoming`, read by the parent, which shows this card when there is any of it).
// A click goes where it goes there: the task's editor, the milestone's project, the mod's tab.
//
// An event pressed in the briefing beside it is shown here (`useEventShower`): its day stands under
// the list's first rows, or the grid goes there, and it is ringed for a moment.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgendaEvent, Calendar, CalendarEvent, Task } from "../lib/types";
import { listAllCalendarEvents, onCalendarSynced } from "../lib/ipc";
import { keepSame } from "../lib/keepSame";
import { nextWindow, windowAround, windowRead, type MonthWindow } from "../lib/calendarWindow";
import { useHorizontalWheelShift } from "../lib/useHorizontalWheelShift";
import { resolveRangeBounds } from "../lib/calendarGeom";
import { readHidden, swipeDays, type CalendarRange, type RangeBounds } from "../lib/calendarPrefs";
import {
  addDays,
  dayKey,
  isMilestoneEvent,
  isModEvent,
  isPinboardEvent,
  isTaskEvent,
  BIRTHDAY_CALENDAR_ID,
  isBirthdayOverlay,
  MILESTONE_CALENDAR_ID,
  milestoneOverlayId,
  occurrenceKey,
  parseLocal,
  PINBOARD_CALENDAR_ID,
  startOfDay,
  TASK_CALENDAR_ID,
  taskIdOfEvent,
  weekdayShort,
} from "../lib/calendar-layout";
import { otherMods, overlayTab } from "../lib/calendarOverlays";
import type { ModView } from "../lib/nav";
import { personOfOverlay } from "../lib/birthdays";
import { drawnSource } from "../lib/ownEvents";
import {
  rowsUntilTomorrow,
  upcomingOf,
  withBirthdays,
  type UpcomingOverlays,
} from "../lib/upcoming";
import { markDeclined } from "../lib/calendarEdit/rsvp";
import {
  milestoneColor,
  modColors,
  pinboardColor,
  sourceColors,
  birthdayColor,
  taskColor,
  useSameDateAcrossZones,
  useTheme,
  useUserTime,
} from "../theme";
import { formatEventWhen } from "../lib/format";
import { useEventShower } from "../lib/targets";
import { Button, SegmentedControl, cn } from "./ui";
import { TimeGridView } from "./calendar/views/TimeGridView";
import { CalendarEventPopover } from "./calendar/parts/CalendarEventPopover";
import { describeSeries } from "./calendar/edit/useEventWrites";
import { RangeControl } from "./calendar/RangeControl";
import { TaskEditor } from "./tasks/TaskEditor";
import {
  FOCUS_UPCOMING_DAY_CHOICES,
  FOCUS_UPCOMING_RANGES,
  clampFocusUpcomingDays,
  readFocusUpcomingBounds,
  readFocusUpcomingDays,
  readFocusUpcomingMode,
  readFocusUpcomingRange,
  writeFocusUpcomingBounds,
  writeFocusUpcomingDays,
  writeFocusUpcomingMode,
  writeFocusUpcomingRange,
  type FocusUpcomingMode,
} from "../lib/focusPrefs";
import { useRegionLocale } from "../kit/lib/region";
import { say } from "../kit/lib/words";

/** A day in the range over the grid: "Thu 31". */
const dayInRange = (d: Date) => `${weekdayShort(d)} ${d.getDate()}`;

const NOOP = () => {};

/** How long the event that was asked for keeps its ring. */
const RING_MS = 2400;

/** Brings it into view with a ring round it. The keyboard goes along, so Enter opens it. */
function ring(el: HTMLElement) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const moves = !still && document.documentElement.dataset.motion === "full";
  el.scrollIntoView?.({ block: "nearest", behavior: moves ? "smooth" : "auto" });
  el.focus({ preventScroll: true });
  // Not a class: the grid writes those again when it measures itself a moment later.
  el.toggleAttribute("data-ringed", true);
  window.setTimeout(() => el.removeAttribute("data-ringed"), RING_MS);
}

/** Row-height floor for this pane — well under the calendar's 20px, so the chosen window fills the
 *  card whole rather than hitting the floor and scrolling. See the header comment. */
const COMPACT_MIN_ROW_H = 12;

// Last-good events for the grid, kept in module scope so switching to Week (or back to the tab)
// doesn't flash an empty grid before the read lands — mirrors FocusView's other caches.
let cachedAllEvents: CalendarEvent[] = [];
// The months the grid reads: a couple either side of the days it shows, moved once those near an
// edge (`nextWindow`). The pane steps a day or a few at a time, so this rarely moves.
const WINDOW_BACK = 2;
const WINDOW_AHEAD = 3;
const WINDOW_MARGIN = 1;

interface Props {
  /** The focus agenda feed (upcoming synced events, incl. today's already-ended). Used by List mode. */
  listEvents: AgendaEvent[];
  /** The connected calendars — for colouring the grid, naming the owning calendar in the detail
   *  popover, and applying the same `quiet`/hidden exclusions the agenda feed already applies. */
  calendars: Calendar[];
  /** The tasks, milestones and mods' dates laid over the events (`useUpcomingOverlays`). */
  overlays: UpcomingOverlays;
  /** Opens a milestone's project, also from the popover of an event linked to one. */
  onOpenProject?: (project: string) => void;
  /** Opens a person, from their birthday. */
  onOpenPerson?: (uid: string) => void;
  /** Opens a mod's tab, for a date it added. */
  onOpenMod?: (view: ModView) => void;
  /** Given when no calendar is connected: where to connect one. */
  onConnectCalendar?: () => void;
  /** Opens an event, or a task by its id, somewhere else. For the small always-on-top window, which has
   *  neither the event's card nor the task editor. */
  onOpenElsewhere?: (what: { event: string } | { task: number }) => void;
  /** The list begins with today and tomorrow alone, and the rest is a press away. */
  near?: boolean;
}

export function FocusUpcoming({
  listEvents,
  calendars,
  overlays,
  onOpenProject,
  onOpenPerson,
  onOpenMod,
  onConnectCalendar,
  onOpenElsewhere,
  near = false,
}: Props) {
  const { system, accent, colorblind } = useTheme();
  // `deviceZone`: the zone the grid is drawn in, re-read each minute and on focus (#1172).
  const { coords, deviceZone } = useUserTime();
  const region = useRegionLocale();
  const [mode, setMode] = useState<FocusUpcomingMode>(readFocusUpcomingMode);
  const [range, setRange] = useState<CalendarRange>(readFocusUpcomingRange);
  // This pane's own Work/Day hour windows (empty ⇒ the computed defaults). Edited from the ▾ on the
  // Work/Day control, exactly as on the Calendar tab — but stored separately, see the header comment.
  const [bounds, setBounds] =
    useState<Partial<Record<CalendarRange, RangeBounds>>>(readFocusUpcomingBounds);
  // 1–4, from the header control below; read once on mount like the others.
  const [days, setDays] = useState<number>(() => clampFocusUpcomingDays(readFocusUpcomingDays()));
  // The leftmost visible day. Starts at today each open; ‹ / › move it, "Today" snaps back. Kept as
  // component state (not persisted) so the window never jumps under you mid-session, and "Upcoming"
  // always opens on today.
  const [anchor, setAnchor] = useState<Date>(() => startOfDay(new Date()));
  // This computer's zone changed: the same first date, at midnight in the new zone, which also lays
  // the grid's columns out again.
  useSameDateAcrossZones(deviceZone, setAnchor);
  const [allEvents, setAllEvents] = useState<CalendarEvent[]>(() => cachedAllEvents);
  // The open detail popup, anchored at the clicked row/card (null = closed). Same component and same
  // behaviour as the Calendar tab.
  const [eventPopup, setEventPopup] = useState<{ ev: CalendarEvent; anchor: DOMRect } | null>(null);
  // The swipe target for the days grid — the hook listens on the window and hit-tests this box, so
  // this ref only ever has to say WHICH element the gesture belongs to. Not while the popup is open:
  // moving the days would leave it pinned beside an event no longer on screen. A swipe moves as many
  // days as Settings chooses for the calendar (`swipeDays`), which ‹ / › don't: they nudge one.
  const gridRef = useHorizontalWheelShift(
    (dir) => setAnchor((a) => addDays(a, dir * swipeDays(days))),
    mode === "week" && eventPopup === null,
  );
  const [editing, setEditing] = useState<Task | null>(null);
  // As on the Calendar tab: what PM lays over the calendars opens where it lives, an event its popup.
  function onEventClick(ev: CalendarEvent, anchor: DOMRect) {
    if (isModEvent(ev)) {
      const to = overlayTab(overlays.mods, ev);
      if (to) onOpenMod?.(to.view);
    } else if (isMilestoneEvent(ev)) {
      const m = overlays.milestones.find((x) => milestoneOverlayId(x.id) === ev.id);
      if (m) onOpenProject?.(m.project_name);
    } else if (isTaskEvent(ev)) {
      const id = taskIdOfEvent(ev);
      if (onOpenElsewhere) return id === null ? undefined : onOpenElsewhere({ task: id });
      setEditing(overlays.tasks.find((t) => t.id === id) ?? null);
    } else if (isBirthdayOverlay(ev)) {
      const person = overlays.birthdays && personOfOverlay(ev, overlays.birthdays);
      if (person) onOpenPerson?.(person.uid);
    } else if (onOpenElsewhere) {
      onOpenElsewhere({ event: ev.id });
    } else {
      setEventPopup({ ev, anchor });
    }
  }

  function changeMode(next: FocusUpcomingMode) {
    setMode(next);
    writeFocusUpcomingMode(next);
  }
  function changeRange(next: CalendarRange) {
    setRange(next);
    writeFocusUpcomingRange(next);
  }
  function changeDays(next: number) {
    const clamped = clampFocusUpcomingDays(next);
    setDays(clamped);
    writeFocusUpcomingDays(clamped);
  }
  /** Set (or clear, with `null`) one range's custom window. */
  function changeBounds(which: CalendarRange, next: RangeBounds | null) {
    setBounds((prev) => {
      const map = { ...prev };
      if (next) map[which] = next;
      else delete map[which];
      writeFocusUpcomingBounds(map);
      return map;
    });
  }

  // The months read, around the anchor (#1047: the mirror keeps every event, so the grid asks only
  // for what's near the days it shows).
  const [readWindow, setReadWindow] = useState<MonthWindow>(() =>
    windowAround(anchor, WINDOW_BACK, WINDOW_AHEAD),
  );
  useEffect(() => {
    const visible = { start: anchor, end: addDays(anchor, days) };
    setReadWindow((w) => nextWindow(w, visible, anchor, WINDOW_BACK, WINDOW_AHEAD, WINDOW_MARGIN));
  }, [anchor, days]);

  // Lazily load the mirror only while the grid is on (List mode needs nothing extra). Refresh on
  // window focus so an edit made elsewhere shows on return, and when a sync or the ~30 s change check
  // writes events. Keep the last-good set on a read failure.
  useEffect(() => {
    if (mode !== "week") return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    // Two reads can be out at once (the focus and a sync), and only the newest one's answer counts.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      void listAllCalendarEvents(windowRead(readWindow))
        .then((evts) => {
          if (!alive || mine !== latest) return;
          cachedAllEvents = keepSame(cachedAllEvents, evts); // nothing new, nothing drawn again
          setAllEvents(cachedAllEvents);
        })
        .catch(() => {
          /* keep the last-good events */
        });
    };
    load();
    window.addEventListener("focus", load);
    void onCalendarSynced(load)
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
      unlisten?.();
    };
  }, [mode, readWindow]);

  const gridDays = useMemo(
    () => Array.from({ length: days }, (_, i) => addDays(anchor, i)),
    [anchor, days],
  );

  const calendarIds = useMemo(() => calendars.map((c) => c.id), [calendars]);

  // Filter, then dedup the same physical OCCURRENCE mirrored on two calendars (same iCal UID *and*
  // start), keeping the first — the grid buckets by day itself, so events outside the window simply
  // aren't placed. Keyed on the UID alone this also collapsed every recurring series to a single
  // occurrence across the whole mirror — see `occurrenceKey`, which CalendarView shares.
  //
  // The two exclusions matter because this grid reads the RAW mirror (listAllCalendarEvents), which is
  // deliberately unfiltered, whereas List mode is fed the backend agenda query, which filters quiet.
  // Without them a calendar marked quiet stayed out of the list but kept showing here — against the
  // documented promise that quiet excludes a calendar from focus upcoming — and a calendar hidden on
  // the Calendar tab reappeared in Focus.
  //
  // A declined event is struck through as on the Calendar tab: when every copy the filter keeps
  // that has the user's own guest entry says they declined (`markDeclined`, #884 C14b).
  const gridEvents = useMemo(() => {
    const quiet = new Set(calendars.filter((c) => c.quiet).map((c) => c.id));
    const hiddenIds = readHidden();
    const seen = new Set<string>();
    const out: CalendarEvent[] = [];
    const copies: CalendarEvent[] = [];
    for (const e of allEvents) {
      if (quiet.has(e.calendar_id) || hiddenIds.has(e.calendar_id)) continue;
      copies.push(e);
      const key = occurrenceKey(e);
      if (key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      out.push(e);
    }
    const address = new Map(calendars.map((c) => [c.id, c.remote_id]));
    const shown = markDeclined(out, copies, (id) => address.get(id) ?? null);
    const laid = withBirthdays(shown, overlays, gridDays[0], addDays(anchor, days));
    return [...laid.events, ...laid.drawn, ...overlays.events];
  }, [allEvents, calendars, overlays, gridDays, anchor, days]);
  const rows = useMemo(() => upcomingOf(listEvents, overlays), [listEvents, overlays]);

  const first = near
    ? Math.min(LIST_ROWS, Math.max(NEAR_ROWS, rowsUntilTomorrow(rows, overlays.today)))
    : LIST_ROWS;

  // The event to show, until what it stands on is drawn.
  const [wanted, setWanted] = useState<{ id: string } | null>(null);
  // And which one the list shows the day of, beyond its first rows.
  const [further, setFurther] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  useEventShower(
    useCallback(
      (id: string) => {
        if (mode === "list") {
          const at = rows.findIndex((e) => e.id === id);
          if (at < 0) return false;
          if (at >= first) setFurther(id);
        } else {
          const ev = gridEvents.find((e) => e.id === id);
          const from = ev && parseLocal(ev.start, ev.all_day);
          if (!from) return false;
          const day = startOfDay(from);
          const to = ev.end ? (parseLocal(ev.end, ev.all_day) ?? from) : from;
          const drawn = day < addDays(anchor, days) && to > anchor;
          if (!drawn) setAnchor(day);
        }
        setWanted({ id });
        return true;
      },
      [mode, rows, first, gridEvents, anchor, days],
    ),
  );
  useEffect(() => {
    if (!wanted) return;
    const pieces = box.current?.querySelectorAll<HTMLElement>("[data-piece-of]") ?? [];
    const piece = [...pieces].find((el) => el.dataset.pieceOf === wanted.id);
    if (piece) ring(piece);
    setWanted(null);
  }, [wanted]);

  const colorOf = useMemo(() => {
    const map = sourceColors(calendarIds, system, accent, colorblind);
    const mods = modColors(
      otherMods(overlays.mods).map((o) => o.source),
      calendars,
      system,
      accent,
      colorblind,
    );
    return (calendarId: string) => {
      if (calendarId === MILESTONE_CALENDAR_ID) return milestoneColor(system, colorblind);
      if (calendarId === PINBOARD_CALENDAR_ID) return pinboardColor(system, colorblind);
      if (calendarId === TASK_CALENDAR_ID) return taskColor(system, colorblind);
      if (calendarId === BIRTHDAY_CALENDAR_ID) return birthdayColor(system, colorblind);
      return mods.get(calendarId) ?? map.get(calendarId) ?? "var(--ink4)";
    };
  }, [calendarIds, calendars, overlays.mods, system, accent, colorblind]);

  const visibleBounds = useMemo(
    () => resolveRangeBounds(range, bounds, coords, anchor),
    [range, bounds, coords, anchor],
  );

  const anchoredToday = dayKey(anchor) === dayKey(startOfDay(new Date()));
  const [firstDay, lastDay] = [gridDays[0], gridDays[gridDays.length - 1]];
  const rangeLabel =
    days === 1 ? dayInRange(firstDay) : `${dayInRange(firstDay)} – ${dayInRange(lastDay)}`;

  const navBtn =
    "inline-flex items-center justify-center min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] rounded-[var(--radius-sm)] px-1.5 py-0.5 text-ink3 transition hover:bg-surface hover:text-ink2";

  return (
    <section ref={box} className="pm-sec pm-upcoming mb-6" data-help="focus-agenda">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="pm-h2">{say("Upcoming")}</h2>
        <SegmentedControl
          ariaLabel={say("Upcoming view")}
          value={mode}
          onChange={changeMode}
          options={[
            { value: "list", label: say("List"), title: say("A simple agenda list") },
            { value: "week", label: say("Days"), title: say("A day-by-day calendar grid") },
          ]}
        />
      </div>

      {mode === "list" ? (
        <AgendaList
          rows={rows}
          first={first}
          further={further}
          colorOf={colorOf}
          onEventClick={onEventClick}
        />
      ) : (
        // The days strip isn't a scroll container — it renders a window of N days chosen by state —
        // so the app-wide wheel normaliser can do nothing here and a trackpad swipe did nothing at
        // all. Same helper the Calendar tab's grid uses, so a swipe moves the same distance in both
        // (Settings' `swipeDays`).
        <div ref={gridRef}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink3">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAnchor((a) => addDays(a, -1))}
                title={say("Previous day")}
                className={navBtn}
              >
                ‹
              </button>
              <span className="tabular-nums">{rangeLabel}</span>
              <button
                type="button"
                onClick={() => setAnchor((a) => addDays(a, 1))}
                title={say("Next day")}
                className={navBtn}
              >
                ›
              </button>
              {!anchoredToday && (
                <button
                  type="button"
                  onClick={() => setAnchor(startOfDay(new Date()))}
                  title={say("Back to today")}
                  className={`${navBtn} ml-1`}
                >
                  {say("Today")}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <SegmentedControl
                ariaLabel={say("Days to show")}
                value={String(days)}
                onChange={(v) => changeDays(Number(v))}
                options={FOCUS_UPCOMING_DAY_CHOICES.map((n) => ({
                  value: String(n),
                  label: String(n),
                  title: n === 1 ? say("One day") : say("{n} days", { n }),
                }))}
              />
              {/* The Calendar tab's control, narrowed to Work/Day: each carries a ▾ that sets the
                  hours it frames. */}
              <RangeControl
                range={range}
                onRangeChange={changeRange}
                customBounds={bounds}
                onBoundsChange={changeBounds}
                coords={coords}
                cursor={anchor}
                ranges={FOCUS_UPCOMING_RANGES}
              />
            </div>
          </div>
          <div className="pm-days h-[26rem]">
            <TimeGridView
              // Its hours are written once: again when the region format changes.
              key={region}
              days={gridDays}
              events={gridEvents}
              colorOf={colorOf}
              range={range}
              bounds={visibleBounds}
              customBounds={bounds[range]}
              zones={[]}
              onZonesChange={NOOP}
              allowZones={false}
              minRowHeight={COMPACT_MIN_ROW_H}
              onEventClick={onEventClick}
            />
          </div>
        </div>
      )}

      {onConnectCalendar && (
        <Button variant="tertiary" size="sm" className="mt-2" onClick={onConnectCalendar}>
          {say("Connect a calendar to see its events here")}
        </Button>
      )}

      {eventPopup && (
        <CalendarEventPopover
          event={eventPopup.ev}
          anchor={eventPopup.anchor}
          calendar={calendars.find((c) => c.id === eventPopup.ev.calendar_id) ?? null}
          color={colorOf(drawnSource(eventPopup.ev))}
          onClose={() => setEventPopup(null)}
          onOpenProject={
            onOpenProject
              ? (p) => {
                  setEventPopup(null);
                  onOpenProject(p);
                }
              : undefined
          }
          // How a repeating event repeats, as on the Calendar tab: one lazy read per click.
          describeSeries={describeSeries}
        />
      )}
      {/* A save fires `tasks://changed`, which reads the lists again. */}
      <TaskEditor open={editing !== null} task={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

/** Rows shown before "more". */
const LIST_ROWS = 10;
/** And at least this many where only today and tomorrow are wanted, so that a free day isn't empty. */
const NEAR_ROWS = 3;

/** What a row is, when it isn't an event. Another mod's date already ends in the mod's name. */
function kindOf(ev: CalendarEvent): string | null {
  if (isTaskEvent(ev)) return say("Task");
  if (isMilestoneEvent(ev)) return say("Milestone");
  if (isPinboardEvent(ev)) return say("Pinboard");
  if (isBirthdayOverlay(ev)) return say("Birthday");
  return null;
}

/** The agenda list — what is next, one per row. An event that already ended today stays listed (a real
 *  day stays visible until its own midnight) but greyed. Tasks, milestones and mods' dates come after
 *  the events of their day, and say what they are. The dot is the row's colour on the Calendar.
 *
 *  The name WRAPS rather than truncating. This card is ~22rem wide next to a 8rem time column, so
 *  "…" swallowed most real meeting titles — and a title you can't read is the one thing the row is
 *  for. The time stays on one line as a fixed gutter, and the name/location column wraps under it. */
function AgendaList({
  rows,
  first,
  further,
  colorOf,
  onEventClick,
}: {
  rows: (AgendaEvent | CalendarEvent)[];
  /** How many show before "more". */
  first: number;
  /** An event after those whose day shows with them. */
  further: string | null;
  colorOf: (calendarId: string) => string;
  onEventClick: (ev: CalendarEvent, anchor: DOMRect) => void;
}) {
  const [all, setAll] = useState(false);
  const dayOf = (e: AgendaEvent | CalendarEvent | undefined) => {
    const at = e && parseLocal(e.start, e.all_day);
    return at ? dayKey(at) : null;
  };
  const thatDay = dayOf(rows.find((e) => e.id === further));
  const rest = thatDay ? rows.slice(first).filter((e) => dayOf(e) === thatDay) : [];
  const shown: (AgendaEvent | CalendarEvent)[] = all ? rows : [...rows.slice(0, first), ...rest];
  // Where days are left out between the two.
  const after = !all && rest.length > 0 && rest[0] !== rows[first] ? rest[0] : null;
  return (
    <>
      <ul className="pm-rows pm-ruled flex flex-col gap-1.5">
        {shown.map((e) => {
          const kind = kindOf(e);
          const ended = "ended" in e && e.ended;
          const declined = "declined" in e && e.declined;
          const row = (
            <>
              <span className="w-32 shrink-0 font-num text-sm leading-5 text-ink3">
                {formatEventWhen(e.start, e.all_day)}
              </span>
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: colorOf(drawnSource(e)) }}
              />
              <span className="min-w-0 flex-1">
                {/* `break-words` so a single unbroken token (a long URL-ish title) still folds rather
                  than forcing the card to scroll sideways. Struck through when the user declined
                  it, as Google draws it (the agenda says so: its rows carry no guest list). */}
                <span
                  className={cn(
                    "break-words",
                    // Over: quieter, and it says "ended" beside it.
                    ended ? "text-ink3" : "text-ink2",
                    declined && "line-through",
                  )}
                >
                  {e.summary}
                </span>
                {declined && <span className="sr-only">{say(", declined")}</span>}
                {e.location && (
                  <span className="ml-2 break-words text-xs text-ink3">{e.location}</span>
                )}
                {kind && <span className="ml-2 whitespace-nowrap text-xs text-ink3">{kind}</span>}
                {ended && (
                  <span className="ml-2 whitespace-nowrap text-xs text-ink3">{say("ended")}</span>
                )}
              </span>
            </>
          );
          // AgendaEvent extends CalendarEvent, so a row passes straight to the popover. Its v40
          // detail columns (organiser, attendees, conferencing, recurrence) come back defaulted from
          // the agenda query, so a list-mode popover shows the core detail and simply omits those.
          return (
            <li key={e.id} className={e === after ? "pm-upcoming-gap" : undefined}>
              {e.inert ? (
                // A mod's date with no tab to open.
                <div className="flex items-baseline gap-3 text-sm">{row}</div>
              ) : (
                <div
                  className="flex cursor-pointer items-baseline gap-3 rounded-[var(--radius-sm)] text-sm hover:bg-surface"
                  role="button"
                  tabIndex={0}
                  data-piece-of={e.id}
                  onClick={(ev) => onEventClick(e, ev.currentTarget.getBoundingClientRect())}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      onEventClick(e, ev.currentTarget.getBoundingClientRect());
                    }
                  }}
                >
                  {row}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {(all || rows.length > shown.length) && rows.length > first && (
        <Button
          variant="tertiary"
          size="sm"
          className="mt-2"
          aria-expanded={all}
          onClick={() => setAll((on) => !on)}
        >
          {all ? say("Show fewer") : say("Show {x} more", { x: rows.length - shown.length })}
        </Button>
      )}
    </>
  );
}
