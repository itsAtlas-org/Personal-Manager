// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import { CellSelection } from "prosemirror-tables";
import { EditorView } from "prosemirror-view";
import { RichNoteEditor, type RichNoteEditorHandle } from "./RichNoteEditor";
import { ContextMenuHost } from "../../../../src/kit/ui/ContextMenuHost";
import { closeContextMenu } from "../../../../src/kit/lib/contextMenu";

vi.mock("../lib/pm", () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

// jsdom lays nothing out; ProseMirror measures when it scrolls a selection into view.
beforeAll(() => {
  const rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  const rects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getClientRects = rects;
  Range.prototype.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
  Element.prototype.getClientRects = rects;
  document.elementFromPoint = () => null;
});

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
});

function mount(value: string) {
  const onChange = vi.fn();
  const ref = createRef<RichNoteEditorHandle>();
  const utils = render(
    <RichNoteEditor
      ref={ref}
      value={value}
      onChange={onChange}
      onFocus={() => {}}
      placeholder="Jot something down…"
    />,
  );
  /** Put the cursor at the end of the text `after`. */
  const caretAfter = (after: string) => {
    const pm = utils.container.querySelector(".ProseMirror")!;
    const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const at = node.textContent!.indexOf(after);
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at + after.length);
        range.collapse(true);
        (pm as HTMLElement).focus();
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return;
      }
    }
    throw new Error(`no text ${after}`);
  };
  return { ...utils, onChange, ref, caretAfter };
}

