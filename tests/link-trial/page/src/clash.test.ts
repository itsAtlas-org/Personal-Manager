// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { clashes, edits } from "./clash";

const base = ["Plan", "The budget is 500 pounds.", "We meet on Friday.", "Bring the tools."];

it("finds the paragraph both changed, and only that one", () => {
  const mine = edits(base, [
    "Plan",
    "The budget is 650 pounds.",
    "We meet on Friday.",
    "Bring the tools.",
  ]);
  const theirs = edits(base, [
    "Plan",
    "The budget is 800 pounds.",
    "We meet on Friday.",
    "Bring tools.",
  ]);
  expect(clashes(mine, theirs)).toEqual([
    {
      at: 1,
      was: "The budget is 500 pounds.",
      mine: "The budget is 650 pounds.",
      theirs: "The budget is 800 pounds.",
    },
  ]);
});

it("sees a paragraph that one removed and the other changed", () => {
  const mine = edits(base, ["Plan", "The budget is 500 pounds.", "Bring the tools."]);
  const theirs = edits(base, [
    "Plan",
    "The budget is 500 pounds.",
    "We meet on Monday.",
    "Bring the tools.",
  ]);
  expect(clashes(mine, theirs)).toEqual([
    { at: 2, was: "We meet on Friday.", mine: null, theirs: "We meet on Monday." },
  ]);
  expect(clashes(theirs, mine)[0]).toMatchObject({ mine: "We meet on Monday.", theirs: null });
});

it("isn't confused by a new paragraph before the changed one", () => {
  const mine = edits(base, [
    "Plan",
    "Something new.",
    "The budget is 650 pounds.",
    "We meet on Friday.",
    "Bring the tools.",
  ]);
  expect(mine).toEqual([
    { at: 1, was: "The budget is 500 pounds.", now: "The budget is 650 pounds." },
  ]);
});

it("says nothing when both made the same change, or none", () => {
  const same = edits(base, [
    "Plan",
    "The budget is 650 pounds.",
    "We meet on Friday.",
    "Bring the tools.",
  ]);
  expect(clashes(same, same)).toEqual([]);
  expect(edits(base, base)).toEqual([]);
});
