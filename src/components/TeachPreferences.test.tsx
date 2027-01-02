// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The preference dialog's five fields, and what a parse failure does.
//
// Every one of the five wore a visual `<label>` that named nothing — no `htmlFor`, no wrapped
// control — so a screen reader announced the scope picker as "combobox" and the preference body as
// its placeholder ("keep replies short and to the point"), which stops being the name the moment
// you type. The queries below are the accessible-NAME computation, which is the only thing that
// settles whether the fix landed; the markup looks identical either way.
//
// The parse failure is the same defect one layer up: it rendered as a silent red paragraph. Press
// "Fill in", have it fail, and a blind user got no announcement and no changed fields — the app
// simply appeared to do nothing.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listPreferences = vi.fn();
const parsePreferenceStatement = vi.fn();
const addPreference = vi.fn();
const updatePreference = vi.fn();
const deletePreference = vi.fn<(id: number) => Promise<void>>(async () => {});
const searchPeople = vi.fn(async (): Promise<unknown[]> => []);
const waiting = vi.fn(async (): Promise<unknown[]> => []);
const decide = vi.fn<(ids: number[], yes: boolean) => Promise<{ result: "done"; id: number }[]>>(
  async (ids) => ids.map((id) => ({ result: "done", id })),
);
const changed = new Set<() => void>();

vi.mock("../lib/ipc", () => ({
  addPreference: (...args: unknown[]) => addPreference(...args),
  assistantWaiting: () => waiting(),
  decideAssistantChanges: (ids: number[], yes: boolean) => decide(ids, yes),
  onAssistantChanged: async (heard: () => void) => {
    changed.add(heard);
    return () => changed.delete(heard);
  },
  deletePreference: (id: number) => deletePreference(id),
  listPreferences: () => listPreferences(),
  searchPeople: () => searchPeople(),
  parsePreferenceStatement: (text: string) => parsePreferenceStatement(text),
  updatePreference: (...args: unknown[]) => updatePreference(...args),
}));

vi.mock("../lib/capabilities", () => ({
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
  isDevBuild: false,
}));

const depth = vi.hoisted(() => ({ value: "standard" }));
/** The zone PM is set to, or null to leave it to this computer. */
const zone = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalUserTime: () => (zone.value ? { timeZone: zone.value } : null),
}));

// The same stub the other component tests use: <Button>/<Input> reach for `useTheme`, and the real
// ThemeProvider pulls in IPC. `useDepth` reads it too, so this covers both.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: depth.value,
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import type { Preference } from "../lib/types";
import { TeachPreferences } from "./TeachPreferences";

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  depth.value = "standard";
  zone.value = null;
  listPreferences.mockResolvedValue([]);
  addPreference.mockResolvedValue(1);
  updatePreference.mockResolvedValue(undefined);
  parsePreferenceStatement.mockResolvedValue({
    scope: "global",
    entity_id: null,
    condition: null,
    value: "file invoices under Finances",
    ends_on: null,
  });
});

