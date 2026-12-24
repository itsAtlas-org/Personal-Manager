// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  chipNames,
  labelRows,
  labelsAbove,
  labelsAddedToo,
  labelsAddedTooFor,
  labelsBelow,
  labelsToGoUnder,
  namedUnder,
  rowChips,
} from "./peopleLabels";
import type { PersonLabel } from "./types";

const label = (
  id: number,
  name: string,
  parent_id: number | null = null,
  short = name,
  inherit = true,
): PersonLabel => ({
  id,
  uid: String(id).padStart(32, "0"),
  name,
  short,
  parent_id,
  inherit,
  people: 0,
  own: 0,
});

// As the backend sends them: by whole name. "Work/Old" is an ordinary label with a "/" in its name.
const LABELS = [
  label(1, "Friends"),
  label(6, "Friends of friends"),
  label(4, "Friends/University", 1, "University", false),
  label(5, "Friends/University/Photography", 4, "Photography"),
  label(3, "Friends/écoles", 1, "écoles"),
  label(2, "Work"),
  label(7, "Work/Old"),
];

const ids = (labels: readonly PersonLabel[]) => labels.map((l) => l.id);

describe("labelRows", () => {
  it("lists each label under its parent, by its own name", () => {
    expect(labelRows(LABELS).map((r) => [r.label.id, r.depth, r.hasBelow])).toEqual([
      [1, 0, true],
      [3, 1, false],
      [4, 1, true],
      [5, 2, false],
      [6, 0, false],
      [2, 0, false],
      [7, 0, false],
    ]);
  });

  it("leaves out what is below a closed label", () => {
    const rows = labelRows(LABELS, new Set([4]));
    expect(rows.map((r) => r.label.id)).toEqual([1, 3, 4, 6, 2, 7]);
    expect(rows.find((r) => r.label.id === 4)?.hasBelow).toBe(true);
    expect(labelRows(LABELS, new Set([1])).map((r) => r.label.id)).toEqual([1, 6, 2, 7]);
  });

  it("keeps the label being shown, and those it is under, whatever is closed", () => {
    const shown = (id: number) => labelRows(LABELS, new Set([1, 4]), id).map((r) => r.label.id);
    expect(shown(5)).toEqual([1, 4, 5, 6, 2, 7]);
    expect(shown(4)).toEqual([1, 4, 6, 2, 7]);
    expect(shown(2)).toEqual([1, 6, 2, 7]);
  });

  it("calls a label open only where every label under it has its row", () => {
    const open = (closed: number[], shown: number | null = null) =>
      labelRows(LABELS, new Set(closed), shown).flatMap((r) => (r.open ? [r.label.id] : []));
    expect(open([])).toEqual([1, 4]);
    expect(open([4])).toEqual([1]);
    // 4 has its row only because it is being looked at: 5, under it, has none.
    expect(open([1], 4)).toEqual([]);
  });

  it("shows a label whose parent isn't there at the top", () => {
    expect(labelRows([label(9, "Gone/Tea", 8, "Tea")]).map((r) => r.depth)).toEqual([0]);
  });
});

describe("what is above and below a label", () => {
  it("goes by the parent alone", () => {
    expect(ids(labelsAbove(LABELS, 5))).toEqual([4, 1]);
    expect(ids(labelsAbove(LABELS, 7))).toEqual([]);
    expect([...labelsBelow(LABELS, 1)].sort()).toEqual([3, 4, 5]);
    expect(labelsBelow(LABELS, 2).size).toBe(0);
  });

  it("ends even if labels went round in a ring", () => {
    const ring = [label(1, "A", 2), label(2, "B", 1)];
    expect(ids(labelsAbove(ring, 1))).toEqual([2]);
    expect([...labelsBelow(ring, 1)]).toEqual([2]);
  });
});

describe("labelsToGoUnder", () => {
  it("offers every label but itself, its parent and those below it", () => {
    expect(ids(labelsToGoUnder(LABELS, 4))).toEqual([3, 6, 2, 7]);
    expect(ids(labelsToGoUnder(LABELS, 1))).toEqual([6, 2, 7]);
  });
});

