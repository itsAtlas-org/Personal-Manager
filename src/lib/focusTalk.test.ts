// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";

vi.mock("./ipc", () => ({}));
import { soFar, withOurDates } from "./focusTalk";

describe("the words of the assistant's answer", () => {
  it.each([
    ["The budget [T1] and the pitch [T2, P13].", "The budget and the pitch."],
    ["The budget [", "The budget"],
    ["The budget [T1, ", "The budget"],
    // Not an id of PM's.
    ["Room [A] is free", "Room [A] is free"],
  ])("leaves the ids out of %s", (words, shown) => {
    expect(soFar(words)).toBe(shown);
  });

  it("writes days as PM does, and leaves addresses alone", () => {
    const address = '(#pm-open/project/2099%2D01%2D02 "Open 2099-01-02")';
    expect(withOurDates(`Due 2099-01-02 [Fair]${address}, at 2099-01-02T10:00.`)).toBe(
      `Due 02-01-2099 [Fair]${address}, at 2099-01-02T10:00.`,
    );
  });
});
