// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { noteKeyEdit } from "../../components/PinboardView";
import { leaveArmedAfter, tabEdit } from "./leaveNote";

describe("noteKeyEdit's Tab (the Markdown editor's real wiring)", () => {
  // The test environment has no DOM; the handler reads only these fields.
  const tab = (shiftKey = false) => ({ key: "Tab", shiftKey }) as KeyboardEvent;
  it("lets Tab through on a plain line and indents a list line", () => {
    expect(noteKeyEdit(tab(), "just a line", 4, 4)).toBeNull();
    expect(noteKeyEdit(tab(), ". a", 3, 3)?.text).toBe("  . a");
  });
});

describe("leaveArmedAfter", () => {
  it("arms on Escape, holds through Tab and a bare modifier, and drops on any other key", () => {
    expect(leaveArmedAfter(false, "Escape")).toBe(true);
    expect(leaveArmedAfter(true, "Escape")).toBe(true);
    expect(leaveArmedAfter(true, "Tab")).toBe(true);
    expect(leaveArmedAfter(false, "Tab")).toBe(false);
    for (const mod of ["Shift", "Control", "Alt", "Meta", "AltGraph"])
      expect(leaveArmedAfter(true, mod)).toBe(true);
    expect(leaveArmedAfter(true, "a")).toBe(false);
    expect(leaveArmedAfter(true, "Enter")).toBe(false);
    expect(leaveArmedAfter(true, "ArrowLeft")).toBe(false);
  });
});

describe("tabEdit (the Markdown editor's Tab)", () => {
  it("lets Tab through on a plain line, and Shift+Tab on a flush one", () => {
    expect(tabEdit("just a line", 4, 4, false)).toBeNull();
    expect(tabEdit("just a line", 4, 4, true)).toBeNull();
    expect(tabEdit("one\n\ntwo", 5, 5, false)).toBeNull();
  });

  it("still indents a list line, or several lines, and outdents what is indented", () => {
    expect(tabEdit(". a\n. b", 7, 7, false)?.text).toBe(". a\n  . b");
    expect(tabEdit("plain\nlines", 0, 8, false)?.text).toBe("  plain\n  lines");
    expect(tabEdit(". a\n  . b", 9, 9, true)?.text).toBe(". a\n. b");
    expect(tabEdit("  indented prose", 5, 5, true)?.text).toBe("indented prose");
  });

  it("still hops cells in a table, in both directions", () => {
    const table = "| a | b |\n| --- | --- |";
    expect(tabEdit(table, 2, 2, false)).not.toBeNull();
    expect(tabEdit(table, 6, 6, true)).not.toBeNull();
  });
});
