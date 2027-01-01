// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Options ▾: everything that changes what the view on screen shows, behind one button in the same
// place in every view (Bobby: "design the same across the whole calendar tab, make it nice and
// clean"). The panel lists only the rows that act on this view, and stays open while they're changed,
// so the calendar redraws behind it.
//
//   Day              Days shown, Hours
//   Week             Hours
//   Month, Year      Event kinds (All | All-day), Moods as a colour (only while PM has moods)
//   Agenda, Runway   Layout, Event kinds, Show events, Show done
//   Agenda, List     Layout, Event kinds, Show done
//
// Every view also has "Show as: Grid | Text". The text table has no hours to scale, so Hours isn't
// there while it is chosen.
//
// HIDING STAYS VISIBLE. Some of these rows hide your own data, and they used to sit on the bar so they
// couldn't be forgotten. In here they can't be seen, so the button says it for them: how many done
// items are hidden, or a dot when something else is left out, with the words in its tooltip and its
// name (`leftOut`).
//
// Show events and Show done are ticks with names that never change, so a screen reader hears the state
// from the checkbox, not from a label that flips. With Show events off the Event kinds switch has nothing to
// act on, but it stays where it is, greyed, so the panel never moves under the pointer.

import { useId, useRef, useState, type ReactNode } from "react";
import {
  DAY_COUNT_MAX,
  DAY_COUNT_MIN,
  RANGE_CHOICES,
  RANGE_HOURS,
  readSwipeDays,
  writeSwipeDays,
  type AgendaMode,
  type CalendarRange,
  type CalendarViewMode,
  type RangeBounds,
} from "../../lib/calendarPrefs";
import { leftOut } from "../../lib/calendarBar";
import type { EventKinds } from "../../lib/calendarFilters";
import { resolveRangeBounds } from "../../lib/calendarGeom";
import type { Coords } from "../../theme";
import {
  Button,
  ChevronDownIcon,
  Popover,
  SegmentedControl,
  Select,
  Tooltip,
  cn,
  intoPanel,
  outOfPanel,
  type SegOption,
} from "../ui";
import { HoursFields } from "./RangeControl";
import { SwipeDaysSelect } from "./SwipeDaysSelect";
import { say, sayWith } from "../../kit/lib/words";

export interface CalendarOptionsProps {
  view: CalendarViewMode;
  /** Time-grid vertical scale (Week/Day only). */
  range: CalendarRange;
  onRangeChange: (r: CalendarRange) => void;
  /** How many days the Day view shows (1-6). Week is fixed at 7 and hides this row. */
  dayCount: number;
  onDayCountChange: (n: number) => void;
  /** Custom Work/Day hour windows + the setter (null clears back to the computed default). */
  customBounds: Partial<Record<CalendarRange, RangeBounds>>;
  onBoundsChange: (range: CalendarRange, bounds: RangeBounds | null) => void;
  /** The user's coordinates, for the Day range's sunrise/sunset default. */
  coords: Coords | null;
  /** The anchor day, which that default is read at. */
  cursor: Date;
  /** Drawn as a table of text, in place of the grid (or the board of cards). */
  textTable: boolean;
  onTextTableChange: (on: boolean) => void;
  /** The Agenda's layout: the Runway board or the dated list. */
  agendaMode: AgendaMode;
  onAgendaModeChange: (mode: AgendaMode) => void;
  /** Whether the Runway's columns show their events. */
  showEvents: boolean;
  onToggleEvents: () => void;
  /** The Agenda's Hide done, how many it is hiding now, and the switch. */
  hideDone: boolean;
  hiddenCount: number;
  onToggleHideDone: () => void;
  /** Every event, or only the all-day ones (Month, Year and the Agenda). */
  eventKinds: EventKinds;
  onEventKindsChange: (kinds: EventKinds) => void;
  /** Month and Year: whether the days have the colour of their mood. Null while PM has no moods. */
  showMoods: boolean | null;
  onToggleMoods: () => void;
}

const AGENDA_OPTIONS: SegOption<AgendaMode>[] = [
  { value: "runway", label: say("Runway"), title: say("Your tasks in columns, from today on") },
  { value: "list", label: say("List"), title: say("Your events, day by day") },
];

const DRAWN_OPTIONS: SegOption<"grid" | "text">[] = [
  { value: "grid", label: say("Grid"), title: say("The calendar as a grid, or a board of cards") },
  {
    value: "text",
    label: say("Text"),
    title: say("The same days as a compact table of text, to read only"),
  },
];

const KIND_OPTIONS: SegOption<EventKinds>[] = [
  { value: "all", label: say("All"), title: say("Every event") },
  {
    value: "all-day",
    label: say("All-day"),
    title: say("Only all-day events, and your tasks and milestones"),
  },
];

