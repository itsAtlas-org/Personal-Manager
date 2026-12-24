// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Find beside an address and a "where they are now" box, and the flat field on every address: the
// first press asks once, a dropdown of at most six matches opens under the box and is driven from its
// keys, a pick fills the parts (the flat kept) and the text Rust composes, a hand edit of the text
// drops the parts and the pin, and a search that can't be reached leaves a plain text box. Invented
// people; the matches are public landmarks.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaceMatch, PlaceSearchState, Person, PersonDetail } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  getPerson: vi.fn(),
  getPlaceSearch: vi.fn(),
  searchPlaces: vi.fn(),
  setPlaceLookup: vi.fn(),
  composeAddress: vi.fn(),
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
import { PersonEditor } from "./PersonEditor";

const DEFAULT = "https://photon.komoot.io";

function state(over: Partial<PlaceSearchState> = {}): PlaceSearchState {
  return {
    on: true,
    service: DEFAULT,
    default_service: DEFAULT,
    is_default: true,
    agreed: true,
    ...over,
  };
}

const DOWNING: PlaceMatch = {
  title: "10 Downing Street",
  subtitle: "London, England, United Kingdom",
  parts: {
    street: "10 Downing Street",
    city: "London",
    region: "England",
    postal_code: "SW1A 2AA",
    country: "United Kingdom",
  },
  text: "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom",
  pin: { lat: 51.503488, lon: -0.127697, precision: "building", country_code: "GB" },
};
const LISBON: PlaceMatch = {
  title: "Lisbon",
  subtitle: "Town · Portugal",
  parts: { city: "Lisbon", country: "Portugal" },
  text: "Lisbon\nPortugal",
  pin: { lat: 38.7077507, lon: -9.1365919, precision: "city", country_code: "PT" },
};
const LISBON_REGION: PlaceMatch = {
  ...LISBON,
  subtitle: "Region · Portugal",
  pin: { ...LISBON.pin, precision: "region" },
};

function detail(over: Partial<PersonDetail>): PersonDetail {
  return {
    id: 1,
    kind: "address",
    label: "Home",
    value: "",
    parts: null,
    from_date: null,
    to_date: null,
    is_current: false,
    position: 0,
    ...over,
  };
}

function cal(details: PersonDetail[]): Person {
  return {
    id: 7,
    uid: "7".padStart(32, "0"),
    display_name: "Cal Example",
    given_name: "Cal",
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

const tick = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

async function open(person: Person | null, onClose = vi.fn()) {
  render(
    <ThemeProvider>
      <PersonEditor person={person} zone="Europe/London" onClose={onClose} onSaved={vi.fn()} />
    </ThemeProvider>,
  );
  await tick();
  await tick();
}

/** The dropdown's options (the labels' native selects have `option`s too), none when it is closed. */
const matches = () => {
  const list = screen.queryByRole("listbox");
  return list ? within(list).queryAllByRole("option") : [];
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name = "Address 1") => screen.getByLabelText(name) as HTMLTextAreaElement;
const flat = (name = "Address 1") =>
  screen.getByLabelText(`${name} flat, floor or unit`) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const sent = () =>
  (ipc.updatePerson.mock.calls.length > 0
    ? ipc.updatePerson.mock.calls[0][1]
    : ipc.createPerson.mock.calls[0][0]) as {
    details: {
      kind: string;
      value: string;
      parts: Record<string, string> | null;
      place?: PlaceMatch["pin"];
    }[];
  };
const save = async () => {
  press("Save");
  await tick();
};
/** Press Find and let the answer land. */
const find = async (name = /^Find Address 1$/) => {
  press(name);
  await tick();
};

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  resetPlaceSearchState();
  ipc.createPerson.mockResolvedValue(42);
  ipc.updatePerson.mockResolvedValue({ id: 7, display_name: "Cal Example", updated_at: "x" });
  ipc.getPlaceSearch.mockResolvedValue(state());
  ipc.searchPlaces.mockResolvedValue({ status: "found", matches: [DOWNING, LISBON] });
  ipc.setPlaceLookup.mockResolvedValue(true);
  ipc.composeAddress.mockImplementation(async (parts: Record<string, string>) =>
    [parts.street, parts.extended, parts.city, parts.postal_code, parts.country]
      .filter(Boolean)
      .join("\n"),
  );
});
afterEach(cleanup);

