// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Labels under labels on the People tab: the sidebar's folds and counts, a label's menu and what each of
// its dialogs says before anything changes, dragging one label onto another, the picker, the chips, and
// the offer to add the people of the labels below. Invented people only.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LabelChange,
  LabelChangePreview,
  PeopleFilter,
  PersonLabel,
  PersonRow,
} from "../../lib/types";

const store = vi.hoisted(() => ({
  rows: [] as unknown[],
  labels: [] as unknown[],
  accounts: [] as unknown[],
}));
const ipc = vi.hoisted(() => ({
  listPeople: vi.fn(),
  listLabels: vi.fn(),
  getPerson: vi.fn(),
  labelPeople: vi.fn(),
  unlabelPeople: vi.fn(),
  createLabel: vi.fn(),
  renameLabel: vi.fn(),
  moveLabel: vi.fn(),
  deleteLabel: vi.fn(),
  labelInherits: vi.fn(),
  previewLabelChange: vi.fn(),
  countPeopleBelowLabel: vi.fn(),
  addPeopleBelowLabel: vi.fn(),
  googleAccountsOfLabel: vi.fn(),
  contactsGoogleStatus: vi.fn(),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async () => () => {}),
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

import { INHERIT_WORDS } from "../../lib/labelMenu";
import { closeContextMenu } from "../../lib/contextMenu";
import { ThemeProvider } from "../../theme";
import { ContextMenuHost } from "../ui/ContextMenuHost";
import { PeopleView } from "./PeopleView";

const label = (
  id: number,
  name: string,
  parent_id: number | null = null,
  over: Partial<PersonLabel> = {},
): PersonLabel => ({
  id,
  uid: String(id).padStart(32, "0"),
  name,
  short: parent_id === null ? name : name.slice(name.lastIndexOf("/") + 1),
  parent_id,
  inherit: true,
  people: 0,
  own: 0,
  ...over,
});

// As the backend sends them, by whole name.
const FRIENDS = label(1, "Friends", null, { people: 3, own: 1 });
const UNI = label(2, "Friends/University", 1, { people: 2, own: 1 });
const UNI_PHOTO = label(3, "Friends/University/Photography", 2, { people: 1, own: 1 });
const WORK = label(4, "Work", null, { people: 1 });
const WORK_PHOTO = label(5, "Work/Photography", 4, { people: 1, own: 1 });
const LABELS = [FRIENDS, UNI, UNI_PHOTO, WORK, WORK_PHOTO];

const person = (id: number, name: string, labels: PersonLabel[] = []): PersonRow => ({
  id,
  uid: String(id).padStart(32, "0"),
  display_name: name,
  primary: null,
  company: null,
  labels: labels.map((l) => ({ id: l.id, name: l.name })),
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
});

const says = (over: Partial<LabelChangePreview> = {}): LabelChangePreview => ({
  name: "x",
  labels: 1,
  sublabels: 0,
  staying: 0,
  accounts: [],
  clash: null,
  ...over,
});

const ME = "me@example.org";
const linked = (provider: string) => ({
  provider,
  email: ME,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "on",
  links: 1,
  label_links: 1,
  paused_since: null,
  lists: { mode: "keep", copied: null },
});

async function view() {
  render(
    <ThemeProvider>
      <PeopleView />
      <ContextMenuHost />
    </ThemeProvider>,
  );
  await settle();
}
const settle = () => act(async () => {});

const rail = () => screen.getByRole("navigation", { name: "People filters" });
const rowOf = (l: PersonLabel) => rail().querySelector<HTMLElement>(`[data-label-drop="${l.id}"]`);
const main = (l: PersonLabel) => rowOf(l)!.querySelector<HTMLElement>("[data-label-main]")!;
const drawn = () =>
  [...rail().querySelectorAll("[data-label-main]")].map((b) => b.firstElementChild?.textContent);
const fold = (name: string) => screen.getByRole("button", { name: `Labels under ${name}` });
const more = (name: string) => screen.getByRole("button", { name: `Label options for ${name}` });
/** Open a label's menu from its ⋯ button and choose an item. */
const choose = (name: string, item: string) => {
  fireEvent.click(more(name));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
};
const press = async (name: string, at: HTMLElement) => {
  fireEvent.click(within(at).getByRole("button", { name }));
  await settle();
};
const type = (at: HTMLElement, name: string, value: string) =>
  fireEvent.change(within(at).getByLabelText(name), { target: { value } });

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
  store.labels = LABELS;
  store.accounts = [];
  store.rows = [
    person(1, "Ada Example", [UNI_PHOTO, WORK_PHOTO]),
    person(2, "Ben Sample", [UNI]),
    person(3, "Ramit", [FRIENDS]),
    person(4, "Dee Invented"),
  ];
  ipc.listPeople.mockImplementation(async (filter: PeopleFilter) => {
    const rows = store.rows as PersonRow[];
    if (typeof filter !== "object") return rows;
    // The label with those below, as the backend answers.
    const under = (id: number): number[] => [
      id,
      ...(store.labels as PersonLabel[])
        .filter((l) => l.parent_id === id)
        .flatMap((l) => under(l.id)),
    ];
    const ids = under((filter as { Label: number }).Label);
    return rows.filter((r) => r.labels.some((l) => ids.includes(l.id)));
  });
  ipc.listLabels.mockImplementation(async () => store.labels);
  ipc.getPerson.mockResolvedValue(null);
  ipc.contactsGoogleStatus.mockImplementation(async () => store.accounts);
  ipc.googleAccountsOfLabel.mockResolvedValue([]);
  ipc.previewLabelChange.mockResolvedValue(says());
  ipc.countPeopleBelowLabel.mockResolvedValue(0);
  ipc.addPeopleBelowLabel.mockResolvedValue([]);
  ipc.createLabel.mockResolvedValue(9);
  ipc.moveLabel.mockResolvedValue(undefined);
  ipc.renameLabel.mockResolvedValue(undefined);
  ipc.labelInherits.mockResolvedValue(undefined);
  ipc.labelPeople.mockResolvedValue(1);
  ipc.unlabelPeople.mockResolvedValue(1);
  ipc.deleteLabel.mockImplementation(async (id: number) => {
    store.labels = (store.labels as PersonLabel[]).filter((l) => l.id !== id);
    return `label-${id}`;
  });
});

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
  vi.restoreAllMocks();
});

