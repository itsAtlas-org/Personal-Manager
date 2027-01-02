// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The popover's focus contract, and the fact that it is deliberately NOT a modal.
//
// It declared `role="dialog"` and then never moved focus into itself. Event chips are activatable
// from the keyboard, and this panel renders LAST in the calendar's DOM, so opening it with Enter
// left focus on the chip and reaching the panel's own Close / "Join the call" buttons meant tabbing
// forward through every remaining event in the grid. Closing then dropped focus on <body>.
//
// The other half is a guard against a future "fix": adding `aria-modal` or a focus trap here would
// be wrong. There is no scrim, the calendar behind stays live, and clicking a different event is how
// you move between them — Tab must be able to leave.

import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccessAsk, Calendar, CalendarEvent, WriteOutcome } from "../../../lib/types";

const eventFlags = vi.fn();
const openUrl = vi.fn();
const eventGuests = vi.fn();
const getPerson = vi.fn();
const owedMeetings = vi.fn();
const answerMeeting = vi.fn();

vi.mock("../../../lib/ipc", () => ({
  eventFlags: (...a: unknown[]) => eventFlags(...a),
  openUrl: (...a: unknown[]) => openUrl(...a),
  eventGuests: (...a: unknown[]) => eventGuests(...a),
  getPerson: (...a: unknown[]) => getPerson(...a),
  owedMeetings: (...a: unknown[]) => owedMeetings(...a),
  answerMeeting: (...a: unknown[]) => answerMeeting(...a),
  searchPeople: async () => [],
  // The Project line, which has its own tests (EventProject.test.tsx): here PM never answers, so it
  // shows what the pop-up was given.
  eventProject: () => new Promise(() => {}),
  setEventProject: () => new Promise(() => {}),
  onEventProjectsChanged: async () => () => {},
  // Who is on it in PM (PeopleOnEvent.test.tsx): no answer, so nothing shows.
  eventKept: () => new Promise(() => {}),
  onEventKeptChanged: async () => () => {},
  onPeopleChanged: async () => () => {},
}));

// The description is untrusted provider text and renders through the real sanitising boundary in the
// app; here the Markdown view is stubbed (its own suites drive it), so a test can see which view drew
// a description and hand the pop-up the links Markdown would make. The rest of the module is real:
// the codec's link rule asks its `safeUrl`.
const plainMarkdown = ({ children }: { children: string }) => <div>{children}</div>;
const markdownView = vi.fn(plainMarkdown);
vi.mock("../../../lib/markdown", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Markdown: (props: { children: string }) => markdownView(props),
}));

let depth = "standard";
vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth,
    autoLocation: "",
    teachVisible: true,
    mapVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import { JOIN_FAILED, OPEN_FAILED } from "../../../lib/calendarEdit/editReasons";
import {
  CalendarEventPopover,
  type PopoverAsk,
  type PopoverEditing,
  type PopoverRsvp,
} from "./CalendarEventPopover";

function calendarEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "e1",
    calendar_id: "c1",
    summary: "Design review",
    description: null,
    location: null,
    start: "2026-08-03T10:00:00",
    end: "2026-08-03T11:00:00",
    all_day: false,
    html_link: null,
    uid: null,
    ...over,
  };
}

/** jsdom has no layout, so a chip's rect is supplied directly — which is exactly how the real
 *  calendar drives this panel (a `DOMRect` handed up by whichever chip was activated). */
function rect(top: number): DOMRect {
  return {
    x: 10,
    y: top,
    left: 10,
    top,
    right: 200,
    bottom: top + 24,
    width: 190,
    height: 24,
    toJSON: () => ({}),
  } as DOMRect;
}

/** An event chip: focusable, and the thing focus has to come back to. */
function chip(label: string): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.textContent = label;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  eventFlags.mockResolvedValue([]);
  openUrl.mockResolvedValue(undefined);
  eventGuests.mockResolvedValue({ known: [], unknown: [], you_listed: false });
  getPerson.mockResolvedValue(null);
  owedMeetings.mockResolvedValue([]);
  answerMeeting.mockResolvedValue({ interaction: 1, created: 0, restored: 0 });
  markdownView.mockImplementation(plainMarkdown);
});

