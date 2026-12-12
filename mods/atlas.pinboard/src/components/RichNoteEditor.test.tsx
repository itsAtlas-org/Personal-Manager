// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
