// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The keys, the typing shortcuts and the toolbar's commands of the document editor, and the state it
// starts with. No DOM here: docEditor/RichDocEditor.tsx is the view around it.

import {
  Fragment,
  type Mark,
  type MarkType,
  type NodeType,
  type ResolvedPos,
  Slice,
} from "prosemirror-model";
import {
  type Command,
  EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import {
  baseKeymap,
  chainCommands,
  exitCode,
  lift,
  setBlockType,
  splitBlockAs,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { history, redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import { InputRule, inputRules, undoInputRule } from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import { wrapInList } from "prosemirror-schema-list";
import { CellSelection, isInTable, selectedRect, tableEditing } from "prosemirror-tables";
import type { Node as PMNode } from "prosemirror-model";
import { Decoration, DecorationSet } from "prosemirror-view";

import type { Side } from "../markdownTags";
import { finding } from "./find";
import { canOpenLink } from "./links";
import {
  backspaceAfterList,
  backspaceInList,
  deleteAroundList,
  enterInList,
  itemAt,
  liftItem,
  listKindAt,
  type ListKind,
  sinkItem,
  toggleList,
  toggleTick,
} from "./lists";
import { linkedWords } from "./parse";
import { isPicture } from "./picture";
import { canTakeSide, onlySayable } from "./sayable";
import { type CellParagraph, docSchema as S, isCode } from "./schema";
import { alignsOf, rawOf } from "./shape";
import {
  arrowInTable,
  deleteSelectedTable,
  enterInTable,
  headerRow,
  leaveBlock,
  lineAboveTable,
  shiftTabInTable,
  tabInTable,
} from "./tables";
import { say } from "../../kit/lib/words";

export type FormatKey =
  | "undo"
  | "redo"
  | "paragraph"
  | `h${1 | 2 | 3 | 4 | 5 | 6}`
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "sub"
  | "sup"
  | "code"
  | "clear"
  | "left"
  | Side
  | ListKind
  | "indent"
  | "outdent"
  | "quote"
  | "codeBlock"
  | "rule";

// --- commands ------------------------------------------------------------------------------------

/** The innermost block of `type` around the selection. */
function inside(state: EditorState, type: NodeType): boolean {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === type) return true;
  return false;
}

/** Formatting that means nothing in code or in Markdown shown as text. */
const inText =
  (cmd: Command): Command =>
  (state, dispatch, view) =>
    isCode(state.selection.$from.parent) ? false : cmd(state, dispatch, view);

const levelOf = (n: PMNode): number => (n.type === S.nodes.heading ? (n.attrs.level as number) : 0);

/** Make the paragraphs chosen headings of this level, or plain text (0). Each stays on its side. */
const toLevel =
  (level: number): Command =>
  (state, dispatch) => {
    const { from, to } = state.selection;
    const type = level ? S.nodes.heading : S.nodes.paragraph;
    const can = setBlockType(type, level ? { level } : null)(state);
    if (!can || !dispatch) return can;
    const { tr } = state;
    const attrs = (old: PMNode) => ({
      ...(level && { level }),
      key: (old.attrs.key as string | undefined) ?? null,
      align: (old.attrs.align as Side | undefined) ?? null,
    });
    dispatch(tr.setBlockType(from, to, type, attrs).scrollIntoView());
    return true;
  };

/** The button of a level, pressed again, makes it plain text. */
const heading =
  (level: number): Command =>
  (state, dispatch) =>
    toLevel(levelOf(state.selection.$from.parent) === level ? 0 : level)(state, dispatch);

/** Set the paragraphs and headings chosen to a side. In a table the whole column goes, which is what
 *  Markdown can say. */
const toSide =
  (align: "left" | Side): Command =>
  (state, dispatch) => {
    const { from, to } = state.selection;
    if (isInTable(state)) {
      if (sayAnything(state)) return sideInCells(align)(state, dispatch);
      if (align === "justify") return false;
      if (!dispatch) return true;
      const { table, tableStart, left, right, map } = selectedRect(state);
      const now = alignsOf(table);
      const aligns = Array.from({ length: map.width }, (_, c) =>
        c < left || c >= right ? now[c] : align === "left" ? "none" : align,
      );
      dispatch(state.tr.setNodeAttribute(tableStart - 1, "aligns", aligns));
      return true;
    }
    const { tr } = state;
    let any = false;
    state.doc.nodesBetween(from, to, (n, pos) => {
      if (n.type !== S.nodes.paragraph && n.type !== S.nodes.heading) return !n.isTextblock;
      if (!sayAnything(state) && !canTakeSide(state.doc.resolve(pos))) return false;
      any = true;
      tr.setNodeAttribute(pos, "align", align === "left" ? null : align);
      return false;
    });
    if (any) dispatch?.(tr);
    return any;
  };

/** In a file each cell has its own side, not the column. */
const sideInCells =
  (align: "left" | Side): Command =>
  (state, dispatch) => {
    if (!dispatch) return true;
    const { tr } = state;
    const set = (pos: number, para: CellParagraph | null) => {
      const to: CellParagraph = { ...(para ?? { key: null }) };
      if (align === "left") delete to.a;
      else to.a = align;
      tr.setNodeAttribute(pos, "para", to);
    };
    const { map, tableStart, table, ...rect } = selectedRect(state);
    for (const at of map.cellsInRect(rect)) {
      const cell = table.nodeAt(at)!;
      const pos = tableStart + at;
      set(pos, cell.attrs.para as CellParagraph | null);
      cell.forEach((n, offset) => {
        if (n.type === S.nodes.hard_break && n.attrs.para) {
          set(pos + 1 + offset, n.attrs.para as CellParagraph);
        }
      });
    }
    dispatch(tr);
    return true;
  };

/** Which side the cursor's paragraph, or its column, is set to. */
function sideNow(state: EditorState): "left" | Side {
  if (sayAnything(state) && isInTable(state)) {
    const { map, table, ...rect } = selectedRect(state);
    const cell = table.nodeAt(map.cellsInRect(rect)[0]);
    return (cell?.attrs.para as CellParagraph | null)?.a ?? "left";
  }
  if (isInTable(state)) {
    const { table, left } = selectedRect(state);
    const side = alignsOf(table)[left];
    return side === "center" || side === "right" ? side : "left";
  }
  return (state.selection.$from.parent.attrs.align as Side | null | undefined) ?? "left";
}

/** Everything a button can put on words. A link is no formatting, and the rest is how the file has it. */
const LOOKS = [
  S.marks.strong,
  S.marks.em,
  S.marks.underline,
  S.marks.strike,
  S.marks.sub,
  S.marks.sup,
  S.marks.code,
  S.marks.colour,
  S.marks.highlight,
];

/** Take the formatting off what is chosen, and off what is typed next. */
const clear: Command = (state, dispatch) => {
  const { from, to, empty, $from } = state.selection;
  const on = LOOKS.some((type) => markOn(state, type));
  if (!on) return false;
  if (!dispatch) return true;
  const { tr } = state;
  if (empty) {
    const marks = state.storedMarks ?? $from.marks();
    tr.setStoredMarks(marks.filter((m) => !LOOKS.includes(m.type)));
  } else for (const type of LOOKS) tr.removeMark(from, to, type);
  dispatch(tr);
  return true;
};

/** Colour what is chosen, or what is typed next: the words, or what is behind them. `colour` is `#rrggbb`,
 *  `null` the usual highlighter; "none" takes it off. */
export function setColour(which: "colour" | "highlight", colour: string | null): Command {
  const type = S.marks[which];
  return inText((state, dispatch) => {
    const { from, to, empty, $from } = state.selection;
    if (empty && !$from.parent.type.allowsMarkType(type)) return false;
    if (!dispatch) return true;
    const mark = colour === "none" ? null : type.create({ colour });
    const { tr } = state;
    if (empty) tr.removeStoredMark(type);
    else tr.removeMark(from, to, type);
    if (mark && empty) tr.addStoredMark(mark);
    else if (mark) tr.addMark(from, to, mark);
    dispatch(tr);
    return true;
  });
}

/** The colour there: `#rrggbb`, null for the usual highlighter, "none" where there isn't one. */
function colourNow(state: EditorState, type: MarkType): string | null {
  const { from, to, empty, $from } = state.selection;
  let mark = empty ? type.isInSet(state.storedMarks ?? $from.marks()) : undefined;
  if (!empty) {
    state.doc.nodesBetween(from, to, (n) => {
      if (n.isText) mark ??= type.isInSet(n.marks);
      return !mark;
    });
  }
  return mark ? (mark.attrs.colour as string | null) : "none";
}

const quote: Command = (state, dispatch) => {
  if (!inside(state, S.nodes.blockquote)) return wrapIn(S.nodes.blockquote)(state, dispatch);
  // Out of the quote, whatever else is around the text inside it.
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, (n) => n.type === S.nodes.blockquote);
  if (!range) return lift(state, dispatch);
  dispatch?.(state.tr.lift(range, range.depth - 1).scrollIntoView());
  return true;
};

/** A line ends in a character in code and in a break in a paragraph. Each becomes the other here, or the
 *  lines would run together. */
const codeBlock: Command = (state, dispatch) => {
  const { from, to, $from } = state.selection;
  const off = $from.parent.type === S.nodes.code_block;
  const type = off ? S.nodes.paragraph : S.nodes.code_block;
  if (!setBlockType(type)(state)) return false;
  if (!dispatch) return true;
  const ends: number[] = [];
  state.doc.nodesBetween(from, to, (block, pos) => {
    if (!block.isTextblock) return true;
    block.forEach((k, offset) => {
      const at = pos + 1 + offset;
      if (!off && k.type === S.nodes.hard_break) ends.push(at);
      if (!off || block.type !== S.nodes.code_block) return;
      for (const m of k.text!.matchAll(/\n/g)) ends.push(at + m.index);
    });
    return false;
  });
  const { tr } = state;
  // (Either is one position long, so what comes after stays where it is.)
  if (!off) for (const at of ends) tr.replaceWith(at, at + 1, S.text("\n"));
  tr.setBlockType(from, to, type);
  if (off) for (const at of ends) tr.replaceWith(at, at + 1, S.nodes.hard_break.create());
  dispatch(tr.scrollIntoView());
  return true;
};

const rule: Command = (state, dispatch) => {
  if (isInTable(state)) return false;
  if (!dispatch) return true;
  const { $from } = state.selection;
  const at = $from.depth > 0 ? $from.after(1) : state.doc.content.size;
  const tr = state.tr.insert(at, S.nodes.horizontal_rule.create());
  const next = tr.doc.nodeAt(at + 1);
  if (!next?.isTextblock) tr.insert(at + 1, S.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, at + 2));
  dispatch(tr.scrollIntoView());
  return true;
};

