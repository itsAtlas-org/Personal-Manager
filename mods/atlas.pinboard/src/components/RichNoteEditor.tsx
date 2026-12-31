// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A pinboard note as a Google Docs-style editor (#1030): no Markdown marker is ever on screen. Bobby,
// after live preview: "something like the table when editing im still in the default text editing
// ... lets add in what the second option was then, the more advanced, google option".
//
// Built on ProseMirror (model/state/view/commands/keymap/inputrules/schema-list/tables; no history
// — the board owns Ctrl+Z). The document model and the exact text bridge live in
// lib/pinboard/richNote.ts; this file is the editor around them: keys, typing shortcuts, the list
// marker views, table editing and the toolbar's commands.
//
// The note is still Markdown text. Every change is serialised back to text and handed up through
// `onChange`; a new `value` from outside (an undo, another device) is parsed in afresh. A note the
// bridge can't hold exactly never reaches this editor (NoteBody checks `roundTrips` first).

import { forwardRef, memo, useEffect, useImperativeHandle, useRef } from "react";
import type { Node as PMNode, NodeType } from "prosemirror-model";
import {
  EditorState,
  Plugin,
  Selection,
  TextSelection,
  type Command,
  type Transaction,
} from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import {
  baseKeymap,
  chainCommands,
  setBlockType,
  toggleMark,
  wrapIn,
  lift,
  joinTextblockBackward,
  joinTextblockForward,
} from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import { InputRule, inputRules } from "prosemirror-inputrules";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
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
  tableEditing,
  TableMap,
} from "prosemirror-tables";
import {
  markerKind,
  nextToken,
  noteSchema as S,
  parseNote,
  serializeNote,
  toggleToken,
} from "../lib/pinboard/richNote";
import {
  cellBoxes,
  cellBoxRule,
  deleteCellBox,
  loneBulletRule,
  pastMarker,
  toggleCellMarkers,
} from "../lib/pinboard/richCells";
import { isRomanToken } from "../lib/pinboard/notesMarkdown";
import { LEAVE_NOTE_HINT, leaveArmedAfter } from "../lib/pinboard/leaveNote";
import { TABLE_ACTIONS, type Align, type TableAction } from "../lib/pinboard/noteTables";
import { openLink } from "../lib/linkFailure";
import { canOpenLink } from "../lib/pinboard/links";
import { openContextMenu, type MenuItem } from "../../../../src/kit/lib/contextMenu";
import { say } from "../../../../src/kit/lib/words";

export type RichFormat = "bold" | "italic" | "heading" | "bullet" | "number" | "checkbox";

export interface RichNoteEditorHandle {
  focus: () => void;
  format: (key: RichFormat) => void;
  insertTable: (cols: number, rows: number) => void;
  /** Change the table the cursor is in (the Table button's menu while the cursor is in a table). */
  table: (action: TableAction) => void;
  /** Whether `action` can apply where the cursor is: a table's only row or column can't be deleted
   *  on its own, only with the table. */
  canTable: (action: TableAction) => boolean;
}

export type { TableAction };

// --- list helpers --------------------------------------------------------------------------------

/** The list item the selection is in, and where it starts, or null. */
function itemAt(state: EditorState): { node: PMNode; pos: number } | null {
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type === S.nodes.list_item)
      return { node: $from.node(d), pos: $from.before(d) };
  }
  return null;
}

/** Set the marker of every list item the selection touches. */
function setTokens(token: (old: string) => string): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    const tr = state.tr;
    let found = false;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type !== S.nodes.list_item) return true;
      found = true;
      tr.setNodeMarkup(pos, null, { ...node.attrs, token: token(node.attrs.token as string) });
      return true;
    });
    if (!found) return false;
    dispatch?.(tr);
    return true;
  };
}

const KIND_TOKEN: Record<"bullet" | "number" | "checkbox", string> = {
  bullet: ".",
  number: "1.",
  checkbox: "[]",
};

const isKind = (token: string, kind: "bullet" | "number" | "checkbox") => {
  const k = markerKind(token);
  if (kind === "bullet") return k === "bullet" || k === "dash";
  if (kind === "checkbox") return k === "task" || k === "ticked";
  return k === "number";
};

/** The toolbar's list buttons: out of a list when the item already is that kind, the item switched
 *  to it when it is another kind, and the line made a list when it isn't in one. */
