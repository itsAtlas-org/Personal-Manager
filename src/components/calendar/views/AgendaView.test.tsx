// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Agenda draws the event being made (#884, C10c) as its ghost: dashed, in its calendar's colour,
// never greyed as past, named as the new event, and marked so a click on it isn't a click outside
// quick create; a synced row beside it is drawn and named as ever.

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../../lib/types";
import { DRAFT_EVENT_ID, TASK_CALENDAR_ID } from "../../../lib/calendar-layout";
import { formatClock } from "../../../lib/format";

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { AgendaView } from "./AgendaView";

afterEach(cleanup);

const ev = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "e1",
  calendar_id: "home",
  summary: "Synced",
  description: null,
  location: null,
  start: "2026-10-12T09:00:00",
  end: "2026-10-12T10:00:00",
  all_day: false,
  html_link: null,
  uid: null,
  ...over,
});

// A row says its time in the reader's own clock (09:00 here, 09:00 AM on CI's runner), so the names
// are built with the helper the view uses and hold in any locale.
const clock = (h: number) => formatClock(new Date(2026, 9, 12, h));

function agenda(events: CalendarEvent[]) {
  render(
    <AgendaView
      events={events}
      fromDay={new Date(2026, 9, 12)}
      colorOf={(id) => (id === "work" ? "#336699" : "#993366")}
      // Both rows are over by now: a synced one greys, the ghost doesn't.
      now={new Date(2026, 9, 20)}
      onEventClick={vi.fn()}
    />,
  );
}

describe("AgendaView", () => {
  it("draws the new event's ghost dashed and named as new, beside a synced row as ever", () => {
    agenda([
      ev({}),
      ev({
        id: DRAFT_EVENT_ID,
        calendar_id: "work",
        summary: "Dentist",
        start: "2026-10-12T11:00:00",
      }),
    ]);
    const ghost = screen.getByRole("button", {
      name: `New event, not saved yet: ${clock(11)}, Dentist`,
    });
    expect(ghost.className).toContain("outline-dashed");
    expect(ghost.className).toContain("-outline-offset-1");
    expect(ghost.className).not.toContain("opacity-60");
    expect(ghost.hasAttribute("data-draft-event")).toBe(true);
    expect(ghost.style.borderLeftColor).toBe("rgb(51, 102, 153)");
    const synced = screen.getByRole("button", { name: new RegExp(`^${clock(9)}\\s*Synced$`) });
    expect(synced.className).not.toContain("outline-dashed");
    expect(synced.className).toContain("opacity-60");
    expect(synced.hasAttribute("data-draft-event")).toBe(false);
    expect(synced.style.borderLeftColor).toBe("rgb(153, 51, 102)");
  });

  it("names a ghost a save may have made without saying it isn't saved", () => {
    agenda([
      {
        ...ev({ id: DRAFT_EVENT_ID, summary: "Dentist" }),
        draft_state: "unsure",
      } as CalendarEvent,
    ]);
    expect(
      screen.getByRole("button", {
        name: `New event, PM may already have made it: ${clock(9)}, Dentist`,
      }),
    ).toBeTruthy();
  });

  // #884 C14b: an event the user declined (the calendar marks it, `markDeclined`) is struck
  // through, as Google draws it, and its name says so; any other is drawn as ever.
  it("lists an event of several days on each of them, saying which day it is", () => {
    agenda([
      ev({ id: "t", summary: "Trip", start: "2026-10-12", end: "2026-10-14", all_day: true }),
      ev({ id: "n", summary: "Night", start: "2026-10-12T22:00:00", end: "2026-10-13T02:00:00" }),
    ]);
    const rows = screen.getAllByRole("button").map((r) => r.textContent?.replace(/\s+/g, " "));
    const at = (h: number) => clock(h).replace(/\s+/g, " ");
    expect(rows).toEqual([
      "all-dayTrip (Day 1/2)",
      `${at(22)}Night (Day 1/2)`,
      "all-dayTrip (Day 2/2)",
      `→ ${at(2)}Night (Day 2/2)`,
    ]);
  });

  it("strikes through an event the user declined, and says so", () => {
    agenda([
      { ...ev({ id: "d", summary: "Review" }), declined: true } as CalendarEvent,
      ev({ id: "p", summary: "Plain", start: "2026-10-12T11:00:00" }),
    ]);
    const row = screen.getByRole("button", { name: `${clock(9)}, Review, declined` });
    expect(within(row).getByText("Review").className).toContain("line-through");
    const plain = screen.getByRole("button", { name: new RegExp(`^${clock(11)}\\s*Plain$`) });
    expect(within(plain).getByText("Plain").className).not.toContain("line-through");
  });

  // #1090: when a filter (Hide done, All-day) is why nothing is left, the empty list says so
  // instead of the plain line, which would read as nothing being on the calendar at all.
  it("says what the calendar gives it when the list is empty, and the plain line otherwise", () => {
    const empty = (emptyText?: string) =>
      render(
        <AgendaView
          events={[]}
          fromDay={new Date(2026, 9, 12)}
          colorOf={() => "#336699"}
          emptyText={emptyText}
        />,
      );
    empty("No all-day events in view.");
    expect(screen.getByText("No all-day events in view.")).toBeTruthy();
    expect(screen.queryByText("No events in view.")).toBeNull();
    cleanup();
    empty();
    expect(screen.getByText("No events in view.")).toBeTruthy();
  });

  // Late work stands out (#1090): a task's overdue "Due:" chip is open work, not something over.
  it("never greys a task's overdue chip, though its day has passed", () => {
    agenda([
      ev({
        id: "task:5",
        calendar_id: TASK_CALENDAR_ID,
        summary: "Due: Send the deck",
        start: "2026-10-12",
        end: null,
        all_day: true,
      }),
      ev({ id: "p", summary: "Plain" }),
    ]);
    const chip = screen.getByText("Due: Send the deck").closest("li");
    expect(chip?.className).not.toContain("opacity-60");
    // A synced row from the same day is over, and recedes as ever.
    expect(screen.getByText("Plain").closest("li")?.className).toContain("opacity-60");
  });
});
