// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The top of Focus: the one thing that needs you, in one line, said only from what Focus already
// holds (the project cards and the agenda). The most pressing project that is due soon leads; with
// none, today's next event does; with neither, it says so. Each look dresses the same markup
// (styles/focus.css).

import { useState } from "react";
import type { AgendaEvent, Calendar, ProjectOverview } from "../lib/types";
import { formatDateOnly } from "../lib/format";
import { DEFAULT_DIR, sortProjects } from "../lib/focusSort";
import { useNowTick } from "../lib/useNowTick";
import { deviceTimeZone } from "../theme/timezones";
import { wallTimeOf } from "../lib/wallTime";
import { sourceColors, useOptionalUserTime, useTheme } from "../theme";
import { CalendarEventPopover } from "./calendar/parts/CalendarEventPopover";
import { describeSeries } from "./calendar/edit/useEventWrites";
import { Button } from "./ui";

const DAY = 86_400_000;
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** A date as the lead says it: "today", "on Thursday", "on 14-02", "was due yesterday".
 *  Both sides are civil dates in the person's `zone`, as the backend reads them (`zone_date_of`): a
 *  timed instant is converted first, since its leading ten characters are the date at its own
 *  offset; an all-day or milestone date is already a date. */
function dueWords(value: string, now: Date, zone: string): { late: boolean; when: string } {
  const due = value.includes("T") ? wallTimeOf(new Date(value), zone).date : value.slice(0, 10);
  const utc = (day: string) => {
    const [y, m, d] = day.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  const days = Math.round((utc(due) - utc(wallTimeOf(now, zone).date)) / DAY);
  const when =
    days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : days === -1
          ? "yesterday"
          : days > 1 && days < 7
            ? `on ${new Date(utc(due)).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })}`
            : `on ${formatDateOnly(due)}`;
  return { late: days < 0, when };
}

/** Today's timed events that haven't started, soonest first. */
function laterToday(events: AgendaEvent[], now: Date): AgendaEvent[] {
  return events
    .filter((e) => {
      if (e.all_day || e.ended || e.declined) return false;
      const start = new Date(e.start);
      return start > now && midnight(start) === midnight(now);
    })
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
}

/** The sky's day: an arc from 07:00 to 19:00 with today's events on it and the sun at now. */
function SkyArc({ events, now }: { events: AgendaEvent[]; now: Date }) {
  const at = (d: Date) => Math.min(1, Math.max(0, (d.getHours() + d.getMinutes() / 60 - 7) / 12));
  // A point on the curve M0,90 Q300,-30 600,90.
  const point = (t: number) => ({ x: 600 * t, y: 90 - 240 * t * (1 - t) });
  const sun = point(at(now));
  const today = events
    .filter((e) => !e.all_day && !e.declined && midnight(new Date(e.start)) === midnight(now))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  // The line has room for about four: those still to come first, earlier ones only to fill it.
  const over = (e: AgendaEvent) => e.ended || new Date(e.end ?? e.start) <= now;
  const named = [...today.filter((e) => !over(e)), ...today.filter(over).reverse()]
    .slice(0, 4)
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  const words = (list: AgendaEvent[]) =>
    list.map((e) => `${clock(e.start)} ${e.summary}`).join(" · ");
  return (
    <div className="pm-lead-sky" aria-hidden="true">
      <svg viewBox="-12 0 624 100" className="block w-full">
        <path d="M0 90 Q300 -30 600 90" fill="none" className="pm-lead-arc" />
        <circle cx={sun.x} cy={sun.y} r="11" className="pm-lead-sun" />
        {today.map((e) => {
          const p = point(at(new Date(e.start)));
          return <circle key={e.id} cx={p.x} cy={p.y} r="4.5" className="pm-lead-dot" />;
        })}
      </svg>
      <div className="flex justify-between gap-2 text-xs text-ink3">
        <span className="font-num">07:00</span>
        <span className="min-w-0 truncate" title={words(today)}>
          {words(named)}
        </span>
        <span className="font-num">19:00</span>
      </div>
    </div>
  );
}

export function FocusLead({
  projects,
  events,
  calendars,
  onOpenProject,
  onOpenDocuments,
}: {
  projects: ProjectOverview[];
  events: AgendaEvent[];
  calendars: Calendar[];
  onOpenProject: (project: string) => void;
  /** Where documents are added, for the first run. Without it the button isn't drawn. */
  onOpenDocuments?: () => void;
}) {
  const now = useNowTick();
  const { system, accent, colorblind } = useTheme();
  // The zone the person chose, which is the one the backend dates things in.
  const zone = useOptionalUserTime()?.timeZone ?? deviceTimeZone();
  const [popup, setPopup] = useState<{ ev: AgendaEvent; anchor: DOMRect } | null>(null);

  const live = projects.filter((p) => !p.archived);
  const hot = sortProjects(live, { key: "smart", dir: DEFAULT_DIR.smart }).find(
    (p) => p.status === "due_soon",
  );
  const next = laterToday(events, now)[0];

  let kicker: string | null = null;
  let headline: React.ReactNode;
  const detail: string[] = [];
  let action: React.ReactNode = null;

  if (hot) {
    const m = hot.governing_milestone?.due_date ? hot.governing_milestone : null;
    const date = m?.due_date ?? hot.calendar_event?.start ?? hot.deadline;
    // A milestone with its stand-in name says nothing; the project's name does.
    const subject =
      m && m.label !== "deadline" ? m.label : (!m && hot.calendar_event?.summary) || hot.name;
    const due = date ? dueWords(date, now, zone) : null;
    kicker = subject === hot.name ? null : hot.name;
    headline = (
      <>
        <span className="pm-lead-mark">{subject}</span>{" "}
        {!due ? "is due soon." : due.late ? `was due ${due.when}.` : `is due ${due.when}.`}
      </>
    );
    if (hot.standing_still != null) {
      detail.push(
        `No progress in ${hot.standing_still} day${hot.standing_still === 1 ? "" : "s"}.`,
      );
    }
    if (next) detail.push(`Next up is ${next.summary} at ${clock(next.start)}.`);
    action = (
      <Button variant="primary" onClick={() => onOpenProject(hot.name)}>
        Open project
      </Button>
    );
  } else if (next) {
    headline = (
      <>
        <span className="pm-lead-mark">{next.summary}</span> is at {clock(next.start)}.
      </>
    );
    if (next.location) detail.push(next.location);
    action = (
      <Button
        variant="secondary"
        onClick={(e) => setPopup({ ev: next, anchor: e.currentTarget.getBoundingClientRect() })}
      >
        Event details
      </Button>
    );
  } else if (live.length > 0) {
    headline = "Nothing is due soon.";
    detail.push("Pick a project, or tell PM what changed.");
  } else {
    headline = "Nothing to focus on yet.";
    detail.push("Add some documents, then sort them into projects in Review.");
    if (onOpenDocuments) {
      action = (
        <Button variant="primary" onClick={onOpenDocuments}>
          Add documents
        </Button>
      );
    }
  }

  return (
    <section className="pm-lead" aria-label="What needs you first">
      <p className="pm-lead-date">
        <span className="pm-lead-weekday">
          {now.toLocaleDateString("en-GB", { weekday: "long" })}
        </span>{" "}
        <span className="pm-lead-day font-num">{now.getDate()}</span>{" "}
        <span className="pm-lead-month">{now.toLocaleDateString("en-GB", { month: "long" })}</span>
        {next && <span className="pm-lead-next font-num">{clock(next.start)}</span>}
      </p>
      <div className="pm-lead-words">
        {/* A newspaper's kicker: the story's project over its headline. */}
        {kicker && system === "front" && <p className="pm-lead-kicker">{kicker}</p>}
        <p className="pm-lead-head">{headline}</p>
        {(detail.length > 0 || (kicker && system !== "front")) && (
          <p className="pm-lead-detail">
            {kicker && system !== "front" ? `For ${kicker}. ` : ""}
            {detail.join(" ")}
          </p>
        )}
        {action && <div className="pm-lead-action">{action}</div>}
      </div>
      {system === "sky" && <SkyArc events={events} now={now} />}
      {popup && (
        <CalendarEventPopover
          event={popup.ev}
          anchor={popup.anchor}
          calendar={calendars.find((c) => c.id === popup.ev.calendar_id) ?? null}
          color={
            sourceColors(
              calendars.map((c) => c.id),
              system,
              accent,
              colorblind,
            ).get(popup.ev.calendar_id) ?? "var(--ink4)"
          }
          onClose={() => setPopup(null)}
          onOpenProject={(p) => {
            setPopup(null);
            onOpenProject(p);
          }}
          describeSeries={describeSeries}
        />
      )}
    </section>
  );
}