function toggleList(kind: "bullet" | "number" | "checkbox"): Command {
  return (state, dispatch, view) => {
    const item = itemAt(state);
    if (item) {
      if (isKind(item.node.attrs.token as string, kind)) return liftItem(state, dispatch);
      return setTokens(() => KIND_TOKEN[kind])(state, dispatch);
    }
    if (!wrapInList(S.nodes.list)(state)) return false;
    if (dispatch) {
      wrapInList(S.nodes.list)(
        state,
        (tr) => {
          const next = state.apply(tr);
          setTokens(() => KIND_TOKEN[kind])(next, (tr2) => {
            for (const step of tr2.steps) tr.step(step);
          });
          dispatch(tr);
        },
        view,
      );
    }
    return true;
  };
}

/** Enter in a list: an empty item leaves the list (as it does in the text), any other starts the
 *  next item with the marker that follows this one's. */
const enterInList: Command = (state, dispatch) => {
  const item = itemAt(state);
  if (!item || !state.selection.empty) return false;
  const para = state.selection.$from.parent;
  if (para.content.size === 0 && state.selection.$from.node(-1) === item.node) {
    return liftItem(state, dispatch);
  }
  const token = item.node.attrs.token as string;
  return splitListItem(S.nodes.list_item, { token: nextToken(token), gap: item.node.attrs.gap })(
    state,
    dispatch,
  );
};

/** `liftListItem`, for every key that takes an item out a level. A nested item's following siblings
 *  end up under it, and when it already has a list of its own the library tries to give it a second
 *  one, which the note can't hold (it threw). So they go onto that list first: every line stays in
 *  its order and at its depth. */
const liftItem: Command = (state, dispatch) => {
  const liftOne = liftListItem(S.nodes.list_item);
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (n) => n.firstChild?.type === S.nodes.list_item);
  const last = range && range.parent.child(range.endIndex - 1);
  if (
    !range ||
    $from.node(range.depth - 1).type !== S.nodes.list_item ||
    range.endIndex === range.parent.childCount ||
    last?.lastChild?.type !== S.nodes.list
  )
    return liftOne(state, dispatch);
  const following = range.parent.content.cut(
    range.end - range.$from.start(range.depth),
    range.parent.content.size,
  );
  // Just inside the end of the item's own list, which closes before the item does.
  const moved = state.tr
    .delete(range.end, range.$from.end(range.depth))
    .insert(range.end - 2, following);
  return liftOne(
    state.apply(moved),
    dispatch &&
      ((tr) => {
        for (const step of tr.steps) moved.step(step);
        moved.setSelection(Selection.fromJSON(moved.doc, tr.selection.toJSON()));
        dispatch(moved.scrollIntoView());
      }),
  );
};

/** Backspace at the very start of a list item takes it out of the list, rather than joining it to
 *  the item above. */
const backspaceInList: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || !itemAt(state)) return false;
  if ($from.node(-1).type !== S.nodes.list_item || $from.index(-1) !== 0) return false;
  return liftItem(state, dispatch);
};

/** Join the two lists that meet at `pos`, when they are lists of one kind. */
function joinLists(tr: Transaction, pos: number): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(pos);
  if (nodeBefore?.type !== S.nodes.list || nodeAfter?.type !== S.nodes.list) return;
  const kind = (item: PMNode) => {
    const k = markerKind(item.attrs.token as string);
    return k === "dash" ? "bullet" : k === "ticked" ? "task" : k;
  };
  if (kind(nodeBefore.lastChild!) === kind(nodeAfter.firstChild!)) tr.join(pos);
}

/** Where the note's `index`-th top-level block starts. */
function blockStart(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return pos;
}

/** Run a text-joining command, then join the lists it brought together after block `index`. */
function joinThen(join: Command, index: number): Command {
  return (state, dispatch, view) =>
    join(
      state,
      dispatch &&
        ((tr) => {
          if (index + 1 < tr.doc.childCount) joinLists(tr, blockStart(tr.doc, index + 1));
          dispatch(tr.scrollIntoView());
        }),
      view,
    );
}

/** Backspace at the start of the line under a list: the line goes, its text onto the end of the item
 *  above. ProseMirror's own Backspace wraps the line in a new list item instead, which put a bullet
 *  back each time one had just been taken off. */
const backspaceAfterList: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || $from.depth !== 1) return false;
  const index = $from.index(0);
  if ($from.parent.type !== S.nodes.paragraph || index === 0) return false;
  if (state.doc.child(index - 1).type !== S.nodes.list) return false;
  return joinThen(joinTextblockBackward, index - 1)(state, dispatch, view);
};

/** Delete at the end of an item pulls the next line's text up into it, marker and all gone; on an
 *  empty line above a list it removes the line. */
