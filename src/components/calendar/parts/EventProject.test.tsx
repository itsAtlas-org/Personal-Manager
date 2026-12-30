// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The details pop-up's Project line (#1333), driven through the real pop-up: what each state says,
// what each button sends, that it's there with nothing editable, that one event's answer never shows
// on the next, and where focus goes as the line changes under it.

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Calendar, CalendarEvent, EventProject } from "../../../lib/types";

const ipc = vi.hoisted(() => ({
  eventFlags: vi.fn(),
  eventGuests: vi.fn(),
  owedMeetings: vi.fn(),
  answerMeeting: vi.fn(),
  getPerson: vi.fn(),
  searchPeople: vi.fn(),
  openUrl: vi.fn(),
  eventProject: vi.fn(),
  setEventProject: vi.fn(),
  onEventProjectsChanged: vi.fn(),
  // Who is on it in PM (PeopleOnEvent.test.tsx): no answer, so nothing shows.
  eventKept: () => new Promise(() => {}),
  onEventKeptChanged: async () => () => {},
  onPeopleChanged: async () => () => {},
}));
vi.mock("../../../lib/ipc", () => ipc);

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard", accent: "ink" }),
}));

import { CalendarEventPopover, type PopoverEditing } from "./CalendarEventPopover";

const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1",
  calendar_id: "c1",
  summary: "Kick-off",
  description: null,
  location: null,
  start: "2026-11-03T10:00:00",
  end: "2026-11-03T11:00:00",
  all_day: false,
  html_link: null,
  uid: "u1",
  ...over,
});

const state = (over: Partial<EventProject> = {}): EventProject => ({
  linkable: true,
  repeats: false,
  project: null,
  only_this: false,
  dismissed: false,
  suggestion: null,
  projects: ["Atlas", "Beacon"],
  milestone: null,
  ...over,
});

const pitch = { project_name: "Atlas", label: "pitch" };

const anchor = new DOMRect(10, 100, 190, 24);

type Props = Parameters<typeof CalendarEventPopover>[0];
const popover = (over: Partial<Props> = {}) => (
  <CalendarEventPopover
    event={ev()}
    anchor={anchor}
    calendar={null}
    color="var(--ink4)"
    onClose={() => {}}
    {...over}
  />
);

/** The pop-up, once PM has answered. */
async function open(over: Partial<Props> = {}) {
  const view = render(popover(over));
  await act(async () => {});
  return view;
}

/** The Project line. */
const line = (view: ReturnType<typeof render>) => view.getByRole("group", { name: "Project" });
const button = (view: ReturnType<typeof render>, name: string) =>
  within(line(view)).getByRole("button", { name });

async function press(element: HTMLElement) {
  element.focus();
  await act(async () => {
    fireEvent.click(element);
  });
}

