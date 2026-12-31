// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A project page's meetings (#1333): the upcoming events linked to it, and under them the ones PM
// thinks may belong there. A row opens the Calendar's own details pop-up (`MeetingPopup`), which is
// where a link is changed or taken off. There is no picker here to add one: a link is made on the
// event. The data is the page's (`lib/useProjectMeetings`).

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type { Calendar, ProjectMeeting, ProjectMeetings } from "../lib/types";
import { calendarOverview, setEventProject } from "../lib/ipc";
import type { OpenMeeting } from "../lib/useProjectMeetings";
import { sourceColors, useTheme } from "../theme";
import { Button } from "./ui";
import { CalendarEventPopover } from "./calendar/parts/CalendarEventPopover";
import { describeSeries } from "./calendar/edit/useEventWrites";
import { whenText } from "./calendar/parts/whenText";
import { say } from "../kit/lib/words";

/** How many upcoming meetings show before "Show all". */
const FIRST = 3;

const titleOf = (m: ProjectMeeting) => m.summary.trim() || say("(no title)");

/** One meeting, as a button that opens its details. The title is text, never Markdown. */
function Row({
  meeting,
  onOpen,
}: {
  meeting: ProjectMeeting;
  onOpen: (open: Omit<OpenMeeting, "after">) => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      data-meeting={meeting.uid ?? undefined}
      data-row={meeting.id}
      onClick={(e) =>
        onOpen({ meeting, anchor: e.currentTarget.getBoundingClientRect(), from: e.currentTarget })
      }
      className="block w-full rounded-[var(--radius-sm)] px-1 py-1 text-left hover:bg-surface"
    >
      <span className="block text-sm text-ink2 [overflow-wrap:anywhere]">{titleOf(meeting)}</span>{" "}
      <span className="block font-num text-xs text-ink3">
        {meeting.repeats ? (
          say("{meeting} · repeats", { meeting: whenText(meeting) })
        ) : (
          <>
            {whenText(meeting)}
            {""}
          </>
        )}
      </span>
    </button>
  );
}

/** What the page may ask of the list. */
export interface MeetingsPanelHandle {
  /** Put focus on `meeting`'s row, wherever it is listed now, showing more of the list if that's
   *  where. For a pop-up that has just closed. Listed nowhere: the first of the rows `after` it
   *  that still is, else the heading. */
  focusMeeting: (meeting: ProjectMeeting, after: string[]) => void;
}

/** Where `meeting` is in `list`: its own row, else another of the same event; -1 for neither. */
function indexOfMeeting(list: ProjectMeeting[], meeting: ProjectMeeting): number {
  const own = list.findIndex((m) => m.id === meeting.id);
  return own >= 0 ? own : list.findIndex((m) => !!meeting.uid && m.uid === meeting.uid);
}