/** Render the section and open the add dialog, which is where all five fields live. */
async function openDialog() {
  render(<TeachPreferences projects={[]} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  await screen.findByRole("dialog");
}

describe("the preference dialog's fields", () => {
  it("names every field by its visible label", async () => {
    await openDialog();

    expect(screen.getByLabelText("In your own words")).toBeTruthy();
    expect(screen.getByLabelText("Applies")).toBeTruthy();
    expect(screen.getByLabelText("What PM should remember")).toBeTruthy();
  });

  it("does not fall back to the placeholder for a name", async () => {
    await openDialog();

    expect(screen.queryByLabelText("keep replies short and to the point")).toBeNull();
    expect(screen.queryByLabelText("e.g. I don't work on Fridays")).toBeNull();
  });

  it("reveals the project picker named, once the scope asks for one", async () => {
    // "Project" only exists in the SCOPE_PROJECT branch, so it is the field most likely to be
    // missed by a conversion that only reads the default render.
    await openDialog();
    fireEvent.change(screen.getByLabelText("Applies"), { target: { value: "project" } });

    expect(await screen.findByLabelText("Project")).toBeTruthy();
  });
});

describe("a failed parse", () => {
  it("is announced, and marks the field it came from", async () => {
    parsePreferenceStatement.mockRejectedValue(new Error("could not read that"));
    await openDialog();

    const input = screen.getByLabelText("In your own words");
    fireEvent.change(input, { target: { value: "file invoices under Finances" } });
    fireEvent.click(screen.getByRole("button", { name: "Fill in" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("could not read that");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("says nothing when the parse succeeds", async () => {
    await openDialog();

    fireEvent.change(screen.getByLabelText("In your own words"), {
      target: { value: "file invoices under Finances" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Fill in" }));

    await waitFor(() =>
      expect(screen.getByLabelText("What PM should remember")).toHaveProperty(
        "value",
        "file invoices under Finances",
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("In your own words").getAttribute("aria-invalid")).toBeNull();
  });
});

/** A stored record as the list returns it. The year is far off so the wording never depends on
 *  which year the test runs in. */
const record = (over: Partial<Preference>): Preference => ({
  id: 1,
  scope: "global",
  entity_id: null,
  project_name: null,
  condition: null,
  value: "keep replies short",
  source: "user",
  confidence: 1,
  user_confirmed: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  ends_on: null,
  ended: false,
  kind: "preference",
  person_id: null,
  person: null,
  starts_on: null,
  replaces: null,
  conversation_id: null,
  message_id: null,
  ...over,
});

/** What the form says of a plain preference beside the rest. */
const PLAIN = { kind: "preference", person_id: null, starts_on: null };

/** Type into the date field and leave it, which is when it reads what was typed. */
function typeEndDate(text: string) {
  const field = screen.getByLabelText("Ends on (optional)");
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

describe("a preference with an end date", () => {
  it("is added with the date typed, and without one when the field is left empty", async () => {
    await openDialog();
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "in Paris" },
    });
    typeEndDate("12-01-2099");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(addPreference).toHaveBeenCalledWith(
        "global",
        null,
        null,
        "in Paris",
        "2099-01-12",
        PLAIN,
      ),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "strong tea" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(addPreference).toHaveBeenLastCalledWith(
        "global",
        null,
        null,
        "strong tea",
        null,
        PLAIN,
      ),
    );
  });

  it("won't save over a date it couldn't read", async () => {
    await openDialog();
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "in Paris" },
    });
    typeEndDate("12-01-2099");
    typeEndDate("Friday");

    expect(screen.getByRole("alert").textContent).toContain("Type it as");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);

    typeEndDate("13-01-2099");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save).toHaveProperty("disabled", false);
  });

  it("saves with no date when there was none before the text it couldn't read", async () => {
    await openDialog();
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "in Paris" },
    });
    typeEndDate("Friday");

    expect(screen.getByRole("alert").textContent).toBe("That isn’t a date, so none is set.");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(addPreference).toHaveBeenCalledWith("global", null, null, "in Paris", null, PLAIN),
    );
  });

  it("says a day that has passed won't be used, by the person's day, and still saves", async () => {
    // 23:30 UTC on the 26th is already the 27th in Auckland.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T23:30:00Z"));
    zone.value = "Pacific/Auckland";
    await openDialog();
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "in Paris" },
    });
    const field = screen.getByLabelText("Ends on (optional)");
    const line = "That day has passed, so PM won’t use this.";

    typeEndDate("27-12-2026");
    expect(screen.queryByText(line)).toBeNull();
    typeEndDate("26-12-2026");
    expect(field.getAttribute("aria-describedby")).toBe(screen.getByText(line).id);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
  });

  it("always says the year of one that has ended", async () => {
    const year = new Date().getFullYear();
    listPreferences.mockResolvedValue([record({ ends_on: `${year}-01-12`, ended: true })]);
    render(<TeachPreferences projects={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ended \(1\)/ }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByText(`until 12-01-${year}`)).toBeTruthy();
  });

  it("shows the date a sentence was read as, to check before saving", async () => {
    parsePreferenceStatement.mockResolvedValue({
      scope: "global",
      entity_id: null,
      condition: null,
      value: "I am in Paris",
      ends_on: "2099-01-12",
    });
    await openDialog();
    fireEvent.change(screen.getByLabelText("In your own words"), {
      target: { value: "until the 12th I am in Paris" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Fill in" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Ends on (optional)")).toHaveProperty("value", "12-01-2099"),
    );
    expect(addPreference).not.toHaveBeenCalled();
  });

  it("asks above the list about what PM picked up, and lists it after the yes", async () => {
    const entry = {
      id: 3,
      batch: 3,
      origin: { from: "chat", conversation: 5, message: null },
      said: "",
      small: false,
      state: "proposed",
      change: {
        kind: "add_memory",
        value: "strong tea",
        project: null,
        condition: null,
        ends_on: "2099-01-12",
      },
      about: "strong tea",
      project: null,
      fields: [{ name: "ends_on", from: null, to: "2099-01-12" }],
      becomes: { value: "strong tea", ends_on: "2099-01-12" },
      reason: "",
      by_model: true,
      based_on: [],
      since: [],
      at: "2027-01-01T10:00:00.000Z",
      undone_at: null,
      carrier: null,
    };
    const task = { ...entry, id: 4, about: "Buy bread", change: { kind: "delete_task", id: 1 } };
    waiting.mockResolvedValueOnce([entry, task]);
    // One that is still without a yes from before isn't shown as if it were used.
    const before = record({ value: "long walks", source: "chat", user_confirmed: false });
    listPreferences.mockResolvedValueOnce([before]);
    render(<TeachPreferences projects={[]} />);

    const asked = await screen.findByRole("list", { name: "What PM would like to remember" });
    expect(asked.textContent).toMatch(
      /Save in PM\?Remember strong teaUntil: 12-01-2099From a chat/,
    );
    expect(asked.textContent).not.toContain("Buy bread");
    expect(screen.queryByText("long walks")).toBeNull();
    expect(screen.getByText(/^Nothing yet/)).toBeTruthy();

    listPreferences.mockResolvedValue([record({ value: "strong tea", source: "chat" })]);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith([3], true));
    for (const heard of changed) heard();
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("stands ended ones in a folded group at the end", async () => {
    listPreferences.mockResolvedValue([
      record({ id: 1, value: "in Paris", ends_on: "2000-01-12", ended: true }),
      record({ id: 2, value: "strong tea" }),
    ]);
    render(<TeachPreferences projects={[]} />);

    const fold = await screen.findByRole("button", { name: /Ended \(1\)/ });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    const ended = screen.getByText("in Paris");
    expect(ended.closest("[inert]")).not.toBeNull();
    expect(screen.getByText("strong tea").closest("[inert]")).toBeNull();
    expect(fold.compareDocumentPosition(screen.getByText("strong tea"))).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );

    fireEvent.click(fold);
    expect(ended.closest("[inert]")).toBeNull();
    expect(screen.getByText("until 12-01-2000")).toBeTruthy();
  });

  it("brings an ended one back when its date is cleared", async () => {
    listPreferences.mockResolvedValue([
      record({ id: 7, value: "in Paris", ends_on: "2000-01-12", ended: true }),
    ]);
    render(<TeachPreferences projects={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: /Ended \(1\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Ends on (optional)")).toHaveProperty("value", "12-01-2000");
    typeEndDate("");
    listPreferences.mockResolvedValue([record({ id: 7, value: "in Paris" })]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updatePreference).toHaveBeenCalledWith(
        7,
        "global",
        null,
        null,
        "in Paris",
        null,
        PLAIN,
      ),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: /Ended/ })).toBeNull());
    expect(screen.getByText("in Paris")).toBeTruthy();
  });
});

