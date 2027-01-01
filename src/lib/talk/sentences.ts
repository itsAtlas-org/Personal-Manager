// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An answer as PM says it aloud: its words without the Markdown, one sentence at a time. The sentences are
// given out while the answer is still being written, so PM begins to speak with the first of them. Days,
// times and numbers stay as they are written; Rust puts them into words (`speech/spoken.rs`).

import { soFar, type ToneAt } from "../focusTalk";
import { TARGET_PREFIX } from "../targets";
import type { Tone } from "../types";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** PM's own links stand behind the name they belong to, which was said by then. */
const OWN_LINK = new RegExp(`[ \\t]*\\[[^\\]]*\\]\\(${escaped(TARGET_PREFIX)}[^)]*\\)`, "g");

/** One line or sentence of Markdown as words alone. Empty when nothing in it can be said. `arrows` stay, where
 *  they aren't the way through a menu. */
export function plain(markdown: string, arrows = false): string {
  let text = soFar(markdown).replace(OWN_LINK, "");
  // A table's line between its head and its rows, and a rule across the page.
  if (/^[\s|:*_-]+$/.test(text)) return "";
  text = text
    .replace(/^\s*(?:#{1,6}\s+|(?:>\s?)+|[-*•+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[ \t]*\[\^?\d{1,3}\]/g, "")
    // Nobody wants to hear an address spelled out.
    .replace(/https?:\/\/(?:www\.)?([^\s/?#)]+)[^\s)]*/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[^\p{L}\p{N}*])\*(?=\S)|(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1")
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)|(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1");
  if (/^\s*\|/.test(text)) {
    const cells = text.split("|").map((cell) => cell.trim());
    text = cells.filter(Boolean).join(", ");
  }
  return text
    .replace(arrows ? /\s*·\s*/g : /\s*(?:→|⇒|·)\s*/g, ", ")
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

/** A point behind these isn't the end of a sentence. English and German; the other two end theirs with a
 *  mark of their own. */
const SHORT = new Set(
  (
    "mr mrs ms dr prof st vs etc approx dept jan feb mar apr jun jul aug sep sept oct nov dec " +
    "z.b d.h u.a z.hd bzw ca usw nr str hr fr inkl ggf evtl max min tel abs bspw sog mio mrd okt dez"
  ).split(" "),
);

/** What may stand between the end of a sentence and the space behind it. */
const CLOSING = "[\"'”’»)\\]*_`]*";
const END = new RegExp(`(?:[。！？।]${CLOSING}|[.!?…]+${CLOSING}(?=\\s))`, "g");

/** Where the first sentence of `text` ends, or -1 while it goes on. */
function endOf(text: string): number {
  const line = text.indexOf("\n");
  const within = line < 0 ? text : text.slice(0, line + 1);
  // The rows of a table are read as a whole.
  if (!/^\s*\|/.test(within)) {
    for (const found of within.matchAll(END)) {
      const before = within.slice(0, found.index);
      if (found[0].startsWith(".") && !found[0].startsWith("..")) {
        const word = /[\p{L}\p{M}.]+$/u.exec(before)?.[0].toLowerCase() ?? "";
        // "J. Smith", "z. B.", "14. Oktober", and the "2." of a list.
        if (word.length === 1 || SHORT.has(word) || /\.\p{L}$/u.test(word)) continue;
        if (/(?:^|[^\d.,:/-])\d{1,2}$/.test(before)) continue;
      }
      if (before.trim()) return found.index + found[0].length;
    }
  }
  return line < 0 ? -1 : line + 1;
}

/** A sentence, and how it is said where that is known. */
export interface Spoken {
  text: string;
  tone: Tone | null;
}

/** Gives out an answer's sentences as it grows. */
export class Sentences {
  private at = 0;
  /** How many of its tones were given out, or came too late for their sentence. */
  private used = 0;
  private tone: Tone | null = null;
  /** Between two lines of ```. Nobody reads a program aloud. */
  private code = false;

  constructor(private readonly arrows = false) {}

  /** The sentences that `written`, the answer so far, has whole since the last time. `ended`: nothing more
   *  comes, so what is left is one too. A sentence is said in the last of the `tones` that stand in front of
   *  it or in it. */
  next(written: string, ended = false, tones: ToneAt[] = []): Spoken[] {
    const out: Spoken[] = [];
    for (;;) {
      const rest = written.slice(this.at);
      let end = endOf(rest);
      if (end < 0) {
        if (!ended || !rest) return out;
        end = rest.length;
      }
      this.at += end;
      const piece = rest.slice(0, end);
      while (this.used < tones.length && tones[this.used].at < this.at) {
        this.tone = tones[this.used].tone;
        this.used += 1;
      }
      if (/^\s*(?:```|~~~)/.test(piece)) this.code = !this.code;
      else if (!this.code) {
        const text = plain(piece, this.arrows);
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        out.push({ text, tone: this.tone });
        this.tone = null;
      }
    }
  }
}

/** The sentences of a text that is whole. */
export const sentencesOf = (text: string, arrows = false): string[] =>
  new Sentences(arrows).next(text, true).map((sentence) => sentence.text);
