// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The top of Focus: the one thing that needs you, in one line, said only from what Focus already
// holds (the project cards and the agenda). The most pressing project that is due soon leads; with
// none, today's next event does; with neither, it says so. Each look dresses the same markup
// (styles/focus.css).

import { useState } from "react";
import type { AgendaEvent, Calendar, ProjectOverview } from "../lib/types";
import { formatDateOnly, weekdayName, monthName, formatClockIso, formatClock } from "../lib/format";
import { DEFAULT_DIR, sortProjects } from "../lib/focusSort";
import { useNowTick } from "../lib/useNowTick";
import { isDaytime, sunTimes } from "../theme/solar";
import { deviceCoords, deviceTimeZone, type Coords } from "../theme/timezones";
import { resolveRangeBounds } from "../lib/calendarGeom";
import { readRange, readRangeBounds } from "../lib/calendarPrefs";
import { wallTimeOf } from "../lib/wallTime";
import { sourceColors, useOptionalUserTime, useTheme } from "../theme";
import { CalendarEventPopover } from "./calendar/parts/CalendarEventPopover";
import { describeSeries } from "./calendar/edit/useEventWrites";
import { Button } from "./ui";
import { say, sayAs, sayCount, sayWith } from "../kit/lib/words";

const DAY = 86_400_000;
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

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
      ? say("today")
      : days === 1
        ? say("tomorrow")
        : days === -1
          ? say("yesterday")
          : days > 1 && days < 7
            ? sayAs("a weekday", "on {day}", { day: weekdayName(new Date(`${due}T12:00:00`)) })
            : sayAs("a day", "on {date}", { date: formatDateOnly(due) });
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

const HOUR = 3_600_000;
/** How long the sun takes to rise or set in the picture, either side of the moment itself. */
const DUSK = HOUR / 2;

