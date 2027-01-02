// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The editor dialog (Contacts, slice 4b): validation in plain words, the reorder arrows, "Other
// label…", a date as three small fields (never a native date input), Save sending the `updated_at`
// the edit was based on, and a "changed elsewhere" refusal that keeps what was typed. Invented
// people only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANGED_ELSEWHERE } from "../../lib/personDraft";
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
// The notes' own editor has its own test: here it is a box of plain words.
vi.mock("./NotesEditor", () => ({
  NotesEditor: (p: {
    notes: string;
    autoFocus: boolean;
    onChange: (now: { notes: string; blocks: [] }) => void;
  }) => (
    <textarea
      aria-label="Notes"
      autoFocus={p.autoFocus}
      defaultValue={p.notes}
      onChange={(e) => p.onChange({ notes: e.target.value, blocks: [] })}
    />
  ),
}));
import { PersonEditor } from "./PersonEditor";

let nextId = 1;
function detail(kind: PersonDetail["kind"], value: string, over: Partial<PersonDetail> = {}) {
  return {
    id: nextId++,
    kind,
    label: "",
    value,
    parts: null,
    from_date: null,
    to_date: null,
    is_current: false,
    position: 0,
    ...over,
  } satisfies PersonDetail;
}

function ada(over: Partial<Person> = {}): Person {
  return {
    id: 7,
    uid: "7".padStart(32, "0"),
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
    notes: "Keep me.",
    starred: true,
    trashed_at: null,
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    details: [
      detail("email", "ada@example.com", { label: "Work", position: 0 }),
      detail("email", "ada.home@example.com", { label: "Home", position: 1 }),
    ],
    labels: [],
    last_met: null,
    timeline: { entries: [], next: null },
    sources: [],
    projects: [],
    ...over,
  };
}

const onClose = vi.fn();
const onSaved = vi.fn();

async function open(
  person: Person | null,
  section?: React.ComponentProps<typeof PersonEditor>["section"],
) {
  render(
    <ThemeProvider>
      <PersonEditor person={person} section={section} onClose={onClose} onSaved={onSaved} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const notes = () => screen.getByRole("textbox", { name: "Notes" });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const save = async (name = "Save") => {
  press(name);
  await act(async () => {});
};
/** The first argument list a save sent: [id, draft, base] for an update, [draft] for a create. */
const sentDraft = () =>
  ipc.updatePerson.mock.calls.length > 0
    ? ipc.updatePerson.mock.calls[0][1]
    : ipc.createPerson.mock.calls[0][0];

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
  nextId = 1;
  ipc.createPerson.mockResolvedValue(42);
  ipc.updatePerson.mockResolvedValue({ id: 7, display_name: "Ada Example", updated_at: "x" });
});

afterEach(cleanup);

