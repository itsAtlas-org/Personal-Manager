// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's preview of a look: a small Focus page with made-up things on it, drawn by the components of the
// real one. The window already wears the look being chosen, so the example does too, and can't drift from
// what the person gets. It answers the pointer as PM does (the light, the ripple, a lifting row), and a
// press does nothing. Nothing in it can be focused, and it is one image to a screen reader.

import { useEffect, useMemo, useRef } from "react";
import { sourceColors, sourceShapeIndex, useDepth, useTheme } from "../../theme";
import type { AgendaEvent, ProjectOverview, ProjectStatus } from "../../lib/types";
import { FocusLead } from "../FocusLead";
import { ProjectCard, ProjectTableHead } from "../FocusView";
import { SourceDot } from "../calendar/parts/SourceDot";
import { NavItem } from "../ui";
import { formatClockIso } from "../../lib/format";
import { say } from "../../kit/lib/words";

const nothing = () => {};
const CALENDARS = ["a", "b", "c"];
const TABS: [id: string, name: string][] = [
  ["focus", say("Focus")],
  ["chat", say("Chats")],
  ["calendar", say("Calendar")],
  ["people", say("People")],
  ["documents", say("Documents")],
];

function project(
  name: string,
  status: ProjectStatus,
  doc_count: number,
  more: Partial<ProjectOverview> = {},
): ProjectOverview {
  return {
    name,
    status,
    doc_count,
    last_activity: null,
    deadline: null,
    size: null,
    blocked_by: null,
    importance: null,
    auto_importance: null,
    calendar_event: null,
    next_meeting: null,
    milestones: [],
    governing_milestone: null,
    standing_still: null,
    archived: false,
    ...more,
  };
}

/** Today's made-up day: its dates move with the real one, so "tomorrow" is always tomorrow. */
function example(now: Date): { projects: ProjectOverview[]; events: AgendaEvent[] } {
  const on = (days: number, hour = 0) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const day = on(1);
  const tomorrow = [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  ].join("-");
  const deposit = { label: say("Hall deposit"), due_date: tomorrow };
  const event = (id: string, summary: string, hour: number) =>
    ({
      id,
      summary,
      start: on(0, hour).toISOString(),
      end: on(0, hour + 1).toISOString(),
      all_day: false,
      ended: on(0, hour + 1) <= now,
      declined: false,
      location: null,
    }) as AgendaEvent;
  return {
    projects: [
      project(say("Summer fair"), "due_soon", 12, {
        governing_milestone: deposit as ProjectOverview["governing_milestone"],
        milestones: [deposit as ProjectOverview["milestones"][number]],
      }),
      project(say("Paint the kitchen"), "blocked", 4, { blocked_by: say("the plumber") }),
      project(say("Evening course"), "quick_win", 7),
      project(say("Family tree"), "on_track", 23),
    ],
    events: [
      event("a", say("Team call"), 10),
      event("b", say("Lunch with Sam"), 13),
      event("c", say("Dentist"), 16),
    ],
  };
}

/** Keeps a press inside the picture from doing anything. The pointer's own marks are drawn before this
 *  hears of it (pointerFeedback listens on the document, in the capture phase). */
function useNothingHappens() {
  const ref = useRef<HTMLDivElement>(null);
  // After every render: a look or a level can bring controls of its own.
  useEffect(() => {
    ref.current
      ?.querySelectorAll<HTMLElement>("button, a[href], input, select, [tabindex]")
      .forEach((el) => {
        el.tabIndex = -1;
      });
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const kinds = ["mousedown", "click", "dblclick", "contextmenu", "dragstart"] as const;
    for (const kind of kinds) el.addEventListener(kind, stop, true);
    return () => {
      for (const kind of kinds) el.removeEventListener(kind, stop, true);
    };
  }, []);
  return ref;
}

export function ExampleFocus({ label }: { label: string }) {
  // Settled as it opens: a picture has no need to follow the clock.
  const { projects, events } = useMemo(() => example(new Date()), []);
  const { showPower } = useDepth();
  const { system, accent, colorblind, modelsVisible } = useTheme();
  const page = useNothingHappens();
  const colours = sourceColors(CALENDARS, system, accent, colorblind);
  const shapes = sourceShapeIndex(CALENDARS);
  return (
    <div role="img" aria-label={label} className="look-example">
      <div ref={page} data-holds-light className="pm-shell look-example-window">
        <div className="pm-side flex w-44 shrink-0 flex-col gap-0.5 p-2 [container:pm-side/inline-size]">
          {TABS.map(([id, name]) => (
            <div key={id} data-nav-id={id}>
              <NavItem active={id === "focus"}>{name}</NavItem>
            </div>
          ))}
          {modelsVisible && (
            <p className="mt-auto px-3 py-1.5 text-xs text-ink3">
              <span className="block text-ink2">{say("Chat")}</span>
              {say("The model that answers")}
            </p>
          )}
        </div>
        <div className="pm-page pm-focus min-w-0 flex-1 overflow-hidden px-5 pt-4">
          <p className="pm-h1 mb-3">{say("Focus")}</p>
          <FocusLead projects={projects} events={events} calendars={[]} onOpenProject={nothing} />
          <ul className="look-example-day">
            {events.map((e) => (
              <li key={e.id}>
                <SourceDot color={colours.get(e.id) ?? ""} shapeIndex={shapes.get(e.id)} />
                <span className="font-num text-ink3">{formatClockIso(e.start)}</span>
                <span className="truncate text-ink">{e.summary}</span>
              </li>
            ))}
          </ul>
          <div className="pm-projects @container">
            {showPower && <ProjectTableHead />}
            <ul className={`pm-proj-list ${showPower ? "pm-proj-table" : ""}`}>
              {projects.map((p) => (
                <ProjectCard
                  key={p.name}
                  project={p}
                  hot={p.status === "due_soon"}
                  otherProjects={[]}
                  suggesting={false}
                  suggestDisabled
                  onSuggest={nothing}
                  editing={false}
                  onEdit={nothing}
                  onOpen={nothing}
                  onArchive={nothing}
                  onChanged={nothing}
                  onSaved={nothing}
                />
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
