// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The briefing's Refresh button is the sign alone, named "Refresh" as in the Calendar and Mail: a speech
// user says "click Refresh", and the hover text starts with that word.
//
// It also tells the user what happened: a failed Refresh says why under the briefing, in every
// variant, and the "Updated" stamp carries the time so a same-day success can be seen.

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatClock, formatDateTime } from "../lib/format";
import type { Planning } from "../lib/types";

const UPDATED = "2026-11-11T09:00:00Z";
const LATER = "2026-11-11T10:30:00Z";

const state = vi.hoisted(() => ({
  busy: false,
  error: null as string | null,
  planning: null as Planning | null,
  /** The stored briefing; null is nothing stored at all (a first run). */
  text: "A quiet day." as string | null,
  updated_at: "2026-11-11T09:00:00Z",
  refresh: vi.fn(() => Promise.resolve()),
  requestRefresh: vi.fn(() => Promise.resolve(null as string | null)),
}));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({
    briefing: state.text === null ? null : { briefing: state.text, updated_at: state.updated_at },
    busy: state.busy,
    error: state.error,
    planning: state.planning,
    refresh: state.refresh,
    requestRefresh: state.requestRefresh,
  }),
}));
vi.mock("../lib/markdown", () => ({
  Markdown: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { Briefing } from "./Briefing";

afterEach(() => {
  cleanup();
  localStorage.clear();
  state.busy = false;
  state.error = null;
  state.planning = null;
  state.text = "A quiet day.";
  state.updated_at = UPDATED;
  state.refresh.mockClear();
  state.requestRefresh.mockClear();
});

describe("Briefing's Refresh", () => {
  it("is the sign alone, with its name and what it does as the hover text", () => {
    render(<Briefing variant="panel" />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button.textContent).toBe("");
    expect(button.getAttribute("title")).toBe(
      "Refresh: write today's briefing from your current tasks, projects and calendar",
    );
    fireEvent.click(button);
    // The click is the user asking, so it goes through the call that shows a failure, not the
    // silent one the flag-resolved refresh uses.
    expect(state.requestRefresh).toHaveBeenCalledOnce();
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it("keeps its name while it works", () => {
    state.busy = true;
    render(<Briefing variant="card" />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button.getAttribute("aria-busy")).toBe("true");
  });
});

describe("Briefing's failure line", () => {
  const WHY = "No AI provider is set up yet — add an OpenRouter key.";

  it.each(["card", "panel"] as const)("says why a Refresh failed in the %s variant", (variant) => {
    state.error = WHY;
    render(<Briefing variant={variant} />);
    const line = screen.getByRole("status");
    expect(line.textContent).toBe(`Couldn't refresh: ${WHY}`);
    // The briefing it already had is still there, and the failure line does not disable the button
    // (the busy -> free transition itself is proved in briefing.test.tsx).
    expect(screen.getByText("A quiet day.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("says why in the resizable panel too, outside the scrolling text", () => {
    state.error = WHY;
    const { container } = render(<Briefing variant="panel" fill />);
    const line = screen.getByRole("status");
    expect(line.textContent).toBe(`Couldn't refresh: ${WHY}`);
    expect(container.querySelector(".overflow-y-auto")?.contains(line)).toBe(false);
  });

  it("gives the sidebar's failure line its own height cap (a class check, not a layout one)", () => {
    state.error = WHY;
    render(<Briefing variant="panel" />);
    expect(screen.getByRole("status").className).toContain("max-h-24");
  });

  it("shows nothing when nothing failed", () => {
    render(<Briefing variant="card" />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
  });
});

// Bobby (2026-12-16): an outdated briefing "still cant be refreshed away". With nothing stored the
// card used to vanish, Refresh and failure line with it; now a first run has somewhere to show.
describe("Briefing with nothing stored", () => {
  it.each([
    ["the Focus card", "card", false],
    ["the briefing window", "panel", true],
  ] as const)("still draws %s with its Refresh", (_, variant, fill) => {
    state.text = null;
    render(<Briefing variant={variant} fill={fill} />);
    expect(screen.getByRole("heading", { name: "Today" })).toBeTruthy();
    expect(screen.getByText("No briefing yet. Refresh to write one.")).toBeTruthy();
    expect(screen.queryByText(/^Updated /)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(state.requestRefresh).toHaveBeenCalledOnce();
  });

  it("gives a failed first Refresh a line to say why", () => {
    state.text = "";
    state.error = "No AI provider is set up yet.";
    render(<Briefing variant="card" />);
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't refresh: No AI provider is set up yet.",
    );
  });

  it("says it is working while the first one is written", () => {
    state.text = null;
    state.busy = true;
    render(<Briefing variant="card" />);
    expect(screen.getByText("Putting together your briefing…")).toBeTruthy();
    expect(screen.queryByText(/No briefing yet/)).toBeNull();
  });

  it("leaves no stray box in a host that asks for none (the sidebar)", () => {
    state.text = null;
    const { container } = render(<Briefing variant="panel" hideWhenEmpty className="border-b" />);
    expect(container.innerHTML).toBe("");
    cleanup();
    // It shows once there is something, or something on the way.
    state.busy = true;
    render(<Briefing variant="panel" hideWhenEmpty />);
    expect(screen.getByText("Putting together your briefing…")).toBeTruthy();
  });
});

describe("Briefing in groups", () => {
  it("has a heading and a list for each, and the box in its window", () => {
    state.text = "The draft is due.\n\n### first\n\n- Send it\n\n### soon\n\n- The concert";
    const { container } = render(
      <Briefing>
        <input aria-label="box" />
      </Briefing>,
    );
    expect(screen.getByText("The draft is due.")).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Do first" })).getByText("Send it"),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Coming up" })).toBeTruthy();
    expect(container.querySelector(".pm-briefing")?.contains(screen.getByLabelText("box"))).toBe(
      true,
    );
  });
});

describe("Briefing while the day is planned", () => {
  it("says what the assistant is at, whoever asked, and the button waits", () => {
    state.planning = {
      step: "project",
      number: 3,
      of: 5,
      project: "Garden",
      since: "2026-11-11T09:00:00Z",
      usual_seconds: null,
    };
    render(<Briefing />);
    expect(screen.getByText("Going through your projects, 3 of 5: Garden")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "Planning your day" });
    expect(bar.getAttribute("aria-valuenow")).toBe("33");
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("says how long the last one took while it writes", () => {
    const at = { number: 0, of: 0, project: null, since: new Date().toISOString() };
    state.planning = { ...at, step: "writing", usual_seconds: 45 };
    render(<Briefing variant="panel" />);
    expect(screen.getByText("Writing your plan… The last one took 45 seconds.")).toBeTruthy();
  });
});

describe("Briefing's Updated stamp", () => {
  it.each(["card", "panel"] as const)("carries the time as well as the day (%s)", (variant) => {
    render(<Briefing variant={variant} />);
    const stamp = screen.getByText(/^Updated /);
    expect(stamp.textContent).toBe(`Updated ${formatDateTime(UPDATED)}`);
    expect(stamp.textContent).toContain(formatClock(new Date(UPDATED)));
  });

  it("changes when a same-day refresh lands", () => {
    const first = render(<Briefing variant="card" />);
    const before = screen.getByText(/^Updated /).textContent;
    first.unmount();
    state.updated_at = LATER;
    render(<Briefing variant="card" />);
    expect(screen.getByText(/^Updated /).textContent).not.toBe(before);
  });
});

describe("Briefing's Show more", () => {
  /** The text box as laid out: `lines` of text in room for four. */
  function drawn(lines: number) {
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(lines * 20);
    const room = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(80);
    return () => [tall, room].forEach((s) => s.mockRestore());
  }
  const faded = (c: HTMLElement) => c.querySelector("[data-cut]") !== null;

  it("is not offered for a long text that all fits, and nothing fades", () => {
    state.text = "word ".repeat(60);
    const restore = drawn(3);
    const { container } = render(<Briefing />);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(faded(container)).toBe(false);
    restore();
  });

  it("is offered for a short text the box cuts", () => {
    state.text = "A quiet day.";
    const restore = drawn(6);
    const { container } = render(<Briefing />);
    expect(faded(container)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
    restore();
  });

  it("stays as it was left", () => {
    state.text = "Lead.\n\n### today\n\n- One\n- Two\n- Three\n- Four";
    render(<Briefing />);
    expect(screen.queryByText("Four")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Four")).toBeTruthy();
    cleanup();
    render(<Briefing />);
    expect(screen.getByText("Four")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    cleanup();
    render(<Briefing />);
    expect(screen.queryByText("Four")).toBeNull();
  });
});
