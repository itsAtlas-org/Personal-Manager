// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The slate pill is words on a tint of their own colour, so it takes the shared recipe that
// theme/contrast.test.ts measures; the bare token was under 4.5:1 there. The other two Systems have no
// tint behind the words, and keep the token as it is.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({ system: "slate" }));
vi.mock("../../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: theme.system }),
}));

import { StatusBadge } from "./StatusBadge";
import { tintedBadge } from "./tone";

afterEach(cleanup);

it("takes the measured recipe in Slate, and the bare token where there is no tint", () => {
  render(<StatusBadge status="due_soon" />);
  const pill = screen.getByText("Due soon").style;
  const recipe = tintedBadge("--st-due");
  expect([pill.color, pill.background]).toEqual([recipe.color, recipe.background]);
  expect(pill.color).toContain("var(--ink)");
  for (theme.system of ["editorial", "terminal"]) {
    cleanup();
    const { container } = render(<StatusBadge status="due_soon" />);
    const badge = (container.firstElementChild as HTMLElement).style;
    expect([badge.color, badge.background]).toEqual(["var(--st-due)", ""]);
  }
});