async function newAddress(text = "10 Downing Street London") {
  await open(null);
  type(screen.getByLabelText("Given name"), "Cal");
  press("Add an address");
  await tick();
  type(field(), text);
}

describe("Find on an address", () => {
  it("is not drawn until the search's state is read, or when it is off, and the box is plain text", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await newAddress();
    expect(screen.queryByRole("button", { name: /^Find / })).toBeNull();
    expect(field().getAttribute("role")).toBeNull();
    // Typing and Enter work as they always did.
    expect(field().value).toBe("10 Downing Street London");
    await save();
    expect(sent().details[0].value).toBe("10 Downing Street London");
    expect(sent().details[0].place).toBeUndefined();
  });

  it("is not drawn when the state can't be read", async () => {
    ipc.getPlaceSearch.mockRejectedValue("no");
    await newAddress();
    expect(screen.queryByRole("button", { name: /^Find / })).toBeNull();
  });

  it("is off until there is something to find", async () => {
    await open(null);
    press("Add an address");
    await tick();
    expect(
      (screen.getByRole("button", { name: /^Find Address 1$/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    type(field(), "Lisbon");
    expect(
      (screen.getByRole("button", { name: /^Find Address 1$/ }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("asks once on the first press, saying what is sent and to whom, and sends nothing until yes", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ agreed: false }));
    await newAddress();
    await find();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    expect(ask.textContent).toContain("photon.komoot.io");
    expect(ask.textContent).toContain("komoot");
    expect(ask.textContent).toMatch(/publish no terms/);
    expect(ask.textContent).toMatch(/your IP address/);
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
    // Cancel: nothing sent, the text untouched, focus back in the box.
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: /before the first search/ })).toBeNull();
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
    expect(ipc.setPlaceLookup).not.toHaveBeenCalled();
    expect(field().value).toBe("10 Downing Street London");
    expect(document.activeElement).toBe(field());
    // Press again and say yes: the yes is recorded, then the one search goes.
    await find();
    fireEvent.click(
      within(screen.getByRole("group", { name: /before the first search/ })).getByRole("button", {
        name: "Find",
      }),
    );
    await tick();
    expect(ipc.setPlaceLookup).toHaveBeenCalledWith(true);
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
    // The question took its button with it: the arrow keys that pick a match are the box's.
    expect(document.activeElement).toBe(field());
    expect(ipc.searchPlaces.mock.calls[0][0]).toBe("10 Downing Street London");
    // The yes is remembered for the next press.
    expect(matches()).toHaveLength(2);
  });

  it("names a service that isn't komoot's without the komoot paragraph", async () => {
    ipc.getPlaceSearch.mockResolvedValue(
      state({ agreed: false, service: "https://maps.example.org", is_default: false }),
    );
    await newAddress();
    await find();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    expect(ask.textContent).toContain("maps.example.org");
    expect(ask.textContent).not.toContain("komoot");
  });

  it("puts focus in the box when Find is pressed, where the arrow keys pick a match", async () => {
    await newAddress();
    screen.getByRole("button", { name: /^Find Address 1$/ }).focus();
    await find();
    expect(document.activeElement).toBe(field());
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(matches()[0].getAttribute("aria-selected")).toBe("true");
  });

  it("shows the matches in a listbox under the box, two lines each, with the footer", async () => {
    await newAddress();
    await find();
    const box = field();
    expect(box.getAttribute("role")).toBe("combobox");
    expect(box.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("10 Downing Street");
    expect(options[0].textContent).toContain("London, England, United Kingdom");
    expect(screen.getByText("Search by Photon · © OpenStreetMap contributors")).toBeTruthy();
  });

  it("moves with the arrow keys, picks with Enter, and Escape closes it without closing the editor", async () => {
    const onClose = vi.fn();
    await open(null, onClose);
    press("Add an address");
    await tick();
    type(field(), "Lisbon");
    await find();
    // Nothing is highlighted, so Enter doesn't pick what the person never moved to.
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(field().getAttribute("aria-activedescendant")).toBe(matches()[0].id);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(matches()[1].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(matches()[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    expect(matches()[1].getAttribute("aria-selected")).toBe("true");
    // Escape: the list goes, the text stays, the editor stays.
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(matches()).toHaveLength(0);
    expect(field().value).toBe("Lisbon");
    expect(onClose).not.toHaveBeenCalled();
    // Again, and pick the second with Enter.
    await find();
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    fireEvent.keyDown(field(), { key: "Enter" });
    await tick();
    expect(field().value).toBe(LISBON_OR_LAST().text);
  });

  it("presses Find on Enter only where Find is shown, and Shift+Enter is a new line", async () => {
    await newAddress("Lisbon");
    fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
    await tick();
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Enter" });
    await tick();
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
    cleanup();
    vi.clearAllMocks();
    resetPlaceSearchState();
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await newAddress("Lisbon");
    const notPrevented = fireEvent.keyDown(field(), { key: "Enter" });
    expect(notPrevented).toBe(true);
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
  });

  it("sends one search when Enter is pressed again while the first is on its way", async () => {
    // The button is disabled while searching, but Enter in the box isn't.
    let answer: (v: unknown) => void = () => {};
    ipc.searchPlaces.mockImplementation(() => new Promise((r) => (answer = r)));
    await newAddress("Lisbon");
    fireEvent.keyDown(field(), { key: "Enter" });
    await tick();
    fireEvent.keyDown(field(), { key: "Enter" });
    await tick();
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
    await act(async () => answer({ status: "found", matches: [DOWNING] }));
    expect(matches()).toHaveLength(1);
  });

  it("says Enter looks it up and Shift+Enter starts a new line, only where Find is shown, and the flat box is named", async () => {
    await newAddress("Lisbon");
    expect(screen.getByText(/Shift\+Enter starts a new line/)).toBeTruthy();
    expect(field().getAttribute("aria-describedby")).toBe(
      screen.getByText(/Shift\+Enter starts a new line/).id,
    );
    // The box has a name to see once something is typed in it.
    expect(screen.getByText("Flat, floor or unit")).toBeTruthy();
    cleanup();
    resetPlaceSearchState();
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await newAddress("Lisbon");
    expect(screen.queryByText(/Shift\+Enter starts a new line/)).toBeNull();
  });

  it("cancels the first-press question on Escape without closing the editor", async () => {
    ipc.getPlaceSearch.mockResolvedValue(state({ agreed: false }));
    await newAddress("Lisbon");
    press(/^Find Address 1$/);
    await tick();
    const ask = screen.getByRole("group", { name: /before the first search/ });
    const reached = vi.fn();
    document.addEventListener("keydown", reached);
    fireEvent.keyDown(within(ask).getByRole("button", { name: "Find" }), { key: "Escape" });
    document.removeEventListener("keydown", reached);
    expect(reached).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: /before the first search/ })).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(ipc.searchPlaces).not.toHaveBeenCalled();
  });

  it("fills the parts and the composed text on a pick, with the pin, and Save sends them", async () => {
    await newAddress();
    await find();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    expect(field().value).toBe(DOWNING.text);
    expect(screen.queryByRole("listbox", { hidden: false })).toBeNull();
    expect(screen.getByText(/Pinned to the building\. © OpenStreetMap contributors/)).toBeTruthy();
    await save();
    const row = sent().details[0];
    expect(row.parts).toEqual(DOWNING.parts);
    expect(row.value).toBe(DOWNING.text);
    expect(row.place).toEqual(DOWNING.pin);
  });

  it("keeps a flat typed before Find through the pick, and asks Rust for the text with it", async () => {
    await newAddress();
    type(flat(), "Flat 3");
    await find();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    expect(flat().value).toBe("Flat 3");
    expect(ipc.composeAddress).toHaveBeenCalledWith({ ...DOWNING.parts, extended: "Flat 3" });
    expect(field().value).toContain("Flat 3");
    await save();
    expect(sent().details[0].parts).toEqual({ ...DOWNING.parts, extended: "Flat 3" });
    // The flat was never part of what Find sent.
    expect(ipc.searchPlaces.mock.calls[0][0]).not.toContain("Flat");
  });

  it("changes the flat of an address with parts by asking Rust for the text, and that is no hand edit", async () => {
    await open(
      cal([
        detail({
          value: DOWNING.text,
          parts: DOWNING.parts,
        }),
      ]),
    );
    type(flat(), "Flat 2");
    await tick();
    expect(ipc.composeAddress).toHaveBeenCalledWith({ ...DOWNING.parts, extended: "Flat 2" });
    expect(field().value).toContain("Flat 2");
    await save();
    const row = sent().details[0];
    expect(row.parts).toEqual({ ...DOWNING.parts, extended: "Flat 2" });
    expect(row.place).toBeUndefined();
  });

  it("shows a saved flat and takes it away when the field is emptied", async () => {
    await open(
      cal([
        detail({
          value: "1 Example Road\nFlat 9\nLeeds",
          parts: { street: "1 Example Road", extended: "Flat 9", city: "Leeds" },
        }),
      ]),
    );
    expect(flat().value).toBe("Flat 9");
    type(flat(), "");
    await tick();
    await save();
    expect(sent().details[0].parts).toEqual({ street: "1 Example Road", city: "Leeds" });
  });

  it("drops the parts, the flat field and the pin when the text is edited by hand", async () => {
    await newAddress();
    type(flat(), "Flat 3");
    await find();
    fireEvent.mouseDown(matches()[0]);
    await tick();
    type(field(), "10 Downing Street, Westminster");
    expect(flat().value).toBe("");
    expect(screen.queryByText(/Pinned to/)).toBeNull();
    await save();
    const row = sent().details[0];
    expect(row.parts).toBeNull();
    expect(row.place).toBeUndefined();
    expect(row.value).toBe("10 Downing Street, Westminster");
  });

  it("keeps a flat on a free-text address as its own line after the first, and it stays free text", async () => {
    await newAddress("1 Example Road\nLeeds");
    type(flat(), "Flat 4");
    await save();
    const row = sent().details[0];
    expect(row.value).toBe("1 Example Road\nFlat 4\nLeeds");
    expect(row.parts).toBeNull();
  });

  it("says a flat with no address needs the address", async () => {
    await open(null);
    type(screen.getByLabelText("Given name"), "Cal");
    press("Add an address");
    await tick();
    type(flat(), "Flat 4");
    await save();
    expect(ipc.createPerson).not.toHaveBeenCalled();
    expect(screen.getByText("Add the address, or remove this row.")).toBeTruthy();
  });

  it("is quiet when the search can't be reached, and the box still works", async () => {
    ipc.searchPlaces.mockResolvedValue({ status: "failed", why: "unreachable" });
    await newAddress();
    await find();
    expect(screen.getByText("Couldn't reach the address search")).toBeTruthy();
    expect(matches()).toHaveLength(0);
    type(field(), "10 Downing Street, London");
    // Typing clears the note; the text is the person's.
    expect(screen.queryByText("Couldn't reach the address search")).toBeNull();
    await save();
    expect(sent().details[0].value).toBe("10 Downing Street, London");
  });

  it("is quiet when the call itself fails", async () => {
    ipc.searchPlaces.mockRejectedValue("nope");
    await newAddress();
    await find();
    expect(screen.getByText("Couldn't reach the address search")).toBeTruthy();
    expect(document.body.textContent).not.toContain("nope");
  });

  it("says when nothing was found", async () => {
    ipc.searchPlaces.mockResolvedValue({ status: "found", matches: [] });
    await newAddress();
    await find();
    expect(screen.getByText("No places found for that.")).toBeTruthy();
  });

  it("asks again when Rust says this computer hasn't said yes (a restore)", async () => {
    ipc.searchPlaces.mockResolvedValueOnce({ status: "needs_consent", host: "photon.komoot.io" });
    await newAddress();
    await find();
    expect(screen.getByRole("group", { name: /before the first search/ })).toBeTruthy();
  });

  it("drops the Find button when Settings has turned it off since", async () => {
    ipc.searchPlaces.mockResolvedValueOnce({ status: "off" });
    await newAddress();
    ipc.getPlaceSearch.mockResolvedValue(state({ on: false }));
    await find();
    await tick();
    expect(screen.queryByRole("button", { name: /^Find / })).toBeNull();
  });

  it("forgets an answer that was for older words", async () => {
    let answer: (v: unknown) => void = () => undefined;
    ipc.searchPlaces.mockReturnValue(new Promise((r) => (answer = r)));
    await newAddress("Lis");
    await find();
    type(field(), "Lisbon");
    await act(async () => answer({ status: "found", matches: [DOWNING] }));
    expect(matches()).toHaveLength(0);
  });
});

describe("Find on where they are now", () => {
  const place = (over: Partial<PersonDetail> = {}) =>
    cal([detail({ id: 3, kind: "location", label: "", value: "Lisbon", ...over })]);

  it("has no flat field", async () => {
    await open(place());
    expect(screen.queryByLabelText(/flat, floor or unit/)).toBeNull();
  });

  it("picks a town into one line and sends its pin", async () => {
    ipc.searchPlaces.mockResolvedValue({ status: "found", matches: [LISBON, LISBON_REGION] });
    await open(place({ value: "Lisbon" }));
    press(/^Find Place 1$/);
    await tick();
    expect(matches()).toHaveLength(2);
    fireEvent.mouseDown(matches()[0]);
    await tick();
    expect((screen.getByLabelText("Place 1") as HTMLInputElement).value).toBe("Lisbon, Portugal");
    expect(screen.getByText(/Pinned to the town\./)).toBeTruthy();
    await save();
    const row = sent().details[0];
    expect(row.value).toBe("Lisbon, Portugal");
    expect(row.place).toEqual(LISBON.pin);
    expect(row.parts).toBeNull();
  });

  it("loses the new pin when the words are edited after the pick", async () => {
    await open(place());
    press(/^Find Place 1$/);
    await tick();
    fireEvent.mouseDown(matches()[1]);
    await tick();
    type(screen.getByLabelText("Place 1"), "Porto, Portugal");
    expect(screen.queryByText(/Pinned to/)).toBeNull();
    await save();
    expect(sent().details[0].place).toBeUndefined();
  });

  it("presses Find on Enter in the one-line box", async () => {
    await open(place());
    fireEvent.keyDown(screen.getByLabelText("Place 1"), { key: "Enter" });
    await tick();
    expect(ipc.searchPlaces).toHaveBeenCalledTimes(1);
  });
});

/** The match the second option stands for in a two-match answer ([DOWNING, LISBON]). */
function LISBON_OR_LAST(): PlaceMatch {
  return LISBON;
}

describe("a saved address with a pin", () => {
  it("is sent without a pin of its own when nothing about it was picked", async () => {
    await open(cal([detail({ value: DOWNING.text, parts: DOWNING.parts })]));
    await save();
    // Rust keeps the stored pin until the text or parts change; the page holds none to send.
    expect(sent().details[0].place).toBeUndefined();
    expect(sent().details[0].parts).toEqual(DOWNING.parts);
  });
});
