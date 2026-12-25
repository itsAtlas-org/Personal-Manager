// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  relationCoverage,
  relationFilterName,
  relationFilters,
  relationValue,
  relationWords,
} from "./relations";

describe("relations to you", () => {
  it("shows PM's words capitalised and own words as typed", () => {
    expect(relationWords(["mum"])).toBe("Mum");
    expect(relationWords(["friend", "colleague"])).toBe("Friend · Colleague");
    expect(relationWords(["in-law", "godMother"])).toBe("In-law · godMother");
    expect(relationWords([])).toBe("");
  });

  it("stores PM's word for one typed by hand", () => {
    expect(relationValue("  Close   Friend ")).toBe("close friend");
    expect(relationValue("MUM")).toBe("mum");
    expect(relationValue(" Godmother ")).toBe("Godmother");
  });

  it("says what all and some of several people have", () => {
    const { all, some } = relationCoverage([["friend", "Boss"], ["friend"]]);
    expect([...all]).toEqual(["friend"]);
    expect([...some]).toEqual(["boss"]);
  });

  it("counts people for each filter, a group once per person", () => {
    const filters = relationFilters([["mum"], ["cousin", "friend"], ["Boss"], ["boss"]]);
    expect(filters.map((f) => [f.name, f.count, f.inGroup])).toEqual([
      ["Family", 2, false],
      ["Mum", 1, true],
      ["Cousin", 1, true],
      ["Friends", 1, false],
      ["Friend", 1, true],
      ["Boss", 2, false],
    ]);
    expect(relationFilterName(filters[0].values)).toBe("Family");
    expect(relationFilterName(filters[3].values)).toBe("Friends");
    expect(relationFilterName(["friend"])).toBe("Friend");
    expect(relationFilters([])).toEqual([]);
  });
});
