// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A person's time on the three screens that show it: the list's chip, the record's line (which says
// what would settle it where the place is too wide) and a guest on the meeting card. "Here" is set by
// the test, so nothing depends on the machine's zone or the hour it runs. Invented people.

import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwedMeeting, Person, PersonDetail, PersonRow, ZoneHint } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getPerson: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      // A subscription (`onX`) answers with the way to stop it, anything else with an empty list.
      if (!(prop in target))
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      return target[prop];
    },
  });
});

const here = vi.hoisted(() => ({
  deviceZone: "Europe/London" as string | null,
  timeZone: "Europe/London",
}));
vi.mock("../../theme", async (original) => ({
  ...(await original<typeof import("../../theme")>()),
  useOptionalUserTime: () => here,
}));

import { formatClock } from "../../lib/format";
import { ThemeProvider } from "../../theme";
import { MeetCard } from "./MeetCard";
import { PeopleList } from "./PeopleList";
import { PersonRecord } from "./PersonRecord";

const clock = (h: number, m: number) => formatClock(new Date(2000, 0, 15, h, m));

const hint = (over: Partial<ZoneHint>): ZoneHint => ({
  source: "home",
  detail_id: 5,
  zone: null,
  country: "",
  areas: [],
  ...over,
});
const TOKYO = hint({ zone: "Asia/Tokyo" });

function row(id: number, name: string, zone_hint: ZoneHint | null): PersonRow {
  return {
    id,
    uid: String(id).padStart(32, "0"),
    display_name: name,
    primary: null,
    company: null,
    labels: [],
    starred: false,
    last_met: null,
    link_states: {},
    trashed_at: null,
    birthday: null,
    leap_day: null,
    zone_hint,
  };
}

function detail(over: Partial<PersonDetail> = {}): PersonDetail {
  return {
    id: 5,
    kind: "address",
    label: "home",
    value: "United States",
    parts: null,
    from_date: null,
    to_date: null,
    is_current: false,
    position: 0,
    ...over,
  };
}

function person(zone_hint: ZoneHint | null, details: PersonDetail[] = [detail()]): Person {
  return {
    id: 1,
    uid: "1".padStart(32, "0"),
    display_name: "Ada Example",
    given_name: "Ada",
    middle_name: "",
    family_name: "Example",
    name_prefix: "",
    name_suffix: "",
    birthday: null,
    leap_day: null,
    met_where: "",
    met_on: null,
    notes: "",
    starred: false,
    trashed_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    details,
    labels: [],
    last_met: null,
    timeline: { entries: [], next: null },
    sources: [],
    projects: [],
    zone_hint,
  };
}

const run = vi.fn(async (write: () => Promise<unknown>) => {
  await write();
  return true;
});

function record(version: number) {
  return (
    <ThemeProvider>
      <PersonRecord
        row={row(1, "Ada Example", null)}
        version={version}
        labels={[]}
        run={run}
        onEdit={vi.fn()}
        onStar={vi.fn()}
        onToggleLabel={vi.fn()}
        onNewLabel={vi.fn()}
      />
    </ThemeProvider>
  );
}

async function show(p: Person) {
  ipc.getPerson.mockResolvedValue(p);
  const view = render(record(0));
  await act(async () => {});
  await act(async () => {});
  return view;
}

