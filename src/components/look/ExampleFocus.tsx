// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's preview of a look: a small Focus page with made-up things on it, drawn by the components of the
// real one. The window already wears the look being chosen, so the example does too, and can't drift from
// what the person gets. It is a picture: nothing in it can be pressed or focused, and it is one image to a
// screen reader.

import { useMemo } from "react";
import { useDepth } from "../../theme";
import type { AgendaEvent, ProjectOverview, ProjectStatus } from "../../lib/types";
import { FocusLead } from "../FocusLead";
import { ProjectCard, ProjectTableHead } from "../FocusView";
import { NavItem } from "../ui";
import { say } from "../../kit/lib/words";

const nothing = () => {};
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

export function ExampleFocus({ label }: { label: string }) {
  // Settled as it opens: a picture has no need to follow the clock.
  const { projects, events } = useMemo(() => example(new Date()), []);
  const { showPower } = useDepth();
  return (
    <div role="img" aria-label={label} className="look-example">
      <div inert className="pm-shell look-example-window">
        <div className="pm-side flex w-44 shrink-0 flex-col gap-0.5 p-2 [container:pm-side/inline-size]">
          {TABS.map(([id, name]) => (
            <div key={id} data-nav-id={id}>
              <NavItem active={id === "focus"}>{name}</NavItem>
            </div>
          ))}
        </div>
        <div className="pm-page pm-focus min-w-0 flex-1 overflow-hidden px-5 pt-4">
          <p className="pm-h1 mb-3">{say("Focus")}</p>
          <FocusLead projects={projects} events={events} calendars={[]} onOpenProject={nothing} />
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
