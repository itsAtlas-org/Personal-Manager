// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The named window's dialog, on its own: it adds, renames and deletes, and says what is missing
// rather than saving half a window. CalendarView mounts the one there is (its test covers opening it
// from the top bar and from a column's heading).

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard", accent: "ink", colorblind: false }),
}));

import type { RunwayWindow } from "../../../lib/calendarPrefs";
import { WindowDialog } from "./runwayParts";

afterEach(cleanup);

const TODAY = new Date(2026, 10, 4);
const TRIP: RunwayWindow = { id: "w1", label: "Trip", start: "2026-11-10", end: "2026-11-12" };
const SPRINT: RunwayWindow = { id: "w2", label: "Sprint", start: "2026-11-16", end: "2026-11-20" };

function dialog(window: RunwayWindow | null, windows: RunwayWindow[] = []) {
  const onWindowsChange = vi.fn();
  const onClose = vi.fn();
  render(
    <WindowDialog
      open
      window={window}
      today={TODAY}
      windows={windows}
      onWindowsChange={onWindowsChange}
      onClose={onClose}
    />,
  );
  return { onWindowsChange, onClose };
}

describe("WindowDialog", () => {
  it("adds a window after the ones there are, once it has a name and both days", () => {
    const { onWindowsChange, onClose } = dialog(null, [SPRINT]);
    const at = within(screen.getByRole("dialog", { name: "New window" }));
    fireEvent.change(at.getByLabelText("Name"), { target: { value: "Lisbon" } });
    fireEvent.click(at.getByRole("button", { name: "Add window" }));
    // No last day yet: it says so and saves nothing.
    expect(at.getByText("Pick its first and last day.")).toBeTruthy();
    expect(onWindowsChange).not.toHaveBeenCalled();
    const end = at.getByLabelText<HTMLInputElement>("Last day");
    end.focus();
    fireEvent.change(end, { target: { value: "12-11-2026" } });
    fireEvent.blur(end);
    fireEvent.click(at.getByRole("button", { name: "Add window" }));
    expect(onWindowsChange).toHaveBeenCalledTimes(1);
    const saved = onWindowsChange.mock.calls[0][0] as RunwayWindow[];
    expect(saved[0]).toEqual(SPRINT);
    expect(saved[1]).toMatchObject({ label: "Lisbon", start: "2026-11-04", end: "2026-11-12" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renames one, leaving the others", () => {
    const { onWindowsChange, onClose } = dialog(TRIP, [TRIP, SPRINT]);
    const at = within(screen.getByRole("dialog", { name: "Edit window" }));
    fireEvent.change(at.getByLabelText("Name"), { target: { value: "Lisbon" } });
    fireEvent.click(at.getByRole("button", { name: "Save" }));
    expect(onWindowsChange).toHaveBeenCalledWith([{ ...TRIP, label: "Lisbon" }, SPRINT]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("deletes one, after asking", () => {
    const { onWindowsChange } = dialog(TRIP, [TRIP, SPRINT]);
    fireEvent.click(screen.getByRole("button", { name: "Delete window" }));
    expect(onWindowsChange).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Delete this window?" })).getByRole("button", {
        name: "Delete",
      }),
    );
    expect(onWindowsChange).toHaveBeenCalledWith([SPRINT]);
  });
});
