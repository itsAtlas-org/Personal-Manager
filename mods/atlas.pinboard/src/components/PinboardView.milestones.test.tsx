// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The linked timeline's editor, over the bridge: an edit never writes back what the card last read of
// the thing the person left alone, and the card reads again when PM says `tasks.changed`.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { TaskDataProvider } from "../../../../src/kit/taskData";
import { ThemeProvider } from "../../../../src/kit/theme";
import { frameTaskData } from "../frame/taskData";
import { resetPrefs, writeShowPastTimelineItems } from "../lib/pinboard/prefs";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type MemoryPm } from "../testing";
import { PinboardView } from "./PinboardView";

const store = { get: async () => null, set: async () => {} };

const OLD = "2030-12-01";
const MOVED = "2030-12-09";

/** The one milestone as PM holds it; a test moves or renames it "elsewhere" by changing this. */
let held: Record<string, unknown>[];
let pm: MemoryPm;

beforeAll(() => {
  // What jsdom lacks and the board measures with.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = () => {};
});

afterEach(() => {
  cleanup();
  connectPm(null);
  resetPrefs();
});

async function mount(extra: object = {}, view: "list" | "row" = "list") {
  held = [
    {
      id: 1,
      project_name: "Atlas",
      label: "Ship it",
      due_date: OLD,
      calendar_linked: false,
      state: "unmet",
      status: "not_started",
      sort_order: 1,
      ...extra,
    },
  ];
  const card = {
    id: "t1",
    kind: "timeline",
    rect: { x: 0, y: 0, w: 9, h: 8 },
    title: "",
    project: "Atlas",
    view,
  };
  pm = await memoryPm({
    seed: { board: { version: 1, widgets: [card] } },
    answers: {
      "projects.list": { projects: ["Atlas"], truncated: false },
      "milestones.list": () => ({ milestones: held.map((m) => ({ ...m })), next: null }),
      "milestones.update": { id: 1 },
      "documents.statusOf": {},
    },
  });
  const data = frameTaskData(pm.host, window);
  const utils = render(
    <ThemeProvider store={store}>
      <TaskDataProvider data={data}>
        <PinboardView />
      </TaskDataProvider>
    </ThemeProvider>,
  );
  await screen.findByPlaceholderText("label");
  await settle();
  return utils;
}

const settle = () => act(async () => void (await pm.settle()));
const elsewhere = (change: object) => {
  held = held.map((m) => ({ ...m, ...change }));
};
const tasksChanged = async () => {
  await act(async () => pm.emit("tasks.changed", {}));
  await settle();
};

const nameField = () => screen.getByPlaceholderText("label") as HTMLInputElement;
const dateField = () => screen.getByLabelText("Milestone deadline") as HTMLInputElement;
const type = (field: HTMLInputElement, value: string) =>
  fireEvent.change(field, { target: { value } });
const leave = async (field: HTMLInputElement) => {
  await act(async () => void fireEvent.blur(field));
  await settle();
};
const sent = () => pm.of("milestones.update").map((c) => c.args);

describe.each(["list", "row"] as const)("saving an edit (%s view)", (view) => {
  it("a rename after the date moved elsewhere keeps the new date", async () => {
    await mount({}, view);
    elsewhere({ due_date: MOVED });
    type(nameField(), "Ship it soon");
    await leave(nameField());
    expect(sent()).toEqual([{ id: 1, label: "Ship it soon", dueDate: MOVED }]);
  });

  it("a new date after a rename elsewhere keeps the new name", async () => {
    await mount({}, view);
    elsewhere({ label: "Launch" });
    type(dateField(), "05-12-2030");
    await leave(dateField());
    expect(sent()).toEqual([{ id: 1, label: "Launch", dueDate: "2030-12-05" }]);
  });
});