describe("the sidebar", () => {
  it("draws each label under its parent by its own name, with the whole path as its title", async () => {
    await view();
    expect(drawn()).toEqual(["Friends", "University", "Photography", "Work", "Photography"]);
    expect(main(UNI_PHOTO).title).toBe("Friends/University/Photography");
    // The count is of the label with those below.
    expect(main(FRIENDS).textContent).toBe("Friends3");
    // In a step for each label it is under.
    expect([FRIENDS, UNI, UNI_PHOTO].map((l) => rowOf(l)!.style.paddingInlineStart)).toEqual([
      "0rem",
      "0.5rem",
      "1rem",
    ]);
  });

  it("keeps a label deep down, or with a long name, inside the column", async () => {
    const deep: PersonLabel[] = [label(1, "A")];
    for (let i = 2; i <= 9; i++)
      deep.push(label(i, `${deep[i - 2].name}/${"long".repeat(20)}`, i - 1));
    store.labels = deep;
    await view();
    const last = deep[8];
    expect(rowOf(last)!.style.paddingInlineStart).toBe("2rem");
    expect(main(last).className).toContain("min-w-0");
    expect(main(last).firstElementChild?.className).toContain("truncate");
  });

  it("shows everyone in a label and in those below, under its whole path", async () => {
    await view();
    fireEvent.click(main(UNI));
    await settle();
    expect(ipc.listPeople).toHaveBeenLastCalledWith({ Label: 2 }, null, "First");
    // Seen by the label's own name, which a long path would be cut short before.
    const heading = screen.getByRole("heading", { name: "Friends/University" });
    expect(heading.title).toBe("Friends/University");
    expect(heading.querySelector("[aria-hidden]")?.textContent).toBe("University");
    expect(screen.getByText("Ada Example")).toBeTruthy();
    expect(screen.getByText("Ben Sample")).toBeTruthy();
    expect(screen.queryByText("Ramit")).toBeNull();
  });

  it("folds a label, only where some are under it, and remembers it on this computer", async () => {
    await view();
    expect(
      screen.queryByRole("button", { name: "Labels under Friends/University/Photography" }),
    ).toBeNull();
    expect(fold("Friends").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fold("Friends"));
    expect(fold("Friends").getAttribute("aria-expanded")).toBe("false");
    expect(drawn()).toEqual(["Friends", "Work", "Photography"]);

    cleanup();
    await view();
    expect(drawn()).toEqual(["Friends", "Work", "Photography"]);
    fireEvent.click(fold("Friends"));
    expect(drawn()).toHaveLength(5);
  });

  it("never hides the label being shown, or those it is under", async () => {
    await view();
    fireEvent.click(main(UNI_PHOTO));
    await settle();
    fireEvent.click(fold("Friends"));
    expect(drawn()).toEqual(["Friends", "University", "Photography", "Work", "Photography"]);
    fireEvent.click(main(WORK));
    await settle();
    expect(drawn()).toEqual(["Friends", "Work", "Photography"]);
  });

  it("points no arrow down at labels that aren't drawn, and opens them all the same", async () => {
    await view();
    fireEvent.click(main(UNI));
    await settle();
    fireEvent.click(fold("Friends"));
    // University is drawn for being the one shown; the label under it is folded away with the rest.
    expect(drawn()).toEqual(["Friends", "University", "Work", "Photography"]);
    expect(fold("Friends/University").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold("Friends/University"));
    expect(drawn()).toEqual(["Friends", "University", "Photography", "Work", "Photography"]);
    expect(fold("Friends/University").getAttribute("aria-expanded")).toBe("true");
  });

  it("is as wide with no label under another as with some, and clear of the floating scrollbar", async () => {
    await view();
    const width = () => rail().closest("aside")!.className;
    const nested = width();
    // (What it is for, a press that the bar would take, only the running app can show.)
    expect(rail().className).toContain("pr-[24px]");
    cleanup();
    store.labels = [FRIENDS, WORK];
    await view();
    expect(width()).toBe(nested);
  });
});