const deleteAroundList: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset < $from.parent.content.size) return false;
  const index = $from.index(0);
  if ($from.depth === 1) {
    const next = state.doc.maybeChild(index + 1);
    if ($from.parent.type !== S.nodes.paragraph || $from.parent.content.size > 0) return false;
    if (next?.type !== S.nodes.list) return false;
    if (dispatch) {
      const at = $from.before(1);
      const tr = state.tr.delete(at, $from.after(1));
      tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
      joinLists(tr, at);
      dispatch(tr.scrollIntoView());
    }
    return true;
  }
  if ($from.node(1).type !== S.nodes.list) return false;
  const after = Selection.findFrom(state.doc.resolve($from.after()), 1, true)?.$head;
  if (after?.parent.type !== S.nodes.paragraph || after.index(0) > index + 1) return false;
  if (after.depth > 1 && after.node(1).type !== S.nodes.list) return false;
  return joinThen(joinTextblockForward, index)(state, dispatch, view);
};

// --- tables --------------------------------------------------------------------------------------

/** `goToNextCell`, selecting the cell's text but not its marker. */
function nextCell(dir: -1 | 1): Command {
  return (state, dispatch) =>
    goToNextCell(dir)(
      state,
      dispatch &&
        ((tr) => {
          const past = pastMarker(state.apply(tr));
          if (past) tr.setSelection(past.map(tr.doc, tr.mapping.slice(tr.steps.length)));
          dispatch(tr);
        }),
    );
}

/** Tab in a table: the next cell, and a new row from the last one — as Tab did in the text. */
const tabInTable: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (nextCell(1)(state, dispatch)) return true;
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

/** Enter in a table adds a row under the cursor's and moves down into it, same column. Enter on an
 *  empty last row (never the header) removes it and takes you out under the table, the way Enter on
 *  an empty list item leaves the list, and as Enter in a text table always did. */
const enterInTable: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (!dispatch) return true;
  const rect = selectedRect(state);
  const last = rect.table.lastChild!;
  // A box counts as something in the row (its `leafText`), so a row of boxes is not thrown away.
  if (rect.top === rect.map.height - 1 && rect.map.height > 1 && last.textContent === "") {
    const tablePos = rect.tableStart - 1;
    const rowEnd = tablePos + rect.table.nodeSize - 1;
    const tr = state.tr.delete(rowEnd - last.nodeSize, rowEnd);
    const after = tablePos + rect.table.nodeSize - last.nodeSize;
    const next = tr.doc.nodeAt(after);
    if (!(next?.type === S.nodes.paragraph && next.content.size === 0))
      tr.insert(after, S.nodes.paragraph.create());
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

/** Whether the cursor can't step off a table in direction `dir` onto text of its own: the table opens
 *  (up) or ends (down) the note, or sits against another table or a rule. A new empty line goes
 *  there, so you can always write above and below a table, as you can in Google Docs. */
function needsLine(doc: PMNode, tablePos: number, table: PMNode, dir: 1 | -1): boolean {
  const next = dir > 0 ? doc.nodeAt(tablePos + table.nodeSize) : doc.resolve(tablePos).nodeBefore;
  return !next || next.type === S.nodes.table || next.type === S.nodes.horizontal_rule;
}

/** Leave the table at `tablePos` upward or downward: onto the text beside it, or onto a new empty
 *  line when there's none (`needsLine`). */
function leaveTable(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  tablePos: number,
  table: PMNode,
  dir: 1 | -1,
): boolean {
  if (!dispatch) return true;
  const edge = dir > 0 ? tablePos + table.nodeSize : tablePos;
  const tr = state.tr;
  if (needsLine(state.doc, tablePos, table, dir)) {
    tr.insert(edge, S.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, edge + 1));
  } else {
    tr.setSelection(Selection.near(tr.doc.resolve(edge), dir));
  }
  dispatch(tr.scrollIntoView());
  return true;
}

/** Up or Down in a table: the cell above or below, in the same column. prosemirror-tables does this
 *  only for cells that hold paragraphs; a note's cells hold their text directly (a Markdown cell is
 *  one line), so its arrow keys never fired and the browser moved the caret in document order, to the
 *  next cell along the row. Off the top or bottom row the cursor leaves the table (`leaveTable`). */