/** Only what the page's own kind of file can hold. */
const sayable =
  (key: FormatKey, cmd: Command): Command =>
  (state, dispatch, view) =>
    !cantSay(state, key) && cmd(state, dispatch, view);

export const COMMANDS: Record<FormatKey, Command> = {
  undo,
  redo,
  paragraph: inText(toLevel(0)),
  h1: inText(heading(1)),
  h2: inText(heading(2)),
  h3: inText(heading(3)),
  h4: inText(heading(4)),
  h5: inText(heading(5)),
  h6: inText(heading(6)),
  bold: inText(toggleMark(S.marks.strong)),
  italic: inText(toggleMark(S.marks.em)),
  underline: inText(toggleMark(S.marks.underline)),
  strike: inText(toggleMark(S.marks.strike)),
  sub: inText(toggleMark(S.marks.sub)),
  sup: inText(toggleMark(S.marks.sup)),
  code: inText(toggleMark(S.marks.code)),
  clear: inText(clear),
  left: toSide("left"),
  center: toSide("center"),
  right: toSide("right"),
  justify: toSide("justify"),
  bullet: inText(toggleList("bullet")),
  number: inText(toggleList("number")),
  checkbox: sayable("checkbox", inText(toggleList("checkbox"))),
  indent: sinkItem,
  outdent: liftItem,
  quote: sayable("quote", inText(quote)),
  codeBlock: sayable("codeBlock", codeBlock),
  rule: sayable("rule", rule),
};

