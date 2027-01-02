// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar visibility list: the first-party overlays, the other mods', then every synced calendar
// grouped by account, each a source-colour dot + checkbox + name. Toggling is instant LOCAL view state (never
// re-syncs or purges — see calendarPrefs); it shows only *visibility*. Which calendars sync at all is
// `calendars.selected`, owned by Connectors settings.
//
// Extracted so the sidebar block and the header popover are literally the same rows rather than two
// implementations that drift. It is also the colour-blind legend — the shape beside each name is what
// makes the shaped dots in the grid readable — so `shapeOf` must be threaded wherever it is rendered.

import { useMemo } from "react";
import type { Calendar, CalendarAccount, CalendarOverlay, CalendarOverview } from "../../lib/types";
import { otherMods } from "../../lib/calendarOverlays";
import {
  BIRTHDAY_CALENDAR_ID,
  MILESTONE_CALENDAR_ID,
  PINBOARD_CALENDAR_ID,
  TASK_CALENDAR_ID,
} from "../../lib/calendar-layout";
import { cn, IconButton } from "../ui";
import { SourceDot } from "./parts/SourceDot";
import { changeable, manageable, type Managed } from "../../lib/calendarEdit/manage";
import { keepUnmarked, type TickRun, useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

export interface CalendarSourceListProps {
  accounts: CalendarAccount[];
  calendars: Calendar[];
  /** The mods that put dates on the calendar (`useCalendarOverlays`): a row each. */
  overlays: readonly CalendarOverlay[];
  /** Calendar ids the user has hidden from the view. */
  hidden: Set<string>;
  onToggle: (calendarIds: readonly string[], shown: boolean) => void;
  colorOf: (calendarId: string) => string;
  shapeOf?: (calendarId: string) => number | undefined;
  /** Hide calendars that aren't selected in Connectors. They mirror no events and can never show
   *  one, which is far more conspicuous inline than tucked inside a popover. */
  hideUnselected?: boolean;
  /** Whether PM may edit each account (`CalendarOverview.editing`), and what opens the window for a
   *  calendar or a new one (#1724). Without them the list only shows and hides. */
  editing?: CalendarOverview["editing"];
  onManage?: (what: Managed) => void;
}

const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  outlook: "Outlook",
  microsoft: "Outlook",
  icloud: "iCloud",
};

interface Group {
  key: string;
  label: string;
  calendars: Calendar[];
}

/** One row — a synced calendar or a first-party overlay pseudo-calendar. The `hidden` set is generic
 *  over arbitrary ids, so both toggle through exactly the same path. */
function SourceRow({
  id,
  label,
  hidden,
  run,
  colorOf,
  shapeIndex,
  only,
  onManage,
}: {
  id: string;
  label: string;
  hidden: Set<string>;
  run: TickRun<string>;
  colorOf: (calendarId: string) => string;
  shapeIndex?: number;
  /** What of the calendar its window changes. */
  only?: "all" | "colour" | null;
  /** Opens the calendar's own window; only for one PM may change. */
  onManage?: () => void;
}) {
  const shown = !hidden.has(id);
  return (
    <li className="group flex items-center">
      <label
        onMouseDown={keepUnmarked}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-sm text-ink hover:bg-surface"
      >
        <input
          type="checkbox"
          checked={shown}
          onChange={(e) => run.tick(e, id, e.target.checked)}
          className="accent-[var(--accent)]"
        />
        <SourceDot
          color={colorOf(id)}
          shapeIndex={shapeIndex}
          className={cn(!shown && "opacity-40")}
        />
        <span className={cn("truncate", !shown && "text-ink3")}>{label}</span>
      </label>
      {onManage && (
        <IconButton
          label={
            only === "colour"
              ? say("Colour of {calendar}", { calendar: label })
              : say("Name, colour and sharing of {calendar}", { calendar: label })
          }
          data-help="calendar-manage"
          onClick={onManage}
        >
          <span aria-hidden>⋯</span>
        </IconButton>
      )}
    </li>
  );
}

