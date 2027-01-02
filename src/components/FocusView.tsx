// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  addMilestone,
  calendarOverview,
  checkGoogleCalendars,
  checkIcloudCalendars,
  listCalendarEvents,
  listProjectOverviews,
  onCalendarSynced,
  onEventProjectsChanged,
  onTasksChanged,
  proposeProjectMetadata,
  setProjectMetadata,
} from "../lib/ipc";
import { milestoneName } from "../lib/milestoneName";
import { useArchiveProject } from "../lib/archiveProject";
import { useDocumentWrites } from "../lib/documentWrites";
import { subscribeUntilCleanup } from "../lib/subscribe";
import { projectMenuItems } from "../lib/projectMenu";
import { openContextMenu, wantsAppMenu, type MenuItem } from "../lib/contextMenu";
import { IS_MAC } from "../lib/setupGuide";
import { MilestoneList } from "./MilestoneList";
import { MergeProjectDialog } from "./MergeProjectDialog";
import { DeleteProjectDialog } from "./DeleteProjectDialog";
import { FocusUpcoming } from "./FocusUpcoming";
import { FocusToday } from "./FocusToday";
import { FocusMood } from "./moods/FocusMood";
import { Briefing } from "./Briefing";
import { FocusBox } from "./FocusBox";
import type { CalendarAsk } from "../lib/calendarAsk";
import { FocusLead } from "./FocusLead";
import { FocusModPanel } from "./FocusModPanel";
import { AddsUp } from "./AddsUp";
import { EventReminders } from "./EventReminders";
import { FocusStrip } from "./FocusStrip";
import { FocusSection } from "./FocusSection";
import { useFocusDrag } from "./useFocusDrag";
import { MeetPanel } from "./people/MeetPanel";
import { ZoneNotice } from "./ZoneNotice";
import type {
  AgendaEvent,
  Calendar,
  Importance,
  OwedMeeting,
  ProjectOverview,
  ProjectProposal,
  ProjectSize,
} from "../lib/types";
import { formatDate, formatDateOnly, formatEventWhen, dayInWords } from "../lib/format";
import { useFocusModPanels, useFocusStrip } from "../lib/focusModPanels";
import type { ModView } from "../lib/nav";
import { runMutation } from "../lib/runMutation";
import {
  DEFAULT_DIR,
  SORT_LABELS,
  effectiveImportance,
  readSort,
  sortProjects,
  writeSort,
  type Sort,
  type SortKey,
} from "../lib/focusSort";
import {
  Button,
  Callout,
  Card,
  Collapsible,
  Explain,
  Popover,
  Skeleton,
  StatusMark,
  STATUS_LABEL,
  Select,
  SegmentedControl,
  VisuallyHidden,
} from "./ui";
import {
  FOCUS_PANELS,
  FOCUS_SPLIT_MAX,
  FOCUS_SPLIT_MIN,
  FOCUS_SPLIT_MIN_PX,
  FOCUS_ARRANGEMENTS,
  clampFocusSplit,
  focusColumnOf,
  isModPanel,
  placeFocusPanel,
  placeOf,
  readFocusArrangement,
  readFocusHiddenPanels,
  readFocusAddsUpOn,
  readFocusStripOn,
  readFocusLayout,
  readFocusSplit,
  stepFocusPanel,
  withModPanels,
  writeFocusArrangement,
  writeFocusHiddenPanels,
  writeFocusAddsUpOn,
  writeFocusStripOn,
  writeFocusLayout,
  writeFocusSplit,
  type CoreFocusPanel,
  type FocusArrangement,
  type FocusColumn,
  type FocusLayout,
  type FocusPage,
  type FocusPanel,
  type FocusStep,
} from "../lib/focusPrefs";
import { upcomingOf, useUpcomingOverlays } from "../lib/upcoming";
import { useDepth, useTheme } from "../theme";
import { useBriefing } from "../lib/briefing";
import { importanceWord } from "../lib/importance";
import { say, sayAs, sayCount } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

interface Props {
  /** Open the per-project scoped view. */
  onOpenProject: (project: string) => void;
  /** Route a question typed in the focus box to a fresh, flag-grounded general chat (board card 9). */
  onAsk: (text: string) => void;
  /** Take what a line in the Focus box asks of the calendar to the Calendar tab. */
  onCalendar?: (ask: CalendarAsk) => void;
  /** Write a mail the box was asked for, in the Mail tab. */
  onMail?: (text: string) => void;
  /** Open Settings at the time zone, from the notice that this tab's "today" follows another zone
   *  than the Upcoming grid (#1172). */
  onOpenTimeZoneSettings?: () => void;
  /** The meetings owed an answer, newest first: the App's one list (#1224). Without it the "Who did
   *  you meet?" panel has nothing to show. */
  owed?: readonly OwedMeeting[];
  /** The user's IANA zone, so the panel's "Not now" lasts until tomorrow in theirs. */
  zone?: string | null;
  /** A meeting was answered in the panel: the App reads the owed list again. */
  onMeetingAnswered?: () => void;
  /** Open a guest's record from the panel. */
  onOpenPerson?: (uid: string) => void;
  /** Where documents are added, for the empty states. Each button is drawn only when given. */
  onOpenDocuments?: () => void;
  /** Settings at the calendar connections, for the empty state with none connected. */
  onConnectCalendar?: () => void;
  /** Open a mod's tab from its panel. */
  onOpenMod?: (view: ModView) => void;
  /** Opens the Moods tab, from the question how the day was. */
  onOpenMoods?: () => void;
}

// Switching tabs unmounts this view, so without a cache every return refetches and
// flashes the skeleton. Remember the last good load at module scope and seed state
// from it: revisits render instantly, then the mount effect revalidates in the
// background. Memory-only (cleared on app reload), so the first open still loads.
let cachedProjects: ProjectOverview[] | null = null;
let cachedEvents: AgendaEvent[] = [];

/** How many projects Day shows. */
const DAY_PROJECTS = 5;

const NO_MEETINGS: readonly OwedMeeting[] = [];

const SIZE_WORDS = {
  quick: say("quick"),
  standard: say("standard"),
  large: say("large"),
} as const;
const SIDES: readonly FocusColumn[] = ["left", "right"];
const PANEL_LABEL = Object.fromEntries(FOCUS_PANELS.map((p) => [p.id, p.label])) as Record<
  CoreFocusPanel,
  string
>;
const modView = (panel: { mod_id: string }): ModView => `mod:${panel.mod_id}`;
/** Moving a panel, as the Pinboard moves a card: Alt with an arrow, and the same steps in a menu. */
const ALT = IS_MAC ? "⌥" : "Alt+";
const ALT_NAME = IS_MAC ? say("Option") : say("Alt");
const MOVES: readonly [FocusStep, string, string][] = [
  ["up", say("Move up"), "↑"],
  ["down", say("Move down"), "↓"],
  ["left", say("Move to the left column"), "←"],
  ["right", say("Move to the right column"), "→"],
];
const STEP_KEYS: Record<string, FocusStep | undefined> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};
const readArrangements = () => ({
  day: readFocusArrangement("day"),
  table: readFocusArrangement("table"),
});

