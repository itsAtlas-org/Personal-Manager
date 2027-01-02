// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A person's notes as a page of the document editor, and back (#1725). What is stored, searched and sent
// to an account is plain words; beside them each block that has formatting is kept as Markdown
// (`people/note_blocks.rs`). In the plain words every line is a line: one from an address book is a
// paragraph here, a blank one an empty paragraph, and nothing in it is read as Markdown.

import type { Node as PMNode } from "prosemirror-model";
import type { EditorState } from "prosemirror-state";

import { writeChecked } from "./docEditor/check";
import { editorState } from "./docEditor/editing";
import { openRich } from "./docEditor/open";
import { parseMarkdown } from "./docEditor/parse";
import { docSchema as S } from "./docEditor/schema";
import type { NoteBlock } from "./types";

const indented = (text: string, by: string, first = by): string =>
  text
    .split("\n")
    .map((line, i) => (i === 0 ? first : line && by) + line)
    .join("\n");

/** A link's address behind its words, unless the words are the address. */
function addressOf(words: string, href: string): string {
  const bare = (s: string) => s.replace(/^(?:https?:\/\/|mailto:|tel:)/i, "").replace(/\/$/, "");
  return bare(words) === bare(href) ? "" : ` (${href.replace(/^(?:mailto|tel):/i, "")})`;
}

function inlineWords(block: PMNode): string {
  let out = "";
  let link: { href: string; words: string } | null = null;
  const close = () => {
    if (link) out += addressOf(link.words, link.href);
    link = null;
  };
  block.forEach((n) => {
    const href = n.marks.find((m) => m.type === S.marks.link)?.attrs.href as string | undefined;
    if (href !== link?.href) close();
    const words = n.isText ? n.text! : n.type === S.nodes.hard_break ? "\n" : "";
    if (href) link = { href, words: (link?.words ?? "") + words };
    out += words;
  });
  close();
  return out;
}

/** A block in plain words, as an address book gets it. */
export function plainWords(node: PMNode): string {
  const inside = () => node.children.map(plainWords).join("\n");
  switch (node.type) {
    case S.nodes.horizontal_rule:
      return "---";
    case S.nodes.blockquote:
      return indented(inside(), "> ");
    case S.nodes.list:
      return node.children
        .map((item, i) => {
          const { ordered, start } = node.attrs as { ordered: boolean; start: number };
          const sign = ordered ? `${start + i}. ` : "- ";
          const checked = item.attrs.checked as boolean | null;
          const box = checked == null ? "" : checked ? "[x] " : "[ ] ";
          const words = item.children.map(plainWords).join("\n");
          return indented(words, " ".repeat(sign.length), sign + box);
        })
        .join("\n");
    case S.nodes.table:
      return node.children.map((row) => row.children.map(inlineWords).join(" | ")).join("\n");
    default:
      return node.isTextblock ? inlineWords(node) : inside();
  }
}

/** Words as they are compared. A stored note has no spaces at its ends, and Markdown none at a line's and no
 *  way to say an empty paragraph in a list. */
const bare = (text: string): string => text.replace(/\s*\n/g, "\n").trim();

const readAs = new Map<string, readonly PMNode[] | null>();

/** The page a block's Markdown makes, or null when it doesn't say the words beside it: the words count. */
export function blockNodes({ text, md }: NoteBlock): readonly PMNode[] | null {
  if (!md) return null;
  const key = JSON.stringify([text, md]);
  const known = readAs.get(key);
  if (known !== undefined) return known;
  const nodes = openRich(md)?.doc.children ?? null;
  const says = nodes && bare(nodes.map(plainWords).join("\n")) === bare(text);
  const found = says ? nodes : null;
  if (readAs.size > 500) readAs.clear();
  readAs.set(key, found);
  return found;
}

/** The blocks to show: none of them is believed unless together they are the notes. */
export const blocksOf = (notes: string, blocks: readonly NoteBlock[]): readonly NoteBlock[] =>
  blocks.length > 0 && blocks.map((b) => b.text).join("\n") === notes ? blocks : [{ text: notes }];

function notesPage(notes: string, blocks: readonly NoteBlock[]): PMNode {
  const lines = (text: string) =>
    text.split("\n").map((line) => S.nodes.paragraph.create(null, line ? S.text(line) : null));
  return S.nodes.doc.create(
    null,
    blocksOf(notes, blocks).flatMap((b) => [...(blockNodes(b) ?? lines(b.text))]),
  );
}

const isPlain = (block: PMNode): boolean =>
  block.type === S.nodes.paragraph &&
  !block.attrs.align &&
  block.children.every((n) => n.marks.every((m) => m.type === S.marks.src));

const nothing = parseMarkdown("").source;

const asMarkdown = (block: PMNode): string =>
  writeChecked(S.nodes.doc.create(null, block), nothing).text.replace(/\n+$/, "");

// A page shares its blocks with the one before it, so a key press writes one block anew.
const written = new WeakMap<PMNode, NoteBlock>();

function writtenBlock(block: PMNode): NoteBlock {
  let out = written.get(block);
  if (!out) {
    const text = plainWords(block);
    out = isPlain(block) || !text.trim() ? { text } : { text, md: asMarkdown(block) };
    written.set(block, out);
  }
  return out;
}

export interface WrittenNotes {
  notes: string;
  /** Empty when nothing has formatting. */
  blocks: NoteBlock[];
}

/** The page as it is stored. */
export function writeNotes(page: PMNode): WrittenNotes {
  const blocks: NoteBlock[] = [];
  for (const block of page.children) {
    const now = writtenBlock(block);
    const last = blocks[blocks.length - 1] as NoteBlock | undefined;
    if (last && !last.md && !now.md)
      blocks[blocks.length - 1] = { text: `${last.text}\n${now.text}` };
    else blocks.push(now);
  }
  return {
    notes: blocks.map((b) => b.text).join("\n"),
    blocks: blocks.some((b) => b.md) ? blocks : [],
  };
}

/** What `RichDocEditor` shows: the notes while they are being edited. */
export class NotesSession {
  rich: { state: EditorState };
  /** Each line that is pasted stays one. */
  readonly lines = true;
  private listeners = new Set<() => void>();

  constructor(
    notes: string,
    blocks: readonly NoteBlock[],
    private onWrite: (now: WrittenNotes) => void,
  ) {
    this.rich = { state: editorState(notesPage(notes, blocks)) };
  }

  setState(state: EditorState): void {
    const typed = state.doc !== this.rich.state.doc;
    this.rich = { state };
    for (const tell of this.listeners) tell();
    if (typed) this.onWrite(writeNotes(state.doc));
  }

  subscribe = (tell: () => void): (() => void) => {
    this.listeners.add(tell);
    return () => this.listeners.delete(tell);
  };

  snapshot = (): EditorState => this.rich.state;
}
