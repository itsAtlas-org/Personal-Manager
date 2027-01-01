// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Made-up documents and made-up editing, for the test that no edit saves something else than the page
// shows (fuzz.test.ts). Test-only. The edits go through the real EditorState and its plugins, key by key,
// with an object in the view's place: what the browser itself would do (a letter typed, one deleted) is
// done here the way ProseMirror does it when it reads the page.
//
// A case is its document and a list of plain values, so a failing one can be cut down to the least that
// still fails (`shrink`).

import { type Node as PMNode, Slice } from "prosemirror-model";
import {
  type Command,
  type EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { CellSelection, isInTable } from "prosemirror-tables";
import type { EditorView } from "prosemirror-view";

import { writeChecked } from "./check";
import { copiedText, pastedSlice, rememberCopy } from "./clipboard";
import {
  changePicture,
  COMMANDS,
  editorState,
  type FormatKey,
  insertPictures,
  linkTarget,
  openLinkPanel,
  removeLink,
  setColour,
  setLink,
} from "./editing";
import { asRead } from "./inline";
import { openRich } from "./open";
import { agree, pageSees, type RawText, readerSees, withDefinitions } from "./judge";
import { isPicture } from "./picture";
import { type Definitions, indentAt, type Origin, parseMarkdown, type Source } from "./parse";
import { isCode, docSchema as S } from "./schema";
import { writeMarkdown } from "./serialize";
import { shape } from "./shape";
import { insertTable, TABLE_ACTIONS, TABLE_COMMANDS } from "./tables";

// --- chance --------------------------------------------------------------------------------------

export type Random = () => number;

/** The same numbers for the same seed (mulberry32). */
export function random(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: Random, from: readonly T[]): T => from[Math.floor(r() * from.length)];
const upTo = (r: Random, n: number) => Math.floor(r() * (n + 1));

// --- documents -----------------------------------------------------------------------------------

const WORDS =
  "one two three the a Ramit rent paid, (see note) now. e.g. x = 1; café 漢字 「重要」 です 🙂 naïve 50% it's “quoted” 2*3*4 snake_case_word a*b*c <3 & 1. - + # > | www.example.org https://example.org/a_b a@example.org [ ] [x] [ref] [^1] ! ~ ` \\ : :-- === ---".split(
    " ",
  );
const ODD = ["\u00a0", "\u3000", "\\*", "\\#", "&copy;", "&amp;", "&nbsp;", "\\\\", "&#33;", "\t"];

function words(r: Random, n = 1 + upTo(r, 4)): string {
  const plain = () => (r() < 0.75 ? WORDS[Math.floor(r() * 30)] : pick(r, WORDS));
  return Array.from({ length: n }, () => (r() < 0.06 ? pick(r, ODD) : plain())).join(
    r() < 0.95 ? " " : "",
  );
}

/** What the page shows as it is written, and the reader draws. */
const DRAWN = [
  "![cat](cat.png)",
  "![cat](pictures/0123456789abcdef0123456789abcdef.png)",
  "![a cat, 1|320](pictures/fedcba9876543210fedcba9876543210.jpg)",
  "[^1]",
  "[ref]",
  "[words][ref]",
  "![cat][ref]",
  '[over](https://example.org\n"Tip")',
];
const ADDRESSES = ["www.example.org", "https://example.org/a_b", "https://example.org"];

function inline(r: Random, oneLine = false, depth = 0): string {
  const inner = () => (depth < 2 ? inline(r, true, depth + 1) : words(r));
  const piece = (): string => {
    const k = r();
    // A bare address takes in what comes to stand straight after it.
    if (k < 0.03) return `${pick(r, ADDRESSES)} ${pick(r, DRAWN)}`;
    if (k < 0.5) return words(r);
    if (k < 0.58) return `**${inner()}**`;
    if (k < 0.64) return pick(r, [`*${inner()}*`, `_${inner()}_`]);
    if (k < 0.67) return pick(r, [`~~${inner()}~~`, `~${words(r)}~`, `__${words(r)}__`]);
    if (k < 0.73) return pick(r, ["`code`", "`` a ` b ``", "`*x*`", "` a `", "`a\\|b`"]);
    if (k < 0.79) return `[${inner()}](https://example.org${pick(r, ["", "/a_b", ' "Tip"'])})`;
    if (k < 0.81) return "<https://example.org>";
    if (k < 0.83) return oneLine ? pick(r, DRAWN).split("|").join("\\|") : pick(r, DRAWN);
    if (k < 0.85) return pick(r, ["<b>b</b>", "<br>", "<!-- c -->"]);
    if (r() < 0.12) return tagged(r, inner());
    if (oneLine) return words(r);
    if (k < 0.89) return `${words(r)}${pick(r, ["  ", "   ", "\\"])}\n${words(r)}`;
    if (k < 0.93) return `${words(r)}\n${pick(r, ["", "", "  "])}${words(r)}`;
    return words(r);
  };
  const line = Array.from({ length: 1 + upTo(r, 3) }, piece).join(r() < 0.85 ? " " : "");
  return oneLine ? line.replace(/\n/g, " ") : line;
}

/** Formatting written as tags, now and then with an end missing or two of them crossed. */
function tagged(r: Random, words: string): string {
  const [open, close] = pick(r, [
    ["<u>", "</u>"],
    ["<U>", "</U>"],
    ["<mark>", "</mark>"],
    ['<mark style="background: #ff0">', "</mark>"],
    ['<span style="color:#c5221f">', "</span>"],
    ["<sub>", "</sub>"],
    ["<sup>", "</sup>"],
  ]);
  const k = r();
  if (k < 0.05) return open + words;
  if (k < 0.1) return `${open}a <sup>${words}${close} b</sup>`;
  return open + words + close;
}

const under = (text: string, first: string, rest: string) =>
  text
    .split("\n")
    .map((l, i) => (i === 0 ? first + l : l === "" ? rest.trimEnd() : rest + l))
    .join("\n");

function listText(r: Random, depth: number): string {
  const ordered = r() < 0.35;
  const delim = ordered ? pick(r, [".", ".", ")"]) : pick(r, ["-", "-", "*", "+"]);
  const from = r() < 0.8 ? 1 : upTo(r, 12);
  const same = r() < 0.2;
  const loose = r() < 0.25;
  const boxes = r() < 0.35;
  const indent = r() < 0.12 ? " ".repeat(1 + upTo(r, 2)) : "";
  const gap = r() < 0.85 ? " " : pick(r, ["  ", "   ", "\t"]);
  const items = Array.from({ length: 1 + upTo(r, 3) }, (_, i) => {
    const marker = (ordered ? String(same ? from : from + i) : "") + delim;
    const box = boxes && r() < 0.85 ? pick(r, ["[ ] ", "[x] ", "[ ]  "]) : "";
    if (r() < 0.12) return `${indent}${marker}${pick(r, ["", " ", "  "])}${box.trimEnd()}`;
    const kids = [r() < 0.9 || box ? inline(r) : blockText(r, depth + 1)];
    while (depth < 3 && r() < 0.3) {
      kids.push(r() < 0.65 ? listText(r, depth + 1) : blockText(r, depth + 1));
    }
    const width = marker.length + (gap === "\t" ? 4 - marker.length : gap.length);
    const text = kids.reduce((a, b) => a + (r() < 0.6 ? "\n" : "\n\n") + b);
    return under(text, `${indent}${marker}${gap}${box}`, " ".repeat(indent.length + width));
  });
  return items.join(loose ? "\n\n" : "\n");
}

function tableText(r: Random): string {
  const cols = 1 + upTo(r, 2);
  const cell = () => (r() < 0.15 ? "" : inline(r, true).replace(/(?<!\\)\|/g, "\\|"));
  const bars = r() < 0.8;
  const row = (cells: string[]) => (bars ? `| ${cells.join(" | ")} |` : cells.join(" | "));
  const lines = Array.from({ length: 1 + upTo(r, 3) }, () =>
    row(Array.from({ length: r() < 0.93 ? cols : 1 }, cell)),
  );
  const rule = Array.from({ length: cols }, () => pick(r, ["---", ":--", "--:", ":-:", "-"]));
  lines[0] = row(Array.from({ length: cols }, () => words(r).replace(/\|/g, "")));
  return [lines[0], row(rule), ...lines.slice(1)].join("\n");
}

function blockText(r: Random, depth: number): string {
  if (r() < 0.05) {
    const side = pick(r, ["center", "right", "justify", "left"]);
    const block = r() < 0.7 ? inline(r) : `## ${inline(r, true)}`;
    return `<div align="${side}">\n\n${block}${pick(r, ["\n\n", "\n\n", "\n\nmore\n\n"])}</div>`;
  }
  const k = r();
  if (k < 0.34) return inline(r);
  if (k < 0.42) return `${"#".repeat(1 + upTo(r, 3))} ${inline(r, true)}${r() < 0.1 ? " ##" : ""}`;
  if (k < 0.45) return `${inline(r, true)}\n${pick(r, ["===", "---", "-"])}`;
  if (k < 0.65) return listText(r, depth);
  if (k < 0.74 && depth < 3) {
    const kids = Array.from({ length: 1 + upTo(r, 2) }, () => blockText(r, depth + 1));
    const mark = pick(r, ["> ", "> ", ">"]);
    return under(r() < 0.05 ? "" : kids.join(r() < 0.8 ? "\n\n" : "\n"), mark, mark);
  }
  if (k < 0.82) {
    const fence = pick(r, ["```", "```", "~~~", "````"]);
    const body = pick(r, ["code", "def f():\n    return", "a\n\nb", "", "- x\n```x", "    in"]);
    const end = r() < 0.06 ? "" : `\n${fence}`;
    return `${fence}${pick(r, ["", "js", " py x"])}${body && `\n${body}`}${end}`;
  }
  if (k < 0.85) return pick(r, ["    code\n    more", "    a\n\n    b", "\ttabbed"]);
  if (k < 0.92) return tableText(r);
  if (k < 0.95) return pick(r, ["---", "***", "* * *"]);
  return pick(r, [
    "<div>\nraw\n</div>",
    "<!-- note -->",
    "[ref]: https://example.org",
    "[^1]: a footnote",
    "<details>\n<summary>More</summary>",
  ]);
}

/** A document, as the backend hands one over: no blank line at either end. */
export function madeUp(r: Random): string {
  let out = r() < 0.03 ? "---\ntitle: x\n---\n\n" : "";
  const n = 1 + upTo(r, 4);
  for (let i = 0; i < n; i++) {
    if (i > 0) out += r() < 0.75 ? "\n\n" : pick(r, ["\n", "\n\n\n", "\n \n"]);
    if (r() < 0.05) out += " ".repeat(1 + upTo(r, 2));
    out += blockText(r, 0);
  }
  // Without them `[ref]` and `[^1]` are only words.
  if (r() < 0.4) out += "\n\n[ref]: https://example.org\n\n[^1]: a footnote";
  return out.replace(/^\n+|\n+$/g, "");
}

// --- edits ---------------------------------------------------------------------------------------

/** One thing done. The numbers say where, as parts of whatever the document then is. */
export interface Edit {
  do: string;
  arg?: string;
  block: number;
  at: number;
  to: number;
}

const KEYS = ["Enter", "Backspace", "Delete", "Tab", "Shift-Tab", "Shift-Enter", "Mod-Enter"];
const TYPED = [
  "x",
  "two",
  "    return",
  " and *stars* ",
  "1. ",
  "- ",
  "# ",
  "[ ] ",
  "> ",
  "``` ",
  "*",
  "_",
  "`",
  "|",
  "\\",
  "<b>raw</b>",
  "<u>",
  "</u>",
  "[x](y)",
  "**bold**",
  "*it*",
  "`c`",
  "[a](https://example.org)",
  "&amp;",
  "a\\|b",
  "[^1]",
  "[ref]",
  "---",
  "+",
  ")",
  "「」",
  "\u00a0",
  " ",
  "~",
  "===",
  "www.example.org",
  " https://example.org/a",
  "!",
];
const PASTED = [
  "\u00a01. First <script> *thing*",
  "\u3000words",
  "- a\n- b",
  "- [ ] a\n  - b",
  "one\n\ntwo",
  "| A | B |\n|---|---|\n| 1 | 2 |",
  "    code",
  "```\nfence\n```",
  "**b** [l](https://example.org)",
  "# T\n\ntext",
  "> q",
  "a\nb",
  "1. x",
  "<div>\nhtml\n</div>",
  "[ref]: https://example.org/2",
  "[^1]: a note",
  '<div align="center">\n\nmiddle\n\n</div>',
  "<u>a</u> <mark>b</mark>",
];
const COLOURS = [
  "colour #c5221f",
  "colour none",
  "highlight ",
  "highlight #aecbfa",
  "highlight none",
];
const BUTTONS = Object.keys(COMMANDS).filter((k) => k !== "undo" && k !== "redo");

export function madeUpEdit(r: Random): Edit {
  const near = (): number => (r() < 0.3 ? 0 : r() < 0.4 ? 1 : r());
  const where = { block: r(), at: near(), to: r() < 0.6 ? -1 : r() };
  const k = r();
  if (k < 0.24) return { do: "type", arg: pick(r, TYPED), ...where };
  if (k < 0.5) return { do: "key", arg: pick(r, KEYS), ...where };
  if (k < 0.7) return { do: "button", arg: pick(r, BUTTONS), ...where, to: r() < 0.3 ? -1 : r() };
  if (k < 0.715) return { do: "colour", arg: pick(r, COLOURS), ...where, to: r() };
  if (k < 0.73) return { do: "tick", ...where };
  if (k < 0.75) return { do: "close", ...where };
  if (k < 0.79) return { do: pick(r, ["link", "unlink"]), ...where, to: r() };
  if (k < 0.85) return { do: "table", arg: pick(r, TABLE_ACTIONS).action, ...where };
  if (k < 0.853) return { do: "newTable", ...where };
  if (k < 0.857) return { do: "picture", ...where };
  if (k < 0.86) return { do: "pictureAs", arg: pick(r, ["", "a cat"]), ...where };
  if (k < 0.9) return { do: "paste", arg: pick(r, PASTED), ...where };
  if (k < 0.91) return { do: "pastePlain", arg: pick(r, PASTED), ...where };
  if (k < 0.94) return { do: pick(r, ["copy", "cut"]), ...where, to: r() };
  if (k < 0.96) return { do: "pasteBack", ...where };
  return { do: pick(r, ["undo", "undo", "redo"]), ...where };
}

/** ProseMirror's view, as far as the plugins and commands look at it. */
export class Page {
  composing = false;
  copied = "";
  constructor(public state: EditorState) {}
  dispatch = (tr: Transaction) => {
    this.state = this.state.apply(tr);
  };
  /** (Every block is one line high here.) */
  endOfTextblock = (dir: string) => {
    const { $from, $to } = this.state.selection;
    if (dir === "backward" || dir === "left") return $from.parentOffset === 0;
    if (dir === "forward" || dir === "right") return $to.parentOffset === $to.parent.content.size;
    return true;
  };
  focus = () => {};
  get view(): EditorView {
    return this as unknown as EditorView;
  }

  run(command: Command): void {
    command(this.state, this.dispatch, this.view);
  }

  /** Whether a plugin takes the event, as `view.someProp` asks. */
  private handled(prop: string, ...args: unknown[]): boolean {
    return this.state.plugins.some((p) => {
      const f = (p.props as Record<string, unknown>)[prop];
      return typeof f === "function" && f.call(p, this.view, ...args) === true;
    });
  }

  type(text: string): void {
    for (const ch of text) {
      const { from, to } = this.state.selection;
      if (this.handled("handleTextInput", from, to, ch)) continue;
      this.dispatch(this.state.tr.insertText(ch));
    }
  }

  key(name: string): void {
    const parts = name.split("-");
    const key = parts.pop()!;
    const event = {
      key,
      keyCode: 0,
      shiftKey: parts.includes("Shift"),
      ctrlKey: parts.includes("Mod"),
      altKey: false,
      metaKey: false,
      preventDefault: () => {},
    };
    if (this.handled("handleKeyDown", event)) return;
    // The browser's own, which ProseMirror reads off the page.
    const { from, $from, empty } = this.state.selection;
    if (!empty) return;
    if (key === "Backspace" && $from.parentOffset > 0) {
      const size = $from.nodeBefore?.isText ? [...$from.nodeBefore.text!].pop()!.length : 1;
      this.dispatch(this.state.tr.delete(from - size, from));
    } else if (key === "Delete" && $from.parentOffset < $from.parent.content.size) {
      const size = $from.nodeAfter?.isText ? [...$from.nodeAfter.text!][0].length : 1;
      this.dispatch(this.state.tr.delete(from, from + size));
    }
  }

  /** RichDocEditor's `paste`, and then ProseMirror's own `doPaste`. */
  paste(text: string, plain: boolean): void {
    if (!text) return;
    const { state } = this;
    const { $from } = state.selection;
    if (isCode($from.parent)) {
      this.dispatch(state.tr.insertText(text));
      return;
    }
    const into = { plain, cell: isInTable(state), among: $from.parent.content.size > 0 };
    const slice = pastedSlice(text, into);
    if (this.handled("handlePaste", {}, slice)) return;
    const only =
      slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1
        ? slice.content.firstChild
        : null;
    this.dispatch(
      only ? state.tr.replaceSelectionWith(only, false) : state.tr.replaceSelection(slice),
    );
  }

  copy(): void {
    if (this.state.selection.empty) return;
    const slice = this.state.selection.content();
    rememberCopy(slice);
    this.copied = copiedText(slice);
  }
}

/** Put the selection where an edit says: in one block, from one to another, or over cells. */
function select(page: Page, edit: Edit): void {
  const { doc } = page.state;
  const spots: number[] = [];
  doc.descendants((n, pos) => {
    if (n.isTextblock) spots.push(pos);
    return !n.isTextblock;
  });
  if (!spots.length) return;
  const inside = (pos: number, part: number) => {
    const at = pos + 1 + Math.round(Math.min(1, part) * doc.nodeAt(pos)!.content.size);
    // Never between the two halves of an emoji.
    const { textOffset, parent, parentOffset } = doc.resolve(at);
    const half =
      textOffset && /[\udc00-\udfff]/.test(parent.textBetween(parentOffset, parentOffset + 1));
    return half ? at - 1 : at;
  };
  const i = Math.floor(edit.block * spots.length);
  const from = inside(spots[i], edit.at);
  let selection = TextSelection.create(doc, from);
  if (edit.to >= 0) {
    // Mostly within the block; the rest reaches into one of the next three.
    const far =
      edit.to < 0.75 ? i : Math.min(spots.length - 1, i + Math.ceil((edit.to - 0.75) * 12));
    const to = inside(spots[far], far === i ? edit.to / 0.75 : (edit.to * 97) % 1);
    const $a = doc.resolve(from);
    const $b = doc.resolve(to);
    const cells = far !== i && $a.parent.type.spec.tableRole && $b.parent.type.spec.tableRole;
    if (cells && $a.node(-2) === $b.node(-2) && (edit.to * 31) % 1 < 0.7) {
      page.dispatch(
        page.state.tr.setSelection(CellSelection.create(doc, $a.before(), $b.before())),
      );
      return;
    }
    selection = TextSelection.create(doc, from, to);
  }
  page.dispatch(page.state.tr.setSelection(selection));
}

function perform(page: Page, edit: Edit): void {
  if (edit.do !== "undo" && edit.do !== "redo") select(page, edit);
  switch (edit.do) {
    case "type":
      return page.type(edit.arg!);
    case "key":
      return page.key(edit.arg!);
    case "button":
    case "undo":
    case "redo":
      return page.run(COMMANDS[(edit.arg ?? edit.do) as FormatKey]);
    case "colour": {
      const [which, colour] = edit.arg!.split(" ");
      return page.run(setColour(which as "colour" | "highlight", colour || null));
    }
    case "tick": {
      const boxes: number[] = [];
      page.state.doc.descendants((n, pos) => void (n.attrs.checked != null && boxes.push(pos)));
      if (!boxes.length) return;
      const pos = boxes[Math.floor(edit.block * boxes.length)];
      const { tr, doc } = page.state;
      return page.dispatch(tr.setNodeAttribute(pos, "checked", !doc.nodeAt(pos)!.attrs.checked));
    }
    case "close": {
      // Backspace after one of the spaces, so that what stands on each side of it comes together.
      const { $from } = page.state.selection;
      const text = $from.parent.textBetween(0, $from.parent.content.size, "", "\n");
      const spaces = [...text.matchAll(/ /g)].map((m) => $from.start() + m.index + 1);
      if (!spaces.length) return;
      const pos = spaces[Math.floor(edit.at * spaces.length) % spaces.length];
      page.dispatch(page.state.tr.setSelection(TextSelection.create(page.state.doc, pos)));
      return page.key("Backspace");
    }
    case "link": {
      // The panel, with the words it opens on left as they are.
      page.run(openLinkPanel);
      const words = linkTarget(page.state)?.text;
      if (words == null) return;
      return page.run(setLink(words || "new", "https://example.org/n"));
    }
    case "unlink":
      return page.run(removeLink);
    case "table":
      return page.run(TABLE_COMMANDS[edit.arg as keyof typeof TABLE_COMMANDS]);
    case "newTable":
      return page.run(insertTable(2, 2));
    case "picture":
      return page.run(insertPictures([`${"0".repeat(31)}a.webp`]));
    case "pictureAs": {
      const all: number[] = [];
      page.state.doc.descendants((n, pos) => void (isPicture(n) && all.push(pos)));
      if (!all.length) return;
      const { tr, doc } = page.state;
      const pos = all[Math.floor(edit.block * all.length)];
      page.dispatch(tr.setSelection(NodeSelection.create(doc, pos)));
      return page.run(changePicture({ alt: edit.arg, width: edit.at < 0.5 ? null : 240 }));
    }
    case "paste":
      return page.paste(edit.arg!, false);
    case "pastePlain":
      return page.paste(edit.arg!, true);
    case "copy":
      return page.copy();
    case "cut":
      page.copy();
      return page.dispatch(page.state.tr.deleteSelection());
    case "pasteBack":
      return page.paste(page.copied, false);
  }
}

// --- one case ------------------------------------------------------------------------------------

export type Outcome =
  | "plain" // doesn't open as a page
  | "unchanged" // the edits came to nothing, so nothing was written
  | "half" // right by the reader; the editor couldn't be asked
  | "tags" // right, but an HTML tag is now words to the reader too, where Markdown leaves no other way
  | "fine"
  | "repaired" // written wrongly at first; the check saw it and put it right
  | "told" // the check saw it and could not
  | "wrong" // saved as something else, and nothing noticed
  | "touched" // a block nobody touched came back changed
  | "threw";

export interface Result {
  outcome: Outcome;
  /** What was written. */
  text: string;
  /** What `serialize.ts` had written before the check, when that was something else. */
  first?: string;
  page?: string;
  why?: string;
}

const said = (doc: PMNode) => JSON.stringify(shape(doc));

/** A line that is nothing but bullets and numbers: which of them are words depends on what is above. */
const ONLY_MARKERS = /^[ >]*(?:(?:\d+[.)]|[-+*])[ \t]+)*(?:\d+[.)]|[-+*])[ \t]*$/m;

