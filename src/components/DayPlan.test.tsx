// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The day's plan where the briefing shows (#1444): rows that open what they are about, words that are never
// Markdown, a short card with the rest a press away, and the ordinary briefing when there is no plan.

import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry, DailyBriefing, DayPlan as Plan, DayPlanRow } from "../lib/types";

const now = vi.hoisted(() => ({ briefing: null as unknown, busy: false }));
const requestRefresh = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ ...now, error: null, refresh: vi.fn(), requestRefresh }),
}));
const waiting = vi.hoisted(() => vi.fn<() => Promise<unknown[]>>(async () => []));
const decide = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
let changed: () => void = () => {};
const putAway = vi.hoisted(() =>
  vi.fn<(key: string, away: boolean) => Promise<void>>(async () => {}),
);
const tasks = vi.hoisted(() => ({ all: [] as { id: number; status: string }[] }));
const changeTask = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  putPlanPointAway: putAway,
  listTasks: async () => tasks.all,
  onTasksChanged: async () => () => {},
  changeTaskStatus: changeTask,
  assistantWaiting: () => waiting(),
  decideAssistantChanges: (...a: unknown[]) => decide(...a),
  undoAssistantChanges: (...a: unknown[]) => undo(...a),
  onAssistantChanged: async (heard: () => void) => {
    changed = heard;
    return () => {};
  },
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { useEventShower, useTargetOpener } from "../lib/targets";
import { Briefing } from "./Briefing";

afterEach(() => {
  cleanup();
  localStorage.clear();
  now.briefing = null;
  now.busy = false;
  requestRefresh.mockClear();
  putAway.mockReset().mockResolvedValue();
  tasks.all = [];
  changeTask.mockClear();
});

const row = (key: string, text: string, more: Partial<DayPlanRow> = {}): DayPlanRow => ({
  key,
  text,
  why: null,
  finding: null,
  check: false,
  about: [{ href: `#pm-open/task/${key}`, label: `Task ${key}`, over: false }],
  over: false,
  ...more,
});

const plan = (more: Partial<Plan> = {}): Plan => ({
  day: "2026-12-29",
  current: true,
  made_at: "2026-12-29T05:00:00Z",
  checked_at: null,
  model: "vendor/model",
  local: false,
  cost_usd: 0.01,
  focus: [row("1", "Send the budget", { why: "It was due yesterday." })],
  findings: [],
  questions: [],
  ...more,
});

function show(p: Plan | null, more: Partial<DailyBriefing> = {}, variant?: "panel") {
  now.briefing = {
    briefing: "The old words.",
    updated_at: "2026-12-28T09:00:00Z",
    stale: false,
    plan: p,
    ...more,
  };
  return render(<Briefing variant={variant} />);
}