describe("a label's menu", () => {
  it("is the same from the ⋯ button and from a right-click on its row", async () => {
    await view();
    const items = () =>
      [
        ...screen
          .getByRole("menu", { name: "Label Friends/University" })
          .querySelectorAll<HTMLElement>("[data-label]"),
      ].map((el) => el.dataset.label);
    const all = ["New sublabel…", "Rename…", "Put under…", INHERIT_WORDS, "Delete…"];
    fireEvent.click(more("Friends/University"));
    expect(items()).toEqual(all);
    act(() => closeContextMenu());
    fireEvent.contextMenu(main(UNI));
    expect(items()).toEqual(all);
  });

  it("takes focus when opened from the keyboard, and gives it back on Escape", async () => {
    await view();
    // Enter on a button is a click with no presses counted.
    fireEvent.click(more("Friends"), { detail: 0 });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "New sublabel…" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more("Friends"));
  });

  it.each([
    ["Rename…", "Rename label"],
    ["New sublabel…", "New label under Friends"],
    ["Put under…", "Put Friends under…"],
    ["Delete…", "Delete the label Friends?"],
  ])("gives focus back to the ⋯ button when %s is cancelled", async (item, title) => {
    await view();
    choose("Friends", item);
    await settle();
    expect(screen.getByRole("dialog", { name: title }).contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more("Friends"));
  });

  it("moves focus to the next label once one is deleted, and to Add a label after the last", async () => {
    store.labels = [FRIENDS, WORK];
    await view();
    choose("Friends", "Delete…");
    await settle();
    await press("Delete label", screen.getByRole("dialog"));
    expect(rowOf(FRIENDS)).toBeNull();
    expect(document.activeElement).toBe(main(WORK));

    choose("Work", "Delete…");
    await settle();
    await press("Delete label", screen.getByRole("dialog"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a label" }));
  });

  it("makes a sublabel under the label, opening its fold", async () => {
    await view();
    fireEvent.click(fold("Work"));
    choose("Work", "New sublabel…");
    const dialog = screen.getByRole("dialog", { name: "New label under Work" });
    type(dialog, "Label name", "Lunch");
    store.labels = [...LABELS, label(9, "Work/Lunch", 4)];
    await press("Add label", dialog);
    expect(ipc.createLabel).toHaveBeenCalledWith("Lunch", 4);
    expect(drawn()).toContain("Lunch");
  });
});

describe("what a change also renames is said first", () => {
  beforeEach(() => {
    store.accounts = [linked("google"), linked("icloud")];
  });
  const lists = (provider: string, n: number, sending = true, account = ME) => ({
    provider,
    account,
    lists: n,
    sending,
  });

  it("renames a sublabel by its own name, after saying what goes with it", async () => {
    ipc.previewLabelChange.mockResolvedValue(
      says({ labels: 2, accounts: [lists("google", 2), lists("icloud", 2)] }),
    );
    await view();
    choose("Friends/University", "Rename…");
    const dialog = screen.getByRole("dialog", { name: "Rename label" });
    expect((within(dialog).getByLabelText("Label name") as HTMLInputElement).value).toBe(
      "University",
    );
    type(dialog, "Label name", "Uni");
    await press("Rename", dialog);
    expect(ipc.previewLabelChange).toHaveBeenCalledWith(2, { kind: "rename", name: "Uni" });
    expect(
      within(dialog).getByText(
        "This also renames 1 label below it, and 4 lists in Google Contacts and iCloud Contacts.",
      ),
    ).toBeTruthy();
    expect(ipc.renameLabel).not.toHaveBeenCalled();
    const go = within(dialog).getByRole("button", { name: "Rename them all" });
    expect(document.activeElement).toBe(go);
    fireEvent.click(go);
    await settle();
    expect(ipc.renameLabel).toHaveBeenCalledWith(2, "Uni");
    expect(document.activeElement).toBe(more("Friends/University"));
  });

  it("asks about each name afresh", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ labels: 3 }));
    await view();
    choose("Friends", "Rename…");
    const dialog = screen.getByRole("dialog");
    type(dialog, "Label name", "Mates");
    await press("Rename", dialog);
    type(dialog, "Label name", "Pals");
    expect(within(dialog).queryByText(/also renames/)).toBeNull();
    await press("Rename", dialog);
    expect(ipc.renameLabel).not.toHaveBeenCalled();
    expect(ipc.previewLabelChange).toHaveBeenLastCalledWith(1, { kind: "rename", name: "Pals" });
  });

  it("says a list is renamed even when no other label is", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ accounts: [lists("icloud", 1)] }));
    await view();
    choose("Work/Photography", "Rename…");
    const dialog = screen.getByRole("dialog");
    type(dialog, "Label name", "Pictures");
    await press("Rename", dialog);
    expect(within(dialog).getByText("This also renames 1 list in iCloud Contacts.")).toBeTruthy();
    expect(ipc.renameLabel).not.toHaveBeenCalled();
    await press("Rename both", dialog);
    expect(ipc.renameLabel).toHaveBeenCalledWith(5, "Pictures");
  });

  it("takes an Enter held down for one answer in the name dialog", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ labels: 2 }));
    await view();
    choose("Friends/University", "Rename…");
    const dialog = within(screen.getByRole("dialog"));
    // (`fireEvent` says false where the browser would do nothing more with the key.)
    const enter = (el: HTMLElement, repeat: boolean) =>
      fireEvent.keyDown(el, { key: "Enter", repeat });
    const box = dialog.getByLabelText("Label name");
    expect([enter(box, true), enter(box, false)]).toEqual([false, true]);
    fireEvent.click(dialog.getByRole("button", { name: "Rename" }));
    await settle();
    const go = dialog.getByRole("button", { name: "Rename them all" });
    expect([enter(go, true), enter(go, false)]).toEqual([false, true]);
  });

  it("names the label that has the name already, and changes nothing", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ clash: "Work/University/Photography" }));
    await view();
    choose("Friends", "Rename…");
    const dialog = screen.getByRole("dialog");
    type(dialog, "Label name", "Work");
    await press("Rename", dialog);
    const taken = "There is already a label called Work/University/Photography.";
    expect(within(dialog).getByText(taken)).toBeTruthy();
    expect(ipc.renameLabel).not.toHaveBeenCalled();
    // It was about that name, not the next one.
    type(dialog, "Label name", "Works");
    expect(within(dialog).queryByText(taken)).toBeNull();
  });

  it("puts a label under another, or back at the top, saying what that renames as each is picked", async () => {
    ipc.previewLabelChange.mockImplementation(async (_id: number, change: LabelChange) =>
      says(
        change.kind === "move" && change.parent_id === 4
          ? { labels: 2, accounts: [lists("icloud", 1, false)] }
          : {},
      ),
    );
    await view();
    choose("Friends/University", "Put under…");
    const dialog = screen.getByRole("dialog", { name: "Put Friends/University under…" });
    const options = within(dialog).getAllByRole("radio");
    // Not itself, not one below it, not where it is.
    expect(options.map((r) => r.closest("label")?.textContent)).toEqual([
      "Top level",
      "Work",
      "Work/Photography",
    ]);
    const put = () =>
      within(dialog).getByRole<HTMLButtonElement>("button", { name: "Put it there" });
    expect(put().disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("radio", { name: "Work" }));
    await settle();
    expect(
      within(dialog).getByText(
        "This also renames 1 label below it. 1 list in iCloud Contacts keeps its old name until PM sends changes there.",
      ),
    ).toBeTruthy();
    fireEvent.click(put());
    await settle();
    expect(ipc.moveLabel).toHaveBeenCalledWith(2, 4);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more("Friends/University"));
  });

  it("says a clash in Put under…, and won't go ahead", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ clash: "Work/Photography" }));
    await view();
    choose("Friends/University/Photography", "Put under…");
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Work" }));
    await settle();
    expect(
      within(dialog).getByText("There is already a label called Work/Photography."),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>("button", { name: "Put it there" }).disabled,
    ).toBe(true);
  });

  it("undoes a move by putting the label back where it was", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    await view();
    choose("Friends/University", "Put under…");
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Work" }));
    await settle();
    await press("Put it there", dialog);
    fireEvent.click(screen.getByRole("button", { name: "Undo: University is now under Work." }));
    await settle();
    expect(ipc.moveLabel).toHaveBeenLastCalledWith(2, 1);
  });

  it.each([
    [
      "its old parent has been deleted",
      () => {
        store.labels = (store.labels as PersonLabel[]).filter((l) => l.id !== 1);
      },
      "PM couldn't put University back under Friends, because Friends has been deleted.",
    ],
    [
      "it has been deleted itself",
      () => {
        store.labels = (store.labels as PersonLabel[]).filter((l) => l.id !== 2);
      },
      "PM couldn't put University back under Friends, because University has been deleted.",
    ],
    [
      "its old name has been taken",
      () => ipc.previewLabelChange.mockResolvedValue(says({ clash: "Friends/University" })),
      "PM couldn't put University back under Friends, because there is already a label called Friends/University.",
    ],
    [
      "its old parent is under it",
      () => {
        store.labels = (store.labels as PersonLabel[]).map((l) =>
          l.id === 1 ? { ...l, name: "Work/University/Friends", parent_id: 2 } : l,
        );
      },
      "PM couldn't put University back under Friends, because Friends is now under University.",
    ],
  ])("says why a move can't be undone once %s", async (_why, meanwhile, words) => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    await view();
    choose("Friends/University", "Put under…");
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Work" }));
    await settle();
    await press("Put it there", dialog);
    meanwhile();
    ipc.moveLabel.mockRejectedValue("The backend's own words, which name no label.");
    fireEvent.click(screen.getByRole("button", { name: "Undo: University is now under Work." }));
    await settle();
    expect(screen.getByText(words)).toBeTruthy();
  });

  describe("Enter in Put under…", () => {
    const open = async (name = "Friends/University") => {
      await view();
      choose(name, "Put under…");
      return within(screen.getByRole("dialog"));
    };
    const enter = async (el: HTMLElement) => {
      fireEvent.keyDown(el, { key: "Enter" });
      await settle();
    };

    it("puts it under the choice it is pressed on, picked or not", async () => {
      ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
      let dialog = await open();
      await enter(dialog.getByRole("radio", { name: "Work" }));
      expect(ipc.moveLabel).toHaveBeenLastCalledWith(2, 4);
      expect(screen.queryByRole("dialog")).toBeNull();

      cleanup();
      dialog = await open();
      fireEvent.click(dialog.getByRole("radio", { name: "Top level" }));
      await settle();
      await enter(dialog.getByRole("radio", { name: "Top level" }));
      expect(ipc.moveLabel).toHaveBeenLastCalledWith(2, null);
    });

    it("says what else is renamed before it does, and takes another Enter", async () => {
      ipc.previewLabelChange.mockResolvedValue(says({ labels: 2 }));
      const dialog = await open();
      const work = dialog.getByRole("radio", { name: "Work" });
      await enter(work);
      expect(dialog.getByText("This also renames 1 label below it.")).toBeTruthy();
      // The same one still held down is not another.
      fireEvent.keyDown(work, { key: "Enter", repeat: true });
      await settle();
      expect(ipc.moveLabel).not.toHaveBeenCalled();
      await enter(work);
      expect(ipc.moveLabel).toHaveBeenCalledWith(2, 4);
    });

    it("goes nowhere where the name is taken, or for a choice only passed on the way", async () => {
      ipc.previewLabelChange.mockResolvedValue(says({ clash: "Work/University" }));
      const dialog = await open();
      await enter(dialog.getByRole("radio", { name: "Work" }));
      expect(dialog.getByText("There is already a label called Work/University.")).toBeTruthy();
      await enter(dialog.getByRole("radio", { name: "Work" }));
      // Enter on one, and on to another before PM has looked: only the first was meant.
      ipc.previewLabelChange.mockResolvedValue(says());
      fireEvent.keyDown(dialog.getByRole("radio", { name: "Top level" }), { key: "Enter" });
      fireEvent.click(dialog.getByRole("radio", { name: "Work/Photography" }));
      await settle();
      expect(ipc.moveLabel).not.toHaveBeenCalled();
    });

    it("from the search box takes the only match, and otherwise goes to the first", async () => {
      const dialog = await open("Work");
      const search = dialog.getByRole("searchbox");
      fireEvent.change(search, { target: { value: "univ" } });
      await enter(search);
      expect(ipc.previewLabelChange).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(
        dialog.getByRole("radio", { name: "Friends/University" }),
      );
      fireEvent.change(search, { target: { value: "university/ph" } });
      await enter(search);
      expect(ipc.moveLabel).toHaveBeenCalledWith(4, 3);
    });

    it("from the search box confirms the one picked with the mouse, whatever matches", async () => {
      const dialog = await open("Work");
      fireEvent.click(dialog.getByRole("radio", { name: "Friends" }));
      await settle();
      const search = dialog.getByRole("searchbox");
      fireEvent.change(search, { target: { value: "university/ph" } });
      await enter(search);
      expect(ipc.moveLabel.mock.calls).toEqual([[4, 1]]);
    });

    it("from the search box takes the only match once the one picked can't be used", async () => {
      ipc.previewLabelChange.mockResolvedValueOnce(says({ clash: "Friends/Work" }));
      const dialog = await open("Work");
      fireEvent.click(dialog.getByRole("radio", { name: "Friends" }));
      await settle();
      const search = dialog.getByRole("searchbox");
      fireEvent.change(search, { target: { value: "university/ph" } });
      await enter(search);
      expect(ipc.moveLabel.mock.calls).toEqual([[4, 3]]);
    });
  });

  it("says what deleting does to the labels under it, and who loses the label itself", async () => {
    ipc.previewLabelChange.mockResolvedValue(
      says({ name: null, labels: 2, sublabels: 1, accounts: [lists("google", 2)] }),
    );
    await view();
    choose("Friends/University", "Delete…");
    await settle();
    const dialog = within(screen.getByRole("dialog"));
    expect(ipc.previewLabelChange).toHaveBeenCalledWith(2, { kind: "delete" });
    expect(
      dialog.getByText(
        "Nobody is deleted with it: the 1 person who has it loses the label and stays in PM, and you can undo this right after.",
      ),
    ).toBeTruthy();
    expect(
      dialog.getByText(
        "The label under it moves up to Friends. That renames 2 labels in all, counting those further down, and 2 lists in Google Contacts.",
      ),
    ).toBeTruthy();
  });

  it("still says the labels under it move up when PM couldn't work out the rest", async () => {
    ipc.previewLabelChange.mockRejectedValue("The keychain is locked.");
    await view();
    choose("Friends", "Delete…");
    await settle();
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("The label under it moves up to the top level.")).toBeTruthy();
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Delete label" }).disabled).toBe(
      false,
    );
  });
});