function arrowInTable(dir: 1 | -1): Command {
  return (state, dispatch, view) => {
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const $head = sel.$head;
    const role = $head.parent.type.spec.tableRole as string | undefined;
    if (role !== "cell" && role !== "header_cell") return false;
    // A cell whose text wraps: move between its lines first, as anywhere else.
    if (view && !view.endOfTextblock(dir > 0 ? "down" : "up")) return false;
    const cellPos = $head.before();
    const $cell = state.doc.resolve(cellPos);
    const table = $cell.node(-1);
    const tableStart = $cell.start(-1);
    const next = TableMap.get(table).nextCell(cellPos - tableStart, "vert", dir);
    if (next == null) return leaveTable(state, dispatch, $cell.before(-1), table, dir);
    if (!dispatch) return true;
    const target = state.doc.nodeAt(tableStart + next)!;
    const boxed = target.firstChild?.type === S.nodes.cell_box ? 1 : 0;
    const offset = Math.max(boxed, Math.min($head.parentOffset, target.content.size));
    const at = tableStart + next + 1 + offset;
    dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)).scrollIntoView());
    return true;
  };
}

/** Enter at the very start of a table's first cell, when nothing can be written above the table
 *  (`needsLine`), makes a line above it: Google Docs' way to get above a table that opens the page.
 *  Anywhere else in the table Enter adds a row (`enterInTable`). */
const lineAboveTable: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !isInTable(state)) return false;
  // The start of a cell's text, which is after its box if it has one.
  const boxed = $from.parent.firstChild?.type === S.nodes.cell_box ? 1 : 0;
  if ($from.parentOffset > boxed) return false;
  const rect = selectedRect(state);
  if (rect.top !== 0 || rect.left !== 0) return false;
  const tablePos = rect.tableStart - 1;
  if (!needsLine(state.doc, tablePos, rect.table, -1)) return false;
  return leaveTable(state, dispatch, tablePos, rect.table, -1);
};

/** Right-click on a table cell: the table's menu, the same changes as the Table button, for the cell
 *  under the pointer. Bobby: "Make the table edit thing right menu usable". The cursor goes into that
 *  cell first, unless a selection of several cells already covers it (so deleting two selected rows
 *  works from here too). The note's other text keeps the system menu, for its spelling suggestions. */
function tableMenu(view: EditorView, e: MouseEvent): boolean {
  if (e.shiftKey || !(e.target instanceof Element)) return false;
  const cell = e.target.closest("td, th");
  if (!cell || !view.dom.contains(cell)) return false;
  let start: number;
  try {
    start = view.posAtDOM(cell, 0);
  } catch {
    return false;
  }
  const { state } = view;
  const sel = state.selection;
  const covered =
    sel instanceof CellSelection &&
    sel.ranges.some((r) => r.$from.pos <= start && start <= r.$to.pos);
  if (!covered) {
    const hit = view.posAtCoords({ left: e.clientX, top: e.clientY });
    const sameCell = hit && state.doc.resolve(hit.pos).parent === state.doc.resolve(start).parent;
    view.dispatch(
      state.tr.setSelection(TextSelection.create(state.doc, sameCell ? hit.pos : start)),
    );
  }
  view.focus();
  const items: MenuItem[] = TABLE_ACTIONS.flatMap(({ action, label }): MenuItem[] => [
    ...(action === "deleteRow" ? [{ kind: "separator" } as const] : []),
    {
      label,
      danger: action.startsWith("delete"),
      disabled: !TABLE[action](view.state),
      onSelect: () => {
        TABLE[action](view.state, view.dispatch, view);
        view.focus();
      },
    },
  ]);
  openContextMenu(e, say("Table"), items);
  return true;
}

/** A click in the empty space under a table that ends the note puts the cursor on a new line under
 *  it. Left alone, the click lands in the nearest cell and there's no way out of the table to write
 *  below it. */
function clickUnderTable(view: EditorView, e: MouseEvent): boolean {
  if (e.button !== 0) return false;
  const doc = view.state.doc;
  const last = doc.lastChild;
  if (!last || last.type !== S.nodes.table) return false;
  const tablePos = doc.content.size - last.nodeSize;
  const dom = view.nodeDOM(tablePos);
  if (!(dom instanceof HTMLElement) || e.clientY <= dom.getBoundingClientRect().bottom)
    return false;
  e.preventDefault();
  leaveTable(view.state, view.dispatch, tablePos, last, 1);
  view.focus();
  return true;
}

/** A column change that also keeps the table's per-column alignments (`aligns`, from the Markdown
 *  delimiter row) lined up with its columns; prosemirror-tables knows nothing of them. */
function columnChange(
  cmd: Command,
  edit: (aligns: Align[], left: number, right: number) => void,
): Command {
  return (state, dispatch) => {
    if (!dispatch || !isInTable(state)) return cmd(state);
    const { table, tableStart, left, right } = selectedRect(state);
    return cmd(state, (tr) => {
      const aligns = [...(table.attrs.aligns as Align[])];
      // A new table has none yet: every column is unaligned until the Markdown says otherwise.
      while (aligns.length < right) aligns.push("none");
      edit(aligns, left, right);
      tr.setNodeAttribute(tableStart - 1, "aligns", aligns);
      dispatch(tr);
    });
  };
}

