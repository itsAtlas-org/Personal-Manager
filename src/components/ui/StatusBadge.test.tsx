// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A status is said by a shape and a name, and coloured by its token. The shapes differ, so it never rests
// on telling two hues apart.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { STATUS_LABEL, StatusBadge, StatusMark } from "./StatusBadge";
import type { ProjectStatus } from "../../lib/types";

afterEach(cleanup);

it("draws a different shape for each status, hidden from a screen reader, beside its name", () => {
  const shapes = (Object.keys(STATUS_LABEL) as ProjectStatus[]).map((status) => {
    const { container } = render(<StatusBadge status={status} />);
    const badge = container.firstElementChild!;
    expect(badge.textContent).toBe(STATUS_LABEL[status]);
    const mark = badge.querySelector("svg")!;
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.getAttribute("style")).toContain("var(--st-");
    return mark.innerHTML;
  });
  expect(new Set(shapes).size).toBe(shapes.length);
});

it("says a caller's own words, and a plain mark takes the colour of the words round it", () => {
  render(<StatusBadge status="due_soon" label="Due Thursday" />);
  expect(screen.getByText("Due Thursday")).toBeTruthy();
  const { container } = render(<StatusMark status="due_soon" plain />);
  expect(container.firstElementChild!.getAttribute("style")).toBeNull();
});