export function FocusView({
  onOpenProject,
  onAsk,
  onCalendar,
  onMail,
  onOpenTimeZoneSettings,
  owed = NO_MEETINGS,
  zone,
  onMeetingAnswered,
  onOpenPerson,
  onOpenDocuments,
  onConnectCalendar,
  onOpenMod,
  onOpenMoods,
}: Props) {
  const { depth, setDepth, hasLevels, system } = useTheme();
  const { minimal, showPower } = useDepth();
  // Glance shows the lead and the box; this opens the rest without changing the level.
  const [more, setMore] = useState(false);
  const glance = minimal && !more;
  // Said only once the calendars have been read and there are none.
  const [noCalendar, setNoCalendar] = useState(false);
  const [projects, setProjects] = useState<ProjectOverview[]>(() => cachedProjects ?? []);
  // Skeleton only on the genuine first load of the session; revisits seed from cache.
  const [loading, setLoading] = useState(cachedProjects === null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** AI proposals keyed by project name, populated by "Suggest attributes". */
  const [proposals, setProposals] = useState<Record<string, ProjectProposal>>({});
  /** The project whose suggestion is in flight, or null. */
  const [proposing, setProposing] = useState<string | null>(null);
  /** Focus-agenda events (empty when not connected). Includes events that ended earlier today, tagged
   *  `ended` — the Agenda greys those rather than hiding them. */
  const [events, setEvents] = useState<AgendaEvent[]>(() => cachedEvents);
  /** The connected calendars. Whole objects rather than bare ids: FocusUpcoming colours the grid from
   *  them, needs `quiet` to honour the same exclusion the agenda feed applies, and the event detail
   *  popover names the owning calendar. */
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  // What Upcoming shows beside them: tasks, milestones and mods' dates.
  const overlays = useUpcomingOverlays(!!onOpenMod);
  const hasUpcoming = useMemo(() => upcomingOf(events, overlays).length > 0, [events, overlays]);
  // The briefing is owned by the app-scope provider (it has up to three surfaces mounted at once);
  // this view only needs to re-trigger it when a flag is resolved.
  const { refresh: regenerateBriefing, briefing } = useBriefing();
  // Archive and Unarchive go through the one hook the project page and the sidebar use too.
  const archiveProject = useArchiveProject();
  // Sequence guard so a stale in-flight refresh can't overwrite a newer one — the
  // initial pre-sync load and the post-sync reload can resolve out of order.
  const refreshSeqRef = useRef(0);
  // These views fire background model calls (suggest/briefing) that can resolve
  // after the user has left; don't write state once unmounted.
  const aliveRef = useRef(true);
  // StrictMode (dev) double-invokes effects mount → unmount → mount; without
  // re-arming on remount the flag stays false and every guarded write — including
  // refresh()'s setLoading(false) — is silently dropped, stranding the skeleton.
  useEffect(() => {
    aliveRef.current = true;
    return () => void (aliveRef.current = false);
  }, []);

  async function refresh() {
    const seq = ++refreshSeqRef.current;
    try {
      const overviews = await listProjectOverviews();
      if (aliveRef.current && seq === refreshSeqRef.current) {
        setProjects(overviews);
        cachedProjects = overviews;
      }
    } catch (e) {
      if (aliveRef.current && seq === refreshSeqRef.current) setError(String(e));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }

  // A document saved from the editor touches its project, or files a new one.
  useDocumentWrites(() => void refresh());

  // After a flag is asserted done in the focus box: regenerate the briefing (the resolved flag drops
  // out) AND reload the project overviews — a milestone-anchored flag also ticks its milestone `met`
  // on the backend, which changes that project's governing status, so the cards must re-derive.
  async function onFlagResolved() {
    await Promise.all([regenerateBriefing(), refresh()]);
  }

  // On landing: paint the project cards and today's briefing IMMEDIATELY (Steps 6-7). The old code
  // gated them behind a NETWORK calendar sync, so cold-start time-to-content was the sync's latency
  // (F-09). Now the calendar chain runs in parallel and re-derives the cards once it lands, so a
  // name-matched synced event can still flip a project to "Due soon" — exactly the immediate-then-
  // resync pattern onFlagResolved uses. refreshSeqRef makes the later refresh() win if the immediate
  // and post-sync loads resolve out of order; aliveRef still guards setEvents.
  //
  // The calendar step is the cheap change checks (#884, F3), not a full sync: every visit to this tab
  // used to re-download every calendar, iCal feed and calendar list. The app's 15-minute sync and its
  // checks keep the mirror fresh, and `calendar://synced` (below) repaints when either lands.
  useEffect(() => {
    void refresh();
    void (async () => {
      try {
        const overview = await calendarOverview();
        if (aliveRef.current) {
          setCalendars(overview.calendars);
          setNoCalendar(overview.calendars.length === 0 && overview.accounts.length === 0);
        }
        if (overview.accounts.length > 0) {
          // What is already here first: Upcoming heads a column, and the projects under it would
          // otherwise jump down when the checks below come back.
          const held = await listCalendarEvents();
          if (aliveRef.current) {
            setEvents(held);
            cachedEvents = held;
          }
          // One at a time: both take the sync's lock, and a check that finds it taken does nothing.
          await checkGoogleCalendars().catch(() => {});
          await checkIcloudCalendars().catch(() => {});
          const evts = await listCalendarEvents();
          if (aliveRef.current) {
            setEvents(evts);
            cachedEvents = evts;
          }
          await refresh();
        }
      } catch {
        /* connector optional — focus view works without it */
      }
    })();
  }, []);

  // A sync or the change check wrote events: show them (and the cards they re-derive) without waiting
  // for a tab switch.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void onCalendarSynced(() => {
      void listCalendarEvents()
        .then((evts) => {
          if (aliveRef.current) {
            setEvents(evts);
            cachedEvents = evts;
          }
          return refresh();
        })
        .catch(() => {});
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
  }, []);

  // An event was put in a project or taken out of one, here (Upcoming's pop-up) or in another window:
  // a card's status, meeting line and place in the list can turn on it.
  useEffect(() => subscribeUntilCleanup(() => onEventProjectsChanged(() => void refresh())), []);
  // A milestone's date moved on the pop-out Calendar (or a task written anywhere): read the cards
  // again, so their milestone rows don't keep the old day.
  useEffect(() => subscribeUntilCleanup(() => onTasksChanged(() => void refresh())), []);

  const names = useMemo(() => projects.map((p) => p.name), [projects]);
  // How the project list is ordered. Defaults to "Smart" (status precedence); remembered per-device.
  const [sort, setSort] = useState<Sort>(() => readSort());
  // Which panels the user has switched off. Subscribed rather than read-once: Settings' "Reset
  // Focus" renders as an overlay over this still-mounted view, so a read-at-mount would leave a
  // reset looking like it had done nothing until the tab remounted.
  const [hiddenPanels, setHiddenPanels] = useState<Set<FocusPanel>>(readFocusHiddenPanels);
  useEffect(() => {
    const onChanged = () => {
      setHiddenPanels(readFocusHiddenPanels());
      setStripOn(readFocusStripOn());
      setAddsUpOn(readFocusAddsUpOn());
    };
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  // The panels there are now: PM's own, and one for each mod that runs and has one (#1309).
  const { value: modPanels, loaded: modPanelsRead } = useFocusModPanels();
  const strip = useFocusStrip(zone);
  const [stripOn, setStripOn] = useState(readFocusStripOn);
  const [addsUpOn, setAddsUpOn] = useState(readFocusAddsUpOn);
  const modIds = useMemo(() => modPanels.map(modView), [modPanels]);
  const panelIds: FocusPanel[] = [...FOCUS_PANELS.map((p) => p.id), ...modIds];
  const exists = (id: FocusPanel) => !isModPanel(id) || modIds.includes(id);
  const labelOf = (id: FocusPanel) =>
    isModPanel(id) ? (modPanels.find((p) => modView(p) === id)?.label ?? id) : PANEL_LABEL[id];
  // The body must never be able to go completely blank, so the last visible panel can't be switched
  // off — its checkbox is disabled rather than silently ignoring the click. A mod's panel can also go
  // by itself (a pause), and if it was the last one, the projects are shown in its place.
  const allOff = modPanelsRead && panelIds.every((id) => hiddenPanels.has(id));
  const shown = (id: FocusPanel) =>
    exists(id) && (!hiddenPanels.has(id) || (allOff && id === "projects"));
  const visibleCount = panelIds.filter(shown).length;
  function togglePanel(id: FocusPanel) {
    const next = new Set(hiddenPanels);
    // What stood in stays once there is something beside it.
    if (allOff) next.delete("projects");
    if (next.has(id)) next.delete(id);
    else if (visibleCount > 1) next.add(id);
    else return;
    setHiddenPanels(next);
    writeFocusHiddenPanels(next);
  }
  useEffect(() => {
    writeSort(sort);
  }, [sort]);
  // Archived projects (#1018) sit in the Archive folder under the list, alphabetical, never sorted
  // in among the live ones — their status is real but not a call to action.
  const sorted = useMemo(
    () =>
      sortProjects(
        projects.filter((p) => !p.archived),
        sort,
      ),
    [projects, sort],
  );
  // Day has the first few, and the rest a press away; Everything has them all.
  const [allProjects, setAllProjects] = useState(false);
  const few = !showPower && !allProjects && sorted.length > DAY_PROJECTS + 1;
  const archived = useMemo(
    () =>
      projects
        .filter((p) => p.archived)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    [projects],
  );
  // The one project marked as needing you: the same one the lead names, whatever order is chosen.
  const hotName = useMemo(
    () =>
      sortProjects(
        projects.filter((p) => !p.archived),
        { key: "smart", dir: DEFAULT_DIR.smart },
      ).find((p) => p.status === "due_soon")?.name,
    [projects],
  );
  // Archiving changes what the briefing and the flag layer reason over, so the hook re-runs the
  // briefing, and this view re-reads its cards beside it, the same pair a resolved flag re-runs.
  async function setArchived(name: string, on: boolean) {
    setError(null);
    try {
      await archiveProject(name, on, async () => {
        setEditing(null);
        await refresh();
      });
    } catch (e) {
      setError(String(e));
    }
  }

  // Split (side-by-side) vs stacked layout — per-device, set from this header.
  const [layout, setLayout] = useState<FocusLayout>(readFocusLayout);
  function changeLayout(next: FocusLayout) {
    setLayout(next);
    writeFocusLayout(next);
  }

  // How the split layout divides its width, as the LEFT column's share. Dragged from the divider
  // between the columns, persisted per-device (see focusPrefs), and reset by "Reset Focus".
  const [split, setSplit] = useState<number>(readFocusSplit);
  const [dragging, setDragging] = useState(false);
  const splitRowRef = useRef<HTMLDivElement>(null);
  // The two-column template is applied as an INLINE style (it carries a live fraction), and inline
  // styles beat Tailwind's `grid-cols-1` — so the lg breakpoint has to be evaluated here rather than
  // left to the class, or a narrow window would keep three tracks instead of collapsing to one.
  // Matches the `lg:` breakpoint the divider itself is gated on.
  const [wideScreen, setWideScreen] = useState(
    () => window.matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setWideScreen(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  // Where each panel sits. Kept apart for Everything's two columns, whose table wants the wide one.
  const page: FocusPage = showPower && layout === "split" ? "table" : "day";
  const [arrangements, setArrangements] = useState(readArrangements);
  useEffect(() => {
    const onChanged = () => setArrangements(readArrangements());
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  const arrangement = useMemo(
    () => withModPanels(page, arrangements[page] ?? FOCUS_ARRANGEMENTS[page], modIds),
    [page, arrangements, modIds],
  );
  // One column on screen, whether chosen or because the window is narrow.
  const oneColumn = layout !== "split" || !wideScreen;
  // At Everything the column holding the table is the wide one, so the right one is weighted. The
  // stored share keeps its meaning (more is a wider left column).
  const rightWeight =
    page === "day" ? 1 : focusColumnOf(arrangement, "projects") === "left" ? 0.55 : 1 / 0.55;
  const pageRef = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState("");

  function arrange(id: FocusPanel, next: FocusArrangement | null) {
    const name = labelOf(id);
    if (!next) return setSaid(say("{name} can’t go further that way.", { name }));
    if (next === arrangement) return setSaid(say("{name} put back.", { name }));
    writeFocusArrangement(page, next);
    setArrangements((cur) => ({ ...cur, [page]: next }));
    const column = focusColumnOf(next, id);
    const list = (oneColumn ? [...next.left, ...next.right] : next[column]).filter(
      (x) => x === id || onPage(x),
    );
    const place = { name, x: list.indexOf(id) + 1, n: list.length };
    if (oneColumn) setSaid(say("{name} moved to place {x} of {n}.", place));
    else if (column === "left")
      setSaid(say("{name} moved to place {x} of {n} in the left column.", place));
    else setSaid(say("{name} moved to place {x} of {n} in the right column.", place));
  }
  const drag = useFocusDrag(pageRef, {
    name: labelOf,
    onDrop: (id, at) => arrange(id, placeFocusPanel(arrangement, id, at.column, at.before)),
    say: setSaid,
  });
  /** The rows of a panel's menu that stand in for the drag. `counts` is which panels a step passes:
   *  those on the page, or all of them in the Panels list, which names every one. */
  function moveItems(
    id: FocusPanel,
    counts: (id: FocusPanel) => boolean,
    keys = false,
  ): MenuItem[] {
    return MOVES.filter(([step]) => !oneColumn || step === "up" || step === "down").map(
      ([step, label, arrow]) => {
        const next = stepFocusPanel(arrangement, id, step, counts, oneColumn);
        return {
          label,
          // Only the list takes the keys.
          hint: keys ? `${ALT}${arrow}` : undefined,
          disabled: next === null,
          onSelect: () => arrange(id, next),
        };
      },
    );
  }
  // Moving a row of the Panels list takes the keyboard focus off it, so it is given back.
  const panelListRef = useRef<HTMLUListElement>(null);
  const refocusRef = useRef<FocusPanel | null>(null);
  useEffect(() => {
    const id = refocusRef.current;
    refocusRef.current = null;
    if (id) panelListRef.current?.querySelector<HTMLElement>(`[data-panel-row="${id}"]`)?.focus();
  }, [arrangement]);

  // One pointer gesture, window-level so a fast drag that outruns the pointer keeps tracking (the
  // BriefingPanel pattern). The fraction is measured against the ROW, not the window, so it means the
  // same thing at any window size; the pixel floor is applied here because only the live row width
  // knows whether a legal fraction would still leave a usable column.
  function startSplitDrag(e: React.PointerEvent) {
    e.preventDefault();
    const row = splitRowRef.current;
    if (!row) return;
    setDragging(true);
    let latest = split;
    const onMove = (ev: PointerEvent) => {
      const rect = row.getBoundingClientRect();
      if (rect.width <= 0) return;
      const at = (ev.clientX - rect.left) / rect.width;
      // The pixel floor is about what is on screen, so it holds the share drawn; only then is that
      // turned back into the share stored, which keeps its own limits.
      const floor = FOCUS_SPLIT_MIN_PX / rect.width;
      const drawn = Math.min(1 - floor, Math.max(floor, at));
      // A row too narrow to honour both floors at once (a very small window) sits at dead centre
      // rather than snapping to a bound.
      latest =
        floor > 0.5
          ? 0.5
          : clampFocusSplit((drawn * rightWeight) / (1 - drawn + drawn * rightWeight));
      setSplit(latest);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      setDragging(false);
      writeFocusSplit(latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
  }

  /** Keyboard resize + double-click reset, so the divider isn't pointer-only. */
  function nudgeSplit(delta: number) {
    const next = clampFocusSplit(split + delta);
    setSplit(next);
    writeFocusSplit(next);
  }

  /** Ask the AI to propose triage metadata for ONE project.
   *
   *  This used to be a header button covering the whole list, which meant one click fanned out to a
   *  model call per project — bounded only at 2000 — with no confirmation and no way to want it for
   *  just the project in front of you. Scoped to the project whose Triage panel is open, it is one
   *  click, one call, beside the fields it fills in. The command already took a `names` filter. */
  async function suggestOne(name: string) {
    if (proposing) return;
    setProposing(name);
    setError(null);
    try {
      await proposeProjectMetadata(
        (event) => {
          if (!aliveRef.current) return; // view gone — drop late proposals
          if (event.type === "proposed") {
            setProposals((prev) => ({ ...prev, [event.project]: event.proposal }));
          }
        },
        [name],
      );
    } catch (e) {
      if (aliveRef.current) setError(String(e));
    } finally {
      if (aliveRef.current) setProposing(null);
    }
  }

  const lead = !loading && (
    <FocusLead
      projects={projects}
      events={events}
      calendars={calendars}
      onOpenProject={onOpenProject}
      onOpenDocuments={onOpenDocuments}
    />
  );
  // Not gated on having projects. The focus box routes four ways and only one of them (edit)
  // needs a project: asking a flag-grounded question, capturing a preference and marking a
  // flag done all work on an empty install. Gating it on `projects.length > 0` made switching
  // the "Focus box" panel on look like a dead toggle for anyone who hadn't sorted anything yet.
  // Still gated on `loading` so it doesn't flash in beside the skeletons.
  const focusBox = shown("actions") && !loading && (
    <FocusBox
      assistant={briefing?.assistant}
      // Braces: App's `onAsk` lasts until the answer is in, and the box is not to wait for that.
      onAsk={(text) => {
        onAsk(text);
      }}
      onOpenProject={onOpenProject}
      onCalendar={onCalendar}
      onMail={onMail}
      onResolved={onFlagResolved}
    />
  );

  // The heading rides in the Sort row rather than above it, which is exactly what Briefing ("Today")
  // and FocusUpcoming ("Upcoming") do — this column was the only Focus panel without one, leaving the
  // corner left of the Sort control empty. It stays up in every branch (loading, empty, populated) so
  // the column is labelled consistently and matches the name the Panels popover uses; the Sort
  // cluster itself only appears when there is something to sort. `flex-wrap` for the narrow end of
  // the split (the column floors at 260px), mirroring FocusUpcoming's header row.
  const projectList = (
    <div className="pm-projects @container">
      <div className="pm-projects-head mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="pm-h2">{say("Projects")}</h2>
        {!loading && projects.length > 0 && (
          <div className="flex items-center gap-1.5 text-xs text-ink3" data-help="focus-sort">
            <span>{say("Sort")}</span>
            <Select
              value={sort.key}
              onChange={(e) => {
                const key = e.target.value as SortKey;
                // Choosing a key applies its natural direction; the ↑/↓ button flips it.
                setSort((cur) => (cur.key === key ? cur : { key, dir: DEFAULT_DIR[key] }));
              }}
              compact
              title={say("Reorder projects")}
              aria-label={say("Sort projects by")}
            >
              {(Object.keys(SORT_LABELS) as SortKey[]).map((k) => (
                <option key={k} value={k}>
                  {SORT_LABELS[k]}
                </option>
              ))}
            </Select>
            <button
              type="button"
              onClick={() => setSort((s) => ({ ...s, dir: s.dir === "asc" ? "desc" : "asc" }))}
              title={
                sort.dir === "asc"
                  ? say("Ascending. Click for descending")
                  : say("Descending. Click for ascending")
              }
              className="inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] items-center justify-center rounded-[var(--radius-sm)] px-1.5 py-0.5 hover:bg-surface hover:text-ink"
            >
              {sort.dir === "asc" ? "↑" : "↓"}
            </button>
          </div>
        )}
      </div>
      {loading ? (
        <ul className="flex flex-col gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i}>
              <Skeleton className="h-16 w-full" />
            </li>
          ))}
        </ul>
      ) : projects.length === 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-ink3">
            {say("No projects yet. Add some documents, then sort them there under To review.")}
          </p>
          {onOpenDocuments && (
            <Button variant="secondary" size="sm" onClick={onOpenDocuments}>
              {say("Go to Documents")}
            </Button>
          )}
        </div>
      ) : (
        <>
          {sorted.length === 0 && (
            <p className="text-sm text-ink3">{say("Every project is archived.")}</p>
          )}
          {showPower && sorted.length > 0 && <ProjectTableHead />}
          <ul
            className={`pm-proj-list ${showPower ? "pm-proj-table" : ""}`}
            data-help="focus-cards"
          >
            {(few ? sorted.slice(0, DAY_PROJECTS) : sorted).map((p) => (
              <ProjectCard
                key={p.name}
                project={p}
                hot={p.name === hotName}
                otherProjects={names.filter((n) => n !== p.name)}
                proposal={proposals[p.name]}
                suggesting={proposing === p.name}
                suggestDisabled={proposing !== null}
                onSuggest={() => void suggestOne(p.name)}
                editing={editing === p.name}
                onEdit={() => setEditing(editing === p.name ? null : p.name)}
                onOpen={() => onOpenProject(p.name)}
                onArchive={() => void setArchived(p.name, true)}
                onChanged={refresh}
                onSaved={async () => {
                  setEditing(null);
                  await refresh();
                }}
              />
            ))}
          </ul>
          {!showPower && sorted.length > DAY_PROJECTS + 1 && (
            <Button
              variant="tertiary"
              size="sm"
              className="mt-2"
              aria-expanded={!few}
              onClick={() => setAllProjects((on) => !on)}
            >
              {few ? say("Show all {n} projects", { n: sorted.length }) : say("Show fewer")}
            </Button>
          )}
          {/* The Archive folder (#1018): closed by default, below everything live. A project here
              shows no status, raises no flags and is gone from the Chats sidebar; opening it still
              works, and Unarchive puts it back exactly as it was. */}
          {archived.length > 0 && (
            <Collapsible
              className="mt-4"
              defaultOpen={false}
              title={sayAs("a place", "Archive")}
              meta={<span className="font-num text-xs text-ink3">{archived.length}</span>}
            >
              <ul className="mt-2 flex flex-col gap-1">
                {archived.map((p) => (
                  <li
                    key={p.name}
                    // The menu's keyboard route is the Menu key or Shift+F10 on the title or Unarchive.
                    onContextMenu={(e) => {
                      if (!wantsAppMenu(e)) return;
                      openContextMenu(
                        e,
                        say("Archived project {name}", { name: projectName(p.name) }),
                        projectMenuItems(
                          {
                            open: () => onOpenProject(p.name),
                            unarchive: () => void setArchived(p.name, false),
                          },
                          { archived: true },
                        ),
                      );
                    }}
                    className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-surface"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenProject(p.name)}
                      className="min-w-0 flex-1 truncate text-left text-sm text-ink2"
                      title={say("Open {name}", { name: projectName(p.name) })}
                    >
                      {projectName(p.name)}
                      <span className="ml-2 font-num text-xs text-ink3">
                        {sayCount(p.doc_count, "{n} doc", "{n} docs")}
                      </span>
                    </button>
                    <Button
                      variant="tertiary"
                      size="sm"
                      onClick={() => void setArchived(p.name, false)}
                      title={say("Put this project back in the list")}
                    >
                      {say("Unarchive")}
                    </Button>
                  </li>
                ))}
              </ul>
            </Collapsible>
          )}
        </>
      )}
    </div>
  );

  // Switching a panel off and on, and the columns, in one place for the looks that keep one menu.
  const layoutControl = (
    <SegmentedControl
      ariaLabel={say("Focus layout")}
      className="hidden lg:inline-flex"
      value={layout}
      onChange={changeLayout}
      options={[
        {
          value: "split",
          label: say("Split"),
          title: say("Briefing and agenda beside the project list"),
        },
        { value: "vertical", label: say("Stacked"), title: say("Everything in one column") },
      ]}
    />
  );
  const plain = system === "plain";
  const share = split / (split + (1 - split) * rightWeight);

  const content: Partial<Record<FocusPanel, ReactNode>> = {
    // At Glance the lead and the box are up above the rest.
    lead: !minimal && lead,
    // The Focus box is in the briefing's window. Where only one of the two is on, that one stands alone.
    briefing: shown("briefing") ? (
      <Briefing>{!minimal && focusBox}</Briefing>
    ) : (
      !minimal && focusBox && <section className="pm-sec mb-6">{focusBox}</section>
    ),
    // Not gated on `loading`: it reads tasks, not projects.
    today: <FocusToday onOpenProject={onOpenProject} />,
    meetings: (
      <MeetPanel
        owed={owed}
        zone={zone}
        onAnswered={onMeetingAnswered}
        onOpenPerson={onOpenPerson}
      />
    ),
    upcoming: hasUpcoming ? (
      <FocusUpcoming
        listEvents={events}
        calendars={calendars}
        overlays={overlays}
        onOpenProject={onOpenProject}
        onOpenPerson={onOpenPerson}
        onOpenMod={onOpenMod}
        onConnectCalendar={noCalendar ? onConnectCalendar : undefined}
        near={!showPower}
      />
    ) : (
      noCalendar &&
      onConnectCalendar && (
        <section className="pm-sec mb-6">
          <h2 className="pm-h2">{say("Upcoming")}</h2>
          <p className="mb-2 mt-1 text-sm text-ink3">
            {say("Connect a calendar to see what is coming up.")}
          </p>
          <Button variant="secondary" size="sm" onClick={onConnectCalendar}>
            {say("Connect a calendar")}
          </Button>
        </section>
      )
    ),
    projects: projectList,
  };
  for (const p of modPanels) {
    content[modView(p)] = <FocusModPanel panel={p} onOpenMod={onOpenMod} />;
  }
  // A panel can be on with nothing to say. It neither holds a column open nor counts as a step.
  const inPlace = (id: FocusPanel) => shown(id) || (id === "briefing" && shown("actions"));
  const onPage = (id: FocusPanel) =>
    inPlace(id) && Boolean(content[id]) && (id !== "meetings" || owed.length > 0);
  const sections = (column: FocusColumn) =>
    arrangement[column]
      .filter((id) => inPlace(id) && Boolean(content[id]))
      .map((id) => (
        <FocusSection
          key={id}
          id={id}
          column={column}
          label={labelOf(id)}
          lifted={drag.dragging === id}
          onPointerDown={drag.onPointerDown}
          menu={() => [
            ...moveItems(id, onPage),
            { kind: "separator" },
            { label: say("Hide"), disabled: visibleCount === 1, onSelect: () => togglePanel(id) },
          ]}
        >
          {content[id]}
        </FocusSection>
      ));
  const columnShown = {
    left: arrangement.left.some(onPage),
    right: arrangement.right.some(onPage),
  };
  // Only with BOTH columns present is there anything to divide — otherwise the one that's left takes
  // the full width and the divider would be a handle onto nothing.
  const bothColumns = columnShown.left && columnShown.right;
  const column = (side: FocusColumn) =>
    columnShown[side] && (
      <div
        key={side}
        className="min-w-0"
        hidden={glance}
        data-focus-drop={oneColumn ? undefined : side}
      >
        {sections(side)}
      </div>
    );
  // With everything in one column, a drag offers the other side as somewhere to go.
  const emptySide: FocusColumn | null =
    oneColumn || bothColumns ? null : columnShown.left ? "right" : "left";
  const panelRows = SIDES.map((side) => ({
    side,
    ids: arrangement[side]
      .filter(exists)
      .flatMap((id): FocusPanel[] => (id === "briefing" ? [id, "actions"] : [id])),
  }));

  return (
    <div className="pm-focus flex h-full flex-col">
      <header className="pm-focus-head flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 pb-3 pt-4">
        <div className="flex items-center gap-1" data-help="focus-header">
          <h1 className="pm-h1">{say("Focus")}</h1>
          <Explain title={say("What is Focus?")}>
            <p>
              {say(
                "Every project on one page, each with one status, so you can see what to look at right now.",
              )}
            </p>
          </Explain>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <span className="pm-focus-date text-sm text-ink3" aria-hidden="true">
            {dayInWords(new Date())}
          </span>
          {hasLevels && (
            <SegmentedControl
              ariaLabel={say("How much to show")}
              value={depth}
              onChange={(next) => {
                setMore(false);
                setDepth(next);
              }}
              options={[
                { value: "min", label: say("Glance"), title: say("Only what needs you first") },
                {
                  value: "standard",
                  label: sayAs("level", "Day"),
                  title: say("Today and tomorrow, and the projects that come first"),
                },
                {
                  value: "power",
                  label: say("Everything"),
                  title: say("All that is coming up, and every project in a table"),
                },
              ]}
            />
          )}
          {/* Split puts the briefing/actions/agenda beside the project list; stacked is one column.
              Hidden below lg, where the layout collapses to one column regardless. */}
          {!plain && !glance && layoutControl}
          {/* Which panels this tab shows. It lives in the header — the one part that is never
              hideable — because it is the way back for anything switched off. */}
          {!glance && (
            <Popover
              align="right"
              ariaLabel={say("Panels to show")}
              trigger={({ open, toggle }) => (
                <Button
                  variant="secondary"
                  onClick={toggle}
                  aria-expanded={open}
                  // No title: its box stood over Upcoming, and flashed there as the list opened.
                  data-help="focus-panels"
                >
                  {plain ? say("View") : say("Panels")}
                  <span className="font-num text-xs text-ink3">
                    {visibleCount}/{panelIds.length}
                  </span>
                </Button>
              )}
            >
              {plain && <div className="hidden px-2 pb-1 lg:block">{layoutControl}</div>}
              <ul ref={panelListRef}>
                {panelRows.map(({ side, ids }) => (
                  <Fragment key={side}>
                    {!oneColumn && (
                      <li className="px-2 pb-0.5 pt-1.5 text-xs font-semibold text-ink3">
                        {side === "left" ? say("Left") : say("Right")}
                      </li>
                    )}
                    {ids.map((id) => {
                      const on = shown(id);
                      // The last one standing can't be switched off, or the tab body would be empty.
                      const locked = on && visibleCount === 1;
                      return (
                        <li
                          key={id}
                          onContextMenu={(e) => {
                            // Not `wantsAppMenu`: the checkbox is an input, but not one to type in.
                            if (e.defaultPrevented || e.shiftKey) return;
                            openContextMenu(e, labelOf(id), moveItems(placeOf(id), exists, true));
                          }}
                        >
                          <label
                            className={`flex items-center gap-2 rounded-[var(--radius-sm)] py-1 pr-2 text-sm text-ink ${
                              placeOf(id) === id ? "pl-2" : "pl-7"
                            } ${
                              locked
                                ? "cursor-default opacity-60"
                                : "cursor-pointer hover:bg-surface"
                            }`}
                            title={
                              locked ? say("At least one panel has to stay visible") : undefined
                            }
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              // Not `disabled`, which would take its Alt+arrows away with the click.
                              aria-disabled={locked || undefined}
                              data-panel-row={id}
                              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                              onChange={() => togglePanel(id)}
                              onKeyDown={(e) => {
                                const step = STEP_KEYS[e.key];
                                if (!step || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
                                  return;
                                }
                                e.preventDefault();
                                const next = stepFocusPanel(
                                  arrangement,
                                  placeOf(id),
                                  step,
                                  exists,
                                  oneColumn,
                                );
                                if (next) refocusRef.current = id;
                                arrange(placeOf(id), next);
                              }}
                              className="accent-[var(--accent)]"
                            />
                            <span className={on ? "" : "text-ink3"}>{labelOf(id)}</span>
                          </label>
                        </li>
                      );
                    })}
                  </Fragment>
                ))}
              </ul>
              {strip && (
                <label className="mt-1 flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border-t border-border px-2 py-1 pt-2 text-sm text-ink hover:bg-surface">
                  <input
                    type="checkbox"
                    checked={stripOn}
                    onChange={() => writeFocusStripOn(!stripOn)}
                    className="accent-[var(--accent)]"
                  />
                  <span className={stripOn ? "" : "text-ink3"}>{say("Line of the day")}</span>
                </label>
              )}
              <label
                className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-sm text-ink hover:bg-surface ${strip ? "" : "mt-1 border-t border-border pt-2"}`}
              >
                <input
                  type="checkbox"
                  checked={addsUpOn}
                  onChange={() => writeFocusAddsUpOn(!addsUpOn)}
                  className="accent-[var(--accent)]"
                />
                <span className={addsUpOn ? "" : "text-ink3"}>{say("What adds up")}</span>
              </label>
              <p className="max-w-52 px-2 pt-2 text-xs text-ink3">
                {say(
                  "Drag a heading to move its panel, or press {altname} with an arrow key here.",
                  { altname: ALT_NAME },
                )}
              </p>
              {arrangements[page] && (
                <Button
                  variant="tertiary"
                  size="sm"
                  onClick={() => {
                    writeFocusArrangement(page, null);
                    setSaid(say("The panels are back where they started."));
                  }}
                >
                  {say("Put them back")}
                </Button>
              )}
            </Popover>
          )}
        </div>
      </header>
      {onOpenMoods && <FocusMood onOpenMoods={onOpenMoods} />}

      {/* This tab's "today" is the stored zone's; the Upcoming grid's and Today's tasks' are this
          computer's. Said when they differ, or when PM needs a restart to follow the computer. */}
      <ZoneNotice onOpenSettings={onOpenTimeZoneSettings} />

      <div className="flex-1 overflow-y-auto">
        {/* Split goes full-bleed, like Calendar / Documents / Pinboard. The old max-w-6xl cap left
            ~220px of dead gutter each side on a 1920 screen — #471 raised the cap to fix exactly
            that symptom but kept one. Stacked KEEPS max-w-3xl: a single column of prose is a reading
            measure, and removing it there would make the layout worse, not better.
            `flex min-h-full flex-col` so the grid below can claim the viewport height. */}
        {/* The sheet is the page's whole width, for a look that rules its paper. */}
        <div className="pm-focus-sheet flex min-h-full flex-col">
          <div
            ref={pageRef}
            className={`pm-focus-page relative mx-auto flex w-full flex-1 flex-col px-6 pb-8 pt-2 ${
              layout === "split" && !glance ? "" : "max-w-3xl"
            }`}
          >
            {error && (
              <Callout size="md" className="mb-4">
                {error}
              </Callout>
            )}
            <EventReminders onOpenPerson={onOpenPerson} />
            {addsUpOn && !glance && <AddsUp />}
            {stripOn && !glance && <FocusStrip shown={strip} onOpenMod={onOpenMod} />}
            {minimal && (
              <div className={glance ? "pm-glance my-auto" : "pm-glance"}>
                {lead}
                {focusBox}
                <Button variant="tertiary" onClick={() => setMore((v) => !v)} aria-expanded={more}>
                  {more ? say("Show less") : say("Show more")}
                </Button>
              </div>
            )}
            {layout === "split" && !glance ? (
              // Two columns on a wide screen (briefing/actions/agenda | project list) with a draggable
              // divider between them; the grid falls back to ONE column below lg, where the divider is
              // hidden and the row reads like the stacked layout. `bothColumns` matters because with
              // only one side showing there is nothing to divide — the single column takes the width.
              <div
                ref={splitRowRef}
                // `min-h-0 flex-1` so the row spans the remaining height: the divider rule then runs
                // full height instead of stopping at the tallest card, which was the most visible tell
                // that the panels weren't using the screen.
                className={`grid min-h-0 flex-1 grid-cols-1 gap-6 ${dragging ? "select-none" : ""}`}
                data-focus-drop={oneColumn ? "both" : undefined}
                style={
                  bothColumns
                    ? {
                        // Set only at lg+ via the media query below; the inline value is the wide-screen
                        // template and Tailwind's `grid-cols-1` governs narrow.
                        gridTemplateColumns: wideScreen
                          ? `minmax(0, ${share}fr) auto minmax(0, ${1 - share}fr)`
                          : undefined,
                      }
                    : undefined
                }
              >
                {column("left")}
                {bothColumns && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={say("Resize the columns")}
                    aria-valuenow={Math.round(split * 100)}
                    aria-valuemin={Math.round(FOCUS_SPLIT_MIN * 100)}
                    aria-valuemax={Math.round(FOCUS_SPLIT_MAX * 100)}
                    tabIndex={0}
                    title={say("Drag to resize · double-click for the usual split")}
                    onPointerDown={startSplitDrag}
                    onDoubleClick={() => {
                      setSplit(0.5);
                      writeFocusSplit(0.5);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        nudgeSplit(-0.02);
                      } else if (e.key === "ArrowRight") {
                        e.preventDefault();
                        nudgeSplit(0.02);
                      }
                    }}
                    // `-mx-3` pulls the 24px hit area back into the gap so the grab zone is generous
                    // without the columns moving apart; the visible rule is the 1px child.
                    className="group -mx-3 hidden w-6 cursor-col-resize touch-none items-stretch justify-center focus:outline-none lg:flex"
                  >
                    <div
                      className={`w-px transition-colors ${
                        dragging
                          ? "bg-accent"
                          : "bg-border group-hover:bg-ink4 group-focus:bg-accent"
                      }`}
                    />
                  </div>
                )}
                {column("right")}
              </div>
            ) : (
              <div hidden={glance} data-focus-drop="both">
                {sections("left")}
                {sections("right")}
              </div>
            )}
            {drag.dragging && emptySide && (
              <div
                aria-hidden
                data-focus-drop={emptySide}
                className={`pointer-events-none absolute inset-y-2 z-10 grid w-1/4 place-items-center rounded-[var(--radius)] border-2 border-dashed border-ink4 bg-bg text-sm text-ink3 ${
                  emptySide === "right" ? "right-6" : "left-6"
                }`}
              >
                {emptySide === "right" ? say("Right column") : say("Left column")}
              </div>
            )}
            {drag.line && (
              <div
                aria-hidden
                data-focus-line=""
                className="pointer-events-none absolute z-20 h-0.5 rounded-full bg-accent"
                style={drag.line}
              />
            )}
            <VisuallyHidden role="status" aria-live="polite">
              {said}
            </VisuallyHidden>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The card's next-meeting line: the project's next linked meeting, unless it's the event the
 *  deadline line already names. */
function meetingBeside(p: ProjectOverview) {
  const m = p.next_meeting;
  const same = m?.summary === p.calendar_event?.summary && m?.start === p.calendar_event?.start;
  return same ? null : m;
}

/** The names over the columns, where the projects are laid out as a table (`pm-proj-table`). */
export function ProjectTableHead() {
  return (
    <div className="pm-tbl pm-tbl-head" aria-hidden="true">
      <span className="pm-tbl-name">{say("Project")}</span>
      <span className="pm-tbl-status">{say("Status")}</span>
      <span className="pm-tbl-next">{say("Next")}</span>
      <span className="pm-tbl-date">{say("Date")}</span>
      <span className="pm-tbl-files">{say("Files")}</span>
      <span className="pm-tbl-active">{say("Active")}</span>
    </div>
  );
}

export function ProjectCard({
  project,
  hot,
  otherProjects,
  proposal,
  suggesting,
  suggestDisabled,
  onSuggest,
  editing,
  onEdit,
  onOpen,
  onArchive,
  onChanged,
  onSaved,
}: {
  project: ProjectOverview;
  /** The one that needs you first. */
  hot: boolean;
  otherProjects: string[];
  proposal?: ProjectProposal;
  suggesting: boolean;
  /** True while ANY project's suggestion is in flight — they share one backend call. */
  suggestDisabled: boolean;
  onSuggest: () => void;
  editing: boolean;
  onEdit: () => void;
  onOpen: () => void;
  onArchive: () => void;
  onChanged: () => void;
  onSaved: () => void;
}) {
  const { minimal, showMeta, showPower } = useDepth();
  const milestone = project.governing_milestone?.due_date ? project.governing_milestone : null;
  const still =
    project.standing_still != null
      ? sayCount(
          project.standing_still,
          "Nothing has moved for {n} day",
          "Nothing has moved for {n} days",
        )
      : null;
  const level = effectiveImportance(project);
  const priority = level && (
    <span className="inline-block first-letter:uppercase">
      {!project.importance && project.auto_importance
        ? say("{priority} priority (auto)", { priority: importanceWord(level) })
        : say("{priority} priority", { priority: importanceWord(level) })}
    </span>
  );
  // The event taken for a deadline, then the next linked meeting, which is why a project can sit
  // above its equals; said once when they're the same event.
  const events =
    showMeta &&
    [project.calendar_event, meetingBeside(project)].map(
      (event, i) =>
        event && (
          <span key={i} className="block break-words text-xs text-accent-text">
            📅 {event.summary} · {formatEventWhen(event.start)}
          </span>
        ),
    );
  // Merge and Delete are asked from here and not from the Triage editor, so the card's right-click
  // menu can open them with the editor closed. Both dialogs are the same type-to-confirm ones.
  const [merging, setMerging] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // One menu for the whole card, from a right-click on it or the Menu key / Shift+F10 on the open
  // button, Triage or any control in the editor. Inputs inside the editor keep the system menu.
  const onMenu = (e: ReactMouseEvent) => {
    if (!wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Project {name}", { name: projectName(project.name) }),
      projectMenuItems(
        {
          open: onOpen,
          triage: onEdit,
          archive: onArchive,
          merge: otherProjects.length > 0 ? () => setMerging(true) : undefined,
          askDelete: () => setDeleting(true),
        },
        { triageOpen: editing },
      ),
    );
  };

  return (
    <li
      data-help="focus-card"
      data-status={project.status}
      data-editing={editing || undefined}
      className="pm-proj-li"
    >
      {/* The handler sits on this wrapper and not on the <li>: the type-to-confirm dialogs below are
          siblings of it, so a right-click or Shift+F10 inside an open dialog never reaches the
          card's menu. */}
      <div onContextMenu={onMenu} className="h-full">
        <Card className={`pm-proj ${hot ? "pm-hot" : ""}`}>
          <div className="pm-proj-row">
            <button onClick={onOpen} className="pm-proj-open min-w-0 flex-1 text-left">
              <span className="pm-proj-mark">
                <StatusMark status={project.status} className="h-3.5 w-3.5" />
              </span>
              <span className={`pm-proj-name ${minimal ? "text-lg" : ""}`}>
                {projectName(project.name)}
                {showPower && priority && (
                  <span className="block text-xs font-normal text-ink3">{priority}</span>
                )}
              </span>
              <span className="pm-proj-status" data-help="focus-status-badge">
                {STATUS_LABEL[project.status]}
              </span>
              {showPower ? (
                <>
                  <span className="pm-proj-next">
                    {/* A near deadline on a project nothing has happened on. */}
                    {still && <span className="block text-st-due">{still}</span>}
                    {project.blocked_by && (
                      <span className="block">
                        {say("blocked by {blockedBy}", { blockedBy: project.blocked_by })}
                      </span>
                    )}
                    {milestone && (
                      <span className="block">
                        {milestoneName(milestone.label)}
                        {project.milestones.length > 1 ? ` +${project.milestones.length - 1}` : ""}
                      </span>
                    )}
                    {events}
                  </span>
                  <span className="pm-proj-date font-num">
                    {milestone?.due_date && formatDateOnly(milestone.due_date.slice(0, 10))}
                  </span>
                  <span className="pm-proj-files font-num">
                    {project.doc_count}
                    <span className="sr-only"> {sayCount(project.doc_count, "doc", "docs")}</span>
                  </span>
                  <span className="pm-proj-active font-num">
                    {project.last_activity && !still && formatDate(project.last_activity)}
                  </span>
                </>
              ) : (
                <span className="pm-proj-body">
                  {/* A near deadline on a project nothing has happened on: at every Depth, as it's
                      what the card is for then. It takes the place of the "active" date below. */}
                  {still && <span className="block text-sm text-st-due">{still}</span>}
                  {showMeta && (milestone || project.blocked_by) && (
                    <span className="pm-proj-next flex flex-wrap gap-x-3 text-sm">
                      {/* The only place the governing date shows, and Smart sorts on it first. */}
                      {milestone?.due_date && (
                        <span>
                          {milestoneName(milestone.label)}{" "}
                          {formatDateOnly(milestone.due_date.slice(0, 10))}
                          {project.milestones.length > 1
                            ? ` +${project.milestones.length - 1}`
                            : ""}
                        </span>
                      )}
                      {project.blocked_by && (
                        <span>
                          {say("blocked by {blockedBy}", { blockedBy: project.blocked_by })}
                        </span>
                      )}
                    </span>
                  )}
                  {showMeta && (
                    <span className="pm-proj-meta flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                      <span>{sayCount(project.doc_count, "{n} doc", "{n} docs")}</span>
                      {priority}
                      {/* No size chip: `quick` is already carried by the Quick win status, and the
                          other two values told you nothing the card didn't. The FIELD stays (still
                          editable in Triage, still a sort key). */}
                      {project.last_activity && !still && (
                        <span>
                          {say("active {lastActivity}", {
                            lastActivity: formatDate(project.last_activity),
                          })}
                        </span>
                      )}
                    </span>
                  )}
                  {events}
                </span>
              )}
            </button>
            <button
              onClick={onEdit}
              className="pm-proj-triage shrink-0 rounded-[var(--radius-sm)] px-2 py-1 text-xs hover:underline"
            >
              {editing ? say("Close") : say("Triage")}
            </button>
          </div>

          {editing && (
            <div className="pm-paper pm-proj-editor">
              <MetaEditor
                project={project}
                otherProjects={otherProjects}
                proposal={proposal}
                suggesting={suggesting}
                suggestDisabled={suggestDisabled}
                onSuggest={onSuggest}
                onArchive={onArchive}
                onMerge={() => setMerging(true)}
                onDelete={() => setDeleting(true)}
                onChanged={onChanged}
                onSaved={onSaved}
              />
            </div>
          )}
        </Card>
      </div>
      {merging && (
        <MergeProjectDialog
          project={project.name}
          otherProjects={otherProjects}
          onClose={() => setMerging(false)}
          onMerged={onSaved}
        />
      )}
      {deleting && (
        <DeleteProjectDialog
          project={project.name}
          onClose={() => setDeleting(false)}
          onDeleted={onSaved}
        />
      )}
    </li>
  );
}

/** Inline triage editor — the "you-confirm" half. Pre-fills from the AI proposal
 *  if one was suggested, otherwise from the project's current values. */
function MetaEditor({
  project,
  otherProjects,
  proposal,
  suggesting,
  suggestDisabled,
  onSuggest,
  onArchive,
  onMerge,
  onDelete,
  onChanged,
  onSaved,
}: {
  project: ProjectOverview;
  otherProjects: string[];
  proposal?: ProjectProposal;
  suggesting: boolean;
  suggestDisabled: boolean;
  onSuggest: () => void;
  onArchive: () => void;
  /** Open the card's "Merge into…" and "Delete…" dialogs (the card owns them, for its menu). */
  onMerge: () => void;
  onDelete: () => void;
  onChanged: () => void;
  onSaved: () => void;
}) {
  const [size, setSize] = useState<ProjectSize>(project.size);
  const [importance, setImportance] = useState<Importance>(project.importance);
  const [blockedBy, setBlockedBy] = useState(project.blocked_by ?? "");
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function applyProposal() {
    if (!proposal || applying) return;
    setSize(proposal.size);
    if (proposal.blocked_by) setBlockedBy(proposal.blocked_by);
    // A proposed deadline becomes a milestone straight away (milestones persist live).
    if (!proposal.deadline) return;
    const due = proposal.deadline.slice(0, 10);
    // Skip if that deadline is already an unmet milestone: without this a second "Use it"
    // (or clicking again after re-opening triage — the proposal persists) files a duplicate
    // "deadline" that then competes for governing status (F3-9). The busy latch above closes
    // the same gap for a fast double-click.
    const alreadyFiled = project.milestones.some(
      (m) => m.state !== "met" && m.label === "deadline" && m.due_date?.slice(0, 10) === due,
    );
    if (alreadyFiled) return;
    setApplying(true);
    const ok = await runMutation(async () => {
      await addMilestone(project.name, "deadline", due, null);
      onChanged();
    }, setError);
    // Re-enable only to allow a retry after a failure. On success we stay latched: the deadline
    // is filed but the parent's milestone list is refetched asynchronously, so re-enabling now
    // would leave a window where a second click sees stale milestones and files a duplicate.
    if (!ok) setApplying(false);
  }

  async function save() {
    setSaving(true);
    await runMutation(async () => {
      await setProjectMetadata(project.name, {
        size,
        importance,
        blockedBy: blockedBy || null,
      });
      onSaved();
    }, setError);
    setSaving(false);
  }

  return (
    <div className="px-4 py-3" data-help="focus-triage">
      {/* One project, one model call, beside the fields it fills in — this used to be a header
          button that fanned out across every project at once. */}
      {!proposal && (
        <div className="mb-3">
          <Button
            variant="tertiary"
            size="sm"
            onClick={onSuggest}
            disabled={suggestDisabled}
            data-help="focus-suggest"
            title={say("Let the AI propose a size, blocker and deadline for this project")}
          >
            {suggesting ? say("Suggesting…") : say("Suggest attributes (AI)")}
          </Button>
        </div>
      )}
      {proposal && (
        <Callout tone="info" className="mb-3">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">{say("AI suggestion")}</span>
            <button
              onClick={applyProposal}
              disabled={applying}
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-accent-text transition hover:bg-accent-soft disabled:opacity-50"
            >
              {say("Use it")}
            </button>
          </div>
          <p className="text-ink3">
            {proposal.size
              ? say("size {size}", { size: SIZE_WORDS[proposal.size] })
              : say("no size")}
            {proposal.blocked_by
              ? ` ${say("· blocked by {blockedBy}", { blockedBy: proposal.blocked_by })}`
              : ""}
            {proposal.deadline
              ? ` ${say("· due {formatDateOnly}", { formatDateOnly: formatDateOnly(proposal.deadline.slice(0, 10)) })}`
              : ""}
          </p>
          {proposal.reasoning && <p className="mt-1 text-ink3">{proposal.reasoning}</p>}
        </Callout>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3">
        <Field label={say("Size")}>
          <Select
            value={size ?? ""}
            onChange={(e) => setSize((e.target.value || null) as ProjectSize)}
            className="w-full"
          >
            <option value="">—</option>
            <option value="quick">{SIZE_WORDS.quick}</option>
            <option value="standard">{SIZE_WORDS.standard}</option>
            <option value="large">{SIZE_WORDS.large}</option>
          </Select>
        </Field>
        <Field label={say("Priority")}>
          <Select
            value={importance ?? ""}
            onChange={(e) => setImportance((e.target.value || null) as Importance)}
            className="w-full"
            title={say("A manual priority for this project. Auto shows no tag.")}
          >
            <option value="">{say("Auto (no tag)")}</option>
            <option value="high">{say("high")}</option>
            <option value="medium">{say("medium")}</option>
            <option value="low">{say("low")}</option>
          </Select>
          {importance === null && project.auto_importance && (
            <p className="mt-1 text-xs text-ink3">
              {say("Auto currently resolves to:")}{" "}
              <span className="capitalize">{importanceWord(project.auto_importance)}</span>
            </p>
          )}
        </Field>
        <Field label={say("Blocked by")}>
          <ProjectSelect value={blockedBy} options={otherProjects} onChange={setBlockedBy} />
        </Field>
      </div>

      {/* Where the "Part of (parent)" picker used to sit (#278). That field pretended to be
          grouping while actually suppressing this project's status; the one real job it did —
          "this was never its own project" — is now this explicit, irreversible action (#279). */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-ink3">
          {say("Done with this project, or was it part of another?")}
        </span>
        <div className="flex shrink-0 gap-2">
          {/* The gentle one first (#1018): Archive keeps everything and is undone from the Archive
              folder; Merge and Delete are the irreversible two. */}
          <Button
            variant="tertiary"
            onClick={onArchive}
            title={say(
              "Move it to the Archive folder: no status or reminders, and it leaves the Chats list. Undo any time.",
            )}
          >
            {say("Archive")}
          </Button>
          {otherProjects.length > 0 && (
            <Button variant="tertiary" onClick={onMerge}>
              {say("Merge into…")}
            </Button>
          )}
          <Button variant="tertiary" onClick={onDelete}>
            {say("Delete…")}
          </Button>
        </div>
      </div>

      <div className="mt-3">
        <div className="flex items-center gap-1">
          <span className="text-xs text-ink3">{say("Milestones")}</span>
          <Explain title={say("How do milestones work?")}>
            <p>{say("The nearest one that isn't done sets when the project is Due soon.")}</p>
            <p>{say("A project set to the size quick shows as a Quick win.")}</p>
          </Explain>
        </div>
        <div className="mt-1.5">
          <MilestoneList
            project={project.name}
            milestones={project.milestones}
            onChanged={onChanged}
          />
        </div>
      </div>

      {error && <Callout className="mt-3">{error}</Callout>}

      <div className="mt-3 flex justify-end gap-2">
        <Button variant="primary" onClick={save} disabled={saving}>
          {saving ? say("Saving…") : say("Save")}
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs text-ink3">{label}</span>
      {children}
    </label>
  );
}

function ProjectSelect({
  value,
  options,
  onChange,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className="w-full">
      <option value="">—</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </Select>
  );
}
