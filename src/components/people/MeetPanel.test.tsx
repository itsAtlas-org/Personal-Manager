// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Who did you meet?" on the Focus tab (#1224): the newest meeting's card inline with the guests who
// accepted already ticked, Not now (until tomorrow in the user's zone, or until a new meeting is
// owed), an answered card going at once, the fold after three, Skip all, the polite "All answered."
// line, and Depth only revealing. The clock is pinned and every person is invented.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetAllDrafts } from "../../lib/meetingDrafts";
import type { OwedKnownGuest, OwedMeeting } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  answerMeeting: vi.fn(),
  searchPeople: vi.fn(),
  getPerson: vi.fn(),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { ThemeProvider } from "../../theme";
import { MeetPanel } from "./MeetPanel";

const guest = (id: number, name: string, reply: OwedKnownGuest["reply"]): OwedKnownGuest => ({
  id,
  display_name: name,
  email: `${name.split(" ")[0].toLowerCase()}@example.com`,
  reply,
});

const meeting = (n: number, over: Partial<OwedMeeting> = {}): OwedMeeting => ({
  uid: `evt-${n}@example.com`,
  start: `2026-11-26T0${9 - n}:00:00Z`,
  end: null,
  title: `Meeting ${n}`,
  all_day: false,
  recurs: false,
  known: [guest(10 + n, `Ann${n} Able`, "yes"), guest(20 + n, `Ben${n} Bryce`, "maybe")],
  unknown: [],
  you_listed: true,
  ...over,
});

function wrap(node: React.ReactNode) {
  return render(<ThemeProvider>{node}</ThemeProvider>);
}

const panel = (props: Partial<React.ComponentProps<typeof MeetPanel>>) => (
  <MeetPanel owed={[meeting(1)]} zone="Etc/UTC" {...props} />
);

