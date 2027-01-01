// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading quotes out of what a person typed or pasted, one on each line, with the author after a dash. PM
// refuses a whole list for one line that breaks its rules (`mods/api/limits.rs`), so each is made to keep
// them here, or is given back.

import { say } from "../../../../src/kit/lib/words";

export interface Quote {
  id: string;
  text: string;
  /** "" for nobody named. */
  author: string;
}

/** The longest text and the longest author PM takes, in characters. */
export const TEXT_MOST = 200;
export const AUTHOR_MOST = 80;
/** How many PM takes. */
export const QUOTES_MOST = 500;

/** What a person can't see: controls, and whatever Unicode says is not drawn. The joiner and the
 *  selectors of an emoji stay. */
const HIDDEN =
  /(?!\u200d|[\ufe00-\ufe0f])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\ufff0-\ufffb]/gu;
/** What is left of an emoji without its parts. */
const GLUE = /\u200d|[\ufe00-\ufe0f]/g;
/** Marks stacked on one letter, after the fourth. */
const STACKED = /(\p{M}{4})\p{M}+/gu;

/** One plain line. */
export function tidy(raw: string): string {
  const line = raw.replace(/\s/g, " ").replace(HIDDEN, "").replace(STACKED, "$1").trim();
  return line.replace(GLUE, "") === "" ? "" : line;
}

/** Characters as PM counts them: an emoji's parts are one each, not two. */
export const lengthOf = (text: string): number => [...text].length;

/** Why PM wouldn't take it, or null. */
export function problemOf({ text, author }: Pick<Quote, "text" | "author">): string | null {
  if (text === "") return say("Write the quote first.");
  if (lengthOf(text) > TEXT_MOST)
    return say("A quote can be {textmost} characters long at most.", { textmost: TEXT_MOST });
  if (lengthOf(author) > AUTHOR_MOST) {
    return say("The author can be {authormost} characters long at most.", {
      authormost: AUTHOR_MOST,
    });
  }
  return null;
}

/** A dot or a number in front of a line of a list. */
const BULLET = /^(?:[-*\u2022\u2023\u25e6]|\d{1,3}[.)])\s+/;
/** Any of the long dashes, or a short one with a space on each side. */
const BY = /^(.*\S)(?:\s*[\u2014\u2015]\s*|\s+(?:\u2013|--?)\s+)(\S.*)$/u;
/** A line that is only an author, for the quote above it. */
const ONLY_BY = /^[\u2013\u2014\u2015]\s*(\S.*)$/u;
/** A name and not the end of the sentence: it starts as names do, and doesn't end one. */
const NAME =
  /^[\p{Lu}\p{Lt}\p{Lo}\d"'\u2018\u201c].*[^.!?\u2026,;:]$|^\p{Lu}.*\p{Lu}\p{Ll}{0,2}\.$/u;

/** A line's quote and its author, when one stands after a dash. */
export function split(line: string): Pick<Quote, "text" | "author"> {
  const found = BY.exec(line);
  if (found && lengthOf(found[2]) <= AUTHOR_MOST && NAME.test(found[2])) {
    return { text: found[1], author: found[2] };
  }
  return { text: line, author: "" };
}

export interface Pasted {
  quotes: Pick<Quote, "text" | "author">[];
  /** The lines that are too long, as they were. */
  left: string[];
}

/** The quotes in `raw`. */
export function readPasted(raw: string): Pasted {
  const quotes: Pasted["quotes"] = [];
  const left: string[] = [];
  let above: Pasted["quotes"][number] | undefined;
  for (const each of raw.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const line = tidy(each);
    if (line === "") continue;
    const by = ONLY_BY.exec(line);
    if (by && above?.author === "" && lengthOf(by[1]) <= AUTHOR_MOST) {
      above.author = by[1];
      continue;
    }
    const quote = split(tidy(line.replace(BULLET, "")));
    above = undefined;
    if (problemOf(quote) === null) quotes.push((above = quote));
    else left.push(line);
  }
  return { quotes, left };
}

/** As a line of the box. */
export const lineOf = ({ text, author }: Pick<Quote, "text" | "author">): string =>
  author ? `${text} \u2014 ${author}` : text;

// --- as stored ------------------------------------------------------------------------------------

export const writeQuotes = (quotes: readonly Quote[]) => ({ v: 1, quotes });

/** The kept list, or null when it isn't one this version can read: it is then never written over. A
 *  quote that PM wouldn't take is left out. */
export function readQuotes(raw: unknown): Quote[] | null {
  if (raw === null) return [];
  if (typeof raw !== "object" || !("v" in raw) || raw.v !== 1) return null;
  if (!("quotes" in raw) || !Array.isArray(raw.quotes)) return null;
  const seen = new Set<string>();
  const quotes: Quote[] = [];
  for (const each of raw.quotes as unknown[]) {
    if (typeof each !== "object" || each === null) continue;
    const { id, text, author } = each as Partial<Record<keyof Quote, unknown>>;
    if (typeof id !== "string" || !/^[\w-]{1,40}$/.test(id) || seen.has(id)) continue;
    const quote = {
      id,
      text: typeof text === "string" ? tidy(text) : "",
      author: typeof author === "string" ? tidy(author) : "",
    };
    if (problemOf(quote) !== null || quotes.length >= QUOTES_MOST) continue;
    seen.add(id);
    quotes.push(quote);
  }
  return quotes;
}
