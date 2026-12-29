// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The switch for the mark a click leaves: on until it is switched off, applied at once and kept, and
// put back by the page's Reset. With Motion on Calm there is no mark to switch.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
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
const toggle = () => screen.getByRole("switch", { name: "Click ripples" }) as HTMLButtonElement;
const applied = () => document.documentElement.style.getPropertyValue("--pm-ripples");

it("is on until switched off, and is remembered", () => {
  show();
  expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["true", "on"]);
  fireEvent.click(toggle());
  expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["false", "off"]);
  cleanup();
  show();
  expect([toggle().getAttribute("aria-checked"), applied()]).toEqual(["false", "off"]);
});

it("counts as a change of the look, and Reset puts it back", () => {
  show();
  fireEvent.click(toggle());
  expect(seen.theme!.appearanceIsDefault).toBe(false);
  act(() => seen.theme!.resetAppearance());
  expect([seen.theme!.ripples, seen.theme!.appearanceIsDefault]).toEqual([true, true]);
});

it("can't be switched while Motion leaves no mark to draw, and says so", () => {
  show();
  act(() => seen.theme!.setMotion("calm"));
  expect(toggle().disabled).toBe(true);
  expect(screen.getByText("Shown only with Motion on Full.")).toBeTruthy();
});
