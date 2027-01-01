// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeping in touch (#1689) on the People tab: the list at the top, "Later", "+ Log", the choice on a
// record and for everyone ticked, and the hook that reads who it is time for. Everyone is invented.

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDateOnly } from "../../lib/format";
import type { Person, PersonRow, ReachOut } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  listPeople: vi.fn(),
  listLabels: vi.fn(),
  getPerson: vi.fn(),
  addInteraction: vi.fn(),
  keepInTouch: vi.fn(),
  putOffReaching: vi.fn(),
  peopleToReach: vi.fn(),
  listeners: [] as (() => void)[],
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async (h: () => void) => {
      ipc.listeners.push(h);
      return () => {};
    }),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});

import { ThemeProvider } from "../../theme";
import { PeopleView } from "./PeopleView";
import { ReachOutList } from "./ReachOutList";
import { useReachOut } from "./useReachOut";

const row = (id: number, name: string, over: Partial<PersonRow> = {}): PersonRow => ({
  id,
  uid: String(id).padStart(32, "0"),
  display_name: name,
  primary: null,
  company: null,
  labels: [],
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
  ...over,
});
const ADA = row(1, "Ada Example");
const BOB = row(2, "Bob Example");

const person = (over: Partial<Person> = {}) =>
  ({
    ...ADA,
    given_name: "Ada",
    middle_name: "",
    family_name: "Example",
    name_prefix: "",
    name_suffix: "",
    met_where: "",
    met_on: null,
    notes: "",
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-20T10:00:00Z",
    details: [],
    timeline: { entries: [], next: null },
    sources: [],
    projects: [],
    ...over,
  }) as unknown as Person;

const due = (r: PersonRow, over: Partial<ReachOut> = {}): ReachOut => ({
  id: r.id,
  uid: r.uid,
  display_name: r.display_name,
  every: "P6W",
  last: "2026-01-02",
  mail: false,
  due: "2026-02-13",
  ...over,
});

