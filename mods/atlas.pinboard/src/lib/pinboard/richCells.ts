// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Boxes and lists in the rich editor's table cells (see cellMarkers for what is written). A cell
// holds its text directly, with no list in it, so the list buttons work on the marker at its start.

import type { Node as PMNode } from "prosemirror-model";
import { Plugin, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { InputRule } from "prosemirror-inputrules";
import { isInTable, selectedRect } from "prosemirror-tables";
import { cellMarker, cellMarkerText, countsFromOne, type CellMarkerKind } from "./cellMarkers";
import { noteSchema as S } from "./richNote";

const isCell = (node: PMNode) =>
  node.type === S.nodes.table_cell || node.type === S.nodes.table_header;

const startsWithBox = (node: PMNode) => node.firstChild?.type === S.nodes.cell_box;

/** The cell's text as far as a marker goes. A link or bold run keeps its own start: "1. Intro" as a
 *  link's label is not a numbered cell, as in the Markdown, where it starts with "[". */
const markerText = (cell: PMNode): string =>
  cell.firstChild?.marks.length ? "*" : cell.textContent;

/** The cell's marker as the document holds it: a box node, or text. `size` is in positions. */
function markerIn(cell: PMNode, numbered: boolean): { kind: CellMarkerKind; size: number } | null {
  if (startsWithBox(cell)) return { kind: "checkbox", size: 1 };
  const m = cellMarker(markerText(cell), numbered);
  return m && { kind: m.kind, size: m.length };
}

/** How far into a cell its text starts, past any marker. */
const markerSize = (cell: PMNode): number =>
  isCell(cell) ? (markerIn(cell, countsFromOne([markerText(cell)]))?.size ?? 0) : 0;

/** The list buttons in a table: on the cell with the cursor, or on every cell of a selection. When
 *  all of them already have this kind it comes off; otherwise each gets it, in place of any other.
 *  Numbers count down the selection, then across. */
export function toggleCellMarkers(kind: CellMarkerKind): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (!dispatch) return true;
    const { map, table, tableStart, left, right, top, bottom } = selectedRect(state);
    const cells: { pos: number; node: PMNode }[] = [];
    for (let c = left; c < right; c++) {
      for (let r = top; r < bottom; r++) {
        const at = map.map[r * map.width + c];
        cells.push({ pos: tableStart + at + 1, node: table.nodeAt(at)! });
      }
    }
    const numbered = countsFromOne(cells.map((cell) => markerText(cell.node)));
    const off = cells.every((cell) => markerIn(cell.node, numbered)?.kind === kind);
    const tr = state.tr;
    cells.forEach((cell, i) => {
      const marker = markerIn(cell.node, numbered);
      // A box already there keeps its tick.
      if (!off && kind !== "number" && marker?.kind === kind) return;
      const start = tr.mapping.map(cell.pos, -1);
      if (marker) tr.delete(start, start + marker.size);
      if (off) return;
      tr.insert(
        start,
        kind === "checkbox" ? S.nodes.cell_box.create() : S.text(cellMarkerText(kind, i + 1)),
      );
    });
    if (tr.docChanged) dispatch(tr);
    return true;
  };
}

/** Typing "[] " or "[x] " at the start of a cell makes its box, or sets the one already there. */
export const cellBoxRule = new InputRule(/^\ufffc?\[([ xX]?)\]\s$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  if (!isCell($start.parent) || $start.parentOffset !== 0) return null;
  return state.tr.replaceWith(start, end, S.nodes.cell_box.create({ state: match[1] || " " }));
});

/** A cell holding just a bullet lost its space to the pipes' padding: give it back as text is typed
 *  after it, or the bullet would stop being one. (A lone number is left as typed: "3." then "5".) */
export const loneBulletRule = new InputRule(/^•([^\s•])$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  if (!isCell($start.parent) || $start.parentOffset !== 0 || $start.parent.content.size !== 1)
    return null;
  return state.tr.insertText(`• ${match[1]}`, start, end);
});

/** A box only means something at the start of a cell. Text typed or pasted in front of one goes
 *  after it, and a box that lands anywhere else becomes the text it is written as. */
export const cellBoxes = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some((t) => t.docChanged)) return null;
    const stray: { start: number; keep: number | null; rest: { at: number; box: PMNode }[] }[] = [];
    state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const boxes: { at: number; box: PMNode }[] = [];
      node.forEach((child, at) => {
        if (child.type === S.nodes.cell_box) boxes.push({ at, box: child });
      });
      const keep = isCell(node) && boxes.length ? boxes.shift()!.at : null;
      if (boxes.length || keep) stray.push({ start: pos + 1, keep, rest: boxes });
      return false;
    });
    if (!stray.length) return null;
    const tr = state.tr;
    // From the end, so the positions still to be changed stay where they were.
    for (const { start, keep, rest } of stray.reverse()) {
      for (const { at, box } of rest.reverse()) {
        const gap = (box.attrs.gap as string) || " ";
        tr.replaceWith(start + at, start + at + 1, S.text(`[${box.attrs.state as string}]${gap}`));
      }
      if (keep) {
        const box = tr.doc.nodeAt(start + keep)!;
        tr.delete(start + keep, start + keep + 1).insert(start, box);
      }
    }
    return tr;
  },
});

/** Backspace just after a cell's box, or Delete just before it, takes the box off. */
export function deleteCellBox(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const { $from, empty } = state.selection;
    if (!empty || !startsWithBox($from.parent) || $from.parentOffset !== (dir < 0 ? 1 : 0))
      return false;
    dispatch?.(state.tr.delete($from.start(), $from.start() + 1));
    return true;
  };
}

/** Tab into a cell selects what is in it, to be typed over. Leave the marker out of that, or the
 *  first letter would take the box or bullet with it. */
export function pastMarker(state: EditorState): TextSelection | null {
  const { $from, $to } = state.selection;
  const size = markerSize($from.parent);
  if (!size || $from.parentOffset >= size) return null;
  return TextSelection.create(
    state.doc,
    $from.start() + size,
    Math.max($to.pos, $from.start() + size),
  );
}
