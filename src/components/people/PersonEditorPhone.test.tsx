// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The country beside a phone number in the editor: it starts as the country of the time zone, the
// number lays itself out as it is typed, a "+" switches the country, the list is by country name with
// its calling code, and Save sends the international form. A number nobody touched is sent exactly
// as it was. Invented numbers only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Person, PersonDetail } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  createPerson: vi.fn(),
  updatePerson: vi.fn(),
  getPerson: vi.fn(),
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

function phone(value: string, over: Partial<PersonDetail> = {}): PersonDetail {
  return {
    id: 1,
    kind: "phone",
    label: "Mobile",
    value,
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

async function open(person: Person | null, zone: string | null = "Europe/London") {
  render(
    <ThemeProvider>
      <PersonEditor person={person} zone={zone} onClose={vi.fn()} onSaved={vi.fn()} />
    </ThemeProvider>,
  );
  // The phone library loads with the editor: wait for it.
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** Adds a phone row and waits for the phone library, which loads when the first one is drawn. */
const addPhone = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Add a phone number" }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** Type at the end of the box, as a person does: the cursor is after the last character. */
const typeNumber = (label: string, value: string) => {
  const box = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(box, {
    target: { value, selectionStart: value.length, selectionEnd: value.length },
  });
};
const box = (label = "Phone 1") => screen.getByLabelText(label) as HTMLInputElement;
const picker = (label = "Phone 1") =>
  screen.getByRole("button", { name: new RegExp(`^${label} country`) });
const save = async () => {
  press("Save");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};
const sentPhones = () => {
  const draft =
    ipc.updatePerson.mock.calls.length > 0
      ? ipc.updatePerson.mock.calls[0][1]
      : ipc.createPerson.mock.calls[0][0];
  return (draft.details as { kind: string; value: string }[])
    .filter((d) => d.kind === "phone")
    .map((d) => d.value);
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
});

afterEach(cleanup);

describe("a new phone number", () => {
  it("starts with the country of the time zone", async () => {
    await open(null);
    await addPhone();
    expect(picker().textContent).toBe("GB +44");
    expect(picker().getAttribute("aria-label")).toContain("United Kingdom +44");
  });

  it("starts with another country in another zone, and with none in an unknown one", async () => {
    await open(null, "Europe/Lisbon");
    await addPhone();
    expect(picker().textContent).toBe("PT +351");
    cleanup();
    await open(null, null);
    await addPhone();
    expect(picker().textContent).toBe("Country");
    typeNumber("Phone 1", "020 7946 0000");
    expect(box().value).toBe("020 7946 0000");
  });

  it("lays the number out as it is typed and saves it in international form", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    typeNumber("Phone 1", "02079460000");
    expect(box().value).toBe("020 7946 0000");
    await save();
    expect(sentPhones()).toEqual(["+44 20 7946 0000"]);
  });

  it("switches the country when a + is typed", async () => {
    await open(null);
    await addPhone();
    typeNumber("Phone 1", "+351912345678");
    expect(box().value).toBe("+351 912 345 678");
    expect(picker().textContent).toBe("PT +351");
  });

  it("keeps an extension and saves short codes and service numbers as typed", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    await addPhone();
    await addPhone();
    typeNumber("Phone 1", "020 7946 0000 ext. 12");
    typeNumber("Phone 2", "999");
    typeNumber("Phone 3", "*123");
    await save();
    expect(sentPhones()).toEqual(["+44 20 7946 0000 ext. 12", "999", "*123"]);
  });

  it("never holds a save back for a number it can't read", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    typeNumber("Phone 1", "not a number");
    await save();
    expect(sentPhones()).toEqual(["not a number"]);
  });
});

