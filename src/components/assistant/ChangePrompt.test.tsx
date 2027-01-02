// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's changes on the page (#1445): the small strip, the review and the log. Nothing happens
// without a press, what moved on is shown before it is overwritten, and hostile text stays text.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AssistantCarrier,
  AssistantChange,
  AssistantEntry,
  AssistantLog as Log,
  AssistantOutcome,
  AssistantSwitches,
  CalendarEvent,
} from "../../lib/types";

const waiting = vi.fn<() => Promise<AssistantEntry[]>>();
const log = vi.fn<(skip: number, most: number) => Promise<Log>>();
const decide =
  vi.fn<(ids: number[], yes: boolean, anyway?: boolean) => Promise<AssistantOutcome[]>>();
const revise = vi.fn<(id: number, change: AssistantChange) => Promise<AssistantEntry>>();
const undo = vi.fn<(ids: number[], anyway?: boolean) => Promise<AssistantOutcome[]>>();
const notMe = vi.fn<(id: number) => Promise<AssistantOutcome[]>>();
const undoLast = vi.fn<() => Promise<AssistantOutcome[]>>();
const setSmall = vi.fn<(atOnce: boolean) => Promise<AssistantSwitches>>();
let changed: () => void = () => {};
vi.mock("../../lib/ipc", () => ({
  assistantWaiting: () => waiting(),
  assistantLog: (skip: number, most: number) => log(skip, most),
  decideAssistantChanges: (ids: number[], yes: boolean, anyway?: boolean) =>
    decide(ids, yes, anyway),
  reviseAssistantChange: (id: number, change: AssistantChange) => revise(id, change),
  undoAssistantChanges: (ids: number[], anyway?: boolean) => undo(ids, anyway),
  notAboutMe: (id: number) => notMe(id),
  undoLastAssistantChange: () => undoLast(),
  setAssistantSmall: (atOnce: boolean) => setSmall(atOnce),
  listProjects: async () => ["Garden", "Kitchen"],
  onAssistantChanged: async (heard: () => void) => {
    changed = heard;
    return () => {};
  },
}));

import { ChangePrompt } from "./ChangePrompt";
import { AssistantLog } from "./AssistantLog";
import { AssistantWaiting } from "./AssistantWaiting";
import { BRITISH, setRegionLocale } from "../../kit/lib/region";

const done = (ids: number[]): AssistantOutcome[] => ids.map((id) => ({ result: "done", id }));

beforeEach(() => {
  setRegionLocale(BRITISH);
  for (const f of [waiting, log, revise, undoLast, setSmall]) f.mockReset();
  decide.mockReset().mockImplementation(async (ids) => done(ids));
  undo.mockReset().mockImplementation(async (ids) => done(ids));
  notMe.mockReset().mockImplementation(async (id) => done([id]));
});
afterEach(() => {
  cleanup();
  setRegionLocale(null);
});

const task: AssistantChange = {
  kind: "add_task",
  title: "Call the bank",
  why: null,
  project: null,
  milestone_id: null,
  do_start: "2026-12-30",
  do_end: null,
  deadline: null,
};

const entry = (id: number, over: Partial<AssistantEntry> = {}): AssistantEntry => ({
  id,
  batch: 1,
  origin: { from: "report", conversation: null, message: null },
  said: "Daily plan",
  small: false,
  state: "proposed",
  change: task,
  about: "Call the bank",
  project: null,
  fields: [{ name: "do_start", from: null, to: "2026-12-30" }],
  becomes: { title: "Call the bank", project: null, do_start: "2026-12-30", deadline: null },
  reason: "",
  by_model: false,
  based_on: [],
  since: [],
  at: "2026-12-29T10:00:00.000Z",
  undone_at: null,
  carrier: null,
  ...over,
});