describe("the day's plan in the briefing", () => {
  it("takes the place of the briefing and opens what a row is about", () => {
    const opened = vi.fn();
    renderHook(() => useTargetOpener(opened));
    show(plan());
    expect(screen.queryByText("The old words.")).toBeNull();
    expect(screen.getByText(/It was due yesterday\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Send the budget" }));
    expect(opened).toHaveBeenCalledWith("#pm-open/task/1");
    fireEvent.click(screen.getByRole("button", { name: "Plan again" }));
    expect(requestRefresh).toHaveBeenCalledOnce();
  });

  it("shows a model's words as they are, never as Markdown or HTML", () => {
    show(plan({ focus: [row("1", "[x](https://evil.example) <img src=x> **now**")] }));
    const focus = screen.getByRole("list", { name: "Today's focus" });
    expect(focus.textContent).toContain("[x](https://evil.example) <img src=x> **now**");
    expect(focus.querySelector("img, strong")).toBeNull();
    expect(within(focus).getAllByRole("link")).toHaveLength(1);
  });

  it("keeps the card short, with the rest a press away, and a panel whole", () => {
    const long = plan({
      findings: ["2", "3", "4"].map((k) => row(k, `Finding ${k}`, { finding: "clash" })),
      questions: [row("q", "Is the trip still on?", { about: [] })],
    });
    show(long);
    expect(screen.getByText("Finding 3")).toBeTruthy();
    expect(screen.queryByText("Finding 4")).toBeNull();
    expect(screen.queryByText("Is the trip still on?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Finding 4")).toBeTruthy();
    expect(screen.getByText("Is the trip still on?").closest("a")).toBeNull();
    cleanup();
    show(long, {}, "panel");
    expect(screen.getByText("Finding 4")).toBeTruthy();
  });

  it("strikes out what is over, and marks what to check", () => {
    show(
      plan({
        focus: [row("1", "Send the budget", { over: true })],
        findings: [row("2", "The shop may be shut", { finding: "gap", check: true })],
      }),
    );
    expect(screen.getByText("Send the budget").parentElement?.className).toContain("line-through");
    expect(screen.getByText("(done)")).toBeTruthy();
    expect(screen.getByText("Check this")).toBeTruthy();
  });

  it("says when it looked again and found nothing new", () => {
    show(plan({ checked_at: "2026-12-29T10:00:00Z" }));
    expect(screen.getByText(/^Checked /).title).toMatch(/nothing has changed since/);
  });

  it("shows the ordinary briefing without a plan, and why there is none", () => {
    show(null, { note: "The assistant couldn't make today's plan. No answer." });
    expect(screen.getByText("The old words.")).toBeTruthy();
    expect(screen.getByText(/couldn't make today's plan/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("writes dates as the rest of PM does, and leaves links as they are", () => {
    show(
      plan({
        focus: [
          row("1", "Sign by 2031-01-02", { why: "Held 2031-01-01/2031-01-02, ref A-2031-01-02." }),
        ],
      }),
    );
    expect(screen.getByRole("link", { name: "Sign by 02-01-2031" })).toBeTruthy();
    expect(screen.getByText(/Held 01-01-2031\/02-01-2031, ref A-2031-01-02\./)).toBeTruthy();
    cleanup();
    show(null, { briefing: "Due 2031-01-02: [the fair](#pm-open/event/2031-01-02)." });
    expect(screen.getByText(/Due 02-01-2031/)).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe("#pm-open/event/2031-01-02");
  });
});

describe("what can be pressed in the briefing", () => {
  it("opens what a row is about wherever it is pressed, but not at its button", async () => {
    const opened = vi.fn();
    renderHook(() => useTargetOpener(opened));
    tasks.all = [{ id: 1, status: "todo" }];
    show(plan());
    fireEvent.click(screen.getByText(/It was due yesterday\./));
    expect(opened).toHaveBeenCalledExactlyOnceWith("#pm-open/task/1");
    fireEvent.click(await screen.findByRole("button", { name: /mark as/ }));
    expect(changeTask).toHaveBeenCalledWith(1, "doing");
    expect(opened).toHaveBeenCalledOnce();
  });

  it("strikes out a task that was ticked since the plan was made", async () => {
    tasks.all = [{ id: 1, status: "done" }];
    show(plan());
    await screen.findByRole("button", { name: /^Done: mark as/ });
    expect(screen.getByText("(done)")).toBeTruthy();
  });

  it("shows an event in Upcoming where that is there, and opens it otherwise", () => {
    const opened = vi.fn();
    const shower = vi.fn((id: string) => id === "near");
    renderHook(() => useTargetOpener(opened));
    renderHook(() => useEventShower(shower));
    const about = (id: string) => [{ href: `#pm-open/event/${id}`, label: id, over: false }];
    show(
      plan({
        focus: [
          row("1", "Get ready for the call", { about: about("near") }),
          row("2", "Book the train", { about: about("far") }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("link", { name: "Get ready for the call" }));
    expect(shower).toHaveBeenCalledWith("near");
    expect(opened).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Book the train" }));
    expect(opened).toHaveBeenCalledWith("#pm-open/event/far");
  });

  const two = () =>
    plan({
      findings: [
        row("2", "Garden is quiet", { finding: "quiet" }),
        row("3", "Two calls at noon", { finding: "clash" }),
        row("4", "No address yet", { finding: "gap" }),
      ],
    });
  const dismiss = (words: string) =>
    fireEvent.click(
      within(screen.getByText(words).closest("li")!).getByRole("button", { name: "Dismiss" }),
    );

  it("dismisses a point with one press, moves the next one up, and Undo brings it back", async () => {
    show(two());
    expect(screen.queryByText("No address yet")).toBeNull();
    dismiss("Garden is quiet");
    expect(screen.queryByText("Garden is quiet")).toBeNull();
    expect(screen.getByText("No address yet")).toBeTruthy();
    expect(putAway).toHaveBeenCalledWith("2", true);
    fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
    await screen.findByText("Garden is quiet");
    expect(putAway).toHaveBeenLastCalledWith("2", false);
  });

  it("brings a point back that couldn't be dismissed, and says why", async () => {
    putAway.mockRejectedValue("The store is locked.");
    show(two());
    dismiss("Garden is quiet");
    await screen.findByText("The store is locked.");
    expect(screen.getByText("Garden is quiet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("gives a line of the written briefing the same: pressed anywhere, with a task's tick", async () => {
    const opened = vi.fn();
    renderHook(() => useTargetOpener(opened));
    tasks.all = [{ id: 7, status: "todo" }];
    show(null, {
      briefing: "A full day.\n\n### first\n- Send the draft [↗](#pm-open/task/7)\n- Breathe",
    });
    fireEvent.click(await screen.findByRole("button", { name: /mark as/ }));
    expect(changeTask).toHaveBeenCalledWith(7, "doing");
    fireEvent.click(screen.getByText(/Send the draft/));
    expect(opened).toHaveBeenCalledExactlyOnceWith("#pm-open/task/7");
    fireEvent.click(screen.getByText("Breathe"));
    expect(opened).toHaveBeenCalledOnce();
  });
});

describe("what the plan would change", () => {
  const entry = (id: number, about: string, from = "report"): AssistantEntry => ({
    id,
    batch: 1,
    origin: { from: from as "report", conversation: null, message: null },
    said: "The daily plan",
    small: false,
    state: "proposed",
    change: { kind: "task_status", id, status: "done" },
    about,
    project: null,
    fields: [{ name: "status", from: "todo", to: "done" }],
    becomes: null,
    reason: "It <b>is</b> finished.",
    by_model: false,
    based_on: [],
    since: [],
    at: "2026-12-29T05:00:00Z",
    undone_at: null,
    carrier: null,
  });
  const strip = (about: string) =>
    screen.findByRole("group", { name: new RegExp(` in PM\\?? ${about}$`) });
  const press = (within_: HTMLElement, name: string) =>
    fireEvent.click(within(within_).getByRole("button", { name }));

  afterEach(() => {
    waiting.mockReset().mockResolvedValue([]);
    decide.mockReset();
    undo.mockReset();
  });

  it("stands behind the short card, and only what a plan suggested", async () => {
    waiting.mockResolvedValue([entry(1, "Send the budget"), entry(2, "Call the bank", "focus")]);
    show(plan());
    const more = await screen.findByRole("button", {
      name: "Show more, with 1 suggested change",
    });
    expect(screen.queryByText("Suggested changes")).toBeNull();
    fireEvent.click(more);
    const list = screen.getByRole("list", { name: "Suggested changes" });
    expect(within(list).getByText("It <b>is</b> finished.")).toBeTruthy();
    expect(screen.queryByText("Call the bank")).toBeNull();
  });

  it("does nothing until the yes, keeps its Undo in sight, and lets a no go", async () => {
    let left = [entry(1, "Send the budget"), entry(2, "Order seeds")];
    waiting.mockImplementation(async () => left);
    const answer = async (ids: number[]) => {
      left = left.filter((e) => !ids.includes(e.id));
      changed();
      await Promise.resolve();
      return ids.map((id) => ({ result: "done", id }));
    };
    decide.mockImplementation(answer);
    undo.mockImplementation(answer);
    show(plan(), {}, "panel");
    const budget = await strip("Send the budget");
    expect(decide).not.toHaveBeenCalled();
    press(budget, "Yes");
    await within(budget).findByRole("button", { name: "Undo" });
    expect(decide).toHaveBeenCalledWith([1], true, false);

    press(await strip("Order seeds"), "No");
    await waitFor(() => expect(screen.queryByText("Order seeds")).toBeNull());
    expect(decide).toHaveBeenLastCalledWith([2], false);

    press(budget, "Undo");
    await waitFor(() => expect(budget.textContent).toMatch(/^Undone/));
    expect(undo).toHaveBeenCalledWith([1], false);
    press(budget, "Close");
    expect(screen.queryByText("Suggested changes")).toBeNull();
  });

  it("follows the next plan, and asks nothing where there is none", async () => {
    show(null);
    expect(waiting).not.toHaveBeenCalled();
    cleanup();
    waiting.mockResolvedValue([entry(1, "Send the budget")]);
    show(plan(), {}, "panel");
    await strip("Send the budget");
    waiting.mockResolvedValue([entry(3, "Order seeds")]);
    changed();
    await strip("Order seeds");
    expect(screen.queryByRole("group", { name: /Send the budget/ })).toBeNull();
  });
});