export function ProjectMeetingsPanel({
  ref,
  project,
  meetings,
  refresh,
  onOpen,
  onEmptied,
}: {
  ref?: Ref<MeetingsPanelHandle>;
  project: string;
  meetings: ProjectMeetings;
  refresh: () => Promise<ProjectMeetings | null>;
  onOpen: (open: OpenMeeting) => void;
  /** An answer given here left nothing to list, so this panel is going. */
  onEmptied: () => void;
}) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failed, setFailed] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Where focus goes once the lists have changed under what had it: the row of an event (by its
  // iCal ID), the first suggestion still there, the row "Show all" brought into view, or the row of
  // the meeting whose pop-up has just closed.
  const focusNext = useRef<
    { uid: string } | { suggestion: true } | { row: number } | { closed: ProjectMeeting } | null
  >(null);

  useImperativeHandle(
    ref,
    () => ({
      focusMeeting(meeting, after) {
        const listed = [...meetings.upcoming, ...meetings.suggested];
        const target =
          indexOfMeeting(listed, meeting) >= 0
            ? meeting
            : after.map((id) => listed.find((m) => m.id === id)).find((m) => !!m);
        // With neither, its own row isn't there to be found, so the heading takes focus.
        focusNext.current = { closed: target ?? meeting };
        if (target && indexOfMeeting(meetings.upcoming, target) >= FIRST) setAll(true);
      },
    }),
    [meetings],
  );

  useEffect(() => {
    const next = focusNext.current;
    const root = rootRef.current;
    if (!next || !root) return;
    // Moved elsewhere meanwhile: leave the user where they are. A closed pop-up's focus is only
    // ever picked up when it went nowhere: a click outside has put it where the user wants it.
    const at = document.activeElement;
    if (at && at !== document.body && ("closed" in next || !root.contains(at))) {
      focusNext.current = null;
      return;
    }
    const rows = [...root.querySelectorAll<HTMLElement>("[data-upcoming] button")];
    let target: HTMLElement | null | undefined;
    if ("row" in next) {
      target = rows[next.row];
    } else if ("suggestion" in next) {
      target = root.querySelector<HTMLElement>("[data-suggested] [data-answer]");
    } else if ("uid" in next) {
      target = rows.find((el) => el.dataset.meeting === next.uid);
    } else {
      const { id, uid } = next.closed;
      const any = [...root.querySelectorAll<HTMLElement>("button[data-row]")];
      target =
        any.find((el) => el.dataset.row === id) ?? any.find((el) => el.dataset.meeting === uid);
    }
    focusNext.current = null;
    (target ?? headingRef.current)?.focus();
  });

  /** A suggestion answered: linked here, or in no project. Either covers every time it repeats. */
  async function answer(meeting: ProjectMeeting, link: boolean) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed("");
    try {
      await setEventProject(meeting.id, link ? project : null, "every");
      const now = await refresh();
      if (now && now.upcoming.length === 0 && now.suggested.length === 0) {
        onEmptied();
      } else if (now) {
        // Linked further down than the list shows: show it all, for focus to go to it.
        if (link && now.upcoming.findIndex((m) => m.uid === meeting.uid) >= FIRST) setAll(true);
        focusNext.current = link && meeting.uid ? { uid: meeting.uid } : { suggestion: true };
      }
    } catch (e) {
      setFailed(String(e));
      // The event may have gone from the calendar: show what is there now.
      void refresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const shown = all ? meetings.upcoming : meetings.upcoming.slice(0, FIRST);

  // What follows the row is noted as it opens: once it's unlinked, its place can't be told.
  const openRow = (open: Omit<OpenMeeting, "after">) => {
    const ids = [...meetings.upcoming, ...meetings.suggested].map((m) => m.id);
    onOpen({ ...open, after: ids.slice(ids.indexOf(open.meeting.id) + 1) });
  };

  return (
    <div ref={rootRef} className="px-4 pb-3 pt-3" data-help="project-meetings">
      <h2 ref={headingRef} tabIndex={-1} className="pm-h3 font-head text-sm font-semibold text-ink">
        {say("Meetings")}
      </h2>
      {shown.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5" data-upcoming>
          {shown.map((m) => (
            <li key={m.id}>
              <Row meeting={m} onOpen={openRow} />
            </li>
          ))}
        </ul>
      )}
      {shown.length < meetings.upcoming.length && (
        <Button
          variant="tertiary"
          size="sm"
          onClick={() => {
            focusNext.current = { row: FIRST };
            setAll(true);
          }}
        >
          {say("Show all {n}", { n: meetings.upcoming.length })}
        </Button>
      )}
      {meetings.suggested.length > 0 && (
        <>
          <h3 className="mt-3 text-xs text-ink3">{say("Might belong here")}</h3>
          <ul className="mt-1 flex flex-col gap-2" data-suggested>
            {meetings.suggested.map((m) => (
              <li key={m.id}>
                <Row meeting={m} onOpen={openRow} />
                <div className="mt-1 flex flex-wrap gap-2 px-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    data-answer
                    aria-label={say("Link {m}", { m: titleOf(m) })}
                    aria-disabled={busy || undefined}
                    onClick={() => void answer(m, true)}
                  >
                    {say("Link")}
                  </Button>
                  <Button
                    variant="tertiary"
                    size="sm"
                    aria-label={say("Not this project: {m}", { m: titleOf(m) })}
                    aria-disabled={busy || undefined}
                    onClick={() => void answer(m, false)}
                  >
                    {say("Not this project")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {/* Always there (empty, it takes no room), so a screen reader hears it. */}
      <p role="status" className="text-xs text-st-due [overflow-wrap:anywhere]">
        {failed}
      </p>
    </div>
  );
}

/** The details of a meeting opened from the list: the Calendar's pop-up, to read and to change the
 *  project in, as Focus › Upcoming shows it (nothing of the event itself is editable here). */
export function MeetingPopup({
  event,
  anchor,
  onClose,
}: {
  event: ProjectMeeting;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const { system, accent, colorblind } = useTheme();
  // For the calendar's name and colour. Read before the pop-up shows, so neither changes under the
  // reader; a failed read shows it without them.
  const [calendars, setCalendars] = useState<Calendar[] | null>(null);
  useEffect(() => {
    let alive = true;
    calendarOverview()
      .then((o) => {
        if (alive) setCalendars(o.calendars);
      })
      .catch(() => {
        if (alive) setCalendars([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const colors = useMemo(
    () =>
      sourceColors(
        (calendars ?? []).map((c) => c.id),
        system,
        accent,
        colorblind,
      ),
    [calendars, system, accent, colorblind],
  );

  if (!calendars) return null;
  return (
    <CalendarEventPopover
      event={event}
      anchor={anchor}
      calendar={calendars.find((c) => c.id === event.calendar_id) ?? null}
      color={colors.get(event.calendar_id) ?? "var(--ink4)"}
      onClose={onClose}
      describeSeries={describeSeries}
    />
  );
}
