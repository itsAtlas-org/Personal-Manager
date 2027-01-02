// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The unified multi-calendar aggregator tab (card 8). Reads the widened mirror
// (listAllCalendarEvents) plus the account/calendar registry (calendarOverview), themes entirely
// from the global tokens, and colours each source from the categorical source palette. It renders
// the pixel grids (Day/Week time-grid, Month, Year) + Agenda, or, with the table of text chosen, a mono,
// flat set (a status strip + agenda/tables, never a pixel grid) enumerated explicitly per view so nothing
// falls through to the wrong body. A neutral hint flags paging past the synced band; each view fades up
// on switch (respecting prefers-reduced-motion); ←/→/t drive navigation. A synced event opens its
// detail popover, where a Google event PM may change offers Edit and Delete, and one the user is
// invited to offers Yes, No and Maybe (#884; every change goes through `edit/useEventWrites`); an
// event they declined is struck through, as Google draws it. New event and `c` open the editor
// for a new one, on a calendar the user picks, and Shift+C a quick box under the top bar's add button,
// whose draft is drawn on the grid as it's typed (C10). In Day and Week an event can be dragged to a new
// time, or by its edges to a new start or end, and in Month to another day, asking what a save would
// ask (C16b-c, `useCalendarGesture` and `edit/MoveFlow`); a click or drag on empty time, the all-day
// row or a day in Month opens quick create beside it (C17); everything else stays read-only. The
// overlays — project milestones (click opens their project) and the dated entries installed mods
// publish, the Pinboard's timelines first (click opens the mod's tab; `lib/calendarOverlays`) — are
// each an all-day event in its own hue, injected here and never written back to any calendar. Open
// tasks (PA-1) ride the same way on their plan window or deadline, and a click opens the task editor.
//
// Agenda has two layouts (PA-2): the dated list, and the Runway, a board of tasks in columns from
// today (`views/RunwayBoard`, the table of text's `terminal/TerminalRunway`). The tasks come from the one
// global list, read here and again on every `tasks://changed`; the Runway writes them through the
// task IPC only, never a calendar write. Its columns also show, read-only, the events and mods'
// entries this tab shows on their days.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  calendarOverview,
  listAllCalendarEvents,
  listArchivedProjects,
  listTasks,
  listTaskStacks,
  loadCalendarMonths,
  onCalendarSynced,
  onCalendarWriteLanded,
  onTasksChanged,
  peopleGuestMatches,
  expectedGuests,
  requestCalendarAccess,
  syncCalendar,
} from "../../lib/ipc";
import { milestoneName } from "../../lib/milestoneName";
import type {
  CalendarEvent,
  CalendarOverview,
  EventAt,
  Task,
  TaskInput,
  TaskStack,
} from "../../lib/types";
import { backTo, movedTo, newAt, zoneOf, type EventAsk } from "../../lib/calendarAsk";
import {
  laterToLoad,
  nextWindow,
  rangeHintText,
  windowAround,
  windowRead,
  type LaterLoad,
  type MonthWindow,
} from "../../lib/calendarWindow";
import { keepSame, sameData } from "../../lib/keepSame";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import {
  modOverlayEvents,
  otherMods,
  overlayTab,
  useCalendarOverlays,
} from "../../lib/calendarOverlays";
import { readShowMoods, useMoodDays, useMoodTint, writeShowMoods } from "../../lib/moodDays";
import type { ModView } from "../../lib/nav";
import { takersOf, type AddToMod } from "../../lib/addToMod";
import { layBirthdays, personOfOverlay, useBirthdays, whoseBirthday } from "../../lib/birthdays";
import { drawnSource, markOwnEvents, modMarks } from "../../lib/ownEvents";
import { milestoneOverlayEvents, taskOverlayEvents } from "../../lib/runway";
import {
  hideFinished,
  keepAllDay,
  metMilestoneIds,
  milestoneEventUids,
  type EventKinds,
} from "../../lib/calendarFilters";
import { askOwnerFor, copyRank, duplicable, eventRights } from "../../lib/calendarEdit/editReasons";
import { guestSuggestions, type GuestSuggestion } from "../../lib/calendarEdit/guests";
import { applyPending, DEFAULT_LENGTH_MIN, dragCapability, timingOf } from "../../lib/calendarDrag";
import {
  markDeclined,
  myReply,
  removingFrom,
  replyCopies,
  replyingAs,
} from "../../lib/calendarEdit/rsvp";
import type { Managed } from "../../lib/calendarEdit/manage";
import { isRepeating } from "../../lib/calendarEdit/saveChoices";
import { isEditableProvider } from "../../lib/calendarEdit/serviceWords";
import { settingsPlace } from "../../lib/calendarEdit/settingsPlace";
import {
  accountLength,
  createdWhere,
  createReasonFor,
  createTargets,
  defaultTarget,
  duplicateTarget,
  guestsOnto,
  lengthFor,
} from "../../lib/calendarEdit/createTargets";
import {
  copyMilestoneNote,
  DEFAULT_LENGTH_MS,
  newEventSeed,
  QUARTER_HOUR,
  type EditorFields,
  type EventCopy,
} from "../../lib/calendarEdit/eventDraft";
import { slotSeed } from "../../lib/calendarEdit/slotSeed";
import {
  quickTaskDefaults,
  resumeAction,
  taskAddedAnnouncement,
  taskDaysOf,
  taskGhostFields,
} from "../../lib/calendarEdit/quickTask";
import {
  clampDayCount,
  gutterZones,
  readAgendaHideDone,
  readAgendaMode,
  readTextTable,
  readCursorDay,
  readDayCount,
  readEventKinds,
  readHidden,
  readLastCreate,
  readOpenOn,
  readRange,
  readRangeBounds,
  readRunwayShowEvents,
  readRunwayWindows,
  readView,
  readZones,
  swipeDays,
  writeAgendaHideDone,
  writeAgendaMode,
  writeTextTable,
  writeCursorDay,
  writeDayCount,
  writeEventKinds,
  writeHidden,
  writeRange,
  writeRangeBounds,
  writeRunwayShowEvents,
  writeRunwayWindows,
  writeView,
  writeZones,
  ZONES_KEY,
  HIDE_DONE_KEY,
  EVENT_KINDS_KEY,
  MAX_EXTRA_ZONES,
  RUNWAY_EVENTS_KEY,
  type AgendaMode,
  type CalendarRange,
  type CalendarViewMode,
  type RangeBounds,
  type RunwayWindow,
  withShown,
} from "../../lib/calendarPrefs";
import { useHorizontalWheelShift } from "../../lib/useHorizontalWheelShift";
import { useSettledDate } from "../../lib/useSettledDate";
import { calendarNavKey, calendarUndoKey } from "../../lib/calendarNavKey";
import { readCharacterShortcuts } from "../../lib/keyboardPrefs";
import { isAnyDialogOpen } from "../../lib/useDialogLayer";
import { resolveRangeBounds } from "../../lib/calendarGeom";
import { formatDateLocal, weekdayName, monthAndYear } from "../../lib/format";
import {
  addDays,
  dayKey,
  draftEvent,
  eventDaySpan,
  ghostAfterRead,
  isDraftEvent,
  BIRTHDAY_CALENDAR_ID,
  isBirthdayOverlay,
  isMilestoneEvent,
  isModEvent,
  isOverlayEvent,
  isTaskEvent,
  MILESTONE_CALENDAR_ID,
  milestoneOverlayId,
  occurrenceKey,
  parseLocal,
  PINBOARD_CALENDAR_ID,
  startOfDay,
  startOfWeek,
  TASK_CALENDAR_ID,
  taskIdOfEvent,
  type DraftState,
  type LandedGhost,
} from "../../lib/calendar-layout";
import {
  deviceTimeZoneOrNull,
  milestoneColor,
  modColors,
  pinboardColor,
  sourceColors,
  sourceShapeIndex,
  birthdayColor,
  taskColor,
  useSameDateAcrossZones,
  useTheme,
  useUserTime,
} from "../../theme";
import { TaskEditor } from "../tasks/TaskEditor";
import { Callout, Skeleton, VisuallyHidden } from "../ui";
import { useNowTick } from "../../lib/useNowTick";
import { ZoneNotice, type ExtraZoneControls } from "../ZoneNotice";
import {
  accountHomeZone,
  applyZoneAdd,
  expireTripExtras,
  readTripExtras,
  tripExtrasAfter,
  writeTripExtras,
} from "../../lib/travelCheck";
import { EventMeetingDialog } from "../people/EventMeetingDialog";
import {
  CalendarEventPopover,
  type PopoverAsk,
  type PopoverEditing,
} from "./parts/CalendarEventPopover";
import { whenText } from "./parts/whenText";
import { CalendarHeader } from "./CalendarHeader";
import { CalendarsPopover } from "./CalendarsPopover";
import { WaitingButton } from "./parts/WaitingChanges";
import { markWaiting } from "../../lib/calendarEdit/waiting";
import { DeleteEventDialog } from "./edit/DeleteEventDialog";
import { EventEditor } from "./edit/EventEditor";
import { NewEventEditor, type CopyOf, type CreateHandover } from "./edit/NewEventEditor";
import { CalendarDialog } from "./edit/CalendarDialog";
import { CalendarFileDialog } from "./edit/CalendarFileDialog";
import { CopyOpening } from "./edit/CopyOpening";
import { QuickCreatePopover, type LeftDraft } from "./edit/QuickCreatePopover";
import { WriteNotices } from "./edit/WriteNotices";
import { MoveFlow } from "./edit/MoveFlow";
import { useMoveDrops } from "./edit/useMoveDrops";
import {
  chooseFile,
  dropMilestone,
  noteSeriesNotice,
  undoLatest,
  deleteUndoes,
  useDeleteDialog,
  useEventWrites,
  useMilestones,
  useMirrorReads,
  type PickedFile,
} from "./edit/useEventWrites";
import { overlayShown, sayAgain, useCalendarGesture } from "./useCalendarGesture";
import { useEventMenu } from "./useEventMenu";
import { AgendaView } from "./views/AgendaView";
import { RunwayBoard } from "./views/RunwayBoard";
import { TerminalRunway } from "./terminal/TerminalRunway";
import { newTaskDefaults, useRunwayModel } from "./views/runwayLogic";
import { WindowDialog } from "./views/runwayParts";
import { TimeGridView } from "./views/TimeGridView";
import { MonthView } from "./views/MonthView";
import { YearView } from "./views/YearView";
import { TerminalChrome } from "./terminal/TerminalChrome";
import { TerminalAgenda, TerminalDays } from "./terminal/TerminalAgenda";
import { useRegionLocale } from "../../kit/lib/region";
import { say, sayCount } from "../../kit/lib/words";

// The view switcher's order + the default for a fresh install. readView() clamps a persisted value to
// this set, so a value from a newer/older build never lands on a missing view.
const AVAILABLE_VIEWS: readonly CalendarViewMode[] = ["day", "week", "month", "year", "agenda"];
const DEFAULT_VIEW: CalendarViewMode = "month";

// Last-good data, kept in module scope so returning to the tab doesn't flash an empty grid before the
// mirror re-reads (mirrors FocusView's cache).
let cachedEvents: CalendarEvent[] = [];
let cachedOverview: CalendarOverview | null = null;
let cachedTasks: Task[] = [];
let cachedStacks: TaskStack[] = [];
let cachedArchived: Set<string> = new Set();
// The stretch of the mirror the view reads (#1047): PM keeps every event, so the view asks for the
// months around the cursor, and moves that stretch once the cursor nears an edge.
let cachedWindow: MonthWindow | null = null;
const WINDOW_BACK = 18;
const WINDOW_AHEAD = 18;
const WINDOW_MARGIN = 6;
// The months after the live band loaded from the calendars this session (`YYYY-MM`), kept across tab
// switches, so scrolling back to one doesn't fetch it again. A save or a Refresh forgets them, as a
// change there is only seen by loading them again.
const laterLoaded = new Set<string>();
// The months a load has been asked for and hasn't answered yet, so moving the cursor meanwhile
// doesn't ask for them again.
const laterPending = new Set<string>();
// How far past the visible months the view loads ahead, so scrolling on doesn't wait at each month.
const LATER_LEAD_MONTHS = 2;
// Nothing, as one list each, for what isn't on show: a new list each time would be news to its memos.
const NO_EVENTS: CalendarEvent[] = [];
const NO_SUGGESTIONS: GuestSuggestion[] = [];
// A quick-create draft whose box went with the tab, titled and with nothing sent (a click in the
// sidebar switches tabs, and a titled box stays through a click): it opens again on return. A task
// draft that can't open the box reopens in the task editor; an event draft with no calendar to go
// to stays here (this app session) until one can take events.
let leftQuick: LeftDraft | null = null;
const leaveQuick = (left: LeftDraft) => {
  leftQuick = left;
};

/** The guest box's lookup in People (#1224): the addresses of people whose name, nickname, former
 *  name, email or company holds what was typed, as suggestions. Only the address is ever sent to the
 *  calendar; the name is PM's, for the list. */
async function guestsFromPeople(query: string): Promise<GuestSuggestion[]> {
  const rows = await peopleGuestMatches(query, 6);
  return rows.map((r) => ({
    email: r.email,
    name: r.name,
    count: 0,
    source: "people" as const,
    detail: r.label,
  }));
}

/** How many days the grid shows for a view. Week is 7 by definition; Day is the user's chosen
 *  width (1-6). Anything else isn't a day grid. */
function windowDays(view: CalendarViewMode, dayCount: number): number {
  if (view === "week") return 7;
  if (view === "day") return dayCount;
  return 0;
}

/** Step the cursor by one period in the current view's units. The day grids move by a WHOLE
 *  window — 7 for Week, N for an N-day Day view — so ‹ and › page rather than nudge; the sideways
 *  swipe and ← → move as many days as Options chooses, one unless changed (`swipeDays`). */
function stepCursor(view: CalendarViewMode, cur: Date, dir: number, dayCount: number): Date {
  switch (view) {
    case "day":
      return addDays(cur, dir * windowDays(view, dayCount));
    case "week":
      return addDays(cur, 7 * dir);
    case "year":
      return new Date(cur.getFullYear() + dir, cur.getMonth(), 1);
    default: // month, agenda
      return new Date(cur.getFullYear(), cur.getMonth() + dir, 1);
  }
}

/** The period label shown between the nav arrows for each view. */
function viewLabel(view: CalendarViewMode, cur: Date, dayCount: number): string {
  switch (view) {
    case "day": {
      if (dayCount <= 1) {
        return `${weekdayName(cur)} ${formatDateLocal(cur)}`;
      }
      return `${formatDateLocal(cur)} – ${formatDateLocal(addDays(cur, dayCount - 1))}`;
    }
    case "week":
      // The window starts at the cursor, not at its Monday: the week is free to begin on any day
      // once you have swiped it sideways. "Today" is what snaps it back to a Monday.
      return `${formatDateLocal(cur)} – ${formatDateLocal(addDays(cur, 6))}`;
    case "year":
      return String(cur.getFullYear());
    default: // month, agenda
      return monthAndYear(cur);
  }
}