describe("RichNoteEditor", () => {
  it("shows the note with no Markdown on screen", () => {
    const { container } = mount(
      "## Plan\n. milk\n- dash\n[] call Sam\n1. first\nsome **bold** text",
    );
    const text = container.textContent ?? "";
    expect(container.querySelector("h2")?.textContent).toBe("Plan");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    for (const marker of ["##", "**", "[]", ". milk"]) expect(text).not.toContain(marker);
    expect(container.querySelector(".pm-rich-bullet")?.textContent).toBe("•");
    expect(container.querySelector(".pm-rich-dash")?.textContent).toBe("–");
    expect(container.querySelector(".pm-rich-task")).not.toBeNull();
    expect(container.querySelector(".pm-rich-number")?.textContent).toBe("1.");
  });

  it("shows a table as a grid you type in, not as pipes", () => {
    const { container } = mount("| a | b |\n| --- | --- |\n| 1 | 2 |");
    const table = container.querySelector("table")!;
    expect(table.querySelectorAll("th")).toHaveLength(2);
    expect(table.querySelectorAll("td")[1].textContent).toBe("2");
    expect(container.textContent).not.toContain("|");
    expect(table.closest("[contenteditable=true]")).not.toBeNull();
  });

  it("ticks a checkbox and writes the note's own marker back", () => {
    const { container, onChange } = mount("[] call Sam");
    fireEvent.mouseDown(container.querySelector(".pm-rich-task")!);
    expect(onChange).toHaveBeenLastCalledWith("[x] call Sam");
  });

  it("inserts a table where the cursor is and writes it as Markdown", () => {
    const { ref, onChange, caretAfter } = mount("before");
    caretAfter("before");
    act(() => ref.current!.insertTable(2, 2));
    expect(onChange).toHaveBeenLastCalledWith(
      "before\n|     |     |\n| --- | --- |\n|     |     |",
    );
  });

  it("formats from the toolbar", () => {
    const { ref, onChange, caretAfter } = mount("milk");
    caretAfter("milk");
    act(() => ref.current!.format("checkbox"));
    expect(onChange).toHaveBeenLastCalledWith("[] milk");
    act(() => ref.current!.format("bullet"));
    expect(onChange).toHaveBeenLastCalledWith(". milk");
    act(() => ref.current!.format("bullet"));
    expect(onChange).toHaveBeenLastCalledWith("milk");
    act(() => ref.current!.format("heading"));
    expect(onChange).toHaveBeenLastCalledWith("# milk");
  });

  it("continues a list on Enter with the next marker, and leaves it from an empty item", () => {
    const { container, onChange, caretAfter } = mount("9. nine");
    const pm = container.querySelector(".ProseMirror")!;
    caretAfter("nine");
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("9. nine\n10. ");
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("9. nine\n");
  });

  it("moves through a table with Tab, adding a row from the last cell", () => {
    const { container, onChange, caretAfter } = mount("| a | b |\n| --- | --- |");
    const pm = container.querySelector(".ProseMirror")!;
    caretAfter("b");
    fireEvent.keyDown(pm, { key: "Tab" });
    expect(onChange).toHaveBeenLastCalledWith("| a   | b   |\n| --- | --- |\n|     |     |");
  });

  it("leaves a table from Enter on an empty last row, dropping that row", () => {
    const { container, onChange, caretAfter } = mount("| a | b |\n| --- | --- |\n| 1 | 2 |");
    const pm = container.querySelector(".ProseMirror")!;
    caretAfter("1");
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(
      "| a   | b   |\n| --- | --- |\n| 1   | 2   |\n|     |     |",
    );
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("| a   | b   |\n| --- | --- |\n| 1   | 2   |\n");
    // The cursor is under the table now: typing goes there.
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\n");
  });

  it("deletes the table the cursor is in, and its rows and columns", () => {
    const { ref, onChange, caretAfter } = mount(
      "before\n| a | b |\n| --- | --- |\n| 1 | 2 |\nafter",
    );
    caretAfter("2");
    act(() => ref.current!.table("colLeft"));
    expect(onChange).toHaveBeenLastCalledWith(
      "before\n| a   |     | b   |\n| --- | --- | --- |\n| 1   |     | 2   |\nafter",
    );
    act(() => ref.current!.table("deleteCol"));
    act(() => ref.current!.table("deleteCol"));
    expect(onChange).toHaveBeenLastCalledWith("before\n| a   |\n| --- |\n| 1   |\nafter");
    // The table's only column goes only with the table.
    expect(ref.current!.canTable("deleteCol")).toBe(false);
    act(() => ref.current!.table("deleteTable"));
    expect(onChange).toHaveBeenLastCalledWith("before\nafter");
    expect(ref.current!.canTable("deleteTable")).toBe(false);
  });

  it("deletes a table from two Backspaces just under it: the first selects every cell", () => {
    const { container, onChange } = mount("| a |\n| --- |\nafter");
    const pm = container.querySelector(".ProseMirror") as HTMLElement;
    const node = [...pm.querySelectorAll("p")].find((p) => p.textContent === "after")!;
    const range = document.createRange();
    range.setStart(node.firstChild!, 0);
    pm.focus();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    fireEvent.keyDown(pm, { key: "Backspace" });
    expect(onChange).not.toHaveBeenCalled();
    // prosemirror-tables turns the selected table into a selection of all of its cells.
    expect(pm.querySelectorAll(".selectedCell")).toHaveLength(1);
    fireEvent.keyDown(pm, { key: "Backspace" });
    expect(onChange).toHaveBeenLastCalledWith("after");
  });

  it("keeps the first row the header after a row goes in above it", () => {
    const { ref, container, onChange, caretAfter } = mount("| a |\n| --- |\n| 1 |");
    caretAfter("a");
    act(() => ref.current!.table("rowAbove"));
    expect(onChange).toHaveBeenLastCalledWith("|     |\n| --- |\n| a   |\n| 1   |");
    const rows = container.querySelectorAll("tr");
    expect(rows[0].querySelector("th")).not.toBeNull();
    expect(rows[1].querySelector("th")).toBeNull();
  });

  it("tells the toolbar when the cursor is in a table", () => {
    const onInTable = vi.fn();
    const ref = createRef<RichNoteEditorHandle>();
    const { container } = render(
      <RichNoteEditor
        ref={ref}
        value={"x\n| a |\n| --- |"}
        onChange={() => {}}
        onFocus={() => {}}
        onInTable={onInTable}
        placeholder=""
      />,
    );
    const pm = container.querySelector(".ProseMirror") as HTMLElement;
    const into = (text: string) => {
      const node = [...pm.querySelectorAll("p, th")].find((n) => n.textContent === text)!;
      const range = document.createRange();
      range.setStart(node.firstChild!, 1);
      pm.focus();
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    };
    into("a");
    expect(onInTable).toHaveBeenLastCalledWith(true);
    into("x");
    expect(onInTable).toHaveBeenLastCalledWith(false);
  });

  it("moves up and down a column with the arrow keys, not along the row", () => {
    const { container, caretAfter } = mount("| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
    const pm = container.querySelector(".ProseMirror")!;
    const at = () => window.getSelection()!.anchorNode?.textContent;
    caretAfter("b");
    fireEvent.keyDown(pm, { key: "ArrowDown" });
    expect(at()).toBe("2");
    fireEvent.keyDown(pm, { key: "ArrowDown" });
    expect(at()).toBe("4");
    fireEvent.keyDown(pm, { key: "ArrowUp" });
    expect(at()).toBe("2");
  });

  it("makes a line under a table that ends the note when Down leaves its last row", () => {
    const { container, onChange, caretAfter } = mount("before\n| a |\n| --- |\n| 1 |");
    const pm = container.querySelector(".ProseMirror")!;
    caretAfter("1");
    fireEvent.keyDown(pm, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("before\n| a   |\n| --- |\n| 1   |\n");
    // Up from the header row goes to the text above: nothing new is made.
    onChange.mockClear();
    caretAfter("a");
    fireEvent.keyDown(pm, { key: "ArrowUp" });
    expect(onChange).not.toHaveBeenCalled();
    expect(window.getSelection()!.anchorNode?.textContent).toBe("before");
  });

  it("makes a line above a table that opens the note, from Up or from Enter at its first cell's start", () => {
    const up = mount("| a |\n| --- |\nafter");
    up.caretAfter("a");
    fireEvent.keyDown(up.container.querySelector(".ProseMirror")!, { key: "ArrowUp" });
    expect(up.onChange).toHaveBeenLastCalledWith("\n| a   |\n| --- |\nafter");
    cleanup();

    const enter = mount("| ab |\n| --- |\nafter");
    const pm = enter.container.querySelector(".ProseMirror") as HTMLElement;
    const cell = pm.querySelector("th")!;
    const range = document.createRange();
    range.setStart(cell.firstChild!, 0);
    pm.focus();
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    fireEvent.keyDown(pm, { key: "Enter" });
    expect(enter.onChange).toHaveBeenLastCalledWith("\n| ab  |\n| --- |\nafter");
  });

  it("puts the cursor on a new line under a table that ends the note, from a click under it", () => {
    const { container, onChange } = mount("| a |\n| --- |\n| 1 |");
    const pm = container.querySelector(".ProseMirror")!;
    // jsdom lays nothing out, so the table's bottom is 0 and any click below the top is under it.
    fireEvent.mouseDown(pm, { button: 0, clientY: 40 });
    expect(onChange).toHaveBeenLastCalledWith("| a   |\n| --- |\n| 1   |\n");
  });

  it("opens the table's menu from a right-click on a cell", () => {
    const onChange = vi.fn();
    const { container } = render(
      <>
        <RichNoteEditor
          value={"before\n| a | b |\n| --- | --- |\n| 1 | 2 |"}
          onChange={onChange}
          onFocus={() => {}}
          placeholder=""
        />
        <ContextMenuHost />
      </>,
    );
    const cell = [...container.querySelectorAll("td")].find((c) => c.textContent === "2")!;
    expect(fireEvent.contextMenu(cell)).toBe(false);
    const menu = screen.getByRole("menu", { name: "Table" });
    expect([...menu.querySelectorAll("[role=menuitem]")].map((b) => b.textContent)).toEqual([
      "Insert row above",
      "Insert row below",
      "Insert column left",
      "Insert column right",
      "Delete row",
      "Delete column",
      "Delete table",
    ]);
    // The cursor went into the cell that was right-clicked: its column goes.
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete column" }));
    expect(onChange).toHaveBeenLastCalledWith("before\n| a   |\n| --- |\n| 1   |");
    // Outside a table the note's text keeps the system menu, for its spelling suggestions.
    const text = [...container.querySelectorAll("p")].find((p) => p.textContent === "before")!;
    expect(fireEvent.contextMenu(text)).toBe(true);
  });

  // #1234: Tab and Shift+Tab were swallowed even when they changed nothing, so a keyboard-only person
  // could not leave the text. A key the browser is left to handle is not default-prevented.
  describe("leaving the note with the keyboard (#1234)", () => {
    // fireEvent returns false when the page cancelled the key.
    const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
      fireEvent.keyDown(el, { key: k, ...init });

    it("lets Tab and Shift+Tab through on plain text, changing nothing", () => {
      const { container, onChange, caretAfter } = mount("just a line");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("line");
      expect(key(pm, "Tab")).toBe(true);
      expect(key(pm, "Tab", { shiftKey: true })).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("keeps Tab for a list item, even the first, which cannot be indented", () => {
      const { container, onChange, caretAfter } = mount(". one\n. two");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("two");
      expect(key(pm, "Tab")).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith(". one\n  . two");
      expect(key(pm, "Tab", { shiftKey: true })).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith(". one\n. two");
      // The first item has nothing above it to go under: the key is still the list's, so it does not
      // throw the cursor out of the note by accident (Escape then Tab is the way out).
      const calls = onChange.mock.calls.length;
      caretAfter("one");
      expect(key(pm, "Tab")).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(calls);
      // Shift+Tab takes it out of the list, as it always did.
      expect(key(pm, "Tab", { shiftKey: true })).toBe(false);
      expect(onChange).toHaveBeenLastCalledWith("one\n. two");
    });

    it("keeps Shift+Tab in a table, even in the first cell", () => {
      const { container, caretAfter } = mount("| a | b |\n| --- | --- |");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("a");
      expect(key(pm, "Tab", { shiftKey: true })).toBe(false);
    });

    it("leaves on Escape then Tab or Shift+Tab, in a list and in a table too", () => {
      const list = mount(". one\n. two");
      const listPm = list.container.querySelector(".ProseMirror")!;
      list.caretAfter("two");
      // Escape itself is not taken: whatever else listens for it still hears it.
      expect(key(listPm, "Escape")).toBe(true);
      expect(key(listPm, "Tab")).toBe(true);
      expect(key(listPm, "Shift", { shiftKey: true })).toBe(true);
      expect(key(listPm, "Tab", { shiftKey: true })).toBe(true);
      expect(list.onChange).not.toHaveBeenCalled();
      cleanup();

      const table = mount("| a | b |\n| --- | --- |");
      const tablePm = table.container.querySelector(".ProseMirror")!;
      table.caretAfter("b");
      key(tablePm, "Escape");
      expect(key(tablePm, "Tab")).toBe(true);
      expect(table.onChange).not.toHaveBeenCalled();
    });

    it("leaves on Escape then Shift+Tab as WebKitGTK reports it", () => {
      const { container, onChange, caretAfter } = mount(". one\n  . two");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("two");
      key(pm, "Escape");
      // The keyCode is what ProseMirror's keymap goes by when the key has no name.
      expect(key(pm, "Unidentified", { code: "Tab", keyCode: 9, shiftKey: true })).toBe(true);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("forgets the Escape on any other key, and when the note loses focus", () => {
      const { container, caretAfter } = mount(". one\n. two");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("two");
      key(pm, "Escape");
      key(pm, "ArrowLeft");
      expect(key(pm, "Tab")).toBe(false);
      key(pm, "Escape");
      fireEvent.blur(pm);
      expect(key(pm, "Tab")).toBe(false);
    });

    it("forgets the Escape when the note is clicked into again", () => {
      const { container, caretAfter } = mount(". one\n. two");
      const pm = container.querySelector(".ProseMirror")!;
      caretAfter("two");
      key(pm, "Escape");
      fireEvent.mouseDown(pm);
      expect(key(pm, "Tab")).toBe(false);
    });

    it("says how to leave, in the note's own description", () => {
      const { container } = mount("one");
      expect(container.querySelector(".ProseMirror")?.getAttribute("aria-description")).toBe(
        "Esc then Tab leaves the note",
      );
    });
  });

  it("takes a new value from outside without echoing it back", () => {
    const { rerender, container, onChange } = mount("one");
    rerender(
      <RichNoteEditor value="**two**" onChange={onChange} onFocus={() => {}} placeholder="" />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("two");
    expect(onChange).not.toHaveBeenCalled();
  });
});

// Backspace and Delete around lists, as Docs and Notion have them: the first press takes the marker,
// the next takes the line and lands at the end of the line above. No press ever makes a marker.
describe("leaving a list with Backspace and Delete", () => {
  const editor = (value: string) => {
    const m = mount(value);
    const pm = m.container.querySelector<HTMLElement>(".ProseMirror")!;
    /** The cursor at `offset` in the `n`-th line's text (lines as drawn: each paragraph). */
    const caret = (n: number, offset: "start" | "end") => {
      const p = pm.querySelectorAll("p")[n];
      const range = document.createRange();
      const text = p.firstChild?.nodeType === Node.TEXT_NODE ? p.firstChild : null;
      if (text) range.setStart(text, offset === "start" ? 0 : text.textContent!.length);
      else range.setStart(p, 0);
      range.collapse(true);
      pm.focus();
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    };
    const press = (key: "Backspace" | "Delete") => fireEvent.keyDown(pm, { key });
    const lastCall = () => m.onChange.mock.calls[m.onChange.mock.calls.length - 1];
    /** The line the cursor is on, and how far along it. */
    const at = () => {
      const sel = window.getSelection()!;
      const p = (
        sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode!.parentElement!
      ).closest("p")!;
      return [p.textContent, sel.anchorOffset];
    };
    const last = () => lastCall()?.[0] as string;
    return { ...m, caret, press, at, last };
  };

  it("takes an empty item's box, then the line, and never makes a marker", () => {
    const e = editor("[] one\n[] ");
    e.caret(1, "start");
    e.press("Backspace");
    expect(e.last()).toBe("[] one\n");
    e.press("Backspace");
    expect(e.last()).toBe("[] one");
    expect(e.at()).toEqual(["one", 3]);
    const calls = e.onChange.mock.calls.length;
    e.press("Backspace");
    expect(e.onChange).toHaveBeenCalledTimes(calls);
    expect(e.container.querySelectorAll(".pm-rich-marker")).toHaveLength(1);
  });

  it("joins the line's text to the item above on the second press", () => {
    const e = editor("[] one\n[] two");
    e.caret(1, "start");
    e.press("Backspace");
    expect(e.last()).toBe("[] one\ntwo");
    e.press("Backspace");
    expect(e.last()).toBe("[] onetwo");
    expect(e.at()).toEqual(["onetwo", 3]);
  });

  it("outdents a nested item first, keeping its marker", () => {
    const e = editor(". one\n  [] ");
    e.caret(1, "start");
    e.press("Backspace");
    expect(e.last()).toBe(". one\n[] ");
    e.press("Backspace");
    expect(e.last()).toBe(". one\n");
    e.press("Backspace");
    expect(e.last()).toBe(". one");
    expect(e.at()).toEqual(["one", 3]);
  });

  it("lands at the end of the deepest item above", () => {
    const e = editor(". one\n  . deep\nafter");
    e.caret(2, "start");
    e.press("Backspace");
    expect(e.last()).toBe(". one\n  . deepafter");
    expect(e.at()).toEqual(["deepafter", 4]);
  });

  it("joins the two lists around a removed line when they are the same kind", () => {
    const e = editor(". one\n\n. two");
    e.caret(1, "start");
    e.press("Backspace");
    expect(e.last()).toBe(". one\n. two");
    expect(e.container.querySelectorAll("ul.pm-rich-list")).toHaveLength(1);
  });

  it("leaves lists of different kinds as two", () => {
    const e = editor(". one\n\n1. two");
    e.caret(1, "start");
    e.press("Backspace");
    expect(e.last()).toBe(". one\n1. two");
    expect(e.container.querySelectorAll("ul.pm-rich-list")).toHaveLength(2);
  });

  it("pulls the next line in with Delete at the end of the last item, then the lists join", () => {
    const e = editor(". one\ntail\n. two");
    e.caret(0, "end");
    e.press("Delete");
    expect(e.last()).toBe(". onetail\n. two");
    expect(e.at()).toEqual(["onetail", 3]);
    expect(e.container.querySelectorAll("ul.pm-rich-list")).toHaveLength(1);
  });

  it("pulls the next item's text in with Delete, making no marker", () => {
    const e = editor("[] one\n[] two\n[] three");
    e.caret(0, "end");
    e.press("Delete");
    expect(e.last()).toBe("[] onetwo\n[] three");
    expect(e.at()).toEqual(["onetwo", 3]);
  });

  it("pulls a nested item's text up with Delete", () => {
    const e = editor(". one\n  . two\n. three");
    e.caret(0, "end");
    e.press("Delete");
    expect(e.last()).toBe(". onetwo\n. three");
  });

  it("deletes an empty line before a list without marking it", () => {
    const e = editor("a\n\n. one");
    e.caret(1, "start");
    e.press("Delete");
    expect(e.last()).toBe("a\n. one");
  });

  it("leaves a table's own Backspace alone", () => {
    const e = editor("| a |\n| --- |\n| 1 |\nafter");
    // Cells hold their text directly, so the line under the table is the only paragraph.
    e.caret(0, "start");
    e.press("Backspace");
    expect(e.container.querySelector("table")).not.toBeNull();
    expect(e.container.querySelectorAll(".selectedCell").length).toBeGreaterThan(0);
  });
});

// One marker per table cell, written as plain text at the cell's start (cellMarkers).
describe("boxes and lists in table cells", () => {
  const TABLE = "| a   | b   |\n| --- | --- |\n| c   | d   |";
  const editor = (value: string) => {
    // The view, as the editor updates it: a selection of cells and typed text go through it.
    let view: EditorView | null = null;
    const capture = (v: EditorView) => {
      view = v;
    };
    vi.restoreAllMocks();
    const update = EditorView.prototype.updateState;
    vi.spyOn(EditorView.prototype, "updateState").mockImplementation(function (
      this: EditorView,
      state,
    ) {
      capture(this);
      update.call(this, state);
    });
    const m = mount(value);
    const pm = m.container.querySelector<HTMLElement>(".ProseMirror")!;
    const v = () => view!;
    /** Where each cell starts, row by row. */
    const cells = () => {
      const out: number[] = [];
      v().state.doc.descendants((n, pos) => {
        if (n.type.spec.tableRole === "cell" || n.type.spec.tableRole === "header_cell")
          out.push(pos);
        return true;
      });
      return out;
    };
    const select = (from: number, to: number) => {
      const at = cells();
      act(() =>
        v().dispatch(
          v().state.tr.setSelection(CellSelection.create(v().state.doc, at[from], at[to])),
        ),
      );
    };
    const cursor = (cell: number, offset: number) => {
      const pos = cells()[cell] + 1 + offset;
      act(() => v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, pos))));
    };
    /** Type at the cursor, one character at a time, through the typing rules. */
    const type = (text: string) => {
      for (const ch of text) {
        act(() => {
          const { from, to } = v().state.selection;
          const plain = () => v().state.tr.insertText(ch, from, to);
          if (!v().someProp("handleTextInput", (f) => f(v(), from, to, ch, plain)))
            v().dispatch(plain());
        });
      }
    };
    const format = (key: "bullet" | "number" | "checkbox") => act(() => m.ref.current!.format(key));
    const last = () => m.onChange.mock.calls[m.onChange.mock.calls.length - 1]?.[0] as string;
    // One transaction (the cursor into the first header cell) so the view is known.
    m.caretAfter("a");
    return { ...m, pm, v, cells, select, cursor, type, format, last };
  };
  afterEach(() => vi.restoreAllMocks());

  it("draws a cell's [ ] as a box you can tick, and writes it back", () => {
    const e = editor("| a      |\n| ------ |\n| [ ] go |");
    const box = e.container.querySelector("td [role=checkbox]")!;
    expect(box.getAttribute("aria-checked")).toBe("false");
    expect(e.container.querySelector("td")!.textContent).toBe("go");
    fireEvent.mouseDown(box);
    expect(e.last()).toBe("| a      |\n| ------ |\n| [x] go |");
    fireEvent.mouseDown(e.container.querySelector("td [role=checkbox]")!);
    expect(e.last()).toBe("| a      |\n| ------ |\n| [ ] go |");
  });

  it("puts a box in every cell of a selected row, and takes them off on the next press", () => {
    const e = editor(TABLE);
    e.select(2, 3);
    e.format("checkbox");
    expect(e.last()).toBe("| a     | b     |\n| ----- | ----- |\n| [ ] c | [ ] d |");
    e.format("checkbox");
    expect(e.last()).toBe(TABLE);
  });

  it("fills in only the cells that lack a box, keeping the ticks", () => {
    const e = editor("| a     | b   |\n| ----- | --- |\n| [x] c | • d |");
    e.select(2, 3);
    e.format("checkbox");
    expect(e.last()).toBe("| a     | b     |\n| ----- | ----- |\n| [x] c | [ ] d |");
  });

  it("numbers down a selection, then across", () => {
    const e = editor(TABLE);
    e.select(0, 3);
    e.format("number");
    expect(e.last()).toBe("| 1. a | 3. b |\n| ---- | ---- |\n| 2. c | 4. d |");
  });

  it("works on a column, and on the one cell with the cursor", () => {
    const e = editor(TABLE);
    e.select(1, 3);
    e.format("bullet");
    expect(e.last()).toBe("| a   | • b |\n| --- | --- |\n| c   | • d |");
    e.cursor(2, 1);
    e.format("number");
    expect(e.last()).toBe("| a    | • b |\n| ---- | --- |\n| 1. c | • d |");
    e.format("number");
    expect(e.last()).toBe("| a   | • b |\n| --- | --- |\n| c   | • d |");
  });

  it("toggles from the keyboard shortcut", () => {
    const e = editor(TABLE);
    e.cursor(2, 0);
    fireEvent.keyDown(e.pm, { key: "9", keyCode: 57, ctrlKey: true, shiftKey: true });
    expect(e.last()).toBe("| a     | b   |\n| ----- | --- |\n| [ ] c | d   |");
  });

  it("makes a box from [] typed at a cell's start, and ticks it from [x] typed after it", () => {
    const e = editor("| a   |\n| --- |\n|     |");
    e.cursor(1, 0);
    e.type("[] ");
    expect(e.container.querySelectorAll("td [role=checkbox]")).toHaveLength(1);
    e.type("milk");
    expect(e.last()).toBe("| a        |\n| -------- |\n| [ ] milk |");
    e.cursor(1, 1);
    e.type("[x] ");
    expect(e.container.querySelectorAll("td [role=checkbox]")).toHaveLength(1);
    expect(e.last()).toBe("| a        |\n| -------- |\n| [x] milk |");
  });

  it("puts text typed in front of a box after it", () => {
    const e = editor("| a      |\n| ------ |\n| [ ] go |");
    e.cursor(1, 0);
    e.type("to ");
    expect(e.last()).toBe("| a         |\n| --------- |\n| [ ] to go |");
    expect(e.v().state.selection.$from.parentOffset).toBe(4);
  });

  it("takes the box off with Backspace just after it, or Delete just before it", () => {
    for (const [offset, key] of [
      [1, "Backspace"],
      [0, "Delete"],
    ] as const) {
      const e = editor("| a      |\n| ------ |\n| [ ] go |");
      e.cursor(1, offset);
      fireEvent.keyDown(e.pm, { key });
      expect(e.last()).toBe("| a   |\n| --- |\n| go  |");
      cleanup();
    }
  });

  it("keeps the box when you Tab into its cell and type", () => {
    const e = editor("| a       |\n| ------- |\n| [ ] old |");
    e.cursor(0, 0);
    fireEvent.keyDown(e.pm, { key: "Tab" });
    e.type("new");
    expect(e.last()).toBe("| a       |\n| ------- |\n| [ ] new |");
  });

  it("does not throw away a last row that holds only boxes", () => {
    const e = editor("| a   |\n| --- |\n| [ ] |");
    e.cursor(1, 1);
    fireEvent.keyDown(e.pm, { key: "Enter" });
    expect(e.last()).toBe("| a   |\n| --- |\n| [ ] |\n|     |");
  });
});

// A number a cell starts with is the user's own unless the selection counts 1, 2, 3… with it.
describe("a cell's own leading number", () => {
  const table = (a: string, b = "") => {
    const w = Math.max(3, a.length, b.length);
    const row = (t: string) => `| ${t.padEnd(w)} |`;
    return [row("h"), `| ${"-".repeat(w)} |`, row(a), ...(b ? [row(b)] : [])].join("\n");
  };
  const press = (value: string, cell: string, key: "bullet" | "number" | "checkbox") => {
    const m = mount(value);
    m.caretAfter(cell);
    act(() => m.ref.current!.format(key));
    return m.onChange.mock.calls[0]?.[0] as string;
  };

  it("stays, with the marker in front of it", () => {
    expect(press(table("2024. Budget"), "Budget", "checkbox")).toBe(table("[ ] 2024. Budget"));
    expect(press(table("2. x"), "x", "bullet")).toBe(table("• 2. x"));
    expect(press(table("2024. Budget"), "Budget", "number")).toBe(table("1. 2024. Budget"));
  });

  it("is our marker when it is 1. in a cell alone", () => {
    expect(press(table("1. x"), "x", "checkbox")).toBe(table("[ ] x"));
    expect(press(table("1. x"), "x", "number")).toBe(table("x"));
  });

  it("is left in a link's or bold text's own label", () => {
    const link = "[1. Intro](https://example.org)";
    expect(press(table(link), "Intro", "checkbox")).toBe(table(`[ ] ${link}`));
    expect(press(table("**1. Intro**"), "Intro", "number")).toBe(table("1. **1. Intro**"));
  });
});

describe("a cell holding only a marker", () => {
  /** Type one character at the very end of the only body cell, through the typing rules. */
  const typeAtEnd = (cell: string, ch: string) => {
    let view: EditorView | null = null;
    const update = EditorView.prototype.updateState;
    const capture = (v: EditorView) => {
      view = v;
    };
    vi.spyOn(EditorView.prototype, "updateState").mockImplementation(function (
      this: EditorView,
      state,
    ) {
      capture(this);
      update.call(this, state);
    });
    const m = mount(`| h   |\n| --- |\n| ${cell.padEnd(3)} |`);
    m.caretAfter(cell);
    act(() => {
      const v = view!;
      v.dispatch(
        v.state.tr.setSelection(TextSelection.create(v.state.doc, v.state.selection.$from.end())),
      );
      const { from, to } = v.state.selection;
      const plain = () => v.state.tr.insertText(ch, from, to);
      if (!v.someProp("handleTextInput", (f) => f(v, from, to, ch, plain))) v.dispatch(plain());
    });
    vi.restoreAllMocks();
    return m.onChange.mock.calls[0]?.[0] as string;
  };

  it("takes what is typed straight after a number", () => {
    expect(typeAtEnd("3.", "5")).toBe("| h   |\n| --- |\n| 3.5 |");
  });

  it("keeps a lone bullet a bullet when text is typed after it", () => {
    expect(typeAtEnd("•", "m")).toBe("| h   |\n| --- |\n| • m |");
  });
});

describe("Backspace on a nested item with a child and a sibling after it", () => {
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const m = mount(". a\n  . b\n    . c\n  . d");
    m.caretAfter("b");
    // The start of "b".
    const sel = window.getSelection()!;
    sel.collapse(sel.anchorNode, 0);
    document.dispatchEvent(new Event("selectionchange"));
    fireEvent.keyDown(m.container.querySelector(".ProseMirror")!, { key, ...init });
    return m;
  };

  it("moves it out a level, keeping every line in its order and place", () => {
    for (const [key, init] of [
      ["Backspace", {}],
      ["Tab", { shiftKey: true }],
    ] as const) {
      const m = press(key, init);
      expect(m.onChange).toHaveBeenLastCalledWith(". a\n. b\n  . c\n  . d");
      cleanup();
    }
  });
});
