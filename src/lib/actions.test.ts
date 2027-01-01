// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ appLockStatus: vi.fn(), calendarOverview: vi.fn() }));
vi.mock("./ipc", () => ipc);

import {
  ACTIONS,
  loadActionState,
  matchActions,
  NOTHING_KNOWN,
  type ActionHost,
  type ActionState,
} from "./actions";

const noop = () => {};
const host: ActionHost = {
  addTask: noop,
  addEvent: noop,
  addPerson: noop,
  newDocument: noop,
  newChat: noop,
  openBackup: noop,
  showWhatsNew: noop,
  lock: noop,
};
const all: ActionState = { calendarWritable: true, noEventsBecause: null, canLock: true };

/** The ids matched, and whether they go first. */
function ids(query: string, state = all, h = host) {
  const m = matchActions(query, state, h);
  return { leading: m.leading, ids: m.matches.map((x) => x.action.id) };
}
const textOf = (query: string) => matchActions(query, all, host).matches[0]?.text;

describe("what a query asks to do", () => {
  it("puts an action first when what is typed begins as it is asked for", () => {
    expect(ids("add")).toEqual({ leading: true, ids: ["add-task", "add-event", "add-person"] });
    expect(ids("add task")).toEqual({ leading: true, ids: ["add-task"] });
    expect(ids("new t")).toEqual({ leading: true, ids: ["add-task"] });
    expect(ids("Add a task")).toEqual({ leading: true, ids: ["add-task"] });
    expect(ids("backup")).toEqual({ leading: true, ids: ["back-up"] });
    expect(ids("back up")).toEqual({ leading: true, ids: ["back-up"] });
    expect(ids("back u")).toEqual({ leading: true, ids: ["back-up"] });
    expect(ids("release n")).toEqual({ leading: true, ids: ["whats-new"] });
    expect(ids("whats new")).toEqual({ leading: true, ids: ["whats-new"] });
    expect(ids("What’s new")).toEqual({ leading: true, ids: ["whats-new"] });
  });

  it("doesn't put one first for a lone word other than add, new or create", () => {
    for (const word of ["back", "text", "start", "write", "release"]) {
      expect(ids(word).leading, word).toBe(false);
    }
    // And "new" with what no action goes on with is a search again.
    expect(ids("new y")).toEqual({ leading: false, ids: [] });
  });

  it("offers at most five, so New chat is among those for new", () => {
    expect(ids("new").ids).toEqual([
      "add-task",
      "add-event",
      "add-person",
      "new-document",
      "new-chat",
    ]);
  });

  it("finds one behind the named things by a keyword, whole or three letters into the last", () => {
    expect(ids("buy milk task")).toEqual({ leading: false, ids: ["add-task"] });
    expect(ids("team chat note")).toEqual({ leading: false, ids: ["new-document", "new-chat"] });
    expect(ids("docu")).toEqual({ leading: false, ids: ["new-document"] });
    expect(ids("my tas")).toEqual({ leading: false, ids: ["add-task"] });
    // Only the word being typed may be short of its end, and by no fewer than three letters.
    expect(ids("tas milk").ids).toEqual([]);
    expect(ids("ta").ids).toEqual([]);
    expect(ids("a").ids).toEqual([]);
    expect(ids("ad").ids).toEqual([]);
    expect(ids("").ids).toEqual([]);
  });

  it("hands over what follows the name exactly as typed", () => {
    expect(textOf("add task buy milk")).toBe("buy milk");
    expect(textOf("  ADD a task   Ring  Ramit, ASAP ")).toBe("Ring  Ramit, ASAP");
    expect(textOf("add event Café dentist")).toBe("Café dentist");
    expect(textOf("add person Ada Example")).toBe("Ada Example");
    expect(textOf('new task write to @sam re "Q3"')).toBe('write to @sam re "Q3"');
    expect(textOf("add task")).toBe("");
  });

  it.each([
    "add a new task",
    "add new task",
    "create a task",
    "create a new task",
    "add a todo",
    "add a new event",
    "create an event",
    "add a new person",
    "add a new contact",
    "create a contact",
  ])("takes the text after “%s”", (asked) => {
    expect(textOf(`${asked} buy milk`)).toBe("buy milk");
  });

  it("matches without minding capitals, accents or a leading @", () => {
    expect(ids("ÀDD TÁSK").ids).toEqual(["add-task"]);
    expect(ids("@backup").leading).toBe(true);
  });

  it("gives no text to an action that takes none", () => {
    expect(ids("new document notes")).toEqual({ leading: false, ids: ["new-document"] });
    expect(textOf("new document notes")).toBe("");
    expect(ids("backup plan").leading).toBe(false);
  });

  it("leaves out what isn't available", () => {
    expect(ids("add", NOTHING_KNOWN).ids).toEqual(["add-task", "add-person"]);
    expect(ids("add", all, {}).ids).toEqual([]);
    expect(ACTIONS.every((a) => !a.available(all, {}))).toBe(true);
  });

  it("says why an event can't be added, when one is asked for and nothing else is", () => {
    const none: ActionState = {
      calendarWritable: false,
      noEventsBecause: "Not here.",
      canLock: false,
    };
    expect(matchActions("add event Dentist", none, host).why).toBe("Not here.");
    // Not when something else answers, or it can be, or the reason isn't known, or it wasn't asked.
    expect(matchActions("add", none, host).why).toBeUndefined();
    expect(matchActions("add event Dentist", all, host).why).toBeUndefined();
    expect(matchActions("add event Dentist", NOTHING_KNOWN, host).why).toBeUndefined();
    expect(matchActions("dentist event", none, host).why).toBeUndefined();
  });
});

describe("what availability is read from", () => {
  const account = { id: "g", provider: "google" };
  const calendar = {
    id: "c",
    source_id: "g",
    provider: "google",
    selected: true,
    access_role: "owner",
    is_primary: true,
    name: "Me",
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("can add an event only where a calendar takes one", async () => {
    ipc.appLockStatus.mockResolvedValue({ enabled: true, available: true });
    const overview = { accounts: [account], editing: { g: "on" }, calendars: [calendar] };
    ipc.calendarOverview.mockResolvedValue(overview);
    expect(await loadActionState()).toEqual(all);
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { g: "off" } });
    expect(await loadActionState()).toEqual({
      calendarWritable: false,
      noEventsBecause: expect.stringMatching(/^Turn on editing for a Google account/),
      canLock: true,
    });
    // A calendar link is read-only in PM.
    const feed = { accounts: [{ id: "a", provider: "ical" }], editing: {}, calendars: [] };
    ipc.calendarOverview.mockResolvedValue(feed);
    expect((await loadActionState()).noEventsBecause).toMatch(/only add events to a Google/);
    ipc.calendarOverview.mockRejectedValue(new Error("locked"));
    ipc.appLockStatus.mockRejectedValue(new Error("locked"));
    expect(await loadActionState()).toEqual(NOTHING_KNOWN);
  });
});