/** The visible date window for a view, used only to flag paging past the synced band. `end` is
 *  exclusive. Agenda is anchored/open-ended, so its window is just the anchor day — the hint then
 *  fires only when the anchor itself sits outside the mirror, not for a distant future event. */
function visibleRange(
  view: CalendarViewMode,
  cur: Date,
  dayCount: number,
): { start: Date; end: Date } {
  const day0 = startOfDay(cur);
  switch (view) {
    case "day":
      return { start: day0, end: addDays(day0, dayCount) };
    case "week":
      return { start: day0, end: addDays(day0, 7) };
    case "month":
      return {
        start: new Date(cur.getFullYear(), cur.getMonth(), 1),
        end: new Date(cur.getFullYear(), cur.getMonth() + 1, 1),
      };
    case "year":
      return {
        start: new Date(cur.getFullYear(), 0, 1),
        end: new Date(cur.getFullYear() + 1, 0, 1),
      };
    default: // agenda
      return { start: day0, end: addDays(day0, 1) };
  }
}

interface CalendarViewProps {
  /** Open a project's page — wired to the milestone overlay events, and to a synced event's linked
   *  milestone in its details. */
  onOpenProject?: (project: string) => void;
  /** Open a mod's tab — wired to the entries mods put on the calendar, the Pinboard's among them. */
  onOpenMod?: (view: ModView) => void;
  /** The mods a repeating event can be added to (addToMod.ts). Absent in the pop-out, which has no mod's
   *  tab to hand it to. */
  addToMod?: AddToMod;
  /** Open the Calendar in a window of its own (#1039). Absent in that window itself. */
  onPopOut?: () => void;
  /** Hold the calendar list in the header, as a "Calendars n/m" popover. Set by the pop-out, which has
   *  no sidebar; the main window keeps the list in its sidebar and gets no button. */
  rosterInHeader?: boolean;
  /** An event to show, from the search palette (#1047): the view moves to its day and opens its
   *  details. A new `nonce` shows it again. */
  reveal?: { event: CalendarEvent; nonce: number } | null;
  /** Called once `reveal` is taken, so the owner can drop it and a later visit doesn't jump. */
  onRevealTaken?: () => void;
  /** A new event to open in the full editor under this title, from the palette's Add an event: as
   *  `reveal`, taken once and a new `nonce` asks again. */
  add?: { title: string; at?: EventAt; said?: string; nonce: number } | null;
  onAddTaken?: () => void;
  /** An event to put at another time, after the person's yes in the Focus box, or back again from the
   *  assistant's list (#1447): done here as a drop is, with what a drop asks. Or a new one from there to
   *  delete again, which asks as Delete does. Taken once, as `add`. */
  asked?: { ask: EventAsk; nonce: number } | null;
  onAskedTaken?: () => void;
  /** Open a person in the People tab, from a name on the "Log who you met" card: the main window
   *  opens it itself, the pop-out asks the main window to (`showInMainWindow`). Without it the names
   *  are plain text. */
  onOpenPerson?: (uid: string) => void;
  /** The address book can be changed from this window: the main one. The pop-out opens the person. */
  changesPeople?: boolean;
  /** Open Settings at the time zone, from the notice that PM's "today" follows another zone. The
   *  pop-out has no Settings, so it gets the notice without the button. */
  onOpenTimeZoneSettings?: () => void;
}

/** How long a revealed event may take to be drawn before its details open over the grid instead
 *  (its months still loading, or a view that draws no piece of it, like the Year view). */
const REVEAL_WAIT_MS = 1500;

/** How far ↑ and ↓ scroll a list of days, in px: about two of its rows. */
const KEY_SCROLL_PX = 56;

/** How long an event the Focus box asked to move may take to be read. */
const ASKED_MOVE_WAIT_MS = 8000;

/** How long the cursor holds still before what's keyed on where it has got to (the months read, the
 *  later months loaded, the range hint) follows it: a fling or a held key makes one load, not one per
 *  month it passed, and the strips above the grid change at rest, not under the fingers. */
const CURSOR_SETTLE_MS = 250;

