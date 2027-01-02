// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MoodDiary, MoodDraft, MoodEntry } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  moodDiary: vi.fn(),
  moodEntries: vi.fn(),
  saveMood: vi.fn(),
  deleteMood: vi.fn(),
  changeMoodChoices: vi.fn(),
  takeOverMoods: vi.fn(),
  moodReminder: vi.fn(),
  setMoodReminder: vi.fn(),
  onHealthChanged: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { MoodsView } from "./MoodsView";

const WORDS = ["Awful", "Low", "Okay", "Good", "Great"];
const activity = (id: string, name: string, hidden = false) => ({ id, name, hidden });
const diary = (elsewhere: string[] = []): MoodDiary => ({
  choices: {
    words: WORDS,
    groups: [
      {
        id: "did",
        name: "What you did",
        hidden: false,
        activities: [activity("did.walk", "Walk"), activity("did.chess", "Chess", true)],
      },
      {
        id: "weather",
        name: "Weather",
        hidden: false,
        activities: [activity("weather.sunny", "Sunny")],
      },
    ],
  },
  elsewhere: { activities: elsewhere },
});
const entry = (over: Partial<MoodEntry>): MoodEntry => ({
  id: "a",
  day: "2026-03-10",
  time: "20:00",
  step: 4,
  name: "Good",
  activities: [],
  picked: [],
  title: null,
  note: null,
  from: "pm",
  ...over,
});

let stored: MoodEntry[] = [];
let changed: () => void = () => {};

/** As the engine does it: kept, given an id, and everybody told. */
const save = async ({ id, step, activities, note, ...rest }: MoodDraft): Promise<string> => {
  const kept = id ?? `new-${stored.length + 1}`;
  stored = [
    ...stored.filter((e) => e.id !== kept),
    entry({
      ...rest,
      id: kept,
      step,
      name: WORDS[step - 1],
      picked: activities,
      note: note || null,
    }),
  ];
  changed();
  return kept;
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 2, 12, 21, 5));
  localStorage.clear();
  stored = [];
  for (const mock of Object.values(ipc)) mock.mockReset();
  ipc.moodDiary.mockResolvedValue(diary());
  ipc.moodEntries.mockImplementation(async (from: string, to: string) =>
    stored.filter(({ day }) => day >= from && day < to),
  );
  ipc.moodReminder.mockResolvedValue(null);
  ipc.setMoodReminder.mockResolvedValue(undefined);
  ipc.saveMood.mockImplementation(save);
  ipc.deleteMood.mockImplementation(async (id: string) => {
    stored = stored.filter((e) => e.id !== id);
    changed();
  });
  ipc.onHealthChanged.mockImplementation((cb: () => void) => {
    const before = changed;
    changed = () => (before(), cb());
    return Promise.resolve(() => {});
  });
});
afterEach(() => {
  cleanup();
  changed = () => {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const cell = (day: string) => document.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)!;
const open = async () => {
  render(<MoodsView />);
  await screen.findByText("How is today?");
};

describe("entering a day", () => {
  it("keeps today with the one press on a mood, and then offers what was done", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Walk" })).toBeNull();
    fireEvent.click(button("Good"));
    await screen.findByText("Saved");
    expect(ipc.saveMood).toHaveBeenCalledExactlyOnceWith({
      id: null,
      day: "2026-03-12",
      time: "21:05",
      step: 4,
      activities: [],
      note: "",
    });
    fireEvent.click(button("Walk"));
    await waitFor(() => expect(ipc.saveMood).toHaveBeenCalledTimes(2));
    expect(ipc.saveMood).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "new-1", activities: ["did.walk"] }),
    );
    expect(cell("2026-03-12").getAttribute("aria-label")).toContain("Good");
  });

  it("writes one entry when somebody is quicker than the first save", async () => {
    let finish: (id: string) => void = () => {};
    ipc.saveMood.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await open();
    fireEvent.click(button("Good"));
    fireEvent.click(button("Great"));
    fireEvent.click(button("Sunny"));
    expect(ipc.saveMood).toHaveBeenCalledTimes(1);
    await act(async () => finish("first"));
    await waitFor(() => expect(ipc.saveMood).toHaveBeenCalledTimes(2));
    expect(ipc.saveMood).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "first", step: 5, activities: ["weather.sunny"] }),
    );
  });

  it("waits for a pause in typing, and keeps the note when another day is opened first", async () => {
    await open();
    fireEvent.click(button("Okay"));
    await screen.findByText("Saved");
    const note = screen.getByLabelText("Your note");
    fireEvent.change(note, { target: { value: "Long" } });
    fireEvent.change(note, { target: { value: "Long day" } });
    expect(ipc.saveMood).toHaveBeenCalledTimes(1);
    fireEvent.click(cell("2026-03-11"));
    await screen.findByText("How was this day?");
    expect(ipc.saveMood).toHaveBeenCalledTimes(2);
    expect(ipc.saveMood).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "new-1", note: "Long day" }),
    );
  });

  it("says what isn't kept and tries it again with everything since", async () => {
    ipc.saveMood.mockRejectedValueOnce("PM is locked.");
    await open();
    fireEvent.click(button("Low"));
    expect((await screen.findByRole("alert")).textContent).toContain("PM is locked.");
    fireEvent.click(button("Try again"));
    await screen.findByText("Saved");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(stored).toHaveLength(1);
  });

  it("gives a day gone by no time, and a second mood an entry of its own", async () => {
    stored = [entry({ note: "Slept well" })];
    await open();
    fireEvent.click(cell("2026-03-10"));
    expect(await screen.findByDisplayValue("Slept well")).toBeTruthy();
    fireEvent.click(button("+ Another mood for this day"));
    fireEvent.click(button("Awful"));
    await waitFor(() => expect(stored).toHaveLength(2));
    expect(ipc.saveMood).toHaveBeenCalledWith(expect.objectContaining({ id: null, time: null }));
    await waitFor(() =>
      expect(cell("2026-03-10").getAttribute("aria-label")).toContain("2.5 of 5"),
    );
  });

  it("asks before it deletes", async () => {
    stored = [entry({ day: "2026-03-12" })];
    await open();
    fireEvent.click(button("Delete this entry"));
    expect(ipc.deleteMood).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(stored).toHaveLength(0));
    await waitFor(() => expect(button("Good").getAttribute("aria-pressed")).toBe("false"));
  });
});