/** What the toolbar shows: which buttons are pressed, and which have nothing to act on. */
export interface FormatState {
  pressed: Record<FormatKey, boolean>;
  enabled: Record<FormatKey, boolean>;
  link: boolean;
  canLink: boolean;
  inTable: boolean;
  /** The colour of the words and what is behind them, as `setColour` takes them. */
  colour: string | null;
  highlight: string | null;
}

function markOn(state: EditorState, type: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks ?? $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

export function formatState(state: EditorState): FormatState {
  const { parent } = state.selection.$from;
  const list = listKindAt(state);
  const level = levelOf(parent);
  const align = sideNow(state);
  const pressed: Record<FormatKey, boolean> = {
    undo: false,
    redo: false,
    paragraph: parent.type === S.nodes.paragraph,
    h1: level === 1,
    h2: level === 2,
    h3: level === 3,
    h4: level === 4,
    h5: level === 5,
    h6: level === 6,
    bold: markOn(state, S.marks.strong),
    italic: markOn(state, S.marks.em),
    underline: markOn(state, S.marks.underline),
    strike: markOn(state, S.marks.strike),
    sub: markOn(state, S.marks.sub),
    sup: markOn(state, S.marks.sup),
    code: markOn(state, S.marks.code),
    clear: false,
    left: align === "left" && !isCode(parent),
    center: align === "center",
    right: align === "right",
    justify: align === "justify",
    bullet: list === "bullet",
    number: list === "number",
    checkbox: list === "checkbox",
    indent: false,
    outdent: false,
    quote: inside(state, S.nodes.blockquote),
    codeBlock: parent.type === S.nodes.code_block,
    rule: false,
  };
  const enabled = { ...pressed };
  for (const key of Object.keys(COMMANDS) as FormatKey[]) enabled[key] = COMMANDS[key](state);
  enabled.undo = undoDepth(state) > 0;
  enabled.redo = redoDepth(state) > 0;
  return {
    pressed,
    enabled,
    link: !!linkAt(state),
    canLink: canLink(state),
    inTable: isInTable(state),
    colour: colourNow(state, S.marks.colour),
    highlight: colourNow(state, S.marks.highlight),
  };
}

// --- links ---------------------------------------------------------------------------------------

interface FoundLink {
  from: number;
  to: number;
  href: string;
  mark: Mark;
}

/** The whole link the cursor is in, or the selection starts in. */
export function linkAt(state: EditorState): FoundLink | null {
  const { $from } = state.selection;
  const type = S.marks.link;
  const near = $from.parent.childAfter($from.parentOffset);
  // A cursor at the end of a link is still in it. Words selected after one aren't.
  const before = state.selection.empty ? $from.parent.childBefore($from.parentOffset).node : null;
  const mark =
    (near.node && type.isInSet(near.node.marks)) || (before && type.isInSet(before.marks)) || null;
  if (!mark) return null;
  let from = -1;
  let to = -1;
  // The run of text around the cursor that carries this link.
  $from.parent.forEach((child, offset) => {
    const has = mark.isInSet(child.marks);
    if (has && (to === offset || from < 0 || offset <= $from.parentOffset)) {
      if (to !== offset) from = offset;
      to = offset + child.nodeSize;
    }
  });
  if (from < 0) return null;
  const start = $from.start();
  return { from: start + from, to: start + to, href: mark.attrs.href as string, mark };
}

/** What the open link panel is about: the place it was opened on, which follows what is typed
 *  elsewhere meanwhile, and what was there then. */
export interface LinkTarget {
  from: number;
  to: number;
  text: string;
  /** The link that was there, or null for words that aren't one yet. */
  old: Mark | null;
  /** Counts the openings: a panel asked for again on other words starts afresh. */
  n: number;
}

/** Whether a link can go there: words of one paragraph, and never code. */
const holdsLink = ($from: ResolvedPos, $to: ResolvedPos): boolean =>
  $from.parent.isTextblock && !isCode($from.parent) && $from.sameParent($to);

const linkPanel: Plugin<LinkTarget | null> = new Plugin<LinkTarget | null>({
  state: {
    init: () => null,
    apply(tr, was) {
      const set = tr.getMeta(linkPanel) as LinkTarget | null | undefined;
      if (set !== undefined) return set;
      if (!was || !tr.docChanged) return was;
      const from = tr.mapping.map(was.from, 1);
      const to = Math.max(from, tr.mapping.map(was.to, -1));
      // Its words were taken out, split over two paragraphs or made code: there is nothing left to make
      // a link of, and words put back by Undo are not this place any more.
      const gone = from === to && was.from < was.to;
      return gone || !holdsLink(tr.doc.resolve(from), tr.doc.resolve(to))
        ? null
        : { ...was, from, to };
    },
  },
  // Focus is in the panel, so the selection doesn't show: this does.
  props: {
    decorations(state) {
      const at = linkPanel.getState(state);
      if (!at || at.from === at.to) return null;
      return DecorationSet.create(state.doc, [
        Decoration.inline(at.from, at.to, { class: "pm-doc-linking" }),
      ]);
    },
  },
});

/** What the link panel is open on, or null while it is closed. */
export const linkTarget = (state: EditorState): LinkTarget | null =>
  linkPanel.getState(state) ?? null;

/** A piece of Markdown shown as text, or a picture. */
interface RawPiece {
  from: number;
  to: number;
  kids: readonly PMNode[];
  text: string;
}

/** Those that some of `from` to `to` is in. */
function rawIn(doc: PMNode, from: number, to: number): RawPiece[] {
  const $from = doc.resolve(from);
  const all = $from.parent.children;
  const out: RawPiece[] = [];
  let pos = $from.start();
  for (let i = 0; i < all.length;) {
    const raw = rawOf(all[i]);
    let next = i + 1;
    while (raw && rawOf(all[next])?.eq(raw)) next++;
    const kids = all.slice(i, next);
    const end = kids.reduce((at, k) => at + k.nodeSize, pos);
    const picture = isPicture(all[i]);
    if ((raw || picture) && pos < to && end > from) {
      const text = picture ? all[i].textContent : kids.map((k) => k.text ?? "\n").join("");
      out.push({ from: pos, to: end, kids, text });
    }
    pos = end;
    i = next;
  }
  return out;
}

/** A link by reference (`[words][name]`). One to an image is an image, which can be in a link. */
const isReference = ({ kids, text }: RawPiece): boolean =>
  rawOf(kids[0])?.attrs.kind === "ref" && !text.startsWith("!");

/** The references among them, each with the words it is on. */
function referencesIn(doc: PMNode, from: number, to: number) {
  return rawIn(doc, from, to).flatMap((piece) => {
    if (!isReference(piece)) return [];
    const others = piece.kids[0].marks.filter(
      (m) => m.type !== S.marks.raw && m.type !== S.marks.src,
    );
    const words = linkedWords(piece.text)?.map((k) =>
      k.mark(others.reduce((all, m) => m.addToSet(all), S.marks.link.removeFromSet(k.marks))),
    );
    return words ? [{ ...piece, words }] : [];
  });
}

/** What stands there, with each reference as the words it is on. */
function wordsIn(doc: PMNode, from: number, to: number): string {
  let text = "";
  for (const ref of referencesIn(doc, from, to)) {
    text += doc.textBetween(from, Math.max(from, ref.from));
    text += ref.words.map((k) => k.text ?? "").join("");
    from = ref.to;
  }
  return text + doc.textBetween(from, Math.max(from, to));
}

let opened = 0;

function targetNow(state: EditorState): LinkTarget {
  const { doc } = state;
  const old = linkAt(state);
  let { from, to } = old ?? state.selection;
  // A reference is taken whole, or half of it would be left as Markdown.
  for (const ref of old || !canLink(state) ? [] : referencesIn(doc, from, to)) {
    from = Math.min(from, ref.from);
    to = Math.max(to, ref.to);
  }
  return { from, to, text: wordsIn(doc, from, to), old: old?.mark ?? null, n: ++opened };
}

const canLink = ({ selection }: EditorState): boolean => holdsLink(selection.$from, selection.$to);

/** Whether all of it is still this link: Undo can have taken it off since the panel was opened. */
function isAll(doc: PMNode, from: number, to: number, link: Mark): boolean {
  let all = true;
  doc.nodesBetween(from, to, (n) => {
    if (n.isInline && !link.isInSet(n.marks)) all = false;
  });
  return all;
}

export const openLinkPanel: Command = (state, dispatch) => {
  if (!canLink(state)) return false;
  dispatch?.(state.tr.setMeta(linkPanel, targetNow(state)));
  return true;
};

export const closeLinkPanel: Command = (state, dispatch) => {
  dispatch?.(state.tr.setMeta(linkPanel, null));
  return true;
};

/** Make what the panel is open on (or the selection, or the link the cursor is in) a link with these
 *  words. What was left as it was stays exactly as it is written: the words, the address, a title. A link
 *  in it gives way to its words, as a link can't have another in it. */
export function setLink(words: string, href: string): Command {
  return (state, dispatch) => {
    const { from, to, text: before, old } = linkTarget(state) ?? targetNow(state);
    if (!state.doc.resolve(from).sameParent(state.doc.resolve(to))) return false;
    if (!dispatch) return true;
    const tr = state.tr.setMeta(linkPanel, null);
    const now = wordsIn(state.doc, from, to);
    const sameWords = from < to && (words === before || words === now);
    const sameAddress = old?.attrs.href === href;
    if (sameWords && sameAddress && isAll(state.doc, from, to, old!)) {
      dispatch(tr);
      return true;
    }
    const text = sameWords ? now : words || href.replace(/^mailto:/i, "");
    // An address that was its own words (`<https://…>`) is written out once it has others.
    const mark =
      sameAddress && old!.attrs.kind === "inline"
        ? old!
        : S.marks.link.create({ href, title: (old?.attrs.title as string | null) ?? null });
    if (sameWords) {
      for (const ref of referencesIn(state.doc, from, to).reverse()) {
        if (ref.from >= from && ref.to <= to) tr.replaceWith(ref.from, ref.to, ref.words);
      }
    } else {
      const marks = state.doc.resolve(from).marksAcross(state.doc.resolve(to)) ?? [];
      const kept = marks.filter((m) => !["link", "src", "raw"].includes(m.type.name));
      const nodes: PMNode[] = [];
      let left = text;
      // A picture or a footnote mark that is still among the words is still one.
      for (const piece of from < to ? rawIn(state.doc, from, to) : []) {
        const at = left.indexOf(piece.text);
        if (at < 0 || isReference(piece)) continue;
        if (at > 0) nodes.push(S.text(left.slice(0, at), mark.addToSet(kept)));
        nodes.push(...piece.kids.map((k) => k.mark(mark.addToSet(k.marks))));
        left = left.slice(at + piece.text.length);
      }
      if (left) nodes.push(S.text(left, mark.addToSet(kept)));
      tr.replaceWith(from, to, nodes);
    }
    const end = tr.mapping.map(to);
    if (sameWords) tr.removeMark(from, end, S.marks.link).addMark(from, end, mark);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView());
    return true;
  };
}