/** 8.5 as "08:30". */
const hourText = (h: number) =>
  `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;

type SkyBody = "sun" | "moon" | "sunrise" | "sunset";

/** What is in the sky at `now`: worked out on this device from where the person is (their time zone, or
 *  the location they set). With no place to go by it stays the sun. */
function bodyAt(now: Date, coords: Coords | null): SkyBody {
  if (!coords) return "sun";
  const { sunrise, sunset } = sunTimes(now, coords[0], coords[1]);
  const near = (d: Date | null) => d !== null && Math.abs(d.getTime() - now.getTime()) <= DUSK;
  if (near(sunrise)) return "sunrise";
  if (near(sunset)) return "sunset";
  return isDaytime(now, coords[0], coords[1]) ? "sun" : "moon";
}

/** The sun, the moon, or half a sun on its horizon, centred on nothing: the caller places it. */
function Body({ kind }: { kind: SkyBody }) {
  if (kind === "moon")
    return (
      <path className="pm-lead-moon" d="M4 -11 A11.5 11.5 0 1 0 11 6 A9.5 9.5 0 0 1 4 -11 Z" />
    );
  if (kind === "sun") return <circle r="11" className="pm-lead-sun" />;
  return (
    <>
      <path className="pm-lead-sun" d="M-11 3 A11 11 0 0 1 11 3 Z" />
      <path
        className="pm-lead-horizon"
        d={`M-18 7 H18 ${kind === "sunrise" ? "M-4 -14 L0 -18 L4 -14" : "M-4 -18 L0 -14 L4 -18"}`}
      />
    </>
  );
}

/** The sky's day: an arc over the hours the Calendar shows (its own Work, Day or 24h, and the windows set
 *  for them), with today's events on it and the sun, or the moon, at now. */
function SkyArc({
  events,
  now,
  coords,
}: {
  events: AgendaEvent[];
  now: Date;
  coords: Coords | null;
}) {
  // Read as it draws: the Calendar's choice is made on another tab, and this one is redrawn on return.
  const { startHour, endHour } = resolveRangeBounds(readRange(), readRangeBounds(), coords, now);
  const span = endHour - startHour;
  const at = (d: Date) =>
    Math.min(1, Math.max(0, (d.getHours() + d.getMinutes() / 60 - startHour) / span));
  // A point on the curve M0,90 Q300,-30 600,90.
  const point = (t: number) => ({ x: 600 * t, y: 90 - 240 * t * (1 - t) });
  const body = bodyAt(now, coords);
  const place = point(at(now));
  // Where the light changes, if that is within the hours shown.
  const sky = coords ? sunTimes(now, coords[0], coords[1]) : null;
  const turns = [sky?.sunrise, sky?.sunset].flatMap((d) => {
    const t = d ? at(d) : 0;
    return d && t > 0 && t < 1 ? [{ t, d }] : [];
  });
  const today = events
    .filter((e) => !e.all_day && !e.declined && midnight(new Date(e.start)) === midnight(now))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  // The line has room for about four: those still to come first, earlier ones only to fill it.
  const over = (e: AgendaEvent) => e.ended || new Date(e.end ?? e.start) <= now;
  const named = [...today.filter((e) => !over(e)), ...today.filter(over).reverse()]
    .slice(0, 4)
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  const words = (list: AgendaEvent[]) =>
    list.map((e) => `${formatClockIso(e.start)} ${e.summary}`).join(" · ");
  return (
    <div className="pm-lead-sky" aria-hidden="true" data-body={body}>
      <svg viewBox="-20 -8 640 108" className="block w-full">
        <path d="M0 90 Q300 -30 600 90" fill="none" className="pm-lead-arc" />
        {turns.map(({ t, d }) => {
          const p = point(t);
          return (
            <path key={d.getTime()} d={`M${p.x} ${p.y - 7} v14`} className="pm-lead-turn">
              <title>{formatClock(d)}</title>
            </path>
          );
        })}
        {today.map((e) => {
          const p = point(at(new Date(e.start)));
          return <circle key={e.id} cx={p.x} cy={p.y} r="4.5" className="pm-lead-dot" />;
        })}
        <g transform={`translate(${place.x} ${place.y})`}>
          <g className="pm-lead-body">
            <Body kind={body} />
          </g>
        </g>
      </svg>
      <div className="flex justify-between gap-2 text-xs text-ink3">
        <span className="font-num">{hourText(startHour)}</span>
        <span className="min-w-0 truncate" title={words(today)}>
          {words(named)}
        </span>
        <span className="font-num">{hourText(endHour)}</span>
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
  const userTime = useOptionalUserTime();
  const zone = userTime?.timeZone ?? deviceTimeZone();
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
        {!due
          ? say("is due soon.")
          : due.late
            ? say("was due {when}.", { when: due.when })
            : say("is due {when}.", { when: due.when })}
      </>
    );
    if (hot.standing_still != null) {
      detail.push(
        sayCount(hot.standing_still, "No progress in {n} day.", "No progress in {n} days."),
      );
    }
    if (next)
      detail.push(
        say("Next up is {summary} at {start}.", {
          summary: next.summary,
          start: formatClockIso(next.start),
        }),
      );
    action = (
      <Button variant="primary" onClick={() => onOpenProject(hot.name)}>
        {say("Open project")}
      </Button>
    );
  } else if (next) {
    headline = (
      <>
        {sayWith("<span>{summary}</span> is at {start}.", {
          span: (c) => <span className="pm-lead-mark">{c}</span>,
          summary: next.summary,
          start: formatClockIso(next.start),
        })}
      </>
    );
    if (next.location) detail.push(next.location);
    action = (
      <Button
        variant="secondary"
        onClick={(e) => setPopup({ ev: next, anchor: e.currentTarget.getBoundingClientRect() })}
      >
        {say("Event details")}
      </Button>
    );
  } else if (live.length > 0) {
    headline = say("Nothing is due soon.");
    detail.push(say("Pick a project, or tell PM what changed."));
  } else {
    headline = say("Nothing to focus on yet.");
    detail.push(say("Add some documents, then sort them into projects there, under To review."));
    if (onOpenDocuments) {
      action = (
        <Button variant="primary" onClick={onOpenDocuments}>
          {say("Add documents")}
        </Button>
      );
    }
  }

  return (
    <section className="pm-lead" aria-label={say("What needs you first")}>
      <p className="pm-lead-date">
        <span className="pm-lead-weekday">{weekdayName(now)}</span>{" "}
        <span className="pm-lead-day font-num">{now.getDate()}</span>{" "}
        <span className="pm-lead-month">{monthName(now)}</span>
        {next && <span className="pm-lead-next font-num">{formatClockIso(next.start)}</span>}
      </p>
      <div className="pm-lead-words">
        {/* A newspaper's kicker: the story's project over its headline. */}
        {kicker && system === "front" && <p className="pm-lead-kicker">{kicker}</p>}
        <p className="pm-lead-head">{headline}</p>
        {(detail.length > 0 || (kicker && system !== "front")) && (
          <p className="pm-lead-detail">
            {kicker && system !== "front" ? (
              say("For {kicker}. {join}", { kicker, join: detail.join(" ") })
            ) : (
              <>
                {""}
                {detail.join(" ")}
              </>
            )}
          </p>
        )}
        {action && <div className="pm-lead-action">{action}</div>}
      </div>
      {system === "sky" && (
        <SkyArc events={events} now={now} coords={userTime?.coords ?? deviceCoords()} />
      )}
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