const move = (id: number, over: Partial<AssistantEntry> = {}) =>
  entry(id, {
    change: {
      kind: "edit_task",
      id: 7,
      title: null,
      why: null,
      project: null,
      do_start: "2026-12-30",
      do_end: null,
      deadline: null,
      clear: [],
    },
    about: "Order seeds",
    fields: [{ name: "do_start", from: "2026-12-20", to: "2026-12-30" }],
    ...over,
  });

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

/** A card of a mod's that comes up next on another day. */
const ofMod = (id: number, how: AssistantCarrier["how"], over: Partial<AssistantEntry> = {}) =>
  entry(id, {
    change: { kind: "move_thing", id: 3, day: "2027-01-07" },
    about: "Capital of Peru",
    fields: [{ name: "next", from: "2027-01-05", to: "2027-01-07" }],
    becomes: { title: "Capital of Peru", day: null, next: "2027-01-07", paused: false },
    carrier: { mod: "acme.cards", name: "Cards", how },
    ...over,
  });

describe("ChangePrompt", () => {
  const ask = (entries: AssistantEntry[], offer = false) => {
    const onDone = vi.fn();
    render(<ChangePrompt proposed={{ entries, dropped: 0, offer }} onDone={onDone} />);
    return onDone;
  };

  it("does it on a yes, asks once about small ones, and undoes it", async () => {
    setSmall.mockResolvedValue({ on: true, contacts: true, small: "at_once" });
    ask([entry(1, { small: true })], true);
    expect(screen.getByText("Add the task")).toBeTruthy();
    expect(screen.getByText(/30-12/)).toBeTruthy();
    expect(decide).not.toHaveBeenCalled();
    expect(screen.queryByText(/from now on/)).toBeNull();

    press("Yes");
    expect(await screen.findByText("Added the task")).toBeTruthy();
    expect(decide).toHaveBeenCalledWith([1], true, false);
    press("Don't ask again");
    await waitFor(() => expect(screen.queryByText(/from now on/)).toBeNull());
    expect(setSmall).toHaveBeenCalledWith(true);

    press("Undo");
    expect((await screen.findByRole("group")).textContent).toMatch(/^Undone/);
    expect(undo).toHaveBeenCalledWith([1], false);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows one that was made at once as done, with Undo", () => {
    ask([entry(1, { small: true, state: "applied" })]);
    expect(screen.getByText("Added the task")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
  });

  it("goes away on a no and changes nothing", async () => {
    const onDone = ask([entry(1)]);
    press("No");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(decide).toHaveBeenCalledWith([1], false, undefined);
  });

  it("takes an edit first and still waits for the yes", async () => {
    revise.mockResolvedValue(entry(1, { about: "Call the bank about the card" }));
    ask([entry(1)]);
    press("Edit");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Call the bank about the card" },
    });
    press("Save");
    expect(await screen.findByText("Call the bank about the card")).toBeTruthy();
    expect(revise).toHaveBeenCalledWith(1, { ...task, title: "Call the bank about the card" });
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
  });

  it("says what moved on and goes ahead only when told to", async () => {
    decide.mockResolvedValueOnce([
      {
        result: "changed",
        id: 2,
        since: [{ name: "title", from: "Order seeds", to: "Buy seeds" }],
      },
    ]);
    ask([move(2)]);
    press("Yes");
    expect(await screen.findByText(/It has changed since/)).toBeTruthy();
    expect(screen.getByText("Buy seeds")).toBeTruthy();
    press("Do it anyway");
    expect(await screen.findByText("Moved")).toBeTruthy();
    expect(decide).toHaveBeenLastCalledWith([2], true, true);
  });

  it("asks about a mod's thing with both days, and never says done before the mod did it", async () => {
    log.mockResolvedValue({ entries: [ofMod(4, "waits", { state: "applied" })], standing: 1 });
    ask([ofMod(4, null)]);
    expect(screen.getByText(/05-01/)).toBeTruthy();
    expect(screen.getByText(/07-01/)).toBeTruthy();
    expect(screen.getByText(/In the mod/)).toBeTruthy();
    expect(screen.getByText("Move")).toBeTruthy();
    expect(decide).not.toHaveBeenCalled();

    press("Yes");
    expect(await screen.findByText(/Cards.* does this the next time it is open/)).toBeTruthy();
    expect(screen.getAllByText("Not changed yet")).toBeTruthy();
    expect(screen.queryByText("Moved")).toBeNull();

    // Its page is open and did it a moment later.
    log.mockResolvedValue({ entries: [ofMod(4, "made", { state: "applied" })], standing: 1 });
    changed();
    expect(await screen.findByText("Moved")).toBeTruthy();
    expect(screen.queryByText(/next time it is open/)).toBeNull();
    expect(screen.getAllByText("Changed in PM")).toBeTruthy();
  });

  it("lets the day of a mod's thing be edited before the yes", async () => {
    revise.mockResolvedValue(ofMod(4, null));
    ask([ofMod(4, null)]);
    press("Edit");
    press("Save");
    await waitFor(() => expect(revise).toHaveBeenCalled());
    expect(revise).toHaveBeenCalledWith(4, { kind: "move_thing", id: 3, day: "2027-01-07" });
    expect(decide).not.toHaveBeenCalled();
  });
});

