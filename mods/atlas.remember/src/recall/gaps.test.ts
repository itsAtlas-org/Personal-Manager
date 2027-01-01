// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sentences with gaps: how they are written, and what each of their questions shows.

import { expect, it } from "vitest";
import { allBlank, gapAnswer, gapNumbers, hide, withGap } from "./gaps";

it("each gap is a question, and the others are filled in", () => {
  const text = "Plants take in [[carbon dioxide|a gas]] and give off [[oxygen]].";
  expect(gapNumbers(text)).toEqual([1, 2]);
  expect(withGap(text, 1)).toBe("Plants take in ____ (a gas) and give off oxygen.");
  expect(withGap(text, 2)).toBe("Plants take in carbon dioxide and give off ____.");
  expect(withGap(text, null)).toBe("Plants take in carbon dioxide and give off oxygen.");
  expect(allBlank(text)).toBe("Plants take in ____ and give off ____.");
  expect(gapAnswer(text, 1)).toBe("carbon dioxide");
});

it("two with one number are hidden together, and one without gets a number nobody has", () => {
  const text = "[[2#Paris]] is on the [[Seine]], and [[2#Lyon]] on the [[Rh\u00f4ne]].";
  expect(gapNumbers(text)).toEqual([2, 1, 3]);
  expect(gapAnswer(text, 2)).toBe("Paris, Lyon");
  expect(withGap(text, 2)).toBe("____ is on the Seine, and ____ on the Rh\u00f4ne.");
});

it("hides what is selected, without the spaces round it, and nothing that can't be", () => {
  const text = "Plants give off oxygen.";
  expect(hide(text, 15, 22)).toBe("Plants give off [[oxygen]].");
  expect(hide(text, 7, 7)).toBe(null);
  expect(hide("Plants give off [[oxygen]].", 14, 22)).toBe(null);
});

it("brackets that hide nothing are words", () => {
  expect(gapNumbers("a [[]] b [c] [[d")).toEqual([]);
});
