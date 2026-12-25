// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The People row's right-click menu: which items each state offers, in what order, and that each one
// only calls the tab's own handler.

import { describe, expect, it, vi } from "vitest";
import type { MenuItem } from "../kit/lib/contextMenu";
import { personMenuItems, personMenuLabel, type PersonMenuState } from "./personMenu";

const names = (items: MenuItem[]) =>
  items.map((i) => (i.kind === "separator" ? "—" : i.kind === "swatches" ? i.label : i.label));
const pick = (items: MenuItem[], label: string) =>
  items.find(
    (i) => i.kind !== "separator" && i.kind !== "swatches" && i.label === label,
  ) as Extract<MenuItem, { label: string; onSelect: () => void }>;

function handlers() {
  return {
    open: vi.fn(),
    edit: vi.fn(),
    star: vi.fn(),
    toggleLabel: vi.fn(),
    newLabel: vi.fn(),
    trash: vi.fn(),
    restore: vi.fn(),
    askDeleteNow: vi.fn(),
    merge: vi.fn(),
    exportThem: vi.fn(),
    logMeeting: vi.fn(),
    setMe: vi.fn(),
  };
}

const LABELS = [
  { id: 1, name: "Family" },
  { id: 2, name: "Climbing" },
];

function state(over: Partial<PersonMenuState> = {}): PersonMenuState {
  return {
    count: 1,
    trashed: false,
    allStarred: false,
    labels: LABELS,
    carriedByAll: new Set([2]),
    ...over,
  };
}