describe("the prompt", () => {
  const show = (over: Partial<Parameters<typeof ChangePrompt>[0]> = {}) => {
    const entries = [move(2, { reason: "Its day has passed.", by_model: true })];
    return render(
      <ChangePrompt proposed={{ entries, dropped: 0, offer: false }} onDone={() => {}} {...over} />,
    );
  };

  it("has the old side beside the new one, and a model's reason only in quotes", () => {
    const { container } = show();
    expect(screen.getByRole("group", { name: "Change in PM? Order seeds" })).toBeTruthy();
    expect(container.querySelector(".pm-change-old")!.textContent).toBe("20-12-2026");
    expect(container.querySelector(".pm-change-new")!.textContent).toBe("30-12-2026");
    expect(screen.getByText("The AI's reason: “Its day has passed.”")).toBeTruthy();
    cleanup();
    const entries = [
      move(2, { reason: "Its day has passed." }),
      move(3, {
        reason: "It is late.",
        by_model: true,
        origin: { from: "app", conversation: null, message: null },
      }),
    ];
    show({ proposed: { entries, dropped: 0, offer: false } });
    expect(screen.getByText("Its day has passed.")).toBeTruthy();
    expect(screen.getByText("The app's reason: “It is late.”")).toBeTruthy();
  });

  it("says what would happen to what PM stores, and that it did", () => {
    const deletes = entry(1, { change: { kind: "delete_task", id: 9 }, about: "Sharpen tools" });
    for (const [one, title] of [
      [entry(1), "Save in PM?"],
      [deletes, "Delete in PM?"],
      [{ ...entry(1), state: "applied" }, "Saved in PM"],
      [{ ...move(1), state: "applied" }, "Changed in PM"],
      [{ ...deletes, state: "applied" }, "Deleted in PM"],
      [{ ...entry(1), state: "undone" }, "Undone"],
    ] as const) {
      const { container } = show({
        proposed: { entries: [one as AssistantEntry], dropped: 0, offer: false },
      });
      expect(container.querySelector(".pm-change-head")!.textContent).toBe(title);
      cleanup();
    }
  });

  it("never puts the keyboard on Yes, and a held Enter or a double click is no answer", async () => {
    show();
    expect(document.activeElement).toBe(document.body);
    const yes = screen.getByRole("button", { name: "Yes" });
    // `fireEvent` is false where the press was held back.
    expect(fireEvent.keyDown(yes, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(yes, { key: "Enter" })).toBe(true);
    fireEvent.click(yes, { detail: 2 });
    expect(decide).not.toHaveBeenCalled();
    yes.focus();
    fireEvent.click(yes, { detail: 1 });
    await screen.findByRole("button", { name: "Undo" });
    // Not on to the button that comes instead.
    expect(document.activeElement).toBe(screen.getByRole("group"));
  });

  it("is said by a screen reader when it comes up and when it is done, and not in a talk", async () => {
    show();
    expect(screen.getByRole("status").textContent).toBe("Change in PM?, Move Order seeds");
    press("Yes");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Changed in PM"));
    cleanup();
    show({ arrives: false });
    expect(screen.getByRole("status").textContent).toBe("");
    cleanup();
    show({ spoken: true });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("has room for one line that warns", () => {
    show({ warning: "This address is new to PM." });
    expect(screen.getByText("This address is new to PM.")).toBeTruthy();
  });

  it("lets what PM would remember be put right first", async () => {
    const change: AssistantChange = {
      kind: "add_memory",
      value: "Lives in Leeds",
      project: null,
      condition: null,
      ends_on: null,
    };
    const one = entry(4, {
      change,
      about: "Lives in Leeds",
      fields: [],
      becomes: { value: "Lives in Leeds", condition: null, ends_on: null },
    });
    revise.mockResolvedValue({ ...one, about: "Lives near Leeds" });
    show({ proposed: { entries: [one], dropped: 0, offer: false } });
    press("Edit");
    fireEvent.change(screen.getByLabelText("What PM should remember"), {
      target: { value: "Lives near Leeds" },
    });
    press("Save");
    expect(await screen.findByText("Lives near Leeds")).toBeTruthy();
    expect(revise).toHaveBeenCalledWith(4, { ...change, value: "Lives near Leeds" });
  });

  const memory = (over: Partial<AssistantEntry>) =>
    entry(4, {
      change: {
        kind: "add_memory",
        value: "Mia likes tea",
        project: null,
        condition: null,
        ends_on: null,
      },
      about: "Mia likes tea",
      fields: [],
      ...over,
    });

  it("shows what PM saved at once, with an undo and a way to say that PM got it wrong", async () => {
    show({ proposed: { entries: [memory({ state: "applied" })], dropped: 0, offer: false } });
    expect(screen.getByRole("group", { name: "Saved in PM Mia likes tea" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    press("That isn't about me");
    await waitFor(() => expect(notMe).toHaveBeenCalledExactlyOnceWith(4));
    expect(await screen.findByRole("group", { name: "Undone Mia likes tea" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(undo).not.toHaveBeenCalled();
  });

  it("doesn't offer that for what the person said yes to themselves", async () => {
    show({ proposed: { entries: [memory({})], dropped: 0, offer: false } });
    press("Yes");
    expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "That isn't about me" })).toBeNull();
  });

  it("asks who it is about before there is a yes, where two contacts have the name", async () => {
    const which = [
      { id: 11, name: "Mia Moore", hint: "Hill Bakery" },
      { id: 12, name: "Mia Stone", hint: null },
    ];
    const waits = memory({ which });
    revise.mockResolvedValue(
      memory({ fields: [{ name: "person_id", from: null, to: "Mia Moore" }] }),
    );
    show({ proposed: { entries: [waits], dropped: 0, offer: false } });
    expect(screen.getByRole("group", { name: "Who is it about?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
    expect(screen.getByRole("button", { name: "No" })).toBeTruthy();

    press("Mia Moore (Hill Bakery)");
    await waitFor(() =>
      expect(revise).toHaveBeenCalledExactlyOnceWith(4, { ...waits.change, person: 11, which: [] }),
    );
    expect(await screen.findByRole("button", { name: "Yes" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Who is it about?" })).toBeNull();
    expect(screen.getByText("Mia Moore")).toBeTruthy();
  });

  it("shows the old one beside the new one that would take its place", () => {
    const value = "I live in York";
    const change: AssistantChange = {
      kind: "replace_memory",
      id: 3,
      value,
      project: null,
      condition: null,
      ends_on: null,
    };
    const fields = [{ name: "value", from: "I live in Leeds", to: value }];
    const one = memory({ change, about: "I live in Leeds", fields });
    show({ proposed: { entries: [one], dropped: 0, offer: false } });
    const prompt = screen.getByRole("group", { name: /^Change in PM\?/ });
    expect(prompt.textContent).toContain("PM remembers: I live in Leeds → I live in York");
  });

  it("follows one that changes while it waits, and asks again", () => {
    const at = (since: AssistantEntry["since"]) => (
      <ChangePrompt
        proposed={{ entries: [move(2, { since })], dropped: 0, offer: false }}
        onDone={() => {}}
      />
    );
    const { rerender } = render(at([]));
    expect(screen.getByRole("button", { name: "Yes" })).toBeTruthy();
    rerender(at([{ name: "do_start", from: "2026-12-20", to: "2027-01-02" }]));
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Do it anyway" })).toBeTruthy();
  });
});

describe("AssistantWaiting", () => {
  const all = [
    move(1, { reason: "Its day has passed.", based_on: ["Garden plan"] }),
    entry(2, {
      change: { kind: "milestone_status", id: 3, status: "in_progress" },
      about: "Plan ready",
      fields: [{ name: "status", from: null, to: "in_progress" }],
      becomes: { status: "in_progress" },
    }),
    entry(3, {
      change: { kind: "delete_task", id: 9 },
      about: "Sharpen tools",
      fields: [],
      becomes: null,
    }),
  ];

  it("groups what waits, with its reason and source, and one yes does them all", async () => {
    waiting.mockResolvedValueOnce(all).mockResolvedValue([]);
    render(<AssistantWaiting />);
    const tasks = (await screen.findByRole("heading", { name: "Tasks" })).parentElement!;
    expect(within(tasks).getByText("Delete the task")).toBeTruthy();
    expect(within(tasks).getByText(/Its day has passed/).textContent).toContain("Garden plan");
    expect(screen.getByRole("heading", { name: "Milestones" })).toBeTruthy();
    // A delete is a yes or a no: there is nothing of it to edit.
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
    press("Yes to all");
    expect(decide).toHaveBeenCalledWith([1, 2, 3], true, undefined);
    await waitFor(() => expect(screen.queryByText(/Waiting for your yes/)).toBeNull());
  });

  it("turns one down and leaves the rest", async () => {
    waiting.mockResolvedValueOnce(all).mockResolvedValue(all.slice(1));
    render(<AssistantWaiting />);
    await screen.findByText("Order seeds");
    fireEvent.click(screen.getAllByRole("button", { name: "No" })[0]);
    expect(decide).toHaveBeenCalledWith([1], false, undefined);
    await waitFor(() => expect(screen.queryByText("Order seeds")).toBeNull());
    expect(screen.getByText("Plan ready")).toBeTruthy();
  });

  it("asks again about one that moved on, and hears of new ones", async () => {
    waiting.mockResolvedValue([]);
    render(<AssistantWaiting />);
    await waitFor(() => expect(waiting).toHaveBeenCalledTimes(1));
    waiting.mockResolvedValue([
      move(1, { since: [{ name: "do_start", from: "2026-12-20", to: "2027-01-02" }] }),
    ]);
    changed();
    expect(await screen.findByText(/It has changed since/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
    press("Do it anyway");
    expect(decide).toHaveBeenCalledWith([1], true, true);
  });

  it("keeps what is in a mod in a group of its own", async () => {
    const pause = ofMod(2, null, {
      change: { kind: "pause_thing", id: 5, paused: true },
      about: "Spanish words",
      fields: [{ name: "paused", from: "false", to: "true" }],
    });
    waiting.mockResolvedValue([move(1), pause]);
    render(<AssistantWaiting />);
    const mods = (await screen.findByRole("heading", { name: "In your mods" })).parentElement!;
    expect(within(mods).getByText("Spanish words")).toBeTruthy();
    expect(within(mods).getByText("Pause")).toBeTruthy();
    expect(within(mods).queryByText("Order seeds")).toBeNull();
    // A pause is a yes or a no.
    expect(within(mods).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("shows a hostile reason as plain text", async () => {
    const reason = '<img src=x onerror="alert(1)"> [click](https://example.com) **yes**';
    waiting.mockResolvedValue([entry(1, { reason })]);
    const { container } = render(<AssistantWaiting />);
    expect((await screen.findByText(/onerror/)).textContent).toBe(reason);
    expect(container.querySelector("img, a, strong")).toBeNull();
  });
});

describe("AssistantLog", () => {
  const applied = (id: number) => move(id, { state: "applied", about: `Task ${id}` });
  const undone = (id: number) => ({
    ...applied(id),
    state: "undone" as const,
    undone_at: "2026-12-29T11:00:00.000Z",
  });

  it("undoes the last one, and the one before it when pressed again", async () => {
    log.mockResolvedValueOnce({ entries: [applied(3), applied(2)], standing: 2 });
    log.mockResolvedValueOnce({ entries: [undone(3), applied(2)], standing: 1 });
    log.mockResolvedValue({ entries: [undone(3), undone(2)], standing: 0 });
    undoLast.mockResolvedValueOnce(done([3])).mockResolvedValueOnce(done([2]));
    render(<AssistantLog />);
    await screen.findByText("Task 3");
    press("Undo last");
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Undo:/ })).toHaveLength(1));
    press("Undo last");
    await waitFor(() => expect(screen.queryAllByRole("button", { name: /^Undo:/ })).toEqual([]));
    expect(undoLast).toHaveBeenCalledTimes(2);
    // They stay in the list, and there is nothing left to take back.
    expect(screen.getByText("Task 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo last" }).hasAttribute("disabled")).toBe(true);
  });

  it.each([
    ["waits", "applied", /does this the next time it is open/],
    ["off", "applied", /is switched off. It does this once it is on/],
    ["waits", "undone", /takes this back the next time it is open/],
    ["off", "undone", /is switched off. It takes this back/],
    ["moved", "undone", /was changed in .*Cards.* meanwhile/],
    ["gone", "undone", /Cards.* doesn't have it any more/],
  ] as const)("says how far a mod is: %s, %s", async (how, state, words) => {
    const undone_at = state === "undone" ? "2026-12-29T11:00:00.000Z" : null;
    log.mockResolvedValue({ entries: [ofMod(4, how, { state, undone_at })], standing: 1 });
    render(<AssistantLog />);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText("Moved")).toBeNull();
    // What came to nothing wasn't taken back by anybody.
    expect(screen.queryByText(/· Undone/) !== null).toBe(
      state === "undone" && (how === "waits" || how === "off"),
    );
  });

  it("says which connected app made a milestone, and that tasks belong to it by now", async () => {
    const made = entry(7, {
      state: "applied",
      said: "Example App",
      origin: { from: "app", conversation: null, message: null },
      change: { kind: "add_milestone", label: "Beds dug", project: "Garden", date: "2027-02-01" },
      about: "Beds dug",
      fields: [{ name: "due_date", from: null, to: "2027-02-01" }],
    });
    log.mockResolvedValue({ entries: [made], standing: 1 });
    undo.mockResolvedValueOnce([
      { result: "changed", id: 7, since: [{ name: "tasks", from: null, to: "2" }] },
    ]);
    render(<AssistantLog />);
    expect(await screen.findByText("Added the milestone")).toBeTruthy();
    expect(screen.getByText(/From the app “Example App”/)).toBeTruthy();
    press(/^Undo:/);
    expect(await screen.findByText(/Tasks that belong to it/)).toBeTruthy();
  });

  it("lists an event, and hands its undo to the Calendar instead of doing it", async () => {
    const event = { id: "c:e1", summary: "Dentist" } as CalendarEvent;
    const was = { start: "2030-12-31T15:30:00", end: "2030-12-31T16:30:00", all_day: false };
    const to = { start: "2031-01-01T11:00:00", end: "2031-01-01T12:00:00", all_day: false };
    const focus = {
      state: "applied" as const,
      origin: { from: "focus" as const, conversation: null, message: null },
      fields: [],
    };
    const moved = entry(8, {
      ...focus,
      change: { kind: "move_event", event: "c:e1", from: was, to, scope: "following" },
      about: "Dentist",
      said: "move the dentist to friday at 11",
    });
    const day = { start: "2027-01-02", end: "2027-01-03", all_day: true };
    const added = entry(9, {
      ...focus,
      change: { kind: "add_event", uid: "u2", calendar: "c", at: day },
      about: "Lunch",
    });
    log.mockResolvedValue({ entries: [added, moved], standing: 2 });
    const onCalendar = vi.fn();
    render(<AssistantLog onCalendar={onCalendar} />);
    const row = (await screen.findByText("Moved the event")).closest("li")!;
    expect(row.textContent).toMatch(/When: 31-12-2030 .*15:30.* → 01-01-2031 .*11:00/);
    expect(row.textContent).toMatch(/Which: this one and those after it/);
    expect(row.textContent).toMatch(/You asked: “move the dentist to friday at 11”/);
    expect(screen.getByText("Added the event")).toBeTruthy();
    // It goes back alone, so it can't be ticked with others.
    for (const box of screen.getAllByRole("checkbox", { hidden: true })) {
      expect(box.hasAttribute("disabled")).toBe(true);
    }

    undo.mockResolvedValueOnce([{ result: "in_calendar", id: 8, event, back: was }]);
    press("Undo in the Calendar: Moved the event Dentist");
    await waitFor(() =>
      expect(onCalendar).toHaveBeenLastCalledWith({ kind: "back", event, to: was, log: 8 }),
    );
    undoLast.mockResolvedValueOnce([{ result: "in_calendar", id: 9, event, back: null }]);
    press("Undo last");
    await waitFor(() =>
      expect(onCalendar).toHaveBeenLastCalledWith({ kind: "remove", event, log: 9 }),
    );
  });

  it("undoes the ticked ones, and not one that was undone already", async () => {
    log.mockResolvedValue({ entries: [applied(4), undone(3), applied(2)], standing: 2 });
    render(<AssistantLog />);
    await screen.findByText("Task 4");
    const [four, three, two] = screen.getAllByRole("checkbox");
    expect(three.hasAttribute("disabled")).toBe(true);
    fireEvent.click(four);
    fireEvent.click(two);
    press("Undo 2 selected");
    expect(undo).toHaveBeenCalledWith([4, 2], undefined);
    await waitFor(() => expect(screen.getByRole("button", { name: "Undo last" })).toBeTruthy());
  });

  it("says what changed since and undoes it only when told to", async () => {
    log.mockResolvedValue({ entries: [applied(2)], standing: 1 });
    undo.mockResolvedValueOnce([
      { result: "changed", id: 2, since: [{ name: "do_start", from: "2026-12-30", to: null }] },
    ]);
    render(<AssistantLog />);
    fireEvent.click(await screen.findByRole("button", { name: /^Undo:/ }));
    expect(await screen.findByText(/It has changed since/)).toBeTruthy();
    press("Undo anyway");
    await waitFor(() => expect(undo).toHaveBeenLastCalledWith([2], true));
  });

  it("opens further down when the last one that stands is there", async () => {
    const rows = [...Array(29).keys()].map((n) => undone(100 - n)).concat([applied(5) as never]);
    log.mockImplementation(async (skip, most) => ({
      entries: rows.slice(skip, skip + most),
      standing: 1,
    }));
    undoLast.mockResolvedValue([
      { result: "changed", id: 5, since: [{ name: "title", from: "Task 5", to: "Mine" }] },
    ]);
    render(<AssistantLog />);
    await screen.findByText("Task 100");
    expect(screen.queryByText("Task 5")).toBeNull();
    press("Undo last");
    expect(await screen.findByText("Task 5")).toBeTruthy();
    expect(await screen.findByText(/It has changed since/)).toBeTruthy();
  });
});
