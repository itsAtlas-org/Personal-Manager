// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tables in the document editor: moving about in one, and changing its rows and columns. Forked from the
// Pinboard's editor (without its cell checkboxes, which Markdown has no way to say).

import type { Node as PMNode } from "prosemirror-model";
import {
  type Command,
  type EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  CellSelection,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  selectedRect,
  TableMap,
} from "prosemirror-tables";

import { docSchema as S } from "./schema";
import { say } from "../../kit/lib/words";

export type TableAction =
  "rowAbove" | "rowBelow" | "colLeft" | "colRight" | "deleteRow" | "deleteCol" | "deleteTable";

/** The table menu, in order. The deletes come last, as a group. */
export const TABLE_ACTIONS: { action: TableAction; label: string }[] = [
  { action: "rowAbove", label: say("Insert row above") },
  { action: "rowBelow", label: say("Insert row below") },
  { action: "colLeft", label: say("Insert column left") },
  { action: "colRight", label: say("Insert column right") },
  { action: "deleteRow", label: say("Delete row") },
  { action: "deleteCol", label: say("Delete column") },
  { action: "deleteTable", label: say("Delete table") },
];

/** Tab in a table: the next cell, and a new row from the last one. */
export const tabInTable: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (goToNextCell(1)(state, dispatch)) return true;
  if (selectedRect(state).table.attrs.fixed) return true;
  if (!dispatch) return true;
  addRowAfter(state, (tr) => {
    const next = state.apply(tr);
    goToNextCell(1)(next, (tr2) => {
      for (const step of tr2.steps) tr.step(step);
      tr.setSelection(tr2.selection.map(tr.doc, tr.mapping.slice(tr.steps.length)));
    });
    dispatch(tr);
  });
  return true;
};

export const shiftTabInTable: Command = (state, dispatch) =>
  isInTable(state) && goToNextCell(-1)(state, dispatch);

/** Enter in a table adds a row under the cursor's and moves down into it, same column. Enter on an
 *  empty last row (never the header) removes it and takes you out under the table, the way Enter on an
 *  empty item leaves the list. */
export const enterInTable: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (!dispatch) return true;
  const rect = selectedRect(state);
  const last = rect.table.lastChild!;
  if (rect.top === rect.map.height - 1 && rect.map.height > 1 && last.textContent === "") {
    const tablePos = rect.tableStart - 1;
    const rowEnd = tablePos + rect.table.nodeSize - 1;
    const tr = state.tr.delete(rowEnd - last.nodeSize, rowEnd);
    const after = tablePos + rect.table.nodeSize - last.nodeSize;
    const next = tr.doc.nodeAt(after);
    if (!(next?.type === S.nodes.paragraph && next.content.size === 0)) {
      tr.insert(after, S.nodes.paragraph.create());
    }
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch(tr.scrollIntoView());
    return true;
  }
  addRowAfter(state, (tr) => {
    const table = tr.doc.nodeAt(rect.tableStart - 1)!;
    let pos = rect.tableStart;
    for (let r = 0; r < rect.bottom; r++) pos += table.child(r).nodeSize;
    const row = tr.doc.nodeAt(pos)!;
    let cellPos = pos + 1;
    for (let c = 0; c < rect.left; c++) cellPos += row.child(c).nodeSize;
    tr.setSelection(TextSelection.create(tr.doc, cellPos + 1));
    dispatch(tr.scrollIntoView());
  });
  return true;
};

/** Blocks a cursor can be put in the text of. A table, or a rule, has none beside another. */
const holdsText = (n: PMNode | null | undefined) =>
  !!n && n.type !== S.nodes.table && n.type !== S.nodes.horizontal_rule;

/** Leave a block upward or downward: onto the text beside it, or onto a new empty paragraph when there
 *  is none, so you can always write above and below a table. */
export function leaveBlock(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  pos: number,
  block: PMNode,
  dir: 1 | -1,
): boolean {
  if (!dispatch) return true;
  const edge = dir > 0 ? pos + block.nodeSize : pos;
  const beside = dir > 0 ? state.doc.nodeAt(edge) : state.doc.resolve(edge).nodeBefore;
  const tr = state.tr;
  if (holdsText(beside)) tr.setSelection(Selection.near(tr.doc.resolve(edge), dir));
  else {
    tr.insert(edge, S.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, edge + 1));
  }
  dispatch(tr.scrollIntoView());
  return true;
}

/** Up or Down in a table: the cell above or below, in the same column. prosemirror-tables does this
 *  only for cells that hold paragraphs; these hold their text directly (a Markdown cell is one line). */
export function arrowInTable(dir: 1 | -1): Command {
  return (state, dispatch, view) => {
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const { $head } = sel;
    const role = $head.parent.type.spec.tableRole as string | undefined;
    if (role !== "cell" && role !== "header_cell") return false;
    // A cell whose text wraps: move between its lines first.
    if (view && !view.endOfTextblock(dir > 0 ? "down" : "up")) return false;
    const cellPos = $head.before();
    const $cell = state.doc.resolve(cellPos);
    const table = $cell.node(-1);
    const tableStart = $cell.start(-1);
    const next = TableMap.get(table).nextCell(cellPos - tableStart, "vert", dir);
    if (next == null) return leaveBlock(state, dispatch, $cell.before(-1), table, dir);
    if (!dispatch) return true;
    const target = state.doc.nodeAt(tableStart + next)!;
    const at = tableStart + next + 1 + Math.min($head.parentOffset, target.content.size);
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)).scrollIntoView());
    return true;
  };
}

