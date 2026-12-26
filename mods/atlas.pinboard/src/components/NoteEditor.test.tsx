// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NoteEditor, type NoteEditorHandle } from "./NoteEditor";
import { toggleWrap, type TextEdit } from "../lib/pinboard/notesMarkdown";
import { isTabKey } from "../../../../src/kit/lib/tabKey";

vi.mock("../lib/pm", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

// jsdom lays nothing out; CodeMirror measures ranges when it draws a cursor or scrolls one into view.
beforeAll(() => {
  const rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
});

afterEach(cleanup);

function mount(
  value: string,
  keyEdit: (...args: unknown[]) => TextEdit | null = vi.fn(() => null),
) {
  const onChange = vi.fn();
  const ref = createRef<NoteEditorHandle>();
  const utils = render(
    <NoteEditor
      ref={ref}
      value={value}
      onChange={onChange}
      onFocus={() => {}}
      keyEdit={keyEdit}
      placeholder="Jot something down…"
    />,
  );
  return { ...utils, onChange, ref };
}

describe("NoteEditor", () => {
  it("draws the note formatted, not as raw Markdown", () => {
    const { container } = mount("## Plan\n. milk\n[] call Sam\nsome **bold** text");
    expect(container.querySelector(".pm-cm-h2")).not.toBeNull();
    expect(container.querySelector(".pm-cm-bullet")?.textContent).toBe("•");
    expect(container.querySelector(".pm-cm-box")).not.toBeNull();
    expect(container.querySelector(".pm-cm-strong")?.textContent).toBe("bold");
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("##");
  });

  it("ticks a checkbox in place, the way the rendered note did", () => {
    const { container, onChange } = mount("[] call Sam");
    fireEvent.mouseDown(container.querySelector(".pm-cm-box")!);
    expect(onChange).toHaveBeenLastCalledWith("[x] call Sam");
  });

  it("draws a table as a grid", () => {
    const { container } = mount("| a | b |\n| --- | --- |\n| 1 | 2 |");
    const table = container.querySelector(".pm-cm-table table") as HTMLTableElement;
    expect(table.rows).toHaveLength(2);
    expect(table.rows[1].cells[1].textContent).toBe("2");
  });

  it("applies a toolbar edit at the selection and reports it", () => {
    const { ref, onChange } = mount("word");
    act(() => ref.current!.apply((v) => toggleWrap(v, 0, 4, "**")));
    expect(onChange).toHaveBeenLastCalledWith("**word**");
  });

  it("takes a new value from outside without echoing it back", () => {
    const { rerender, onChange, container } = mount("one");
    rerender(
      <NoteEditor
        value="one two"
        onChange={onChange}
        onFocus={() => {}}
        keyEdit={() => null}
        placeholder=""
      />,
    );
    expect(container.querySelector(".cm-content")?.textContent).toBe("one two");
    expect(onChange).not.toHaveBeenCalled();
  });

  // #1234: Escape then Tab leaves the note, whatever Tab would have done there.
  describe("leaving the note with the keyboard (#1234)", () => {
    // The real keyEdit has an edit for Tab (an indent) and none for the other keys used here.
    const edit = (e: unknown) =>
      isTabKey(e as KeyboardEvent) ? { text: "  a", selStart: 3, selEnd: 3 } : null;

    it("leaves WebKitGTK's Shift+Tab to the browser after Escape too", () => {
      const keyEdit = vi.fn(edit);
      const { container } = mount("a", keyEdit);
      const cm = container.querySelector(".cm-content")!;
      fireEvent.keyDown(cm, { key: "Escape" });
      keyEdit.mockClear();
      const gtk = { key: "Unidentified", code: "Tab", shiftKey: true };
      expect(fireEvent.keyDown(cm, gtk)).toBe(true);
      expect(keyEdit).not.toHaveBeenCalled();
    });

    it("leaves a Tab to the browser after Escape, and keeps it for the editor otherwise", () => {
      const keyEdit = vi.fn(edit);
      const { container } = mount("a", keyEdit);
      const cm = container.querySelector(".cm-content")!;
      // Escape is not taken: whatever else listens for it still hears it.
      expect(fireEvent.keyDown(cm, { key: "Escape" })).toBe(true);
      keyEdit.mockClear();
      expect(fireEvent.keyDown(cm, { key: "Shift", shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(cm, { key: "Tab", shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(cm, { key: "Tab" })).toBe(true);
      const sawTab = () => keyEdit.mock.calls.some(([e]) => (e as KeyboardEvent).key === "Tab");
      expect(sawTab()).toBe(false);
      // Any other key disarms it: Tab is the editor's again.
      fireEvent.keyDown(cm, { key: "a" });
      expect(fireEvent.keyDown(cm, { key: "Tab" })).toBe(false);
      expect(sawTab()).toBe(true);
    });

    it("forgets the Escape when the note is clicked into again", () => {
      const keyEdit = vi.fn(edit);
      const { container } = mount("a", keyEdit);
      const cm = container.querySelector(".cm-content")!;
      fireEvent.keyDown(cm, { key: "Escape" });
      fireEvent.mouseDown(cm);
      expect(fireEvent.keyDown(cm, { key: "Tab" })).toBe(false);
    });

    it("forgets the Escape when the note loses focus", () => {
      const keyEdit = vi.fn(edit);
      const { container } = mount("a", keyEdit);
      const cm = container.querySelector(".cm-content")!;
      fireEvent.keyDown(cm, { key: "Escape" });
      fireEvent.blur(cm);
      expect(fireEvent.keyDown(cm, { key: "Tab" })).toBe(false);
    });

    it("says how to leave, in the note's own description", () => {
      const { container } = mount("one");
      expect(container.querySelector(".cm-content")?.getAttribute("aria-description")).toBe(
        "Esc then Tab leaves the note",
      );
    });
  });

  it("hands keypresses to keyEdit and applies what it returns", () => {
    const keyEdit = vi.fn(() => ({ text: "a\n. ", selStart: 4, selEnd: 4 }));
    const { container, onChange } = mount("a", keyEdit);
    fireEvent.keyDown(container.querySelector(".cm-content")!, { key: "Enter" });
    expect(keyEdit).toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith("a\n. ");
  });
});
