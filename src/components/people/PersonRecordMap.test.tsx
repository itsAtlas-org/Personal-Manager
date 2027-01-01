// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Show on map" on the record (#1397): beside each address and where they are now, for the rows the backend
// says a map shows and no other, and only where there is a map to open. The address stays text that can be
// selected. Invented people.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail } from "../../lib/types";
import type { PlaceKeys } from "../../lib/showPlace";

const getPerson = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { getPerson };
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

const UID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const row = (
  id: number,
  kind: PersonDetail["kind"],
  value: string,
  over: Partial<PersonDetail> = {},
): PersonDetail => ({
  id,
  kind,
  label: "",
  value,
  parts: null,
  from_date: null,
  to_date: null,
  is_current: false,
  position: id,
  ...over,
});

const ADA: Person = {
  id: 1,
  uid: UID,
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
  details: [
    row(11, "address", "1 Example Road\nLeeds"),
    row(12, "address", "2 Example Quay, Bristol", { to_date: "2020" }),
    row(13, "phone", "+44 1632 960 001"),
    row(14, "location", "Lisbon", { from_date: "2026-03" }),
    row(15, "location", "Porto", { from_date: "2025", to_date: "2026-02" }),
  ],
  labels: [],
  last_met: null,
  timeline: { entries: [], next: null },
  sources: [],
  projects: [],
  on_map: [11, 14],
};

async function show(person: Person, onShowPlace?: (place: PlaceKeys) => void) {
  getPerson.mockResolvedValue(person);
  const nothing = vi.fn();
  render(
    <ThemeProvider>
      <PersonRecord
        row={{
          id: 1,
          uid: UID,
          display_name: "Ada Example",
          primary: null,
          company: null,
          labels: [],
          starred: false,
          last_met: null,
          link_states: {},
          trashed_at: null,
          birthday: null,
          leap_day: null,
        }}
        version={0}
        labels={[]}
        run={async () => true}
        onEdit={nothing}
        onStar={nothing}
        onToggleLabel={nothing}
        onNewLabel={nothing}
        onShowPlace={onShowPlace}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
}
const buttons = () =>
  screen
    .queryAllByRole("button", { name: /^Show on map/ })
    .map((b) => b.getAttribute("aria-label"));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Show on map", () => {
  it("is beside the address they have and where they are now, and beside nothing else", async () => {
    await show(ADA, vi.fn());
    expect(buttons()).toEqual(["Show on map: 1 Example Road Leeds", "Show on map: Lisbon"]);
  });

  it("asks for that row by its three keys", async () => {
    const asked = vi.fn();
    await show(ADA, asked);
    for (const button of screen.getAllByRole("button", { name: /^Show on map/ })) {
      fireEvent.click(button);
    }
    expect(asked.mock.calls).toEqual([
      [{ person: UID, kind: "address", id: "11" }],
      [{ person: UID, kind: "now", id: "14" }],
    ]);
  });

  it("leaves the address as text to select, with Copy beside it", async () => {
    await show(ADA, vi.fn());
    const address = screen.getByText(/1 Example Road/);
    expect(address.closest("button, a")).toBeNull();
    expect(screen.getByRole("button", { name: "Copy 1 Example Road Leeds" })).toBeTruthy();
  });

  it("isn't there where there is no map, nor for a record without a place on it", async () => {
    await show(ADA);
    expect(buttons()).toEqual([]);
    cleanup();
    await show({ ...ADA, on_map: [] }, vi.fn());
    expect(buttons()).toEqual([]);
    cleanup();
    const { on_map, ...older } = ADA;
    expect(on_map).toHaveLength(2);
    await show(older, vi.fn());
    expect(buttons()).toEqual([]);
  });
});