describe("labelsAddedToo", () => {
  it("goes up to the first label that doesn't ask for its sublabels' people", () => {
    expect(ids(labelsAddedToo(LABELS, 3))).toEqual([1]);
    expect(ids(labelsAddedToo(LABELS, 4))).toEqual([1]);
    expect(ids(labelsAddedToo(LABELS, 5))).toEqual([]);
    expect(ids(labelsAddedToo(LABELS, 1))).toEqual([]);
  });

  it("answers for a label still to be made, by its name", () => {
    expect(ids(labelsAddedTooFor(LABELS, "friends/Hiking"))).toEqual([1]);
    expect(ids(labelsAddedTooFor(LABELS, "Friends/ecoles"))).toEqual([1]);
    // University doesn't ask for its sublabels' people, so nobody goes further up either.
    expect(ids(labelsAddedTooFor(LABELS, "Friends/University/Chess"))).toEqual([]);
    expect(ids(labelsAddedTooFor(LABELS, "Hiking"))).toEqual([]);
  });
});

describe("namedUnder", () => {
  it("finds the label everything before the last / names, however it is typed", () => {
    const at = (typed: string) => {
      const found = namedUnder(LABELS, typed);
      return found && [found.parent.id, found.name];
    };
    expect(at("friends / Hiking")).toEqual([1, "Friends/Hiking"]);
    expect(at("Friends/University/Chess")).toEqual([4, "Friends/University/Chess"]);
    for (const none of ["Hiking", "Tennis/Hiking", "Friends/", "/Hiking", "Friends/Chess/Club"]) {
      expect(at(none), none).toBeNull();
    }
  });
});

describe("chipNames", () => {
  it("says a label's own name, with those it is under where another has the same", () => {
    const names = chipNames([
      ...LABELS,
      label(8, "Work/Photography", 2, "Photography"),
      label(9, "Photography"),
    ]);
    expect(names.get(4)).toBe("University");
    expect(names.get(7)).toBe("Work/Old");
    expect(names.get(5)).toBe("University/Photography");
    expect(names.get(8)).toBe("Work/Photography");
    expect(names.get(9)).toBe("Photography");
  });

  it("goes as far up as it takes", () => {
    const names = chipNames([
      label(1, "A"),
      label(2, "A/X", 1, "X"),
      label(3, "A/X/Tea", 2, "Tea"),
      label(4, "B"),
      label(5, "B/X", 4, "X"),
      label(6, "B/X/tea", 5, "tea"),
    ]);
    expect([names.get(3), names.get(6)]).toEqual(["A/X/Tea", "B/X/tea"]);
    expect([names.get(2), names.get(5)]).toEqual(["A/X", "B/X"]);
  });
});

describe("rowChips", () => {
  const above = new Map(LABELS.map((l) => [l.id, ids(labelsAbove(LABELS, l.id))]));
  const names = chipNames(LABELS);
  const chips = (carried: number[], room = Infinity) => {
    const labels = LABELS.filter((l) => carried.includes(l.id));
    const { shown, more } = rowChips(labels, above, names, room);
    return [shown.map((c) => c.name), more];
  };

  it("leaves out a label with another of the person's under it", () => {
    expect(chips([1, 4, 5])).toEqual([["Photography"], 0]);
    expect(chips([1, 4, 5, 2])).toEqual([["Photography", "Work"], 0]);
    // Friends isn't carried, and nothing says it is.
    expect(chips([4])).toEqual([["University"], 0]);
  });

  it("draws three at most, and only as many as have room for a readable name", () => {
    expect(chips([6, 5, 3, 2, 7])).toEqual([["Friends of friends", "Photography", "écoles"], 2]);
    expect(chips([6, 5, 3], 12.5)).toEqual([["Friends of friends", "Photography"], 1]);
    expect(chips([6, 5, 3], 8)).toEqual([["Friends of friends"], 2]);
    // Short names take less, so more of them fit.
    expect(chips([2, 3], 8)).toEqual([["écoles", "Work"], 0]);
    // The first is drawn while there is room to read any of it.
    expect(chips([6, 5, 3], 4)).toEqual([["Friends of friends"], 2]);
    expect(chips([6, 5, 3], 3)).toEqual([[], 3]);
    expect(chips([6], 3)).toEqual([["Friends of friends"], 0]);
  });

  it("goes by the whole name of a label the list of labels hasn't caught up with", () => {
    expect(rowChips([{ id: 99, name: "New/One" }], above, names, Infinity)).toEqual({
      shown: [{ id: 99, name: "New/One" }],
      more: 0,
    });
  });
});