export const removeLink: Command = (state, dispatch) => {
  const { from, to, old } = linkTarget(state) ?? targetNow(state);
  if (!old) return false;
  dispatch?.(state.tr.setMeta(linkPanel, null).removeMark(from, to, S.marks.link));
  return true;
};

// --- typing shortcuts ----------------------------------------------------------------------------

/** Typing a marker and a space at the start of a paragraph makes it that block, as Markdown reads it. */
function listRule(
  re: RegExp,
  attrs: (m: RegExpMatchArray) => object,
  checked?: boolean,
): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== S.nodes.paragraph || $start.parentOffset !== 0) return null;
    if (checked != null && cantSay(state, "checkbox")) return null;
    const tr = state.tr.delete(start, end);
    const item = itemAt(state);
    if (item) {
      // `[ ] ` in an item gives it a checkbox. Another bullet typed in one is just text.
      if (checked == null) return null;
      return tr.setNodeAttribute(item.pos, "checked", checked);
    }
    let out: Transaction | null = null;
    wrapInList(S.nodes.list, attrs(match))(state.apply(tr), (wrap) => {
      for (const step of wrap.steps) tr.step(step);
      const at = itemAt(state.apply(tr));
      if (at && checked != null) tr.setNodeAttribute(at.pos, "checked", checked);
      out = tr;
    });
    return out;
  });
}