/** A row or column delete that leaves the cursor in the cell that took the deleted one's place, as
 *  Docs does; on its own the cursor would fall out of the table. Deleting every row or column is
 *  refused, which prosemirror-tables only checks when it runs, so `canTable` asks here. */
function stayInTable(cmd: Command, axis: "row" | "col"): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { tableStart, top, left, bottom, right, map: before } = selectedRect(state);
    const all =
      axis === "row" ? top === 0 && bottom === before.height : left === 0 && right === before.width;
    if (all) return false;
    if (!dispatch) return true;
    return cmd(state, (tr) => {
      const table = tr.doc.nodeAt(tableStart - 1)!;
      const map = TableMap.get(table);
      const r = Math.min(top, map.height - 1);
      const c = Math.min(left, map.width - 1);
      const cell = tableStart + map.map[r * map.width + c];
      tr.setSelection(TextSelection.near(tr.doc.resolve(cell + 1)));
      dispatch(tr);
    });
  };
}

const TABLE: Record<TableAction, Command> = {
  rowAbove: addRowBefore,
  rowBelow: addRowAfter,
  colLeft: columnChange(addColumnBefore, (a, left) => a.splice(left, 0, "none")),
  colRight: columnChange(addColumnAfter, (a, _l, right) => a.splice(right, 0, "none")),
  deleteRow: stayInTable(deleteRow, "row"),
  deleteCol: columnChange(stayInTable(deleteColumn, "col"), (a, left, right) =>
    a.splice(left, right - left),
  ),
  deleteTable,
};

/** Backspace or Delete with every cell selected removes the table, as in Docs; prosemirror-tables on
 *  its own would only empty the cells. */
const deleteSelectedTable: Command = (state, dispatch) => {
  const sel = state.selection;
  if (!(sel instanceof CellSelection) || !sel.isRowSelection() || !sel.isColSelection())
    return false;
  return deleteTable(state, dispatch);
};

/** The note's first table row is its header (the Markdown has nowhere to say otherwise), so keep the
 *  cells that way after a row is added above it or the header row is deleted: what's on screen is
 *  what will be saved. */
const headerRow = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some((t) => t.docChanged)) return null;
    const tr = state.tr;
    state.doc.forEach((block, offset) => {
      if (block.type !== S.nodes.table) return;
      let rowPos = offset + 1;
      block.forEach((row, _o, r) => {
        const want = r === 0 ? S.nodes.table_header : S.nodes.table_cell;
        let cellPos = rowPos + 1;
        row.forEach((cell) => {
          if (cell.type !== want) tr.setNodeMarkup(cellPos, want, cell.attrs);
          cellPos += cell.nodeSize;
        });
        rowPos += row.nodeSize;
      });
    });
    return tr.docChanged ? tr : null;
  },
});

function createTable(cols: number, rows: number): PMNode {
  const row = (header: boolean) =>
    S.nodes.table_row.create(
      null,
      Array.from({ length: cols }, () =>
        (header ? S.nodes.table_header : S.nodes.table_cell).create(),
      ),
    );
  return S.nodes.table.create({ aligns: [] }, [
    row(true),
    ...Array.from({ length: Math.max(0, rows - 1) }, () => row(false)),
  ]);
}

// --- typing shortcuts ----------------------------------------------------------------------------

/** Typing a marker at the start of a line makes it that block — the same markers the note has always
 *  understood, so muscle memory carries over. In a list item, it switches that item's marker. */
function markerRule(re: RegExp, token: (m: RegExpMatchArray) => string): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== S.nodes.paragraph || $start.parentOffset !== 0) return null;
    const tr = state.tr.delete(start, end);
    const item = itemAt(state);
    if (item) {
      tr.setNodeMarkup(item.pos, null, { ...item.node.attrs, token: token(match) });
      return tr;
    }
    const next = state.apply(tr);
    let out: Transaction | null = null;
    wrapInList(S.nodes.list)(next, (wrap) => {
      for (const step of wrap.steps) tr.step(step);
      const after = state.apply(tr);
      setTokens(() => token(match))(after, (set) => {
        for (const step of set.steps) tr.step(step);
      });
      out = tr;
    });
    return out;
  });
}

function blockRule(re: RegExp, type: NodeType, attrs: (m: RegExpMatchArray) => object): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== S.nodes.paragraph || itemAt(state)) return null;
    const tr = state.tr.delete(start, end);
    tr.setBlockType(start, start, type, attrs(match));
    return tr;
  });
}