beforeEach(() => {
  ipc.eventFlags.mockResolvedValue([]);
  ipc.eventGuests.mockResolvedValue({ known: [], unknown: [], you_listed: false });
  ipc.owedMeetings.mockResolvedValue([]);
  ipc.openUrl.mockResolvedValue(undefined);
  ipc.eventProject.mockResolvedValue(state());
  ipc.setEventProject.mockResolvedValue(state());
  ipc.onEventProjectsChanged.mockResolvedValue(() => {});
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("what the line says", () => {
  it("nothing until PM answers", async () => {
    ipc.eventProject.mockReturnValue(new Promise(() => {}));
    const view = await open();
    expect(view.queryByText("Project")).toBeNull();
  });

  it("None, with a way to choose", async () => {
    const view = await open();
    expect(ipc.eventProject).toHaveBeenCalledWith("e1");
    expect(within(line(view)).getByText("None")).toBeTruthy();
    button(view, "Choose a project");
  });

  it("the same when the user said none, whatever its title names", async () => {
    ipc.eventProject.mockResolvedValue(state({ dismissed: true }));
    const view = await open();
    expect(within(line(view)).getByText("None")).toBeTruthy();
    expect(view.queryByText(/Is this for/)).toBeNull();
  });

  it("which occurrences the user's none covers, on a repeating event only", async () => {
    ipc.eventProject.mockResolvedValue(state({ repeats: true, dismissed: true }));
    const every = await open();
    expect(within(line(every)).getByText("None")).toBeTruthy();
    expect(within(line(every)).getByText("The whole series")).toBeTruthy();
    cleanup();
    ipc.eventProject.mockResolvedValue(state({ repeats: true, dismissed: true, only_this: true }));
    const one = await open();
    expect(within(line(one)).getByText("Only this one")).toBeTruthy();
    cleanup();
    for (const none of [state({ repeats: true }), state({ dismissed: true })]) {
      ipc.eventProject.mockResolvedValue(none);
      const view = await open();
      expect(within(line(view)).getByText("None")).toBeTruthy();
      expect(view.queryByText("The whole series")).toBeNull();
      expect(view.queryByText("Only this one")).toBeNull();
      cleanup();
    }
  });

  it("the linked project, with Change, and which occurrences a repeating one's covers", async () => {
    ipc.eventProject.mockResolvedValue(state({ project: "Atlas" }));
    const once = await open();
    expect(within(line(once)).getByText("Atlas")).toBeTruthy();
    const change = button(once, "Change project");
    expect(change.textContent).toBe("Change");
    expect(document.getElementById(change.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Atlas",
    );
    expect(once.queryByText("The whole series")).toBeNull();
    once.unmount();

    ipc.eventProject.mockResolvedValue(state({ project: "Atlas", repeats: true }));
    const every = await open();
    expect(within(line(every)).getByText("The whole series")).toBeTruthy();
    every.unmount();

    ipc.eventProject.mockResolvedValue(state({ project: "Atlas", repeats: true, only_this: true }));
    const one = await open();
    expect(within(line(one)).getByText("Only this one")).toBeTruthy();
  });

  it("the milestone too, when it is also one", async () => {
    ipc.eventProject.mockResolvedValue(state({ project: "Beacon", milestone: pitch }));
    const view = await open();
    expect(within(line(view)).getByText("Beacon")).toBeTruthy();
    expect(within(line(view)).getByText("Also a milestone: pitch · Atlas")).toBeTruthy();
  });

  it("a milestone alone, with a way to choose a project", async () => {
    ipc.eventProject.mockResolvedValue(state({ milestone: pitch }));
    const view = await open();
    expect(line(view).textContent).toContain("Atlas · pitch");
    expect(within(line(view)).queryByText("None")).toBeNull();
    button(view, "Choose a project");
  });

  it("the guess as a question, with its three answers", async () => {
    ipc.eventProject.mockResolvedValue(state({ suggestion: "Atlas" }));
    const view = await open();
    expect(within(line(view)).getByText("Is this for Atlas?")).toBeTruthy();
    for (const name of ["Yes, link it", "Not this project", "Choose another"]) {
      const b = button(view, name);
      expect(document.getElementById(b.getAttribute("aria-describedby")!)?.textContent).toBe(
        "Is this for Atlas?",
      );
    }
  });

  it("why an event with no ID can't be linked, with nothing to press", async () => {
    ipc.eventProject.mockResolvedValue(state({ linkable: false, projects: [] }));
    const view = await open({ event: ev({ uid: null }) });
    expect(line(view).textContent).toContain(
      "This event can't be linked, because its calendar gives it no permanent ID.",
    );
    expect(within(line(view)).queryByRole("button")).toBeNull();
  });
});

// Linking is PM's own, so nothing about the calendar gates it.
describe("on an event PM can't change", () => {
  const readOnly = { access_role: "reader", provider: "icloud", name: "Theirs" } as Calendar;
  const rights: PopoverEditing = {
    canEdit: false,
    canDelete: false,
    canDuplicate: false,
    reason: "Read only",
    onEdit: () => {},
    onDelete: () => {},
    onDuplicate: () => {},
  };

  it("is there with no editing at all, and on a calendar shared to view only", async () => {
    const bare = await open({ calendar: readOnly });
    button(bare, "Choose a project");
    bare.unmount();
    const refused = await open({ calendar: readOnly, editing: rights });
    button(refused, "Choose a project");
  });
});

describe("answering the guess", () => {
  beforeEach(() => ipc.eventProject.mockResolvedValue(state({ suggestion: "Atlas" })));

  it("accepting links every time it repeats, and focus moves to Change", async () => {
    ipc.setEventProject.mockResolvedValue(state({ project: "Atlas" }));
    const view = await open();
    await press(button(view, "Yes, link it"));
    expect(ipc.setEventProject).toHaveBeenCalledWith("e1", "Atlas", "every");
    expect(document.activeElement).toBe(button(view, "Change project"));
  });

  it("turning it down sends no project, and focus moves to Choose a project", async () => {
    ipc.setEventProject.mockResolvedValue(state({ dismissed: true }));
    const view = await open();
    await press(button(view, "Not this project"));
    expect(ipc.setEventProject).toHaveBeenCalledWith("e1", null, "every");
    expect(document.activeElement).toBe(button(view, "Choose a project"));
  });

  it("moves focus on when the change is heard before the save returns", async () => {
    let heard = () => {};
    ipc.onEventProjectsChanged.mockImplementation(async (handler: () => void) => {
      heard = handler;
      return () => {};
    });
    let saved: (s: EventProject) => void = () => {};
    ipc.setEventProject.mockReturnValue(new Promise((resolve) => (saved = resolve)));
    const view = await open();
    await press(button(view, "Yes, link it"));
    ipc.eventProject.mockResolvedValue(state({ project: "Atlas" }));
    await act(async () => heard());
    await act(async () => saved(state({ project: "Atlas" })));
    expect(document.activeElement).toBe(button(view, "Change project"));
  });

  it("sends one answer however often it's pressed", async () => {
    ipc.setEventProject.mockReturnValue(new Promise(() => {}));
    const view = await open();
    const yes = button(view, "Yes, link it");
    await press(yes);
    await press(yes);
    expect(ipc.setEventProject).toHaveBeenCalledTimes(1);
    expect(yes.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(yes);
  });

  it("says why a save failed and leaves the question", async () => {
    ipc.setEventProject.mockRejectedValue("That project does not exist.");
    const view = await open();
    expect(within(line(view)).getByRole("status").textContent).toBe("");
    await press(button(view, "Yes, link it"));
    expect(within(line(view)).getByRole("status").textContent).toBe("That project does not exist.");
    expect(within(line(view)).getByText("Is this for Atlas?")).toBeTruthy();
  });
});

describe("choosing", () => {
  const select = (view: ReturnType<typeof render>) =>
    within(line(view)).getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
  const radio = (view: ReturnType<typeof render>, name: RegExp) =>
    within(line(view)).getByRole("radio", { name }) as HTMLInputElement;

  it("opens in place, focused, with No project first and PM's promise under it", async () => {
    const view = await open();
    await press(button(view, "Choose a project"));
    expect(document.activeElement).toBe(select(view));
    expect([...select(view).options].map((o) => o.textContent)).toEqual([
      "No project",
      "Atlas",
      "Beacon",
    ]);
    expect(select(view).value).toBe("");
    expect(line(view).textContent).toContain(
      "Only PM keeps this. Nothing changes in your calendar.",
    );
    // A one-off has no occurrences to choose between.
    expect(within(line(view)).queryByRole("radio")).toBeNull();
  });

  it("saves the project chosen, and focus comes back to the button", async () => {
    ipc.setEventProject.mockResolvedValue(state({ project: "Beacon" }));
    const view = await open();
    await press(button(view, "Choose a project"));
    fireEvent.change(select(view), { target: { value: "Beacon" } });
    await press(button(view, "Save"));
    expect(ipc.setEventProject).toHaveBeenCalledWith("e1", "Beacon", "every");
    expect(within(line(view)).queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(button(view, "Change project"));
  });

  it("No project saves none", async () => {
    ipc.eventProject.mockResolvedValue(state({ project: "Atlas" }));
    const view = await open();
    await press(button(view, "Change project"));
    expect(select(view).value).toBe("Atlas");
    fireEvent.change(select(view), { target: { value: "" } });
    await press(button(view, "Save"));
    expect(ipc.setEventProject).toHaveBeenCalledWith("e1", null, "every");
  });

  it("starts a repeating event on every time, with both choices said", async () => {
    ipc.eventProject.mockResolvedValue(state({ repeats: true, suggestion: "Atlas" }));
    const view = await open();
    await press(button(view, "Choose another"));
    expect(radio(view, /Every time it repeats/).checked).toBe(true);
    expect(line(view).textContent).toContain(
      "All of them, apart from any you've set one at a time.",
    );
    expect(line(view).textContent).toContain("The others keep the project they have.");
    fireEvent.change(select(view), { target: { value: "Beacon" } });
    fireEvent.click(radio(view, /Only this one/));
    await press(button(view, "Save"));
    expect(ipc.setEventProject).toHaveBeenCalledWith("e1", "Beacon", "only_this");
  });

  it("starts on only this one when the link is for one occurrence", async () => {
    ipc.eventProject.mockResolvedValue(state({ repeats: true, only_this: true, project: "Atlas" }));
    const view = await open();
    await press(button(view, "Change project"));
    expect(radio(view, /Only this one/).checked).toBe(true);
  });

  it("Cancel and Escape close the choice alone, sending nothing", async () => {
    ipc.eventProject.mockResolvedValue(state({ project: "Atlas" }));
    const onClose = vi.fn();
    const view = await open({ onClose });
    await press(button(view, "Change project"));
    await press(button(view, "Cancel"));
    expect(document.activeElement).toBe(button(view, "Change project"));

    await press(button(view, "Change project"));
    fireEvent.keyDown(select(view), { key: "Escape" });
    expect(within(line(view)).queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(button(view, "Change project"));
    expect(onClose).not.toHaveBeenCalled();
    expect(ipc.setEventProject).not.toHaveBeenCalled();
    // With no choice open, Escape is the pop-up's again.
    fireEvent.keyDown(button(view, "Change project"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("is open and focused when the pop-up was asked for it", async () => {
    const view = await open({ pickProject: true });
    expect(document.activeElement).toBe(select(view));
  });

  it("opens again when asked again on the same event", async () => {
    const view = await open({ pickProject: true });
    await press(button(view, "Cancel"));
    view.rerender(popover({ pickProject: true, anchor: new DOMRect(10, 100, 190, 24) }));
    await act(async () => {});
    expect(document.activeElement).toBe(select(view));
  });
});

describe("keeping up", () => {
  it("reads again when a link changes elsewhere", async () => {
    let heard = () => {};
    const off = vi.fn();
    ipc.onEventProjectsChanged.mockImplementation(async (handler: () => void) => {
      heard = handler;
      return off;
    });
    const view = await open();
    ipc.eventProject.mockResolvedValue(state({ project: "Atlas" }));
    await act(async () => heard());
    expect(within(line(view)).getByText("Atlas")).toBeTruthy();
    view.unmount();
    expect(off).toHaveBeenCalled();
  });

  it("never shows one event's answer on the next", async () => {
    ipc.eventProject.mockResolvedValueOnce(state({ project: "Atlas" }));
    const onOpenProject = vi.fn();
    const view = await open({ onOpenProject });
    expect(view.getByText("Atlas")).toBeTruthy();
    // Re-pointed at another event, whose answer is still on its way.
    ipc.eventProject.mockReturnValue(new Promise(() => {}));
    view.rerender(popover({ onOpenProject, event: ev({ id: "e2", uid: "u2" }) }));
    await act(async () => {});
    expect(view.queryByText("Atlas")).toBeNull();
    expect(view.queryByRole("button", { name: "Open in Project" })).toBeNull();
  });

  it("drops a slow answer for the event it has left", async () => {
    let first: (s: EventProject) => void = () => {};
    ipc.eventProject.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
    const view = await open();
    ipc.eventProject.mockResolvedValue(state({ project: "Beacon" }));
    view.rerender(popover({ event: ev({ id: "e2", uid: "u2" }) }));
    await act(async () => {});
    await act(async () => first(state({ project: "Atlas" })));
    expect(view.getByText("Beacon")).toBeTruthy();
    expect(view.queryByText("Atlas")).toBeNull();
  });
});

describe("Open in Project", () => {
  it("opens the linked project, before a milestone's", async () => {
    ipc.eventProject.mockResolvedValue(state({ project: "Beacon", milestone: pitch }));
    const onOpenProject = vi.fn();
    const view = await open({ onOpenProject });
    fireEvent.click(view.getByRole("button", { name: "Open in Project" }));
    expect(onOpenProject).toHaveBeenCalledWith("Beacon");
  });

  it("opens the milestone's with no link, and isn't there for a guess", async () => {
    const onOpenProject = vi.fn();
    ipc.eventProject.mockResolvedValue(state({ milestone: pitch }));
    const one = await open({ onOpenProject });
    fireEvent.click(one.getByRole("button", { name: "Open in Project" }));
    expect(onOpenProject).toHaveBeenCalledWith("Atlas");
    one.unmount();
    ipc.eventProject.mockResolvedValue(state({ suggestion: "Atlas" }));
    const guessed = await open({ onOpenProject });
    expect(guessed.queryByRole("button", { name: "Open in Project" })).toBeNull();
  });
});
