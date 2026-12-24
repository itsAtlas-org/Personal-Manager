// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pin line on the record ("Pinned to the building", "No pin", with the credit) and Find on map on a
// saved address: choosing a match offers Pin it (the pin alone) or Use this address (the match's
// parts, the flat kept), and the first press on a computer asks. Invented people; public landmarks.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail, PlaceMatch, PlaceSearchState } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getPerson: vi.fn(),
  getPlaceSearch: vi.fn(),
  searchPlaces: vi.fn(),
  setPlaceLookup: vi.fn(),
  pinAddress: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) target[prop] = vi.fn(async () => []);
      return target[prop];
    },
  });
});

import { resetPlaceSearchState } from "../../lib/placeSearchState";
import { ThemeProvider } from "../../theme";
import { PersonRecord } from "./PersonRecord";

const DEFAULT = "https://photon.komoot.io";
const state = (over: Partial<PlaceSearchState> = {}): PlaceSearchState => ({
  on: true,
  service: DEFAULT,
  default_service: DEFAULT,
  is_default: true,
  agreed: true,
  ...over,
});

const DOWNING: PlaceMatch = {
  title: "10 Downing Street",
  subtitle: "London, England, United Kingdom",
  parts: {
    street: "10 Downing Street",
    city: "London",
    postal_code: "SW1A 2AA",
    country: "United Kingdom",
  },
  text: "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom",
  pin: { lat: 51.503488, lon: -0.127697, precision: "building", country_code: "GB" },
};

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

function person(details: PersonDetail[], over: Partial<Person> = {}): Person {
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
    ...over,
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

const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const matches = () => {
  const list = screen.queryByRole("listbox");
  return list ? within(list).queryAllByRole("option") : [];
};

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
  resetPlaceSearchState();
  ipc.getPlaceSearch.mockResolvedValue(state());
  ipc.searchPlaces.mockResolvedValue({ status: "found", matches: [DOWNING] });
  ipc.setPlaceLookup.mockResolvedValue(true);
  ipc.pinAddress.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("the pin line", () => {
  it("says how exact the pin is, with the credit when it came from the address search", async () => {
    await show(
      person([
        detail({
          place: {
            lat: 51.5,
            lon: -0.12,
            precision: "building",
            country_code: "GB",
            source: "photon",
            at: "2026-12-18",
          },
        }),
      ]),
    );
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
    await show(
      person([
        detail({
          place: {
            lat: 1,
            lon: 2,
            precision,
            country_code: "",
            source: "photon",
            at: "2026-12-18",
          },
        }),
      ]),
    );
    expect(screen.getByText(new RegExp(words))).toBeTruthy();
  });

  it("says No pin for an address and a place that have none, with no credit", async () => {
    await show(person([detail({}), detail({ id: 6, kind: "location", value: "Lisbon" })]));
    expect(screen.getAllByText("No pin")).toHaveLength(2);
    expect(document.body.textContent).not.toContain("OpenStreetMap");
  });

  it("says nothing for a row with no pin while the address search is off, but still shows a pin", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await show(
      person([
        detail({}),
        detail({
          id: 6,
          kind: "location",
          value: "Lisbon",
          place: {
            lat: 38.72,
            lon: -9.14,
            precision: "city",
            country_code: "PT",
            source: "photon",
            at: "2026-12-18",
          },
        }),
      ]),
    );
    expect(screen.queryByText("No pin")).toBeNull();
    expect(screen.getByText(/Pinned to the town/)).toBeTruthy();
  });

  it("is drawn on no other kind of row", async () => {
    await show(person([detail({ id: 7, kind: "email", label: "Work", value: "ada@example.com" })]));
    expect(screen.queryByText("No pin")).toBeNull();
    expect(screen.queryByRole("combobox", { name: /on map/ })).toBeNull();
  });
});