describe("personMenuItems", () => {
  it("offers Open, Edit…, Star, one radio per label, New label… and Move to Trash last", () => {
    const items = personMenuItems(state(), handlers());
    expect(names(items)).toEqual([
      "Open",
      "Edit…",
      "Star",
      "Merge with…",
      "Log a meeting…",
      "This is me",
      "—",
      "Label: Family",
      "Label: Climbing",
      "New label…",
      "—",
      "Move to Trash",
    ]);
    expect(items[items.length - 1]).toMatchObject({ label: "Move to Trash", danger: true });
  });

  it("offers This is me and its way back for one person, and no meeting with yourself", () => {
    const h = handlers();
    pick(personMenuItems(state(), h), "This is me").onSelect();
    expect(h.setMe).toHaveBeenLastCalledWith(true);
    const mine = personMenuItems(state({ isMe: true }), h);
    expect(names(mine)).not.toContain("Log a meeting…");
    pick(mine, "This isn't me").onSelect();
    expect(h.setMe).toHaveBeenLastCalledWith(false);
    for (const over of [{ count: 2 }, { trashed: true }]) {
      expect(names(personMenuItems(state(over), h))).not.toContain("This is me");
    }
  });

  it("ticks the labels everyone carries", () => {
    const items = personMenuItems(state(), handlers());
    expect(pick(items, "Label: Family").checked).toBe(false);
    expect(pick(items, "Label: Climbing").checked).toBe(true);
  });

  it("each item calls the tab's handler and does nothing itself", () => {
    const h = handlers();
    const items = personMenuItems(state(), h);
    pick(items, "Open").onSelect();
    pick(items, "Edit…").onSelect();
    pick(items, "Star").onSelect();
    pick(items, "Merge with…").onSelect();
    pick(items, "Label: Family").onSelect();
    pick(items, "Label: Climbing").onSelect();
    pick(items, "New label…").onSelect();
    pick(items, "Move to Trash").onSelect();
    expect(h.open).toHaveBeenCalledOnce();
    expect(h.edit).toHaveBeenCalledOnce();
    expect(h.star).toHaveBeenCalledWith(true);
    expect(h.merge).toHaveBeenCalledOnce();
    expect(h.toggleLabel).toHaveBeenNthCalledWith(1, 1, true);
    expect(h.toggleLabel).toHaveBeenNthCalledWith(2, 2, false);
    expect(h.newLabel).toHaveBeenCalledOnce();
    expect(h.trash).toHaveBeenCalledOnce();
    expect(h.restore).not.toHaveBeenCalled();
    expect(h.askDeleteNow).not.toHaveBeenCalled();
  });

  it("offers Log a meeting… for one person, calling the tab's handler, and not in Trash or for a selection", () => {
    const h = handlers();
    pick(personMenuItems(state(), h), "Log a meeting…").onSelect();
    expect(h.logMeeting).toHaveBeenCalledOnce();
    expect(names(personMenuItems(state({ count: 2 }), h))).not.toContain("Log a meeting…");
    expect(names(personMenuItems(state({ count: 3 }), h))).not.toContain("Log a meeting…");
    expect(names(personMenuItems(state({ trashed: true }), h))).not.toContain("Log a meeting…");
  });

  it("says Unstar for someone already starred", () => {
    const h = handlers();
    const items = personMenuItems(state({ allStarred: true }), h);
    expect(names(items)).toContain("Unstar");
    expect(names(items)).not.toContain("Star");
    pick(items, "Unstar").onSelect();
    expect(h.star).toHaveBeenCalledWith(false);
  });

  it("leaves Open out for a selection of several and acts on them all", () => {
    const items = personMenuItems(state({ count: 3 }), handlers());
    expect(names(items)).not.toContain("Open");
    expect(names(items)).not.toContain("Edit…");
    expect(names(items)[0]).toBe("Star");
    expect(names(items).some((n) => n.startsWith("Merge"))).toBe(false);
  });

  it("offers a merge for one person (it asks who with) or exactly two (the dialog opens)", () => {
    const h = handlers();
    const two = personMenuItems(state({ count: 2 }), h);
    expect(names(two)).toContain("Merge these two…");
    expect(names(two)).not.toContain("Merge with…");
    pick(two, "Merge these two…").onSelect();
    expect(h.merge).toHaveBeenCalledOnce();
  });

  it("offers Export… only where the selection bar's Export… is on screen, never in Trash", () => {
    const h = handlers();
    expect(names(personMenuItems(state(), h))).not.toContain("Export…");
    const ticked = personMenuItems(state({ canExport: true, count: 3 }), h);
    expect(names(ticked)).toContain("Export…");
    pick(ticked, "Export…").onSelect();
    expect(h.exportThem).toHaveBeenCalledOnce();
    expect(names(personMenuItems(state({ canExport: true, trashed: true }), h))).not.toContain(
      "Export…",
    );
  });

  it("has no merge in Trash", () => {
    const items = personMenuItems(state({ trashed: true }), handlers());
    expect(names(items).some((n) => n.startsWith("Merge"))).toBe(false);
  });

  it("offers only Restore and Delete now… in Trash, Delete now… last", () => {
    const h = handlers();
    const items = personMenuItems(state({ trashed: true }), h);
    expect(names(items)).toEqual(["Open", "Restore", "—", "Delete now…"]);
    expect(items[items.length - 1]).toMatchObject({ danger: true });
    pick(items, "Restore").onSelect();
    pick(items, "Delete now…").onSelect();
    expect(h.restore).toHaveBeenCalledOnce();
    expect(h.askDeleteNow).toHaveBeenCalledOnce();
  });

  it("with no labels yet, still offers New label…", () => {
    const items = personMenuItems(state({ labels: [], carriedByAll: new Set() }), handlers());
    expect(names(items)).toEqual([
      "Open",
      "Edit…",
      "Star",
      "Merge with…",
      "Log a meeting…",
      "This is me",
      "—",
      "New label…",
      "—",
      "Move to Trash",
    ]);
  });
});

describe("personMenuLabel", () => {
  it("names the person, or the selection", () => {
    expect(personMenuLabel("Ada Lovelace", 1)).toBe("Person Ada Lovelace");
    expect(personMenuLabel("Ada Lovelace", 3)).toBe("People: 3 selected");
  });
});