const HOURS_OPTIONS: SegOption<CalendarRange>[] = RANGE_CHOICES.map(({ value, label }) => ({
  value,
  label,
}));

export function CalendarOptions(props: CalendarOptionsProps) {
  const { view, textTable, agendaMode, showEvents, hideDone, hiddenCount, eventKinds } = props;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const agenda = view === "agenda";
  const runway = agenda && agendaMode === "runway";
  const grid = view === "day" || view === "week";
  // The text table's Week and Day have no hours to scale.
  const hours = grid && !textTable;

  const moods = (view === "month" || view === "year") && props.showMoods !== null;
  const kindsAct = !grid && !(runway && !showEvents);
  const out = leftOut({
    hideDone: agenda && hideDone,
    hiddenDone: hiddenCount,
    allDayOnly: kindsAct && eventKinds === "all-day",
    eventsHidden: runway && !showEvents,
  });

  return (
    <Popover
      align="right"
      escapeClipping
      ariaLabel={say("Options")}
      trigger={({ open, toggle }) => (
        <Tooltip
          label={
            out.words
              ? say("Options · {words}", { words: out.words })
              : say("Change what this view shows")
          }
          // Below, as Pop out and Refresh: the pop-out's bar is at the top edge, where above is off-screen.
          placement="below"
        >
          <Button
            ref={triggerRef}
            variant="secondary"
            size="bar"
            aria-expanded={open}
            // Marked while its panel is open, so a reader can tell which control owns it.
            className="aria-expanded:bg-surface"
            aria-label={out.words ? say("Options, {words}", { words: out.words }) : undefined}
            data-help={grid ? "calendar-header" : "calendar-filters"}
            onClick={(e) => {
              // WebKit doesn't focus a button it is clicked on, and Escape gives focus back to
              // whatever had it when the panel opened.
              e.currentTarget.focus();
              toggle();
            }}
            onKeyDown={(e) => {
              if (open) intoPanel(e, panelRef.current);
            }}
          >
            {/* The marks are edged in --ink4, as the switch's chosen segment is: a pale accent alone is too faint on light. */}
            <span className="inline-flex items-center gap-1.5">
              {say("Options")}
              {out.count > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[0.625rem] font-semibold leading-none text-accent-ink shadow-[inset_0_0_0_1px_var(--ink4)]">
                  {out.count}
                </span>
              )}
              {out.dot && (
                <span
                  data-options-dot=""
                  className="h-2 w-2 rounded-full bg-accent shadow-[inset_0_0_0_1px_var(--ink4)]"
                />
              )}
              <ChevronDownIcon />
            </span>
          </Button>
        </Tooltip>
      )}
    >
      {({ close }) => (
        <div
          ref={panelRef}
          className="flex flex-col gap-0.5 p-1"
          onKeyDown={(e) => outOfPanel(e, panelRef.current, triggerRef.current, close)}
        >
          <Row label={say("Show as")} help="calendar-header">
            <SegmentedControl
              ariaLabel={say("Show the calendar as")}
              options={DRAWN_OPTIONS}
              value={textTable ? "text" : "grid"}
              onChange={(v) => props.onTextTableChange(v === "text")}
            />
          </Row>
          {view === "day" && <DaysRow {...props} />}
          {grid && <StepRow />}
          {hours && <HoursRows {...props} />}
          {agenda && (
            // It changes how this one view lays out, so it sits with what else does and nowhere else
            // (one control, one home).
            <Row label={say("Layout")} help="calendar-runway">
              <SegmentedControl
                ariaLabel={say("Agenda layout")}
                options={AGENDA_OPTIONS}
                value={agendaMode}
                onChange={props.onAgendaModeChange}
              />
            </Row>
          )}
          {!grid && (
            // Never Week or Day: a hidden timed event would leave the hour grid empty where you create
            // and drag. It thins what KIND of event shows; which calendars show is the sidebar's list.
            <Row label={say("Event kinds")} help="calendar-filters">
              <SegmentedControl
                ariaLabel={say("Which events")}
                options={KIND_OPTIONS}
                value={eventKinds}
                onChange={props.onEventKindsChange}
                disabled={!kindsAct}
              />
            </Row>
          )}
          {(agenda || moods) && <div className="mx-2 my-1 border-t border-rule" />}
          {moods && (
            <Tick
              label={say("Colour days by mood")}
              checked={props.showMoods === true}
              onToggle={props.onToggleMoods}
              title={say(
                "The average of a day's moods from Daylio: the stronger the colour, the better the day. Days without a mood have none.",
              )}
              help="calendar-filters"
            />
          )}
          {runway && (
            <Tick
              label={say("Show events")}
              checked={showEvents}
              onToggle={props.onToggleEvents}
              title={say("Each day's events and pinboard entries, at the top of its column")}
              help="calendar-runway"
            />
          )}
          {agenda && (
            <Tick
              label={say("Show done")}
              checked={!hideDone}
              onToggle={props.onToggleHideDone}
              title={say(
                "The tasks you've finished, the milestones that are met and the events that have ended. Late and open work always shows.",
              )}
              help="calendar-filters"
              note={out.count > 0 ? say("{count} hidden", { count: out.count }) : undefined}
            />
          )}
        </div>
      )}
    </Popover>
  );
}

