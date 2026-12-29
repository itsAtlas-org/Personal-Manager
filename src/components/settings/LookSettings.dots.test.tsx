// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The size of the dots on Daybook's page: offered in Daybook alone, applied at once and kept.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
const grid = () => document.documentElement.style.getPropertyValue("--dot-grid");

it("changes the dots and remembers it", () => {
  show();
  const row = screen.getByRole("group", { name: "Dotted background" });
  expect(grid()).toBe("22px");
  fireEvent.click(row.querySelectorAll("button")[2]);
  expect(grid()).toBe("34px");
  expect(localStorage.getItem("pm:theme:dots")).toBe("large");
});

it("is not offered in a look without dots", () => {
  localStorage.setItem("pm:theme:system", "plain");
  show();
  expect(screen.queryByText("Dotted background")).toBeNull();
});
