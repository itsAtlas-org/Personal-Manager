// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The right-click menu of whatever the Calendar draws as an event: a synced event, and the three
// overlays (a task, a milestone, a mod's entry). One handler on the Calendar's root finds the
// event by the `data-piece-of` id every surface already carries (Day and Week cards, Month chips
// and bands, the all-day row, the Agenda, the Runway's events strip, and the text table's versions of
// each), so no view is told about the menu. The ghost of an event being made has no menu.
//
// Every item repeats a button the event's details popover (or the overlay's own click) already
// offers, and calls the handler that button calls, so the confirm, the gating and the Undo stay in
// one place. An action the event doesn't offer is left out, as the popover leaves it out, and the
// reason is on "Open details". The menu never deletes: Delete… opens the same question the popover's
// button does. A keyboard user gets the menu from the Menu key or Shift+F10 on a focused event.

import { useRef, type MouseEvent as ReactMouseEvent } from "react";
import {
  copyViaHost,
  openContextMenu,
  tidy,
  wantsAppMenu,
  type MenuItem,
} from "../../kit/lib/contextMenu";
import {
  isBirthdayOverlay,
  isMilestoneEvent,
  isModEvent,
  isPinboardEvent,
  isTaskEvent,
  taskIdOfEvent,
} from "../../kit/lib/calendar-layout";
import { takersOf, type AddToMod } from "../../lib/addToMod";
import { personOfOverlay } from "../../lib/birthdays";
import { overlayTab } from "../../lib/calendarOverlays";
import type { ModView } from "../../lib/nav";
import { drawnTitle } from "../../lib/ownEvents";
import { changeTaskStatus } from "../../lib/ipc";
import { eventIsPast } from "../../lib/meetings";
import { openLink } from "../../lib/linkFailure";
import { runMutation } from "../../lib/runMutation";
import type {
  Birthdays,
  Calendar,
  CalendarEvent,
  CalendarOverlay,
  Milestone,
  Task,
  TaskStatus,
} from "../../lib/types";
import type { PopoverEditing } from "./parts/CalendarEventPopover";
import { sourceLabel } from "./parts/sourceLabel";
import { statusItems } from "../../kit/tasks/taskMenu";
import { say } from "../../kit/lib/words";

/** What the menu reads from the Calendar, so it asks for nothing the view doesn't already hold. */
export interface EventMenuDeps {
  /** Every event drawn, overlays included: the id on the element finds its event here. */
  events: readonly CalendarEvent[];
  calendars: readonly Calendar[];
  milestones: readonly Milestone[];
  tasks: readonly Task[];
  /** What the popover offers for `ev` (its rights, Duplicate's gate, and the handlers). */
  editing: (ev: CalendarEvent) => PopoverEditing;
  /** What a click on a synced event does: opens its details by `anchor`. */
  openDetails: (ev: CalendarEvent, anchor: DOMRect) => void;
  /** What a click on a task chip does. */
  editTask: (task: Task) => void;
  setTaskStatus: (task: Task, next: TaskStatus) => void;
  /** Open "Log who you met" on a synced event. Offered only for one that is over, as the popover's
   *  button is; absent where the calendar can't log (nothing then draws the item). */
  logMeeting?: (ev: CalendarEvent) => void;
  /** Open a synced event's details by `anchor` with the choice of its project showing. */
  pickProject?: (ev: CalendarEvent, anchor: DOMRect) => void;
  onOpenProject?: (project: string) => void;
  /** The mods' groups, for which tab an entry of one opens. */
  overlays: readonly CalendarOverlay[];
  onOpenMod?: (view: ModView) => void;
  /** Everybody's birthdays, for whose an entry of PM's own is. */
  birthdays?: Birthdays;
  onOpenPerson?: (uid: string) => void;
  /** The mods a repeating event can be added to. */
  addToMod?: AddToMod;
  /** Quick create is open: a click on any event goes back to its box, so the menu offers only that. */
  quickOpen?: boolean;
}

/** The menu for `ev`, with the name it is announced under; null when there is none. `anchor` is
 *  the element it was asked on, read when an item needs it. */
