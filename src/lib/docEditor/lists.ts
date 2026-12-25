// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the keys and the toolbar do in a list. Forked from the Pinboard's editor, whose items hold one
// line and whose bullet and checkbox are the item's marker; here a list is bulleted or numbered as a
// whole, an item may have a checkbox, and an item can hold several blocks.

import type { Node as PMNode } from "prosemirror-model";
import { type Command, type EditorState, Selection, type Transaction } from "prosemirror-state";
import { joinTextblockBackward, joinTextblockForward } from "prosemirror-commands";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";

import { docSchema as S } from "./schema";

export type ListKind = "bullet" | "number" | "checkbox";

interface At {
  node: PMNode;
  pos: number;
}

/** The innermost node of `type` the selection starts in, and where it starts. */
function around(state: EditorState, name: string): At | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === name) return { node: $from.node(d), pos: $from.before(d) };
  }
  return null;
}

export const itemAt = (state: EditorState): At | null => around(state, "list_item");

/** Which of the three list buttons is lit. */
export function listKindAt(state: EditorState): ListKind | null {
  const item = itemAt(state);
  if (!item) return null;
  if (item.node.attrs.checked != null) return "checkbox";
  return around(state, "list")!.node.attrs.ordered ? "number" : "bullet";
}

/** Every item the selection reaches into, innermost ones only. */
function itemsIn(state: EditorState): At[] {
  const out: At[] = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (node.isTextblock && parent?.type === S.nodes.list_item) {
      const at = state.doc.resolve(pos).before();
      if (!out.some((i) => i.pos === at)) out.push({ node: parent, pos: at });
    }
    return true;
  });
  return out;
}

const listAttrs = (kind: ListKind) => ({
  ordered: kind === "number",
  delim: kind === "number" ? "." : "-",
  start: 1,
});

/** The toolbar's list buttons: out of the list when it already is that kind, switched to it when it is
 *  another, and the paragraph made a list when it isn't in one. */
export function toggleList(kind: ListKind): Command {
  return (state, dispatch, view) => {
    const now = listKindAt(state);
    if (now === kind) return liftItem(state, dispatch);
    const setBoxes = (tr: Transaction, items: At[]) => {
      for (const { node, pos } of items) {
        const checked =
          kind === "checkbox" ? ((node.attrs.checked as boolean | null) ?? false) : null;
        tr.setNodeMarkup(pos, null, { ...node.attrs, checked });
      }
    };
    if (now) {
      if (!dispatch) return true;
      const tr = state.tr;
      setBoxes(tr, itemsIn(state));
      const list = around(state, "list")!;
      if (list.node.attrs.ordered !== (kind === "number")) {
        tr.setNodeMarkup(list.pos, null, { ...list.node.attrs, ...listAttrs(kind) });
      }
      dispatch(tr.scrollIntoView());
      return true;
    }
    const wrap = wrapInList(S.nodes.list, listAttrs(kind));
    return wrap(
      state,
      dispatch &&
        ((tr) => {
          if (kind === "checkbox") setBoxes(tr, itemsIn(state.apply(tr)));
          dispatch(tr);
        }),
      view,
    );
  };
}

/** Tick or clear the checkbox of the item the cursor is in: the keyboard's way to do what a click on
 *  the box does. */
export const toggleTick: Command = (state, dispatch) => {
  const item = itemAt(state);
  if (!item || item.node.attrs.checked == null) return false;
  dispatch?.(state.tr.setNodeAttribute(item.pos, "checked", !item.node.attrs.checked));
  return true;
};

/** `liftListItem`, for every key that takes an item out a level. A nested item's following siblings
 *  end up under it, and when it already has a list of its own the library gives it a second one beside
 *  it. So they go onto that list first: every item stays in its order and at its depth. */
export const liftItem: Command = (state, dispatch) => {
  const liftOne = liftListItem(S.nodes.list_item);
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (n) => n.firstChild?.type === S.nodes.list_item);
  const last = range && range.parent.child(range.endIndex - 1);
  if (
    !range ||
    range.depth < 1 ||
    $from.node(range.depth - 1).type !== S.nodes.list_item ||
    range.endIndex === range.parent.childCount ||
    last?.lastChild?.type !== S.nodes.list
  ) {
    return liftOne(state, dispatch);
  }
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

/** `sinkListItem`, with a list it has to make for the item the same kind as the one the item was in. */
export const sinkItem: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (n) => n.firstChild?.type === S.nodes.list_item);
  const above = range && range.startIndex > 0 ? range.parent.child(range.startIndex - 1) : null;
  const made = above?.lastChild?.type !== S.nodes.list;
  return sinkListItem(S.nodes.list_item)(
    state,
    dispatch &&
      ((tr) => {
        const list = made && range ? around(state.apply(tr), "list") : null;
        if (list) tr.setNodeMarkup(list.pos, null, { ...range!.parent.attrs, start: 1 });
        dispatch(tr);
      }),
  );
};

/** Enter in a list: an empty item leaves the list, any other starts the next one, with an unticked
 *  checkbox if this one has a checkbox. */
export const enterInList: Command = (state, dispatch) => {
  const item = itemAt(state);
  const { $from, empty } = state.selection;
  if (!item || !empty || $from.parent.type !== S.nodes.paragraph) return false;
  if ($from.node(-1) !== item.node) return false;
  if ($from.parent.content.size === 0 && item.node.childCount === 1) {
    return liftItem(state, dispatch);
  }
  const checked = item.node.attrs.checked == null ? null : false;
  return splitListItem(S.nodes.list_item, { checked })(state, dispatch);
};

/** Backspace at the very start of an item takes it out of the list, rather than joining it to the one
 *  above. */
export const backspaceInList: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || $from.depth < 2) return false;
  if ($from.node(-1).type !== S.nodes.list_item || $from.index(-1) !== 0) return false;
  return liftItem(state, dispatch);
};

/** Join the two lists that meet at `pos`, when they are of one kind. */
function joinLists(tr: Transaction, pos: number): void {
  const { nodeBefore, nodeAfter } = tr.doc.resolve(pos);
  if (nodeBefore?.type !== S.nodes.list || nodeAfter?.type !== S.nodes.list) return;
  if (nodeBefore.attrs.ordered === nodeAfter.attrs.ordered) tr.join(pos);
}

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

/** Backspace at the start of the paragraph under a list: the paragraph goes, its text onto the end of
 *  the item above. ProseMirror's own Backspace wraps it in a new item instead, which put a bullet back
 *  each time one had just been taken off. */
export const backspaceAfterList: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset > 0 || $from.depth !== 1) return false;
  const index = $from.index(0);
  if ($from.parent.type !== S.nodes.paragraph || index === 0) return false;
  if (state.doc.child(index - 1).type !== S.nodes.list) return false;
  return joinThen(joinTextblockBackward, index - 1)(state, dispatch, view);
};

/** Delete at the end of an item pulls the next line's text up into it; on an empty paragraph above a
 *  list it removes the paragraph. */
export const deleteAroundList: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.depth < 1 || $from.parentOffset < $from.parent.content.size) return false;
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
