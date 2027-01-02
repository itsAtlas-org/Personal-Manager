// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own list of people: who is at the event first, and what goes to the mod is what was ticked of each, to the frame
// that asked, and only when the button is pressed. Every person is invented.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BRITISH, setRegionLocale } from "../../kit/lib/region";
import type { ModEvent, ModPerson, ModPersonFact } from "../../lib/modsTypes";
import {
  ModPageHooksContext,
  type ModPageHooks,
  type ModSource,
  PEOPLE_MAX,
  readPeopleWanted,
} from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";

const modPeopleAt = vi.fn();
const modFindPeople = vi.fn();
const modHandPeople = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  modPeopleAt: (...args: unknown[]) => modPeopleAt(...args),
  modFindPeople: (...args: unknown[]) => modFindPeople(...args),
  modHandPeople: (...args: unknown[]) => modHandPeople(...args),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));

const REMEMBER: ModSource = { modId: "atlas.remember", name: "Remember", tier: "first" };
const EVENT: ModEvent = { uid: "review@example.com", start: "2026-12-03T10:00:00Z" };
const fact = (kind: ModPersonFact["kind"], value: string, title: string | null = null) => ({
  ...{ id: kind, kind, label: "", value, title, on: null },
});
const ada: ModPerson = {
  key: "a",
  name: "Ada Quist",
  facts: [
    fact("work", "Fennel Bikes", "Product lead"),
    fact("toYou", "colleague"),
    fact("notes", "Runs marathons."),
  ],
};
const bea: ModPerson = { key: "b", name: "Bea Lind", facts: [] };
const ola: ModPerson = { key: "o", name: "Ola Berg", facts: [fact("location", "Lisbon")] };

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  setRegionLocale(BRITISH);
  vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00") });
  modPeopleAt
    .mockReset()
    .mockResolvedValue({ title: "Design review", people: [ada, bea], others: ["Tom Reed"] });
  modFindPeople
    .mockReset()
    .mockImplementation(async (words: string) =>
      [ada, ola].filter((one) => one.name.toLowerCase().includes(words.toLowerCase())),
    );
  modHandPeople.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setRegionLocale(null);
});

async function ask(event: ModEvent | null = EVENT, session = "session-1") {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.pickPeople!(REMEMBER, session, event)));
  await act(async () => void vi.advanceTimersByTime(0));
  return opened;
}
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const tick = (name: RegExp) => fireEvent.click(box(name));
const wait = () => act(async () => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Hand over/ });
const press = (one: HTMLElement) => act(async () => one.click());
const named = (name: string) => screen.getByRole("button", { name });
const list = () => screen.queryByRole("dialog", { name: "Choose people" });
const lines = (group: string) =>
  within(screen.getByRole("region", { name: group }))
    .getAllByRole("checkbox")
    .map((b) => b.closest("label")?.textContent);
const search = async (words: string) => {
  fireEvent.change(screen.getByLabelText("Search by name or company"), {
    target: { value: words },
  });
  await act(async () => void vi.advanceTimersByTime(200));
};

describe("PM's list of people", () => {
  it("has who is at the event first, and hands over what is ticked of each", async () => {
    expect(await ask()).toBe(true);
    expect(modPeopleAt.mock.calls).toEqual([[EVENT]]);
    expect(lines("At “Design review”")).toEqual([
      "Ada QuistProduct lead, Fennel Bikes · Colleague",
      "Bea LindPM knows only the name",
      "Tom ReedNot in your contacts, so only the name",
    ]);
    // Somebody at the event isn't listed a second time.
    expect(lines("Your contacts")).toEqual(["Ola BergLisbon"]);

    tick(/^Ada Quist/);
    expect(box(/^Work/).checked).toBe(true);
    // Notes may say anything, so they wait for the person.
    expect(box(/^Your notes/).checked).toBe(false);
    tick(/^To you/);
    tick(/^Tom Reed/);
    expect(button().disabled).toBe(true);
    await wait();
    expect(button().textContent).toBe("Hand over 2");
    await press(button());
    expect(modHandPeople.mock.calls).toEqual([
      ["session-1", [{ key: "a", facts: ["work"] }], EVENT, ["Tom Reed"]],
    ]);
    expect(list()).toBeNull();
  });

  it("ticks everyone at the event with one press, and keeps whoever was found by name", async () => {
    await ask();
    await wait();
    await press(named("Tick everyone"));
    expect(button().textContent).toBe("Hand over 3");
    await press(named("Untick everyone"));
    expect(button().disabled).toBe(true);
    await search("ola");
    expect(modFindPeople.mock.lastCall).toEqual(["ola"]);
    tick(/^Ola Berg/);
    await search("nobody");
    expect(lines("Your contacts")).toEqual(["Ola BergLisbon", "Lives in Lisbon"]);
    tick(/^Ola Berg/);
    expect(screen.getByText("Nobody else has that name.")).toBeTruthy();
  });

  it("works without an event, with one that has gone, and with one that has only you", async () => {
    await ask(null);
    expect(modPeopleAt).not.toHaveBeenCalled();
    expect(lines("Your contacts")).toHaveLength(2);
    await press(named("Cancel"));
    modPeopleAt.mockResolvedValue(null);
    await ask();
    expect(screen.getByText(/^PM can't find that event any more/)).toBeTruthy();
    await press(named("Cancel"));
    modPeopleAt.mockResolvedValue({ title: "Dentist", people: [], others: [] });
    await ask();
    expect(screen.getByText(/^Nobody but you is on “Dentist”/)).toBeTruthy();
  });

  it("holds to the most", async () => {
    const others = Array.from({ length: PEOPLE_MAX + 1 }, (_, n) => `Guest ${n}`);
    modPeopleAt.mockResolvedValue({ title: "Fair", people: [], others });
    await ask();
    await wait();
    await press(named("Tick everyone"));
    expect(screen.getByText(new RegExp(`more than ${PEOPLE_MAX} in one go`))).toBeTruthy();
    expect(button().disabled).toBe(true);
  });

  it("tells the mod nothing when it is closed, and says when something fails", async () => {
    await ask();
    expect(await ask(EVENT, "session-2")).toBe(false);
    tick(/^Ada Quist/);
    await press(named("Cancel"));
    expect(modHandPeople).not.toHaveBeenCalled();
    modHandPeople.mockResolvedValue(false);
    await ask();
    tick(/^Bea Lind/);
    await wait();
    await press(button());
    expect(screen.getByText(/^Remember isn't open any more/)).toBeTruthy();
    await press(named("Cancel"));
    modPeopleAt.mockRejectedValue("The vault is locked.");
    await ask();
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
  });
});

it("an event is named by its uid and its start, and nothing else is one", () => {
  expect(readPeopleWanted({ event: EVENT })).toEqual(EVENT);
  expect(readPeopleWanted({ event: null })).toBeNull();
  for (const wrong of [{ uid: "a" }, { uid: 1, start: "x" }, { uid: "", start: "x" }]) {
    expect(() => readPeopleWanted({ event: wrong })).toThrow("not an event");
  }
});