describe("the country list", () => {
  it("is searched by name or code, lists countries with their calling code, and picks one", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    fireEvent.change(within(list).getByLabelText("Search Phone 1 countries"), {
      target: { value: "united" },
    });
    expect(within(list).getByRole("button", { name: /United States/ }).textContent).toContain("+1");
    fireEvent.click(within(list).getByRole("button", { name: /United States/ }));
    // The list closes, the country shows, and the number is next.
    expect(screen.queryByRole("group", { name: "Phone 1 country" })).toBeNull();
    expect(document.activeElement).toBe(box());
    expect(picker().textContent).toBe("US +1");
    typeNumber("Phone 1", "2125550100");
    expect(box().value).toBe("(212) 555-0100");
    await save();
    expect(sentPhones()).toEqual(["+1 212 555 0100"]);
  });

  it("closes when Shift+Tab leaves its search box, with focus on its button", async () => {
    await open(null);
    await addPhone();
    press(/^Phone 1 country/);
    const search = screen.getByLabelText("Search Phone 1 countries");
    search.focus();
    fireEvent.keyDown(search, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(picker());
    expect(screen.queryByRole("group", { name: "Phone 1 country" })).toBeNull();
  });

  it("offers every country that shares +1 or +7 by name", async () => {
    await open(null);
    await addPhone();
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    const search = within(list).getByLabelText("Search Phone 1 countries");
    fireEvent.change(search, { target: { value: "+7" } });
    const names = within(list)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names.some((n) => n?.includes("Russia"))).toBe(true);
    expect(names.some((n) => n?.includes("Kazakhstan"))).toBe(true);
  });

  it("says so when nothing matches, and lets a number have no country", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    fireEvent.change(within(list).getByLabelText("Search Phone 1 countries"), {
      target: { value: "zzzz" },
    });
    expect(within(list).getByText("No match.")).toBeTruthy();
    fireEvent.change(within(list).getByLabelText("Search Phone 1 countries"), {
      target: { value: "" },
    });
    fireEvent.click(within(list).getByRole("button", { name: "No country" }));
    expect(picker().textContent).toBe("Country");
    typeNumber("Phone 1", "020 7946 0000");
    await save();
    expect(sentPhones()).toEqual(["020 7946 0000"]);
  });

  it("only tells apart the countries of a calling code once a + has named it", async () => {
    await open(null);
    await addPhone();
    typeNumber("Phone 1", "+44 20 7946 0000");
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    const names = within(list)
      .getAllByRole("button")
      .map((b) => b.textContent ?? "");
    expect(names.some((n) => n.includes("Jersey"))).toBe(true);
    expect(names.some((n) => n.includes("Portugal"))).toBe(false);
    expect(within(list).queryByRole("button", { name: "No country" })).toBeNull();
    // And it says why the list is short.
    expect(within(list).getByText(/only countries with that code are listed/)).toBeTruthy();
  });

  it("says there are more countries than the list shows", async () => {
    await open(null);
    await addPhone();
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    expect(within(list).getByText("Keep typing to narrow the list.")).toBeTruthy();
    fireEvent.change(within(list).getByLabelText("Search Phone 1 countries"), {
      target: { value: "united kingdom" },
    });
    expect(within(list).queryByText("Keep typing to narrow the list.")).toBeNull();
  });
});

describe("a partly typed +", () => {
  it("keeps the country the row had when the person goes back to the national way", async () => {
    await open(null);
    typeNumber("Given name", "Cal");
    await addPhone();
    typeNumber("Phone 1", "+3");
    expect(picker().textContent).toBe("GB +44");
    typeNumber("Phone 1", "");
    typeNumber("Phone 1", "02079460000");
    await save();
    expect(sentPhones()).toEqual(["+44 20 7946 0000"]);
  });
});

