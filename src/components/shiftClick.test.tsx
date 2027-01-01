// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shift and a click in PM's lists of checkboxes: everything between the last box clicked and this one gets
// what this one gets, saved in one go. The run itself is tested beside `useTickRun`; this is that the lists
// hand it their rows as shown, and leave out what can't be ticked.

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Calendar } from "../lib/types";
import type { FolderSelection } from "../lib/folderScope";

vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "light", accent: "ink", depth: "standard" }),
}));

import { CalendarPicks } from "./CalendarPicks";
import { CalendarSourceList } from "./calendar/CalendarSourceList";
import { FolderPicker } from "./FolderPicker";

afterEach(cleanup);

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const click = (name: string | RegExp, shiftKey = false) => fireEvent.click(box(name), { shiftKey });

const cal = (id: string, over: Partial<Calendar> = {}) =>
  ({
    id,
    source_id: "acct",
    provider: "google",
    name: id,
    selected: false,
    quiet: false,
    is_primary: false,
    kind: null,
    ...over,
  }) as Calendar;

describe("Shift and a click", () => {
  it("ticks a run of folders at one level", async () => {
    const seen: FolderSelection[] = [];
    function Picker() {
      const [scope, setScope] = useState<FolderSelection>({ selected: [], excluded: [] });
      return (
        <FolderPicker
          loadChildren={load}
          rootIncluded={false}
          selected={scope.selected}
          excluded={scope.excluded}
          onChange={(next) => {
            seen.push(next);
            setScope(next);
          }}
        />
      );
    }
    const load = async () => ["a", "b", "c", "d", "e"].map((id) => ({ id, name: `Folder ${id}` }));
    render(<Picker />);
    await act(async () => {});
    click("Folder b");
    click("Folder d", true);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ selected: ["b", "c", "d"], excluded: [] });
    click("Folder c", true);
    expect(seen[2].selected).toEqual(["b"]);
  });

  it("shows several calendars of an account at once, and names only those that change", () => {
    const onToggle = vi.fn();
    render(
      <CalendarPicks
        calendars={[cal("one"), cal("two", { selected: true }), cal("three"), cal("four")]}
        busy={false}
        onToggle={onToggle}
        onToggleQuiet={() => {}}
        onSetKind={() => {}}
      />,
    );
    click("Show one");
    click("Show three", true);
    expect(onToggle.mock.calls.map(([cals, on]) => [cals.map((c: Calendar) => c.id), on])).toEqual([
      [["one"], true],
      [["one", "three"], true],
    ]);
  });

  it("hides a run in the Calendar's own list, through its headings", () => {
    const onToggle = vi.fn();
    render(
      <CalendarSourceList
        accounts={[]}
        calendars={[cal("one"), cal("two")]}
        overlays={[]}
        hidden={new Set()}
        onToggle={onToggle}
        colorOf={() => "red"}
      />,
    );
    click("Tasks");
    click("one", true);
    // Tasks, the birthdays under it, and the calendar.
    expect(onToggle.mock.calls[1][0]).toHaveLength(3);
    expect(onToggle.mock.calls[1][0]).toContain("one");
    expect(onToggle.mock.calls[1][1]).toBe(false);
  });
});
