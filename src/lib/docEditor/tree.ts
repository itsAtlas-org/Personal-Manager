// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A document's Markdown as a tree, read by the reader's own parser. The editor and the reader have to
// agree on what a line is, and two parsers never quite do, so this asks react-markdown for the tree it
// would draw: a plugin at the end of the reader's own remark list hands the tree over and leaves an
// empty one behind, so nothing is drawn. (`unified` and `remark-parse` are react-markdown's
// dependencies, not PM's, and importing them directly would ride on hoisting; see markdown.tsx.)

import ReactMarkdown from "react-markdown";

import { REMARK_PLUGINS } from "../markdown";
import type { TextTagName } from "../markdownTags";

/** The parts of an mdast node the editor reads. Every node the parser makes has a position. */
export interface MdNode {
  type: string;
  children?: MdNode[];
  value?: string;
  position?: { start: { offset?: number }; end: { offset?: number } };
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  align?: (string | null)[] | string | null;
  url?: string;
  title?: string | null;
  identifier?: string;
  /** A pair of tags with what is between them (`textTag`), and a side (`sidedBlock`): markdownTags.ts. */
  tag?: TextTagName;
  colour?: string | null;
  open?: string;
  close?: string;
}

export const startOf = (n: MdNode): number => n.position?.start.offset ?? 0;
export const endOf = (n: MdNode): number => n.position?.end.offset ?? 0;

/** Where the content of an inline container starts and ends: inside its delimiters. */
function contentSpan(n: MdNode, text: string): [number, number] {
  const start = startOf(n);
  const end = endOf(n);
  const raw = text.slice(start, end);
  const between = (before: RegExp, after: RegExp): [number, number] => {
    const lead = before.exec(raw)?.[0].length ?? 0;
    return [start + lead, end - (after.exec(raw.slice(lead))?.[0].length ?? 0)];
  };
  switch (n.type) {
    case "strong":
      return [start + 2, end - 2];
    case "emphasis":
      return [start + 1, end - 1];
    case "delete":
      return raw.startsWith("~~") ? [start + 2, end - 2] : [start + 1, end - 1];
    case "textTag":
      return [start + n.open!.length, end - n.close!.length];
    case "tableCell":
      return between(/^\|?[ \t]*/, /[ \t]*\|?$/);
    case "heading":
      return raw.startsWith("#")
        ? between(/^#{1,6}[ \t]*/, /([ \t]+#+)?[ \t]*$/)
        : between(/^[ \t]*/, /[ \t]*\n[^\n]*$/);
    default:
      return between(/^[ \t]*/, /[ \t]*$/);
  }
}

/** A bare web address can be found after the parsing proper, by splitting a piece of text in three; the
 *  pieces then have no place in the source. They are put back together as the one text they were: the
 *  editor shows a bare address as text anyway, and the reader finds it again. */
function rejoin(n: MdNode, text: string): void {
  const kids = n.children;
  if (!kids) return;
  if (kids.some((k) => !k.position)) {
    const [from, to] = contentSpan(n, text);
    const out: MdNode[] = [];
    kids.forEach((kid, i) => {
      if (kid.position) {
        out.push(kid);
        return;
      }
      const words = kid.value ?? (kid.children ?? []).map((c) => c.value ?? "").join("");
      const last = out[out.length - 1];
      if (i > 0 && !kids[i - 1].position) last.value += words;
      else {
        const next = kids.slice(i).find((k) => k.position);
        const after = last ? endOf(last) : from;
        // A line break ends where the next line starts, in front of a quote's `> `.
        const lead = last?.type === "break" ? /^[ \t>]*/.exec(text.slice(after, to))![0].length : 0;
        out.push({
          type: "text",
          value: words,
          position: {
            start: { offset: after + lead },
            end: { offset: next ? startOf(next) : to },
          },
        });
      }
    });
    n.children = out;
  }
  n.children!.forEach((kid) => rejoin(kid, text));
}

export function markdownTree(text: string): MdNode {
  let tree: MdNode = { type: "root", children: [] };
  const take = () => (root: unknown) => {
    tree = root as MdNode;
    return { type: "root" as const, children: [] };
  };
  ReactMarkdown({ children: text, remarkPlugins: [...(REMARK_PLUGINS ?? []), take] });
  rejoin(tree, text);
  return tree;
}