/** One of `provider`'s calendars, for the description's view. */
function calendarOf(provider: string): Calendar {
  return {
    id: "c1",
    source_id: `${provider}:me@example.com`,
    provider,
    remote_id: "me@example.com",
    name: "Me",
    color: null,
    selected: true,
    is_primary: true,
    quiet: false,
  } as Calendar;
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("CalendarEventPopover", () => {
  it("moves focus into the panel when it opens", () => {
    const opener = chip("Design review");
    opener.focus();

    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    const panel = getByRole("dialog");
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("hands focus back to the chip on Escape", () => {
    const opener = chip("Design review");
    opener.focus();
    const onClose = vi.fn();

    render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it("hands focus back to the chip on Close", () => {
    const opener = chip("Design review");
    opener.focus();
    const onClose = vi.fn();

    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={onClose}
      />,
    );

    fireEvent.click(getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  // CalendarView's Ctrl+Z closes the panel when it brings an event back (#884, F5): focus comes back
  // to the chip from the panel, but someone already back in the grid is left where they are.
  it("hands focus back when closed from outside, only if it was in the panel", () => {
    const opener = chip("Design review");
    opener.focus();
    const onClose = vi.fn();
    const closeRef = { current: null as (() => void) | null };
    const props = {
      event: calendarEvent(),
      anchor: rect(100),
      calendar: null,
      color: "#000",
      onClose,
      closeRef,
    };

    const view = render(<CalendarEventPopover {...props} />);
    expect(view.getByRole("dialog").contains(document.activeElement)).toBe(true);
    closeRef.current!();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    view.unmount();
    expect(closeRef.current).toBeNull();

    render(<CalendarEventPopover {...props} />);
    const elsewhere = chip("Standup");
    elsewhere.focus();
    closeRef.current!();
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("re-points at the NEW chip when the panel is re-used without closing", () => {
    // The keyboard path: activating another chip with Enter swaps `event`/`anchor` on the mounted
    // instance rather than unmounting it (the mouse path closes first, via the outside-mousedown
    // dismissal). A capture-on-mount opener would hand focus back to the FIRST chip of the session.
    const first = chip("Design review");
    const second = chip("Standup");
    first.focus();

    const { rerender, getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    second.focus();
    rerender(
      <CalendarEventPopover
        event={calendarEvent({ id: "e2", summary: "Standup" })}
        anchor={rect(300)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    // Re-pointed, the panel takes focus again, as it did when it opened.
    expect(getByRole("dialog").contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(second);
  });

  it("is a NON-modal dialog: no aria-modal", () => {
    // A guard, not a description. Turning this into a modal would put a trap on a panel that sits
    // over a live calendar, and a scrim over the grid you click to move between events.
    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    expect(getByRole("dialog").getAttribute("aria-modal")).toBeNull();
  });

  it("does not restore focus on an outside click", () => {
    // The outside click has ALREADY moved focus to whatever was clicked; restoring would yank it
    // straight back off the thing the user just aimed at.
    const opener = chip("Design review");
    opener.focus();
    const elsewhere = chip("Somewhere else");

    render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    elsewhere.focus();
    fireEvent.mouseDown(elsewhere);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("still names itself when the event has no title", () => {
    // Nothing pins the "summary is never blank" rule at the type — it is three separate producer-side
    // guarantees (Google's parse, the milestone suffix, the pinboard fallback), one of them in Rust.
    // A dialog announced with no name is a WCAG failure, so the naming lives at the consumer.
    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent({ summary: "   " })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    const panel = getByRole("dialog");
    expect(panel.getAttribute("aria-label")).toBe("(no title)");
    // The visible heading says the same thing, rather than rendering as an empty line.
    expect(panel.querySelector("h2")?.textContent).toBe("(no title)");
  });

  it("names itself from the summary when there is one", () => {
    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );

    expect(getByRole("dialog").getAttribute("aria-label")).toBe("Design review");
  });

  // #884 C7: an iCal series says how it repeats; a row still holding a raw rule from before says
  // only "Repeats", as does one with no summary. A Google occurrence holds no rule: its words come
  // from Google through `describeSeries` (C9b-2, below), and without it it reads "Repeats" too.
  it.each([
    ["Weekly on Monday", "Weekly on Monday"],
    ["FREQ=WEEKLY;BYDAY=MO", "Repeats"],
    [null, "Repeats"],
  ])("shows the repeat line for a summary of %s", (summary, expected) => {
    const { getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent({ recurring: true, recurrence_summary: summary })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    const text = getByRole("dialog").textContent ?? "";
    expect(text).toContain(expected);
    expect(text).not.toContain("FREQ=");
  });

  describe("how a Google occurrence repeats (C9b-2)", () => {
    const occurrence = (id = "e1") =>
      calendarEvent({ id, recurring: true, series_id: "abc", summary: "Gym" });

    /** A `describeSeries` whose answers the test gives, one per call, in order. */
    function deferred() {
      const answers: Array<{ resolve: (w: string | null) => void; reject: (e: Error) => void }> =
        [];
      const ask = vi.fn<(id: string) => Promise<string | null>>(
        () =>
          new Promise<string | null>((resolve, reject) => {
            answers.push({ resolve, reject });
          }),
      );
      return { ask, answers };
    }

    function popover(
      event: CalendarEvent,
      anchor: DOMRect,
      ask?: (id: string) => Promise<string | null>,
    ) {
      return (
        <CalendarEventPopover
          event={event}
          anchor={anchor}
          calendar={null}
          color="#000"
          onClose={() => {}}
          describeSeries={ask}
        />
      );
    }

    it('a Google occurrence reads "Repeats", then how it repeats', async () => {
      const { ask, answers } = deferred();
      const view = render(popover(occurrence(), rect(100), ask));
      expect(view.getByText("Repeats")).toBeTruthy();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask).toHaveBeenCalledWith("e1");
      await act(async () => answers[0].resolve("Weekly on Monday"));
      expect(view.getByText("Weekly on Monday")).toBeTruthy();
      expect(view.queryByText("Repeats")).toBeNull();
    });

    it('a failed or empty answer keeps "Repeats"', async () => {
      for (const answer of [new Error("offline"), null, "  "]) {
        const { ask, answers } = deferred();
        const view = render(popover(occurrence(), rect(100), ask));
        await act(async () =>
          answer instanceof Error ? answers[0].reject(answer) : answers[0].resolve(answer),
        );
        expect(view.getByText("Repeats")).toBeTruthy();
        view.unmount();
      }
    });

    it("a row with its own words, or a one-off, never asks", () => {
      const { ask } = deferred();
      const feed = calendarEvent({ recurring: true, recurrence_summary: "Weekly on Monday" });
      const view = render(popover(feed, rect(100), ask));
      expect(view.getByText("Weekly on Monday")).toBeTruthy();
      view.unmount();
      const once = render(popover(calendarEvent({ series_id: null }), rect(100), ask));
      expect(once.queryByText("Repeats")).toBeNull();
      expect(ask).not.toHaveBeenCalled();
    });

    it("re-pointed at another event, the old words never show", async () => {
      const { ask, answers } = deferred();
      const view = render(popover(occurrence("e1"), rect(100), ask));
      await act(async () => answers[0].resolve("Weekly on Monday"));
      expect(view.getByText("Weekly on Monday")).toBeTruthy();
      // The keyboard path re-points the mounted panel: the next event reads "Repeats" at once.
      view.rerender(popover(occurrence("e2"), rect(300), ask));
      expect(view.queryByText("Weekly on Monday")).toBeNull();
      expect(view.getByText("Repeats")).toBeTruthy();
      // And an answer for an event no longer shown is dropped, even one that comes after the shown
      // event's own (that one kept by the backend, the older one still out at Google).
      view.rerender(popover(occurrence("e3"), rect(500), ask));
      await act(async () => answers[2].resolve("Daily"));
      expect(view.getByText("Daily")).toBeTruthy();
      await act(async () => answers[1].resolve("Weekly on Tuesday"));
      expect(view.queryByText("Weekly on Tuesday")).toBeNull();
      expect(view.getByText("Daily")).toBeTruthy();
    });

    it("the words arriving never move focus", async () => {
      // jsdom has no layout: the panel is taller once the words are in, and opens flipped above a
      // chip near the bottom, so the words move it.
      const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent?.includes("Weekly on Monday") ? 300 : 200;
        },
      });
      try {
        const { ask, answers } = deferred();
        const view = render(popover(occurrence(), rect(window.innerHeight - 60), ask));
        const panel = view.getByRole("dialog");
        const before = panel.style.top;
        const elsewhere = chip("Standup");
        elsewhere.focus();
        await act(async () => answers[0].resolve("Weekly on Monday"));
        expect(panel.style.top).not.toBe(before);
        expect(document.activeElement).toBe(elsewhere);
      } finally {
        if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
      }
    });

    it("re-pointed at another event, the old flags go even when its read fails", async () => {
      eventFlags.mockResolvedValueOnce([{ id: 1, type: "prep-needed" }]);
      const view = render(popover(calendarEvent({ uid: "u1" }), rect(100)));
      await act(async () => {});
      expect(view.getByText("prep needed")).toBeTruthy();
      eventFlags.mockRejectedValueOnce(new Error("locked"));
      view.rerender(popover(calendarEvent({ id: "e2", uid: "u2" }), rect(300)));
      await act(async () => {});
      expect(view.queryByText("prep needed")).toBeNull();
    });
  });

  it("draws no strip of actions when there are none", () => {
    const strip = (view: ReturnType<typeof render>) =>
      view.container.querySelector('[data-part="event-actions"]');
    const popover = (event: CalendarEvent) => (
      <CalendarEventPopover
        event={event}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />
    );
    const view = render(popover(calendarEvent({ html_link: null })));
    expect(strip(view)).toBeNull();
    view.rerender(popover(calendarEvent({ html_link: "https://example.org/e" })));
    expect(strip(view)).not.toBeNull();
  });

  it("may take all of a short window's height but a margin", () => {
    const view = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    const classes = view.getByRole("dialog").className.split(" ");
    expect(classes).toContain("max-h-[75vh]");
    expect(classes).toContain("[@media(max-height:700px)]:max-h-[calc(100vh-16px)]");
  });

  // #884: CalendarView passes `editing`; FocusUpcoming doesn't, and must stay as it was.
  it("offers no editing at all without the editing prop", () => {
    const { queryByRole, getByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    expect(queryByRole("button", { name: "Edit" })).toBeNull();
    expect(queryByRole("button", { name: "Delete" })).toBeNull();
    expect(getByRole("dialog").textContent).not.toContain("PM can");
  });

  it("offers Edit and Delete when the event can change, and says why when it can't", () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const { getByRole, rerender, queryByRole, getByText } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        editing={{
          canEdit: true,
          canDelete: true,
          canDuplicate: false,
          reason: null,
          onEdit,
          onDelete,
          onDuplicate: () => {},
        }}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledOnce();
    fireEvent.click(getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledOnce();

    // A locked copy: its busy/free can change, but it can't be deleted, and the line says why.
    rerender(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        editing={{
          canEdit: true,
          canDelete: false,
          canDuplicate: false,
          reason: "Google has locked this event's title, time, place and description.",
          onEdit,
          onDelete,
          onDuplicate: () => {},
        }}
      />,
    );
    expect(getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(queryByRole("button", { name: "Delete" })).toBeNull();

    rerender(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        editing={{
          canEdit: false,
          canDelete: false,
          canDuplicate: false,
          reason: "Someone else organises this event.",
          onEdit,
          onDelete,
          onDuplicate: () => {},
        }}
      />,
    );
    expect(queryByRole("button", { name: "Edit" })).toBeNull();
    expect(queryByRole("button", { name: "Delete" })).toBeNull();
    expect(getByText("Someone else organises this event.")).toBeTruthy();
  });

  // C14 §10.4: the same button and the same call, by another name where it's someone else's event.
  it("an invitation's button says Remove", () => {
    const onDelete = vi.fn();
    const { getByRole, queryByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        editing={{
          canEdit: true,
          canDelete: true,
          removes: true,
          canDuplicate: false,
          reason: null,
          onEdit: () => {},
          onDelete,
          onDuplicate: () => {},
        }}
      />,
    );
    expect(queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(getByRole("button", { name: "Remove" }));
    expect(onDelete).toHaveBeenCalledOnce();
  });

  // C18c: Duplicate sits before Edit, taking the push to the right from whichever came first.
  it("Duplicate shows only when offered and calls onDuplicate", () => {
    const onDuplicate = vi.fn();
    const editing = (canDuplicate: boolean, canEdit: boolean): PopoverEditing => ({
      canEdit,
      canDelete: true,
      canDuplicate,
      reason: null,
      onEdit: () => {},
      onDelete: () => {},
      onDuplicate,
    });
    const shown = (edit: PopoverEditing) => (
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        editing={edit}
      />
    );
    const { getByRole, queryByRole, rerender } = render(shown(editing(false, true)));
    expect(queryByRole("button", { name: "Duplicate" })).toBeNull();
    expect(getByRole("button", { name: "Edit" }).className).toContain("ml-auto");
    rerender(shown(editing(true, true)));
    const duplicate = getByRole("button", { name: "Duplicate" });
    expect(duplicate.className).toContain("ml-auto");
    expect(getByRole("button", { name: "Edit" }).className).not.toContain("ml-auto");
    // Before Edit and Delete, in the row's order.
    const names = Array.from(getByRole("dialog").querySelectorAll("button")).map(
      (b) => b.textContent,
    );
    expect(names.indexOf("Duplicate")).toBeLessThan(names.indexOf("Edit"));
    fireEvent.click(duplicate);
    expect(onDuplicate).toHaveBeenCalledOnce();
    // Nothing to edit: Delete follows Duplicate, which still pushes right.
    rerender(shown(editing(true, false)));
    expect(getByRole("button", { name: "Delete" }).className).not.toContain("ml-auto");
    // Still a non-modal dialog, as the event's details are.
    expect(getByRole("dialog").getAttribute("aria-modal")).toBeNull();
  });

  // A description is shown line by line: the wrapper's class is what index.css gives `pre-line`
  // (GFM alone would fold single line breaks into spaces).
  it("shows a description inside the wrapper that keeps its lines", () => {
    const { getByText } = render(
      <CalendarEventPopover
        event={calendarEvent({ description: "Agenda\n1. intro\n2. demo" })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    const text = getByText(
      (_, el) =>
        el?.textContent === "Agenda\n1. intro\n2. demo" && el.tagName === "DIV" && !el.className,
    );
    expect(text.closest(".pm-event-desc")).not.toBeNull();
  });

  describe("a description's formatting (C19b)", () => {
    /** The pop-up showing `description` on one of `provider`'s calendars. */
    function shown(
      description: string,
      provider: string | null,
      over: Partial<CalendarEvent> = {},
    ) {
      const view = render(
        <CalendarEventPopover
          event={calendarEvent({ description, ...over })}
          anchor={rect(100)}
          calendar={provider === null ? null : calendarOf(provider)}
          color="#000"
          onClose={() => {}}
        />,
      );
      const box = view.container.ownerDocument.querySelector(".pm-event-desc") as HTMLElement;
      return { ...view, box, rich: box.querySelector(".pm-rich") };
    }

    it("a_google_description_shows_its_formatting", () => {
      // Before C19b, Markdown dropped the tags and this was an empty box.
      const { rich } = shown("<ul><li>One</li><li><b>Two</b></li></ul>", "google");
      expect(rich).not.toBeNull();
      expect([...rich!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["One", "Two"]);
      expect(rich!.querySelector("li > b")?.textContent).toBe("Two");
      expect(markdownView).not.toHaveBeenCalled();
    });

    it("a reference alone is formatting Google wrote", () => {
      const { rich } = shown("Tom &amp; Jerry", "google");
      expect(rich?.textContent).toBe("Tom & Jerry");
    });

    // Outlook's, a feed's, and Google's own plain text keep the Markdown path, whose address links
    // are what they always were (DECISIONS 10-10).
    it.each([
      ["an_outlook_description_keeps_its_address_links", "See <https://zoom.us/j/1>", "microsoft"],
      ["a feed's formatting", "<b>Agenda</b>", "ics"],
      ["a calendar PM can't name", "<b>Agenda</b>", null],
      ["a_plain_google_description_renders_as_before", "Agenda\n1. intro\n**not bold**", "google"],
      ["Teams' address in angle brackets", "Click here to join<https://example.com/j/1>", "google"],
      ["a guest's address in angle brackets", "Ann <ann@example.com>", "google"],
      ["an Outlook element only", "<o:p>Room 4</o:p>", "google"],
    ])("%s draws through Markdown", (_name, description, provider) => {
      const { rich } = shown(description, provider);
      expect(rich).toBeNull();
      expect(markdownView).toHaveBeenCalledWith({ children: description, plainLines: true });
    });

    // C19 review 1: Markdown drops a block of HTML it doesn't know, words and all, where Google
    // shows the words.
    it.each([
      ["<center>Hello</center>", ["Hello"]],
      ["<html><body>Hello there</body></html>", ["Hello there"]],
      ['<font color="red">\nHello\n</font>\nafter', ["Hello", "after"]],
      // Review round 4: no element, but a line Markdown reads as one and drops.
      ["<Option 2> Thursday 3pm\nOption 3 Friday", ["<Option 2> Thursday 3pm", "Option 3 Friday"]],
      ["<Form A, B> please sign\nby Friday", ["<Form A, B> please sign", "by Friday"]],
    ])("a google description of other elements shows its words: %j", (description, words) => {
      const { rich } = shown(description, "google");
      for (const word of words) expect(rich?.textContent).toContain(word);
      expect(markdownView).not.toHaveBeenCalled();
    });

    it("a bare address inside bold is a link", () => {
      const { rich } = shown("<b>Join at https://example.com/j/1</b>", "google");
      const link = rich?.querySelector("b > a");
      expect(link?.getAttribute("href")).toBe("https://example.com/j/1");
      expect(link?.getAttribute("target")).toBe("_blank");
    });

    it("says where the rest of a cut description is", () => {
      const rest = (provider: string | null, cut: boolean) => {
        const { box, unmount } = shown("Long", provider, { description_cut: cut });
        const said = box.textContent;
        unmount();
        return said;
      };
      expect(rest("google", true)).toBe("LongThe rest is in Google Calendar.");
      expect(rest("microsoft", true)).toBe("LongThe rest is in Outlook.");
      expect(rest("ics", true)).toBe("LongThe rest is in the calendar it comes from.");
      expect(rest("google", false)).toBe("Long");
    });

    it("a mail link opens the mail app, and says so with the address when it can't", async () => {
      openUrl.mockRejectedValue("PM couldn't open your mail app.");
      const { rich, getByRole } = shown(
        '<a href="mailto:ann@example.com?subject=Hi">Email us</a>',
        "google",
      );
      expect(getByRole("status").textContent).toBe("");
      await act(async () => {
        expect(fireEvent.click(rich!.querySelector("a")!)).toBe(false);
      });
      // The whole link goes; the backend keeps the address alone.
      expect(openUrl).toHaveBeenCalledExactlyOnceWith("mailto:ann@example.com?subject=Hi");
      expect(getByRole("status").textContent).toBe(
        "PM couldn't open your mail app. The address is ann@example.com.",
      );
      // A try that works takes the line away.
      openUrl.mockResolvedValue(undefined);
      await act(async () => {
        fireEvent.click(rich!.querySelector("a")!);
      });
      expect(getByRole("status").textContent).toBe("");
    });

    it("a mail link the backend refuses says the backend's words", async () => {
      openUrl.mockRejectedValue("That doesn't look like an email address.");
      const { rich, getByRole } = shown('<a href="mailto:a%0Ab@example.com">x</a>', "google");
      await act(async () => {
        fireEvent.click(rich!.querySelector("a")!);
      });
      expect(getByRole("status").textContent).toBe("That doesn't look like an email address.");
    });

    it("a line about one event's mail link never shows on the next", async () => {
      openUrl.mockRejectedValue("PM couldn't open your mail app.");
      const props = {
        anchor: rect(100),
        calendar: calendarOf("google"),
        color: "#000",
        onClose: () => {},
      };
      const description = '<a href="mailto:ann@example.com">Email us</a>';
      const { container, getByRole, rerender } = render(
        <CalendarEventPopover event={calendarEvent({ id: "e1", description })} {...props} />,
      );
      await act(async () => {
        fireEvent.click(container.ownerDocument.querySelector(".pm-rich a")!);
      });
      expect(getByRole("status").textContent).not.toBe("");
      // The keyboard path re-points the mounted panel at another chip.
      rerender(
        <CalendarEventPopover event={calendarEvent({ id: "e2", description })} {...props} />,
      );
      expect(getByRole("status").textContent).toBe("");
    });

    it("Markdown's mail links open the same way, and no link loads inside PM's window", async () => {
      markdownView.mockImplementation(() => (
        <div>
          <a href="mailto:ann@example.com">Ann</a>
          <a href="/somewhere">relative</a>
          <a href="">emptied</a>
          <a href="https://example.com" target="_blank" rel="noreferrer">
            web
          </a>
        </div>
      ));
      const { box } = shown("Mail Ann <ann@example.com>", "microsoft");
      const link = (words: string) =>
        [...box.querySelectorAll("a")].find((a) => a.textContent === words)!;
      await act(async () => {
        expect(fireEvent.click(link("Ann"))).toBe(false);
      });
      expect(openUrl).toHaveBeenCalledExactlyOnceWith("mailto:ann@example.com");
      expect(fireEvent.click(link("relative"))).toBe(false);
      expect(fireEvent.click(link("emptied"))).toBe(false);
      // A web link is useExternalLinks' to open, so the pop-up leaves its default alone.
      expect(fireEvent.click(link("web"))).toBe(true);
      expect(openUrl).toHaveBeenCalledTimes(1);
    });

    // C19 review 1: a middle-click sends `auxclick`, never `click`, and its default loads the link
    // in PM's own window (WebKitGTK showed an error page in place of the app for a mail link).
    it("a middle-click never loads a link inside PM's window", () => {
      const middle = (target: Element) =>
        target.dispatchEvent(
          new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
        );
      markdownView.mockImplementation(() => (
        <div>
          <a href="mailto:ann@example.com">Ann</a>
          <a href="/somewhere">relative</a>
          <a href="">emptied</a>
          <a href="https://example.com" target="_blank" rel="noreferrer">
            web
          </a>
        </div>
      ));
      const { box, unmount } = shown("Mail Ann <ann@example.com>", "microsoft");
      const link = (words: string) =>
        [...box.querySelectorAll("a")].find((a) => a.textContent === words)!;
      for (const words of ["Ann", "relative", "emptied"]) {
        expect(middle(link(words)), words).toBe(false);
      }
      expect(openUrl).not.toHaveBeenCalled();
      unmount();
      // The formatted view's mail link, and an address written in its words.
      const { rich } = shown(
        '<b><a href="mailto:ann@example.com">Email us</a> or bob@example.com</b>',
        "google",
      );
      const mails = rich!.querySelectorAll('a[href^="mailto:"]');
      expect(mails.length).toBe(2);
      for (const mail of mails) expect(middle(mail)).toBe(false);
      expect(openUrl).not.toHaveBeenCalled();
    });

    // Review round 2: no webview opens it by itself and `useExternalLinks` hears the first button
    // only, so without this a middle-click does nothing, where Google Calendar's page opens a tab.
    // The formatted view sits inside the details: two guards hear it, and it opens once.
    it("a middle-click opens a web link in the browser, once", () => {
      const press = (target: Element, button: number) =>
        target.dispatchEvent(
          new MouseEvent("auxclick", { bubbles: true, cancelable: true, button }),
        );
      const web = "https://example.com/a";
      markdownView.mockImplementation(() => (
        <a href={web} target="_blank" rel="noreferrer">
          web
        </a>
      ));
      const markdown = shown("See it", "microsoft");
      const inMarkdown = markdown.box.querySelector("a")!;
      expect(press(inMarkdown, 1)).toBe(false);
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(web);
      // Not the other buttons: a right-click's own menu is its default.
      expect(press(inMarkdown, 2)).toBe(true);
      expect(openUrl).toHaveBeenCalledTimes(1);
      markdown.unmount();
      openUrl.mockClear();
      const { rich } = shown(`<b><a href="${web}">site</a></b>`, "google");
      expect(press(rich!.querySelector("a")!, 1)).toBe(false);
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(web);
    });

    it("a middle-click whose browser didn't open is no unhandled failure", async () => {
      openUrl.mockRejectedValue("PM couldn't open that.");
      const { rich } = shown('<a href="https://example.com/a">site</a><b>x</b>', "google");
      await act(async () => {
        rich!
          .querySelector("a")!
          .dispatchEvent(
            new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
          );
      });
      expect(openUrl).toHaveBeenCalledTimes(1);
    });
  });

  // The call and the event in Google open in the default browser; each link can be copied instead,
  // for another browser.
  it("offers the call's link and the event's link to copy, beside the buttons that open them", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      const call = "https://meet.google.com/abc-defg-hij";
      const page = "https://www.google.com/calendar/event?eid=ZTE";
      const { getByRole } = render(
        <CalendarEventPopover
          event={calendarEvent({ conference_url: call, html_link: page })}
          anchor={rect(100)}
          calendar={null}
          color="#000"
          onClose={() => {}}
        />,
      );
      // Each says what it copies, so the two can be told apart by name alone.
      await act(async () => {
        fireEvent.click(getByRole("button", { name: "Copy link to the call" }));
      });
      expect(writeText).toHaveBeenLastCalledWith(call);
      await act(async () => {
        fireEvent.click(getByRole("button", { name: "Copy link to this event" }));
      });
      expect(writeText).toHaveBeenLastCalledWith(page);
    } finally {
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    }
  });

  // Review round 1 of PR 1: Join the call that didn't open says so, pointing to Copy link, and only
  // for the event it was pressed on.
  it("Join the call that didn't open says so", async () => {
    openUrl.mockRejectedValueOnce("Couldn't open the link (NotFound).");
    const call = "https://meet.google.com/abc-defg-hij";
    const popover = (id: string) => (
      <CalendarEventPopover
        event={calendarEvent({ id, conference_url: call })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />
    );
    const { getByRole, findByText, queryByText, rerender } = render(popover("e1"));
    expect(queryByText(JOIN_FAILED)).toBeNull();
    fireEvent.click(getByRole("button", { name: "Join the call →" }));
    expect(openUrl).toHaveBeenCalledWith(call);
    expect((await findByText(JOIN_FAILED)).getAttribute("role")).toBe("status");
    rerender(popover("e2"));
    expect(queryByText(JOIN_FAILED)).toBeNull();
  });

  // Review round 1 of PR 1: "Open in Google Calendar" that didn't open says so too, as Join does.
  it("Open in Google Calendar that didn't open says so", async () => {
    openUrl.mockRejectedValueOnce("Couldn't open the link (NotFound).");
    const page = "https://www.google.com/calendar/event?eid=abc";
    const popover = (id: string) => (
      <CalendarEventPopover
        event={calendarEvent({ id, html_link: page })}
        anchor={rect(100)}
        calendar={calendarOf("google")}
        color="#000"
        onClose={() => {}}
      />
    );
    const { getByRole, findByText, queryByText, rerender } = render(popover("e1"));
    // Its status line is there before anything fails, empty.
    expect(getByRole("status").textContent).toBe("");
    fireEvent.click(getByRole("button", { name: "Open in Google Calendar" }));
    expect(openUrl).toHaveBeenCalledWith(page);
    expect((await findByText(OPEN_FAILED)).getAttribute("role")).toBe("status");
    rerender(popover("e2"));
    expect(queryByText(OPEN_FAILED)).toBeNull();
  });

  it("offers no link to copy when the event has none", () => {
    const { queryByRole } = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    expect(queryByRole("button", { name: /^Copy link/ })).toBeNull();
  });

  // The colour an event was given in Google is named, not only shown: the fill's hue alone doesn't
  // carry it for everyone.
  it("names the colour an event was given in Google, and says nothing for one without", () => {
    const { getByText, queryByText, rerender } = render(
      <CalendarEventPopover
        event={calendarEvent({ color_id: "1" })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    expect(getByText("Colour")).toBeTruthy();
    expect(getByText("Lavender")).toBeTruthy();
    rerender(
      <CalendarEventPopover
        event={calendarEvent({ color_id: null })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    expect(queryByText("Colour")).toBeNull();
  });

  // #1493: only at the Everything level, where a phone number is worth its room.
  it("says how to join by phone at the Everything level", () => {
    const card = (
      <CalendarEventPopover
        event={calendarEvent({
          conference_url: "https://meet.google.com/abc-defg-hij",
          dial_in: {
            number: "+44 20 7946 0000",
            codes: [{ kind: "pin", value: "987654321" }],
            more: "https://tel.meet/abc-defg-hij",
          },
        })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />
    );
    const usual = render(card);
    expect(usual.queryByText("+44 20 7946 0000")).toBeNull();
    usual.unmount();
    depth = "power";
    try {
      const all = render(card);
      expect(all.getByText("+44 20 7946 0000")).toBeTruthy();
      expect(all.getByText("PIN").parentElement?.textContent).toBe("PIN 987654321");
      expect(all.getByRole("button", { name: "Numbers for other countries →" })).toBeTruthy();
    } finally {
      depth = "standard";
    }
  });

  it("names a label where the colour is named, before the event's own colour (#1493)", () => {
    const card = (name: string | null) => (
      <CalendarEventPopover
        event={calendarEvent({
          color_id: "1",
          event_label_id: "l1",
          label: { name, color: "#112233" },
        })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />
    );
    const { getByText, queryByText, rerender } = render(card("Planting"));
    expect(getByText("Label")).toBeTruthy();
    expect(getByText("Planting")).toBeTruthy();
    expect(queryByText("Lavender")).toBeNull();
    rerender(card(null));
    expect(getByText("Colour")).toBeTruthy();
    expect(getByText("A colour without a name")).toBeTruthy();
  });

  // #884 C14b: "Going?" at the foot of the card, one per copy the user can reply from.
  describe("the reply strip", () => {
    const SAVED: WriteOutcome = { outcome: "saved", warnings: [], left_behind: [] };
    const copy = (over: Partial<PopoverRsvp> = {}): PopoverRsvp => ({
      key: "e1",
      current: "awaiting",
      repeating: false,
      forWhom: null,
      replyAs: null,
      onReply: vi.fn(() => Promise.resolve(SAVED)),
      ...over,
    });
    const editing = (rsvp?: PopoverRsvp[]): PopoverEditing => ({
      canEdit: false,
      canDelete: false,
      canDuplicate: false,
      reason: null,
      onEdit: () => {},
      onDelete: () => {},
      onDuplicate: () => {},
      rsvp,
    });
    function popover(edit?: PopoverEditing, event = calendarEvent(), onClose = () => {}) {
      return (
        <CalendarEventPopover
          event={event}
          anchor={rect(100)}
          calendar={null}
          color="#000"
          onClose={onClose}
          editing={edit}
        />
      );
    }
    const me = (response: string) => ({
      name: null,
      email: "me@x.org",
      response,
      optional: false,
      organizer: false,
      self: true,
    });

    it("no strip without editing or without copies to reply from", () => {
      for (const edit of [undefined, editing(), editing([])]) {
        const view = render(popover(edit));
        expect(view.queryByText(/^Going\?/)).toBeNull();
        expect(view.queryByRole("button", { name: "Yes" })).toBeNull();
        // Not even an empty section: the header and the body only, this event having no actions.
        expect(view.getByRole("dialog").children).toHaveLength(2);
        view.unmount();
      }
      const view = render(popover(editing([copy()])));
      expect(view.getByRole("dialog").children).toHaveLength(3);
    });

    it("one copy: Going? with no name; two: each names its calendar", () => {
      const view = render(popover(editing([copy()])));
      expect(view.getByRole("group", { name: "Going?" })).toBeTruthy();
      view.rerender(
        popover(editing([copy({ forWhom: "Work" }), copy({ key: "e2", forWhom: "Personal" })])),
      );
      expect(view.getByRole("group", { name: "Going? Replying for Work." })).toBeTruthy();
      expect(view.getByRole("group", { name: "Going? Replying for Personal." })).toBeTruthy();
      // Still a NON-modal dialog with the strip in it.
      expect(view.getByRole("dialog").getAttribute("aria-modal")).toBeNull();
    });

    it("tags the account a reply goes out as, as part of the label", () => {
      const view = render(popover(editing([copy({ replyAs: "me@work.org" })])));
      expect(view.getByRole("group", { name: "Going? Replying as me@work.org." })).toBeTruthy();
      // And on screen, as a tag beside "Going?".
      expect(view.getByText("me@work.org")).toBeTruthy();
      view.rerender(popover(editing([copy({ forWhom: "Work", replyAs: "me@work.org" })])));
      expect(
        view.getByRole("group", { name: "Going? Replying for Work. Replying as me@work.org." }),
      ).toBeTruthy();
    });

    it("a reply calls that copy's onReply with the scope", async () => {
      const first = copy({ forWhom: "Work" });
      const second = copy({ key: "e2", forWhom: "Personal", repeating: true });
      const view = render(popover(editing([first, second])));
      const strip = view.getByRole("group", { name: "Going? Replying for Personal." });
      fireEvent.click(within(strip).getByRole("button", { name: "No" }));
      await act(async () => fireEvent.click(view.getByRole("button", { name: "All events" })));
      expect(second.onReply).toHaveBeenCalledWith("no", "all");
      expect(first.onReply).not.toHaveBeenCalled();
    });

    it("the occurrence question's Escape stays in the strip", () => {
      const onClose = vi.fn();
      const view = render(popover(editing([copy({ repeating: true })]), calendarEvent(), onClose));
      fireEvent.click(view.getByRole("button", { name: "Yes" }));
      fireEvent.keyDown(view.getByRole("button", { name: "Back" }), { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      // Back at the reply buttons, Escape closes the popover as ever.
      fireEvent.keyDown(view.getByRole("button", { name: "Yes" }), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // The calendar renders the popover with its row read afresh (CalendarView), so a reply that
    // landed shows in the guest list without reopening it.
    it("after a reply the guest list shows it", () => {
      const view = render(
        popover(editing([copy()]), calendarEvent({ attendees: [me("needsAction")] })),
      );
      expect(view.getByRole("dialog").textContent).toContain("no reply");
      view.rerender(
        popover(editing([copy({ current: "no" })]), calendarEvent({ attendees: [me("declined")] })),
      );
      expect(view.getByRole("dialog").textContent).toContain("declined");
      expect(view.getByRole("button", { name: "No" }).getAttribute("aria-pressed")).toBe("true");
    });

    it("cuts a long address short, never the answer after it", () => {
      const view = render(
        popover(editing([copy()]), calendarEvent({ attendees: [me("declined")] })),
      );
      const answer = view.getByText("— declined");
      expect(answer.className).toContain("shrink-0");
      expect(answer.closest(".truncate")).toBeNull();
      expect(answer.previousElementSibling?.className).toContain("truncate");
    });

    // C14 critiques C1-L4, C2-L3: anything that changes the panel's size re-places it, the
    // strip's question and lines included, not only the words and flags it knows of.
    it("re-places the panel whenever its size changes", () => {
      let resized: (() => void) | null = null;
      const real = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
      let tall = 200;
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get: () => tall,
      });
      try {
        const view = render(
          <CalendarEventPopover
            event={calendarEvent()}
            anchor={rect(window.innerHeight - 60)}
            calendar={null}
            color="#000"
            onClose={() => {}}
            editing={editing([copy({ repeating: true })])}
          />,
        );
        const panel = view.getByRole("dialog");
        const before = panel.style.top;
        tall = 320;
        act(() => resized?.());
        expect(panel.style.top).not.toBe(before);
      } finally {
        if (height) Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
        (globalThis as { ResizeObserver?: unknown }).ResizeObserver = real;
      }
    });
  });
});

// Asking a view-only calendar's owner for edit access (#884, C20b): a button after the reason, and a
// status line under it that is there, empty, from the start (a region that appears with its words
// isn't announced, critique C2-L2).
describe("CalendarEventPopover: asking for edit access", () => {
  const READ_ONLY =
    "This calendar is shared with you to view only, so its events can't be changed here.";
  const PERMISSION = "“Make changes and see event details”";
  const editingWith = (ask: PopoverAsk | null): PopoverEditing => ({
    canEdit: false,
    canDelete: false,
    canDuplicate: false,
    reason: READ_ONLY,
    onEdit: () => {},
    onDelete: () => {},
    onDuplicate: () => {},
    ask,
  });
  const askOf = (over: Partial<PopoverAsk> = {}): PopoverAsk => ({
    owner: "boss@x.org",
    connected: false,
    own: "me@x.org",
    calendar: "Team",
    onAsk: vi.fn(() => Promise.resolve<AccessAsk>({ outcome: "opened", owner: "boss@x.org" })),
    ...over,
  });
  const shown = (ask: PopoverAsk | null, event = calendarEvent()) => (
    <CalendarEventPopover
      event={event}
      anchor={rect(100)}
      calendar={null}
      color="#000"
      onClose={() => {}}
      editing={editingWith(ask)}
    />
  );
  const button = (view: ReturnType<typeof render>) =>
    view.getByRole("button", { name: "Ask boss@x.org for edit access" });

  it("a view-only calendar's reason offers Ask {owner} for edit access", () => {
    const view = render(shown(askOf()));
    const ask = button(view);
    // In the reason's own line, after its words.
    expect(ask.closest("p")?.textContent).toBe(`${READ_ONLY} Ask boss@x.org for edit access`);
    expect(ask.getAttribute("type")).toBe("button");
    expect(ask.className).toContain("[overflow-wrap:anywhere]");
    // Its status line is there already, empty, and wraps a long address too.
    const status = view.getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.className).toContain("[overflow-wrap:anywhere]");
  });

  it("clicking it asks once and then says the email was opened, naming the owner", async () => {
    const ask = askOf();
    const view = render(shown(ask));
    await act(async () => fireEvent.click(button(view)));
    expect(ask.onAsk).toHaveBeenCalledOnce();
    expect(view.getByRole("status").textContent).toBe(
      `PM asked your system to open an email to boss@x.org in your mail app. If nothing opened, write to boss@x.org and ask for ${PERMISSION}.`,
    );
    // The button stays for another try.
    expect(button(view).getAttribute("aria-disabled")).toBeNull();
    await act(async () => fireEvent.click(button(view)));
    expect(ask.onAsk).toHaveBeenCalledTimes(2);
  });

  // Review round 1 of PR 1: a second try that ends the same way is said again. The line empties
  // while it asks, so the live region's words change and the retry is seen to happen.
  it("a second try empties the status line while it asks", async () => {
    let answer: (a: AccessAsk) => void = () => {};
    const ask = askOf({
      onAsk: vi.fn(() => new Promise<AccessAsk>((r) => (answer = r))),
    });
    const view = render(shown(ask));
    const noMail: AccessAsk = { outcome: "no_mail_app", owner: "boss@x.org" };
    const words = `PM couldn't open your mail app. Write to boss@x.org and ask for ${PERMISSION} on “Team”.`;
    fireEvent.click(button(view));
    await act(async () => answer(noMail));
    expect(view.getByRole("status").textContent).toBe(words);
    fireEvent.click(button(view));
    expect(view.getByRole("status").textContent).toBe("");
    await act(async () => answer(noMail));
    expect(view.getByRole("status").textContent).toBe(words);
  });

  it("a second click while asking does nothing", async () => {
    let answer: (a: AccessAsk) => void = () => {};
    const ask = askOf({
      onAsk: vi.fn(() => new Promise<AccessAsk>((r) => (answer = r))),
    });
    const view = render(shown(ask));
    fireEvent.click(button(view));
    expect(button(view).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button(view));
    expect(ask.onAsk).toHaveBeenCalledOnce();
    await act(async () => answer({ outcome: "no_owner" }));
    expect(view.getByRole("status").textContent).toBe(
      "PM can't tell who to ask for this calendar now. If its sharing just changed, refresh the calendar.",
    );
    expect(button(view).getAttribute("aria-disabled")).toBeNull();
  });

  it("no mail app says to write to the owner, naming the permission and the calendar", async () => {
    const ask = askOf({
      onAsk: () => Promise.resolve<AccessAsk>({ outcome: "no_mail_app", owner: "boss@x.org" }),
    });
    const view = render(shown(ask));
    await act(async () => fireEvent.click(button(view)));
    expect(view.getByRole("status").textContent).toBe(
      `PM couldn't open your mail app. Write to boss@x.org and ask for ${PERMISSION} on “Team”.`,
    );
  });

  it("an ask the backend refuses says its words", async () => {
    const ask = askOf({
      onAsk: () =>
        Promise.reject("PM can only open this email from its main window or the pop-out Calendar."),
    });
    const view = render(shown(ask));
    await act(async () => fireEvent.click(button(view)));
    expect(view.getByRole("status").textContent).toBe(
      "PM couldn't open the email: PM can only open this email from its main window or the pop-out Calendar.",
    );
    expect(button(view).getAttribute("aria-disabled")).toBeNull();
  });

  it("a connected owner gets the share hint and no button", () => {
    const view = render(shown(askOf({ connected: true })));
    expect(view.queryByRole("button", { name: /^Ask / })).toBeNull();
    expect(view.queryAllByRole("status")).toHaveLength(0);
    expect(view.getByText(new RegExp(`^${READ_ONLY}`)).textContent).toBe(
      `${READ_ONLY} boss@x.org is connected to PM too: open Google Calendar as boss@x.org and share this calendar with me@x.org, choosing ${PERMISSION}.`,
    );
    // A long address wraps here too.
    expect(view.getByText(/is connected to PM too/).className).toContain(
      "[overflow-wrap:anywhere]",
    );
    // Without this account's address, "this account".
    cleanup();
    const other = render(shown(askOf({ connected: true, own: null })));
    expect(other.getByRole("dialog").textContent).toContain(
      "share this calendar with this account, choosing",
    );
  });

  it("no ask without one, and the answer goes with the event it was for", async () => {
    const plain = render(shown(null));
    expect(plain.getByText(READ_ONLY)).toBeTruthy();
    expect(plain.queryByRole("button", { name: /^Ask / })).toBeNull();
    cleanup();
    // Re-pointed at another event (the keyboard path), the last one's answer never shows.
    const ask = askOf();
    const view = render(shown(ask));
    await act(async () => fireEvent.click(button(view)));
    expect(view.getByRole("status").textContent).not.toBe("");
    view.rerender(shown(ask, calendarEvent({ id: "e2" })));
    expect(view.getByRole("status").textContent).toBe("");
  });

  // Help mode (C20b §11, critiques C1-L6, C2-L6): the calendar view's panel explains itself,
  // whatever it offers; Focus › Upcoming's (no `editing`) keeps the help around it.
  it("carries the event help in the calendar view, and none of its own elsewhere", () => {
    const view = render(shown(null));
    expect(view.getByRole("dialog").getAttribute("data-help")).toBe("calendar-event");
    cleanup();
    const upcoming = render(
      <CalendarEventPopover
        event={calendarEvent()}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
      />,
    );
    expect(upcoming.getByRole("dialog").hasAttribute("data-help")).toBe(false);
  });
});

describe("Log who you met", () => {
  const past = { start: "2020-03-02T10:00:00Z", end: "2020-03-02T11:00:00Z" };
  const future = { start: "2099-03-02T10:00:00Z", end: "2099-03-02T11:00:00Z" };
  const popover = (over: Partial<CalendarEvent>, onLogMeeting?: () => void) =>
    render(
      <CalendarEventPopover
        event={calendarEvent(over)}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onLogMeeting={onLogMeeting}
      />,
    );

  it("offers the card on an event that is over, with guests or without", () => {
    const onLogMeeting = vi.fn();
    const view = popover({ ...past, attendees: [] }, onLogMeeting);
    fireEvent.click(view.getByRole("button", { name: "Log who you met" }));
    expect(onLogMeeting).toHaveBeenCalledOnce();
  });

  it("does not offer it on an event that has not happened yet", () => {
    const view = popover(future, vi.fn());
    expect(view.queryByRole("button", { name: "Log who you met" })).toBeNull();
  });

  it("does not offer it where the calendar can't log (Focus › Upcoming passes no handler)", () => {
    const view = popover(past);
    expect(view.queryByRole("button", { name: "Log who you met" })).toBeNull();
  });
});

describe("Who did you meet? in the popover (#1224)", () => {
  const past = { start: "2020-03-02T10:00:00Z", end: "2020-03-02T11:00:00Z" };
  const attendee = (name: string, email: string) => ({
    name,
    email,
    response: "accepted",
    optional: false,
    organizer: false,
    self: false,
  });
  const attendees = [attendee("Ann Able", "ann@example.com")];
  const owed = (over: Record<string, unknown> = {}) => ({
    uid: "evt-1@example.com",
    start: past.start,
    end: past.end,
    title: "Design review",
    all_day: false,
    recurs: false,
    known: [{ id: 3, display_name: "Ann Able", email: "ann@example.com", reply: "yes" }],
    unknown: [],
    you_listed: true,
    ...over,
  });
  const popover = (
    over: Partial<CalendarEvent> = {},
    onLogMeeting: (() => void) | null = () => {},
    id = "e1",
  ) =>
    render(
      <CalendarEventPopover
        event={calendarEvent({ id, uid: "evt-1@example.com", ...past, attendees, ...over })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onLogMeeting={onLogMeeting ?? undefined}
      />,
    );

  it("shows the card inline, ticked from the replies, instead of the button, on an owed event", async () => {
    owedMeetings.mockResolvedValue([owed()]);
    const view = popover();
    const card = await view.findByRole("region", { name: "Meeting Design review" });
    expect(view.getByRole("region", { name: "Who did you meet?" })).toBeTruthy();
    expect((within(card).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    // The popover already names the meeting: the card brings no title of its own.
    expect(within(card).queryByRole("heading")).toBeNull();
    expect(view.queryByRole("button", { name: "Log who you met" })).toBeNull();
    expect(owedMeetings).toHaveBeenCalledOnce();
  });

  it("saves with one press, says so, and brings the button back", async () => {
    owedMeetings.mockResolvedValue([owed()]);
    const view = popover();
    await view.findByRole("region", { name: "Meeting Design review" });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(answerMeeting).toHaveBeenCalled());
    expect(answerMeeting).toHaveBeenCalledWith(
      "evt-1@example.com",
      past.start,
      [{ id: 3 }],
      "logged",
      null,
      "Design review",
    );
    expect(await view.findByText("Saved.")).toBeTruthy();
    expect(view.queryByRole("region", { name: "Meeting Design review" })).toBeNull();
    expect(view.getByRole("button", { name: "Log who you met" })).toBeTruthy();
  });

  it("keeps focus in the dialog and fills a status line that was there before, after Save", async () => {
    owedMeetings.mockResolvedValue([owed()]);
    const view = popover();
    await view.findByRole("region", { name: "Meeting Design review" });
    const dialog = view.getByRole("dialog");
    const status = view.getAllByRole("status").find((el) => el.textContent === "");
    expect(status).toBeTruthy();
    const save = view.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    expect(await view.findByText("Saved.")).toBeTruthy();
    // The same node, so a screen reader reads what was put in it; focus has not fallen to the page.
    expect(status?.textContent).toBe("Saved.");
    expect(status?.isConnected).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says Skipped. after a skip", async () => {
    owedMeetings.mockResolvedValue([owed()]);
    const view = popover();
    await view.findByRole("region", { name: "Meeting Design review" });
    fireEvent.click(view.getByRole("button", { name: "Skip" }));
    expect(await view.findByText("Skipped.")).toBeTruthy();
  });

  it("keeps the button on a past event that is not owed (answered, skipped, too old)", async () => {
    owedMeetings.mockResolvedValue([owed({ uid: "another@example.com" })]);
    const view = popover();
    await act(async () => {});
    expect(owedMeetings).toHaveBeenCalledOnce();
    expect(view.getByRole("button", { name: "Log who you met" })).toBeTruthy();
    expect(view.queryByRole("region", { name: "Who did you meet?" })).toBeNull();
  });

  it("matches the occurrence, not just the series", async () => {
    owedMeetings.mockResolvedValue([owed({ start: "2020-03-01T10:00:00Z" })]);
    const view = popover();
    await act(async () => {});
    expect(view.getByRole("button", { name: "Log who you met" })).toBeTruthy();
  });

  it("keeps the button when the owed list can't be read", async () => {
    owedMeetings.mockRejectedValue("nope");
    const view = popover();
    await act(async () => {});
    expect(view.getByRole("button", { name: "Log who you met" })).toBeTruthy();
    expect(view.queryByRole("region", { name: "Who did you meet?" })).toBeNull();
  });

  it("asks nothing for an event that hasn't happened, has no id or no guests, or can't log", async () => {
    const future = { start: "2099-03-02T10:00:00Z", end: "2099-03-02T11:00:00Z" };
    for (const view of [
      popover(future),
      popover({ uid: null }),
      popover({ attendees: [] }),
      popover({}, null),
    ]) {
      await act(async () => {});
      expect(view.queryByRole("region", { name: "Who did you meet?" })).toBeNull();
      view.unmount();
    }
    expect(owedMeetings).not.toHaveBeenCalled();
  });

  it("doesn't carry one event's card over to the next it is pointed at", async () => {
    owedMeetings.mockResolvedValue([owed()]);
    const view = popover();
    await view.findByRole("region", { name: "Meeting Design review" });
    let answer: (v: unknown) => void = () => {};
    owedMeetings.mockReturnValue(new Promise((r) => (answer = r)));
    view.rerender(
      <CalendarEventPopover
        event={calendarEvent({
          id: "e2",
          uid: "evt-2@example.com",
          ...past,
          attendees,
        })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onLogMeeting={() => {}}
      />,
    );
    expect(view.queryByRole("region", { name: "Meeting Design review" })).toBeNull();
    await act(async () => answer([]));
    expect(view.getByRole("button", { name: "Log who you met" })).toBeTruthy();
  });
});

describe("Guests who are people", () => {
  const guest = (name: string | null, email: string) => ({
    name,
    email,
    response: "accepted",
    optional: false,
    organizer: false,
    self: false,
  });
  const ANN_UID = "a".repeat(32);
  const popover = (
    attendees = [
      guest("Ann A.", "ann@example.com"),
      guest("Newt Nobody", "newt@example.com"),
      guest("Tess Trashed", "tess@example.com"),
    ],
    onOpenPerson: ((uid: string) => void) | null = vi.fn(),
    id = "e1",
  ) =>
    render(
      <CalendarEventPopover
        event={calendarEvent({ id, attendees })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onOpenPerson={onOpenPerson ?? undefined}
      />,
    );
  const known = [{ id: 3, display_name: "Ann Able", email: "Ann@Example.com" }];
  const sorted = {
    known,
    unknown: [
      { name: "Newt Nobody", email: "newt@example.com", trashed_id: null },
      { name: "Tess Trashed", email: "tess@example.com", trashed_id: 8 },
    ],
  };

  it("makes a known guest's name a button that opens the record by the person's uid", async () => {
    eventGuests.mockResolvedValue(sorted);
    getPerson.mockResolvedValue({ uid: ANN_UID });
    const onOpenPerson = vi.fn();
    const view = popover(undefined, onOpenPerson);
    const link = await view.findByRole("button", { name: "Open Ann Able" });
    expect(link.tagName).toBe("BUTTON");
    expect(link.textContent).toBe("Ann Able");
    fireEvent.click(link);
    await waitFor(() => expect(onOpenPerson).toHaveBeenCalledExactlyOnceWith(ANN_UID));
    expect(getPerson).toHaveBeenCalledWith(3);
  });

  it("leaves a guest PM doesn't know, and one in Trash, as plain text", async () => {
    eventGuests.mockResolvedValue(sorted);
    const view = popover();
    await view.findByRole("button", { name: "Open Ann Able" });
    expect(view.getByText("Newt Nobody")).toBeTruthy();
    expect(view.getByText("Tess Trashed")).toBeTruthy();
    expect(view.queryByRole("button", { name: /Newt|Tess/ })).toBeNull();
    expect(view.getAllByRole("button", { name: /^Open / })).toHaveLength(1);
  });

  it("asks once when it opens, not on every render", async () => {
    eventGuests.mockResolvedValue(sorted);
    const attendees = [guest("Ann A.", "ann@example.com")];
    const view = popover(attendees);
    await view.findByRole("button", { name: "Open Ann Able" });
    view.rerender(
      <CalendarEventPopover
        event={calendarEvent({ id: "e1", attendees: [...attendees] })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onOpenPerson={vi.fn()}
      />,
    );
    expect(eventGuests).toHaveBeenCalledOnce();
    expect(eventGuests).toHaveBeenCalledWith(attendees);
  });

  it("says nothing and shows plain names when the read fails", async () => {
    eventGuests.mockRejectedValue("nope");
    const view = popover();
    await act(async () => {});
    expect(view.getByText("Ann A.")).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Open / })).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("doesn't look anyone up where it can't open a record", async () => {
    eventGuests.mockResolvedValue(sorted);
    const view = popover(undefined, null);
    await act(async () => {});
    expect(eventGuests).not.toHaveBeenCalled();
    expect(view.getByText("Ann A.")).toBeTruthy();
  });

  it("doesn't carry one event's people over to the next it is pointed at", async () => {
    eventGuests.mockResolvedValue(sorted);
    const view = popover();
    await view.findByRole("button", { name: "Open Ann Able" });
    // The panel is re-pointed at another event with the same address on it: until its own answer
    // arrives the first event's link is gone.
    let answer: (v: unknown) => void = () => {};
    eventGuests.mockReturnValue(new Promise((r) => (answer = r)));
    view.rerender(
      <CalendarEventPopover
        event={calendarEvent({ id: "e2", attendees: [guest("Ann A.", "ann@example.com")] })}
        anchor={rect(100)}
        calendar={null}
        color="#000"
        onClose={() => {}}
        onOpenPerson={vi.fn()}
      />,
    );
    expect(view.queryByRole("button", { name: "Open Ann Able" })).toBeNull();
    await act(async () => answer(sorted));
    expect(view.getByRole("button", { name: "Open Ann Able" })).toBeTruthy();
    expect(eventGuests).toHaveBeenCalledTimes(2);
  });
});
