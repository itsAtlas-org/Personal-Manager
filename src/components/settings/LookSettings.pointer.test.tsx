// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The switches for the light that follows the pointer and for the mark a click leaves: on until they are
// switched off, each on its own, applied at once and kept, and put back by the page's Reset. With Motion on
// Calm there is neither to switch.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThemeProvider, useTheme } from "../../theme";
import { LookSettings } from "./LookSettings";

const seen: { theme?: ReturnType<typeof useTheme> } = {};
const See = () => ((seen.theme = useTheme()), null);

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const show = () =>
  render(
    <ThemeProvider>
      <LookSettings />
      <See />
    </ThemeProvider>,
  );

describe.each([
  { name: "Click ripples", variable: "--pm-ripples", other: "--pm-light", key: "ripples" },
  { name: "Pointer light", variable: "--pm-light", other: "--pm-ripples", key: "glow" },
] as const)("$name", ({ name, variable, other, key }) => {
  const toggle = () => screen.getByRole("switch", { name }) as HTMLButtonElement;
  const applied = (v: string = variable) => document.documentElement.style.getPropertyValue(v);

  it("is on until switched off, and is remembered", () => {
    show();
    expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["true", "on"]);
    fireEvent.click(toggle());
    expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["false", "off"]);
    expect(applied(other)).toBe("on");
    cleanup();
    show();
    expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["false", "off"]);
  });

  it("counts as a change of the look, and Reset puts it back", () => {
    show();
    fireEvent.click(toggle());
    expect(seen.theme!.appearanceIsDefault).toBe(false);
    act(() => seen.theme!.resetAppearance());
    expect([seen.theme![key], seen.theme!.appearanceIsDefault]).toEqual([true, true]);
  });

  it("can't be switched while Motion leaves nothing to draw, and says so", () => {
    show();
    act(() => seen.theme!.setMotion("calm"));
    expect(toggle().disabled).toBe(true);
    expect(screen.getAllByText("Shown only with Motion on Full.")).toHaveLength(2);
  });
});
