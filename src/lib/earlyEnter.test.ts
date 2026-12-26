// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_ENTER_MS, ignoreEnterForAMoment } from "./earlyEnter";

afterEach(() => vi.restoreAllMocks());

/** Whether a key pressed on a button gets to it, and is left to press it. */
function reaches(init: object): boolean {
  const button = document.body.appendChild(document.createElement("button"));
  const heard = vi.fn();
  button.addEventListener("keydown", heard);
  const left = fireEvent.keyDown(button, init);
  button.remove();
  expect(left).toBe(heard.mock.calls.length === 1);
  return left;
}

describe("ignoreEnterForAMoment", () => {
  it("ends as soon as another key is pressed", () => {
    vi.spyOn(performance, "now").mockReturnValue(1000);
    ignoreEnterForAMoment();
    expect(reaches({ key: "a" })).toBe(true);
    expect(reaches({ key: "Enter" })).toBe(true);
  });

  it("ignores Enter for a moment, and a held one's repeats for as long as it is held", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    expect(reaches({ key: "Enter" })).toBe(true);
    ignoreEnterForAMoment();
    expect(reaches({ key: "Enter" })).toBe(false);
    now.mockReturnValue(1000 + EARLY_ENTER_MS - 1);
    expect(reaches({ key: "Enter" })).toBe(false);
    now.mockReturnValue(1000 + 10 * EARLY_ENTER_MS);
    expect(reaches({ key: "Enter", repeat: true })).toBe(false);
    expect(reaches({ key: "Enter" })).toBe(true);
    // That was the end of it.
    expect(reaches({ key: "Enter", repeat: true })).toBe(true);
  });
});