describe("saving an edit", () => {
  it("what was changed on the card goes as typed, both at once", async () => {
    await mount({});
    // The first save is refused, so the card still holds both edits when the second goes.
    pm.answer("milestones.update", refuse("MOD-3001", "Not now."));
    type(nameField(), "Mine");
    await leave(nameField());
    elsewhere({ label: "Theirs", due_date: MOVED });
    type(dateField(), "05-12-2030");
    await leave(dateField());
    expect(sent()[1]).toEqual({ id: 1, label: "Mine", dueDate: "2030-12-05" });
  });

  it("a date cleared on the card stays cleared, under the name from elsewhere", async () => {
    await mount();
    elsewhere({ label: "Launch", due_date: MOVED });
    type(dateField(), "");
    await leave(dateField());
    expect(sent()).toEqual([{ id: 1, label: "Launch", dueDate: null }]);
  });

  it("a linked milestone's date is sent as none", async () => {
    await mount({ calendar_linked: true });
    elsewhere({ due_date: MOVED });
    type(nameField(), "Mine");
    await leave(nameField());
    expect(sent()).toEqual([{ id: 1, label: "Mine", dueDate: null }]);
  });

  it("one unlinked elsewhere keeps the date it has now", async () => {
    await mount({ calendar_linked: true });
    elsewhere({ calendar_linked: false, due_date: MOVED });
    type(nameField(), "Mine");
    await leave(nameField());
    expect(sent()).toEqual([{ id: 1, label: "Mine", dueDate: MOVED }]);
  });

  it("one moved to another project is still found", async () => {
    await mount();
    elsewhere({ project_name: "Home", due_date: MOVED });
    type(nameField(), "Mine");
    await leave(nameField());
    expect(sent()).toEqual([{ id: 1, label: "Mine", dueDate: MOVED }]);
  });

  it("one that is gone is sent as the card has it, and PM's answer shows", async () => {
    await mount();
    held = [];
    pm.answer("milestones.update", refuse("MOD-3002", "That milestone no longer exists."));
    type(nameField(), "Mine");
    await leave(nameField());
    expect(sent()).toEqual([{ id: 1, label: "Mine", dueDate: OLD }]);
    expect(screen.getByRole("alert").textContent).toBe("That milestone no longer exists.");
  });

  it("a failed read saves nothing and shows the error", async () => {
    await mount();
    pm.answer("milestones.list", refuse("MOD-5001", "PM couldn't read that."));
    type(nameField(), "Mine");
    await leave(nameField());
    expect(sent()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("PM couldn't read that.");
    expect(nameField().value).toBe("Mine");
  });

  it("nothing changed on the card reads nothing and sends nothing", async () => {
    await mount();
    const reads = pm.of("milestones.list").length;
    await leave(nameField());
    await leave(dateField());
    expect(pm.of("milestones.list")).toHaveLength(reads);
    expect(sent()).toEqual([]);
  });
});

describe("a change made elsewhere", () => {
  it("`tasks.changed` makes the card read again", async () => {
    await mount();
    elsewhere({ due_date: MOVED });
    await tasksChanged();
    expect(dateField().value).toBe("09-12-2030");
  });

  it("leaves a name being typed alone when only the date moved, and takes a new name", async () => {
    await mount();
    fireEvent.focus(nameField());
    type(nameField(), "Half typ");
    elsewhere({ due_date: MOVED });
    await tasksChanged();
    expect(nameField().value).toBe("Half typ");
    expect(dateField().value).toBe("09-12-2030");
    elsewhere({ label: "Launch" });
    await tasksChanged();
    expect(nameField().value).toBe("Launch");
  });

  it("leaves a date being typed alone when only the name changed", async () => {
    await mount();
    type(dateField(), "05-12-2");
    elsewhere({ label: "Launch" });
    await tasksChanged();
    expect(dateField().value).toBe("05-12-2");
  });

  it("does not take away the row being typed in when its date moves into the past", async () => {
    writeShowPastTimelineItems(false);
    await mount();
    act(() => nameField().focus());
    type(nameField(), "Half typ");
    elsewhere({ due_date: "2000-01-01" });
    await tasksChanged();
    expect(nameField().value).toBe("Half typ");
    await act(async () => nameField().blur());
    await settle();
    expect(screen.queryByPlaceholderText("label")).toBeNull();
  });

  it("a failed re-read keeps the card and what is typed on it", async () => {
    await mount();
    type(nameField(), "Half typ");
    pm.answer("milestones.list", refuse("MOD-5001"));
    await tasksChanged();
    expect(nameField().value).toBe("Half typ");
  });

  it("a card that has gone stops listening", async () => {
    const { unmount } = await mount();
    unmount();
    const reads = pm.of("milestones.list").length;
    await tasksChanged();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(pm.of("milestones.list")).toHaveLength(reads);
  });
});
