// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { toYouWord, typedWord } from "./words";

it("says a stored word as PM does, and an own word as it is", () => {
  expect(toYouWord("close friend")).toBe("Close friend");
  expect(toYouWord("constructor")).toBe("constructor");
});

it("gives a typed word a large first letter", () => {
  expect([typedWord(" sister"), typedWord("\u00e9poux"), typedWord("")]).toEqual([
    "Sister",
    "\u00c9poux",
    "",
  ]);
});