describe("numbers already saved", () => {
  it("are sent exactly as they were when nothing about them was touched", async () => {
    await open(
      cal([
        phone("020 7946 0000", { id: 1, position: 0 }),
        phone("+44 (0)20 7946 0001", { id: 2, position: 1 }),
      ]),
    );
    // The one with a + shows its country; the one without shows none, and none is assumed.
    expect(picker("Phone 2").textContent).toBe("GB +44");
    expect(picker("Phone 1").textContent).toBe("Country");
    fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Callum" } });
    await save();
    expect(sentPhones()).toEqual(["020 7946 0000", "+44 (0)20 7946 0001"]);
  });

  it("take the country of the time zone on their first edit, and are saved international", async () => {
    await open(cal([phone("020 7946 0000")]));
    typeNumber("Phone 1", "020 7946 0009");
    expect(picker().textContent).toBe("GB +44");
    await save();
    expect(sentPhones()).toEqual(["+44 20 7946 0009"]);
  });

  it("keep their text when edited in a zone with no country", async () => {
    await open(cal([phone("020 7946 0000")]), null);
    typeNumber("Phone 1", "020 7946 0009");
    expect(picker().textContent).toBe("Country");
    await save();
    expect(sentPhones()).toEqual(["020 7946 0009"]);
  });

  it("stay with no country when it is chosen after the first edit", async () => {
    await open(cal([phone("020 7946 0000")]));
    typeNumber("Phone 1", "020 7946 0009");
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    fireEvent.click(within(list).getByRole("button", { name: "No country" }));
    typeNumber("Phone 1", "020 7946 0008");
    expect(picker().textContent).toBe("Country");
    await save();
    expect(sentPhones()).toEqual(["020 7946 0008"]);
  });

  it("take the international form once a country is picked for them", async () => {
    await open(cal([phone("020 7946 0000"), phone("020 7946 0001", { id: 2, position: 1 })]));
    press(/^Phone 1 country/);
    const list = screen.getByRole("group", { name: "Phone 1 country" });
    fireEvent.change(within(list).getByLabelText("Search Phone 1 countries"), {
      target: { value: "united kingdom" },
    });
    fireEvent.click(within(list).getByRole("button", { name: /United Kingdom/ }));
    await save();
    // Only the one given a country is rewritten.
    expect(sentPhones()).toEqual(["+44 20 7946 0000", "020 7946 0001"]);
  });

  it("are rewritten when edited, because the + already names the country", async () => {
    await open(cal([phone("+44 (0)20 7946 0000")]));
    typeNumber("Phone 1", "+44 (0)20 7946 0009");
    await save();
    expect(sentPhones()).toEqual(["+44 20 7946 0009"]);
  });
});

describe("a WhatsApp number", () => {
  const addWhatsApp = async () => {
    press("Add a social");
    const menu = screen.getByRole("group", { name: "Add a social" });
    fireEvent.click(within(menu).getByRole("button", { name: "WhatsApp" }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  };
  const sentLinks = () => {
    const draft =
      ipc.updatePerson.mock.calls.length > 0
        ? ipc.updatePerson.mock.calls[0][1]
        : ipc.createPerson.mock.calls[0][0];
    return (draft.details as { kind: string; value: string }[])
      .filter((d) => d.kind === "web")
      .map((d) => d.value);
  };

  it("typed the national way stays as typed and is saved as its link", async () => {
    await open(cal([]));
    await addWhatsApp();
    typeNumber("Social 1, WhatsApp", "02079460000");
    expect(box("Social 1, WhatsApp").value).toBe("02079460000");
    await save();
    expect(sentLinks()).toEqual(["https://wa.me/442079460000"]);
  });

  it.each([
    ["America/New_York", "2024ada"],
    ["Europe/London", "007bond"],
  ])("leaves a username that starts with digits as typed (%s)", async (zone, name) => {
    await open(cal([]), zone);
    await addWhatsApp();
    for (const key of name) typeNumber("Social 1, WhatsApp", box("Social 1, WhatsApp").value + key);
    expect(box("Social 1, WhatsApp").value).toBe(name);
    await save();
    expect(sentLinks()).toEqual([`https://wa.me/${name}`]);
  });

  it("lays a + number out, and leaves digits alone when a country is picked", async () => {
    await open(cal([]));
    await addWhatsApp();
    typeNumber("Social 1, WhatsApp", "+351912345678");
    expect(box("Social 1, WhatsApp").value).toBe("+351 912 345 678");
    typeNumber("Social 1, WhatsApp", "2024");
    press(/^Social 1, WhatsApp country/);
    fireEvent.change(screen.getByLabelText("Search Social 1, WhatsApp countries"), {
      target: { value: "United States" },
    });
    press(/^United States\s*\+1$/);
    expect(box("Social 1, WhatsApp").value).toBe("2024");
  });

  it("is laid out when read back from its link, and a username can be typed", async () => {
    await open(cal([{ ...phone("https://wa.me/442079460000"), kind: "web", label: "WhatsApp" }]));
    expect(box("Social 1, WhatsApp").value).toBe("+44 20 7946 0000");
    expect(box("Social 1, WhatsApp").getAttribute("inputmode")).toBe("text");
    typeNumber("Social 1, WhatsApp", "cal_example");
    expect(screen.queryByRole("button", { name: /^Social 1, WhatsApp country/ })).toBeNull();
    await save();
    expect(sentLinks()).toEqual(["https://wa.me/cal_example"]);
  });
});