describe("adding", () => {
  it("is titled for a new person and starts empty", async () => {
    await open(null);
    expect(screen.getByRole("dialog", { name: "Add a person" })).toBeTruthy();
    expect((screen.getByLabelText("Given name") as HTMLInputElement).value).toBe("");
  });

  it("creates the person and says who and that they are new, so the tab can select them", async () => {
    await open(null);
    type("Given name", "Cal");
    type("Family name", "Placeholder");
    await save("Save");
    expect(ipc.createPerson).toHaveBeenCalledTimes(1);
    expect(sentDraft()).toMatchObject({
      given_name: "Cal",
      family_name: "Placeholder",
      details: [],
    });
    expect(onSaved).toHaveBeenCalledWith(42, true);
    expect(ipc.updatePerson).not.toHaveBeenCalled();
  });

  it("refuses an empty person in words, and sends nothing", async () => {
    await open(null);
    await save("Save");
    expect(screen.getByText("Give them a name, an email or a phone number.")).toBeTruthy();
    expect(ipc.createPerson).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("counts an email as enough to call them by", async () => {
    await open(null);
    press("Add an email");
    type("Email 1", "dee@example.com");
    await save("Save");
    expect(ipc.createPerson).toHaveBeenCalled();
    expect(sentDraft().details).toEqual([
      expect.objectContaining({ id: null, kind: "email", value: "dee@example.com" }),
    ]);
  });

  it("says why a job with only a title cannot be saved, beside the row", async () => {
    await open(null);
    type("Given name", "Cal");
    press("Add work");
    type("Work 1 job title", "Freelance designer");
    await save("Save");
    expect(screen.getByText("Add the company, or remove this row.")).toBeTruthy();
    expect(ipc.createPerson).not.toHaveBeenCalled();
  });

  it("shows the 500-details limit in the summary", async () => {
    await open(
      ada({
        details: Array.from({ length: 501 }, (_, i) =>
          detail("custom", `v${i}`, { label: "Field", position: i }),
        ),
      }),
    );
    await save();
    expect(screen.getByText("A person can hold up to 500 details.")).toBeTruthy();
    expect(ipc.updatePerson).not.toHaveBeenCalled();
  });

  it("drops a blank row instead of sending it", async () => {
    await open(null);
    type("Given name", "Cal");
    press("Add a phone number");
    await save("Save");
    expect(sentDraft().details).toEqual([]);
  });

  it("shows the backend's own words when it refuses, and keeps the dialog", async () => {
    ipc.createPerson.mockRejectedValue(
      "PM holds up to 100000 people. Delete some before adding more.",
    );
    await open(null);
    type("Given name", "Cal");
    await save("Save");
    expect(screen.getByText(/PM holds up to 100000 people/)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Given name") as HTMLInputElement).value).toBe("Cal");
  });
});

describe("validation", () => {
  it("says which field is too long and sends nothing", async () => {
    await open(ada());
    type("Given name", "x".repeat(1_025));
    await save();
    expect(screen.getByText(/The given name is too long/)).toBeTruthy();
    expect(ipc.updatePerson).not.toHaveBeenCalled();
  });

  it("says what is wrong with a date, next to it", async () => {
    await open(ada());
    type("Birthday day", "31");
    type("Birthday month", "04");
    await save();
    expect(screen.getByText("That isn't a real date.")).toBeTruthy();
    expect(ipc.updatePerson).not.toHaveBeenCalled();
  });

  it("needs a day and a month for a birthday, and calls the year optional", async () => {
    await open(ada());
    type("Birthday year", "1990");
    await save();
    expect(
      screen.getByText("A birthday needs a day and a month. The year is optional."),
    ).toBeTruthy();
  });

  it("sees a problem only after the first try to save", async () => {
    await open(ada());
    type("Birthday day", "99");
    expect(screen.queryByText("That isn't a real date.")).toBeNull();
  });
});

describe("dates are three small fields", () => {
  it("never draws a native date input", async () => {
    await open(ada());
    expect(document.querySelector('input[type="date"], input[type="month"]')).toBeNull();
    const group = screen.getByRole("group", { name: "Birthday" });
    expect(within(group).getAllByRole("textbox")).toHaveLength(3);
  });

  it("stores a birthday with no year as --MM-DD", async () => {
    await open(ada());
    type("Birthday day", "5");
    type("Birthday month", "4");
    await save();
    expect(sentDraft().birthday).toBe("--04-05");
  });

  it("stores a birthday with its year as YYYY-MM-DD", async () => {
    await open(ada());
    type("Birthday day", "15");
    type("Birthday month", "04");
    type("Birthday year", "1990");
    await save();
    expect(sentDraft().birthday).toBe("1990-04-15");
  });

  it("stores where you met as a year alone when that is all that is known", async () => {
    await open(ada());
    type("When you met year", "2019");
    await save();
    expect(sentDraft().met_on).toBe("2019");
  });

  it("fills the fields from a stored birthday", async () => {
    await open(ada({ birthday: "--02-29" }));
    expect((screen.getByLabelText("Birthday day") as HTMLInputElement).value).toBe("29");
    expect((screen.getByLabelText("Birthday month") as HTMLInputElement).value).toBe("02");
    expect((screen.getByLabelText("Birthday year") as HTMLInputElement).value).toBe("");
  });
});

describe("a 29 February birthday asks which day to mark in other years", () => {
  const ASK = "In years without 29 February, mark it on";
  const NEEDED = "Choose which day to mark the birthday in other years.";

  it("shows the choice only while the fields read 29 February, neither picked", async () => {
    await open(ada());
    expect(screen.queryByText(ASK)).toBeNull();
    type("Birthday day", "29");
    expect(screen.queryByText(ASK)).toBeNull();
    type("Birthday month", "2");
    expect(screen.getByText(ASK)).toBeTruthy();
    expect((screen.getByRole("radio", { name: "28 February" }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect((screen.getByRole("radio", { name: "1 March" }) as HTMLInputElement).checked).toBe(
      false,
    );
    type("Birthday month", "03");
    expect(screen.queryByText(ASK)).toBeNull();
  });

  it("refuses to save until one is picked, then sends it", async () => {
    await open(ada());
    type("Birthday day", "29");
    type("Birthday month", "02");
    await save();
    expect(screen.getByText(NEEDED)).toBeTruthy();
    expect(ipc.updatePerson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "1 March" }));
    await save();
    expect(sentDraft().birthday).toBe("--02-29");
    expect(sentDraft().leap_day).toBe("mar1");
  });

  it("forgets the choice when the date changes away, and sends none", async () => {
    await open(ada());
    type("Birthday day", "29");
    type("Birthday month", "02");
    fireEvent.click(screen.getByRole("radio", { name: "28 February" }));
    type("Birthday day", "28");
    expect(screen.queryByText(ASK)).toBeNull();
    // Back to 29 February: asked again, with nothing picked.
    type("Birthday day", "29");
    expect((screen.getByRole("radio", { name: "28 February" }) as HTMLInputElement).checked).toBe(
      false,
    );
    type("Birthday day", "28");
    await save();
    expect(sentDraft().birthday).toBe("--02-28");
    expect(sentDraft().leap_day).toBeNull();
  });

  it("opens a stored answer already picked", async () => {
    await open(ada({ birthday: "2000-02-29", leap_day: "feb28" }));
    expect((screen.getByRole("radio", { name: "28 February" }) as HTMLInputElement).checked).toBe(
      true,
    );
    await save();
    expect(sentDraft().leap_day).toBe("feb28");
  });
});

describe("rows", () => {
  it("moves a value up or down with the arrows, which changes which one is primary", async () => {
    await open(ada());
    expect(
      screen.getByRole("button", { name: "Move Email 1 up" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Move Email 2 down" }).getAttribute("aria-disabled"),
    ).toBe("true");
    press("Move Email 1 down");
    expect((screen.getByLabelText("Email 1") as HTMLInputElement).value).toBe(
      "ada.home@example.com",
    );
    await save();
    const emails = sentDraft().details.filter((d: { kind: string }) => d.kind === "email");
    expect(emails.map((d: { value: string }) => d.value)).toEqual([
      "ada.home@example.com",
      "ada@example.com",
    ]);
    // Each keeps the id it had, so a sync's record of it survives.
    expect(emails.map((d: { id: number }) => d.id)).toEqual([2, 1]);
  });

  it("removes a value", async () => {
    await open(ada());
    press("Remove Email 1");
    await save();
    expect(sentDraft().details).toHaveLength(1);
  });

  it("offers the suggested labels and an Other label… that opens a free field", async () => {
    await open(ada());
    const select = screen.getByLabelText("Email 1 label") as HTMLSelectElement;
    const words = [...select.options].map((o) => o.textContent);
    expect(words).toEqual(["No label", "Home", "Work", "Other label…"]);
    expect(screen.queryByLabelText("Email 1 own label")).toBeNull();
    fireEvent.change(select, { target: { value: "__other__" } });
    type("Email 1 own label", "Godmother's");
    await save();
    expect(sentDraft().details[0]).toMatchObject({ kind: "email", label: "Godmother's" });
  });

  it("stores a suggested label lowercase and shows it capitalised, whatever case an old save kept", async () => {
    await open(
      ada({
        details: [
          detail("email", "a@example.com", { label: "Work" }),
          detail("phone", "555-0100"),
          detail("phone", "555-0101", { label: "mobile" }),
        ],
      }),
    );
    // An old capitalised label sits on its suggestion, and stays as it was until it is changed.
    const email = screen.getByLabelText("Email 1 label") as HTMLSelectElement;
    expect(email.selectedOptions[0].textContent).toBe("Work");
    expect(
      (screen.getByLabelText("Phone 2 label") as HTMLSelectElement).selectedOptions[0].textContent,
    ).toBe("Mobile");
    fireEvent.change(screen.getByLabelText("Phone 1 label"), { target: { value: "home" } });
    await save();
    const sent = sentDraft().details;
    expect(sent[0]).toMatchObject({ kind: "email", label: "Work" });
    expect(sent[1]).toMatchObject({ kind: "phone", label: "home" });
    expect(sent[2]).toMatchObject({ kind: "phone", label: "mobile" });
  });

  it("keeps the own-label field while its text matches a suggestion or is emptied", async () => {
    await open(ada({ details: [detail("email", "ada@example.com", { label: "Cell" })] }));
    type("Email 1 own label", "Work");
    expect(screen.getByLabelText("Email 1 own label")).toBeTruthy();
    type("Email 1 own label", "");
    expect(screen.getByLabelText("Email 1 own label")).toBeTruthy();
  });

  it("keeps focus in the dialog when a row goes: on the next row, or on the add buttons", async () => {
    await open(ada());
    press("Remove Email 1");
    expect(document.activeElement).toBe(screen.getByLabelText("Email 1"));
    press("Remove Email 1");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add an email" }));
  });

  it("keeps focus on the arrow that was pressed when its row reaches the end", async () => {
    await open(ada());
    const down = screen.getByRole("button", { name: "Move Email 1 down" });
    down.focus();
    fireEvent.click(down);
    const moved = screen.getByRole("button", { name: "Move Email 2 down" });
    expect(moved.getAttribute("aria-disabled")).toBe("true");
    expect(moved.hasAttribute("disabled")).toBe(false);
    // Button only styles :disabled, so the arrow carries the inert look itself, hover included.
    expect(moved.className).toContain("aria-disabled:text-faint");
    expect(moved.className).toContain("aria-disabled:hover:text-faint");
    expect(moved.className).toContain("aria-disabled:cursor-not-allowed");
  });

  it("opens the free field for a label that isn't a suggestion", async () => {
    await open(ada({ details: [detail("web", "@ada_example", { label: "Guestbook" })] }));
    expect((screen.getByLabelText("Link 1 own label") as HTMLInputElement).value).toBe("Guestbook");
  });

  const options = (label: string) =>
    [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);

  it("keeps websites under Contact and offers the socials in a section of their own", async () => {
    await open(null);
    press("Add a link");
    expect(options("Link 1 label")).toEqual(["No label", "Website", "Other label…"]);
    press("Add a social");
    const menu = screen.getByRole("group", { name: "Add a social" });
    expect(
      within(menu)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Instagram",
      "LinkedIn",
      "Facebook",
      "WhatsApp",
      "Snapchat",
      "Spotify",
      "Discord",
      "WeChat",
      "Other",
    ]);
    fireEvent.click(within(menu).getByRole("button", { name: "Instagram" }));
    expect((screen.getByLabelText("Social 1, Instagram label") as HTMLSelectElement).value).toBe(
      "Instagram",
    );
  });

  const addSocial = (name: string) => {
    press("Add a social");
    const menu = screen.getByRole("group", { name: "Add a social" });
    fireEvent.click(within(menu).getByRole("button", { name }));
  };
  const links = () =>
    (sentDraft().details as { kind: string; label: string; value: string }[])
      .filter((d) => d.kind === "web")
      .map((d) => [d.label, d.value]);

  it("says when an Other social will be kept under Links", async () => {
    await open(ada());
    const moved = () => screen.queryByText(/this goes under Links/);
    addSocial("Other");
    type("Social 1", "ada.example");
    expect(moved()).toBeTruthy();
    type("Social 1", "https://www.tiktok.com/@ada.example");
    expect(moved()).toBeNull();
  });

  it("saves a typed username or pasted link as the profile's address, and other text as typed", async () => {
    await open(ada());
    addSocial("Instagram");
    type("Social 1, Instagram", "@ada.example");
    addSocial("LinkedIn");
    type("Social 2, LinkedIn", "uk.linkedin.com/in/ada-example?trk=x");
    addSocial("Facebook");
    type("Social 3, Facebook", "ada on facebook");
    expect(screen.getByText(/doesn't read as a Facebook username or link/)).toBeTruthy();
    await save();
    expect(links()).toEqual([
      ["Instagram", "https://www.instagram.com/ada.example/"],
      ["LinkedIn", "https://www.linkedin.com/in/ada-example/"],
      ["Facebook", "ada on facebook"],
    ]);
  });

  it("shows a stored link as its username and saves it untouched as it was", async () => {
    const stored = "http://instagram.com/ada.example?igsh=1";
    await open(ada({ details: [detail("web", stored, { label: "Instagram" })] }));
    expect((screen.getByLabelText("Social 1, Instagram") as HTMLInputElement).value).toBe(
      "ada.example",
    );
    fireEvent.change(notes(), { target: { value: "Edited." } });
    await save();
    expect(links()).toEqual([["Instagram", stored]]);
  });

  it("names a social with no label after its site, and leaves one it already had alone", async () => {
    const old = "https://www.tiktok.com/@ada.example";
    await open(ada({ details: [detail("web", old)] }));
    expect(screen.getByLabelText("Social 1, TikTok")).toBeTruthy();
    addSocial("Other");
    type("Social 2", "https://bsky.app/profile/ada.example");
    await save();
    expect(links()).toEqual([
      ["", old],
      ["Bluesky", "https://bsky.app/profile/ada.example"],
    ]);
  });

  it("says an Instagram, not a", async () => {
    await open(ada());
    addSocial("Instagram");
    type("Social 1, Instagram", "ada on insta");
    expect(screen.getByText(/doesn't read as an Instagram username or link/)).toBeTruthy();
  });

  // The panel is at the end of the dialog, so on its own Tab would pass it by for the next control.
  it.each([
    ["Add a social", "Add a social", "Instagram", "Other"],
    ["Choose", "Relation to you", "Partner", "Other relation"],
  ])(
    "Tab goes from %s into its open panel, and off its ends closes it",
    async (name, group, a, z) => {
      await open(ada());
      const button = screen.getByRole("button", { name });
      const panel = () => screen.queryByRole("group", { name: group });
      const stop = (label: string) =>
        within(panel()!).queryByRole("button", { name: label }) ??
        within(panel()!).getByLabelText(label);
      const tab = (shiftKey = false) =>
        fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey });
      button.focus();
      press(name);
      tab();
      expect(document.activeElement).toBe(stop(a));
      tab(true);
      expect(document.activeElement).toBe(button);
      expect(panel()).toBeNull();
      press(name);
      stop(z).focus();
      tab();
      expect(document.activeElement).toBe(button);
      expect(panel()).toBeNull();
    },
  );

  it("takes a WhatsApp username, or one press on a number they already have", async () => {
    await open(ada({ details: [detail("phone", "+44 20 7946 0000")] }));
    addSocial("WhatsApp");
    type("Social 1, WhatsApp", "ada_example");
    addSocial("WhatsApp");
    fireEvent.click(screen.getAllByRole("button", { name: "Use +44 20 7946 0000" })[1]);
    await save();
    expect(links().map(([, value]) => value)).toContain("https://wa.me/ada_example");
    expect(links().map(([, value]) => value)).toContain("https://wa.me/442079460000");
  });

  it("offers Anniversary for a date and writes it as a date row", async () => {
    await open(ada());
    press("Add a date");
    fireEvent.change(screen.getByLabelText("Date 1 label"), { target: { value: "Anniversary" } });
    type("Date 1 day", "05");
    type("Date 1 month", "06");
    type("Date 1 year", "2020");
    await save();
    expect(sentDraft().details.at(-1)).toMatchObject({
      kind: "date",
      label: "Anniversary",
      value: "2020-06-05",
    });
  });

  it("keeps a job's title and department in its parts, with from and to as partial dates", async () => {
    await open(null);
    type("Given name", "Cal");
    press("Add work");
    type("Work 1 organisation", "Example Ltd");
    type("Work 1 job title", "Engineer");
    type("Work 1 department", "Platform");
    type("Work 1 from year", "2019");
    type("Work 1 from month", "03");
    fireEvent.click(screen.getByLabelText("Work 1 is current"));
    await save("Save");
    expect(sentDraft().details[0]).toMatchObject({
      kind: "work",
      value: "Example Ltd",
      parts: { title: "Engineer", department: "Platform" },
      from_date: "2019-03",
      to_date: null,
      is_current: true,
    });
  });

  it("lands on the section Add details named", async () => {
    await open(ada(), "dates");
    expect(document.activeElement?.closest("[data-section]")?.getAttribute("data-section")).toBe(
      "dates",
    );
  });
});

describe("Save and Cancel", () => {
  it("sends the whole record and the updated_at it was opened on", async () => {
    await open(ada());
    fireEvent.change(notes(), { target: { value: "Changed." } });
    await save();
    expect(ipc.updatePerson).toHaveBeenCalledTimes(1);
    const [id, draft, base] = ipc.updatePerson.mock.calls[0];
    expect(id).toBe(7);
    expect(base).toBe("2026-11-20T10:00:00Z");
    // The WHOLE record: a field left alone is still sent as it was, never blanked.
    expect(draft).toMatchObject({
      display_name: "Ada Example",
      given_name: "Ada",
      family_name: "Example",
      notes: "Changed.",
      starred: true,
    });
    expect(onSaved).toHaveBeenCalledWith(7, false);
  });

  it("closes at once with nothing changed", async () => {
    await open(ada());
    press("Cancel");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before throwing away edits, and keeps them on Keep editing", async () => {
    await open(ada());
    fireEvent.change(notes(), { target: { value: "Half a thought" } });
    press("Cancel");
    expect(onClose).not.toHaveBeenCalled();
    press("Keep editing");
    expect((notes() as HTMLTextAreaElement).value).toBe("Half a thought");
    press("Cancel");
    press("Throw away");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(ipc.updatePerson).not.toHaveBeenCalled();
  });
});

describe("your own record", () => {
  const me = () =>
    ada({
      is_me: true,
      met_where: "A climbing wall in Leeds",
      met_on: "2019-05",
    });

  it("has no Where you met, speaks to you, and saves what was there before", async () => {
    await open(me());
    expect(screen.queryByRole("region", { name: "Where you met" })).toBeNull();
    expect(screen.queryByLabelText("Place")).toBeNull();
    expect(screen.queryByRole("region", { name: "Where they are now" })).toBeNull();
    expect(screen.getByRole("region", { name: "Where you are now" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Your relations" })).toBeTruthy();
    press("Add your relation");
    expect(screen.getByLabelText("Your relation 1 relationship")).toBeTruthy();
    press("Remove Your relation 1");
    await save();
    expect(sentDraft()).toMatchObject({
      met_where: "A climbing wall in Leeds",
      met_on: "2019-05",
    });
  });

  it("says your record changed elsewhere", async () => {
    ipc.updatePerson.mockRejectedValueOnce(CHANGED_ELSEWHERE);
    await open(me());
    await save();
    expect(screen.getByText(/nothing has been saved over your newer details/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load your latest details" })).toBeTruthy();
  });

  it("asks anyone else where you met as a place and a time", async () => {
    await open(ada());
    const met = within(screen.getByRole("region", { name: "Where you met" }));
    fireEvent.change(met.getByLabelText("Place"), { target: { value: "Leeds" } });
    expect(met.getByText("When")).toBeTruthy();
    await save();
    expect(sentDraft().met_where).toBe("Leeds");
  });
});

describe("changed elsewhere", () => {
  it("keeps the dialog and the edits open, says so, and saves nothing over the newer copy", async () => {
    ipc.updatePerson.mockRejectedValueOnce(CHANGED_ELSEWHERE);
    await open(ada());
    fireEvent.change(notes(), { target: { value: "My edit." } });
    await save();
    expect(screen.getByText(/was changed somewhere else since you opened them/)).toBeTruthy();
    expect(screen.getByText(/What you typed is still here/)).toBeTruthy();
    expect((notes() as HTMLTextAreaElement).value).toBe("My edit.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(ipc.updatePerson).toHaveBeenCalledTimes(1);
    expect(ipc.getPerson).not.toHaveBeenCalled();
  });

  it("loads the latest only when asked, replaces the edits, and saves on the new base", async () => {
    ipc.updatePerson.mockRejectedValueOnce(CHANGED_ELSEWHERE);
    ipc.getPerson.mockResolvedValue(
      ada({ notes: "Their newer notes.", updated_at: "2026-11-25T08:00:00Z" }),
    );
    await open(ada());
    fireEvent.change(notes(), { target: { value: "My edit." } });
    await save();
    press("Load their latest details");
    await act(async () => {});
    expect(ipc.getPerson).toHaveBeenCalledWith(7);
    expect((notes() as HTMLTextAreaElement).value).toBe("Their newer notes.");
    expect(screen.queryByText(/was changed somewhere else/)).toBeNull();
    fireEvent.change(notes(), { target: { value: "Their newer notes, plus mine." } });
    await save();
    expect(ipc.updatePerson).toHaveBeenCalledTimes(2);
    expect(ipc.updatePerson.mock.calls[1][2]).toBe("2026-11-25T08:00:00Z");
    expect(onSaved).toHaveBeenCalledWith(7, false);
  });

  it("shows any other refusal in the backend's words and also keeps the edits", async () => {
    ipc.updatePerson.mockRejectedValueOnce("That person is in Trash. Restore them to edit.");
    await open(ada());
    fireEvent.change(notes(), { target: { value: "My edit." } });
    await save();
    expect(screen.getByText("That person is in Trash. Restore them to edit.")).toBeTruthy();
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    expect((notes() as HTMLTextAreaElement).value).toBe("My edit.");
  });
});

describe("relation to you", () => {
  it("takes several, and an own word, and saves a row for each", async () => {
    await open(ada({ details: [detail("to_you", "friend")] }));
    const chosen = () => screen.getByRole("list", { name: "Chosen relations" }).textContent;
    press("Choose");
    fireEvent.click(screen.getByRole("checkbox", { name: "Colleague" }));
    type("Other relation", " godmother ");
    press("Add");
    expect(chosen()).toBe("Friend×Colleague×godmother×");
    // Add goes off as the box empties: focus waits in the box, not on the page.
    expect(document.activeElement).toBe(screen.getByLabelText("Other relation"));
    // Your own word's tick box goes with the last tick.
    const own = screen.getByRole("checkbox", { name: "godmother" });
    own.focus();
    fireEvent.click(own);
    expect(document.activeElement).toBe(screen.getByLabelText("Other relation"));
    type("Other relation", "godmother");
    press("Add");
    // A chip's × takes itself away: focus goes to the next chip, the one before, then Choose.
    const remove = (name: string) => {
      screen.getByRole("button", { name }).focus();
      press(name);
    };
    const focused = () => document.activeElement?.getAttribute("aria-label");
    remove("Remove Friend");
    expect(focused()).toBe("Remove Colleague");
    await save();
    expect(sentDraft().details.map((d: PersonDetail) => [d.kind, d.label, d.value])).toEqual([
      ["to_you", "", "colleague"],
      ["to_you", "", "godmother"],
    ]);
  });

  it("moves focus to Choose when the last relation is removed", async () => {
    await open(ada({ details: [detail("to_you", "friend")] }));
    const remove = screen.getByRole("button", { name: "Remove Friend" });
    remove.focus();
    fireEvent.click(remove);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose" }));
  });

  it("isn't offered on you, and keeps what was chosen before", async () => {
    await open(ada({ is_me: true, details: [detail("to_you", "partner")] }));
    expect(screen.queryByRole("button", { name: "Choose" })).toBeNull();
    fireEvent.change(notes(), { target: { value: "Mine." } });
    await save();
    expect(sentDraft().details.map((d: PersonDetail) => d.value)).toEqual(["partner"]);
  });
});

describe("putting things in your own order", () => {
  const sections = () =>
    [...document.querySelectorAll("[data-section]")].map((el) => el.getAttribute("data-section"));
  const values = () =>
    [...document.querySelectorAll<HTMLInputElement>('[data-section="contact"] input')]
      .map((el) => el.value)
      .filter((v) => v.includes("@") || v.startsWith("+"));
  const button = (name: string) => screen.getByRole("button", { name });
  /** A real click gives the button focus first; a synthetic one doesn't. */
  const click = async (name: string) => {
    const b = button(name);
    b.focus();
    fireEvent.click(b);
    await act(async () => {});
    return b;
  };
  const both = () =>
    ada({
      details: [detail("email", "ada@example.com"), detail("phone", "+442079460000")],
    });

  it("moves a section by the arrows beside its heading, keeping focus on the one pressed", async () => {
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    await open(ada());
    expect(button("Move Contact up").getAttribute("aria-disabled")).toBe("true");
    expect(button("Move Notes down").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("button", { name: "Move Names up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move Relation to you down" })).toBeNull();

    const down = await click("Move Contact down");
    expect(sections().slice(0, 4)).toEqual(["name", "you", "social", "contact"]);
    expect(document.activeElement).toBe(down);
    expect(seen.mock.contexts).toEqual([down]);
    seen.mockRestore();
    await save();
    expect(ipc.updatePerson.mock.calls[0][3].sections.slice(0, 2)).toEqual(["social", "contact"]);
  });

  it("moves a whole group from the end of its kind, keeping focus and the values", async () => {
    await open(both());
    const up = await click("Move Phone 1 up");
    expect(values()).toEqual(["+442079460000", "ada@example.com"]);
    expect(document.activeElement).toBe(up);
    expect(up.getAttribute("aria-disabled")).toBe("true");
    await save();
    expect(ipc.updatePerson.mock.calls[0][3].contact).toEqual(["phone", "email", "address", "web"]);
    // The values themselves are sent as they were, each still the main one of its kind.
    expect(
      sentDraft()
        .details.map((d: { id: number }) => d.id)
        .sort(),
    ).toEqual([1, 2]);
  });

  it("names the arrow that moves several rows together", async () => {
    await open(
      ada({
        details: [
          detail("email", "ada@example.com"),
          detail("email", "ada.home@example.com", { position: 1 }),
          detail("phone", "+442079460000"),
        ],
      }),
    );
    expect(button("Move all emails down")).toBeTruthy();
    expect(button("Move Email 1 down")).toBeTruthy();
    expect(button("Move Phone 1 up")).toBeTruthy();
    await click("Move all emails down");
    expect(values()).toEqual(["+442079460000", "ada@example.com", "ada.home@example.com"]);
    expect(button("Move all emails up")).toBeTruthy();
  });

  it("moves schools above work, and former names above nicknames", async () => {
    await open(
      ada({
        details: [
          detail("work", "Example Ltd"),
          detail("school", "Example College"),
          detail("nickname", "Addie"),
          detail("former_name", "Ada Sample"),
        ],
      }),
    );
    await click("Move School 1 up");
    await click("Move Former name 1 up");
    const rows = (id: string) =>
      [...document.querySelectorAll(`[data-section="${id}"] [data-row] input`)]
        .map((el) => (el as HTMLInputElement).value)
        .filter((v) => /Ada|Addie|Example/.test(v));
    expect(rows("name")).toEqual(["Ada Sample", "Addie"]);
    expect(rows("work")).toEqual(["Example College", "Example Ltd"]);
    await save();
    expect(ipc.updatePerson.mock.calls[0][3].work).toEqual(["school", "work"]);
    expect(ipc.updatePerson.mock.calls[0][3].name).toEqual(["former_name", "nickname"]);
  });

  it("opens in the person's own order, and says nothing of it on a save that left it alone", async () => {
    await open({
      ...both(),
      order: { sections: ["notes", "contact"], contact: ["phone", "email"], name: [], work: [] },
    });
    expect(sections().slice(0, 4)).toEqual(["name", "you", "notes", "contact"]);
    expect(values()).toEqual(["+442079460000", "ada@example.com"]);
    fireEvent.change(notes(), { target: { value: "Changed." } });
    await save();
    expect(ipc.updatePerson.mock.calls[0][3]).toBeUndefined();
  });

  it("counts a move as a change to ask about", async () => {
    await open(ada());
    await click("Move Notes up");
    press("Cancel");
    expect(screen.getByRole("dialog", { name: "Throw away your changes?" })).toBeTruthy();
  });

  it("sends the order of somebody new", async () => {
    await open(null);
    type("Given name", "Ada");
    await click("Move Social up");
    await save("Save");
    expect(ipc.createPerson.mock.calls[0][1].sections.slice(0, 2)).toEqual(["social", "contact"]);
  });

  it("skips Where you met on your own record", async () => {
    await open(ada({ is_me: true }));
    await click("Move Dates down");
    expect(sections()).not.toContain("met");
    expect(sections().indexOf("now")).toBeLessThan(sections().indexOf("dates"));
  });

  it("opens at the section asked for on its fields, not on its arrows", async () => {
    await open(ada(), "notes");
    expect(document.activeElement).toBe(notes());
  });
});

describe("a relation that is one of your people", () => {
  it("is sent with the save, whatever else changed", async () => {
    const bea = detail("relation", "Bea Example", {
      label: "Sister",
      linked: { id: 3, in_trash: false },
    });
    await open(ada({ details: [bea, detail("relation", "Cy Sample", { position: 1 })] }));
    fireEvent.change(notes(), { target: { value: "Changed." } });
    await save();
    const sent = sentDraft().details.map((d: { value: string; linked: number | null }) => [
      d.value,
      d.linked,
    ]);
    expect(sent).toEqual([
      ["Bea Example", 3],
      ["Cy Sample", null],
    ]);
  });
});
