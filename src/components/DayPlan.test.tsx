// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The day's plan where the briefing shows (#1444): rows that open what they are about, words that are never
// Markdown, a short card with the rest a press away, and the ordinary briefing when there is no plan.

import { cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DailyBriefing, DayPlan as Plan, DayPlanRow } from "../lib/types";

const now = vi.hoisted(() => ({ briefing: null as unknown, busy: false }));
const requestRefresh = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ ...now, error: null, refresh: vi.fn(), requestRefresh }),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { useTargetOpener } from "../lib/targets";
import { Briefing } from "./Briefing";

afterEach(() => {
  cleanup();
  now.briefing = null;
  now.busy = false;
  requestRefresh.mockClear();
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
    fireEvent.click(screen.getByRole("button", { name: "Read it all" }));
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
    expect(screen.getByText(/nothing has changed since/)).toBeTruthy();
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