const isOpen = (o: Origin): boolean => !!o.open || o.children.some(isOpen);

/** The blocks still the ones that were read, whose text is not in what was saved, in their order. */
function lost(doc: PMNode, text: string, { text: before, origins, root }: Source): string | null {
  let from = 0;
  // (An empty paragraph isn't written.)
  const blocks = doc.children.filter((n) => n.type !== S.nodes.paragraph || n.childCount);
  const numbered = (n?: PMNode) => n?.type === S.nodes.list && !!n.attrs.ordered;
  for (const [i, block] of blocks.entries()) {
    const o = origins.get(block);
    if (!o || o.parent !== root) continue;
    // Straight after a new list or another of its kind, code set in by four spaces has to be fenced. And
    // what was set in by less can't be any more, or the list would take it in.
    if (block.type === S.nodes.code_block && block.attrs.fence === null) continue;
    const line = before.slice(before.lastIndexOf("\n", o.start - 1) + 1, o.end);
    if (blocks[i - 1]?.type === S.nodes.list && /^(?: {2}| ?\t)/.test(line)) continue;
    // Numbers have two signs, `.` and `)`. So of three such lists in a row one may have to change its own.
    const inARow = [-2, -1, 0].some((k) => [0, 1, 2].every((n) => numbered(blocks[i + k + n])));
    if (inARow) continue;
    // Words that were only words because no blank line was above them.
    const marker = block.type === S.nodes.paragraph ? /^ *(?:\d+[.)]|[-+*])(?:\s|$)/ : ONLY_MARKERS;
    if (marker.test(line)) continue;
    // A list beside Markdown that was edited into one needs another bullet, or they are one list.
    const edited = [blocks[i - 1], blocks[i + 1]].some(
      (n) => n?.type === S.nodes.raw_block && /^(?:\d+[.)]|[-+*])\s/.test(n.textContent),
    );
    if (block.type === S.nodes.list && edited) continue;
    // A fence that was never closed has to be, once something comes after it.
    if (isOpen(o)) continue;
    const raw = before.slice(o.start, o.end);
    // Lines that would be a table, now that there is a blank line above them.
    if (block.type === S.nodes.paragraph && /\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\||$)/.test(raw)) {
      continue;
    }
    const at = text.indexOf(raw, from);
    if (at < 0) return raw;
    from = at + raw.length;
  }
  return null;
}