export function eventMenu(
  ev: CalendarEvent,
  deps: EventMenuDeps,
  anchor: () => DOMRect,
): { label: string; items: MenuItem[] } | null {
  // The box of a new event is open and holds a draft. A click on any event goes back to it (an
  // edit, a delete or a jump to another tab would sit over the draft or take it away), so the menu
  // keeps to that one way back. The keyboard has no mousedown to close the box first.
  if (deps.quickOpen) {
    return {
      label: say("Event {summary}", { summary: ev.summary }),
      items: [{ label: say("Open details"), onSelect: () => deps.openDetails(ev, anchor()) }],
    };
  }
  if (isMilestoneEvent(ev)) {
    const id = Number(ev.id.slice("milestone:".length));
    const m = deps.milestones.find((x) => x.id === id);
    if (!m || !deps.onOpenProject) return null;
    const open = deps.onOpenProject;
    return {
      label: say("Milestone {summary}", { summary: ev.summary }),
      items: [
        {
          label: say("Open project {projectName}", { projectName: m.project_name }),
          onSelect: () => open(m.project_name),
        },
      ],
    };
  }
  if (isModEvent(ev)) {
    const to = overlayTab(deps.overlays, ev);
    const open = deps.onOpenMod;
    if (!to || !open) return null;
    return {
      // Another mod's entry ends with its mod's name already.
      label: isPinboardEvent(ev)
        ? say("{label} entry {summary}", { label: to.label, summary: ev.summary })
        : say("Entry {summary}", { summary: ev.summary }),
      items: [{ label: say("Open in {tab}", { tab: to.tab }), onSelect: () => open(to.view) }],
    };
  }
  if (isBirthdayOverlay(ev)) {
    const person = deps.birthdays && personOfOverlay(ev, deps.birthdays);
    const open = deps.onOpenPerson;
    if (!person || !open) return null;
    return {
      label: ev.summary,
      items: [
        { label: say("Open {name}", { name: person.name }), onSelect: () => open(person.uid) },
      ],
    };
  }
  if (isTaskEvent(ev)) {
    const id = taskIdOfEvent(ev);
    const t = deps.tasks.find((x) => x.id === id);
    if (!t) return null;
    const project = t.project_name;
    const open = deps.onOpenProject;
    return {
      label: say("Task {title}", { title: t.title }),
      items: [
        { label: say("Edit task…"), onSelect: () => deps.editTask(t) },
        ...statusItems(t.status, (next) => deps.setTaskStatus(t, next)),
        ...(project && open
          ? [
              { kind: "separator" as const },
              { label: say("Open project {project}", { project }), onSelect: () => open(project) },
            ]
          : []),
      ],
    };
  }
  const ed = deps.editing(ev);
  const provider = deps.calendars.find((c) => c.id === ev.calendar_id)?.provider;
  const milestone = ev.uid
    ? deps.milestones.find((m) => m.event_uid && m.event_uid === ev.uid)
    : undefined;
  const project = milestone?.project_name;
  const openProject = deps.onOpenProject;
  const logMeeting = deps.logMeeting;
  const pickProject = deps.pickProject;
  const mark = ev.mod_mark;
  const openMod = deps.onOpenMod;
  const link = ev.html_link;
  const call = ev.conference_url;
  return {
    label: say("Event {ev}", { ev: drawnTitle(ev) }),
    // Joined by `tidy`: a group the event doesn't offer leaves no empty gap between separators.
    items: tidy([
      { label: say("Open details"), onSelect: () => deps.openDetails(ev, anchor()) },
      ...(ed.canEdit ? [{ label: say("Edit…"), onSelect: ed.onEdit }] : []),
      ...(ed.canDuplicate ? [{ label: say("Duplicate"), onSelect: ed.onDuplicate }] : []),
      ...(logMeeting && eventIsPast(ev, new Date())
        ? [{ label: say("Log who you met"), onSelect: () => logMeeting(ev) }]
        : []),
      // Without an iCal ID an event can't be linked, and its details say so.
      ...(pickProject && ev.uid?.trim()
        ? [{ label: say("Project…"), onSelect: () => pickProject(ev, anchor()) }]
        : []),
      ...(mark && mark.tab !== null && openMod
        ? [
            {
              label: say("Open in {tab}", { tab: mark.tab }),
              onSelect: () => openMod(mark.source as ModView),
            },
          ]
        : []),
      ...takersOf(ev, deps.addToMod, mark?.source).map(({ id, name }) => ({
        label: say("Add to {name}", { name }),
        onSelect: () => deps.addToMod?.add(id, ev),
      })),
      { kind: "separator" },
      ...(link
        ? [
            { label: sourceLabel(provider), onSelect: () => openLink(link) },
            {
              label: say("Copy event link"),
              onSelect: () => copyViaHost(link, say("Link copied")),
            },
          ]
        : []),
      ...(call
        ? [
            { label: say("Join the call"), onSelect: () => openLink(call) },
            { label: say("Copy call link"), onSelect: () => copyViaHost(call, say("Link copied")) },
          ]
        : []),
      ...(project && openProject
        ? [
            {
              label: say("Open project {project}", { project }),
              onSelect: () => openProject(project),
            },
          ]
        : []),
      { kind: "separator" },
      ...(ed.canDelete
        ? [
            {
              label: ed.removes ? say("Remove…") : say("Delete…"),
              danger: true,
              onSelect: ed.onDelete,
            },
          ]
        : []),
    ]),
  };
}

/** The one `onContextMenu` for the Calendar's root. `deps` is read afresh on every right-click (a
 *  ref), so the handler can sit on the root without being rebuilt for each render's closures. The
 *  status change runs as the Runway's does: a failure is said in the tab's live region. */
export function useEventMenu(
  deps: Omit<EventMenuDeps, "setTaskStatus"> & { announce: (text: string) => void },
): (e: ReactMouseEvent<HTMLElement>) => void {
  const ref = useRef(deps);
  ref.current = deps;
  return (e) => {
    if (!wantsAppMenu(e) || !(e.target instanceof Element)) return;
    const piece = e.target.closest<HTMLElement>("[data-piece-of]");
    // The ghost of an event being made is not an event yet (it may be the piece itself or hold it).
    if (!piece || piece.closest("[data-draft-event]")) return;
    const now = ref.current;
    const ev = now.events.find((x) => x.id === piece.dataset.pieceOf);
    if (!ev) return;
    const menu = eventMenu(
      ev,
      {
        ...now,
        setTaskStatus: (task, next) =>
          void runMutation(
            () => changeTaskStatus(task.id, next),
            (message) => message && now.announce(message),
          ),
      },
      () => piece.getBoundingClientRect(),
    );
    if (menu) openContextMenu(e, menu.label, menu.items);
  };
}
