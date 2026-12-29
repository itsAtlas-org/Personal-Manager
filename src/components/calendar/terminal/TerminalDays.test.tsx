// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

// Week and Day as text scroll on without end: the window at the top is the one the header names, more is
// written as an end comes near, and a cursor moved from outside is gone to. jsdom lays nothing out, so
// every window is given a height of 100 and the pane one of 90.

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../../lib/types";
import { TerminalDays } from "./TerminalAgenda";

vi.mock("../../../theme", async (original) => ({
  ...(await original<typeof import("../../../theme")>()),
  useDepth: () => ({ minimal: false, showMeta: true, showPower: false }),
}));

const windows = () => [...document.querySelectorAll<HTMLElement>("[data-window]")];
const scroller = () => windows()[0].parentElement!;
const topDay = () =>
  windows()[Math.round(scroller().scrollTop / 100)].querySelector("section")!.textContent;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(90);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => windows().length * 100,
  );
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return windows().indexOf(this) * 100;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const trip = {
  id: "trip",
  calendar_id: "c",
  summary: "Trip",
  start: "2026-10-13",
  end: "2026-10-16",
  all_day: true,
} as CalendarEvent;

const draw = (onFocusDate = vi.fn(), days = 7) => {
  const at = (cursor: Date, n = days) => (
    <TerminalDays
      cursor={cursor}
      days={n}
      events={[trip]}
      colorOf={() => "#336699"}
      onFocusDate={onFocusDate}
    />
  );
  const view = render(at(new Date(2026, 9, 12)));
  return { onFocusDate, go: (d: Date, n?: number) => view.rerender(at(d, n)) };
};
const scrollTo = (top: number) => {
  scroller().scrollTop = top;
  fireEvent.scroll(scroller());
};

describe("the days as text", () => {
  it("opens on the cursor's window, with others above and below", () => {
    draw();
    expect(windows()).toHaveLength(7);
    expect(scroller().scrollTop).toBe(300);
    expect(topDay()).toContain("12-10");
  });

  it("names the window scrolled to, and stays where it is when the header follows", () => {
    const { onFocusDate, go } = draw();
    scrollTo(400);
    expect(onFocusDate).toHaveBeenLastCalledWith(new Date(2026, 9, 19));
    go(new Date(2026, 9, 19));
    expect(scroller().scrollTop).toBe(400);
  });

  it("writes more as either end comes near, without moving what is read", () => {
    draw();
    scrollTo(540);
    expect(windows()).toHaveLength(10);
    expect(scroller().scrollTop).toBe(540);
    scrollTo(80);
    expect(windows()).toHaveLength(13);
    expect(scroller().scrollTop).toBe(380); // three more above
  });

  it("goes where the header is sent, near or far, and keeps the day when the window's size changes", () => {
    const { go } = draw();
    go(new Date(2026, 9, 5));
    expect(topDay()).toContain("05-10");
    go(new Date(2028, 1, 3));
    expect(topDay()).toContain("03-02");
    go(new Date(2028, 1, 3), 1);
    expect(windows()[0].querySelectorAll("section")).toHaveLength(1);
    expect(topDay()).toContain("03-02");
  });

  it("shows an event on each of its days", () => {
    draw();
    expect(document.querySelectorAll('[data-piece-of="trip"]')).toHaveLength(3);
  });
});