/** The definitions of `now` that `was` doesn't have, by name: every reading makes a new map of them. */
const extra = (now: Source, was: Source) =>
  [...now.definitions.keys()].filter((name) => !was.definitions.has(name));

/** `node` with what is in it in the words of a text just read: Markdown shown as text, which may have been
 *  edited, is what it now says, and a line of tags is a paragraph whether it was read as one or not. */
function settled(node: PMNode, under: Definitions, rawText: RawText): PMNode {
  const lines = (n: PMNode): PMNode => {
    const tags = n.type === S.nodes.raw_block && n.textContent.startsWith("<");
    if (tags) return S.nodes.paragraph.create(null, n.content);
    return n.isTextblock || !n.childCount ? n : n.type.create(n.attrs, n.children.map(lines));
  };
  const kids = node.children.flatMap((n, i): readonly PMNode[] => {
    if (n.type !== S.nodes.raw_block) {
      if (n.isTextblock) return [asRead(n, under)];
      return [n.childCount ? settled(n, under, rawText) : n];
    }
    const before = node.type === S.nodes.doc ? node.children.slice(0, i) : null;
    const { above, text } = rawText(n, before);
    const own = above + text;
    const { root } = parseMarkdown(withDefinitions(own, [...under.values()])).source;
    const mine = root.children.filter((o) => o.start >= above.length && o.start < own.length);
    return mine.map((o) => lines(o.node));
  });
  return node.type.create(node.attrs, kids);
}

