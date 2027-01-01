// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pin line on the record ("Pinned to the building", with the credit) for a pin stored while PM
// had an online address search. A row without one says nothing, and nothing on the record looks an
// address up. Invented people; public landmarks.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail, PlacePin } from "../../lib/types";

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

import { ThemeProvider } from "../../theme";
import { PersonRecord } from "./PersonRecord";

const pin = (precision: PlacePin["precision"]): PlacePin => ({
  lat: 51.5,
  lon: -0.12,
  precision,
  country_code: "GB",
  source: "photon",
  at: "2026-12-18",
});

function detail(over: Partial<PersonDetail>): PersonDetail {
  return {
    id: 5,
    kind: "address",
    label: "Home",
    value: "number ten\nLondon",
    parts: null,
    from_date: null,
    to_date: null,
    is_current: false,
    position: 0,
    ...over,
  };
}

function person(details: PersonDetail[]): Person {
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
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    details,
    labels: [],
    last_met: null,
    timeline: { entries: [], next: null },
    sources: [],
    projects: [],
  };
}

const run = vi.fn(async (write: () => Promise<unknown>) => {
  await write();
  return true;
});

async function show(p: Person) {
  ipc.getPerson.mockResolvedValue(p);
  render(
    <ThemeProvider>
      <PersonRecord
        row={{
          id: 1,
          uid: p.uid,
          display_name: p.display_name,
          primary: null,
          company: null,
          labels: [],
          starred: false,
          last_met: null,
          link_states: {},
          trashed_at: p.trashed_at,
          birthday: null,
          leap_day: null,
        }}
        version={0}
        labels={[]}
        run={run}
        onEdit={vi.fn()}
        onStar={vi.fn()}
        onToggleLabel={vi.fn()}
        onNewLabel={vi.fn()}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
  await act(async () => {});
}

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
});
afterEach(cleanup);

describe("the pin line", () => {
  it("says how exact the pin is, with OpenStreetMap's credit", async () => {
    await show(person([detail({ place: pin("building") })]));
    expect(screen.getByText(/Pinned to the building/).textContent).toContain(
      "© OpenStreetMap contributors",
    );
  });

  it.each([
    ["street", "Pinned to the street"],
    ["postcode", "Pinned to the postcode area"],
    ["city", "Pinned to the town"],
    ["region", "Pinned to the region"],
    ["country", "Pinned to the country"],
  ] as const)("reads %s as %s", async (precision, words) => {
    await show(person([detail({ place: pin(precision) })]));
    expect(screen.getByText(new RegExp(words))).toBeTruthy();
  });

  it("says nothing for an address or a place with no pin, and offers no search", async () => {
    await show(person([detail({}), detail({ id: 6, kind: "location", value: "Lisbon" })]));
    expect(document.body.textContent).not.toMatch(/No pin|Pinned|OpenStreetMap|Find on map/);
  });

  it("shows a pinned place under where they are now", async () => {
    await show(person([detail({ id: 6, kind: "location", value: "Lisbon", place: pin("city") })]));
    expect(screen.getByText(/Pinned to the town/)).toBeTruthy();
  });
});