describe("Find on map", () => {
  it("is on a saved address, not a place, and not on someone in Trash or with the search off", async () => {
    await show(person([detail({}), detail({ id: 6, kind: "location", value: "Lisbon" })]));
    expect(screen.getAllByRole("combobox", { name: /on map/ })).toHaveLength(1);
    cleanup();
    resetPlaceSearchState();
    await show(person([detail({})], { trashed_at: "2026-12-01T10:00:00Z" }));
    expect(screen.queryByRole("combobox", { name: /on map/ })).toBeNull();
    cleanup();
    resetPlaceSearchState();
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await show(person([detail({})]));
    expect(screen.queryByRole("combobox", { name: /on map/ })).toBeNull();
  });

  it("searches with the address as it is stored, then Pin it stores only the pin", async () => {
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    expect(ipc.searchPlaces.mock.calls[0][0]).toBe("number ten\nLondon");
    expect(matches()).toHaveLength(1);
    fireEvent.mouseDown(matches()[0]);
    await tick();
    const strip = screen.getByRole("group", { name: "Pin this address" });
    expect(strip.textContent).toContain("10 Downing Street");
    fireEvent.click(within(strip).getByRole("button", { name: "Pin it" }));
    await tick();
    expect(ipc.pinAddress).toHaveBeenCalledWith(1, 5, DOWNING.pin, null);
    expect(screen.queryByRole("group", { name: "Pin this address" })).toBeNull();
  });

  it("Use this address replaces the parts, keeping the flat the address had", async () => {
    await show(
      person([
        detail({
          value: "1 Example Road\nFlat 9\nLeeds",
          parts: { street: "1 Example Road", extended: "Flat 9", city: "Leeds" },
        }),
      ]),
    );
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Use this address" }));
    await tick();
    expect(ipc.pinAddress).toHaveBeenCalledWith(1, 5, DOWNING.pin, {
      ...DOWNING.parts,
      extended: "Flat 9",
    });
  });

  it("says a used address can go to Google, and nothing of Apple, which PM only reads", async () => {
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    const strip = screen.getByRole("group", { name: "Pin this address" });
    expect(strip.textContent).toContain("it is sent to Google if you have turned that on");
    expect(strip.textContent).not.toContain("Apple");
  });

  it("says a stored label as the screens do", async () => {
    await show(person([detail({ label: "home" })]));
    fireEvent.click(screen.getByRole("combobox", { name: "Find on map, Home" }));
    await tick();
    expect(screen.getByRole("listbox", { name: "Home search matches" })).toBeTruthy();
  });

  it("Cancel on the choice writes nothing", async () => {
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(ipc.pinAddress).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { name: /on map/ })).toBeTruthy();
  });

  it("keeps the focus its arrow keys need while it searches, and searches once", async () => {
    await show(person([detail({})]));
    const box = screen.getByRole("combobox", { name: /on map/ }) as HTMLButtonElement;
    box.focus();
    fireEvent.click(box);
    // A disabled button drops focus, so it only says it is busy.
    expect(box.disabled).toBe(false);
    expect(box.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box);
    await tick();
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
    expect(box.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it("asks once first on a computer that hasn't said yes", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ agreed: false }));
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Find" }));
    await tick();
    expect(ipc.setPlaceLookup).toHaveBeenCalledWith(true);
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
  });

  it("moves through the list with the arrow keys and Enter, and Escape closes it", async () => {
    ipc.searchPlaces.mockResolvedValue({
      status: "found",
      matches: [DOWNING, { ...DOWNING, title: "Another" }],
    });
    await show(person([detail({})]));
    const button = screen.getByRole("combobox", { name: /on map/ });
    fireEvent.click(button);
    await tick();
    fireEvent.keyDown(button, { key: "ArrowDown" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(matches()[1].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(matches()).toHaveLength(0);
    fireEvent.click(button);
    await tick();
    fireEvent.keyDown(button, { key: "ArrowUp" });
    fireEvent.keyDown(button, { key: "Enter" });
    await tick();
    expect(screen.getByRole("group", { name: "Pin this address" }).textContent).toContain(
      "Another",
    );
  });

  it("is quiet when the search can't be reached", async () => {
    ipc.searchPlaces.mockResolvedValue({ status: "failed", why: "unreachable" });
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    expect(screen.getByText("Couldn't reach the address search")).toBeTruthy();
    expect(ipc.pinAddress).not.toHaveBeenCalled();
  });

  it("is a combobox over its list: named by what it says, expanded while the list shows, and says which match is highlighted", async () => {
    ipc.searchPlaces.mockResolvedValue({
      status: "found",
      matches: [DOWNING, { ...DOWNING, title: "Another" }],
    });
    await show(person([detail({})]));
    const box = screen.getByRole("combobox", { name: "Find on map, Home" });
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.getAttribute("aria-haspopup")).toBe("listbox");
    fireEvent.click(box);
    await tick();
    const list = screen.getByRole("listbox");
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect(box.getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-activedescendant")).toBe(matches()[0].id);
    // Results are announced as they appear.
    expect(screen.getByRole("status").textContent).toBe("2 places found. Use the arrow keys.");
  });

  it("moves focus into the choice when a match is picked, and back to the button on Cancel or Escape", async () => {
    await show(person([detail({})]));
    const open = async () => {
      const box = screen.getByRole("combobox", { name: /on map/ });
      box.focus();
      fireEvent.click(box);
      await tick();
      fireEvent.mouseDown(matches()[0]);
      await tick();
    };
    await open();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pin it" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: /on map/ }));
    await open();
    // Escape backs out of the choice, and is not the record's.
    const reached = vi.fn();
    document.addEventListener("keydown", reached);
    fireEvent.keyDown(screen.getByRole("button", { name: "Pin it" }), { key: "Escape" });
    document.removeEventListener("keydown", reached);
    expect(reached).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Pin this address" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: /on map/ }));
  });

  it("closes an open list when focus leaves it, but not when it moves inside", async () => {
    await show(person([detail({})]));
    const box = screen.getByRole("combobox", { name: /on map/ });
    fireEvent.click(box);
    await tick();
    expect(matches()).toHaveLength(1);
    fireEvent.blur(box, { relatedTarget: matches()[0] });
    expect(matches()).toHaveLength(1);
    fireEvent.blur(box, { relatedTarget: document.body });
    expect(matches()).toHaveLength(0);
  });

  it("says a saved address is what is sent, not something typed", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ agreed: false }));
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    expect(ask.textContent).toContain("sends this saved address to photon.komoot.io");
    expect(ask.textContent).not.toContain("typed");
  });

  it("cancels the first-press question on Escape without reaching the record", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ agreed: false }));
    await show(person([detail({})]));
    fireEvent.click(screen.getByRole("combobox", { name: /on map/ }));
    await tick();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    const reached = vi.fn();
    document.addEventListener("keydown", reached);
    fireEvent.keyDown(within(ask).getByRole("button", { name: "Find" }), { key: "Escape" });
    document.removeEventListener("keydown", reached);
    expect(reached).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: /before the first search/ })).toBeNull();
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
  });
});