describe("what a memory says of itself", () => {
  const row = (text: string) => screen.getByText(text).closest("li")!.textContent;

  it("names its kind, the contact, its days and who said it, and leads to the message", async () => {
    const openChat = vi.fn();
    listPreferences.mockResolvedValue([
      record({
        id: 1,
        value: "Mia is allergic to nuts",
        kind: "fact",
        person_id: 4,
        person: "Mia Moore",
        source: "chat",
        conversation_id: 5,
        message_id: 52,
      }),
      record({ id: 2, value: "Live in York", kind: "fact", replaces: 3, starts_on: "2099-02-01" }),
      record({
        id: 3,
        value: "Live in Leeds",
        kind: "fact",
        ends_on: "2026-12-31",
        ended: true,
      }),
      record({ id: 4, value: "Likes long walks", source: "inferred" }),
      record({ id: 5, value: "Writes short mails", source: "imported" }),
    ]);
    render(<TeachPreferences projects={[]} onOpenChat={openChat} />);
    await screen.findByText("Mia is allergic to nuts");

    expect(row("Mia is allergic to nuts")).toContain("FactAbout Mia Moore");
    expect(row("Mia is allergic to nuts")).not.toContain("Everywhere");
    expect(row("Mia is allergic to nuts")).toContain("You said it");
    expect(row("Live in York")).toContain("from 01-02-2099");
    expect(row("Live in Leeds")).toContain("Replaced by “Live in York”");
    expect(row("Likes long walks")).toContain("PM noticed it and you said yes");
    expect(row("Writes short mails")).toContain("From another AI, and you said yes");

    fireEvent.click(screen.getByRole("button", { name: "Show it in the chat" }));
    expect(openChat).toHaveBeenCalledExactlyOnceWith(5, 52);
  });

  it("is found by its words, its contact and its kind", async () => {
    listPreferences.mockResolvedValue([
      record({ id: 1, value: "Allergic to nuts", kind: "fact", person: "Mia Moore" }),
      record({ id: 2, value: "No meetings on Fridays", kind: "decision" }),
    ]);
    render(<TeachPreferences projects={[]} />);
    const search = await screen.findByRole("searchbox", { name: "Search what PM remembers" });
    const shows = (words: string, nuts: boolean, meetings: boolean) => {
      fireEvent.change(search, { target: { value: words } });
      expect(screen.queryByText("Allergic to nuts") !== null, words).toBe(nuts);
      expect(screen.queryByText("No meetings on Fridays") !== null, words).toBe(meetings);
    };
    shows("mia nuts", true, false);
    shows("Decision", false, true);
    shows("bread", false, false);
    expect(screen.getByRole("status").textContent).toBe("PM remembers nothing with these words.");
    shows("", true, true);
  });

  it("can be given a kind and a contact", async () => {
    searchPeople.mockResolvedValue([{ id: 4, uid: "u4", display_name: "Mia Moore", is_me: false }]);
    await openDialog();
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "allergic to nuts" },
    });
    fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "fact" } });
    fireEvent.click(screen.getByRole("button", { name: "Choose a contact" }));
    fireEvent.change(screen.getByLabelText("Search people"), { target: { value: "mia" } });
    fireEvent.click(await screen.findByRole("button", { name: /Mia Moore/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(addPreference).toHaveBeenCalledWith("global", null, null, "allergic to nuts", null, {
        kind: "fact",
        person_id: 4,
        starts_on: null,
      }),
    );
  });

  it("is deleted only after the question, which says that it is for good", async () => {
    listPreferences.mockResolvedValue([record({ id: 9, value: "strong tea" })]);
    render(<TeachPreferences projects={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const asks = await screen.findByRole("dialog");
    expect(asks.textContent).toContain("gone for good");
    expect(deletePreference).not.toHaveBeenCalled();
    fireEvent.click(within(asks).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletePreference).toHaveBeenCalledExactlyOnceWith(9));
  });
});