function blockRule(re: RegExp, type: NodeType, attrs: (m: RegExpMatchArray) => object): InputRule {
  return new InputRule(re, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type !== S.nodes.paragraph || itemAt(state)) return null;
    if (type === S.nodes.code_block && cantSay(state, "codeBlock")) return null;
    return state.tr.delete(start, end).setBlockType(start, start, type, attrs(match));
  });
}

function markRule(re: RegExp, type: MarkType): InputRule {
  return new InputRule(
    re,
    (state, match, start, end) => {
      const inner = match[1];
      const at = start + match[0].indexOf(inner);
      return state.tr
        .addMark(at, at + inner.length, type.create())
        .delete(at + inner.length, end)
        .delete(start, at)
        .removeStoredMark(type);
    },
    { inCodeMark: false },
  );
}

const number = (m: RegExpMatchArray) => ({
  ordered: true,
  delim: m[2],
  start: Number(m[1]),
});

const typingRules = inputRules({
  rules: [
    listRule(/^([-*+])\s$/, (m) => ({ delim: m[1] })),
    listRule(/^(\d{1,9})([.)])\s$/, number),
    listRule(/^(?:[-*+] )?\[ ?\]\s$/, () => ({}), false),
    listRule(/^(?:[-*+] )?\[[xX]\]\s$/, () => ({}), true),
    blockRule(/^(#{1,6})\s$/, S.nodes.heading, (m) => ({ level: m[1].length })),
    blockRule(/^```([\w+#-]*)\s$/, S.nodes.code_block, (m) => ({ info: m[1] })),
    new InputRule(/^>\s$/, (state, _match, start, end) => {
      if (state.doc.resolve(start).parent.type !== S.nodes.paragraph) return null;
      if (cantSay(state, "quote")) return null;
      const tr = state.tr.delete(start, end);
      let out: Transaction | null = null;
      wrapIn(S.nodes.blockquote)(state.apply(tr), (wrap) => {
        for (const step of wrap.steps) tr.step(step);
        out = tr;
      });
      return out;
    }),
    new InputRule(/^([-*_])\1\1$/, (state, match, start, end) => {
      const $start = state.doc.resolve(start);
      if ($start.parent.type !== S.nodes.paragraph || $start.depth !== 1) return null;
      if (cantSay(state, "rule")) return null;
      if ($start.parent.textContent !== match[0].slice(0, -1)) return null;
      const tr = state.tr.replaceWith($start.before(), $start.after(), [
        S.nodes.horizontal_rule.create(),
        S.nodes.paragraph.create(),
      ]);
      return end >= start
        ? tr.setSelection(TextSelection.create(tr.doc, $start.before() + 2))
        : null;
    }),
    markRule(/\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, S.marks.strong),
    markRule(/(?<![*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, S.marks.em),
    markRule(/(?<![_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, S.marks.em),
    markRule(/~~([^~\s](?:[^~]*[^~\s])?)~~$/, S.marks.strike),
    markRule(/(?<!`)`([^`]+)`$/, S.marks.code),
    new InputRule(
      /(?<!!)\[([^\][]+)\]\((\S+)\)$/,
      (state, match, start, end) => {
        if (!canOpenLink(match[2])) return null;
        const mark = S.marks.link.create({ href: match[2] });
        return state.tr.replaceWith(start, end, S.text(match[1], [mark]));
      },
      { inCodeMark: false },
    ),
  ],
});

// --- keys ----------------------------------------------------------------------------------------

const hardBreak: Command = (state, dispatch) => {
  const { parent } = state.selection.$from;
  if (parent.type !== S.nodes.paragraph) return false;
  dispatch?.(state.tr.replaceSelectionWith(S.nodes.hard_break.create()).scrollIntoView());
  return true;
};

/** Enter at the end of a paragraph or heading set to a side goes on there. */
const enterOnSide: Command = (state, dispatch) => {
  const { align } = state.selection.$from.parent.attrs;
  if (!align) return false;
  return splitBlockAs((_n, atEnd) =>
    atEnd ? { type: S.nodes.paragraph, attrs: { align } } : null,
  )(state, dispatch);
};

/** Enter after ``` (with a language or without) opens a code block, as a space after it does. */
const enterAfterFence: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const fence = /^```([\w+#-]*)$/.exec($from.parent.textContent);
  if (cantSay(state, "codeBlock")) return false;
  if (!empty || !fence || $from.parent.type !== S.nodes.paragraph) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  dispatch?.(
    state.tr
      .delete($from.start(), $from.end())
      .setBlockType($from.start(), $from.start(), S.nodes.code_block, { info: fence[1] }),
  );
  return true;
};

/** Up or Down off the edge of a code block or a piece of Markdown with nothing beside it to write in
 *  makes a paragraph there. */
const arrowOutOfCode =
  (dir: 1 | -1): Command =>
  (state, dispatch, view) => {
    const { $from, empty } = state.selection;
    if (!empty || !isCode($from.parent) || $from.depth !== 1) return false;
    if (view && !view.endOfTextblock(dir > 0 ? "down" : "up")) return false;
    const pos = $from.before(1);
    const beside =
      dir > 0 ? state.doc.nodeAt(pos + $from.parent.nodeSize) : state.doc.resolve(pos).nodeBefore;
    return beside ? false : leaveBlock(state, dispatch, pos, $from.parent, dir);
  };

const isRaw = (n: PMNode) => n.type === S.nodes.raw_block;
const inCell = (n: PMNode) => !!n.type.spec.tableRole;

/** Backspace (-1) or Delete (1) where a block of Markdown shown as text would be run together with the
 *  text beside it. That makes other Markdown of both: a heading that comes up against the settings at the
 *  top of a file ends them, and a word against a definition is more of its address. So the cursor only
 *  goes over to the other block, and takes an empty one with it. */
const keepRawApart =
  (dir: -1 | 1): Command =>
  (state, dispatch) => {
    const { $from, $to, empty } = state.selection;
    if (!(state.selection instanceof TextSelection)) return false;
    if (!empty) return deleteApart(state, dispatch, $from, $to);
    const { parent } = $from;
    if (inCell(parent) || $from.parentOffset !== (dir < 0 ? 0 : parent.content.size)) return false;
    // Backwards, the first block in an item or a quote comes out of that. Forwards, the text after the
    // last one is what is pulled up.
    let depth = $from.depth - 1;
    const isLast = () => $from.index(depth) === $from.node(depth).childCount - 1;
    while (dir > 0 && depth > 0 && isLast()) depth--;
    let beside = $from.node(depth).maybeChild($from.index(depth) + dir);
    while (beside && !beside.isTextblock) beside = dir < 0 ? beside.lastChild : beside.firstChild;
    if (!beside || inCell(beside) || (!isRaw(parent) && !isRaw(beside))) return false;
    if (!dispatch) return true;
    const edge = dir < 0 ? $from.before(depth + 1) : $from.after(depth + 1);
    const { head } = Selection.findFrom(state.doc.resolve(edge), dir, true)!;
    const tr = state.tr;
    if (!parent.content.size) tr.deleteRange($from.before(), $from.after());
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(head, dir)));
    dispatch(tr.scrollIntoView());
    return true;
  };

/** Delete from one block into another when either is Markdown shown as text, and leave what is left of
 *  them as the two they are. */
function deleteApart(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  $from: ResolvedPos,
  $to: ResolvedPos,
): boolean {
  if ($from.sameParent($to) || !(isRaw($from.parent) || isRaw($to.parent))) return false;
  // With nothing left of the second one there is nothing to run together.
  if ($to.pos === $to.end()) return false;
  if (!dispatch) return true;
  const { tr } = state;
  tr.delete($to.start(), $to.pos);
  if ($from.pos === $from.start()) tr.deleteRange($from.before(), $to.before());
  else tr.delete($from.after(), $to.before()).delete($from.pos, $from.end());
  const at = $from.pos === $from.start() ? tr.mapping.map($to.pos) : $from.pos;
  dispatch(tr.setSelection(TextSelection.create(tr.doc, at)).scrollIntoView());
  return true;
}

/** `keepRawApart` for the other ways to press the key (with Ctrl, or as macOS has it). */
const rawKeys = Object.fromEntries(
  Object.entries(baseKeymap).flatMap(([key, command]) => {
    if (command === baseKeymap.Backspace) return [[key, keepRawApart(-1)]];
    return command === baseKeymap.Delete ? [[key, keepRawApart(1)]] : [];
  }),
);

/** Tab keeps the key where it has a job: in a table, and in a list item (even the first, which can't
 *  go in further). Anywhere else the browser has it, and moves on to the next control. */
const tabHasJob: Command = (state) => isInTable(state) || !!itemAt(state);

const keys = keymap({
  "Mod-z": undo,
  "Shift-Mod-z": redo,
  "Mod-y": redo,
  "Mod-b": COMMANDS.bold,
  "Mod-i": COMMANDS.italic,
  "Mod-u": COMMANDS.underline,
  "Mod-Shift-x": COMMANDS.strike,
  "Mod-,": COMMANDS.sub,
  "Mod-.": COMMANDS.sup,
  "Mod-\\": COMMANDS.clear,
  "Mod-e": COMMANDS.code,
  "Mod-Alt-1": COMMANDS.h1,
  "Mod-Alt-2": COMMANDS.h2,
  "Mod-Alt-0": COMMANDS.paragraph,
  "Mod-Alt-3": COMMANDS.h3,
  "Mod-Alt-4": COMMANDS.h4,
  "Mod-Alt-5": COMMANDS.h5,
  "Mod-Alt-6": COMMANDS.h6,
  "Mod-Shift-l": COMMANDS.left,
  "Mod-Shift-e": COMMANDS.center,
  "Mod-Shift-r": COMMANDS.right,
  "Mod-Shift-j": COMMANDS.justify,
  "Mod-]": COMMANDS.indent,
  "Mod-[": COMMANDS.outdent,
  "Mod-Shift-8": COMMANDS.bullet,
  "Mod-Shift-7": COMMANDS.number,
  "Mod-Shift-9": COMMANDS.checkbox,
  Enter: chainCommands(lineAboveTable, enterInTable, enterAfterFence, enterInList, enterOnSide),
  "Mod-Enter": chainCommands(toggleTick, exitCode),
  "Shift-Enter": chainCommands(hardBreak, (state) => isInTable(state)),
  ArrowUp: chainCommands(arrowInTable(-1), arrowOutOfCode(-1)),
  ArrowDown: chainCommands(arrowInTable(1), arrowOutOfCode(1)),
  Tab: chainCommands(tabInTable, sinkItem, tabHasJob),
  "Shift-Tab": chainCommands(shiftTabInTable, liftItem, tabHasJob),
  Backspace: chainCommands(
    undoInputRule,
    deleteSelectedTable,
    backspaceInList,
    keepRawApart(-1),
    backspaceAfterList,
  ),
  Delete: chainCommands(deleteSelectedTable, keepRawApart(1), deleteAroundList),
});

// --- the state -----------------------------------------------------------------------------------

/** An empty document's prompt, drawn as a decoration so it is never part of the text. */
const placeholder = new Plugin({
  props: {
    decorations(state) {
      const { doc } = state;
      const only = doc.firstChild!;
      if (doc.childCount !== 1 || only.type !== S.nodes.paragraph || only.content.size > 0) {
        return null;
      }
      return DecorationSet.create(doc, [
        Decoration.node(0, only.nodeSize, {
          class: "pm-doc-empty",
          "data-placeholder": say("Start writing…"),
        }),
      ]);
    },
  },
});

/** A column the Markdown sets to the middle or the right is drawn there, as the reader draws it. By
 *  class: the app's content security policy leaves no room for a style on the element. */
function columnSides(doc: PMNode): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((block, pos) => {
    if (block.type !== S.nodes.table) return !block.isTextblock;
    const aligns = block.attrs.aligns as string[];
    if (aligns.some((a) => a !== "none" && a !== "left")) {
      block.forEach((row, rowOffset) =>
        row.forEach((cell, cellOffset, c) => {
          const from = pos + 1 + rowOffset + 1 + cellOffset;
          const side = aligns[c];
          if (side !== "center" && side !== "right") return;
          out.push(Decoration.node(from, from + cell.nodeSize, { class: `pm-doc-${side}` }));
        }),
      );
    }
    return false;
  });
  return DecorationSet.create(doc, out);
}

const sides: Plugin<DecorationSet> = new Plugin({
  state: {
    init: (_config, state) => columnSides(state.doc),
    apply: (tr, was) => (tr.docChanged ? columnSides(tr.doc) : was),
  },
  props: { decorations: (state) => sides.getState(state) },
});

// --- pictures --------------------------------------------------------------------------------------------

/** Put pictures of the vault's where the cursor is, or under the code it is in. */
export function insertPictures(names: readonly string[]): Command {
  return (state, dispatch) => {
    if (!names.length) return false;
    if (!dispatch) return true;
    const nodes = names.map((name) => S.nodes.picture.create({ name }));
    const { tr, selection } = state;
    const { $from, $to } = selection;
    const text = (at: ResolvedPos) => at.parent.isTextblock && !isCode(at.parent);
    let at: number;
    if (
      text($from) &&
      text($to) &&
      ($from.sameParent($to) || !isInTable(state)) &&
      !(selection instanceof CellSelection)
    ) {
      if (!selection.empty) tr.deleteSelection();
      at = tr.selection.from;
      tr.insert(at, nodes);
    } else {
      // Under the code, the line across or the cells that are chosen, not in their place.
      const under = isInTable(state)
        ? afterTable($to)
        : $to.parent.isTextblock
          ? $to.after()
          : selection.to;
      tr.insert(under, S.nodes.paragraph.create(null, nodes));
      at = under + 1;
    }
    tr.setSelection(TextSelection.create(tr.doc, at + nodes.length));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

function afterTable($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--)
    if ($pos.node(d).type === S.nodes.table) return $pos.after(d);
  return $pos.pos;
}

/** The picture that is selected, and where. */
export function pictureSelected(state: EditorState): { pos: number; node: PMNode } | null {
  const { selection } = state;
  return selection instanceof NodeSelection && isPicture(selection.node)
    ? { pos: selection.from, node: selection.node }
    : null;
}

/** Change what the selected picture is drawn like or said to show. `more` of the same change goes back with
 *  the last one in a single Undo: a description that is being typed. */
export function changePicture(to: { alt?: string; width?: number | null }, more = false): Command {
  return (state, dispatch) => {
    const at = pictureSelected(state);
    if (!at) return false;
    if (!dispatch) return true;
    const { tr } = state;
    for (const [name, value] of Object.entries(to)) tr.setNodeAttribute(at.pos, name, value);
    tr.setSelection(NodeSelection.create(tr.doc, at.pos));
    if (more) tr.setMeta("addToHistory", false);
    dispatch(tr);
    return true;
  };
}

/** The page of a file that isn't saved as Markdown, and so can hold what that can't say. What the file's
 *  own kind has no way to say is `without`. */
export interface PageKind {
  markdown?: boolean;
  without?: readonly FormatKey[];
}

const pageKind = new PluginKey<{ without: readonly FormatKey[] }>("pageKind");
const sayAnything = (state: EditorState): boolean => pageKind.getState(state) != null;
const cantSay = (state: EditorState, key: FormatKey): boolean =>
  !!pageKind.getState(state)?.without.includes(key);

const anything = (without: readonly FormatKey[]) =>
  new Plugin({ key: pageKind, state: { init: () => ({ without }), apply: (_tr, was) => was } });

/** With the words that say what a picture shows in the place of each: those are PM's own, and the file is
 *  another app's. */
function withoutPictures(n: PMNode): PMNode {
  if (isPicture(n)) return S.text(n.textContent, n.marks);
  return n.isLeaf ? n : n.copy(Fragment.from(n.children.map(withoutPictures)));
}

/** What is pasted, as the page's own kind of file can hold it. A quote there is only its words, code is
 *  lines of it, a line across the page is left out, and each cell has its own side, not the column. */
export function fitting(state: EditorState, slice: Slice): Slice {
  if (!sayAnything(state)) return slice;
  const fit = (content: Fragment): PMNode[] =>
    content.content.flatMap((n): PMNode[] => {
      if (n.type === S.nodes.horizontal_rule && cantSay(state, "rule")) return [];
      if (n.type === S.nodes.blockquote && cantSay(state, "quote")) return fit(n.content);
      if (n.type === S.nodes.code_block && cantSay(state, "codeBlock")) {
        const code = [S.marks.code.create()];
        return n.textContent
          .split("\n")
          .map((line) => S.nodes.paragraph.create(null, line ? S.text(line, code) : null));
      }
      if (n.type === S.nodes.table) return [withoutPictures(sidesInCells(n))];
      if (n.isTextblock || n.isLeaf || n.isText) return [withoutPictures(n)];
      const inside = fit(n.content);
      return [n.copy(Fragment.from(inside.length ? inside : S.nodes.paragraph.create()))];
    });
  const content = Fragment.from(fit(slice.content));
  // An edge that was open inside a quote is one level less deep without it.
  const edge = (open: number, side: "firstChild" | "lastChild") => {
    let depth = open;
    let node = slice.content[side];
    for (let d = 0; node && d < open; d++, node = node[side]) {
      if (node.type === S.nodes.blockquote && cantSay(state, "quote")) depth--;
    }
    return depth;
  };
  return new Slice(content, edge(slice.openStart, "firstChild"), edge(slice.openEnd, "lastChild"));
}

function sidesInCells(table: PMNode): PMNode {
  const aligns = alignsOf(table);
  if (!aligns.some((a) => a === "center" || a === "right")) return table;
  const rows = table.children.map((row) =>
    row.copy(
      Fragment.from(
        row.children.map((cell, c) => {
          const a = aligns[c];
          if (a !== "center" && a !== "right") return cell;
          const para: CellParagraph = { key: null, ...cell.attrs.para, a };
          return cell.type.create({ ...cell.attrs, para }, cell.content);
        }),
      ),
    ),
  );
  return table.type.create({ ...table.attrs, aligns: [] }, rows);
}

/** In a cell of such a file Enter starts a new paragraph, as it does there, and Shift and Enter a line.
 *  Tab from the last cell still makes a row. */
const lineInCell =
  (para: CellParagraph | null): Command =>
  (state, dispatch) => {
    if (!isInTable(state) || !(state.selection instanceof TextSelection)) return false;
    dispatch?.(
      state.tr.replaceSelectionWith(S.nodes.hard_break.create({ para }), false).scrollIntoView(),
    );
    return true;
  };

const cellKeys = keymap({
  Enter: chainCommands(lineAboveTable, lineInCell({ key: null })),
  "Shift-Enter": lineInCell(null),
});

export function editorState(
  doc: PMNode,
  { markdown = true, without = [] }: PageKind = {},
): EditorState {
  return EditorState.create({
    doc,
    plugins: [
      ...(markdown ? [] : [anything(without), cellKeys]),
      typingRules,
      keys,
      keymap(rawKeys),
      keymap(baseKeymap),
      history(),
      ...(markdown ? [onlySayable] : []),
      tableEditing(),
      ...(markdown ? [headerRow] : []),
      sides,
      linkPanel,
      finding,
      placeholder,
    ],
  });
}