/** Where the saved text and the page part. It is asked of two that don't know each other: the editor
 *  (what would the page be if it were opened again?), and PM's reader (judge.ts). */
function differs(doc: PMNode, text: string, source: Source): { outcome?: Outcome; why?: string } {
  const all = [...source.definitions.values()];
  const back = openRich(text)?.source;
  // Words read under a definition that has gone are read another way now, though nobody changed them. So
  // the text is read as if it were still there.
  const gone = extra(source, back ?? parseMarkdown(text).source).map((name) =>
    source.definitions.get(name)!,
  );
  const rawText =
    ({ origins, root, text: from }: Source, setIn: boolean): RawText =>
    (raw, above) => {
      // (Part of a tab in front of it can be the list's.)
      if (!above) {
        const text = setIn ? raw.textContent : raw.textContent.replace(/^[ \t]+/, "");
        return { above: "\n", text };
      }
      // (An empty paragraph isn't written.)
      const all = above.filter((n) => n.type !== S.nodes.paragraph || n.childCount);
      const here = origins.get(raw) ?? root.children[all.length];
      const old = setIn && here?.parent === root && here.node.type === raw.type;
      const indent = old ? indentAt(here.start, "", from) : "";
      const own = indent + raw.textContent;
      // Nobody changed it, so it is what it was under what stood above it: straight after a list the last
      // line of a table, say, is only words.
      if (old && here.node.eq(raw))
        return { above: from.slice(0, here.start - indent.length), text: own };
      // The settings at the top of a file are that only there.
      if (!all.length) return { above: "", text: own.replace(/^\n+/, "") };
      // Straight after code set in by four spaces some lists are words.
      const code = all[all.length - 1].attrs.fence === null;
      return { above: code ? "    x\n" : "\n", text: own };
    };
  // Markdown shown as text was read with the space in front of it, which it needn't have any more.
  const page = [rawText(source, true), rawText(source, false)];
  const known = new Set(source.definitions.keys());
  const sides: { who: string; page: unknown[]; read: unknown }[] = [
    {
      who: "the reader",
      page: page.map((as) => pageSees(doc, all, as)),
      read: readerSees(text, gone, 0, known),
    },
  ];
  // (Now and then the parser says a block is where it isn't, and the page won't open. The reader does.)
  if (back) {
    const again = gone.length ? parseMarkdown(withDefinitions(text, gone)).source : back;
    const kept = again.root.children.filter((o) => o.start < text.length).map((o) => o.node);
    const reopened = kept.length ? S.nodes.doc.create(null, kept) : back.root.node;
    sides.push({
      who: "the editor",
      page: page.map((as) => shape(settled(doc, source.definitions, as))),
      read: shape(settled(reopened, source.definitions, rawText(again, true))),
    });
  }
  const part = sides.find((s) => !s.page.some((one) => agree(one, s.read)));
  if (!part) return {};
  const json = [part.read, ...part.page].map((s) => JSON.stringify(s));
  const why = `${part.who} has ${json[0]}\nfor     ${json[1]}`;
  // The page shows a tag as its own words, and they are all there; but the reader leaves a tag out.
  const [read, ...shown] = json.map(
    (s) => JSON.parse(s.replace(/\{html\}/g, "").replace(/html,|,html/g, "")) as unknown,
  );
  if (shown.some((s) => agree(s, read))) return { outcome: "tags", why };
  // A block the editor can't draw where it stood it may be able to where it now stands.
  const undrawn =
    json.some((s) => /\["raw","(?!\[|---)/.test(s)) ||
    (!!back && /\["raw","(?!\[|---|<)/.test(said(back.root.node)));
  return { outcome: part.who === "the editor" && undrawn ? "half" : "wrong", why };
}

/** Open `text`, make the edits, save, and compare. `write` is there for the test that gives it a writer
 *  with a fault in it. */
export function runCase(text: string, edits: Edit[], write = writeChecked): Result {
  const opened = openRich(text);
  if (!opened) return { outcome: "plain", text };
  rememberCopy(Slice.empty);
  const page = new Page(editorState(opened.doc));
  try {
    for (const edit of edits) perform(page, edit);
    page.state.doc.check();
  } catch (e) {
    return { outcome: "threw", text, why: (e as Error).stack };
  }
  const { doc } = page.state;
  const { source } = opened;
  if (doc === source.root.node) return { outcome: "unchanged", text };
  const first = writeMarkdown(doc, source).text;
  const done = write(doc, source);
  const result = { text: done.text, first, page: said(doc) };
  if (done.misread) return { outcome: "told", ...result, why: done.misread.toString() };
  // The backend takes the blank lines off both ends (`canonical_text`).
  const { outcome, why } = differs(doc, done.text.replace(/^\n+|\n+$/g, ""), source);
  if (outcome === "wrong") return { outcome, ...result, why };
  const gone = lost(doc, done.text, source);
  if (gone != null) return { outcome: "touched", ...result, why: gone };
  if (outcome) return { outcome, ...result, why };
  return { outcome: first === done.text ? "fine" : "repaired", ...result };
}

export function madeUpCase(seed: number): { text: string; edits: Edit[] } {
  const r = random(seed);
  return { text: madeUp(r), edits: Array.from({ length: 1 + upTo(r, 5) }, () => madeUpEdit(r)) };
}

/** The least of a case that still comes out the same way: edits left out, then lines, then words. */
export function shrink(
  text: string,
  edits: Edit[],
  outcome: Outcome,
): { text: string; edits: Edit[] } {
  const still = (t: string, e: Edit[]) => {
    try {
      return runCase(t, e).outcome === outcome;
    } catch {
      return false;
    }
  };
  const drop = <T>(all: T[], ok: (rest: T[]) => boolean): T[] => {
    let now = all;
    for (let i = now.length - 1; i >= 0; i--) {
      const rest = now.filter((_, k) => k !== i);
      if (rest.length && ok(rest)) now = rest;
    }
    return now;
  };
  for (let round = 0; round < 3; round++) {
    edits = drop(edits, (e) => still(text, e));
    text = drop(text.split("\n"), (l) => still(l.join("\n"), edits)).join("\n");
    text = drop(text.split(/(?<= )/), (w) => still(w.join(""), edits)).join("");
  }
  return { text, edits };
}