describe("the people in the labels below", () => {
  const moveUniUnderWork = async () => {
    choose("Friends/University", "Put under…");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("radio", { name: "Work" }));
    await settle();
    await press("Put it there", screen.getByRole("dialog"));
  };

  it("are offered once to the label another was put under, and added on yes", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    ipc.countPeopleBelowLabel.mockResolvedValue(3);
    ipc.addPeopleBelowLabel.mockResolvedValue([{ label_id: 4, people: [1, 2, 9] }]);
    await view();
    await moveUniUnderWork();
    expect(ipc.countPeopleBelowLabel).toHaveBeenCalledWith(4);
    const offer = screen.getByRole("dialog", {
      name: "Add 3 more people from the labels below to Work?",
    });
    expect(ipc.addPeopleBelowLabel).not.toHaveBeenCalled();
    await press("Add them", offer);
    expect(ipc.addPeopleBelowLabel).toHaveBeenCalledWith(4);
    expect(screen.getByText("University is now under Work. Added 3 people to Work.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  const undoButton = () => screen.queryByRole("button", { name: /^Undo: / });

  it("are taken off again with the move's Undo, and only those it put on", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    // Work is under nothing here, but the label people are added to may be: that one's go too.
    ipc.addPeopleBelowLabel.mockResolvedValue([
      { label_id: 4, people: [1, 2] },
      { label_id: 7, people: [2] },
      { label_id: 8, people: [] },
    ]);
    await view();
    await moveUniUnderWork();
    // One Undo, once the question is answered.
    expect(undoButton()).toBeNull();
    await press("Add them", screen.getByRole("dialog"));
    fireEvent.click(undoButton()!);
    await settle();
    expect(ipc.moveLabel).toHaveBeenLastCalledWith(2, 1);
    expect(ipc.unlabelPeople.mock.calls).toEqual([
      [[1, 2], 4],
      [[2], 7],
    ]);
    expect(undoButton()).toBeNull();
  });

  it("stay where they are when the label can't go back", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    ipc.addPeopleBelowLabel.mockResolvedValue([{ label_id: 4, people: [1, 2] }]);
    await view();
    await moveUniUnderWork();
    await press("Add them", screen.getByRole("dialog"));
    ipc.moveLabel.mockRejectedValue("No.");
    fireEvent.click(undoButton()!);
    await settle();
    expect(ipc.unlabelPeople).not.toHaveBeenCalled();
    expect(screen.getByText("No. The 2 people added to Work are still on it.")).toBeTruthy();
  });

  it("can be undone again from where taking them off stopped", async () => {
    store.labels = [...LABELS, label(7, "Office", null), label(8, "Life", null)];
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    ipc.addPeopleBelowLabel.mockResolvedValue([
      { label_id: 4, people: [1, 2] },
      { label_id: 7, people: [1, 2] },
      { label_id: 8, people: [2] },
    ]);
    await view();
    await moveUniUnderWork();
    await press("Add them", screen.getByRole("dialog"));
    const undo = async () => {
      fireEvent.click(undoButton()!);
      await settle();
    };
    ipc.unlabelPeople.mockRejectedValueOnce("Busy.");
    await undo();
    expect(screen.getByText("Busy.")).toBeTruthy();
    expect(undoButton()?.getAttribute("aria-label")).toBe(
      "Undo: The 2 people added to Work are still on it, and on Office and Life.",
    );
    // Off the first now, and stopped at the second.
    ipc.unlabelPeople.mockResolvedValueOnce(2).mockRejectedValueOnce("Busy.");
    await undo();
    expect(undoButton()?.getAttribute("aria-label")).toBe(
      "Undo: The 2 people added to Office are still on it, and on Life.",
    );
    ipc.unlabelPeople.mockClear();
    await undo();
    expect(ipc.unlabelPeople.mock.calls).toEqual([
      [[1, 2], 7],
      [[2], 8],
    ]);
    expect(undoButton()).toBeNull();
    // The label itself went back once.
    expect(ipc.moveLabel.mock.calls).toEqual([
      [2, 4],
      [2, 1],
    ]);
  });

  it("are said to have gone onto the labels above as well", async () => {
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    ipc.addPeopleBelowLabel.mockResolvedValue([
      { label_id: 2, people: [5, 6] },
      { label_id: 1, people: [6] },
    ]);
    await view();
    choose("Work", "Rename…");
    type(screen.getByRole("dialog"), "Label name", "Friends/University/Work");
    await press("Rename", screen.getByRole("dialog"));
    await press("Add them", screen.getByRole("dialog"));
    expect(
      screen.getByText("Added 2 people to Friends/University. Also added to Friends."),
    ).toBeTruthy();
  });

  it.each([
    ["Not now", async () => press("Not now", screen.getByRole("dialog"))],
    [
      "Escape",
      async () => {
        fireEvent.keyDown(document.activeElement!, { key: "Escape" });
        await settle();
      },
    ],
    [
      "a yes that failed",
      async () => {
        ipc.addPeopleBelowLabel.mockRejectedValue("A person can carry up to 50 labels.");
        await press("Add them", screen.getByRole("dialog"));
      },
    ],
  ])("leave the move its whole Undo after %s", async (_answer, answer) => {
    ipc.previewLabelChange.mockResolvedValue(says({ name: "Work/University" }));
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    await view();
    await moveUniUnderWork();
    expect(undoButton()).toBeNull();
    await answer();
    expect(undoButton()?.getAttribute("aria-label")).toBe("Undo: University is now under Work.");
  });

  it("are offered to the label a new name puts another under, as a move does", async () => {
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    ipc.addPeopleBelowLabel.mockResolvedValue([{ label_id: 1, people: [5, 6] }]);
    await view();
    choose("Work", "Rename…");
    type(screen.getByRole("dialog"), "Label name", "friends / Work");
    await press("Rename", screen.getByRole("dialog"));
    expect(ipc.renameLabel).toHaveBeenCalledWith(4, "friends / Work");
    expect(ipc.countPeopleBelowLabel).toHaveBeenCalledWith(1);
    await press(
      "Add them",
      screen.getByRole("dialog", { name: "Add 2 more people from the labels below to Friends?" }),
    );
    // A rename has no Undo; the adding has its own.
    fireEvent.click(screen.getByRole("button", { name: "Undo: Added 2 people to Friends." }));
    await settle();
    expect(ipc.unlabelPeople.mock.calls).toEqual([[[5, 6], 1]]);
    expect(ipc.moveLabel).not.toHaveBeenCalled();
  });

  it("aren't offered for a new name that puts it under nothing new", async () => {
    ipc.countPeopleBelowLabel.mockResolvedValue(2);
    await view();
    for (const [label, name] of [
      ["Friends", "Friends/University/Pals"],
      ["Work", "Works"],
      ["Work", "Friends/University"],
    ]) {
      choose(label, "Rename…");
      type(screen.getByRole("dialog"), "Label name", name);
      await press("Rename", screen.getByRole("dialog"));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(ipc.renameLabel).toHaveBeenCalledTimes(3);
    expect(ipc.countPeopleBelowLabel).not.toHaveBeenCalled();
  });

  it("aren't offered when there are none, or when the label doesn't take them", async () => {
    await view();
    await moveUniUnderWork();
    expect(ipc.countPeopleBelowLabel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();

    cleanup();
    store.labels = LABELS.map((l) => (l.id === 4 ? { ...l, inherit: false } : l));
    ipc.countPeopleBelowLabel.mockClear().mockResolvedValue(3);
    await view();
    await moveUniUnderWork();
    expect(ipc.countPeopleBelowLabel).not.toHaveBeenCalled();
  });

  it("are offered when a label starts taking them, and not when it stops", async () => {
    ipc.countPeopleBelowLabel.mockResolvedValue(1);
    await view();
    const flip = async () => {
      fireEvent.click(more("Friends"));
      const item = screen.getByRole("menuitemradio", { name: INHERIT_WORDS });
      const was = item.getAttribute("aria-checked");
      fireEvent.click(item);
      await settle();
      return was;
    };
    expect(await flip()).toBe("true");
    expect(ipc.labelInherits).toHaveBeenLastCalledWith(1, false);
    expect(
      screen.getByText("People you add to a label under Friends are no longer added to Friends."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    cleanup();
    store.labels = LABELS.map((l) => (l.id === 1 ? { ...l, inherit: false } : l));
    await view();
    expect(await flip()).toBe("false");
    expect(ipc.labelInherits).toHaveBeenLastCalledWith(1, true);
    const offer = screen.getByRole("dialog", {
      name: "Add 1 more person from the labels below to Friends?",
    });
    await press("Not now", offer);
    expect(ipc.addPeopleBelowLabel).not.toHaveBeenCalled();
  });
});

describe("dragging a label", () => {
  const ROW = 30;
  const rows = () => [...rail().querySelectorAll<HTMLElement>("[data-label-drop]")];
  const box = (top: number, bottom: number) =>
    ({
      left: 0,
      right: 200,
      top,
      bottom,
      width: 200,
      height: bottom - top,
      x: 0,
      y: top,
    }) as DOMRect;
  let scrolled = 0;
  beforeEach(() => {
    scrolled = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.tagName === "NAV") return box(0, 600);
      const i = rows().indexOf(this);
      // A hair between rows, as they are drawn.
      const top = i * ROW - scrolled;
      return i < 0 ? box(0, 0) : box(top, top + ROW - 2);
    });
  });

  const at = (y: number, x = 20) => ({
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
  });
  const mid = (el: HTMLElement | null) => rows().indexOf(el!) * ROW + 14;
  const top = () => rail().querySelector<HTMLElement>('[data-label-drop="top"]');
  const pickUp = (l: PersonLabel, on: Element = main(l)) =>
    fireEvent.pointerDown(on, at(mid(rowOf(l))));
  const moveTo = (y: number, x?: number) => fireEvent.pointerMove(document.body, at(y, x));
  const letGo = async (y: number, x?: number) => {
    fireEvent.pointerUp(document.body, at(y, x));
    await settle();
  };
  const lit = (el: HTMLElement | null) => el!.className.includes("ring-2");

  it("puts it under the label it is dropped on, marking that one on the way", async () => {
    await view();
    pickUp(UNI_PHOTO);
    moveTo(mid(rowOf(FRIENDS)));
    expect(lit(rowOf(FRIENDS))).toBe(true);
    expect(rail().className).toContain("cursor-grabbing");
    fireEvent.pointerUp(document.body, at(mid(rowOf(FRIENDS))));
    // The click that comes with letting go picks nothing.
    fireEvent.click(main(FRIENDS));
    await settle();
    expect(ipc.previewLabelChange).toHaveBeenCalledWith(3, { kind: "move", parent_id: 1 });
    expect(ipc.moveLabel).toHaveBeenCalledWith(3, 1);
    expect(screen.getByRole("heading", { name: "All" })).toBeTruthy();
  });

  it("asks first when more than the label would be renamed", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ labels: 2 }));
    await view();
    pickUp(UNI);
    moveTo(mid(rowOf(WORK)));
    await letGo(mid(rowOf(WORK)));
    expect(ipc.moveLabel).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Put Friends/University under Work?" });
    expect(within(dialog).getByText("This also renames 1 label below it.")).toBeTruthy();
    await press("Put it there", dialog);
    expect(ipc.moveLabel).toHaveBeenCalledWith(2, 4);
  });

  it("says a name that is taken, and moves nothing", async () => {
    ipc.previewLabelChange.mockResolvedValue(says({ clash: "Work/Photography" }));
    await view();
    pickUp(UNI_PHOTO);
    moveTo(mid(rowOf(WORK)));
    await letGo(mid(rowOf(WORK)));
    expect(screen.getByText("There is already a label called Work/Photography.")).toBeTruthy();
    expect(ipc.moveLabel).not.toHaveBeenCalled();
  });

  it.each([
    ["All", () => mid(top())],
    ["the empty part under the labels", () => 550],
  ])("takes it out to the top level on %s", async (_where, y) => {
    await view();
    pickUp(UNI);
    moveTo(y());
    expect(lit(top())).toBe(true);
    await letGo(y());
    expect(ipc.moveLabel).toHaveBeenCalledWith(2, null);
  });

  it("does nothing on itself, one below it, its own parent, another filter or off the sidebar", async () => {
    await view();
    const starred = screen.getByRole("button", { name: "Starred" }).closest("li");
    for (const [y, x] of [
      [mid(rowOf(UNI)) + 6],
      [mid(rowOf(UNI_PHOTO))],
      [mid(rowOf(FRIENDS))],
      [mid(starred)],
      [mid(rowOf(WORK)), 400],
    ]) {
      pickUp(UNI);
      moveTo(y, x);
      expect(rows().some(lit)).toBe(false);
      await letGo(y, x);
    }
    // A label at the top already isn't taken out.
    pickUp(WORK);
    moveTo(550);
    await letGo(550);
    expect(ipc.previewLabelChange).not.toHaveBeenCalled();
    expect(ipc.moveLabel).not.toHaveBeenCalled();
  });

  it("is called off by Escape, and by the pointer being taken away", async () => {
    await view();
    pickUp(UNI);
    moveTo(mid(rowOf(WORK)));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(lit(rowOf(WORK))).toBe(false);
    expect(screen.getByText("University put back.")).toBeTruthy();
    await letGo(mid(rowOf(WORK)));
    pickUp(UNI);
    moveTo(mid(rowOf(WORK)));
    fireEvent.pointerCancel(document.body, at(0));
    await letGo(mid(rowOf(WORK)));
    expect(ipc.moveLabel).not.toHaveBeenCalled();
  });

  it("leaves a click a click, and starts nothing from the fold or the ⋯ button", async () => {
    await view();
    pickUp(WORK);
    moveTo(mid(rowOf(WORK)) + 2);
    await letGo(mid(rowOf(WORK)) + 2);
    fireEvent.click(main(WORK));
    await settle();
    expect(screen.getByRole("heading", { name: "Work" })).toBeTruthy();
    for (const button of [fold("Friends/University"), more("Friends/University")]) {
      pickUp(UNI, button);
      moveTo(mid(rowOf(WORK)));
      expect(rail().className).not.toContain("cursor-grabbing");
      await letGo(mid(rowOf(WORK)));
    }
    expect(ipc.moveLabel).not.toHaveBeenCalled();
  });

  it("follows the wheel, so it drops on the label it marks", async () => {
    await view();
    const y = mid(rowOf(WORK));
    pickUp(UNI);
    moveTo(y);
    expect(lit(rowOf(WORK))).toBe(true);
    scrolled = ROW;
    fireEvent.scroll(rail().parentElement!);
    expect([lit(rowOf(WORK)), lit(rowOf(WORK_PHOTO))]).toEqual([false, true]);
    await letGo(y);
    expect(ipc.moveLabel).toHaveBeenCalledWith(2, 5);
  });

  it("clears what an earlier drop couldn't do as the next begins", async () => {
    const taken = "There is already a label called Work/University.";
    ipc.previewLabelChange.mockResolvedValueOnce(says({ clash: "Work/University" }));
    await view();
    pickUp(UNI);
    moveTo(mid(rowOf(WORK)));
    await letGo(mid(rowOf(WORK)));
    expect(screen.getByText(taken)).toBeTruthy();
    pickUp(UNI);
    moveTo(550);
    await letGo(550);
    expect(ipc.moveLabel).toHaveBeenCalledWith(2, null);
    expect(screen.queryByText(taken)).toBeNull();
  });

  describe("when the hand slips on a click", () => {
    /** Press on University `from` px off its middle, move and let go `to` px off it. */
    const slip = async (from: number, to: number, x?: number) => {
      const y = mid(rowOf(UNI));
      fireEvent.pointerDown(main(UNI), at(y + from));
      moveTo(y + to, x);
      await letGo(y + to, x);
    };
    const picked = () => main(UNI).getAttribute("aria-current") === "true";

    it("doesn't pick the label up for less than 10 px", async () => {
      await view();
      pickUp(UNI);
      moveTo(mid(rowOf(UNI)) + 9);
      expect(rail().className).not.toContain("cursor-grabbing");
      moveTo(mid(rowOf(UNI)) + 10);
      expect(rail().className).toContain("cursor-grabbing");
    });

    it.each([
      ["on its own row", -8, 7],
      ["just over the edge, on the row below it", 11, 17],
      ["on its parent, which it is under already", -6, -24],
      ["beside it, along the row", 0, 0, 42],
    ])("still picks it when let go %s", async (_where, from, to, x?: number) => {
      await view();
      await slip(from, to, x);
      expect(picked()).toBe(true);
      expect(ipc.moveLabel).not.toHaveBeenCalled();
      expect(ipc.previewLabelChange).not.toHaveBeenCalled();
    });

    it("asks before moving it anywhere, though nothing else is renamed", async () => {
      ipc.previewLabelChange.mockResolvedValue(says({ name: "Friends/Work" }));
      store.labels = [FRIENDS, WORK];
      await view();
      const y = mid(rowOf(WORK));
      fireEvent.pointerDown(main(WORK), at(y - 12));
      moveTo(y - 24);
      await letGo(y - 24);
      expect(ipc.moveLabel).not.toHaveBeenCalled();
      const dialog = screen.getByRole("dialog", { name: "Put Work under Friends?" });
      expect(within(dialog).getByText("Its whole name will be Friends/Work.")).toBeTruthy();
      await press("Cancel", dialog);
      expect(ipc.moveLabel).not.toHaveBeenCalled();
    });

    it("takes one carried away and brought back for a drag thought better of", async () => {
      await view();
      pickUp(UNI);
      moveTo(mid(rowOf(WORK)));
      moveTo(mid(rowOf(UNI)) + 3);
      await letGo(mid(rowOf(UNI)) + 3);
      expect(picked()).toBe(false);
      expect(screen.getByText("University put back.")).toBeTruthy();
    });
  });
});