/** A name at the left, its control at the right. */
function Row({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 px-2 py-1" data-help={help}>
      <span className="whitespace-nowrap text-xs text-ink2">{label}</span>
      {children}
    </div>
  );
}

function Tick({
  label,
  checked,
  onToggle,
  title,
  help,
  note,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  title: string;
  help: string;
  note?: string;
}) {
  return (
    <label
      title={title}
      data-help={help}
      className="flex min-h-[var(--tap-min,24px)] cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-xs text-ink2 hover:bg-surface hover:text-ink"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="accent-[var(--accent)]"
      />
      {label}
      {note && <span className="ml-auto text-[0.6875rem] text-ink3">{note}</span>}
    </label>
  );
}

/** Day only: Week IS the 7-day window, so offering a width there would be two controls producing the
 *  same picture. Beside Hours because both answer "how much am I looking at", one across, one down. */
function DaysRow({ dayCount, onDayCountChange }: CalendarOptionsProps) {
  return (
    <label
      className="flex items-center justify-between gap-6 px-2 py-1 text-xs text-ink2"
      data-help="calendar-header"
    >
      {say("Days shown")}
      <Select
        bar
        value={String(dayCount)}
        onChange={(e) => onDayCountChange(Number(e.currentTarget.value))}
      >
        {Array.from({ length: DAY_COUNT_MAX - DAY_COUNT_MIN + 1 }, (_, i) => {
          const n = DAY_COUNT_MIN + i;
          return (
            <option key={n} value={n}>
              {n}
            </option>
          );
        })}
      </Select>
    </label>
  );
}

/** Day and Week: how far one sideways swipe goes, and ← and → with it. The one setting, also in
 *  Settings → General; it's read each time the panel opens, since Settings can change it over a
 *  calendar that stays mounted, and the calendar reads it at each step. */
function StepRow() {
  const id = useId();
  const [step, setStep] = useState(readSwipeDays);
  return (
    <label
      htmlFor={id}
      className="flex items-center justify-between gap-6 whitespace-nowrap px-2 py-1 text-xs text-ink2"
      data-help="settings-calendar-swipe-days"
    >
      {say("← → and side scroll move")}
      <SwipeDaysSelect
        id={id}
        bar
        value={step}
        onChange={(d) => {
          setStep(d);
          writeSwipeDays(d);
        }}
      />
    </label>
  );
}

/** The grid's hours: which range it frames, and, folded under it, when that range starts and ends.
 *  24h is the whole day, so it has nothing to set. */
function HoursRows({
  range,
  onRangeChange,
  customBounds,
  onBoundsChange,
  coords,
  cursor,
}: CalendarOptionsProps) {
  const [setting, setSetting] = useState(false);
  return (
    <div data-help="calendar-header">
      <Row label={say("Hours")} help="calendar-header">
        <SegmentedControl
          ariaLabel={say("Time-grid hours")}
          options={HOURS_OPTIONS}
          value={range}
          onChange={onRangeChange}
        />
      </Row>
      {range !== "full" && (
        <>
          <button
            type="button"
            aria-expanded={setting}
            onClick={() => setSetting((v) => !v)}
            className="flex min-h-[var(--tap-min,24px)] w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-ink2 hover:bg-surface hover:text-ink"
          >
            {sayWith("Set the hours…<span><chevrondownicon/></span>", {
              span: (c) => (
                <span className={cn("text-ink3 transition", setting && "rotate-180")}>{c}</span>
              ),
              chevrondownicon: <ChevronDownIcon />,
            })}
          </button>
          {setting && (
            <div role="group" aria-label={RANGE_HOURS[range]} className="px-2 pb-1 pt-1.5">
              <HoursFields
                effective={resolveRangeBounds(range, customBounds, coords, cursor)}
                isCustom={!!customBounds[range]}
                onApply={(b) => onBoundsChange(range, b)}
                onReset={() => onBoundsChange(range, null)}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
