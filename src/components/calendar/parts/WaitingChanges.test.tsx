// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftNote } from "../../../lib/calendar-layout";
import { markWaiting, waitingChoices, waitingText } from "../../../lib/calendarEdit/waiting";
import type { CalendarEvent, WaitingChange, WaitingWhy } from "../../../lib/types";
import { WaitingButton, WaitingLine } from "./WaitingChanges";

const change = (more: Partial<WaitingChange> = {}): WaitingChange => ({
  id: "w1",
  rev: 3,
  event_id: "cal:a",
  calendar_id: "gcal:me@example.com:cal",
  kind: "edit",
  title: "Dentist",
  start: "2026-10-12T09:00:00Z",
  end: "2026-10-12T10:00:00Z",
  all_day: false,
  repeats: false,
  made_at: "2026-10-11T10:00:00Z",
  state: "waiting",
  why: null,
  message: null,
  clashes: [],
  ...more,
});
const asks = (why: WaitingWhy, more: Partial<WaitingChange> = {}) =>
  change({ state: "asks", why, ...more });
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a change that isn't sent yet", () => {
  it("is counted in the header, and can be taken back from the list", async () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    const { rerender, container } = render(<WaitingButton changes={[]} onAnswer={onAnswer} />);
    expect(container.textContent).toBe("");
    const gone = change({ id: "w2", kind: "delete", title: "Gym" });
    rerender(<WaitingButton changes={[change(), gone]} onAnswer={onAnswer} />);
    await press("Not sent yet: 2");
    expect(screen.getByText("Gym")).toBeTruthy();
    await press("Keep the event");
    expect(onAnswer).toHaveBeenCalledWith(gone, { say: "take_back" });
    rerender(<WaitingButton changes={[asks("old"), gone]} onAnswer={onAnswer} />);
    expect(screen.getByRole("button", { name: "Your answer needed: 1" })).toBeTruthy();
  });

  it("is marked on its event alone", () => {
    const [a, b] = [{ id: "cal:a" }, { id: "cal:b" }] as CalendarEvent[];
    const marked = markWaiting([a, b], [change()]);
    expect(draftNote(marked[0])).toBe("Not sent yet");
    expect(marked[1]).toBe(b);
    expect(draftNote(markWaiting([a], [asks("old")])[0])).toBe("Needs your answer");
    expect(markWaiting(marked, [])).toBe(marked);
  });

  it("says its service's name", () => {
    expect(waitingText(change())).toContain("Not in Google Calendar yet");
    expect(waitingText(change({ calendar_id: "icloudcal:me:cal" }))).toContain("Not in iCloud yet");
  });

  it("has a way out of every question", () => {
    const whys: WaitingWhy[] = [
      "old",
      "restored",
      "changed",
      "gone",
      "guests",
      "not_allowed",
      "refused",
    ];
    for (const why of whys) {
      for (const kind of ["new", "edit", "delete"] as const) {
        const answers = waitingChoices(asks(why, { kind })).map((c) => c.answer.say);
        expect(answers, `${why} ${kind}`).toContain("take_back");
        if (why !== "changed" || kind === "delete") expect(answers.length).toBeGreaterThan(1);
      }
    }
  });
});

describe("the same thing changed in both places", () => {
  const clashing = asks("changed", {
    clashes: [
      { field: "summary", mine: "Retro", theirs: "Check-up" },
      { field: "location", mine: "Room 2", theirs: null },
    ],
  });

  it("shows both versions, and sends nothing until each line has an answer", async () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    render(<WaitingLine change={clashing} onAnswer={onAnswer} />);
    expect(screen.getByRole("group", { name: "Title" }).textContent).toContain("Check-up");
    fireEvent.click(screen.getByRole("radio", { name: "Yours: Retro" }));
    await press("Keep these");
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("for each line first");
    fireEvent.click(screen.getByRole("radio", { name: "In Google: None" }));
    await press("Keep these");
    expect(onAnswer).toHaveBeenCalledWith(clashing, { say: "fields", mine: ["summary"] });
  });

  it("says why an answer didn't count", async () => {
    const onAnswer = vi.fn().mockRejectedValue("That change isn't waiting any more.");
    render(<WaitingLine change={clashing} onAnswer={onAnswer} />);
    await press("Take it back");
    expect(screen.getByRole("status").textContent).toBe("That change isn't waiting any more.");
  });
});
