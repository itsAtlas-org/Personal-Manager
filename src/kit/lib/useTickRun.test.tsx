// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Shift and a click ticks a row of boxes.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import { keepUnmarked, useTickRun } from "./useTickRun";

afterEach(cleanup);

function List({ of }: { of: readonly string[] }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const { tick } = useTickRun(of, (keys, on) =>
    setTicked((was) => {
      const now = new Set(was);
      for (const key of keys) {
        if (on) now.add(key);
        else now.delete(key);
      }
      return now;
    }),
  );
  return of.map((key) => (
    <label key={key} onMouseDown={keepUnmarked}>
      <input
        type="checkbox"
        checked={ticked.has(key)}
        onChange={(e) => tick(e, key, e.target.checked)}
      />
      {key}
    </label>
  ));
}

const click = (name: string, shiftKey = false) =>
  fireEvent.click(screen.getByLabelText(name), { shiftKey });
const ticked = () =>
  screen
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((box) => box.checked)
    .map((box) => box.closest("label")?.textContent)
    .join("");

it("gives everything between two clicks what the second one gets, downwards and upwards", () => {
  render(<List of={["a", "b", "c", "d", "e", "f"]} />);
  click("b");
  click("e", true);
  expect(ticked()).toBe("bcde");
  click("c", true);
  expect(ticked()).toBe("b");
  click("f");
  click("d", true);
  expect(ticked()).toBe("bdef");
});

it("ticks one alone without Shift, or when the one before isn't on show any more", () => {
  const { rerender } = render(<List of={["a", "b", "c", "d"]} />);
  click("b", true);
  expect(ticked()).toBe("b");
  click("d");
  expect(ticked()).toBe("bd");
  rerender(<List of={["a", "b", "c"]} />);
  click("a", true);
  expect(ticked()).toBe("ab");
});

it("marks no text on the way", () => {
  render(<List of={["a", "b"]} />);
  const label = screen.getByText("a");
  expect(fireEvent.mouseDown(label, { shiftKey: true })).toBe(false);
  expect(fireEvent.mouseDown(label)).toBe(true);
});