describe("what is there already", () => {
  it("shows an entry from another app and doesn't let anybody change it", async () => {
    stored = [
      entry({
        day: "2026-03-12",
        name: "rad",
        step: 5,
        picked: null,
        activities: ["reading"],
        from: "daylio",
      }),
    ];
    await open();
    expect(screen.getByText("rad")).toBeTruthy();
    expect(screen.getByText("From Daylio")).toBeTruthy();
    expect(screen.getByText("rad").closest("button")).toBeNull();
    // The day can still have one of PM's own.
    expect(button("Good").getAttribute("aria-pressed")).toBe("false");
  });

  it("still offers on its day what can't be picked any more", async () => {
    stored = [entry({ picked: ["did.chess"], activities: ["Chess"] })];
    await open();
    fireEvent.click(button("Good"));
    expect(screen.queryByRole("button", { name: "Chess" })).toBeNull();
    fireEvent.click(cell("2026-03-10"));
    fireEvent.click(await screen.findByRole("button", { name: "Chess" }));
    expect(button("Chess").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("the calendar", () => {
  it("lets nobody enter a day that hasn't come, and counts the month's moods", async () => {
    stored = [
      entry({}),
      entry({ id: "b", day: "2026-03-11" }),
      entry({ id: "c", day: "2026-02-01" }),
    ];
    await open();
    expect(cell("2026-03-13").disabled).toBe(true);
    expect(button("The next month")).toHaveProperty("disabled", true);
    const counts = await screen.findByRole("list", { name: "How often each mood is there" });
    expect(within(counts).getByText("Good").nextSibling?.textContent).toBe("2");
  });

  it("shows a year, and goes back to a month of it", async () => {
    stored = [entry({ day: "2026-01-05", step: 1, name: "Awful" })];
    await open();
    fireEvent.click(button("Year"));
    fireEvent.click(button("January"));
    expect(cell("2026-01-05").querySelector('[data-face="1"]')).toBeTruthy();
  });

  it("reads another year when it is turned to", async () => {
    await open();
    fireEvent.click(button("Year"));
    fireEvent.click(button("The year before"));
    await waitFor(() => expect(ipc.moodEntries).toHaveBeenCalledWith("2025-01-01", "2026-01-01"));
  });
});

describe("what can be picked", () => {
  it("offers what Daylio had once, and takes no for an answer", async () => {
    ipc.moodDiary.mockResolvedValue(diary(["reading", "cooking"]));
    ipc.takeOverMoods.mockResolvedValue(diary());
    await open();
    // PM's own stay beside them, unless the person says otherwise.
    fireEvent.click(button("Use mine"));
    await waitFor(() => expect(ipc.takeOverMoods).toHaveBeenCalledExactlyOnceWith(false));
    await waitFor(() => expect(screen.queryByText("reading, cooking")).toBeNull());
    cleanup();

    await open();
    fireEvent.click(button("No, thanks"));
    cleanup();
    await open();
    expect(screen.queryByText("reading, cooking")).toBeNull();
  });

  it("changes names, order and what is offered", async () => {
    ipc.changeMoodChoices.mockResolvedValue(diary());
    await open();
    fireEvent.click(button("Change what you can pick…"));
    const dialog = within(screen.getByRole("dialog"));
    const word = dialog.getByLabelText("The name of mood 5 of 5");
    fireEvent.change(word, { target: { value: "Super" } });
    fireEvent.blur(word);
    expect(ipc.changeMoodChoices).toHaveBeenLastCalledWith({
      kind: "word",
      step: 5,
      name: "Super",
    });
    fireEvent.click(dialog.getByRole("button", { name: "Move Weather up" }));
    expect(ipc.changeMoodChoices).toHaveBeenLastCalledWith({
      kind: "move_group",
      id: "weather",
      up: true,
    });
    fireEvent.change(dialog.getByLabelText("Add to Weather"), { target: { value: "Snow" } });
    fireEvent.submit(dialog.getByLabelText("Add to Weather").closest("form")!);
    expect(ipc.changeMoodChoices).toHaveBeenLastCalledWith({
      kind: "add_activity",
      group: "weather",
      name: "Snow",
    });
    fireEvent.click(dialog.getByRole("button", { name: "Walk" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "Change Walk" })).getByRole("button", {
        name: "Remove",
      }),
    );
    expect(ipc.changeMoodChoices).toHaveBeenLastCalledWith({
      kind: "remove_activity",
      id: "did.walk",
    });
    fireEvent.click(dialog.getByRole("button", { name: /No longer offered/ }));
    fireEvent.click(dialog.getByRole("button", { name: "Chess" }));
    await act(async () => {});
    expect(ipc.changeMoodChoices).toHaveBeenLastCalledWith({ kind: "bring_back", id: "did.chess" });
  });

  it("puts a name back that PM refuses, and says why", async () => {
    ipc.changeMoodChoices.mockRejectedValue("There is one with this name already.");
    await open();
    fireEvent.click(button("Change what you can pick…"));
    const name = screen.getAllByLabelText<HTMLInputElement>("The name of this group")[0];
    fireEvent.change(name, { target: { value: "Weather" } });
    fireEvent.blur(name);
    await screen.findByText("There is one with this name already.");
    expect(name.value).toBe("What you did");
  });
});

describe("the daily question", () => {
  it("is off until somebody turns it on, and then comes at the time they set", async () => {
    await open();
    const on = screen.getByRole("switch", { name: "Ask me every day" });
    await waitFor(() => expect(on).toHaveProperty("disabled", false));
    expect(on.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(on);
    expect(ipc.setMoodReminder).toHaveBeenLastCalledWith("20:00");
    fireEvent.change(screen.getByLabelText("When PM asks how your day was"), {
      target: { value: "21:30" },
    });
    expect(ipc.setMoodReminder).toHaveBeenLastCalledWith("21:30");
    fireEvent.click(on);
    expect(ipc.setMoodReminder).toHaveBeenLastCalledWith(null);
  });
});
