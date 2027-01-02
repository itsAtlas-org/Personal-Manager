// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The People tab's list half (Contacts, slice 4a): the empty state, rows with their secondary line
// and chips, every filter, the remembered sort, search, ticking and ranges, the selection bar, Move
// to Trash with its Undo strip and Ctrl+Z, the Trash view's Restore and Delete now, the row menu and
// the one-shot reveal. Invented people only.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeopleFilter, PersonLabel, PersonRow } from "../../lib/types";

const store = vi.hoisted(() => ({
  rows: [] as unknown[],
  labels: [] as unknown[],
  results: [] as unknown[],
}));
const ipc = vi.hoisted(() => ({
  listPeople: vi.fn(),
  searchPeople: vi.fn(),
  listLabels: vi.fn(),
  listRelations: vi.fn(async (): Promise<string[][]> => []),
  relatePeople: vi.fn(async () => 1),
  starPeople: vi.fn(),
  trashPeople: vi.fn(),
  restorePeople: vi.fn(),
  deletePeopleNow: vi.fn(),
  labelPeople: vi.fn(),
  unlabelPeople: vi.fn(),
  createLabel: vi.fn(),
  deleteLabel: vi.fn(),
  undoDeleteLabel: vi.fn(),
  renameLabel: vi.fn(),
  previewLabelChange: vi.fn(),
  createPerson: vi.fn(),
  getPerson: vi.fn(),
  contactsGoogleStatus: vi.fn(),
  driveStatus: vi.fn(),
  oneDriveStatus: vi.fn(),
  pickVcardAndPreview: vi.fn(),
  changed: null as null | (() => void),
  // The tab has two readers of the change notice (the list and the duplicate snapshot): a test's
  // `changed()` reaches all of them, as the real event does.
  listeners: [] as (() => void)[],
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async (h: () => void) => {
      ipc.listeners.push(h);
      ipc.changed = () => ipc.listeners.forEach((f) => f());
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

import { PeopleView } from "./PeopleView";
import { ThemeProvider } from "../../theme";
import { ContextMenuHost } from "../ui/ContextMenuHost";
import { closeContextMenu } from "../../lib/contextMenu";

function person(id: number, name: string, over: Partial<PersonRow> = {}): PersonRow {
  return {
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
  };
}

const ATOP = (short: string) => ({ short, parent_id: null, inherit: true });
const LABELS: PersonLabel[] = [
  { id: 1, uid: "l1".padEnd(32, "0"), name: "Friends", people: 1, own: 1, ...ATOP("Friends") },
  { id: 2, uid: "l2".padEnd(32, "0"), name: "Climbing", people: 0, own: 0, ...ATOP("Climbing") },
];

const ADA = person(1, "Ada Example", {
  company: "Example Ltd",
  labels: [{ id: 1, name: "Friends" }],
  starred: true,
});
const BEN = person(2, "Ben Sample", { primary: "ben@example.com" });
const CAL = person(3, "Cal Placeholder");
const DEE = person(4, "Dee Invented");

/** What `listPeople` answers for a filter, from the four people above. */
function answer(filter: PeopleFilter): PersonRow[] {
  const all = store.rows as PersonRow[];
  if (filter === "Trash") return all.filter((r) => r.trashed_at);
  const live = all.filter((r) => !r.trashed_at);
  if (filter === "All") return live;
  if (filter === "Starred") return live.filter((r) => r.starred);
  if (filter === "Unlabelled") return live.filter((r) => r.labels.length === 0);
  if ("Relations" in filter)
    return live.filter((r) => r.relations?.some((v) => filter.Relations.includes(v)));
  // The tab itself never asks for a project's people: that is the project page's.
  if ("Project" in filter) return [];
  return live.filter((r) => r.labels.some((l) => l.id === filter.Label));
}

const ALL_PEOPLE = [ADA, BEN, CAL, DEE];

async function view(props: Partial<React.ComponentProps<typeof PeopleView>> = {}) {
  render(
    <ThemeProvider>
      <PeopleView {...props} />
      <ContextMenuHost />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const list = () => screen.getByRole("list", { name: /^People/ });
const names = () =>
  within(list())
    .getAllByRole("listitem")
    .map((li) => li.querySelector("[data-person-main]")?.firstElementChild?.textContent ?? "");
const rowOf = (name: string) => screen.getByText(name).closest("li")!;
const tick = (name: string, init: MouseEventInit = {}) =>
  fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` }), init);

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
  vi.clearAllMocks();
  localStorage.clear();
  store.rows = ALL_PEOPLE.map((p) => ({ ...p }));
  store.labels = LABELS;
  store.results = [];
  ipc.changed = null;
  ipc.listeners.length = 0;
  ipc.listPeople.mockImplementation(async (filter: PeopleFilter) => answer(filter));
  ipc.listLabels.mockImplementation(async () => store.labels);
  ipc.listRelations.mockImplementation(async () => []);
  ipc.searchPeople.mockImplementation(async () => store.results);
  ipc.starPeople.mockResolvedValue(1);
  ipc.trashPeople.mockImplementation(async (ids: number[]) => {
    for (const r of store.rows as PersonRow[])
      if (ids.includes(r.id)) r.trashed_at = "2026-11-26T10:00:00Z";
    return ids.length;
  });
  ipc.restorePeople.mockImplementation(async (ids: number[]) => {
    for (const r of store.rows as PersonRow[]) if (ids.includes(r.id)) r.trashed_at = null;
    return ids.length;
  });
  ipc.deletePeopleNow.mockImplementation(async (ids: number[]) => {
    store.rows = (store.rows as PersonRow[]).filter((r) => !ids.includes(r.id));
    return ids.length;
  });
  ipc.labelPeople.mockResolvedValue(1);
  ipc.unlabelPeople.mockResolvedValue(1);
  ipc.createLabel.mockResolvedValue(9);
  ipc.deleteLabel.mockImplementation(async (labelId: number) => {
    store.labels = (store.labels as PersonLabel[]).filter((l) => l.id !== labelId);
    for (const r of store.rows as PersonRow[]) r.labels = r.labels.filter((l) => l.id !== labelId);
    return `label-${labelId}`;
  });
  ipc.undoDeleteLabel.mockResolvedValue(undefined);
  ipc.renameLabel.mockResolvedValue(1);
  // Nothing but the label itself is renamed (what else can be is PeopleLabels.test.tsx's).
  ipc.previewLabelChange.mockImplementation(
    async (_id: number, change: { kind: string; name?: string }) => ({
      name: change.name ?? null,
      labels: change.kind === "delete" ? 0 : 1,
      sublabels: 0,
      staying: 0,
      accounts: [],
      clash: null,
    }),
  );
  // No Google Contacts account, and Google sign-in not set up, unless a test says otherwise.
  ipc.contactsGoogleStatus.mockResolvedValue([]);
  ipc.driveStatus.mockResolvedValue({ oauth_client_configured: false, accounts: [] });
  ipc.oneDriveStatus.mockResolvedValue({ oauth_client_configured: false, accounts: [] });
  // A stored person for whichever row is asked about: the record reads this, not the list's row.
  ipc.getPerson.mockImplementation(async (id: number) => {
    const r = (store.rows as PersonRow[]).find((x) => x.id === id)!;
    return {
      id: r.id,
      uid: r.uid,
      display_name: r.display_name,
      given_name: "",
      middle_name: "",
      family_name: "",
      name_prefix: "",
      name_suffix: "",
      birthday: null,
      met_where: "",
      met_on: null,
      notes: "",
      starred: r.starred,
      trashed_at: r.trashed_at,
      created_at: "2026-11-01T10:00:00Z",
      updated_at: "2026-11-20T10:00:00Z",
      details: [],
      labels: r.labels,
      last_met: null,
      timeline: { entries: [], next: null },
      sources: [],
      projects: [],
    };
  });
});

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
});

describe("the list", () => {
  it("says so when nobody is here, in the spec's words, Google clause and all", async () => {
    store.rows = [];
    await view({ onOpenContactsSettings: vi.fn() });
    expect(
      screen.getByText(
        "Nobody here yet. Add someone, import a vCard file from your phone or iCloud, or link Google, Apple or Outlook Contacts in Settings.",
      ),
    ).toBeTruthy();
    // Nobody to tick: no box that ticks everyone.
    expect(screen.queryByRole("checkbox", { name: /^Select all/ })).toBeNull();
  });

  it("leaves the Google clause out where Settings can't be opened", async () => {
    store.rows = [];
    await view();
    expect(
      screen.getByText(
        "Nobody here yet. Add someone, or import a vCard file from your phone or iCloud.",
      ),
    ).toBeTruthy();
  });

  it("leaves the Google clause out once an account is linked", async () => {
    store.rows = [];
    ipc.contactsGoogleStatus.mockResolvedValue([
      {
        provider: "google",
        email: "me@example.com",
        mode: "live",
        signed_in: true,
        needs_reconnect: false,
        sending: "off",
        links: 0,
        label_links: 0,
        paused_since: null,
        lists: { mode: "keep", copied: null },
      },
    ]);
    await view({ onOpenContactsSettings: vi.fn() });
    expect(
      screen.getByText(
        "Nobody here yet. Add someone, or import a vCard file from your phone or iCloud.",
      ),
    ).toBeTruthy();
  });

  it("shows a skeleton while the first read is out", async () => {
    let release: (rows: PersonRow[]) => void = () => {};
    ipc.listPeople.mockImplementationOnce(
      () => new Promise<PersonRow[]>((resolve) => (release = resolve)),
    );
    await view();
    expect(screen.getByRole("status", { name: "Reading your people" })).toBeTruthy();
    expect(screen.getByText("Reading your people…")).toBeTruthy();
    expect(screen.queryByRole("list", { name: /^People/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /^Select all/ })).toBeNull();
    await act(async () => release(ALL_PEOPLE.map((p) => ({ ...p }))));
    expect(screen.getByRole("checkbox", { name: "Select all 4" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Reading your people" })).toBeNull();
    expect(names()).toHaveLength(4);
  });

  it("says so when the read fails, and Try again reads it again", async () => {
    ipc.listPeople.mockRejectedValueOnce(new Error("boom"));
    await view();
    expect(screen.getByText("PM couldn't read your people just now.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {});
    expect(names()).toHaveLength(4);
    expect(screen.queryByText("PM couldn't read your people just now.")).toBeNull();
  });

  it("a failed write's message can be dismissed and goes when another filter is chosen", async () => {
    ipc.starPeople.mockRejectedValueOnce("PM couldn't star them.");
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Star Ben Sample" }));
    await act(async () => {});
    expect(screen.getByText("PM couldn't star them.")).toBeTruthy();
    // A write isn't repeated by a read's retry: the strip offers to go away instead.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("PM couldn't star them.")).toBeNull();

    ipc.starPeople.mockRejectedValueOnce("PM couldn't star them.");
    fireEvent.click(screen.getByRole("button", { name: "Star Ben Sample" }));
    await act(async () => {});
    expect(screen.getByText("PM couldn't star them.")).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "People filters" })).getByRole("button", {
        name: /^Starred/,
      }),
    );
    await act(async () => {});
    expect(screen.queryByText("PM couldn't star them.")).toBeNull();
  });

  it("draws each person with one secondary line, chips and a star", async () => {
    await view();
    expect(names()).toEqual(["Ada Example", "Ben Sample", "Cal Placeholder", "Dee Invented"]);
    // The company wins over an email; an email stands in without one; neither gives nothing.
    expect(within(rowOf("Ada Example")).getByText("Example Ltd")).toBeTruthy();
    expect(within(rowOf("Ben Sample")).getByText("ben@example.com")).toBeTruthy();
    expect(within(rowOf("Cal Placeholder")).queryByText(/@|Ltd/)).toBeNull();
    expect(within(rowOf("Ada Example")).getByText("Friends")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Star Ada Example" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Star Ben Sample" }).getAttribute("aria-pressed"),
    ).toBe("false");
    // It would redraw the pane behind the list as it scrolls; `LongRows` keeps a long list cheap.
    expect((rowOf("Ben Sample") as HTMLElement).style.contentVisibility).toBe("");
  });

  it("stars and unstars from the row", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Star Ben Sample" }));
    expect(ipc.starPeople).toHaveBeenCalledWith([2], true);
    fireEvent.click(screen.getByRole("button", { name: "Star Ada Example" }));
    expect(ipc.starPeople).toHaveBeenCalledWith([1], false);
  });

  it("re-reads the list when a change notice arrives", async () => {
    await view();
    const before = ipc.listPeople.mock.calls.length;
    (store.rows as PersonRow[]).push(person(5, "Eve Fictional"));
    await act(async () => {
      ipc.changed?.();
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(ipc.listPeople.mock.calls.length).toBeGreaterThan(before);
    expect(names()).toContain("Eve Fictional");
  });
});

describe("filters", () => {
  const pick = async (name: string) => {
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "People filters" })).getByRole("button", {
        name: new RegExp(`^${name}`),
      }),
    );
    await act(async () => {});
  };

  it("offers All, Starred, each label, Unlabelled and Trash, and each answers its own list", async () => {
    await view();
    const rail = within(screen.getByRole("navigation", { name: "People filters" }));
    // The filters, with each label's menu button beside it and "Add a label" under them all.
    expect(rail.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "All",
      "Starred",
      "Climbing0",
      "⋯",
      "Friends1",
      "⋯",
      "Unlabelled",
      "Trash",
      "Add a label",
    ]);

    await pick("Starred");
    expect(ipc.listPeople).toHaveBeenLastCalledWith("Starred", null, "First");
    expect(names()).toEqual(["Ada Example"]);

    await pick("Friends");
    expect(ipc.listPeople).toHaveBeenLastCalledWith({ Label: 1 }, null, "First");
    expect(names()).toEqual(["Ada Example"]);

    await pick("Unlabelled");
    expect(names()).toEqual(["Ben Sample", "Cal Placeholder", "Dee Invented"]);

    await pick("Climbing");
    expect(screen.getByText("Nobody has this label yet.")).toBeTruthy();

    await pick("All");
    expect(names()).toHaveLength(4);
  });

  it("offers relations to you once somebody has one, and sets them on those ticked", async () => {
    store.rows = [
      { ...ADA, relations: ["mum"] },
      { ...BEN, relations: ["friend", "colleague"] },
    ];
    ipc.listRelations.mockResolvedValue([["mum"], ["friend", "colleague"]]);
    ipc.relatePeople.mockResolvedValue(1);
    await view();
    const rail = within(screen.getByRole("list", { name: "Relation to you" }));
    expect(rail.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Family1",
      "Mum1",
      "Friends1",
      "Friend1",
      "Colleague1",
    ]);
    expect(within(rowOf("Ben Sample")).getByText("Friend · Colleague")).toBeTruthy();

    await pick("Mum");
    expect(ipc.listPeople).toHaveBeenLastCalledWith({ Relations: ["mum"] }, null, "First");
    // The name line, with the word beside the name.
    expect(names()).toEqual(["Ada ExampleMum"]);
    expect(screen.getByRole("region", { name: "Mum" })).toBeTruthy();

    await pick("All");
    tick("Ada Example");
    tick("Ben Sample");
    fireEvent.click(screen.getByRole("button", { name: "Relation" }));
    const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
    // Only one of the two is your mum.
    expect(box("Mum").indeterminate).toBe(true);
    fireEvent.click(box("Mum"));
    expect(ipc.relatePeople).toHaveBeenLastCalledWith([1, 2], "mum", true);
    fireEvent.change(screen.getByRole("textbox", { name: "Other relation" }), {
      target: { value: "Godmother" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(ipc.relatePeople).toHaveBeenLastCalledWith([1, 2], "Godmother", true);
    await act(async () => {});
  });

  it("never draws the last filter's people under the new one while its read is out or failed", async () => {
    await view();
    expect(names()).toHaveLength(4);
    let release: (rows: PersonRow[]) => void = () => {};
    ipc.listPeople.mockImplementationOnce(
      () => new Promise<PersonRow[]>((resolve) => (release = resolve)),
    );
    await pick("Trash");
    // Waiting: a skeleton, no rows, no Restore buttons on live people.
    expect(screen.getByRole("status", { name: "Reading your people" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: /^People/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Restore/ })).toBeNull();
    await act(async () => release([]));
    expect(screen.getByText("Trash is empty.")).toBeTruthy();

    // A failed read of the next filter shows its error and no rows from before.
    ipc.listPeople.mockRejectedValueOnce(new Error("boom"));
    await pick("Starred");
    expect(screen.getByText("PM couldn't read your people just now.")).toBeTruthy();
    expect(document.querySelectorAll("[data-person-id]")).toHaveLength(0);
    expect(screen.queryByRole("status", { name: "Reading your people" })).toBeNull();
  });
});

describe("sort", () => {
  it("remembers the choice on this device and asks the backend for it", async () => {
    await view();
    expect(ipc.listPeople).toHaveBeenLastCalledWith("All", null, "First");
    fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), {
      target: { value: "Last" },
    });
    await act(async () => {});
    expect(ipc.listPeople).toHaveBeenLastCalledWith("All", null, "Last");

    cleanup();
    await view();
    expect(ipc.listPeople).toHaveBeenLastCalledWith("All", null, "Last");
    expect((screen.getByRole("combobox", { name: "Sort by" }) as HTMLSelectElement).value).toBe(
      "Last",
    );
  });
});

describe("Starred first", () => {
  const box = () =>
    screen.queryByRole("checkbox", { name: "Starred first" }) as HTMLInputElement | null;

  beforeEach(() => {
    // Ada and Dee are starred: Dee comes up beside Ada, Ben and Cal keep their order after them.
    (store.rows as PersonRow[])[3].starred = true;
  });

  it("is off at first; ticked, it puts the starred people at the top with the sort kept in each group", async () => {
    await view();
    expect(box()!.checked).toBe(false);
    expect(names()).toEqual(["Ada Example", "Ben Sample", "Cal Placeholder", "Dee Invented"]);
    const reads = ipc.listPeople.mock.calls.length;
    fireEvent.click(box()!);
    expect(names()).toEqual(["Ada Example", "Dee Invented", "Ben Sample", "Cal Placeholder"]);
    // Drawn here, not asked of the backend: no read, and the sort it asks for is unchanged.
    expect(ipc.listPeople.mock.calls.length).toBe(reads);
    fireEvent.click(box()!);
    expect(names()).toEqual(["Ada Example", "Ben Sample", "Cal Placeholder", "Dee Invented"]);
  });

  it("is remembered on this device", async () => {
    await view();
    fireEvent.click(box()!);
    cleanup();
    await view();
    expect(box()!.checked).toBe(true);
    expect(names()).toEqual(["Ada Example", "Dee Invented", "Ben Sample", "Cal Placeholder"]);
  });

  it("is offered on All, Unlabelled and a label, and not on Starred or in Trash", async () => {
    (store.rows as PersonRow[])[3].labels = [{ id: 1, name: "Friends" }];
    await view();
    fireEvent.click(box()!);
    expect(box()).toBeTruthy();
    await pickFilter("Friends");
    expect(names()).toEqual(["Ada Example", "Dee Invented"]);
    expect(box()?.checked).toBe(true);
    await pickFilter("Unlabelled");
    expect(box()).toBeTruthy();
    await pickFilter("Starred");
    expect(box()).toBeNull();
    await pickFilter("Trash");
    expect(box()).toBeNull();
  });

  it("waits while a search is active: the results keep their own order", async () => {
    store.results = [BEN, { ...DEE, starred: true }];
    await view();
    fireEvent.click(box()!);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), {
      target: { value: "e" },
    });
    await waitFor(() => expect(names()).toEqual(["Ben Sample", "Dee Invented"]));
    expect(box()!.disabled).toBe(true);
  });

  it("Shift ranges and arrow keys walk the order drawn", async () => {
    await view();
    fireEvent.click(box()!);
    // Drawn: Ada, Dee, Ben, Cal. From Dee to Ben is those two, not Ben, Cal and Dee.
    tick("Dee Invented");
    tick("Ben Sample", { shiftKey: true });
    expect(
      within(screen.getByRole("region", { name: "Selected people" })).getByText("2 selected"),
    ).toBeTruthy();
    const dee = within(rowOf("Dee Invented")).getByText("Dee Invented").closest("button")!;
    dee.focus();
    fireEvent.keyDown(dee, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Ben Sample");
  });
});

describe("search", () => {
  it("calls searchPeople as you type, and clearing returns to the filter's list", async () => {
    store.results = [DEE];
    await view();
    const box = screen.getByRole("searchbox", { name: "Search people" });
    fireEvent.change(box, { target: { value: "dee" } });
    await waitFor(() => expect(ipc.searchPeople).toHaveBeenCalledWith("dee", expect.any(Number)));
    await waitFor(() => expect(names()).toEqual(["Dee Invented"]));

    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(names()).toHaveLength(4));
  });

  it("says when nobody matches", async () => {
    await view();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), {
      target: { value: "zzz" },
    });
    expect(await screen.findByText("Nobody matches “zzz”.")).toBeTruthy();
  });
});

describe("selecting several", () => {
  it("has a checkbox in each row's circle, ticks on click and counts the selection", async () => {
    await view();
    expect(screen.queryByRole("region", { name: "Selected people" })).toBeNull();
    tick("Ben Sample");
    const bar = screen.getByRole("region", { name: "Selected people" });
    expect(within(bar).getByText("1 selected")).toBeTruthy();
    tick("Cal Placeholder");
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    tick("Ben Sample");
    expect(within(bar).getByText("1 selected")).toBeTruthy();
    fireEvent.click(within(bar).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Selected people" })).toBeNull();
  });

  it("makes the checkbox reachable from the keyboard: one tab stop for the list's rows", async () => {
    await view();
    // The header's boxes (Select all, Starred first) are ordinary tab stops; the rows share one.
    const boxes = within(list()).getAllByRole("checkbox") as HTMLInputElement[];
    // Only the list's tab-stop row has its controls in the tab order; the rest are arrow-key reached.
    const stop = boxes.filter((b) => b.tabIndex === 0);
    expect(stop).toHaveLength(1);
    stop[0].focus();
    expect(document.activeElement).toBe(stop[0]);
  });

  it("draws every row's box beside its circle, with nothing to point at first", async () => {
    // jsdom paints nothing, so this pins the contract the CSS runs on: the box and the circle are
    // both in the row and neither is faded or swapped on hover or focus, ticked or not.
    await view();
    for (const name of ["Ada Example", "Ben Sample"]) {
      const row = rowOf(name);
      const box = within(row).getByRole("checkbox", { name: `Select ${name}` });
      const circle = row.querySelector("[aria-hidden]")!;
      // The box comes first, in its own column left of the circle.
      expect(box.compareDocumentPosition(circle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      for (const el of [box, circle, row]) expect(el.className).not.toMatch(/opacity|group/);
    }
    tick("Ben Sample");
    expect(within(rowOf("Ada Example")).getByText("AE").className).not.toMatch(/opacity/);
  });

  it("ticks everyone shown from the header's box, says how many, shows some as mixed, and clears", async () => {
    await view();
    const all = () => screen.getByRole("checkbox", { name: "Select all 4" }) as HTMLInputElement;
    expect(all().checked).toBe(false);
    expect(all().indeterminate).toBe(false);
    // A bare box says what it does when pointed at.
    expect(all().title).toBe("Select all 4");

    tick("Ben Sample");
    expect(all().checked).toBe(false);
    expect(all().indeterminate).toBe(true);

    fireEvent.click(all());
    const bar = () => screen.queryByRole("region", { name: "Selected people" });
    expect(within(bar()!).getByText("4 selected")).toBeTruthy();
    expect(all().checked).toBe(true);
    expect(all().indeterminate).toBe(false);
    for (const name of ["Ada Example", "Ben Sample", "Cal Placeholder", "Dee Invented"]) {
      expect(
        (screen.getByRole("checkbox", { name: `Select ${name}` }) as HTMLInputElement).checked,
      ).toBe(true);
    }

    // Everyone ticked: the box clears them all.
    fireEvent.click(all());
    expect(bar()).toBeNull();
    expect(all().checked).toBe(false);
  });

  it("ticks only who the list shows: a filter's people, or a search's results", async () => {
    await view();
    await pickFilter("Unlabelled");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 3" }));
    fireEvent.click(
      within(screen.getByRole("region", { name: "Selected people" })).getByRole("button", {
        name: "Star",
      }),
    );
    expect(ipc.starPeople).toHaveBeenLastCalledWith([2, 3, 4], true);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    store.results = [DEE, BEN];
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), {
      target: { value: "e" },
    });
    await waitFor(() => expect(names()).toEqual(["Dee Invented", "Ben Sample"]));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 2" }));
    const bar = within(screen.getByRole("region", { name: "Selected people" }));
    expect(bar.getByText("2 selected")).toBeTruthy();
    fireEvent.click(bar.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([4, 2]);
  });

  it("Shift-click ticks everyone between", async () => {
    await view();
    tick("Ada Example");
    tick("Dee Invented", { shiftKey: true });
    expect(
      within(screen.getByRole("region", { name: "Selected people" })).getByText("4 selected"),
    ).toBeTruthy();
  });

  it("stars everyone selected, or unstars when all are starred already", async () => {
    await view();
    tick("Ada Example");
    tick("Ben Sample");
    const bar = within(screen.getByRole("region", { name: "Selected people" }));
    fireEvent.click(bar.getByRole("button", { name: "Star" }));
    expect(ipc.starPeople).toHaveBeenCalledWith([1, 2], true);
  });

  it("labels everyone selected from the picker, and can make a new label", async () => {
    await view();
    tick("Ben Sample");
    tick("Cal Placeholder");
    const bar = within(screen.getByRole("region", { name: "Selected people" }));
    fireEvent.click(bar.getByRole("button", { name: "Label" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Climbing" }));
    expect(ipc.labelPeople).toHaveBeenCalledWith([2, 3], 2);

    fireEvent.click(screen.getByRole("button", { name: "New label…" }));
    const dialog = screen.getByRole("dialog", { name: "New label" });
    fireEvent.change(within(dialog).getByLabelText("Label name"), {
      target: { value: "Book club" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add label" }));
    await waitFor(() => expect(ipc.createLabel).toHaveBeenCalledWith("Book club"));
    await waitFor(() => expect(ipc.labelPeople).toHaveBeenCalledWith([2, 3], 9));
  });

  it("applies an existing label whose name differs only by accent, case or spacing", async () => {
    const name = "Café  club";
    store.labels = [{ id: 7, uid: "l7".padEnd(32, "0"), name, people: 0, own: 0, ...ATOP(name) }];
    await view();
    tick("Ben Sample");
    fireEvent.click(screen.getByRole("button", { name: "Label" }));
    fireEvent.click(screen.getByRole("button", { name: "New label…" }));
    const dialog = screen.getByRole("dialog", { name: "New label" });
    fireEvent.change(within(dialog).getByLabelText("Label name"), {
      target: { value: "cafe club" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add label" }));
    await waitFor(() => expect(ipc.labelPeople).toHaveBeenCalledWith([2], 7));
    expect(ipc.createLabel).not.toHaveBeenCalled();
  });
});

describe("Move to Trash", () => {
  it("shows an Undo strip, and Undo restores them", async () => {
    await view();
    tick("Ben Sample");
    fireEvent.click(
      within(screen.getByRole("region", { name: "Selected people" })).getByRole("button", {
        name: "Move to Trash",
      }),
    );
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([2]);
    expect(names()).not.toContain("Ben Sample");
    expect(screen.getByText("Moved Ben Sample to Trash.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Undo: Moved Ben Sample to Trash." }));
    await act(async () => {});
    expect(ipc.restorePeople).toHaveBeenCalledWith([2]);
    expect(names()).toContain("Ben Sample");
    expect(screen.queryByText("Moved Ben Sample to Trash.")).toBeNull();
  });

  it("Undo after the filter and the search changed re-reads with the current ones", async () => {
    await view();
    tick("Ben Sample");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), {
      target: { value: "Last" },
    });
    await act(async () => {});
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "People filters" })).getByRole("button", {
        name: /^Starred/,
      }),
    );
    await act(async () => {});
    ipc.listPeople.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Undo: Moved Ben Sample to Trash." }));
    await act(async () => {});
    // The read that follows is the Starred list in the Last sort, never the All/First of the click.
    expect(ipc.listPeople).toHaveBeenCalled();
    for (const call of ipc.listPeople.mock.calls) expect(call).toEqual(["Starred", null, "Last"]);
    expect(names()).toEqual(["Ada Example"]);
  });

  it("counts several in the strip", async () => {
    await view();
    tick("Ben Sample");
    tick("Cal Placeholder");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(screen.getByText("Moved 2 people to Trash.")).toBeTruthy();
  });

  it("Ctrl+Z presses the newest Undo, but not while typing in the search box", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Star Ben Sample" })); // not an undo
    tick("Cal Placeholder");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(screen.getByText("Moved Cal Placeholder to Trash.")).toBeTruthy();

    const box = screen.getByRole("searchbox", { name: "Search people" });
    box.focus();
    fireEvent.keyDown(box, { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(ipc.restorePeople).not.toHaveBeenCalled();
    expect(screen.getByText("Moved Cal Placeholder to Trash.")).toBeTruthy();

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(ipc.restorePeople).toHaveBeenCalledWith([3]);
    expect(screen.queryByText("Moved Cal Placeholder to Trash.")).toBeNull();
  });

  it("says in words when the move fails, and shows no Undo for it", async () => {
    ipc.trashPeople.mockRejectedValueOnce("PM couldn't move them just now.");
    await view();
    tick("Ben Sample");
    fireEvent.click(screen.getByRole("button", { name: "Move to Trash" }));
    await act(async () => {});
    expect(screen.getByText("PM couldn't move them just now.")).toBeTruthy();
    expect(screen.queryByText(/to Trash\.$/)).toBeNull();
  });
});

describe("the Trash view", () => {
  async function inTrash() {
    (store.rows as PersonRow[])[1].trashed_at = "2026-11-20T09:00:00Z";
    (store.rows as PersonRow[])[2].trashed_at = "2026-11-21T09:00:00Z";
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    await act(async () => {});
  }

  it("lists the trashed people with the 30-day line and Restore on each", async () => {
    await inTrash();
    expect(screen.getByText("People in Trash are deleted for good after 30 days.")).toBeTruthy();
    expect(names()).toEqual(["Ben Sample", "Cal Placeholder"]);
    expect(within(rowOf("Ben Sample")).getByText(/^In Trash since /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Star Ben Sample" })).toBeNull();
  });

  it("Restore brings one back and says how many came back", async () => {
    await inTrash();
    fireEvent.click(screen.getByRole("button", { name: "Restore Ben Sample" }));
    await act(async () => {});
    expect(ipc.restorePeople).toHaveBeenCalledWith([2]);
    expect(screen.getByText("1 person came back from Trash.")).toBeTruthy();
    expect(names()).toEqual(["Cal Placeholder"]);
  });

  it("Delete now asks first, deletes nothing on Cancel and deletes for good on confirm", async () => {
    await inTrash();
    tick("Ben Sample");
    fireEvent.click(screen.getByRole("button", { name: "Delete now…" }));
    let dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/can't be undone/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ipc.deletePeopleNow).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete now…" }));
    dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete for good" }));
    await waitFor(() => expect(ipc.deletePeopleNow).toHaveBeenCalledWith([2]));
    await waitFor(() => expect(names()).toEqual(["Cal Placeholder"]));
  });
});

describe("the row menu", () => {
  const rightClick = (el: Element) => fireEvent.contextMenu(el, { clientX: 5, clientY: 5 });

  it("opens for the row, named for the person, with Move to Trash last", async () => {
    await view();
    rightClick(rowOf("Ben Sample"));
    const menu = screen.getByRole("menu", { name: "Person Ben Sample" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .concat(
        within(menu).queryAllByRole("menuitemradio"),
        within(menu).queryAllByRole("menuitemcheckbox"),
      );
    expect(items.length).toBeGreaterThan(3);
    const plain = within(menu).getAllByRole("menuitem");
    expect(plain[plain.length - 1].textContent).toBe("Move to Trash");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Star" }));
    expect(ipc.starPeople).toHaveBeenCalledWith([2], true);
  });

  it("acts on the whole selection when the row is part of one", async () => {
    await view();
    tick("Ben Sample");
    tick("Cal Placeholder");
    rightClick(rowOf("Ben Sample"));
    expect(screen.getByRole("menu", { name: "People: 2 selected" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to Trash" }));
    await act(async () => {});
    expect(ipc.trashPeople).toHaveBeenCalledWith([2, 3]);
  });

  it("offers Restore and Delete now… for a row in Trash", async () => {
    (store.rows as PersonRow[])[1].trashed_at = "2026-11-20T09:00:00Z";
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    await act(async () => {});
    rightClick(rowOf("Ben Sample"));
    const menu = screen.getByRole("menu", { name: "Person Ben Sample" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Open", "Restore", "Delete now…"]);
  });

  it("leaves the system menu alone for a right-click inside the search box", async () => {
    await view();
    rightClick(screen.getByRole("searchbox", { name: "Search people" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("reveal", () => {
  it("selects the person, takes the reveal once and leaves a later visit alone", async () => {
    const taken = vi.fn();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await view({ reveal: { uid: BEN.uid, nonce: 1 }, onRevealTaken: taken });
    expect(taken).toHaveBeenCalledTimes(1);
    // The row is scrolled to, and it is Ben's.
    expect(scroll).toHaveBeenCalledTimes(1);
    expect((scroll.mock.contexts[0] as HTMLElement).dataset.personId).toBe("2");
    scroll.mockRestore();
    const open = within(list()).getAllByRole("button", { current: true });
    expect(open).toHaveLength(1);
    expect(open[0].textContent).toContain("Ben Sample");
    expect(screen.getByRole("region", { name: "Ben Sample" })).toBeTruthy();
  });

  it("scrolls to a person so far down that their row wasn't on the page yet", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const many = Array.from({ length: 300 }, (_, i) => person(100 + i, `Person ${1000 + i}`));
    (store.rows as PersonRow[]).push(...many);
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await view({ reveal: { uid: many[250].uid, nonce: 1 }, onRevealTaken: () => {} });
    expect(list().querySelectorAll("[data-person-id]").length).toBeLessThan(150);
    expect((scroll.mock.contexts[0] as HTMLElement).dataset.personId).toBe("350");
    scroll.mockRestore();
    vi.unstubAllGlobals();
  });

  it("opens the tab with nothing selected for a uid that names nobody", async () => {
    await view({ reveal: { uid: "f".repeat(32), nonce: 1 }, onRevealTaken: () => {} });
    expect(names()).toHaveLength(4);
    // (The filter rail's "All" is current too; only the list's rows count as open.)
    expect(list().querySelector("[aria-current='true']")).toBeNull();
    expect(screen.getByText("Nobody selected. Pick someone from the list.")).toBeTruthy();
    expect(screen.queryByText(/couldn't/)).toBeNull();
  });
});

describe("birthdays", () => {
  it("shows nothing when nobody has one coming, and a strip at the top of All when someone does", async () => {
    await view();
    expect(screen.queryByRole("region", { name: "Upcoming birthdays" })).toBeNull();
    cleanup();

    const now = new Date();
    const soon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
    const mm = String(soon.getMonth() + 1).padStart(2, "0");
    const dd = String(soon.getDate()).padStart(2, "0");
    // 29 February never lands on a non-leap "soon" here: a year-less date is valid either way.
    (store.rows as PersonRow[])[2].birthday = `--${mm}-${dd}`;
    await view();
    const strip = screen.getByRole("region", { name: "Upcoming birthdays" });
    expect(within(strip).getByText("Cal Placeholder")).toBeTruthy();
    expect(strip.textContent).toMatch(/Birthday \d{1,2} [A-Z][a-z]+/);
  });
});

const pickFilter = async (name: string) => {
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "People filters" })).getByRole("button", {
      name: new RegExp(`^${name}`),
    }),
  );
  await act(async () => {});
};

describe("adding a person", () => {
  it("opens the editor from + Add person, and the new person is selected and shown", async () => {
    await view();
    // From a narrower filter: the new person must still show, so the view goes back to everyone.
    await pickFilter("Starred");
    fireEvent.click(screen.getByRole("button", { name: "+ Add person" }));
    const dialog = screen.getByRole("dialog", { name: "Add a person" });
    fireEvent.change(within(dialog).getByLabelText("Given name"), { target: { value: "Eve" } });
    fireEvent.change(within(dialog).getByLabelText("Family name"), {
      target: { value: "Newcomer" },
    });
    ipc.createPerson.mockImplementation(async () => {
      (store.rows as PersonRow[]).push(person(5, "Eve Newcomer"));
      return 5;
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(async () => {});
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add a person" })).toBeNull());
    expect(ipc.createPerson).toHaveBeenCalledTimes(1);
    expect(names()).toContain("Eve Newcomer");
    expect(screen.getByRole("region", { name: "Eve Newcomer" })).toBeTruthy();
    expect(ipc.getPerson).toHaveBeenLastCalledWith(5);
  });

  it("selects the new person once the list shows them, even if a read before that lacked them", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "+ Add person" }));
    fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Eve" } });
    // The re-read after the write comes back without them (the write isn't visible yet).
    ipc.createPerson.mockResolvedValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => {});
    expect(names()).not.toContain("Eve");
    (store.rows as PersonRow[]).push(person(5, "Eve"));
    await act(async () => ipc.changed?.());
    await waitFor(() => expect(names()).toContain("Eve"));
    expect(screen.getByRole("region", { name: "Eve" })).toBeTruthy();
  });
});

describe("the record", () => {
  it("opens the person on the right when a row is clicked, and Edit opens the editor on them", async () => {
    await view();
    fireEvent.click(within(rowOf("Ben Sample")).getByText("Ben Sample"));
    await act(async () => {});
    expect(screen.getByRole("region", { name: "Ben Sample" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("dialog", { name: "Edit Ben Sample" })).toBeTruthy();
  });

  it("offers Edit… in the row menu, which opens the editor", async () => {
    await view();
    fireEvent.contextMenu(rowOf("Ben Sample"), { clientX: 5, clientY: 5 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit…" }));
    await act(async () => {});
    expect(ipc.getPerson).toHaveBeenCalledWith(2);
    expect(screen.getByRole("dialog", { name: "Edit Ben Sample" })).toBeTruthy();
  });

  it("puts a label on the open person from the record, and takes it off", async () => {
    await view();
    fireEvent.click(within(rowOf("Ada Example")).getByText("Ada Example"));
    await act(async () => {});
    const record = within(screen.getByRole("region", { name: "Ada Example" }));
    fireEvent.click(record.getByRole("button", { name: "Remove the label Friends" }));
    expect(ipc.unlabelPeople).toHaveBeenCalledWith([1], 1);
    fireEvent.click(record.getByRole("button", { name: "Add label" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Climbing" }));
    expect(ipc.labelPeople).toHaveBeenCalledWith([1], 2);
  });
});

describe("managing labels", () => {
  const optionsOf = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name: `Label options for ${name}` }));

  it("adds a label with nobody on it from the filter list", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Add a label" }));
    const dialog = screen.getByRole("dialog", { name: "New label" });
    fireEvent.change(within(dialog).getByLabelText("Label name"), {
      target: { value: "Book club" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add label" }));
    await waitFor(() => expect(ipc.createLabel).toHaveBeenCalledWith("Book club"));
    expect(ipc.labelPeople).not.toHaveBeenCalled();
  });

  it("says so when the label already exists, rather than quietly reusing it", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Add a label" }));
    const dialog = screen.getByRole("dialog", { name: "New label" });
    fireEvent.change(within(dialog).getByLabelText("Label name"), { target: { value: "friends" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add label" }));
    await waitFor(() =>
      expect(within(dialog).getByText("You already have a label with that name.")).toBeTruthy(),
    );
    expect(ipc.createLabel).not.toHaveBeenCalled();
  });

  it("renames a label", async () => {
    await view();
    optionsOf("Friends");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const dialog = screen.getByRole("dialog", { name: "Rename label" });
    const box = within(dialog).getByLabelText("Label name") as HTMLInputElement;
    expect(box.value).toBe("Friends");
    fireEvent.change(box, { target: { value: "Mates" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(ipc.renameLabel).toHaveBeenCalledWith(1, "Mates"));
  });

  it("asks before deleting a label, and deletes nothing on Cancel", async () => {
    await view();
    optionsOf("Friends");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete the label Friends?" });
    expect(within(dialog).getByText(/Nobody is deleted with it/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(ipc.deleteLabel).not.toHaveBeenCalled();
    expect(screen.queryByText("Deleted the label Friends.")).toBeNull();
  });

  /** Delete a label from its menu, once PM has read which accounts have it. */
  async function drop(name: string) {
    optionsOf(name);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Delete label" }));
    await act(async () => {});
  }

  it("deletes a label with an Undo strip, and Undo gives the backend its token back", async () => {
    await view();
    await drop("Friends");
    expect(ipc.deleteLabel).toHaveBeenCalledWith(1);
    const undo = () => screen.getByRole("button", { name: "Undo: Deleted the label Friends." });
    expect(undo()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Label options for Friends" })).toBeNull();

    fireEvent.click(undo());
    await act(async () => {});
    // Who had it, and its lists elsewhere, are the backend's to put back: nothing is made anew here.
    expect(ipc.undoDeleteLabel).toHaveBeenCalledWith("label-1");
    expect(ipc.createLabel).not.toHaveBeenCalled();
    expect(ipc.labelPeople).not.toHaveBeenCalled();
  });

  it("says so when a label can't be put back, and offers no Undo for one that had gone", async () => {
    await view();
    await drop("Friends");
    ipc.undoDeleteLabel.mockRejectedValueOnce("That label can't be put back any more.");
    fireEvent.click(screen.getByRole("button", { name: "Undo: Deleted the label Friends." }));
    await act(async () => {});
    expect(screen.getByText("That label can't be put back any more.")).toBeTruthy();

    ipc.deleteLabel.mockResolvedValueOnce(null);
    await drop("Climbing");
    expect(screen.getByText("Deleted the label Climbing.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  });

  it("leaves the label filter when the label it was showing is deleted", async () => {
    await view();
    await pickFilter("Friends");
    await drop("Friends");
    expect(names()).toHaveLength(4);
  });
});

describe("Import…", () => {
  const button = () => screen.getByRole("button", { name: "Import…" });
  const menu = () => screen.queryByRole("group", { name: "Import people" });
  const choices = () =>
    within(menu()!)
      .getAllByRole("button")
      .map((b) => b.textContent);
  async function openMenu() {
    fireEvent.click(button());
    await act(async () => {});
  }

  it("opens a menu under its button: a vCard file, and no Google where Settings can't be opened", async () => {
    await view();
    expect(button().getAttribute("aria-haspopup")).toBe("true");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    await openMenu();
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(choices()).toEqual([
      "From a vCard file…",
      "From a LinkedIn export…",
      "From an Instagram export…",
      "From a Snapchat export…",
      "From the mail you sent…",
    ]);
    // Nothing to ask Google about without a way to Settings.
    expect(ipc.driveStatus).not.toHaveBeenCalled();
  });

  it("sits right after its button, so Tab reaches it, and Escape closes it", async () => {
    await view({ onOpenContactsSettings: vi.fn() });
    await openMenu();
    // Inline, not portalled to the end of the page.
    expect(button().parentElement!.contains(menu())).toBe(true);
    expect(
      button().compareDocumentPosition(menu()!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu()).toBeNull();
  });

  it("offers to link Google Contacts, and lands on the Google group while its sign-in isn't set up", async () => {
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    await openMenu();
    expect(choices()).toEqual([
      "From a vCard file…",
      "From a LinkedIn export…",
      "From an Instagram export…",
      "From a Snapchat export…",
      "From the mail you sent…",
      "Link Google Contacts… Opens Settings",
      "Link Apple Contacts… Opens Settings",
      "Link Outlook Contacts… Opens Settings",
    ]);
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Google Contacts…/ }));
    await act(async () => {});
    expect(open).toHaveBeenCalledWith("sec-connectors-google");
    // A pick closes the menu.
    expect(menu()).toBeNull();
  });

  it("lands on Apple's Contacts block, with nothing to set up first", async () => {
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    await openMenu();
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Apple Contacts…/ }));
    expect(open).toHaveBeenCalledWith("sec-connectors-apple-contacts");
    expect(menu()).toBeNull();
  });

  it("lands on the Microsoft group, and on Outlook Contacts once its own sign-in is set up", async () => {
    // Google's being set up says nothing about Microsoft's.
    ipc.driveStatus.mockResolvedValue({ oauth_client_configured: true, accounts: [] });
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    const pick = async () => {
      await openMenu();
      fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Outlook Contacts…/ }));
      await act(async () => {});
    };
    await pick();
    expect(open).toHaveBeenLastCalledWith("sec-connectors-microsoft");
    ipc.oneDriveStatus.mockResolvedValue({ oauth_client_configured: true, accounts: [] });
    await pick();
    expect(open).toHaveBeenLastCalledWith("sec-connectors-outlook-contacts");
  });

  it("lands on the Contacts block once Google sign-in is set up", async () => {
    ipc.driveStatus.mockResolvedValue({ oauth_client_configured: true, accounts: [] });
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    await openMenu();
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Google Contacts…/ }));
    await act(async () => {});
    expect(open).toHaveBeenCalledWith("sec-connectors-contacts");
  });

  it("names Google Contacts' settings, not a link, once an account is linked", async () => {
    ipc.contactsGoogleStatus.mockResolvedValue([
      {
        provider: "google",
        email: "me@example.com",
        mode: "live",
        signed_in: true,
        needs_reconnect: false,
        sending: "off",
        links: 2,
        label_links: 0,
        paused_since: null,
        lists: { mode: "keep", copied: null },
      },
    ]);
    ipc.driveStatus.mockResolvedValue({ oauth_client_configured: true, accounts: [] });
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    await openMenu();
    expect(choices()).toEqual([
      "From a vCard file…",
      "From a LinkedIn export…",
      "From an Instagram export…",
      "From a Snapchat export…",
      "From the mail you sent…",
      "Google Contacts settings… Opens Settings",
      "Link Apple Contacts… Opens Settings",
      "Link Outlook Contacts… Opens Settings",
    ]);
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Google Contacts settings…/ }));
    await act(async () => {});
    expect(open).toHaveBeenCalledWith("sec-connectors-contacts");
  });

  it("waits for the sign-in read when the pick beats it, rather than using an old answer", async () => {
    let release: (s: { oauth_client_configured: boolean; accounts: [] }) => void = () => {};
    ipc.driveStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    fireEvent.click(button());
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Google Contacts…/ }));
    expect(open).not.toHaveBeenCalled();
    await act(async () => release({ oauth_client_configured: true, accounts: [] }));
    expect(open).toHaveBeenCalledWith("sec-connectors-contacts");
  });

  it("hands focus back to Import… when the vCard dialog opens, so closing it lands there", async () => {
    // A cancelled picker closes the dialog at once.
    ipc.pickVcardAndPreview.mockResolvedValue(null);
    await view();
    await openMenu();
    fireEvent.click(within(menu()!).getByRole("button", { name: /^From a vCard file…/ }));
    await act(async () => {});
    expect(ipc.pickVcardAndPreview).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("lands on the Google group when the sign-in can't be read", async () => {
    ipc.driveStatus.mockRejectedValue("PM couldn't read that.");
    const open = vi.fn();
    await view({ onOpenContactsSettings: open });
    await openMenu();
    fireEvent.click(within(menu()!).getByRole("button", { name: /^Link Google Contacts…/ }));
    await act(async () => {});
    expect(open).toHaveBeenCalledWith("sec-connectors-google");
  });
});

describe("Add a person, asked for from the palette", () => {
  it("starts at the name, as + Add person does, not at Cancel", async () => {
    await view({ add: { name: "Ada Example", nonce: 1 } });
    expect(document.activeElement).toBe(screen.getByDisplayValue("Ada Example"));
    cleanup();
    await view();
    fireEvent.click(screen.getByRole("button", { name: /Add person/ }));
    expect(document.activeElement).toBe(screen.getByLabelText("Given name"));
  });

  it("opens the same dialog with the name in it, once, and asks before dropping it", async () => {
    const taken = vi.fn();
    await view({ add: { name: "Ada Example", nonce: 1 }, onAddTaken: taken });
    const dialog = screen.getByRole("dialog", { name: "Add a person" });
    expect(within(dialog).getByDisplayValue("Ada Example")).toBeTruthy();
    expect(taken).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Throw away" })).toBeTruthy();
    expect(ipc.createPerson).not.toHaveBeenCalled();
  });
});

describe("somebody a record names", () => {
  it("opens them, out of a filter they aren't in, with focus on their row", async () => {
    const stored = ipc.getPerson.getMockImplementation()!;
    ipc.getPerson.mockImplementation(async (id: number) => ({
      ...(await stored(id)),
      related_to: [{ id: BEN.id, name: "Ben Sample", label: "Sister", is_me: false }],
    }));
    await view();
    await pickFilter("Starred");
    expect(names()).toEqual(["Ada Example"]);
    fireEvent.click(rowOf("Ada Example").querySelector("[data-person-main]")!);
    await act(async () => {});
    const name = screen.getByRole("button", { name: "Ben Sample" });
    name.focus();
    fireEvent.click(name);
    await act(async () => {});
    expect(names()).toHaveLength(4);
    expect(screen.getByRole("heading", { name: "Ben Sample" })).toBeTruthy();
    expect(document.activeElement?.closest("li")?.textContent).toContain("Ben Sample");
  });
});