describe("the picker", () => {
  const openFor = async (...names: string[]) => {
    await view();
    for (const name of names)
      fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` }));
    const bar = within(screen.getByRole("region", { name: "Selected people" }));
    fireEvent.click(bar.getByRole("button", { name: "Label" }));
    return within(screen.getByRole("group", { name: "Labels" }));
  };
  const shown = (panel: Pick<typeof screen, "getAllByRole">) =>
    panel.getAllByRole("checkbox").map((c) => c.closest("label")?.textContent);

  it("lists labels by their own names, one under the other, and searches whole paths", async () => {
    const panel = await openFor("Dee Invented");
    const search = panel.getByRole("searchbox", { name: "Search labels" });
    expect(document.activeElement).toBe(search);
    expect(shown(panel)).toEqual(["Friends", "University", "Photography", "Work", "Photography"]);
    fireEvent.change(search, { target: { value: "university" } });
    expect(shown(panel)).toEqual(["Friends/University", "Friends/University/Photography"]);
    fireEvent.change(search, { target: { value: "nothing like it" } });
    expect(panel.getByText("No label matches.")).toBeTruthy();
  });

  it("says which labels came with a sublabel, once they have, and nothing on taking one off", async () => {
    ipc.labelPeople.mockImplementation(async () => {
      store.rows = [person(4, "Dee Invented", [FRIENDS, UNI, UNI_PHOTO])];
      return 1;
    });
    const panel = await openFor("Dee Invented");
    fireEvent.click(panel.getByRole("checkbox", { name: "Friends/University/Photography" }));
    expect(panel.queryByText(/Also added/)).toBeNull();
    await settle();
    expect(ipc.labelPeople).toHaveBeenCalledWith([4], 3);
    expect(panel.getByText("Also added to Friends/University and Friends.")).toBeTruthy();

    fireEvent.click(panel.getByRole("checkbox", { name: "Friends/University/Photography" }));
    await settle();
    expect(ipc.unlabelPeople).toHaveBeenCalledTimes(1);
    expect(ipc.unlabelPeople).toHaveBeenCalledWith([4], 3);
    expect(panel.queryByText(/Also added/)).toBeNull();
  });

  it("claims nothing came along when the label couldn't be put on", async () => {
    ipc.labelPeople.mockRejectedValue("A person can carry up to 50 labels.");
    const panel = await openFor("Dee Invented");
    fireEvent.click(panel.getByRole("checkbox", { name: "Friends/University" }));
    await settle();
    expect(panel.queryByText(/Also added/)).toBeNull();
    expect(screen.getByText("A person can carry up to 50 labels.")).toBeTruthy();
  });

  it("makes a new label from what was typed, saying which label a / puts it under", async () => {
    const panel = await openFor("Dee Invented", "Ramit");
    fireEvent.change(panel.getByRole("searchbox"), { target: { value: "friends / Hiking" } });
    fireEvent.click(panel.getByRole("button", { name: "New label…" }));
    const dialog = screen.getByRole("dialog", { name: "New label" });
    expect((within(dialog).getByLabelText("Label name") as HTMLInputElement).value).toBe(
      "friends / Hiking",
    );
    expect(
      within(dialog).getByText("It goes under Friends. They are all added to Friends too."),
    ).toBeTruthy();
    await press("Add label", dialog);
    expect(ipc.createLabel).toHaveBeenCalledWith("friends / Hiking");
    await waitFor(() => expect(ipc.labelPeople).toHaveBeenCalledWith([3, 4], 9));
    // The pressed item went with the panel, so focus is back on its button.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Label" }));
  });

  it("gives focus back to its button when New label… is cancelled", async () => {
    const panel = await openFor("Dee Invented");
    const item = panel.getByRole("button", { name: "New label…" });
    item.focus();
    fireEvent.click(item);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Label" }));
  });

  it("hangs off a button that no chip can move, on a record", async () => {
    await view();
    fireEvent.click(screen.getByText("Ada Example"));
    await settle();
    // Before the chips, not after them. (Where that puts the panel, only the running app can show.)
    const button = screen.getByRole("button", { name: "Add label" });
    const chips = screen.getByRole("list", { name: "Labels" });
    expect(button.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("uses the sublabel that has the name already", async () => {
    const panel = await openFor("Dee Invented");
    fireEvent.change(panel.getByRole("searchbox"), { target: { value: "Friends / university" } });
    fireEvent.click(panel.getByRole("button", { name: "New label…" }));
    await press("Add label", screen.getByRole("dialog"));
    expect(ipc.createLabel).not.toHaveBeenCalled();
    expect(ipc.labelPeople).toHaveBeenCalledWith([4], 2);
  });
});

describe("the rest of the page", () => {
  it("draws chips by the label's own name, telling two alike apart, and reads out the whole path", async () => {
    await view();
    const all = "Friends/University/Photography, Work/Photography";
    const ada = chipsOf("Ada Example");
    expect(ada.drawn).toEqual(["University/Photography", "Work/Photography"]);
    expect(ada.box.title).toBe(all);
    expect(within(ada.box).getByText(`Labels: ${all}`).className).toBe("sr-only");
    expect(chipsOf("Ben Sample").drawn).toEqual(["University"]);
  });

  /** A row's chips, as drawn. */
  const chipsOf = (name: string) => {
    const row = screen.getByText(name).closest("li")!;
    const box = row.querySelector<HTMLElement>("[data-label-chips]")!;
    return { box, drawn: [...box.querySelectorAll("[aria-hidden]")].map((c) => c.textContent) };
  };

  it("draws no chip in the list for a label with another of theirs under it, but on the record", async () => {
    store.rows = [person(1, "Ada Example", [FRIENDS, UNI, UNI_PHOTO, WORK])];
    await view();
    const ada = chipsOf("Ada Example");
    expect(ada.drawn).toEqual(["University/Photography", "Work"]);
    expect(ada.box.title).toBe("Friends, Friends/University, Friends/University/Photography, Work");
    fireEvent.click(screen.getByText("Ada Example"));
    await settle();
    const record = screen.getByRole("list", { name: "Labels" });
    expect(within(record).getAllByRole("listitem")).toHaveLength(4);
  });

  it("draws only as many chips as the list has room for, and counts the rest", async () => {
    store.labels = [];
    const names = ["Badminton club", "Photography", "Volunteering"];
    store.rows = [person(1, "Ada Example", [...names.map((n, i) => label(i + 20, n))])];
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    // At 16 px to the rem: 17 of them are the rest of the row's.
    for (const [px, drawn] of [
      [16 * 34, names],
      [16 * 30, ["Badminton club", "Photography", "+1"]],
      [16 * 24, ["Badminton club", "+2"]],
      // Less than a long name keeps, but enough to read some of it.
      [16 * 22, ["Badminton club", "+2"]],
      [16 * 20, ["3 labels"]],
    ] as const) {
      width.mockReturnValue(px);
      await view();
      const { box, drawn: got } = chipsOf("Ada Example");
      expect(got).toEqual(drawn);
      // The count is outside what clips, where chips wider than PM guessed can't push it out of sight.
      // (That they narrow instead, only the running app can show.)
      if (drawn !== names) expect(box.lastElementChild!.textContent).toBe(got[got.length - 1]);
      expect(box.className).not.toContain("overflow-hidden");
      cleanup();
    }
  });

  it("cuts a label's path short before its own name over the list, a whole name too", async () => {
    store.labels = [
      label(1, "University"),
      label(2, "University/Photography", 1),
      WORK,
      WORK_PHOTO,
    ];
    await view();
    fireEvent.click(main(label(2, "")));
    await settle();
    const heading = screen.getByRole("heading", { name: "University/Photography" });
    const [path, own] = heading.querySelectorAll(".truncate");
    expect([path.textContent, own.textContent]).toEqual(["University", "/Photography"]);
    expect(own.className).toContain("shrink-0");
  });

  it("says which labels came along when one is put on from a person's right-click menu", async () => {
    await view();
    // Listed by its own name, in the sidebar's order, with as much of the path as tells two alike apart.
    store.labels = [WORK_PHOTO, UNI_PHOTO, WORK, UNI, FRIENDS];
    cleanup();
    await view();
    fireEvent.contextMenu(screen.getByText("Dee Invented"));
    expect(
      screen.getAllByRole("menuitemradio").map((i) => i.dataset.label ?? i.textContent),
    ).toEqual([
      "Label: Friends",
      "Label: University",
      "Label: University/Photography",
      "Label: Work",
      "Label: Work/Photography",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Label: University" }));
    await settle();
    expect(ipc.labelPeople).toHaveBeenCalledWith([4], 2);
    expect(screen.getByText("Also added to Friends.")).toBeTruthy();
  });

  it("offers a label's export with those of the labels under it", async () => {
    await view();
    fireEvent.click(main(FRIENDS));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Export/ }));
    fireEvent.click(screen.getByRole("button", { name: /vCard/ }));
    await settle();
    expect(
      screen.getByRole("radio", { name: /People labelled Friends, or a label under it/ }),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Export 3 people" })).toBeTruthy();
  });

  it("says nobody has the label, or one under it", async () => {
    store.rows = [];
    await view();
    fireEvent.click(main(FRIENDS));
    await settle();
    expect(screen.getByText("Nobody has this label or one under it yet.")).toBeTruthy();
  });
});