async function view(toReach: ReachOut[] = []) {
  render(
    <ThemeProvider>
      <PeopleView zone="Etc/UTC" toReach={toReach} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => {
  ipc.listeners.length = 0;
  ipc.listPeople.mockReset().mockResolvedValue([ADA, BOB]);
  ipc.listLabels.mockReset().mockResolvedValue([]);
  ipc.getPerson.mockReset().mockResolvedValue(person());
  ipc.addInteraction.mockReset().mockResolvedValue(1);
  ipc.keepInTouch.mockReset().mockResolvedValue(1);
  ipc.putOffReaching.mockReset().mockResolvedValue("2027-01-15");
  ipc.peopleToReach.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

const list = () => screen.getByRole("region", { name: "People to be in touch with" });

describe("the list at the top of the People tab", () => {
  it("isn't there while it is time for nobody", async () => {
    await view();
    expect(screen.queryByRole("region", { name: "People to be in touch with" })).toBeNull();
  });

  it("names them, with the last contact and how often", async () => {
    await view([due(ADA), due(BOB, { last: null, every: "P1M" })]);
    expect(within(list()).getByText("Time to be in touch with 2 people")).toBeTruthy();
    expect(within(list()).getByText(/^Last in touch .+ \(.+\) · every 6 weeks$/)).toBeTruthy();
    expect(within(list()).getByText("Nothing logged yet · every month")).toBeTruthy();
  });

  it("opens the person", async () => {
    await view([due(ADA)]);
    fireEvent.click(within(list()).getByRole("button", { name: "Ada Example" }));
    await screen.findByRole("region", { name: "Timeline" });
    expect(ipc.getPerson).toHaveBeenCalledWith(1);
  });

  it("logs a message unless another kind is chosen", async () => {
    await view([due(ADA)]);
    fireEvent.click(within(list()).getByRole("button", { name: "Log something with Ada Example" }));
    fireEvent.click(screen.getByRole("button", { name: "Log it" }));
    await waitFor(() => expect(ipc.addInteraction).toHaveBeenCalledTimes(1));
    expect(ipc.addInteraction.mock.calls[0][0]).toMatchObject({ kind: "message", people: [1] });
  });

  it("puts somebody off and says until when", async () => {
    await view([due(ADA)]);
    fireEvent.change(
      within(list()).getByRole("combobox", { name: "Ask again about Ada Example" }),
      { target: { value: "P2W" } },
    );
    expect(ipc.putOffReaching).toHaveBeenCalledWith(1, "P2W");
    expect(
      await screen.findByText(
        `PM asks again about Ada Example on ${formatDateOnly("2027-01-15")}.`,
      ),
    ).toBeTruthy();
  });

  it("starts with five of a long list", () => {
    const many = Array.from({ length: 8 }, (_, i) => due(row(i + 1, `Person ${i + 1}`)));
    const nothing = () => {};
    render(
      <ReachOutList
        people={many}
        today={new Date(2027, 0, 1)}
        onOpen={nothing}
        onLog={nothing}
        onLater={nothing}
      />,
    );
    expect(within(list()).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(5);
  });
});

describe("the choice on a record", () => {
  const box = () => screen.getByRole("combobox", { name: "Keep in touch" }) as HTMLSelectElement;
  async function openAda(over: Partial<Person> = {}) {
    ipc.getPerson.mockResolvedValue(person(over));
    await view();
    fireEvent.click(screen.getByText("Ada Example"));
    await screen.findByRole("region", { name: "Timeline" });
  }

  it("starts unset and sets a usual period", async () => {
    await openAda();
    expect(box().value).toBe("never");
    await act(async () => fireEvent.change(box(), { target: { value: "P6W" } }));
    expect(ipc.keepInTouch).toHaveBeenCalledWith([1], "P6W");
  });

  it("shows one of the user's own, when it is next, and takes it off", async () => {
    await openAda({ in_touch: { every: "P10D", last: null, mail: false, due: "2099-02-13" } });
    expect(box().selectedOptions[0].textContent).toBe("every 10 days");
    expect(screen.getByText("Next by 13-02-2099")).toBeTruthy();
    await act(async () => fireEvent.change(box(), { target: { value: "never" } }));
    expect(ipc.keepInTouch).toHaveBeenCalledWith([1], null);
  });

  it("says it was by mail, which the timeline may not show", async () => {
    await openAda({
      in_touch: { every: "P2W", last: "2020-12-29", mail: true, due: "2099-02-13" },
    });
    expect(screen.getByText(/^Last in touch by mail 29-12-2020 \(/)).toBeTruthy();
  });

  it("takes a number and a unit of one's own, and says what it can't take", async () => {
    await openAda();
    fireEvent.change(box(), { target: { value: "own" } });
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Every"), { target: { value: "0" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Give a whole number from 1 to 365.",
    );
    expect(ipc.keepInTouch).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Every"), { target: { value: "10" } });
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "D" } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Save" })));
    expect(ipc.keepInTouch).toHaveBeenCalledWith([1], "P10D");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("isn't offered for yourself or in Trash", async () => {
    // Your own record has a timeline only with something in it.
    const entry = { id: 9, kind: "call", on_date: "2026-11-12", note: "", others: [] };
    const timeline = { entries: [entry], next: null } as unknown as Person["timeline"];
    await openAda({ is_me: true, timeline });
    expect(screen.queryByRole("combobox", { name: "Keep in touch" })).toBeNull();
    cleanup();
    await openAda({ trashed_at: "2026-12-01T00:00:00Z" });
    expect(screen.queryByRole("combobox", { name: "Keep in touch" })).toBeNull();
  });
});

describe("everyone ticked", () => {
  it("gets it in one go, without yourself", async () => {
    ipc.listPeople.mockResolvedValue([ADA, BOB, row(3, "You Example", { is_me: true })]);
    await view();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 3" }));
    const bar = screen.getByRole("region", { name: "Selected people" });
    await act(async () =>
      fireEvent.change(within(bar).getByRole("combobox", { name: "Keep in touch" }), {
        target: { value: "P3M" },
      }),
    );
    expect(ipc.keepInTouch.mock.calls[0][0].sort()).toEqual([1, 2]);
    expect(ipc.keepInTouch.mock.calls[0][1]).toBe("P3M");
    expect(screen.getByText("Keep in touch with 2 people: every 3 months.")).toBeTruthy();
  });
});

describe("useReachOut", () => {
  const flush = () => act(async () => {});

  it("reads when the tab changes, on focus and when people change, and never behind a lock", async () => {
    ipc.peopleToReach.mockResolvedValue([due(ADA)]);
    const { result, rerender } = renderHook(({ on, v }) => useReachOut(on, v), {
      initialProps: { on: true, v: "focus" },
    });
    await flush();
    expect(result.current).toHaveLength(1);
    rerender({ on: true, v: "people" });
    await flush();
    expect(ipc.peopleToReach).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(ipc.peopleToReach).toHaveBeenCalledTimes(3);
    ipc.listeners.forEach((l) => l());
    await waitFor(() => expect(ipc.peopleToReach).toHaveBeenCalledTimes(4));

    rerender({ on: false, v: "people" });
    await flush();
    expect(result.current).toEqual([]);
    window.dispatchEvent(new Event("focus"));
    expect(ipc.peopleToReach).toHaveBeenCalledTimes(4);
  });

  it("drops an older answer that lands late and keeps the list when a read fails", async () => {
    let late: (r: ReachOut[]) => void = () => {};
    ipc.peopleToReach.mockReturnValueOnce(new Promise((r) => (late = r)));
    const { result, rerender } = renderHook(({ v }) => useReachOut(true, v), {
      initialProps: { v: "a" },
    });
    ipc.peopleToReach.mockResolvedValueOnce([due(BOB)]);
    rerender({ v: "b" });
    await flush();
    late([due(ADA)]);
    await flush();
    expect(result.current.map((p) => p.id)).toEqual([2]);
    ipc.peopleToReach.mockRejectedValueOnce("no");
    rerender({ v: "c" });
    await flush();
    expect(result.current.map((p) => p.id)).toEqual([2]);
  });
});
