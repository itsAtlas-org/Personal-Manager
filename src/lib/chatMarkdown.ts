// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Inline `[n]` citation markers, made to survive a Markdown parse.
//
// A grounded answer arrives as one string with the model's citations written inline as [1], [2], …
// PM used to make those clickable by splitting the raw text on /(\[\d+\])/ into React nodes — which
// works for plain text but cannot survive rendering the answer AS Markdown: a document chopped into
// fragments loses its block structure, so lists, tables and code fences would break apart at every
// marker.
//
// Rewriting each marker into the in-page link `[[n]](#pm-cite-n)` keeps the answer ONE Markdown
// document instead. The link text stays the literal `[n]`, `markdown.tsx`'s `safeUrl` already allows
// `#`-prefixed hrefs, and `rehype-external-links` leaves it alone (it only rewrites http/https), so
// the anchor never gets `target="_blank"` and App's OS-browser link interceptor — which requires
// both that target and an http(s) href — can't hijack the click. `Bubble` delegates the click back
// to the same `jumpToSource` the old buttons called, and a real `<a href>` is keyboard-operable for
// free (Enter fires a click).

/** The href scheme for an in-page citation link. Not a real anchor target — nothing has this id; it
 *  is a marker `Bubble`'s click delegate matches on, and the scroll is done imperatively. */
export const CITE_HREF_PREFIX = "#pm-cite-";

/** One marker: `[2]`, or a group such as `[1, 3]` or `[2-4]`. A leading `!` is caught so it can be
 *  escaped (it would otherwise turn the link into an image), and `[1](https://…)` is left out: that
 *  is the model's own web link, not a source of ours. */
const MARKER =
  /(!?)\[(\d+(?:\s*[-–]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-–]\s*\d+)?)*)\](?!\((?:https?|mailto):)/g;
/** An inline code span: a run of backticks up to the next run of the same length. */
const CODE_SPAN = /(?<![`\\])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
/** A line that opens a fenced block, bare or inside a quote or list item. A backtick fence has no
 *  backtick after it on its line: "```x``` then [1]" is inline code, not a block left open. */
const FENCE_OPEN = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*)(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})\s*$/;
const QUOTED = /^\s*>/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
/** A heading, a rule or a heading's underline: indented code can start right under one, with no
 *  blank line between. */
const ENDS_BLOCK = /^ {0,3}(?:#{1,6}(?:\s|$)|([-*_])(?:[ \t]*\1){2,}\s*$|(?:=+|-+)\s*$)/;
/** A line that starts a block of its own, which a code span can't run into. */
const BLOCK_START = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|#{1,6}\s|>|\|)/;

/** One stretch of text outside any code: link its markers and note which sources they name. */
function linkText(text: string, count: number, cited: Set<number>): string {
  return text.replace(MARKER, (whole, bang: string, inner: string, offset: number) => {
    // An odd run of backslashes escapes what follows: `\[1]` is meant as literal text, while in
    // `\![1]` only the `!` is, and the marker after it still counts.
    const escaped = /\\*$/.exec(text.slice(0, offset))![0].length % 2 === 1;
    if (escaped && !bang) return whole;
    // There is no source 0, so a group holding one is an interval such as "[0, 1]".
    if (inner.match(/\d+/g)!.some((d) => Number(d) === 0)) return whole;

    let any = false;
    const linked = inner
      .split(/(\s*,\s*)/)
      .map((part, i) => {
        if (i % 2 === 1) return part; // the separator
        const [from, to = from] = part.match(/\d+/g)!.map(Number);
        // Beyond the list (or a backwards range, as in a date): not one of ours.
        if (to < from || to > count) return part;
        for (let n = from; n <= to; n++) cited.add(n);
        any = true;
        return part.replace(/\d+/g, (d) => `[${d}](${CITE_HREF_PREFIX}${Number(d)})`);
      })
      .join("");
    if (!any) return whole;

    // A lone number keeps its brackets inside the link; a group keeps them outside its links.
    const body = /^\d+$/.test(inner)
      ? `[${whole.slice(bang.length)}](${CITE_HREF_PREFIX}${Number(inner)})`
      : `\\[${linked}\\]`;
    return `${bang && !escaped ? "\\" : ""}${bang}${body}`;
  });
}

/** A paragraph's worth of lines: everything but its inline code spans goes through `linkText`. */
function linkBlock(block: string, count: number, cited: Set<number>): string {
  let out = "";
  let last = 0;
  for (const span of block.matchAll(CODE_SPAN)) {
    out += linkText(block.slice(last, span.index), count, cited) + span[0];
    last = span.index + span[0].length;
  }
  return out + linkText(block.slice(last), count, cited);
}

/**
 * Read a reply against its `count` sources: the text with every marker that names one of them
 * rewritten to a `#pm-cite-n` link, and the numbers so named, in order. One pass gives both, so the
 * links in an answer and the Sources listed under it can't disagree.
 *
 * Code (fenced, indented or inline) is never touched, and a number outside 1..`count` stays literal
 * text: the model sometimes cites a source that didn't survive the gate.
 *
 * Pure and total: returns `content` unchanged when there is nothing to link.
 */
export function readCitations(content: string, count: number): { text: string; cited: number[] } {
  const cited = new Set<number>();
  if (count < 1 || !content.includes("[")) return { text: content, cited: [] };

  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push(linkBlock(prose.join("\n"), count, cited));
    prose = [];
  };
  let fence: { mark: string; quoted: boolean } | null = null;
  // What decides whether four spaces mean code: they do after a blank line or the end of a block,
  // outside a list.
  let afterBlank = true;
  let indented = false;
  let inList = false;

  for (const line of content.split("\n")) {
    // A quoted fence ends with its quote, closed or not.
    if (fence?.quoted && !QUOTED.test(line)) fence = null;
    if (fence) {
      out.push(line);
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close && close[0] === fence.mark[0] && close.length >= fence.mark.length) {
        fence = null;
        afterBlank = true;
      }
      continue;
    }
    if (!line.trim()) {
      flush();
      out.push(line);
      afterBlank = true;
      continue;
    }
    indented = !inList && (afterBlank || indented) && /^(?: {4}|\t)/.test(line);
    const endsBlock: boolean = !indented && ENDS_BLOCK.test(line);
    // A rule such as "- - -" looks like a list item and ends one instead.
    if (!endsBlock && LIST_ITEM.test(line)) inList = true;
    else if ((endsBlock || afterBlank) && /^\S/.test(line)) inList = false;
    afterBlank = endsBlock;

    const open = indented ? null : FENCE_OPEN.exec(line);
    if (open || indented) {
      flush();
      out.push(line);
      if (open) fence = { mark: open[2], quoted: open[1].includes(">") };
      continue;
    }
    if (BLOCK_START.test(line)) flush();
    prose.push(line);
  }
  flush();
  return { text: out.join("\n"), cited: [...cited].sort((a, b) => a - b) };
}

/** The answer as Markdown with its citations linked (see `readCitations`). */
export function linkCitations(content: string, count: number): string {
  return readCitations(content, count).text;
}

/** The source number a clicked href points at, or null when it isn't one of ours (or is out of
 *  range — a hand-crafted `#pm-cite-99` in a model answer must not scroll to a source that
 *  doesn't exist). */
export function citationTarget(href: string | null | undefined, count: number): number | null {
  if (!href || !href.startsWith(CITE_HREF_PREFIX)) return null;
  const n = Number(href.slice(CITE_HREF_PREFIX.length));
  return Number.isInteger(n) && n >= 1 && n <= count ? n : null;
}