function markRule(re: RegExp, mark: () => ReturnType<typeof S.marks.strong.create>): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const inner = match[1];
    const at = start + match[0].indexOf(inner);
    const tr = state.tr;
    tr.addMark(at, at + inner.length, mark());
    tr.delete(at + inner.length, end);
    tr.delete(start, at);
    tr.removeStoredMark(mark().type);
    return tr;
  });
}

const rules = inputRules({
  rules: [
    cellBoxRule,
    loneBulletRule,
    markerRule(/^([.*])\s$/, (m) => m[1]),
    markerRule(/^([-+])\s$/, (m) => m[1]),
    markerRule(/^(\d+\.)\s$/, (m) => m[1]),
    markerRule(/^(\[[ xX]?\])\s$/, (m) => m[1]),
    markerRule(/^([ivxlcdm]+\.)\s$/i, (m) => (isRomanToken(m[1]) ? m[1] : "1.")),
    blockRule(/^(#{1,6})\s$/, S.nodes.heading, (m) => ({ level: m[1].length, prefix: null })),
    new InputRule(/^>\s$/, (state, _m, start, end) => {
      if (itemAt(state)) return null;
      const tr = state.tr.delete(start, end);
      let out: Transaction | null = null;
      wrapIn(S.nodes.blockquote)(state.apply(tr), (w) => {
        for (const step of w.steps) tr.step(step);
        out = tr;
      });
      return out;
    }),
    new InputRule(/^([-*_])\1\1$/, (state, _m, start, end) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== S.nodes.paragraph || itemAt(state)) return null;
      return state.tr.replaceRangeWith(
        $start.before(),
        end,
        S.nodes.horizontal_rule.create({ raw: "---" }),
      );
    }),
    markRule(/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, () => S.marks.strong.create()),
    markRule(/(?<![*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, () => S.marks.em.create()),
    markRule(/~~([^~\s](?:[^~]*[^~\s])?)~~$/, () => S.marks.strike.create()),
    markRule(/`([^`]+)`$/, () => S.marks.code.create()),
  ],
});

// --- the list item's drawn marker ----------------------------------------------------------------

/** Draw `el` as a checkbox, ticked or not. */
function drawBox(el: HTMLElement, ticked: boolean) {
  el.setAttribute("role", "checkbox");
  el.setAttribute("aria-checked", String(ticked));
  el.setAttribute("aria-label", ticked ? say("Done") : say("Not done"));
}

/** A table cell's box. A click ticks it; from the keyboard, type "[x] " or "[] " after it. */
class CellBoxView implements NodeView {
  dom: HTMLElement;
  constructor(
    private node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement("span");
    this.dom.contentEditable = "false";
    this.dom.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const pos = getPos();
      if (pos == null) return;
      const state = this.node.attrs.state === " " ? "x" : " ";
      view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, state }));
    });
    this.draw();
  }
  private draw() {
    const ticked = this.node.attrs.state !== " ";
    this.dom.className = `pm-rich-marker pm-rich-cellbox pm-rich-${ticked ? "ticked" : "task"}`;
    drawBox(this.dom, ticked);
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  // The press is the box's own, not the start of a cell selection; a right-click still reaches the
  // table's menu.
  stopEvent(e: Event) {
    return e.type === "mousedown" && (e as MouseEvent).button === 0;
  }
  ignoreMutation() {
    return true;
  }
}

/** A list item drawn as its marker (a bullet, a dash, a number, a checkbox you can tick) beside its
 *  text. The marker is not editable; the token behind it is what the note's text keeps. */
class ItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private marker: HTMLElement;
  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement("li");
    this.marker = document.createElement("span");
    this.marker.contentEditable = "false";
    this.marker.addEventListener("mousedown", (e) => {
      const kind = markerKind(this.node.attrs.token as string);
      if (kind !== "task" && kind !== "ticked") return;
      e.preventDefault();
      const pos = this.getPos();
      if (pos == null) return;
      this.view.dispatch(
        this.view.state.tr.setNodeMarkup(pos, null, {
          ...this.node.attrs,
          token: toggleToken(this.node.attrs.token as string),
        }),
      );
    });
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "pm-rich-item";
    this.dom.append(this.marker, this.contentDOM);
    this.draw();
  }
  private draw() {
    const token = this.node.attrs.token as string;
    const kind = markerKind(token);
    this.dom.dataset.marker = kind;
    this.marker.className = `pm-rich-marker pm-rich-${kind}`;
    this.marker.textContent =
      kind === "bullet" ? "•" : kind === "dash" ? "–" : kind === "number" ? token : "";
    if (kind === "task" || kind === "ticked") {
      drawBox(this.marker, kind === "ticked");
    } else {
      this.marker.removeAttribute("role");
      this.marker.removeAttribute("aria-checked");
      this.marker.removeAttribute("aria-label");
    }
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }
  stopEvent(e: Event) {
    return this.marker.contains(e.target as Node);
  }
  ignoreMutation(m: MutationRecord | { type: "selection"; target: Node }) {
    return this.marker.contains(m.target);
  }
}

/** The empty note's prompt, drawn as a decoration so it is never part of the text. */
function placeholder(text: string) {
  return new Plugin({
    props: {
      decorations(state) {
        const doc = state.doc;
        if (doc.childCount !== 1 || doc.firstChild!.content.size > 0) return null;
        if (doc.firstChild!.type !== S.nodes.paragraph) return null;
        return DecorationSet.create(doc, [
          Decoration.node(0, doc.firstChild!.nodeSize, {
            class: "pm-rich-empty",
            "data-placeholder": text,
          }),
        ]);
      },
    },
  });
}

// --- the component -------------------------------------------------------------------------------

interface Props {
  value: string;
  onChange: (next: string) => void;
  onFocus: () => void;
  placeholder: string;
  /** Told when the cursor moves into or out of a table, so the toolbar can offer table changes. */
  onInTable?: (inTable: boolean) => void;
}

function headingToggle(): Command {
  return (state, dispatch) => {
    const parent = state.selection.$from.parent;
    if (parent.type === S.nodes.heading) return setBlockType(S.nodes.paragraph)(state, dispatch);
    return setBlockType(S.nodes.heading, { level: 1, prefix: null })(state, dispatch);
  };
}

const FORMAT: Record<RichFormat, Command> = {
  bold: toggleMark(S.marks.strong),
  italic: toggleMark(S.marks.em),
  heading: headingToggle(),
  bullet: chainCommands(toggleCellMarkers("bullet"), toggleList("bullet")),
  number: chainCommands(toggleCellMarkers("number"), toggleList("number")),
  checkbox: chainCommands(toggleCellMarkers("checkbox"), toggleList("checkbox")),
};

// Escape then Tab leaves the note (#1234). Tab is the list's and the table's, so on its own it would
// hold a keyboard-only person in the text. Escape arms the way out (and is not taken, so whatever else
// hears Escape still does); the next Tab or Shift+Tab is left to the browser, which moves focus on.
// Any other key, and losing focus, disarm it. Per editor, so a second note is not left by the first's.
const leaveArmed = new WeakSet<EditorView>();

const leaveHatch = new Plugin({
  props: {
    handleKeyDown(view, e) {
      if (leaveArmedAfter(leaveArmed.has(view), e)) leaveArmed.add(view);
      else leaveArmed.delete(view);
      return false;
    },
    handleDOMEvents: {
      blur(view) {
        leaveArmed.delete(view);
        return false;
      },
      // A click puts the caret somewhere and goes back to editing: Tab is the note's again.
      mousedown(view) {
        leaveArmed.delete(view);
        return false;
      },
    },
  },
});

/** `cmd`, unless Escape was just pressed: then the key is left alone. */
function unlessLeaving(cmd: Command): Command {
  return (state, dispatch, view) =>
    view && leaveArmed.has(view) ? false : cmd(state, dispatch, view);
}

/** Tab keeps the key where it has a job: in a table cell, and in a list item (even the first, which
 *  cannot be indented). On plain text it would change nothing, so the browser has it. */
const tabHasJob: Command = (state) => isInTable(state) || !!itemAt(state);

const keys = keymap({
  "Mod-b": FORMAT.bold,
  "Mod-i": FORMAT.italic,
  "Mod-Shift-h": FORMAT.heading,
  "Mod-Shift-8": FORMAT.bullet,
  "Mod-Shift-7": FORMAT.number,
  "Mod-Shift-9": FORMAT.checkbox,
  Enter: chainCommands(lineAboveTable, enterInTable, enterInList),
  ArrowUp: arrowInTable(-1),
  ArrowDown: arrowInTable(1),
  // A line break inside a list item would split the note's line; Shift+Enter leaves the list
  // instead, the way an unmarked line under a list item always did.
  "Shift-Enter": chainCommands(
    (state, dispatch) => (itemAt(state) ? liftItem(state, dispatch) : false),
    baseKeymap.Enter,
  ),
  Tab: unlessLeaving(chainCommands(tabInTable, sinkListItem(S.nodes.list_item), tabHasJob)),
  "Shift-Tab": unlessLeaving(chainCommands(nextCell(-1), liftItem, lift, tabHasJob)),
  Backspace: chainCommands(
    deleteSelectedTable,
    backspaceInList,
    backspaceAfterList,
    deleteCellBox(-1),
  ),
  Delete: chainCommands(deleteSelectedTable, deleteCellBox(1), deleteAroundList),
});

export const RichNoteEditor = memo(
  forwardRef<RichNoteEditorHandle, Props>(function RichNoteEditor(
    { value, onChange, onFocus, placeholder: prompt, onInTable },
    ref,
  ) {
    const host = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    // The text this editor last handed up, so its own change coming back as `value` isn't re-parsed.
    const emitted = useRef(value);
    const cb = useRef({ onChange, onFocus, onInTable });
    cb.current = { onChange, onFocus, onInTable };
    const inTable = useRef(false);
    const report = (state: EditorState) => {
      const now = isInTable(state);
      if (now === inTable.current) return;
      inTable.current = now;
      cb.current.onInTable?.(now);
    };

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      format: (key) => {
        const view = viewRef.current;
        if (!view) return;
        FORMAT[key](view.state, view.dispatch, view);
        view.focus();
      },
      insertTable: (cols, rows) => {
        const view = viewRef.current;
        if (!view) return;
        const { state } = view;
        // After the block the cursor is in (never inside a list or a cell), cursor in the first cell.
        const $from = state.selection.$from;
        const at = $from.depth > 0 ? $from.after(1) : state.doc.content.size;
        const table = createTable(cols, rows);
        const tr = state.tr.insert(at, table);
        tr.setSelection(TextSelection.create(tr.doc, at + 3));
        view.dispatch(tr.scrollIntoView());
        view.focus();
      },
      table: (action) => {
        const view = viewRef.current;
        if (!view) return;
        TABLE[action](view.state, view.dispatch, view);
        view.focus();
      },
      canTable: (action) => {
        const view = viewRef.current;
        return !!view && TABLE[action](view.state);
      },
    }));

    useEffect(() => {
      const state = EditorState.create({
        doc: parseNote(value),
        plugins: [
          leaveHatch,
          rules,
          keys,
          keymap(baseKeymap),
          tableEditing(),
          headerRow,
          cellBoxes,
          placeholder(prompt),
          new Plugin({
            props: {
              nodeViews: {
                list_item: (node, view, getPos) => new ItemView(node, view, getPos),
                cell_box: (node, view, getPos) => new CellBoxView(node, view, getPos),
              },
              handleDOMEvents: {
                focus: () => {
                  cb.current.onFocus();
                  return false;
                },
                contextmenu: tableMenu,
                // A link opens with Ctrl/Cmd+click, or a plain click while the note isn't being
                // edited. Web addresses only. One that didn't open says so in the link notice.
                mousedown: (view, e) => {
                  const href = (e.target as Element)
                    .closest?.("[data-href]")
                    ?.getAttribute("data-href");
                  if (!href || !canOpenLink(href)) return clickUnderTable(view, e);
                  if (!(e.metaKey || e.ctrlKey) && view.hasFocus()) return false;
                  e.preventDefault();
                  openLink(href);
                  return true;
                },
              },
              attributes: {
                "aria-label": say("Note text"),
                "aria-description": LEAVE_NOTE_HINT,
                spellcheck: "true",
              },
            },
          }),
        ],
      });
      const view = new EditorView(host.current!, {
        state,
        dispatchTransaction(tr) {
          const next = view.state.apply(tr);
          view.updateState(next);
          report(next);
          if (!tr.docChanged) return;
          const text = serializeNote(next.doc);
          if (text === emitted.current) return;
          emitted.current = text;
          cb.current.onChange(text);
        },
      });
      viewRef.current = view;
      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Built once per mount; `value` changes arrive through the effect below.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A change from outside (undo, redo, another device) is parsed in afresh. The cursor stays at the
    // same place in the document, or as near as the new one allows.
    useEffect(() => {
      const view = viewRef.current;
      if (!view || value === emitted.current) return;
      emitted.current = value;
      const doc = parseNote(value);
      const at = Math.min(view.state.selection.from, doc.content.size);
      const next = EditorState.create({ doc, plugins: view.state.plugins });
      view.updateState(next.apply(next.tr.setSelection(Selection.near(next.doc.resolve(at)))));
      report(view.state);
    }, [value]);

    return <div ref={host} className="pm-rich-editor min-h-0 flex-1" />;
  }),
);
