// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The palette's "Do" rows: what is offered, where they stand among the named things, and that Enter
// closes the palette and asks the host for the thing with the words typed. Which words ask for what
// is lib/actions' own test.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  listConversations: vi.fn(),
  listDocuments: vi.fn(),
  listProjectOverviews: vi.fn(),
  searchCalendarEvents: vi.fn(),
  searchPeople: vi.fn(),
  calendarOverview: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../lib/calendarPrefs", () => ({ readHidden: () => new Set<string>() }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ depth: "standard", system: "daybook", mode: "dark", accent: "ink" }),
}));
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));

import { CommandPalette } from "./CommandPalette";

const calls: unknown[][] = [];
const note =
  (what: string) =>
  (...args: unknown[]) =>
    calls.push([what, ...args]);
const actions = {
  addTask: note("task"),
  addEvent: note("event"),
  addPerson: note("person"),
  newChat: note("chat"),
  openBackup: note("backup"),
  showWhatsNew: note("whats-new"),
};

function open(given: Partial<typeof actions> = actions) {
  const noop = () => {};
  render(
    <CommandPalette
      onClose={note("close")}
      onOpenProject={noop}
      onOpenConversation={noop}
      onOpenEvent={noop}
      onOpenPerson={noop}
      onNavigate={noop}
      onOpenSettings={noop}
      onNewDocument={note("document")}
      actions={given}
    />,
  );
}

const type = (value: string) =>
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
const enter = () => fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
const rows = () => screen.queryAllByRole("option").map((o) => o.textContent);
const groups = () => screen.queryAllByRole("group").map((g) => g.getAttribute("aria-label"));
const HINT = "Type “add a task” to do things from here";

const writable = {
  accounts: [{ id: "g", provider: "google" }],
  editing: { g: "on" },
  calendars: [
    {
      id: "c",
      source_id: "g",
      provider: "google",
      selected: true,
      access_role: "owner",
      is_primary: true,
      name: "Me",
    },
  ],
};

beforeEach(() => {
  calls.length = 0;
  Element.prototype.scrollIntoView = vi.fn();
  ipc.listConversations.mockResolvedValue([]);
  ipc.listDocuments.mockResolvedValue([]);
  ipc.listProjectOverviews.mockResolvedValue([
    { name: "Task board", status: "active", doc_count: 0 },
  ]);
  ipc.searchCalendarEvents.mockResolvedValue([]);
  ipc.searchPeople.mockResolvedValue([]);
  ipc.calendarOverview.mockResolvedValue(writable);
});
afterEach(() => {
  // A row picked in one test leaves no Enter ignored in the next.
  fireEvent.keyDown(window, { key: "Shift" });
  cleanup();
  vi.clearAllMocks();
});

describe("the palette's Do rows", () => {
  it("shows none with nothing typed, only the line that says it can", async () => {
    open();
    await screen.findByRole("option", { name: /Task board/ });
    expect(groups()).not.toContain("Do");
    const line = screen.getByText(HINT);
    const box = screen.getByRole("combobox");
    expect(box.getAttribute("aria-describedby")).toBe(line.id);
    type("a");
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("opens the form with the words typed, after closing", async () => {
    open();
    type("add task Buy milk");
    expect(rows()[0]).toBe('DoAdd a task: "Buy milk"');
    enter();
    expect(calls).toEqual([["close"], ["task", "Buy milk"]]);
  });

  it.each([
    ["add person Ada Example", ["person", "Ada Example"]],
    ["new chat", ["chat"]],
    ["new document", ["document"]],
    ["what's new", ["whats-new"]],
  ])("does %s", (typed, expected) => {
    open();
    type(typed);
    enter();
    expect(calls).toEqual([["close"], expected]);
  });

  it("adds an event once a calendar is known to take one", async () => {
    open();
    type("add event dentist");
    await screen.findByRole("option", { name: /Add an event/ });
    enter();
    expect(calls).toEqual([["close"], ["event", "dentist"]]);
  });

  it("offers no event where none can be made", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...writable, editing: { g: "off" } });
    open();
    type("add");
    await waitFor(() => expect(ipc.calendarOverview).toHaveBeenCalled());
    await screen.findByRole("option", { name: /Add a person/ });
    expect(screen.queryByRole("option", { name: /Add an event/ })).toBeNull();
    // Asked for by name, it says why instead of finding nothing.
    type("add event dentist");
    expect(screen.getByText(/^Turn on editing for a Google account/)).toBeTruthy();
    expect(screen.queryByText("No matches.")).toBeNull();
    type("zzz");
    expect(screen.getByText("No matches.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says why beside what the same words found", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...writable, editing: { g: "off" } });
    ipc.listDocuments.mockResolvedValue([
      { id: 1, title: "New events guide", project: "Atlas", linked_projects: [], tags: [] },
    ]);
    open();
    await screen.findByRole("option", { name: /New events guide/ });
    type("new event");
    expect(screen.getByRole("option", { name: /New events guide/ })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/^Turn on editing/);
  });

  it("has one row for backups, which opens the page", () => {
    open();
    type("back up");
    expect(rows()).toEqual(["DoBack up…"]);
    enter();
    expect(calls).toEqual([["close"], ["backup"]]);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "picks no row on the Enter that ends composed text (%o)",
    (how) => {
      open();
      type("add task x");
      fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter", ...how });
      expect(calls).toEqual([]);
    },
  );

  it("puts them after the named things for a word typed whole", async () => {
    open();
    await screen.findByRole("option", { name: /Task board/ });
    type("task");
    expect(groups()).toEqual(["Projects", "Do"]);
  });

  it("leaves out what the host can't do", () => {
    open({});
    type("add task milk");
    expect(groups()).not.toContain("Do");
    type("");
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
