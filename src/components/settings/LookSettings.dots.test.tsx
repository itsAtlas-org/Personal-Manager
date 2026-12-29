// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The size of the dots on Daybook's page: offered in Daybook alone, applied at once and kept.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ThemeProvider } from "../../theme";
import { LookSettings } from "./LookSettings";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const show = () =>
  render(
    <ThemeProvider>
      <LookSettings />
    </ThemeProvider>,
  );
const radius = () => document.documentElement.style.getPropertyValue("--dot-radius");
const grid = () => document.documentElement.style.getPropertyValue("--dot-grid");

const pick = (row: string, name: string) =>
  fireEvent.click(within(screen.getByRole("group", { name: row })).getByRole("button", { name }));

it("changes how far apart the dots are and remembers it", () => {
  show();
  expect(grid()).toBe("22px");
  pick("Dot spacing", "Widest");
  expect(grid()).toBe("68px");
  expect(localStorage.getItem("pm:theme:dots")).toBe("huge");
});

it("changes how big the dots are and remembers it", () => {
  show();
  expect(radius()).toBe("1px");
  pick("Dot size", "Huge");
  expect(radius()).toBe("4px");
  expect(localStorage.getItem("pm:theme:dotWeight")).toBe("huge");
});

it("is not offered in a look without dots", () => {
  localStorage.setItem("pm:theme:system", "plain");
  show();
  expect(screen.queryByText("Dot size")).toBeNull();
});