const line = () => document.querySelector('[data-help="people-time"]');

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  here.deviceZone = "Europe/London";
  here.timeZone = "Europe/London";
  // Only the clock is held still: promises and timers run as ever.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-15T09:40:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the list", () => {
  const list = (rows: PersonRow[], inTrash = false) =>
    render(
      <ThemeProvider>
        <PeopleList
          rows={rows}
          chipNames={new Map()}
          labelsAbove={new Map()}
          checked={new Set()}
          activeId={null}
          inTrash={inTrash}
          onOpen={vi.fn()}
          onToggle={vi.fn()}
          onStar={vi.fn()}
          onRestore={vi.fn()}
          onMenu={vi.fn()}
        />
      </ThemeProvider>,
    );
  const rowOf = (name: string) => screen.getByText(name).closest("li")!;

  it("shows a difference only where there is one, with the words for a screen reader", () => {
    list([
      row(1, "Ada", TOKYO),
      row(2, "Ben", hint({ country: "GB" })),
      row(3, "Cal", hint({ country: "US" })),
      row(4, "Dee", hint({ country: "IN" })),
      row(5, "Eli", null),
    ]);
    expect(within(rowOf("Ada")).getByText("+9 h")).toBeTruthy();
    expect(within(rowOf("Ada")).getByText("9 hours ahead of you")).toBeTruthy();
    expect(within(rowOf("Dee")).getByText("+5 h 30")).toBeTruthy();
    for (const name of ["Ben", "Cal", "Eli"]) {
      expect(rowOf(name).querySelector('[data-help="people-time"]')).toBeNull();
    }
  });

  it("measures from this computer, and from PM's zone only when the computer's is unknown", () => {
    here.deviceZone = "Asia/Tokyo";
    list([row(1, "Ada", hint({ country: "GB" }))]);
    expect(screen.getByText("−9 h")).toBeTruthy();
    expect(screen.getByText("9 hours behind you")).toBeTruthy();
    cleanup();
    here.deviceZone = null;
    here.timeZone = "Asia/Kolkata";
    list([row(1, "Ada", TOKYO)]);
    expect(screen.getByText("+3 h 30")).toBeTruthy();
  });

  it("says nothing in Trash", () => {
    list([{ ...row(1, "Ada", TOKYO), trashed_at: "2026-01-01T00:00:00.000Z" }], true);
    expect(line()).toBeNull();
  });
});

describe("the record", () => {
  it("says how far ahead they are, their time, and what it is from", async () => {
    await show(person(TOKYO));
    expect(line()!.textContent).toBe(
      `9 hours ahead · ${clock(18, 40)} there · from their home address`,
    );
  });

  it("says so when the clocks agree, and tomorrow when the date differs", async () => {
    await show(person(hint({ source: "now", country: "GB" })));
    expect(line()!.textContent).toBe(
      `Same time as you · ${clock(9, 40)} there · from where they are now`,
    );
    cleanup();
    vi.setSystemTime(new Date("2026-01-15T20:00:00Z"));
    await show(person(hint({ source: "address", zone: "Asia/Tokyo" })));
    expect(line()!.textContent).toBe(
      `9 hours ahead · ${clock(5, 0)} there tomorrow · from their address`,
    );
  });

  it("draws nothing for someone with no address or place", async () => {
    await show(person(null, []));
    expect(line()).toBeNull();
  });

  it("says why there is no time, and what in the address would settle it", async () => {
    await show(person(hint({ country: "US" })));
    // True of a whole country and of words PM can't place ("my mum's") alike.
    expect(line()!.textContent).toContain(
      "PM can't tell the time there: the place is too wide, or not one it knows · from their home address",
    );
    expect(line()!.textContent).toContain(
      "A country in the address helps, and for a big country the state or region too. So does saying where they are now.",
    );
    expect(line()!.querySelector("button, [role='combobox']")).toBeNull();
  });

  it("says what would settle a place they are at now", async () => {
    const at = detail({ id: 9, kind: "location", label: "", value: "somewhere in the States" });
    await show(person(hint({ source: "now", detail_id: 9, country: "US" }), [at]));
    expect(line()!.textContent).toContain("Adding the country to where they are now helps");
  });
});

describe("the meeting card", () => {
  const meeting: OwedMeeting = {
    uid: "event-1",
    start: "2026-01-14T09:00:00Z",
    end: "2026-01-14T09:30:00Z",
    title: "Catch up",
    all_day: false,
    recurs: false,
    you_listed: true,
    known: [
      { id: 1, display_name: "Ada", email: "ada@example.org", reply: "yes", zone_hint: TOKYO },
      { id: 2, display_name: "Ben", email: "ben@example.org", reply: "yes", zone_hint: null },
    ],
    unknown: [],
  };

  it("says each known guest's time beside their name", () => {
    render(
      <ThemeProvider>
        <MeetCard meeting={meeting} onAnswered={() => {}} />
      </ThemeProvider>,
    );
    const guest = (name: string) => screen.getByText(name).closest("li")!;
    expect(within(guest("Ada")).getByText(`9 hours ahead · ${clock(18, 40)} there`)).toBeTruthy();
    expect(guest("Ben").querySelector('[data-help="people-time"]')).toBeNull();
    // A screen reader on the tick box hears the time after the reply.
    const described = screen
      .getByRole("checkbox", { name: "Ada was there" })
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain(`9 hours ahead · ${clock(18, 40)} there`);
  });
});
