// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The address and "where they are now" boxes in the editor, and the flat field on every address: the
// boxes are plain text with nothing that looks anything up, a flat change asks Rust to compose the
// text again, and a hand edit of the text drops the parts. A saved row's pin is never sent: Rust
// keeps it until the text or parts change. Invented people; the addresses are public landmarks.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  getPerson: vi.fn(),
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

import { ThemeProvider } from "../../theme";
import { PersonEditor } from "./PersonEditor";

const DOWNING = {
  parts: {
    street: "10 Downing Street",
    city: "London",
    region: "England",
    postal_code: "SW1A 2AA",
    country: "United Kingdom",
  },
  text: "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom",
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

async function open(person: Person | null) {
  render(
    <ThemeProvider>
      <PersonEditor person={person} zone="Europe/London" onClose={vi.fn()} onSaved={vi.fn()} />
    </ThemeProvider>,
  );
  await tick();
  await tick();
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name = "Address 1") => screen.getByLabelText(name) as HTMLTextAreaElement;
const flat = (name = "Address 1") =>
  screen.getByLabelText(`${name} flat, floor or unit`) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const sent = () =>
  (ipc.updatePerson.mock.calls.length > 0
    ? ipc.updatePerson.mock.calls[0][1]
    : ipc.createPerson.mock.calls[0][0]) as {
    details: { kind: string; value: string; parts: Record<string, string> | null }[];
  };
const save = async () => {
  press("Save");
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
  ipc.createPerson.mockResolvedValue(42);
  ipc.updatePerson.mockResolvedValue({ id: 7, display_name: "Cal Example", updated_at: "x" });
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

describe("an address in the editor", () => {
  it("is a plain text box: nothing to press beside it, and Enter is its own", async () => {
    await newAddress();
    expect(screen.queryByRole("button", { name: /^Find / })).toBeNull();
    expect(field().getAttribute("role")).toBeNull();
    // Not taken by anything: a new line, as in any box of several lines.
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    expect(flat()).toBeTruthy();
  });

  it("changes the flat of an address with parts by asking Rust for the text, and that is no hand edit", async () => {
    await open(cal([detail({ value: DOWNING.text, parts: DOWNING.parts })]));
    type(flat(), "Flat 2");
    await tick();
    expect(ipc.composeAddress).toHaveBeenCalledWith({ ...DOWNING.parts, extended: "Flat 2" });
    expect(field().value).toContain("Flat 2");
    await save();
    expect(sent().details[0].parts).toEqual({ ...DOWNING.parts, extended: "Flat 2" });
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

  it("drops the parts and the flat field when the text is edited by hand", async () => {
    await open(cal([detail({ value: DOWNING.text, parts: DOWNING.parts })]));
    type(flat(), "Flat 3");
    await tick();
    type(field(), "10 Downing Street, Westminster");
    expect(flat().value).toBe("");
    await save();
    const row = sent().details[0];
    expect(row.parts).toBeNull();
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

  it("shows no pin line for a saved pinned address, and sends no pin", async () => {
    const pin = {
      lat: 51.503488,
      lon: -0.127697,
      precision: "building" as const,
      country_code: "GB",
      source: "photon" as const,
      at: "2026-12-18",
    };
    await open(cal([detail({ value: DOWNING.text, parts: DOWNING.parts, place: pin })]));
    expect(screen.queryByText(/Pinned to/)).toBeNull();
    await save();
    // Rust keeps the stored pin until the text or parts change; the page holds none to send.
    expect(sent().details[0]).not.toHaveProperty("place");
    expect(sent().details[0].parts).toEqual(DOWNING.parts);
  });
});

describe("where they are now", () => {
  it("is a plain one-line box with no flat field", async () => {
    await open(cal([detail({ id: 3, kind: "location", label: "", value: "Lisbon" })]));
    expect(screen.queryByLabelText(/flat, floor or unit/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Find / })).toBeNull();
    type(screen.getByLabelText("Place 1"), "Porto, Portugal");
    await save();
    expect(sent().details[0].value).toBe("Porto, Portugal");
  });
});