beforeEach(() => {
  vi.clearAllMocks();
  forgetAllDrafts();
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));
  ipc.answerMeeting.mockResolvedValue({ interaction: 1, created: 0, restored: 0 });
  ipc.searchPeople.mockResolvedValue([]);
  ipc.getPerson.mockResolvedValue({ uid: "0".repeat(32) });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (name: string) => (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked;

describe("the Focus panel", () => {
  it("shows the newest meeting's card inline with the guests who accepted ticked", () => {
    wrap(panel({}));
    expect(screen.getByRole("heading", { level: 2, name: /Who did you meet\?/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Meeting Meeting 1" })).toBeTruthy();
    expect(tick("Ann1 Able was there")).toBe(true);
    expect(tick("Ben1 Bryce was there")).toBe(false);
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    // Non-modal and never focused: a stray Enter can't answer it.
    expect(document.activeElement).toBe(document.body);
  });

  it("draws nothing when nothing is owed", () => {
    const { container } = wrap(panel({ owed: [] }));
    expect(container.textContent).toBe("");
  });

  it("saves with one press: the card goes at once, the owner is told, and the status says so", async () => {
    const onAnswered = vi.fn();
    wrap(panel({ onAnswered }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(ipc.answerMeeting).toHaveBeenCalled());
    expect(ipc.answerMeeting).toHaveBeenCalledWith(
      "evt-1@example.com",
      "2026-11-26T08:00:00Z",
      [{ id: 11 }],
      "logged",
      null,
      "Meeting 1",
    );
    expect(await screen.findByText("All answered.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("All answered.");
    expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull();
    expect(onAnswered).toHaveBeenCalledOnce();
    // Focus stays on the panel, not the page, since the card that held it is gone.
    expect(document.activeElement?.getAttribute("data-help")).toBe("people-meet");
  });

  it("leaves a card that failed to save where it is, with the reason", async () => {
    ipc.answerMeeting.mockRejectedValue("The store is busy.");
    const onAnswered = vi.fn();
    wrap(panel({ onAnswered }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("The store is busy.")).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Meeting Meeting 1" })).toBeTruthy();
  });

  it("shows the next meeting once one is answered", async () => {
    wrap(panel({ owed: [meeting(1), meeting(2)] }));
    expect(screen.getByText("2 meetings")).toBeTruthy();
    const first = screen.getByRole("region", { name: "Meeting Meeting 1" });
    fireEvent.click(within(first).getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull(),
    );
    expect(screen.getByRole("region", { name: "Meeting Meeting 2" })).toBeTruthy();
    expect(screen.queryByText("All answered.")).toBeNull();
  });

  it("shows three and folds the rest behind a count", () => {
    wrap(panel({ owed: [1, 2, 3, 4, 5].map((n) => meeting(n)) }));
    expect(screen.getAllByRole("region", { name: /^Meeting / })).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more meetings" }));
    expect(screen.getAllByRole("region", { name: /^Meeting / })).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  it("says 'meeting' for one more", () => {
    wrap(panel({ owed: [1, 2, 3, 4].map((n) => meeting(n)) }));
    expect(screen.getByRole("button", { name: "Show 1 more meeting" })).toBeTruthy();
  });

  it("skips every meeting that can be skipped with Skip all", async () => {
    const onAnswered = vi.fn();
    wrap(panel({ owed: [meeting(1), meeting(2), meeting(3, { uid: "" })], onAnswered }));
    fireEvent.click(screen.getByRole("button", { name: "Skip all" }));
    await waitFor(() => expect(ipc.answerMeeting).toHaveBeenCalledTimes(2));
    expect(ipc.answerMeeting.mock.calls.map((c) => [c[0], c[3]])).toEqual([
      ["evt-1@example.com", "skipped"],
      ["evt-2@example.com", "skipped"],
    ]);
    // The meeting with no iCal id can only be logged, so it stays.
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull(),
    );
    expect(screen.getByRole("region", { name: "Meeting Meeting 3" })).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledOnce();
  });

  it("skips only the meetings on screen, never the ones folded behind the count", async () => {
    wrap(panel({ owed: [1, 2, 3, 4, 5].map((n) => meeting(n)) }));
    expect(screen.queryByRole("button", { name: "Skip all" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Skip these 3" }));
    await waitFor(() => expect(ipc.answerMeeting).toHaveBeenCalledTimes(3));
    expect(ipc.answerMeeting.mock.calls.map((c) => c[0])).toEqual([
      "evt-1@example.com",
      "evt-2@example.com",
      "evt-3@example.com",
    ]);
    // The two never shown are still owed, and now on screen.
    expect(await screen.findByRole("region", { name: "Meeting Meeting 4" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Meeting Meeting 5" })).toBeTruthy();
    expect(ipc.answerMeeting).toHaveBeenCalledTimes(3);
    // Nothing is folded now, so the button is Skip all again.
    expect(screen.getByRole("button", { name: "Skip all" })).toBeTruthy();
  });

  it("skips every meeting once the fold is open", async () => {
    wrap(panel({ owed: [1, 2, 3, 4, 5].map((n) => meeting(n)) }));
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more meetings" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip all" }));
    await waitFor(() => expect(ipc.answerMeeting).toHaveBeenCalledTimes(5));
  });

  it("stops Skip all at the first failure and keeps what went", async () => {
    ipc.answerMeeting.mockResolvedValueOnce({}).mockRejectedValueOnce("No luck.");
    wrap(panel({ owed: [meeting(1), meeting(2), meeting(3)] }));
    fireEvent.click(screen.getByRole("button", { name: "Skip all" }));
    expect(await screen.findByText("No luck.")).toBeTruthy();
    expect(ipc.answerMeeting).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "Meeting Meeting 2" })).toBeTruthy();
  });

  it("opens a guest's record through the card", async () => {
    const onOpenPerson = vi.fn();
    wrap(panel({ onOpenPerson }));
    fireEvent.click(screen.getByRole("button", { name: "Open Ann1 Able" }));
    await waitFor(() => expect(onOpenPerson).toHaveBeenCalled());
  });
});

describe("for a screen reader and the keyboard", () => {
  it("is a region named by its heading, with a status line that is there before anything is said", () => {
    wrap(panel({}));
    const region = screen.getByRole("region", { name: "Who did you meet?" });
    expect(region.getAttribute("data-help")).toBe("people-meet");
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
  });

  it("keeps the same status node when the last card goes, and fills it", async () => {
    wrap(panel({}));
    const before = screen.getByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("All answered."));
    expect(screen.getByRole("status")).toBe(before);
    // Focus is on the named region, not the page.
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Who did you meet?" }));
  });

  it("puts focus on a hidden note when Not now takes the panel away", () => {
    wrap(panel({}));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region", { name: "Who did you meet?" })).toBeNull();
    const note = screen.getByRole("status");
    expect(note.textContent).toBe("Hidden for now.");
    expect(document.activeElement).toBe(note);
  });
});

describe("Not now", () => {
  it("hides until tomorrow in the user's zone, and survives a remount", () => {
    const owed = [meeting(1)];
    const first = wrap(panel({ owed }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull();
    first.unmount();
    // The same day, a fresh mount (a tab switch, a restart): still hidden.
    wrap(panel({ owed }));
    expect(screen.queryByRole("region", { name: "Meeting Meeting 1" })).toBeNull();
    cleanup();
    // Tomorrow in that zone: back.
    vi.setSystemTime(new Date("2026-11-27T01:00:00Z"));
    wrap(panel({ owed }));
    expect(screen.getByRole("region", { name: "Meeting Meeting 1" })).toBeTruthy();
  });

  it("comes back at once when a new meeting becomes owed", () => {
    const owed = [meeting(1)];
    const { rerender } = wrap(panel({ owed }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region", { name: /^Meeting / })).toBeNull();
    rerender(<ThemeProvider>{panel({ owed: [meeting(2), ...owed] })}</ThemeProvider>);
    expect(screen.getByRole("region", { name: "Meeting Meeting 2" })).toBeTruthy();
  });

  it("keeps the strip's key and shape, so a Not now said before still holds", () => {
    localStorage.setItem(
      "pm.people.meetStrip",
      JSON.stringify({ on: "2026-11-26", keys: ["evt-1@example.com\n2026-11-26T08:00:00Z"] }),
    );
    const { container } = wrap(panel({}));
    expect(container.textContent).toBe("");
  });

  it("writes that key when pressed", () => {
    wrap(panel({}));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(JSON.parse(localStorage.getItem("pm.people.meetStrip") ?? "null")).toEqual({
      on: "2026-11-26",
      keys: ["evt-1@example.com\n2026-11-26T08:00:00Z"],
    });
  });
});

describe("Depth", () => {
  it("shows the replies, addresses, the count and Skip all at the standard depth", () => {
    wrap(panel({ owed: [meeting(1), meeting(2)] }));
    expect(screen.getAllByText("accepted").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ann1@example.com").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Skip all" })).toBeTruthy();
  });

  it("shows only the newest meeting, with no reply words, count or Skip all, and no address under a known guest, at minimal", async () => {
    localStorage.setItem("pm:theme:depth", "min");
    wrap(panel({ owed: [meeting(1), meeting(2), meeting(3)] }));
    expect(screen.getAllByRole("region", { name: /^Meeting / })).toHaveLength(1);
    expect(screen.queryByText("accepted", { ignore: "[hidden]" })).toBeNull();
    expect(screen.queryByText("ann1@example.com")).toBeNull();
    expect(screen.queryByText("3 meetings")).toBeNull();
    expect(screen.queryByRole("button", { name: "Skip all" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
    // The ticks are the same at every depth, and the next meeting follows an answer.
    expect(tick("Ann1 Able was there")).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    });
    expect(await screen.findByRole("region", { name: "Meeting Meeting 2" })).toBeTruthy();
  });

  it("still names a guest PM doesn't know by name and address at minimal, as there is nothing else to tell them by", () => {
    localStorage.setItem("pm:theme:depth", "min");
    wrap(
      panel({
        owed: [
          meeting(1, {
            known: [],
            unknown: [
              { email: "dee@example.com", name: "Dee Dunn", reply: "yes", trashed_id: null },
            ],
          }),
        ],
      }),
    );
    expect(screen.getByText("Dee Dunn (dee@example.com)")).toBeTruthy();
    expect(screen.queryByText("accepted", { ignore: "[hidden]" })).toBeNull();
  });
});
