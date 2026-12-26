// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createEvent, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_ENTER_MS, ignoreEnterForAMoment } from "./earlyEnter";

afterEach(() => vi.restoreAllMocks());

/** Whether a key pressed on a button gets to it, and is left to press it. `stamp` is the event's own time. */
function reaches(init: object, stamp = -1): boolean {
  const button = document.body.appendChild(document.createElement("button"));
  const heard = vi.fn();
  button.addEventListener("keydown", heard);
  const press = createEvent.keyDown(button, init);
  Object.defineProperty(press, "timeStamp", { value: stamp });
  const left = fireEvent(button, press);
  button.remove();
  expect(left).toBe(heard.mock.calls.length === 1);
  return left;
}

describe("ignoreEnterForAMoment", () => {
  it("goes by when a key was pressed, not by when a busy page got to it", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    ignoreEnterForAMoment();
    now.mockReturnValue(3000);
    expect(reaches({ key: "Enter" }, 1100)).toBe(false);
    // Not a time that can't be right.
    expect(reaches({ key: "Enter" }, 9_000_000)).toBe(true);
  });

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