/** Enter at the very start of a table's first cell, when nothing can be written above the table, makes
 *  a paragraph above it. */
export const lineAboveTable: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || !isInTable(state)) return false;
  const rect = selectedRect(state);
  if (rect.top !== 0 || rect.left !== 0) return false;
  const tablePos = rect.tableStart - 1;
  if (holdsText(state.doc.resolve(tablePos).nodeBefore)) return false;
  return leaveBlock(state, dispatch, tablePos, rect.table, -1);
};

/** Not in a file's table with joined cells: PM can't put rows and columns into one of those. */
const unlessFixed =
  (cmd: Command): Command =>
  (state, dispatch, view) =>
    isInTable(state) && selectedRect(state).table.attrs.fixed ? false : cmd(state, dispatch, view);

/** A column change that also keeps the table's per-column alignments lined up with its columns. */
function columnChange(
  cmd: Command,
  edit: (aligns: string[], left: number, right: number) => void,
): Command {
  return unlessFixed((state, dispatch) => {
    if (!dispatch || !isInTable(state)) return cmd(state);
    const { table, tableStart, left, right, map } = selectedRect(state);
    return cmd(state, (tr) => {
      const aligns = [...(table.attrs.aligns as string[])];
      while (aligns.length < map.width) aligns.push("none");
      edit(aligns, left, right);
      tr.setNodeAttribute(tableStart - 1, "aligns", aligns);
      dispatch(tr);
    });
  });
}

/** A row or column delete that leaves the cursor in the cell that took the deleted one's place.
 *  Deleting every row or column is refused, which prosemirror-tables only checks when it runs. */
function stayInTable(cmd: Command, axis: "row" | "col"): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { tableStart, top, left, bottom, right, map: before } = selectedRect(state);
    const all =
      axis === "row" ? top === 0 && bottom === before.height : left === 0 && right === before.width;
    if (all) return false;
    if (!dispatch) return true;
    return cmd(state, (tr) => {
      const map = TableMap.get(tr.doc.nodeAt(tableStart - 1)!);
      const r = Math.min(top, map.height - 1);
      const c = Math.min(left, map.width - 1);
      const cell = tableStart + map.map[r * map.width + c];
      tr.setSelection(TextSelection.near(tr.doc.resolve(cell + 1)));
      dispatch(tr);
    });
  };
}

export const TABLE_COMMANDS: Record<TableAction, Command> = {
  rowAbove: unlessFixed(addRowBefore),
  rowBelow: unlessFixed(addRowAfter),
  colLeft: columnChange(addColumnBefore, (a, left) => a.splice(left, 0, "none")),
  colRight: columnChange(addColumnAfter, (a, _left, right) => a.splice(right, 0, "none")),
  deleteRow: unlessFixed(stayInTable(deleteRow, "row")),
  deleteCol: columnChange(stayInTable(deleteColumn, "col"), (a, left, right) =>
    a.splice(left, right - left),
  ),
  deleteTable,
};

/** Backspace or Delete with every cell selected removes the table; prosemirror-tables on its own would
 *  only empty the cells. */
export const deleteSelectedTable: Command = (state, dispatch) => {
  const sel = state.selection;
  if (!(sel instanceof CellSelection) || !sel.isRowSelection() || !sel.isColSelection()) {
    return false;
  }
  return deleteTable(state, dispatch);
};

/** A Markdown table's first row is its header and no other is, so the cells are kept that way: what is
 *  on screen is what will be saved. */
export const headerRow = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some((t) => t.docChanged)) return null;
    const tr = state.tr;
    state.doc.descendants((block, pos) => {
      if (block.isTextblock) return false;
      if (block.type !== S.nodes.table) return true;
      let rowPos = pos + 1;
      block.forEach((row, _offset, r) => {
        const want = r === 0 ? S.nodes.table_header : S.nodes.table_cell;
        let cellPos = rowPos + 1;
        row.forEach((cell) => {
          if (cell.type !== want) tr.setNodeMarkup(cellPos, want, cell.attrs);
          cellPos += cell.nodeSize;
        });
        rowPos += row.nodeSize;
      });
      return false;
    });
    return tr.docChanged ? tr : null;
  },
});

/** A new table after the block the cursor is in, with the cursor in its first cell. */
export function insertTable(cols: number, rows: number): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    if (!dispatch) return true;
    const { $from } = state.selection;
    const at = $from.depth > 0 ? $from.after(1) : state.doc.content.size;
    const row = (header: boolean) =>
      S.nodes.table_row.create(
        null,
        Array.from({ length: cols }, () =>
          (header ? S.nodes.table_header : S.nodes.table_cell).create(),
        ),
      );
    const table = S.nodes.table.create(
      { aligns: Array.from({ length: cols }, () => "none") },
      Array.from({ length: rows }, (_, r) => row(r === 0)),
    );
    const tr = state.tr.insert(at, table);
    tr.setSelection(TextSelection.create(tr.doc, at + 3));
    dispatch(tr.scrollIntoView());
    return true;
  };
}