export function CalendarSourceList({
  accounts,
  calendars,
  overlays,
  hidden,
  onToggle,
  colorOf,
  shapeOf,
  hideUnselected = false,
  editing,
  onManage,
}: CalendarSourceListProps) {
  /** The account a list stands under, where its calendars have a window. */
  const accountOf = (key: string) => (onManage ? accounts.find((a) => a.id === key) : undefined);
  const shownCalendars = useMemo(
    () => (hideUnselected ? calendars.filter((c) => c.selected) : calendars),
    [calendars, hideUnselected],
  );

  const groups = useMemo<Group[]>(() => {
    const labelFor = new Map(accounts.map((a) => [a.id, a.email || a.label] as const));
    const bySource = new Map<string, Calendar[]>();
    for (const c of shownCalendars) {
      const list = bySource.get(c.source_id);
      if (list) list.push(c);
      else bySource.set(c.source_id, [c]);
    }
    const named = [...bySource.entries()].map(([sourceId, cals]) => ({
      key: sourceId,
      label: labelFor.get(sourceId) ?? say("(calendar)"),
      calendars: cals,
    }));
    // A Google account and an Apple ID can be at one address: then each says whose it is.
    const times = new Map<string, number>();
    for (const g of named) times.set(g.label, (times.get(g.label) ?? 0) + 1);
    return named.map((g) => {
      const provider = PROVIDER_NAMES[g.calendars[0].provider];
      return times.get(g.label)! > 1 && provider ? { ...g, label: `${g.label} · ${provider}` } : g;
    });
  }, [accounts, shownCalendars]);

  const pinboard = overlays.some((o) => o.source === PINBOARD_CALENDAR_ID);
  const mods = otherMods(overlays);
  // As they stand below, through the headings.
  const run = useTickRun(
    [
      MILESTONE_CALENDAR_ID,
      TASK_CALENDAR_ID,
      BIRTHDAY_CALENDAR_ID,
      ...(pinboard ? [PINBOARD_CALENDAR_ID] : []),
      ...mods.map((o) => o.source),
      ...groups.flatMap((g) => g.calendars.map((c) => c.id)),
    ],
    onToggle,
  );

  return (
    <>
      {/* The first-party overlays — pseudo-calendars you can show/hide like any synced one. Shown even
          with no calendars connected, since milestones, tasks, birthdays and pinboard entries exist
          independently. The Pinboard's only while there is a Pinboard. */}
      <div className="mb-1">
        <p className="truncate px-2 pb-0.5 pt-1 text-[0.6875rem] font-semibold text-ink3">
          {say("Personal Manager")}
        </p>
        <ul>
          <SourceRow
            id={MILESTONE_CALENDAR_ID}
            label={say("Milestones")}
            hidden={hidden}
            run={run}
            colorOf={colorOf}
          />
          <SourceRow
            id={TASK_CALENDAR_ID}
            label={say("Tasks")}
            hidden={hidden}
            run={run}
            colorOf={colorOf}
          />
          {/* Google's and those of the people in PM alike, whichever calendar they are on. */}
          <SourceRow
            id={BIRTHDAY_CALENDAR_ID}
            label={say("Birthdays")}
            hidden={hidden}
            run={run}
            colorOf={colorOf}
          />
          {pinboard && (
            <SourceRow
              id={PINBOARD_CALENDAR_ID}
              label={say("Pinboard")}
              hidden={hidden}
              run={run}
              colorOf={colorOf}
            />
          )}
        </ul>
      </div>
      {/* The other mods', under a heading of their own: a mod picks its row's name, and one that calls
          itself "Tasks" must not sit among PM's own. */}
      {mods.length > 0 && (
        <div className="mb-1">
          <p className="truncate px-2 pb-0.5 pt-1 text-[0.6875rem] font-semibold text-ink3">
            {say("Mods")}
          </p>
          <ul>
            {mods.map((o) => (
              <SourceRow
                key={o.source}
                id={o.source}
                label={o.label}
                hidden={hidden}
                run={run}
                colorOf={colorOf}
              />
            ))}
          </ul>
        </div>
      )}
      {shownCalendars.length === 0 ? (
        <p className="px-2 py-2 text-xs text-ink3">{say("No calendars connected.")}</p>
      ) : (
        groups.map((g) => {
          const account = accountOf(g.key);
          return (
            <div key={g.key} className="mb-1 last:mb-0">
              <div className="flex items-center">
                <p className="min-w-0 flex-1 truncate px-2 pb-0.5 pt-1 text-[0.6875rem] font-semibold text-ink3">
                  {g.label}
                </p>
                {account && manageable(account, editing) && (
                  <IconButton
                    label={say("New calendar in {account}", { account: g.label })}
                    data-help="calendar-manage"
                    onClick={() => onManage?.({ account })}
                  >
                    <span aria-hidden>+</span>
                  </IconButton>
                )}
              </div>
              <ul>
                {g.calendars.map((c) => {
                  const only = account && changeable(account, c, editing);
                  return (
                    <SourceRow
                      key={c.id}
                      id={c.id}
                      label={c.name}
                      hidden={hidden}
                      run={run}
                      colorOf={colorOf}
                      shapeIndex={shapeOf?.(c.id)}
                      only={only}
                      onManage={
                        account && only
                          ? () => onManage?.({ account, calendar: c, only })
                          : undefined
                      }
                    />
                  );
                })}
              </ul>
            </div>
          );
        })
      )}
    </>
  );
}