export function CalendarView({
  onOpenProject,
  onOpenMod,
  addToMod,
  onPopOut,
  rosterInHeader = false,
  reveal,
  onRevealTaken,
  add,
  onAddTaken,
  asked,
  onAskedTaken,
  onOpenPerson,
  changesPeople = false,
  onOpenTimeZoneSettings,
}: CalendarViewProps) {
  const { system, accent, colorblind } = useTheme();
  // `deviceZone` is the zone every view here is drawn in, re-read each minute and on focus (#1172).
  const { coords, deviceZone } = useUserTime();
  const [overview, setOverview] = useState<CalendarOverview | null>(() => cachedOverview);
  const [events, setEvents] = useState<CalendarEvent[]>(() => cachedEvents);
  // Read, drawn where one was just dropped, and moved, beside the other writes (#1362).
  const { milestones, moving: movingMilestones, load: loadMilestones } = useMilestones();
  const overlays = useCalendarOverlays();
  const birthdays = useBirthdays();
  const [tasks, setTasks] = useState<Task[]>(() => cachedTasks);
  const [stacks, setStacks] = useState<TaskStack[]>(() => cachedStacks);
  const [archived, setArchived] = useState<Set<string>>(() => cachedArchived);
  // The Runway's named windows (user content, in the encrypted `calendar_ui` blob).
  const [windows, setWindows] = useState<RunwayWindow[]>(() => readRunwayWindows());
  // The one window dialog (null = closed): a new window from the top bar's add button, or an existing
  // one from its column's heading on either Runway.
  const [windowEdit, setWindowEdit] = useState<{ window: RunwayWindow | null } | null>(null);
  // The one task editor this tab owns (null = closed): an existing task opened from the tasks
  // overlay, or a new one with its starting values (New task in the top bar). The board's own
  // editor serves only a card's ✎.
  // `fromQuick`: the editor opened from quick create's More options on Task, whose box is gone, so
  // focus goes back to the add button when it closes (as the event editor's does).
  const [taskEditing, setTaskEditing] = useState<
    { task: Task } | { defaults: Partial<TaskInput>; fromQuick?: true } | null
  >(null);
  const [hidden, setHidden] = useState<Set<string>>(() => readHidden());
  const [view, setView] = useState<CalendarViewMode>(() => readView(AVAILABLE_VIEWS, DEFAULT_VIEW));
  const [textTable, setTextTable] = useState(readTextTable);
  // Month and Year in the colour of each day's mood: a choice in Options, off at first.
  const moodDays = useMoodDays();
  const [showMoods, setShowMoods] = useState(readShowMoods);
  const tintOf = useMoodTint(moodDays, showMoods);
  const [agendaMode, setAgendaMode] = useState<AgendaMode>(() => readAgendaMode());
  // What Options can hide, remembered on this device: the Agenda's done items (Runway and List), all
  // but the all-day events (All | All-day, in Month, Year, the List and the Runway's strips) and the
  // Runway's strips themselves (a busy calendar can push its tasks out of sight). Nothing is hidden
  // by default.
  const [hideDone, setHideDone] = useState(readAgendaHideDone);
  const [eventKinds, setEventKinds] = useState<EventKinds>(readEventKinds);
  const [showEvents, setShowEvents] = useState(readRunwayShowEvents);
  // The moment hiding done items counts from: a task finished at or after it stays on the Runway, struck
  // through, so one ticked while hiding doesn't vanish under the pointer or drop focus. Set afresh
  // when you arrive at the Agenda, change its layout, or untick Show done; it keys on the task's
  // `completed_at`, so the editor's status select and the other window behave as the tick does.
  // Adjusted during render (React's pattern for state derived from other state), so the first frame
  // of a new arrival already holds the new cutoff and nothing flashes.
  const doneKey = `${view === "agenda"}:${agendaMode}:${hideDone}`;
  const [doneKeyWas, setDoneKeyWas] = useState(doneKey);
  const [doneCutoff, setDoneCutoff] = useState(() => new Date());
  if (doneKeyWas !== doneKey) {
    setDoneKeyWas(doneKey);
    setDoneCutoff(new Date());
  }
  const region = useRegionLocale();
  const [range, setRange] = useState<CalendarRange>(() => readRange());
  // Extra gutter timezones + any custom Work/Day hour windows (both per-device view prefs).
  const [zones, setZones] = useState<string[]>(() => readZones());
  // The gutter's extra columns, less one that is now this computer's own zone (after a trip there),
  // which the local column already shows. Only the drawing drops it: the zone menu edits the whole
  // saved list (`savedZones` below), so the zone comes back on the way home.
  const shownZones = useMemo(() => gutterZones(zones, deviceZone), [zones, deviceZone]);
  const [customBounds, setCustomBounds] = useState<Partial<Record<CalendarRange, RangeBounds>>>(
    () => readRangeBounds(),
  );
  // Where the calendar opens: today, or wherever it was left. Read once at mount — flipping the
  // setting later should change the NEXT open, not teleport the view out from under you.
  const [cursor, setCursor] = useState<Date>(() => {
    // `openOn` is the whole of "remember where I was", start day included: Week view's leftmost
    // column IS the cursor's day, so restoring the cursor restores the shape for free.
    if (readOpenOn() === "last") return readCursorDay() ?? new Date();
    // With remembering OFF, Week view opens on the ordinary Monday-to-Sunday week containing today —
    // the same shape `Today` snaps to. #558 dropped this snap from the seed while making the window
    // day-steppable and replaced it with nothing, so the seed fell through to a bare `new Date()`
    // and the leftmost column became *today* on every mount. Restoring the snap is the fix; a
    // remembered start day is NOT, because it re-shapes the week for someone who has switched
    // remembering off (see calendarPrefs' note on the deleted `pm.calendar.weekStart`).
    if (view === "week") return startOfWeek(new Date());
    return new Date();
  });
  // How wide the Day view is (1-6). Week is always 7.
  const [dayCount, setDayCount] = useState<number>(readDayCount);
  // The cursor once it has stopped moving (the first move of a burst at once): what loads, and what
  // the range hint says, are keyed on this. The header's label and the grids keep the live cursor.
  const settledCursor = useSettledDate(cursor, CURSOR_SETTLE_MS);
  // This computer's zone changed under the open calendar (a trip, or the clock set by hand, #1172):
  // the day on screen stays the same DATE, now midnight in the new zone, where the old instant could
  // read as the day before. The new cursor also recomputes everything drawn from it (the grid's days,
  // the header's label, the events loaded); the body's key below redraws the rest.
  useSameDateAcrossZones(deviceZone, setCursor);
  // Persist the cursor on every MOVE, whatever the openOn setting says — so turning "where I left
  // off" on works from that moment rather than only after the next navigation.
  //
  // Skipping the first run matters: this effect also fires on mount, and in the default
  // `openOn: 'today'` mode the mount value is simply today — so merely opening the Calendar tab
  // stamped today over the day the user had actually left, and "where I left off" could only ever
  // restore the last tab visit rather than the last place they navigated to.
  const cursorWritten = useRef(false);
  useEffect(() => {
    if (!cursorWritten.current) {
      cursorWritten.current = true;
      return;
    }
    writeCursorDay(cursor);
  }, [cursor]);
  const [loading, setLoading] = useState(cachedOverview === null);
  // Whether a read of this view's own has come back, not only the overview kept from before.
  const [overviewRead, setOverviewRead] = useState(false);
  const [syncing, setSyncing] = useState(false);
  // The polite live region's words: "Moving …", "Put back.", why it can't move, and Refresh's start
  // and finish. Declared up here, before `onRefresh`: a `useCallback` whose deps name `announce` would
  // otherwise read it before its `const` runs and throw at render.
  const [said, setSaid] = useState("");
  const announce = useCallback((text: string) => setSaid((was) => sayAgain(was, text)), []);
  const [error, setError] = useState<string | null>(null);
  const [eventsFailed, setEventsFailed] = useState(false);
  const aliveRef = useRef(true);
  const now = useNowTick();

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // A quick create that saved: its ghost (the new event as it was typed) stays until a read of the
  // mirror that started after the save has landed, so the event doesn't blink out between the box
  // closing and its row arriving (`ghostAfterRead`).
  const [landed, setLanded] = useState<LandedGhost | null>(null);
  const readsStarted = useRef(0);
  // The same for a saved TASK, kept apart: it is cleared by a tasks read and counted against that
  // read's own counter (`tasksRead`), never by an events read.
  const [landedTask, setLandedTask] = useState<LandedGhost | null>(null);
  // The months of the mirror read (#1047): around the cursor, moved once it nears an edge. A ref
  // beside the state, as the read below must stay one function (`useMirrorReads`).
  const [loadWindow, setLoadWindow] = useState<MonthWindow>(
    () => cachedWindow ?? windowAround(cursor, WINDOW_BACK, WINDOW_AHEAD),
  );
  const windowRef = useRef(loadWindow);
  const readEvents = useCallback(() => {
    readsStarted.current += 1;
    return listAllCalendarEvents(windowRead(windowRef.current));
  }, []);
  const applyEvents = useCallback((evts: CalendarEvent[]) => {
    // A read that brought the same rows keeps the list there was, so nothing is worked out again
    // (`keepSame`; so do the reads below).
    cachedEvents = keepSame(cachedEvents, evts);
    setEvents(cachedEvents);
    setEventsFailed(false);
    // Only the newest read started is applied, so this is it.
    const started = readsStarted.current;
    setLanded((l) => ghostAfterRead(l, started));
  }, []);
  const eventsReadFailed = useCallback(() => {
    // Keep the last-good events; a read failure is transient. Flag it only when we have nothing to
    // show, so the empty grid isn't mistaken for "no events".
    if (cachedEvents.length === 0) setEventsFailed(true);
  }, []);
  // Only the newest read applies (an older in-flight one, e.g. a focus refresh, can't overwrite a
  // newer one that resolved first), and each is marked, so rows a delete hid are shown again only
  // by a read that knows how it ended. A delete that settles reads again.
  const loadEvents = useMirrorReads(readEvents, applyEvents, eventsReadFailed);

  // What's on show nearing an edge of the months read moves them, and reads the new stretch. The
  // visible range, not the cursor: a Year view shows months up to eleven away from it.
  useEffect(() => {
    const visible = visibleRange(view, settledCursor, dayCount);
    setLoadWindow((w) =>
      nextWindow(w, visible, settledCursor, WINDOW_BACK, WINDOW_AHEAD, WINDOW_MARGIN),
    );
  }, [view, settledCursor, dayCount]);
  useEffect(() => {
    if (windowRef.current === loadWindow) return;
    windowRef.current = loadWindow;
    cachedWindow = loadWindow;
    void loadEvents();
  }, [loadWindow, loadEvents]);

  // Months after the live band load from the calendars as the view reaches them (Bobby: "lazy
  // loading and only loading when we scroll to it"): the visible months and a couple after, once a
  // session. The backend tells every view when they've landed (`calendar://synced`). `laterEpoch`
  // moves when a save or a Refresh forgets what was loaded, so the months on screen load again.
  const [later, setLater] = useState<LaterLoad>("idle");
  const [laterEpoch, setLaterEpoch] = useState(0);
  const forgetLater = useCallback(() => {
    laterLoaded.clear();
    setLaterEpoch((n) => n + 1);
  }, []);
  const mirrorEnd = overview?.mirror_end ?? null;
  const anySelected = overview?.calendars.some((c) => c.selected) ?? false;
  useEffect(() => {
    if (mirrorEnd === null || !anySelected) return;
    const { start, end } = visibleRange(view, settledCursor, dayCount);
    const lead = new Date(end.getFullYear(), end.getMonth() + LATER_LEAD_MONTHS, 1);
    const known = new Set([...laterLoaded, ...laterPending]);
    const need = laterToLoad({ start, end: lead }, mirrorEnd, known);
    if (!need) {
      // Nothing to ask for: done, unless an earlier ask for these months is still out.
      if (laterPending.size === 0) setLater((s) => (s === "loading" ? "idle" : s));
      return;
    }
    for (const m of need.months) laterPending.add(m);
    setLater("loading");
    // The answer lands whether or not the cursor has moved on meanwhile: those months are loaded
    // either way, and the hint says how the last ask went.
    void loadCalendarMonths(need.from, need.to)
      .then(() => {
        for (const m of need.months) laterLoaded.add(m);
        return "idle" as const;
      })
      .catch(() => "failed" as const)
      .then((done) => {
        for (const m of need.months) laterPending.delete(m);
        if (aliveRef.current) setLater(done);
      });
  }, [mirrorEnd, anySelected, view, settledCursor, dayCount, laterEpoch]);

  // The one global task list (PA-1), its stacks and which projects are archived: the Runway's cards
  // and the tasks overlay. Each keeps its last-good value on a failed read, as the milestones do.
  // Only the newest read applies, so a burst of `tasks://changed` can't land an older list last.
  // The three are applied TOGETHER once all have landed, so a task of an archived project is never
  // drawn for a moment before the archived names arrive, and a saved task's ghost gives way (below)
  // in the very render that brings its chip.
  const tasksRead = useRef(0);
  const loadTasks = useCallback(async () => {
    const n = ++tasksRead.current;
    const [ts, ss, names] = await Promise.all([
      listTasks(null).catch(() => null),
      listTaskStacks().catch(() => null),
      listArchivedProjects().catch(() => null),
    ]);
    if (!aliveRef.current || n !== tasksRead.current) return;
    if (ts) {
      cachedTasks = keepSame(cachedTasks, ts);
      setTasks(cachedTasks);
    }
    if (ss) {
      cachedStacks = keepSame(cachedStacks, ss);
      setStacks(cachedStacks);
    }
    if (names) {
      if (!sameData([...cachedArchived], [...new Set(names)])) cachedArchived = new Set(names);
      setArchived(cachedArchived);
    }
    // A read that started after the save brings the saved task's chip, so its ghost goes with this
    // same update; a failed tasks read brings nothing, so the ghost must not wait on it for good.
    setLandedTask((l) => (ts ? ghostAfterRead(l, n) : null));
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const ov = await calendarOverview();
      if (!aliveRef.current) return;
      cachedOverview = keepSame(cachedOverview, ov);
      setOverview(cachedOverview);
    } catch {
      // Keep the last-good overview.
    } finally {
      if (aliveRef.current) {
        setLoading(false);
        setOverviewRead(true);
      }
    }
  }, []);

  // A save or delete (#884) rewrote part of the mirror: re-read the events. The event comes from the
  // backend, so a delete that settles after a tab switch still refreshes the view it lands on.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    // Milestones too: a linked one takes its date from its event, so moving the event moves it. A
    // save may have put an event (or a repeating one's occurrences) in months after the live band,
    // which only loading them again shows.
    void onCalendarWriteLanded(() => {
      void loadEvents();
      void loadMilestones();
      forgetLater();
    })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [loadEvents, loadMilestones, forgetLater]);

  // A sync or the change check wrote events (a change made in Google, say): re-read, so the
  // open calendar shows it without waiting for a focus change. The overview too, for "synced".
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void onCalendarSynced(() => {
      void loadEvents();
      void loadOverview();
      void loadMilestones();
    })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [loadEvents, loadOverview, loadMilestones]);

  // Initial load, and re-read the mirror when the window regains focus (the app-level poll or another
  // surface may have refreshed it while we were away).
  useEffect(() => {
    void loadOverview();
    void loadEvents();
    void loadMilestones();
    void loadTasks();
    // Re-read EVERYTHING on focus — events, overview, milestones AND the tasks (`useCalendarOverlays`
    // does the same for the mods' entries). The background poll can have shifted the synced band,
    // added a calendar, or changed the last-sync time while we were away, and milestone/task edits
    // happen in other tabs (which unmount this one), so refreshing events alone would leave the range
    // hint, source colours, "synced" label, overlays and the Runway stale.
    const onFocus = () => {
      void loadEvents();
      void loadOverview();
      void loadMilestones();
      void loadTasks();
      setWindows((was) => keepSame(was, readRunwayWindows()));
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadOverview, loadEvents, loadMilestones, loadTasks]);

  // Any task write, from any surface (this tab's Runway, the editor, the pinboard's list, a project
  // rename), fires `tasks://changed`: read the list again. The milestones too: a date moved in
  // another window (the pop-out Calendar) says so this way.
  useEffect(
    () =>
      subscribeUntilCleanup(() =>
        onTasksChanged(() => {
          void loadTasks();
          void loadMilestones();
        }),
      ),
    [loadTasks, loadMilestones],
  );

  const onRefresh = useCallback(async () => {
    setSyncing(true);
    setError(null);
    // The button is an icon that only spins, so say it in the live region (WCAG 4.1.3): the start
    // here, the finish below. A failure is said by the alert strip, which shows `error`.
    announce(say("Refreshing your calendars…"));
    // The months after the live band are read again too: a sync only fetches the live band.
    forgetLater();
    try {
      await syncCalendar();
      await Promise.all([loadEvents(), loadOverview(), loadMilestones(), loadTasks()]);
      if (aliveRef.current) announce(say("Calendars refreshed"));
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (aliveRef.current) setSyncing(false);
    }
  }, [loadEvents, loadOverview, loadMilestones, loadTasks, forgetLater, announce]);

  // The visibility TOGGLES live in the sidebar block (one control, one home), so this view mostly
  // reads the set — but the sidebar is mounted right beside it, so a tick there has to land here
  // without a remount. writeHidden announces on the app-wide signal; follow it. A tick in the OTHER
  // window arrives the same way: followStoredPrefs re-reads the shared store and fires it here.
  useEffect(() => {
    const sync = () => {
      setHidden(readHidden());
      // The Runway's windows follow too (they were re-read on window focus only): a New window saved
      // from a stale list would write the other window's new window away.
      // (Kept as the same list when unchanged, so a calendar tick doesn't rebuild the Runway.)
      const next = readRunwayWindows();
      setWindows((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      // General → Reset shows everything again through this signal (primitives, so a read that
      // changes nothing re-renders nothing).
      setHideDone(readAgendaHideDone());
      setEventKinds(readEventKinds());
      setShowEvents(readRunwayShowEvents());
    };
    window.addEventListener("pm:settings-changed", sync);
    return () => window.removeEventListener("pm:settings-changed", sync);
  }, []);
  // The one place this view writes the set: the pop-out's header popover (`rosterInHeader`), which
  // has no sidebar. Same toggle as the sidebar's, through the shared helper.
  const onToggleCalendar = useCallback(
    (ids: readonly string[], shown: boolean) => {
      const next = withShown(hidden, ids, shown);
      setHidden(next);
      writeHidden(next); // announces, so the other window follows
    },
    [hidden],
  );

  const onViewChange = useCallback((v: CalendarViewMode) => {
    setView(v);
    writeView(v);
  }, []);

  const onAgendaModeChange = useCallback((m: AgendaMode) => {
    setAgendaMode(m);
    writeAgendaMode(m);
  }, []);
  // The write is outside the state updater: it announces to the other window, and an updater must be
  // pure (StrictMode runs it twice).
  const onToggleHideDone = useCallback(() => {
    const next = !hideDone;
    setHideDone(next);
    writeAgendaHideDone(next);
  }, [hideDone]);
  const onEventKindsChange = useCallback((kinds: EventKinds) => {
    setEventKinds(kinds);
    writeEventKinds(kinds);
  }, []);
  const onToggleEvents = useCallback(() => {
    const next = !showEvents;
    setShowEvents(next);
    writeRunwayShowEvents(next);
  }, [showEvents]);
  // The Runway is on screen: Agenda in its board layout. It always runs from today, so paging,
  // the date label and the out-of-range hint have nothing to say there.
  const runwayShown = view === "agenda" && agendaMode === "runway";
  // Month and Year (the single-period tables too) run their periods down the screen, so ↑ and
  // ↓ page them as ← and → do; Week, Day and the Agenda keep ↑ and ↓ for their own scrolling.
  const pagesVertically = view === "month" || view === "year";

  const onWindowsChange = useCallback((next: RunwayWindow[]) => {
    setWindows(next);
    writeRunwayWindows(next);
  }, []);

  const onRangeChange = useCallback((r: CalendarRange) => {
    setRange(r);
    writeRange(r);
  }, []);

  const onZonesChange = useCallback((next: string[]) => {
    setZones(next);
    writeZones(next);
  }, []);

  // Trip extras take themselves away once this computer keeps their clocks (you switched it to
  // Paris): a hidden extra would hold a slot and come back as a surprise column on the way home. Run
  // wherever the zones are drawn (this tab and the pop-out), on each new zone list and each move of
  // the computer's zone. The person's own zones are never touched (travel check §2.2). A trip zone
  // no longer saved (the zone menu removed it) is forgotten here too, so adding it again by hand
  // makes it the person's own. The zones are written before the trip list, here and on an add, so
  // the other window never reads a trip zone that isn't saved.
  useEffect(() => {
    const expired = expireTripExtras(zones, readTripExtras(), deviceZone);
    if (!expired) return;
    writeZones(expired.extras);
    writeTripExtras(expired.trip);
    setZones(expired.extras);
  }, [zones, deviceZone]);

  // Add a zone PM offers (keep home, §3) as an extra column, recorded as a trip extra so it takes
  // itself away when the computer is back on its clocks. `replace` is the visible extra the person
  // picked; with none, a free slot or a saved extra nobody can see (`applyZoneAdd`).
  const onAddTripZone = useCallback(
    (zone: string, replace?: string) => {
      const next = applyZoneAdd(zone, zones, deviceZone, replace);
      if (!next.includes(zone)) return;
      setZones(next);
      writeZones(next);
      writeTripExtras(tripExtrasAfter(readTripExtras(), next, zone));
    },
    [zones, deviceZone],
  );

  // The pop-out and the main window share this storage but each keeps its own copy, so a zone added
  // in one would be overwritten by the other's next change. Follow `storage` events and re-read;
  // a webview that doesn't deliver them between windows is covered by re-reading when this window
  // regains focus or becomes visible, which is when it is next looked at. Stays in localStorage,
  // not calendar_ui: it is per-device view state (storedPrefs.test.ts pins that). What Options hides
  // is the same kind of state and follows the same way, so a Reset or a tick in the other window
  // reaches an already-open one, and its next tick can't flip a stale value.
  useEffect(() => {
    const reread = () => {
      const next = readZones();
      // The same list keeps the same state, so a focus change doesn't re-render the grid.
      setZones((prev) =>
        prev.length === next.length && prev.every((z, i) => z === next[i]) ? prev : next,
      );
      // Primitives, so a read that changes nothing re-renders nothing.
      setHideDone(readAgendaHideDone());
      setEventKinds(readEventKinds());
      setShowEvents(readRunwayShowEvents());
    };
    const followed = [ZONES_KEY, HIDE_DONE_KEY, EVENT_KINDS_KEY, RUNWAY_EVENTS_KEY];
    const onStorage = (e: StorageEvent) => {
      // A null key is storage being cleared.
      if (e.key === null || followed.includes(e.key)) reread();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reread();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", reread);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", reread);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const onBoundsChange = useCallback((r: CalendarRange, bounds: RangeBounds | null) => {
    setCustomBounds((prev) => {
      const next = { ...prev };
      if (bounds) next[r] = bounds;
      else delete next[r];
      writeRangeBounds(next);
      return next;
    });
  }, []);

  const onPrev = useCallback(
    () => setCursor((c) => stepCursor(view, c, -1, dayCount)),
    [view, dayCount],
  );
  const onNext = useCallback(
    () => setCursor((c) => stepCursor(view, c, 1, dayCount)),
    [view, dayCount],
  );
  // Today re-snaps as well as re-dates. After swiping the week onto a Wednesday start, "Today"
  // should give back the ordinary Monday-Sunday week that contains today, not a Wednesday one that
  // happens to include it — otherwise there is no way back to the conventional grid.
  const onToday = useCallback(
    () => setCursor(view === "week" ? startOfWeek(new Date()) : new Date()),
    [view],
  );
  // One step of a sideways swipe, or of ← and →, in the direction of travel: in the day grids by the
  // days Options chooses (`swipeDays`, read at the step), so the two always go the same distance
  // (Atlas, 30-12-2026); anywhere else a period. ‹ and › page the whole view.
  const onStep = useCallback(
    (dir: number) => {
      const shown = windowDays(view, dayCount);
      setCursor((c) =>
        shown > 0 ? addDays(c, dir * swipeDays(shown)) : stepCursor(view, c, dir, dayCount),
      );
    },
    [view, dayCount],
  );
  const onPickDate = useCallback((d: Date) => setCursor(d), []);
  // Drilling from the Year view: jump to that day and open the Day view.
  const onSelectYearDay = useCallback(
    (d: Date) => {
      setCursor(d);
      onViewChange("day");
    },
    [onViewChange],
  );
  // The scrolling Month/Year views report the period filling the pane so the header label tracks the
  // scroll. The views guard against re-scrolling on the cursor change they just caused (no loop).
  const onFocusDate = useCallback((d: Date) => setCursor(d), []);

  // Whether the event popover is open: it isn't a Modal, so the dialog registry can't see it, and ←
  // paging the grid under an open popover leaves it pointing at an event no longer on screen.
  const popoverOpenRef = useRef(false);
  // The event popup that's open, anchored at the clicked element's rect (null = closed).
  // `pickProject`: opened from the right-click menu to choose its project.
  const [eventPopup, setEventPopup] = useState<{
    ev: CalendarEvent;
    anchor: DOMRect;
    pickProject?: boolean;
  } | null>(null);
  // The event "Log who you met" was asked on (from its details or its right-click menu): the card
  // opens over the calendar, in the main window and in the pop-out alike.
  const [metEvent, setMetEvent] = useState<CalendarEvent | null>(null);
  useEffect(() => {
    popoverOpenRef.current = eventPopup !== null;
  }, [eventPopup]);
  const popoverOpen = useCallback(() => popoverOpenRef.current, []);
  // The popover's own close, which hands focus back as its Escape does (it fills this in).
  const popoverCloseRef = useRef<(() => void) | null>(null);

  // A new event being made (#884, C10): its starting fields and calendar, and where: the full editor,
  // or quick create under the add button (`anchor`, its rect), which More options turns into
  // the full editor carrying its draft (`handover`), and which opens again on a draft that went with
  // the tab (`resume`). From a click or drag on the grid (C17), quick create opens beside the slot
  // (`beside`), and a dragged range is the user's own time (`timeTouched`). A copy (Duplicate, C18c)
  // opens the full editor on the original's fields, and says what it left out (`copy`; `from`: the
  // original's row, whose chip takes focus back when the editor closes). Null = closed.
  const [creating, setCreating] = useState<{
    seed: EditorFields;
    calendarId: string;
    mode: "quick" | "full";
    anchor: DOMRect | null;
    handover?: CreateHandover;
    resume?: LeftDraft;
    beside?: boolean;
    timeTouched?: boolean;
    copy?: CopyOf & { from: string };
    /** The line in the Focus box it came from (#1447). */
    said?: string;
  } | null>(null);
  // The event being read from Google for a copy (Duplicate, C18c): null = none.
  const [copying, setCopying] = useState<CalendarEvent | null>(null);
  // The open surface's way to bring its title into focus: New event again, or a click on the
  // ghost, focuses it, never replaces it.
  const focusCreateRef = useRef<(() => void) | null>(null);
  // The top bar's add button (its main part), which is there in every view, with or without a Google
  // account: quick create opens under it, and focus goes back to it when that closes, or when
  // anything that came from it does, so focus never falls to the page.
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const focusBackToCreate = useCallback(() => createButtonRef.current?.focus(), []);
  const calendarRootRef = useRef<HTMLDivElement>(null);
  // Quick create's draft as it's typed, and how far it has got, for the ghost on the grid. The ref is
  // for its close, which turns the last of it into the ghost that waits for the saved row.
  const [quickDraft, setQuickDraft] = useState<{
    draft: EditorFields;
    calendarId: string;
    state: DraftState;
  } | null>(null);
  const quickDraftRef = useRef(quickDraft);
  const onQuickDraft = useCallback((draft: EditorFields, calendarId: string, state: DraftState) => {
    quickDraftRef.current = { draft, calendarId, state };
    setQuickDraft(quickDraftRef.current);
  }, []);
  // Where a new event can go. With no account PM can edit nothing offers one (the add button makes a task);
  // with one but no calendar to take an event, what offers it says why.
  const targets = useMemo(() => (overview ? createTargets(overview) : null), [overview]);
  const canTakeEvents = overview?.accounts.some((a) => isEditableProvider(a.provider)) ?? false;
  // A calendar file being brought in (#1493): picked first, in the system's own window, so nothing of
  // PM's shows behind it and a pick called off leaves no trace.
  const [fileIn, setFileIn] = useState<PickedFile | null>(null);
  /** The calendar whose name, colour and sharing are open, or the account a new one is for (#1724). */
  const [managed, setManaged] = useState<Managed | null>(null);
  const choosingFile = useRef(false);
  const bringInFile = useCallback(async () => {
    if (choosingFile.current) return;
    choosingFile.current = true;
    const picked = await chooseFile();
    choosingFile.current = false;
    if (picked && aliveRef.current) setFileIn(picked);
  }, []);
  // What the zone strip needs to offer a column (keep home): the saved zones, this computer's, and
  // "home" from the first Google account's primary calendar. The tab draws only a skeleton until
  // the first read of the calendar list lands, so the offer never names the zone left and then the
  // Google one; with no list after that (the read failed), it falls back to the trip's home. Once
  // answered, focus goes to the zone row over the hours, where the answer shows (the offer shows
  // only where it is drawn), or, should it be missing, to the header's first control.
  const accountHome = overview ? accountHomeZone(overview.accounts, overview.calendars) : null;
  const extraZones = useMemo<ExtraZoneControls>(
    () => ({
      saved: zones,
      local: deviceZone,
      accountHome,
      onAdd: onAddTripZone,
      onAnswered: () => {
        const root = calendarRootRef.current;
        (
          root?.querySelector<HTMLElement>("[data-zone-row]") ??
          root?.querySelector<HTMLElement>("header button")
        )?.focus();
      },
    }),
    [zones, deviceZone, accountHome, onAddTripZone],
  );
  const createReason = overview && targets ? createReasonFor(overview, targets) : null;
  // The day something new from the top bar starts on, an event or a task: today when today is on
  // screen (always, on the Runway), else the day the view is on.
  const dayToAddOn = useCallback(
    (now: Date): Date => {
      if (runwayShown) return now;
      const { start, end } = visibleRange(view, cursor, dayCount);
      const today = startOfDay(now).getTime();
      return today >= start.getTime() && today < end.getTime() ? now : cursor;
    },
    [runwayShown, view, cursor, dayCount],
  );
  // New event and `c` open the full editor; Quick event or task and Shift+C quick create under the
  // add button (as Google's keys do). Either starts on the calendar last created in (else the
  // primary), at the next half hour on today, else at 09:00 (`dayToAddOn`), for the account's own
  // default length; quick create's is an hour from the next quarter (Atlas, 30-12-2026). Shift+C
  // comes here only with the mouse off the grid (`createHere`). Times are this computer's; without its zone, the calendar's (and then nothing can
  // be saved, which they say).
  const startCreate = useCallback(
    (mode: "quick" | "full", title = "", at?: EventAt, said?: string) => {
      // Says whether an editor is open now, for the palette's request below.
      if (creating) {
        focusCreateRef.current?.();
        return true;
      }
      if (!overview || !targets) return false;
      const target = defaultTarget(targets, readLastCreate());
      if (!target) return false;
      const anchor =
        mode === "quick" ? (createButtonRef.current?.getBoundingClientRect() ?? null) : null;
      const now = new Date();
      const day = dayToAddOn(now);
      const zone = deviceTimeZoneOrNull() ?? target.calendar.time_zone ?? null;
      // A saved event's ghost still waiting for its row gives way to the new one.
      setLanded(null);
      setLandedTask(null);
      setCreating({
        seed: {
          ...(at && zone
            ? slotSeed(
                newAt(at, dayKey(startOfDay(now)), lengthFor(overview, target) / 60_000),
                now,
                // The zone the line names, so the form shows the times as they were typed.
                zoneOf(at) ?? zone,
              )
            : mode === "quick"
              ? newEventSeed(dayKey(startOfDay(day)), now, zone, DEFAULT_LENGTH_MS, QUARTER_HOUR)
              : newEventSeed(dayKey(startOfDay(day)), now, zone, lengthFor(overview, target))),
          summary: title,
        },
        calendarId: target.calendar.id,
        mode: anchor ? mode : "full",
        anchor,
        said,
      });
      return true;
    },
    [creating, overview, targets, dayToAddOn],
  );

  // The palette's Add an event is New event with a title. The overview kept from before may still
  // say nothing takes an event (editing turned on in Settings a moment ago), so the request is only
  // given up once this view's own read is in, with the New event button's words for why.
  const addNonce = add?.nonce;
  const addRef = useRef({ add, onAddTaken });
  addRef.current = { add, onAddTaken };
  const addDone = useRef<number | null>(null);
  useEffect(() => {
    const { add: asked, onAddTaken: taken } = addRef.current;
    if (!asked || addDone.current === asked.nonce) return;
    if (!startCreate("full", asked.title, asked.at, asked.said)) {
      if (!overviewRead) return;
      const why = overview && targets ? createReasonFor(overview, targets) : null;
      if (why) noteSeriesNotice(why);
    }
    addDone.current = asked.nonce;
    taken?.();
  }, [addNonce, startCreate, overviewRead, overview, targets]);

  // Quick create closed: when it saved, its last draft stays drawn until a read that started after
  // the save lands (one starts now: the read the save itself set off may have begun before it).
  // A timed event saved while All-day is filtering the view won't show once its ghost gives way to
  // its row, so say so (a ref: the filter's state is worked out further down).
  const kindsActiveRef = useRef(false);
  const onTimedSaved = useCallback(
    (timed: boolean) => {
      if (timed && kindsActiveRef.current) {
        announce(say("Saved. Timed events are hidden while All-day is on."));
      }
    },
    [announce],
  );
  const onQuickClose = useCallback(
    (saved: boolean, kind?: "event" | "task") => {
      const last = quickDraftRef.current;
      if (saved && kind === "task") {
        // The task's chip arrives with the read that follows (a local read straight after a local
        // insert; `tasks://changed` does the same), so the box's last draft stays drawn as a "saved"
        // ghost until a read that started after this save has applied (`loadTasks`), the way a saved
        // event's does. A planned day that has passed draws on today until the task is done, so the
        // ghost goes where the chip will land; with Tasks hidden nothing draws, so no ghost.
        const todayKey = dayKey(startOfDay(new Date()));
        const days = last ? taskDaysOf(last.draft.time) : null;
        const title = last?.draft.summary.trim() ?? "";
        const tasksHidden = hidden.has(TASK_CALENDAR_ID);
        const ev =
          last && !tasksHidden
            ? draftEvent(taskGhostFields(last.draft, todayKey), TASK_CALENDAR_ID, "saved")
            : null;
        // Set before the read starts, so the read that follows is the one that counts as after.
        setLandedTask(ev ? { ev, after: tasksRead.current } : null);
        void loadTasks();
        announce(taskAddedAnnouncement(title, days, tasksHidden, todayKey));
        quickDraftRef.current = null;
        setQuickDraft(null);
        setCreating(null);
        return;
      }
      const ev = saved && last ? draftEvent(last.draft, last.calendarId, "saved") : null;
      if (ev) {
        setLanded({ ev, after: readsStarted.current });
        void loadEvents();
        onTimedSaved(!ev.all_day);
      }
      quickDraftRef.current = null;
      setQuickDraft(null);
      setCreating(null);
    },
    [loadEvents, loadTasks, announce, hidden, onTimedSaved],
  );
  // More options: the full editor carries on with quick create's draft; nothing is sent.
  const onQuickMore = useCallback((handover: CreateHandover) => {
    quickDraftRef.current = null;
    setQuickDraft(null);
    setCreating((c) => (c ? { ...c, mode: "full", anchor: null, handover } : c));
  }, []);
  // More options on Task: the task editor opens on the box's title and plan days, nothing saved.
  const onQuickTaskMore = useCallback((defaults: Partial<TaskInput>) => {
    quickDraftRef.current = null;
    setQuickDraft(null);
    setCreating(null);
    setTaskEditing({ defaults, fromQuick: true });
  }, []);

  // Back on the calendar after a titled quick create went with the tab (`leftQuick`): the box opens
  // again on that draft, on its calendar while that can still take an event (else the usual one). It
  // opens with what's known at once (the overview kept from before), as the box did.
  // When the box can't open (editing turned off, the calendar gone), a TASK draft
  // reopens in the task editor, as More options does, since a task needs no calendar; an EVENT draft
  // stays in `leftQuick` (this app session) until a calendar can take events, and the tab says so
  // once. `resumeAction` decides.
  const keptSaid = useRef(false);
  useEffect(() => {
    if (!overview || !targets || leftQuick === null) return;
    const left = leftQuick;
    const target = defaultTarget(targets, left.calendarId);
    const anchor = createButtonRef.current?.getBoundingClientRect();
    const action = resumeAction(left.kind, !!target && !!anchor);
    if (action === "keep") {
      if (!keptSaid.current) {
        keptSaid.current = true;
        announce(say("Your unsent event draft is kept until a calendar can take events."));
      }
      return;
    }
    leftQuick = null;
    if (action === "task-editor") {
      setTaskEditing({ defaults: quickTaskDefaults(left.draft), fromQuick: true });
      return;
    }
    if (!target || !anchor) return;
    setCreating({
      seed: left.seed,
      calendarId: target.calendar.id,
      mode: "quick",
      anchor,
      resume: left,
    });
  }, [overview, targets, announce]);

  // One step per swipe, in the direction of travel: a swipe left (positive deltaX) moves forward, by
  // the days Options chooses (`onStep`). Both gestures move the cursor and
  // nothing else — `writeCursorDay` above is what remembers it, and `openOn` decides whether that
  // memory is ever read back. Not under an open popover, for the reason ← and → aren't (above), nor
  // under a new event's editor.
  const gridRef = useHorizontalWheelShift(
    onStep,
    (view === "day" || view === "week") && eventPopup === null && creating === null,
  );
  // The same box holds the pointer while an event is dragged (C16b): it isn't keyed, so it outlives
  // every column a drag passes over.
  const gridWrapperRef = useRef<HTMLDivElement | null>(null);
  const setGridWrapper = useCallback(
    (el: HTMLDivElement | null) => {
      gridWrapperRef.current = el;
      gridRef(el);
    },
    [gridRef],
  );

  // Where Shift+C creates with the mouse on the grid: the drag's (`createHere`), made further down.
  const createHereRef = useRef<() => boolean>(() => false);

  // Keyboard nav while the tab is mounted: ← / → step as a swipe does (`onStep`), ↑ / ↓ too in Month and Year, whose
  // periods run down the screen, and scroll the hours or the list elsewhere. `t` jumps to today, `c`
  // starts a new event in the full editor and Shift+C in quick create, where the mouse rests on the
  // grid or an hour from the next quarter. Ignored while a field is
  // focused, a modifier is held (so app shortcuts and text entry are untouched), or anything is open
  // over the tab that a click on the grid would only close: a dialog (quick create included), the
  // event popover, or any other popover or the right-click menu, as `overlayShown` says (see
  // `calendarNavKey`). Ctrl/Cmd+Z is the delete's Undo (`calendarUndoKey`). The letters can be turned
  // off in Settings → Accessibility → Keyboard (WCAG 2.2 SC 2.1.4); the arrows stay.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl/Cmd+Z presses the newest Undo on screen (a delete still waiting). Unlike the arrows it
      // works with an event's details open (the pop-up has no fields), and closes them: the event
      // coming back reflows the grid, and the pop-up stays pinned where it was opened. A press with
      // nothing to undo is left alone.
      if (calendarUndoKey(e, isAnyDialogOpen())) {
        if (undoLatest()) {
          e.preventDefault();
          if (popoverOpenRef.current) (popoverCloseRef.current ?? (() => setEventPopup(null)))();
        }
        return;
      }
      // The single-letter keys follow Settings → Accessibility → Keyboard, read at the press so a
      // change there (or in the other window) takes effect at once.
      const nav = calendarNavKey(
        e,
        overlayShown(popoverOpenRef.current),
        pagesVertically,
        readCharacterShortcuts(),
      );
      if (nav === "scroll-up" || nav === "scroll-down") {
        // Something nearer the key has used it (a list, a row being moved).
        const body = e.defaultPrevented
          ? null
          : gridWrapperRef.current?.querySelector<HTMLElement>("[data-key-scroll]");
        if (!body) return;
        e.preventDefault();
        // An hour at a time in a day grid, which says how tall its hours are.
        const step = Number(body.dataset.keyScroll) || KEY_SCROLL_PX;
        body.scrollTop += nav === "scroll-up" ? -step : step;
        return;
      }
      // The Runway runs from today: ←, → and t would move a cursor nothing on screen follows.
      if (runwayShown && (nav === "prev" || nav === "next" || nav === "today")) return;
      if (nav === "prev") {
        e.preventDefault();
        onStep(-1);
      } else if (nav === "next") {
        e.preventDefault();
        onStep(1);
      } else if (nav === "today") {
        onToday();
      } else if (nav === "create") {
        e.preventDefault();
        startCreate("full");
      } else if (nav === "quick-create") {
        e.preventDefault();
        if (!createHereRef.current()) startCreate("quick");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep, onToday, startCreate, runwayShown, pagesVertically]);

  const colorOf = useMemo(() => {
    const calendars = overview?.calendars ?? [];
    const ids = calendars.map((c) => c.id);
    const map = sourceColors(ids, system, accent, colorblind);
    const mods = modColors(
      otherMods(overlays).map((o) => o.source),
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
  }, [overview, overlays, system, accent, colorblind]);

  // The per-source SHAPE slot, parallel to colorOf, for the colour-blind axis's redundant dot shapes.
  // Only real calendars get a slot; overlays (milestones/pinboard) return undefined → plain circle,
  // and they already carry their own distinct hues. Keyed only on the calendar set (like sourceColors).
  const shapeOf = useMemo(() => {
    const slots = sourceShapeIndex(overview?.calendars.map((c) => c.id) ?? []);
    return (calendarId: string) => slots.get(calendarId);
  }, [overview]);

  // Project milestones as synthetic all-day events — a first-party overlay, not synced. Only the ones
  // not already on the calendar as a real event are drawn (see `milestoneOverlayEvents`). (Accepted
  // edge: a linked, in-mirror milestone whose calendar the user hid then shows nowhere.)
  const milestoneEvents = useMemo<CalendarEvent[]>(
    () => milestoneOverlayEvents(milestones),
    [milestones],
  );

  // The mods' dated entries (the Pinboard's freeform timelines among them) as synthetic all-day events.
  // The backend has already dropped the Pinboard's project-bound timelines (their entries are real
  // milestones, drawn above), opted-out widgets and dateless entries: those are drawn as they come.
  // The other mods share a few places a day, so the hidden ones are left out here, before the count.
  const opensMods = !!onOpenMod;
  const modEvents = useMemo(
    () => modOverlayEvents(overlays, opensMods, hidden),
    [overlays, opensMods, hidden],
  );
  // The person's own events that a mod has in its list are drawn as the mod's (ownEvents.ts).
  const markOf = useMemo(() => modMarks(overlays, hidden), [overlays, hidden]);

  // Open tasks as synthetic all-day events — the third first-party overlay (PA-1): one chip on the
  // plan's first day (today once that has passed, so unfinished work moves on daily), else on the
  // effective deadline ("Due: …"). Parked ones, done ones and archived projects' aren't drawn.
  // Inert to the grid's drag (`dragCapability` moves no overlay but a milestone): a task is re-planned on the
  // Runway, never by dragging it here. Keyed on the day, not the minute tick.
  const todayKey = dayKey(startOfDay(now));
  const taskEvents = useMemo<CalendarEvent[]>(
    () => taskOverlayEvents(tasks, archived, parseLocal(todayKey, true) ?? new Date()),
    [tasks, archived, todayKey],
  );

  const writes = useEventWrites();

  // What PM may do to a synced event (#884): the row's own rights, then its account's editing
  // status (`eventRights`, the one predicate the popover, the dedup and a drag read, C16a).
  const rights = useCallback((ev: CalendarEvent) => eventRights(ev, overview), [overview]);

  const visibleEvents = useMemo(() => {
    // Filter to visible calendars, THEN dedup the same physical OCCURRENCE mirrored on two of them
    // (same iCal UID *and* start), keeping one visible copy — otherwise it renders twice in the
    // grid/agenda. Done after the hide filter so hiding one calendar still shows the copy on the
    // calendar left visible. Keyed on the UID alone this also collapsed every recurring series to one
    // occurrence across the whole mirror — see `occurrenceKey`, which FocusUpcoming shares. The copy
    // kept is the first, unless a later one ranks higher (`copyRank`): the copy you organise and can
    // change, then any you can change. An invitation can be changed too (your own settings, C14c), so
    // being editable no longer means "yours"; the organiser's copy still wins over it.
    //
    // A row a delete is hiding takes every copy of its occurrence with it: the same Google event
    // seen through a second connected account is the same event, and showing that copy instead
    // would look like the delete hadn't happened. Not a removal's: it takes one calendar's copy off,
    // and the organiser's stays (C14 critique C1-M5).
    //
    // A row the user declined is struck through, as Google draws it, only when every copy shown
    // that has their own guest entry says so (`markDeclined`, C14b): the kept copy may be the
    // organiser's, which the reply doesn't change.
    const deleting = new Set(
      events
        .filter((e) => writes.hiddenIds.has(e.id) && !writes.removalIds.has(e.id))
        .map(occurrenceKey)
        .filter((k): k is string => k !== null),
    );
    const keepRank = (e: CalendarEvent) => copyRank(rights(e), e);
    const at = new Map<string, number>();
    const out: CalendarEvent[] = [];
    const copies: CalendarEvent[] = [];
    for (const e of events) {
      if (hidden.has(e.calendar_id) || writes.hiddenIds.has(e.id)) continue;
      const key = occurrenceKey(e);
      if (key !== null && deleting.has(key)) continue;
      // Another account's copy of an event just moved shows at the old time until that account's
      // own read catches up: hidden meanwhile, the moved row itself kept (C16b).
      const twin = key !== null ? writes.twins.get(key) : undefined;
      if (twin && twin.except !== e.id) continue;
      copies.push(e);
      if (key !== null) {
        const i = at.get(key);
        if (i !== undefined) {
          if (keepRank(e) > keepRank(out[i])) out[i] = e;
          continue;
        }
        at.set(key, out.length);
      }
      out.push(e);
    }
    const address = new Map(overview?.calendars.map((c) => [c.id, c.remote_id]) ?? []);
    // A move being asked about, saved, or landed and not yet read back is drawn where it was
    // dropped. After the dedup: before it, the moved copy's key would change, and the other
    // account's copy would come back at the old time.
    const marked = markWaiting(
      markOwnEvents(
        applyPending(
          markDeclined(out, copies, (id) => address.get(id) ?? null),
          writes.moves,
        ),
        markOf,
      ),
      writes.waiting,
    );
    // Birthdays before the overlays: a person's goes by what the calendars have of them already.
    const laid = layBirthdays(marked, birthdays, hidden, loadWindow.start, loadWindow.end);
    const shown = [...laid.events, ...laid.drawn];
    // PM's own overlays and the mods' ride on top, each toggleable like a calendar via the same `hidden` set.
    // Their events carry a null uid + a unique calendar_id, so they skip the dedup and hide filter
    // cleanly.
    if (!hidden.has(MILESTONE_CALENDAR_ID)) shown.push(...milestoneEvents);
    shown.push(...modEvents);
    if (!hidden.has(TASK_CALENDAR_ID)) shown.push(...taskEvents);
    return shown;
  }, [
    events,
    hidden,
    milestoneEvents,
    modEvents,
    markOf,
    birthdays,
    loadWindow,
    taskEvents,
    writes.hiddenIds,
    writes.removalIds,
    writes.twins,
    writes.moves,
    writes.waiting,
    rights,
    overview,
  ]);

  // The new event's ghost (C10c): quick create's draft in its calendar's colour, saying how far it
  // has got, or a saved one's waiting for its row. It joins after the hide filter, so it shows on a
  // hidden calendar too (the box says that calendar is hidden), and in its own memo, so a title
  // keystroke doesn't run the filter and dedup above again. Not while the full editor is open: that
  // covers the grid.
  const ghost = useMemo(() => {
    if (creating?.mode === "quick") {
      // Until the box first says what it holds, what it opens on: a slot clicked or dragged on the
      // grid goes from the drag's outline to the draft with no frame of neither (C17).
      if (!quickDraft) {
        const first = creating.resume?.draft ?? creating.seed;
        // A task draft the tab handed back opens as the task chip it was.
        return creating.resume?.kind === "task"
          ? draftEvent(taskGhostFields(first, dayKey(new Date())), TASK_CALENDAR_ID)
          : draftEvent(first, creating.calendarId);
      }
      // A task's draft is on its plan day; the chip will be on today once that has passed.
      return draftEvent(
        quickDraft.calendarId === TASK_CALENDAR_ID
          ? taskGhostFields(quickDraft.draft, dayKey(new Date()))
          : quickDraft.draft,
        quickDraft.calendarId,
        quickDraft.state,
      );
    }
    // A saved task's ghost never outlasts Tasks being hidden, when its chip would not be drawn.
    return landed?.ev ?? (hidden.has(TASK_CALENDAR_ID) ? null : (landedTask?.ev ?? null));
  }, [creating, quickDraft, landed, landedTask, hidden]);

  // A date typed in quick create that the view doesn't show: the view goes to it, as Google's does
  // (C16 critique C2-M9), in Day, Week and Month. Only a change of the draft's day moves it, never
  // the box opening (a slot clicked on Month's first row, from the month before, stays put).
  const draftDay = quickDraft
    ? quickDraft.draft.time.kind === "timed"
      ? quickDraft.draft.time.start_date
      : quickDraft.draft.time.first_day
    : null;
  const lastDraftDay = useRef<string | null>(null);
  useEffect(() => {
    const was = lastDraftDay.current;
    lastDraftDay.current = draftDay;
    if (draftDay === null || was === null || draftDay === was) return;
    if (view !== "day" && view !== "week" && view !== "month") return;
    const day = parseLocal(draftDay, true);
    if (!day) return;
    const { start, end } = visibleRange(view, cursor, dayCount);
    if (day.getTime() >= start.getTime() && day.getTime() < end.getTime()) return;
    setCursor(view === "week" ? startOfWeek(day) : day);
  }, [draftDay, view, cursor, dayCount]);
  const shownEvents = useMemo(
    () => (ghost ? [...visibleEvents, ghost] : visibleEvents),
    [visibleEvents, ghost],
  );

  // The popover's editing actions for `ev`. Delete closes the popover and asks first.
  // The event open in the editor (null = closed).
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  // The delete dialog: the event it asks about (null = closed), and the delete it sends. It sees open
  // dialogs (the editor among them) itself; the popover isn't one.
  const deleteDialog = useDeleteDialog(popoverOpen);
  const confirmDelete = deleteDialog.asked?.event ?? null;
  // The calendar Remove names, by the rows on screen: a copy on a hidden calendar, or one on its
  // way off, isn't another copy to tell it from.
  const removeFrom = confirmDelete
    ? removingFrom(
        events.filter((e) => !hidden.has(e.calendar_id) && !writes.hiddenIds.has(e.id)),
        confirmDelete,
        overview?.calendars ?? [],
      )
    : null;
  // People already in the user's Google and Outlook calendars, for the editors' guest box (an event's
  // and a new one's): worked out here, over the rows this view holds, so no contacts are read (C12;
  // never a subscription's).
  // Only while an editor is open: it goes over every guest of every row.
  const editorOpen = editing !== null || creating?.mode === "full";
  const suggestions = useMemo(
    () => (editorOpen ? guestSuggestions(events, overview?.calendars ?? [], null) : NO_SUGGESTIONS),
    [editorOpen, events, overview],
  );
  // The address of the account a synced event's calendar belongs to.
  const accountOf = (ev: CalendarEvent): string | null => {
    const cal = overview?.calendars.find((c) => c.id === ev.calendar_id);
    return overview?.accounts.find((a) => a.id === cal?.source_id)?.email ?? null;
  };
  // Duplicate (C18c): whether `ev` can be copied, onto a calendar that can take a new event.
  const canCopy = (ev: CalendarEvent) =>
    duplicable(
      ev,
      overview?.calendars.find((c) => c.id === ev.calendar_id),
    ) && (targets?.groups.length ?? 0) > 0;
  // The original is read from Google afresh, then the full editor opens on its copy. With a new
  // event already being made, that one takes focus instead, as New event does. Where focus is as
  // it starts (the original's chip: the popover and the editor hand it back there first) is where
  // it goes when the copy's editor closes (critique C2-M9).
  const copyOpener = useRef<HTMLElement | null>(null);
  const startCopy = (ev: CalendarEvent) => {
    if (creating) {
      focusCreateRef.current?.();
      return;
    }
    const active = document.activeElement;
    copyOpener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setCopying(ev);
  };
  // Google's copy read: the full editor's create mode on it, on the original's calendar while that
  // takes new events, else where a new event would go. The calendar's own address, which can't be a
  // guest of an event it organises, comes off the copy's guests (critique C1-L9); picking another
  // calendar after does the same. A linked milestone stays with the original, which the copy says.
  const onCopyReady = (row: CalendarEvent, copy: EventCopy) => {
    setCopying(null);
    const target = targets ? duplicateTarget(targets, row.calendar_id, readLastCreate()) : null;
    if (!overview || !targets || !target) {
      if (overview && targets) {
        writes.noteSeriesNotice(
          createReasonFor(overview, targets) ?? say("None of your calendars can take new events."),
        );
      }
      return;
    }
    const linked = row.uid ? milestones.find((m) => m.event_uid === row.uid) : undefined;
    setLanded(null);
    setLandedTask(null);
    setCreating({
      seed: { ...copy.fields, guests: guestsOnto(copy.fields.guests, target) },
      calendarId: target.calendar.id,
      mode: "full",
      anchor: null,
      copy: {
        title: copy.fields.summary,
        notes: linked
          ? [...copy.notes, copyMilestoneNote(milestoneName(linked.label))]
          : copy.notes,
        callNote: copy.callNote,
        from: row.id,
      },
    });
  };
  // On a calendar shared with the user to view only, whom to ask for edit access (C20b): the email
  // names PM's calendar id alone, and the backend decides whom it goes to and what it says.
  const askFor = (ev: CalendarEvent): PopoverAsk | null => {
    const owner = askOwnerFor(ev, overview);
    const calendar = overview?.calendars.find((c) => c.id === ev.calendar_id);
    if (!owner || !calendar) return null;
    return {
      ...owner,
      own: accountOf(ev),
      calendar: calendar.name,
      onAsk: () => requestCalendarAccess(ev.calendar_id),
    };
  };
  const popoverEditing = (ev: CalendarEvent): PopoverEditing => ({
    ...rights(ev),
    canDuplicate: canCopy(ev),
    onEdit: () => {
      setEventPopup(null);
      setEditing(ev);
    },
    onDelete: () => {
      setEventPopup(null);
      deleteDialog.ask(ev);
    },
    onDuplicate: () => {
      setEventPopup(null);
      startCopy(ev);
    },
    // A reply from each copy of the occurrence the user can send one from (C14b), the copy the
    // dedup hid included: with both accounts shown, the organiser's copy is the one kept. Not a copy
    // on its way off the calendar: a removal leaves the organiser's showing (C14d).
    rsvp: replyCopies(
      events.filter((e) => !writes.hiddenIds.has(e.id)),
      ev,
      overview?.calendars ?? [],
      (c) => !hidden.has(c.id) && overview?.editing[c.source_id] === "on",
    ).map(({ event, calendar, forWhom }) => ({
      key: event.id,
      current: myReply(event, calendar.remote_id),
      repeating: isRepeating(event),
      forWhom,
      replyAs: replyingAs(overview?.accounts ?? [], calendar),
      onReply: (reply, scope) => writes.respond(event.id, reply, null, scope),
    })),
    ask: askFor(ev),
  });
  // The popover reads its row afresh from the list, so after a reply lands and the list reloads,
  // its guest list and its reply strip show what Google holds now. A row gone from the list keeps
  // the copy taken at the click.
  const popupEvent = eventPopup
    ? (events.find((e) => e.id === eventPopup.ev.id) ?? eventPopup.ev)
    : null;

  const popupWaiting = popupEvent
    ? (writes.waiting.find((c) => c.event_id === popupEvent.id) ?? null)
    : null;
  const popupMark = popupEvent ? markOf(popupEvent) : undefined;

  // Clicking an event: a PM overlay keeps its jump (a milestone opens its project, a mod's entry the
  // mod's tab), while a real synced event opens the in-place detail popup anchored at the click. Every
  // event is clickable but a mod's with no tab to open (`inert`, which the views draw as such). While
  // quick create is open, a click on any event (its own ghost included) goes back to it: an overlay's jump would switch tabs and
  // lose the draft, and an event's details would be a second box with a second primary button.
  const quickOpen = creating?.mode === "quick";
  const onEventClick = useCallback(
    (ev: CalendarEvent, anchor: DOMRect) => {
      if (isDraftEvent(ev) || quickOpen) {
        focusCreateRef.current?.();
        return;
      }
      if (isModEvent(ev)) {
        const to = overlayTab(overlays, ev);
        if (to) onOpenMod?.(to.view);
        return;
      }
      if (isMilestoneEvent(ev)) {
        const id = Number(ev.id.slice("milestone:".length));
        const m = milestones.find((x) => x.id === id);
        if (m) onOpenProject?.(m.project_name);
        return;
      }
      if (isBirthdayOverlay(ev)) {
        const person = personOfOverlay(ev, birthdays);
        if (person) onOpenPerson?.(person.uid);
        return;
      }
      if (isTaskEvent(ev)) {
        const id = taskIdOfEvent(ev);
        const t = tasks.find((x) => x.id === id);
        if (t) setTaskEditing({ task: t });
        return;
      }
      setEventPopup({ ev, anchor });
    },
    [quickOpen, milestones, tasks, overlays, birthdays, onOpenProject, onOpenMod, onOpenPerson],
  );
  // The right-click menu of every event drawn, one handler on the root below (useEventMenu).
  const onEventMenu = useEventMenu({
    events: visibleEvents,
    calendars: overview?.calendars ?? [],
    milestones,
    tasks,
    editing: popoverEditing,
    openDetails: onEventClick,
    editTask: (task) => setTaskEditing({ task }),
    logMeeting: setMetEvent,
    pickProject: (ev, anchor) => setEventPopup({ ev, anchor, pickProject: true }),
    onOpenProject,
    overlays,
    onOpenMod,
    birthdays,
    onOpenPerson,
    addToMod,
    quickOpen,
    announce,
  });

  // What the Runway is given: what the calendar shows (hidden calendars already out), less the
  // task and milestone overlays, which are the board's own cards. So its columns' events strips
  // hold the synced events and the pinboard's timeline entries (R1), and a task's link finds its
  // event there. The milestones come unless the Milestones overlay is hidden.
  // Only while the Runway shows: no other view reads its strips, and filling them goes over every
  // event of the months read.
  const runwayEvents = useMemo(
    () =>
      runwayShown
        ? visibleEvents.filter((e) => !isTaskEvent(e) && !isMilestoneEvent(e))
        : NO_EVENTS,
    [runwayShown, visibleEvents],
  );
  const showAgendaList = useCallback(() => onAgendaModeChange("list"), [onAgendaModeChange]);
  const runwayMilestones = useMemo(
    () => (hidden.has(MILESTONE_CALENDAR_ID) ? [] : milestones),
    [hidden, milestones],
  );
  // The Runway's model lives here, not in either board: the top bar and the Agenda's filters read it
  // where the Runway is not mounted. Without its events it is cheap (memoised on the lists), so it
  // is always built.
  // The events a milestone links to (All-day keeps them: the milestone has no overlay of its own)
  // and the met milestones' overlay ids (Hide done takes their overlays off the List).
  const milestoneUids = useMemo(() => milestoneEventUids(milestones), [milestones]);
  const metIds = useMemo(() => metMilestoneIds(milestones), [milestones]);
  const runway = useRunwayModel({
    tasks,
    stacks,
    milestones: runwayMilestones,
    events: runwayEvents,
    archived,
    windows,
    now,
    hideDone,
    doneCutoff,
    showEvents,
    eventKinds,
    milestoneUids,
  });
  const editWindow = useCallback(
    (id: string) => {
      const w = windows.find((x) => x.id === id);
      if (w) setWindowEdit({ window: w });
    },
    [windows],
  );
  // The zone menu over the hours is the one place zones are added and removed, so New time zone… in the
  // top bar opens that: its own button, focused first, so Escape from the menu comes back to it.
  const openZoneMenu = () => {
    const zoneRow = calendarRootRef.current?.querySelector<HTMLElement>("[data-zone-row]");
    if (!zoneRow) return;
    zoneRow.focus();
    if (zoneRow.getAttribute("aria-expanded") !== "true") zoneRow.click();
  };

  // Both day grids are the same thing now — N consecutive days starting at the cursor. Week is
  // simply N=7, which is why it can start on a Wednesday after a swipe.
  const gridDays = useMemo<Date[]>(() => {
    const n = windowDays(view, dayCount);
    if (n === 0) return [];
    const first = startOfDay(cursor);
    return Array.from({ length: n }, (_, i) => addDays(first, i));
  }, [view, cursor, dayCount]);

  // The visible-hour window the time grid frames: a custom Work/Day override, else the computed
  // default (Work 08:30–17:30, Day = local sunrise/sunset, 24h = full). Recomputed with the cursor so
  // the Day default tracks the shown date's daylight (rounded to the hour, it shifts ~seasonally).
  const activeBounds = useMemo(
    () => resolveRangeBounds(range, customBounds, coords, cursor),
    [range, customBounds, coords, cursor],
  );

  const label = viewLabel(view, cursor, dayCount);
  const isTerminal = textTable;

  // --- dragging an event to move it (#884, C16b) ---

  // Day, Week and Month drag, on the pixel grid, once a Google account has editing on, or for the
  // milestones alone without one (#1362: their dates are PM's own); the table of text draws no grid, and
  // Focus's read-only one has no gesture at all.
  const editingOn = overview ? Object.values(overview.editing).some((s) => s === "on") : false;
  const interactive =
    !isTerminal &&
    (view === "day" || view === "week" || view === "month") &&
    (editingOn || (milestoneEvents.length > 0 && !hidden.has(MILESTONE_CALENDAR_ID)));
  const milestoneOf = useCallback(
    (ev: CalendarEvent) => milestones.find((m) => milestoneOverlayId(m.id) === ev.id),
    [milestones],
  );
  // Moves being asked about or saved: drawn dashed where they were dropped, and not dragged again
  // until they land ("Saving…"). One that landed is Google's already and can be.
  const movingIds = useMemo(
    () =>
      new Set([
        ...[...writes.moves.values()].filter((m) => m.phase !== "landed").map((m) => m.eventId),
        ...movingMilestones,
      ]),
    [writes.moves, movingMilestones],
  );
  // Known once for the view: asking the system for every event drawn is slow.
  const zoneKnown = useMemo(() => deviceTimeZoneOrNull() !== null, []);
  const capability = useCallback(
    (ev: CalendarEvent) =>
      // `dragCapability` says a birthday's own line by the pointer (C20, `dragReason`).
      dragCapability(ev, {
        rights: rights(ev),
        pending: movingIds.has(ev.id),
        zoneKnown,
        milestoneLinked: isMilestoneEvent(ev) && !!milestoneOf(ev)?.event_uid,
      }),
    [rights, movingIds, zoneKnown, milestoneOf],
  );
  const shownById = useMemo(() => new Map(shownEvents.map((e) => [e.id, e])), [shownEvents]);

  // After a drop, focus goes to the moved event's first piece, as it does to an edited one.
  const focusEvent = useCallback((id: string) => {
    requestAnimationFrame(() => {
      const pieces = gridWrapperRef.current?.querySelectorAll<HTMLElement>("[data-event-id]") ?? [];
      for (const el of pieces) {
        if (el.dataset.eventId === id && el.tabIndex === 0) {
          el.focus({ preventScroll: true });
          return;
        }
      }
    });
  }, []);

  // A search hit (#1047): move to its day, in whatever view is on, then open its details on its
  // first piece once that's drawn (`data-piece-of`, on every piece whether or not it drags), focused
  // so Escape hands focus back to it. The hit came from the store, so the ranged read around the new
  // cursor brings it in. The same occurrence on two calendars is drawn once (`visibleEvents`), so the
  // hit lands on the copy the view kept. A view that draws no piece of it (Year) opens them over the
  // grid once it's read; one it never shows (filtered out meanwhile) after REVEAL_WAIT_MS.
  const [revealing, setRevealing] = useState<CalendarEvent | null>(null);
  const revealNonce = reveal?.nonce;
  const revealTakenRef = useRef(onRevealTaken);
  revealTakenRef.current = onRevealTaken;
  useEffect(() => {
    if (!reveal) return;
    const ev = reveal.event;
    const day = parseLocal(ev.start, ev.all_day);
    if (day) setCursor(view === "week" ? startOfWeek(day) : day);
    setEventPopup(null);
    setRevealing(ev);
    revealTakenRef.current?.();
    // Only a new reveal moves the view: switching views afterwards mustn't jump back to it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealNonce]);
  useEffect(() => {
    if (!revealing) return;
    const key = occurrenceKey(revealing);
    const shown =
      shownEvents.find((e) => e.id === revealing.id) ??
      (key !== null ? shownEvents.find((e) => occurrenceKey(e) === key) : undefined);
    const target = shown ?? revealing;
    const pieceOf = () => {
      const pieces = [...document.querySelectorAll<HTMLElement>("[data-piece-of]")].filter(
        (el) => el.dataset.pieceOf === target.id,
      );
      return pieces.find((el) => el.tabIndex === 0) ?? pieces[0] ?? null;
    };
    const open = (anchor: DOMRect) => {
      setRevealing(null);
      setEventPopup({ ev: target, anchor });
    };
    const overGrid = () => {
      const grid = gridWrapperRef.current?.getBoundingClientRect();
      const left = grid ? grid.left + grid.width / 2 : window.innerWidth / 2;
      return new DOMRect(left, (grid?.top ?? 0) + 48, 0, 0);
    };
    const read = shown !== undefined;
    const frame = requestAnimationFrame(() => {
      const el = pieceOf();
      if (el) {
        el.scrollIntoView?.({ block: "center", inline: "nearest" });
        el.focus({ preventScroll: true });
        open(el.getBoundingClientRect());
      } else if (read) {
        open(overGrid());
      }
    });
    const fallback = window.setTimeout(
      () => open(pieceOf()?.getBoundingClientRect() ?? overGrid()),
      REVEAL_WAIT_MS,
    );
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
    };
  }, [revealing, shownEvents]);

  // A drop: shown at once where it went, sent at once when it asks nothing, else asked about in
  // `MoveFlow`, one at a time.
  const drops = useMoveDrops({
    accountOf,
    free: () => !isAnyDialogOpen() && !popoverOpenRef.current,
    focus: focusEvent,
  });
  const moveAsk = drops.ask;

  // An event the Focus box asked to move, after the yes there, or the assistant's list to put back (#1447). It
  // is moved as a drop moves it and deleted as Delete does, from the row the Calendar holds, so the same rights,
  // questions and Undo apply. The yes was for the time that was shown: where the event has another by now,
  // nothing is done.
  const [askedOf, setAskedOf] = useState<EventAsk | null>(null);
  const askedNonce = asked?.nonce;
  const askedTakenRef = useRef(onAskedTaken);
  askedTakenRef.current = onAskedTaken;
  useEffect(() => {
    if (!asked) return;
    const { event } = asked.ask;
    const day = parseLocal(event.start, event.all_day);
    if (day) setCursor(view === "week" ? startOfWeek(day) : day);
    setAskedOf(asked.ask);
    askedTakenRef.current?.();
    // Only a new ask does anything, as `reveal`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedNonce]);
  useEffect(() => {
    if (!askedOf) return;
    const { event } = askedOf;
    const worded = (text: string) => {
      setAskedOf(null);
      noteSeriesNotice(text);
    };
    const row = events.find((e) => e.id === event.id);
    if (!row || !overviewRead) {
      const wait = window.setTimeout(
        () => worded(say("PM couldn't find that event in your calendar, so nothing was changed.")),
        ASKED_MOVE_WAIT_MS,
      );
      return () => window.clearTimeout(wait);
    }
    if (row.start !== event.start || row.end !== event.end) {
      worded(
        say('"{summary}" has another time by now, so nothing was changed. Ask again.', {
          summary: row.summary,
        }),
      );
      return;
    }
    if (askedOf.kind === "remove") {
      const may = rights(row);
      if (!may.canDelete) {
        worded(may.reason ?? say("PM can't delete this event."));
        return;
      }
      setAskedOf(null);
      deleteUndoes(row.id, askedOf.log);
      deleteDialog.ask(row);
      return;
    }
    const can = capability(row);
    const from = timingOf(row);
    const to = askedOf.kind === "move" ? movedTo(row, askedOf.at) : backTo(row, askedOf.to);
    if (!can.move || !from || !to) {
      worded(can.reason ?? say("PM can't move this event."));
      return;
    }
    setAskedOf(null);
    drops.drop(
      { effect: "commit", row, from, to, resize: false },
      askedOf.kind === "move" ? { said: askedOf.said } : { undoes: askedOf.log },
    );
    const day = parseLocal(to.kind === "all_day" ? to.first : to.start.day, true);
    if (day) setCursor(view === "week" ? startOfWeek(day) : day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedOf, events, overviewRead, capability]);

  // Where a click or drag on empty space creates (C17): the calendar New event would start on,
  // and only with this computer's zone, since the slot is its wall time (C16 critique C1-L17).
  const createTarget = () => {
    if (!targets || deviceTimeZoneOrNull() === null) return null;
    return defaultTarget(targets, readLastCreate());
  };

  const gesture = useCalendarGesture({
    wrapper: () => gridWrapperRef.current,
    surfaceOk: () => interactive,
    // With editing off everywhere, a press on anything but a milestone is no drag, as ever.
    rowById: (id) => {
      const ev = shownById.get(id);
      return ev && (editingOn || isMilestoneEvent(ev)) ? ev : undefined;
    },
    capability,
    createIn: () => createTarget()?.calendar.id ?? null,
    // The details aren't a dialog, nor is any other popover (the add-zone list, the range menu).
    overlayOpen: () => overlayShown(popoverOpenRef.current),
    // A new event's: its calendar's account's default length, as New event gives it.
    lengthFor: (ev) => {
      if (!overview) return DEFAULT_LENGTH_MIN;
      if (!ev) return lengthFor(overview, createTarget()) / 60_000;
      const cal = overview.calendars.find((c) => c.id === ev.calendar_id);
      return accountLength(overview, cal?.source_id ?? null) / 60_000;
    },
    zone: deviceTimeZoneOrNull,
    onCommit: (e) => {
      if (!isMilestoneEvent(e.row)) {
        drops.drop(e);
        return;
      }
      // PM's own date, so nothing is asked and nothing goes to Google (#1362).
      const m = milestoneOf(e.row);
      if (!m || e.from.kind !== "all_day" || e.to.kind !== "all_day") return;
      focusEvent(e.row.id);
      void dropMilestone({
        id: m.id,
        label: milestoneName(m.label),
        from: e.from.first,
        to: e.to.first,
      });
    },
    // Quick create beside the slot, or under the add button when the slot isn't on screen; the
    // draft it draws takes over from the drag's outline in the same render.
    onCreate: ({ timing, drag }, anchor) => {
      const target = createTarget();
      const zone = deviceTimeZoneOrNull();
      if (!target || zone === null) return;
      const under = anchor ? null : (createButtonRef.current?.getBoundingClientRect() ?? null);
      setLanded(null);
      setLandedTask(null);
      setCreating({
        seed: slotSeed(timing, new Date(), zone),
        calendarId: target.calendar.id,
        mode: anchor || under ? "quick" : "full",
        anchor: anchor ?? under,
        beside: anchor !== null,
        timeTouched: drag,
      });
    },
    announce,
  });
  createHereRef.current = gesture.createHere;

  // What the view says when what it shows isn't all here yet (#1047): months after the live band
  // loading, or not reached; or, before it, a calendar's history still downloading. PM keeps every
  // event, so otherwise there's nothing to say. Neutral, not an error.
  const rangeHint = useMemo(
    () =>
      overview && !runwayShown
        ? rangeHintText(overview, visibleRange(view, settledCursor, dayCount), later)
        : null,
    [overview, view, settledCursor, dayCount, runwayShown, later],
  );

  // THE VIEW FILTERS. They go on the views' own props and nowhere earlier: `visibleEvents` and
  // `shownEvents` also feed the search reveal, the drag and a task's link to its event, which must
  // still find what a filter is hiding. Order: the Calendars list (already applied above), then the
  // kind, then done.
  //
  // All | All-day acts in Month, Year, the List and the Runway's strips while they show. Week and Day
  // never filter: dropping their timed events would empty the hour grid where you create and drag.
  const kindsInView =
    view === "month" ||
    view === "year" ||
    (view === "agenda" && (agendaMode === "list" || showEvents));
  const kindsActive = kindsInView && eventKinds === "all-day";
  const hideDoneActive = hideDone && view === "agenda";
  useEffect(() => {
    kindsActiveRef.current = kindsActive;
  }, [kindsActive]);
  const kindsShown = useMemo(
    () => (kindsActive ? keepAllDay(shownEvents, milestoneUids) : shownEvents),
    [kindsActive, shownEvents, milestoneUids],
  );
  const kindsVisible = useMemo(
    () => (kindsActive ? keepAllDay(visibleEvents, milestoneUids) : visibleEvents),
    [kindsActive, visibleEvents, milestoneUids],
  );
  // The List, after Hide done too: every day it draws, from the cursor on. Events end on the
  // minute tick, so a meeting leaves the List when it ends.
  const listSource = isTerminal ? kindsVisible : kindsShown;
  const listHides = hideDoneActive && agendaMode === "list";
  const list = useMemo(
    () =>
      listHides
        ? hideFinished(listSource, { now, metIds, fromDay: cursor })
        : { shown: listSource, hidden: 0 },
    [listHides, listSource, now, metIds, cursor],
  );
  // The number on the Options button: the Runway's cards and strip events left out, or the List's rows.
  const hiddenDoneCount = !hideDoneActive
    ? 0
    : agendaMode === "runway"
      ? runway.model.hiddenDone + runway.hiddenEvents
      : list.hidden;
  const listEmptyText =
    list.hidden > 0
      ? say("Nothing left in view — {hidden} done hidden. Tick Show done in Options to see them.", {
          hidden: list.hidden,
        })
      : kindsActive
        ? say("No all-day events in view. Change Event kinds in Options to see the rest.")
        : undefined;
  // Show done ticked or unticked is said in the live region, with how many it took off the screen.
  const hideDoneSaid = useRef(hideDone);
  useEffect(() => {
    if (hideDoneSaid.current === hideDone) return;
    hideDoneSaid.current = hideDone;
    if (view !== "agenda") return;
    announce(
      hideDone
        ? sayCount(hiddenDoneCount, "{n} done item hidden", "{n} done items hidden")
        : say("Done items shown"),
    );
  }, [hideDone, hiddenDoneCount, view, announce]);

  // The count the text table's status strip shows at Everything. For the bounded grids it's the events
  // touching the visible period (so it matches what's on screen, not the whole −1..+13-month mirror);
  // for the open-ended agenda it's everything from the anchor day forward. What a filter is hiding
  // isn't counted: the strip says what the view shows.
  const chromeCount = useMemo(() => {
    // Nothing else says it, and counting goes over every event at each step.
    if (!isTerminal) return 0;
    // The Runway counts the open tasks it can show (not parked, not an archived project's).
    if (runwayShown) {
      return tasks.filter(
        (t) =>
          t.status !== "done" &&
          !t.parked &&
          !t.project_archived &&
          !(t.project_name !== null && archived.has(t.project_name)),
      ).length;
    }
    if (view === "agenda") {
      const fromMs = startOfDay(cursor).getTime();
      return list.shown.filter((e) => {
        if (isOverlayEvent(e)) return false; // count synced events only, honest to "N events"
        const span = eventDaySpan(e);
        return span && span.endDay.getTime() >= fromMs;
      }).length;
    }
    const { start, end } = visibleRange(view, cursor, dayCount);
    const startMs = start.getTime();
    const endMs = end.getTime(); // exclusive
    return kindsVisible.filter((e) => {
      if (isOverlayEvent(e)) return false; // count synced events only, honest to "N events"
      const span = eventDaySpan(e);
      return span && span.startDay.getTime() < endMs && span.endDay.getTime() >= startMs;
    }).length;
  }, [isTerminal, list, kindsVisible, view, cursor, dayCount, runwayShown, tasks, archived]);

  if (loading && !overview) {
    return (
      <div className="flex flex-1 flex-col gap-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-full w-full" />
      </div>
    );
  }

  const hasCalendars = (overview?.calendars.length ?? 0) > 0;
  // Both first-party overlays exist WITHOUT any connected calendar, so the grid has to render for them
  // alone — otherwise a user with milestones or pinboard entries and no account is told "No calendars
  // connected yet." over data the Calendars menu is simultaneously offering to show/hide. Read the raw
  // overlays, not `visibleEvents`: hiding an overlay should empty the grid, never swap the whole
  // body for an onboarding message. The empty state is then honest — it means nothing to draw at all.
  const hasOverlay =
    milestoneEvents.length > 0 ||
    overlays.some((o) => o.entries.length > 0) ||
    taskEvents.length > 0;
  // Where the extra time-zone columns are on screen: Day and Week's pixel grid (the text table's
  // draw none), while the grid is drawn at all ("No calendars connected yet." stands in its place
  // when there is nothing to draw, also after a failed first read of the calendar list).
  const zoneColumnsDrawn =
    !isTerminal && (view === "day" || view === "week") && (hasCalendars || hasOverlay);

  // Both Runways get the same props; `announce` is the tab's live region.
  const runwayProps = {
    tasks,
    stacks,
    events: runwayEvents,
    runway,
    colorOf,
    now,
    onEditWindow: editWindow,
    onOpenProject,
    onEventClick,
    onShowList: showAgendaList,
    announce,
  };

  // The active body for the current view. The text table forks to the mono set and never mounts the
  // pixel TimeGridView; both branches enumerate all five views so none falls through to the wrong body.
  const renderBody = () => {
    if (isTerminal) {
      switch (view) {
        case "month":
          return (
            <MonthView
              text
              cursor={cursor}
              tintOf={tintOf}
              events={kindsVisible}
              colorOf={colorOf}
              onFocusDate={onFocusDate}
              now={now}
              onEventClick={onEventClick}
              onSelectDay={onSelectYearDay}
            />
          );
        case "year":
          return (
            <YearView
              text
              cursor={cursor}
              tintOf={tintOf}
              events={kindsVisible}
              onSelectDay={onSelectYearDay}
              onFocusDate={onFocusDate}
            />
          );
        case "day":
        case "week":
          return (
            <TerminalDays
              cursor={cursor}
              days={gridDays.length}
              events={visibleEvents}
              colorOf={colorOf}
              onFocusDate={onFocusDate}
              now={now}
              onEventClick={onEventClick}
            />
          );
        case "agenda":
        default:
          return agendaMode === "runway" ? (
            <TerminalRunway {...runwayProps} />
          ) : (
            <TerminalAgenda
              events={list.shown}
              colorOf={colorOf}
              fromDay={cursor}
              until={loadWindow.end}
              now={now}
              onEventClick={onEventClick}
              emptyText={listEmptyText}
            />
          );
      }
    }
    // The ghost of a new event joins the pixel views and the Agenda (`shownEvents`); the Year
    // overview and the text tables show what's in the calendar only.
    switch (view) {
      case "agenda":
        return agendaMode === "runway" ? (
          <RunwayBoard {...runwayProps} />
        ) : (
          <AgendaView
            events={list.shown}
            fromDay={cursor}
            until={loadWindow.end}
            colorOf={colorOf}
            now={now}
            onEventClick={onEventClick}
            emptyText={listEmptyText}
          />
        );
      case "month":
        return (
          <MonthView
            cursor={cursor}
            tintOf={tintOf}
            events={kindsShown}
            colorOf={colorOf}
            shapeOf={shapeOf}
            onFocusDate={onFocusDate}
            now={now}
            onEventClick={onEventClick}
            onSelectDay={onSelectYearDay}
            interaction={
              interactive
                ? {
                    originId: gesture.originId,
                    ghost: gesture.ghost,
                    pendingIds: movingIds,
                    live: gesture.live,
                  }
                : undefined
            }
          />
        );
      case "year":
        return (
          <YearView
            cursor={cursor}
            tintOf={tintOf}
            events={kindsVisible}
            onSelectDay={onSelectYearDay}
            onFocusDate={onFocusDate}
          />
        );
      case "day":
      case "week":
      default:
        return (
          <TimeGridView
            days={gridDays}
            events={shownEvents}
            colorOf={colorOf}
            range={range}
            bounds={activeBounds}
            customBounds={customBounds[range]}
            zones={shownZones}
            savedZones={zones}
            onZonesChange={onZonesChange}
            now={now}
            onEventClick={onEventClick}
            interaction={
              interactive
                ? {
                    capability,
                    originId: gesture.originId,
                    ghost: gesture.ghost,
                    pendingIds: movingIds,
                  }
                : undefined
            }
          />
        );
    }
  };

  return (
    <div
      ref={calendarRootRef}
      onContextMenu={onEventMenu}
      className="flex h-full min-h-0 flex-1 flex-col"
      data-help="calendar-view"
    >
      <CalendarHeader
        view={view}
        availableViews={AVAILABLE_VIEWS}
        onViewChange={onViewChange}
        label={label}
        cursor={cursor}
        onPickDate={onPickDate}
        onPrev={onPrev}
        onNext={onNext}
        onToday={onToday}
        onRefresh={onRefresh}
        syncing={syncing}
        lastSync={overview?.last_sync ?? null}
        options={{
          range,
          onRangeChange,
          dayCount,
          onDayCountChange: (n) => {
            setDayCount(clampDayCount(n));
            writeDayCount(n);
          },
          customBounds,
          onBoundsChange,
          coords,
          textTable,
          onTextTableChange: (on) => {
            setTextTable(on);
            writeTextTable(on);
          },
          agendaMode,
          onAgendaModeChange,
          showEvents,
          onToggleEvents,
          hideDone,
          hiddenCount: hiddenDoneCount,
          onToggleHideDone,
          eventKinds,
          onEventKindsChange,
          showMoods: moodDays.length > 0 ? showMoods : null,
          onToggleMoods: () => {
            setShowMoods(!showMoods);
            writeShowMoods(!showMoods);
          },
        }}
        add={{
          google: canTakeEvents,
          createReason,
          onCreate: () => startCreate("full"),
          onQuickCreate: () => startCreate("quick"),
          onBringIn: () => void bringInFile(),
          onCreateTask: () => setTaskEditing({ defaults: newTaskDefaults(dayToAddOn(new Date())) }),
          onNewWindow: runwayShown ? () => setWindowEdit({ window: null }) : undefined,
          onNewZone: zoneColumnsDrawn ? openZoneMenu : undefined,
          zoneReason:
            zones.length >= MAX_EXTRA_ZONES
              ? say(
                  "Up to {maxextrazones} extra time zones. Click their codes over the hours to remove one.",
                  { maxextrazones: MAX_EXTRA_ZONES },
                )
              : null,
          createRef: createButtonRef,
        }}
        onPopOut={onPopOut}
        waiting={<WaitingButton changes={writes.waiting} onAnswer={writes.answerWaiting} />}
        roster={
          rosterInHeader && overview ? (
            <CalendarsPopover
              accounts={overview.accounts}
              calendars={overview.calendars}
              overlays={overlays}
              hidden={hidden}
              onToggle={onToggleCalendar}
              colorOf={colorOf}
              shapeOf={shapeOf}
              editing={overview.editing}
              onManage={setManaged}
            />
          ) : undefined
        }
      />

      {isTerminal && (
        <TerminalChrome
          view={view}
          flag={runwayShown ? "runway" : undefined}
          filters={[...(hideDoneActive ? ["hide-done"] : []), ...(kindsActive ? ["all-day"] : [])]}
          label={runwayShown ? say("from today") : label}
          count={chromeCount}
          noun={runwayShown ? "task" : "event"}
        />
      )}

      {error && (
        <Callout variant="strip" size="md" className="font-ui">
          {error}
        </Callout>
      )}

      {/* PM's "today" follows another zone than these times, or PM needs a restart to catch up;
          and, when this computer moved, the offer to keep the home zone as a column: only where
          zone columns are drawn (Day and Week's grid, not the text tables or the empty state),
          so Keep visibly does something. The offer stays pending meanwhile and shows once they
          are. */}
      <ZoneNotice
        onOpenSettings={onOpenTimeZoneSettings}
        extraZones={zoneColumnsDrawn ? extraZones : undefined}
      />

      {eventsFailed && !error && (
        <div className="border-b border-rule bg-panel px-4 py-1.5 text-center font-num text-xs text-ink3">
          {say("Couldn't load events — try Refresh.")}
        </div>
      )}

      {rangeHint && (
        <div className="border-b border-rule bg-panel px-4 py-1.5 text-center font-num text-xs text-ink3">
          {rangeHint}
        </div>
      )}

      {/* Overlays but no connected calendar: the grid below is real (milestones / mods' entries), so
          the connect-a-calendar nudge demotes to a hint strip rather than replacing the body. */}
      {!hasCalendars && hasOverlay && !runwayShown && (
        <div className="border-b border-rule bg-panel px-4 py-1.5 text-center font-num text-xs text-ink3">
          {say(
            "No calendars connected — showing only your milestones, tasks and the dates your mods add.",
          )}
        </div>
      )}

      {/* The Runway is the tasks' own board: it shows with no calendar connected and no task yet,
          so the first one can be added there. */}
      {!hasCalendars && !hasOverlay && !runwayShown ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <p className="text-sm text-ink2">{say("No calendars connected yet.")}</p>
          <p className="max-w-sm text-xs text-ink3">
            {say(
              "Connect a Google, Outlook, iCloud or iCal calendar in {settingsPlace}, then it appears here.",
              { settingsPlace: settingsPlace(say("Connectors"), "→") },
            )}
          </p>
        </div>
      ) : (
        // The swipe target. `ref={gridRef}` was missing entirely until now, so the Calendar tab's
        // horizontal swipe had never once fired despite the v3.88.0 notes advertising it here
        // alongside Focus's. Note WHERE this branch sits: it renders only once `overview` has
        // resolved, and the day columns inside it are keyed by date, so a step unmounts the one
        // leaving the window. `useHorizontalWheelShift` owns neither problem from here — it listens on the
        // window and hit-tests this element's box, so it needs only to be told which box (its
        // header has the two failure modes that shape came from). The drag holds the pointer on it
        // too (C16b), for the same reason; `data-calendar-grid` is how the pointer-capture probe (LD1,
        // a devtools snippet) finds it.
        <div ref={setGridWrapper} className="flex min-h-0 flex-1 flex-col" data-calendar-grid="">
          {/* key restarts the 0.25s fade-up on view switch; under prefers-reduced-motion the
              keyframe name doesn't resolve, so this is a no-op (the motion lives in index.css, not
              JS). The day component of the key (from the minute tick) remounts the body when the
              date rolls over at midnight, so every view's "today" highlight advances without an
              interaction. The zone component does the same when this computer's zone changes, so
              no card sits an hour off the now-line until the next reload (#1172), and the region
              component when its times are to be written the other way. */}
          <div
            key={`${view}:${view === "agenda" ? agendaMode : ""}:${dayKey(startOfDay(now))}:${deviceZone ?? ""}:${region ?? ""}`}
            className="flex min-h-0 flex-1 flex-col"
            style={{ animation: "pm-fade-up 0.25s ease-out" }}
          >
            {renderBody()}
          </div>
        </div>
      )}

      {eventPopup && popupEvent && (
        <CalendarEventPopover
          event={popupEvent}
          anchor={eventPopup.anchor}
          pickProject={eventPopup.pickProject}
          calendar={overview?.calendars.find((c) => c.id === popupEvent.calendar_id) ?? null}
          color={colorOf(drawnSource(popupEvent))}
          birthday={whoseBirthday(popupEvent, birthdays)}
          changesPeople={changesPeople}
          onClose={() => setEventPopup(null)}
          closeRef={popoverCloseRef}
          onOpenProject={
            onOpenProject
              ? (p) => {
                  setEventPopup(null);
                  onOpenProject(p);
                }
              : undefined
          }
          onOpenPerson={
            onOpenPerson
              ? (uid) => {
                  setEventPopup(null);
                  onOpenPerson(uid);
                }
              : undefined
          }
          mark={popupMark}
          onOpenMod={
            onOpenMod && popupMark && popupMark.tab !== null
              ? () => {
                  setEventPopup(null);
                  onOpenMod(popupMark.source as ModView);
                }
              : undefined
          }
          addTo={takersOf(popupEvent, addToMod, popupMark?.source).map(({ id, name }) => ({
            name,
            onAdd: () => {
              setEventPopup(null);
              addToMod?.add(id, popupEvent);
            },
          }))}
          editing={popoverEditing(popupEvent)}
          waiting={popupWaiting && { change: popupWaiting, onAnswer: writes.answerWaiting }}
          describeSeries={writes.describeSeries}
          onLogMeeting={() => {
            setEventPopup(null);
            setMetEvent(popupEvent);
          }}
        />
      )}
      {metEvent && (
        <EventMeetingDialog
          event={metEvent}
          onClose={() => setMetEvent(null)}
          onOpenPerson={
            onOpenPerson
              ? (uid) => {
                  setMetEvent(null);
                  onOpenPerson(uid);
                }
              : undefined
          }
        />
      )}

      {/* Dialogs and notices render here, beside the popover and never inside the animated body
          above: its fade-up uses `transform`, which would reposition anything fixed inside it. */}
      {editing && (
        <EventEditor
          key={editing.id}
          row={editing}
          calendar={overview?.calendars.find((c) => c.id === editing.calendar_id) ?? null}
          account={accountOf(editing)}
          suggestions={suggestions}
          guestsFromPeople={guestsFromPeople}
          expectedGuests={expectedGuests}
          milestone={
            editing.uid
              ? (milestones.find((m) => m.event_uid && m.event_uid === editing.uid) ?? null)
              : null
          }
          colorOf={colorOf}
          targets={targets}
          overview={overview}
          hidden={hidden}
          shapeOf={shapeOf}
          onDelete={(row) => {
            // Close the editor first so its focus goes back to the event's chip, and the delete
            // dialog that opens next returns it there too.
            flushSync(() => setEditing(null));
            deleteDialog.ask(row);
          }}
          canDuplicate={canCopy(editing)}
          onDuplicate={(row) => {
            // As Delete: the editor closes first, so focus is back on the chip for what opens next.
            flushSync(() => setEditing(null));
            startCopy(row);
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {copying && (
        <CopyOpening
          row={copying}
          role={overview?.calendars.find((c) => c.id === copying.calendar_id)?.access_role ?? null}
          onReady={(copy) => onCopyReady(copying, copy)}
          onClose={() => setCopying(null)}
        />
      )}
      {fileIn && targets && (
        <CalendarFileDialog
          first={fileIn}
          targets={targets}
          calendarId={defaultTarget(targets, readLastCreate())?.calendar.id ?? null}
          hidden={hidden}
          colorOf={colorOf}
          shapeOf={shapeOf}
          onBroughtIn={() => void onRefresh()}
          onClose={() => {
            setFileIn(null);
            focusBackToCreate();
          }}
        />
      )}
      {managed && overview && (
        <CalendarDialog
          what={managed}
          allowed={!!overview.managing?.includes(managed.account.id)}
          onAllowed={() => void loadOverview()}
          onClose={() => setManaged(null)}
        />
      )}
      {creating?.mode === "full" && overview && targets && (
        <NewEventEditor
          seed={creating.seed}
          targets={targets}
          calendarId={creating.calendarId}
          overview={overview}
          hidden={hidden}
          suggestions={suggestions}
          guestsFromPeople={guestsFromPeople}
          expectedGuests={expectedGuests}
          colorOf={colorOf}
          shapeOf={shapeOf}
          focusRef={focusCreateRef}
          handover={creating.handover}
          copyOf={creating.copy}
          said={creating.said}
          onSaved={onTimedSaved}
          onClose={() => {
            // From quick create, the editor opened from its More options, which is gone: focus
            // goes back to the add button, as quick create's own close would have sent it. A copy's
            // editor opened from the copying dialog, gone too: focus goes back to the original's
            // chip, where the popover or the editor left it (critique C2-M9), or to its first
            // piece on the grid when the list has drawn it again since.
            const fromQuick = creating.handover !== undefined;
            const copied = creating.copy?.from ?? null;
            const back = copyOpener.current;
            copyOpener.current = null;
            setCreating(null);
            if (fromQuick) focusBackToCreate();
            else if (copied !== null) {
              // After the editor's own hand-back, which goes to the copying dialog's, now gone.
              requestAnimationFrame(() => {
                if (back?.isConnected) back.focus({ preventScroll: true });
                else focusEvent(copied);
              });
            }
          }}
        />
      )}
      {creating?.mode === "quick" && creating.anchor && overview && targets && (
        <QuickCreatePopover
          anchor={creating.anchor}
          seed={creating.seed}
          targets={targets}
          calendarId={creating.calendarId}
          overview={overview}
          hidden={hidden}
          colorOf={colorOf}
          shapeOf={shapeOf}
          returnFocusTo={createButtonRef}
          focusRef={focusCreateRef}
          resume={creating.resume}
          placement={creating.beside ? "beside" : "below"}
          timeTouched={creating.timeTouched}
          onDraft={onQuickDraft}
          expectedGuests={expectedGuests}
          onMore={onQuickMore}
          onTaskMore={onQuickTaskMore}
          onClose={onQuickClose}
          onLeave={leaveQuick}
        />
      )}
      <DeleteEventDialog
        event={confirmDelete}
        calendarName={
          overview?.calendars.find((c) => c.id === confirmDelete?.calendar_id)?.name ?? null
        }
        when={confirmDelete ? whenText(confirmDelete) : ""}
        from={confirmDelete ? accountOf(confirmDelete) : null}
        removeFrom={removeFrom}
        again={deleteDialog.asked?.reask?.again ?? false}
        forceRepeating={!!deleteDialog.asked?.reask}
        guests={deleteDialog.asked?.guests ?? null}
        onClose={deleteDialog.close}
        onConfirm={(event, picked, notify, asked) =>
          deleteDialog.confirm(event, picked, notify, asked, removeFrom)
        }
      />
      <WriteNotices
        notices={writes.notices}
        onUndo={(token, kind) => writes.undo(token, kind)}
        onDismiss={writes.dismissNotice}
        onSettle={(token, action, title) => void writes.settleSplit(token, action, title)}
        onCheckCreate={(id) =>
          void writes.checkCreate(id, (calendarId) =>
            overview
              ? createdWhere(overview, hidden, calendarId)
              : { name: say("that calendar"), hidden: false },
          )
        }
        // A move writes no calendar row, so no write-outcome follows: the milestones are read
        // again here, for the popover's "Open in Project" and the editor's line to follow it.
        onMove={(id) =>
          void writes.moveMilestone(id).then((moved) => {
            if (moved) void loadMilestones();
          })
        }
        onMoveBack={(id) =>
          void writes.moveMilestoneBack(id).then((moved) => {
            if (moved) void loadMilestones();
          })
        }
        onHold={writes.holdMoveBack}
      />
      {/* A drop that asks (C16b): which occurrences, or whether to email the guests. Keyed by its
          flow, so each drop asks afresh. */}
      {moveAsk && (
        <MoveFlow
          key={moveAsk.flow}
          ask={moveAsk}
          account={accountOf(moveAsk.drop.event)}
          announce={announce}
          onDone={() => {
            drops.end(moveAsk);
            focusEvent(moveAsk.drop.event.id);
          }}
        />
      )}
      {/* Why the event pressed can't be dragged, by the pointer while the button is down. The live
          region below says the same, so this is hidden from screen readers. Placed by the drag
          itself as the pointer moves, not by a render. */}
      {gesture.chip && (
        <div
          ref={gesture.chipRef}
          aria-hidden="true"
          data-drag-reason=""
          className="pointer-events-none fixed z-50 max-w-xs rounded-[var(--radius-sm)] border border-[var(--ink4)] bg-panel px-2 py-1 text-xs leading-snug text-ink2 shadow-md"
        >
          {gesture.chip}
        </div>
      )}
      {/* A named window of the Runway, new from the add button or opened from its column's heading. */}
      <WindowDialog
        open={windowEdit !== null}
        window={windowEdit?.window}
        today={runway.today}
        windows={windows}
        onWindowsChange={onWindowsChange}
        onClose={() => setWindowEdit(null)}
      />
      {/* A task opened from the tasks overlay, or a new one from New task: the same editor every task
          surface opens. It saves through the task IPC, and the `tasks://changed` that follows
          redraws the overlay and the Runway. */}
      <TaskEditor
        open={taskEditing !== null}
        task={taskEditing && "task" in taskEditing ? taskEditing.task : null}
        defaults={taskEditing && "defaults" in taskEditing ? taskEditing.defaults : undefined}
        onClose={() => {
          // From quick create, the editor opened from its More options, which is gone: focus goes
          // back to the add button, as quick create's own close would have sent it.
          const fromQuick = taskEditing !== null && "fromQuick" in taskEditing;
          setTaskEditing(null);
          if (fromQuick) focusBackToCreate();
        }}
      />
      <VisuallyHidden role="status" aria-live="polite">
        {said}
      </VisuallyHidden>
    </div>
  );
}
