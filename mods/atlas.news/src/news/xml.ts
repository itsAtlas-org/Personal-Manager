// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A small reader for the two kinds of XML a news feed is (RSS and Atom). The policy bans the browser's
// own parser in a mod, and that parser refuses a whole feed for one stray character; this one reads
// what it can. It goes over the text once, from start to end, and never back, so a hostile feed costs
// no more than its length. A DOCTYPE is stepped over and nothing it declares is used, so an entity
// can't grow into anything or point anywhere.

import { decodeEntities, tagEnd, XML_NAMES } from "./text";

/** One element of an entry: the text in it (trimmed, with any markup in it taken out and a space left
 *  where each tag was) and its attributes. */
export interface XmlField {
  text: string;
  attrs: Readonly<Record<string, string>>;
}

export interface FeedEntry {
  /** The entry's direct children by their name as written ("dc:creator"), in the feed's order. An
   *  author's own children are here too, as "author/name": Atom's author is a record, not a text. */
  fields: ReadonlyMap<string, readonly XmlField[]>;
}

/** The most one text or attribute keeps. Some feeds carry whole articles, and the page shows a line. */
const FIELD_MOST = 64 * 1024;

/** Elements nested deeper than this are not followed (their text is still read). */
const DEPTH_MOST = 64;

/** What a name can start with. A "<" before anything else is a stray one, and is text. */
const NAME_START = /[\p{L}_:]/u;

/** A field whose end hasn't been reached. */
interface OpenField {
  name: string;
  /** Its place in the list of open elements. */
  depth: number;
  attrs: Record<string, string>;
  parts: string[];
  room: number;
}

/** The attributes in the inside of a tag, from `from` on. */
function readAttributes(tag: string, from: number): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = from;
  for (;;) {
    const equals = tag.indexOf("=", i);
    if (equals < 0) return attrs;
    let open = equals + 1;
    while (/\s/.test(tag.charAt(open))) open++;
    const quote = tag.charAt(open);
    const close = quote === '"' || quote === "'" ? tag.indexOf(quote, open + 1) : -1;
    if (close < 0) return attrs;
    const value = tag.slice(open + 1, Math.min(close, open + 1 + FIELD_MOST));
    attrs[tag.slice(i, equals).trim()] = decodeEntities(value, XML_NAMES);
    i = close + 1;
  }
}

/** Just past a DOCTYPE that starts at `from`, or -1 when the text stops first. A ">" in quotes, in a
 *  comment or between its square brackets does not end it. */
function doctypeEnd(xml: string, from: number): number {
  let inside = false;
  let i = from + 2;
  while (i < xml.length) {
    const c = xml[i];
    if (c === ">" && !inside) return i + 1;
    if (c === "[") inside = true;
    if (c === "]") inside = false;
    let last = i;
    if (c === '"' || c === "'") last = xml.indexOf(c, i + 1);
    else if (xml.startsWith("<!--", i)) last = xml.indexOf("-->", i + 4);
    if (last < 0) return -1;
    i = last + 1;
  }
  return -1;
}

const KINDS: ReadonlyMap<string, { format: "rss" | "atom"; entry: string }> = new Map([
  ["rss", { format: "rss", entry: "item" }],
  ["rdf:RDF", { format: "rss", entry: "item" }],
  ["feed", { format: "atom", entry: "entry" }],
]);

/** The first `most` entries of a feed, or null when the text is not one. A feed that breaks off gives
 *  the entries that were whole. */
export function readEntries(
  xml: string,
  most: number,
): { format: "rss" | "atom"; entries: FeedEntry[] } | null {
  let kind: { format: "rss" | "atom"; entry: string } | undefined;
  const entries: FeedEntry[] = [];
  /** The names of the elements we are in, the root first. */
  const open: string[] = [];
  let fields: Map<string, XmlField[]> | null = null;
  let entryDepth = 0;
  /** The fields we are in: none, one, or an author and one of its children. */
  const reading: OpenField[] = [];

  const read = (text: string): void => {
    for (const field of reading) {
      if (field.room <= 0) continue;
      field.parts.push(text.slice(0, field.room));
      field.room -= text.length;
    }
  };

  const start = (tag: string): void => {
    const space = tag.search(/[\s/]/);
    const name = space < 0 ? tag : tag.slice(0, space);
    const closed = tag.endsWith("/");
    read(" ");
    if (open.length >= DEPTH_MOST) return;
    const depth = open.length;
    open.push(name);
    if (fields) {
      const author = depth === entryDepth + 2 && open[depth - 1] === "author";
      if (author || depth === entryDepth + 1) {
        const attrs = space < 0 ? {} : readAttributes(tag, space);
        const path = author ? `author/${name}` : name;
        reading.push({ name: path, depth, attrs, parts: [], room: FIELD_MOST });
      }
    } else if (name === kind?.entry) {
      fields = new Map();
      entryDepth = depth;
    }
    if (closed) end(name);
  };

  // Closing an element closes what was left open inside it. A closing tag nothing opened is ignored.
  const end = (name: string): void => {
    read(" ");
    const depth = open.lastIndexOf(name);
    if (depth < 0) return;
    open.length = depth;
    while (fields && reading.length > 0 && reading[reading.length - 1].depth >= depth) {
      const field = reading.pop();
      if (!field) break;
      const same = fields.get(field.name) ?? [];
      same.push({ text: field.parts.join("").trim(), attrs: field.attrs });
      fields.set(field.name, same);
    }
    if (fields && depth <= entryDepth) {
      entries.push({ fields });
      fields = null;
    }
  };

  let i = 0;
  while (entries.length < most) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    // Words before the root element: an error message, or some other kind of file.
    if (!kind && xml.slice(i, lt).trim() !== "") return null;
    if (reading.length > 0) {
      read(decodeEntities(xml.slice(i, Math.min(lt, i + FIELD_MOST)), XML_NAMES));
    }
    const after = xml.charAt(lt + 1);
    let next: number;
    if (NAME_START.test(after)) {
      const close = tagEnd(xml, lt + 1);
      if (close < 0) break;
      const tag = xml.slice(lt + 1, close);
      if (!kind) {
        kind = KINDS.get(tag.split(/[\s/]/, 1)[0]);
        if (!kind) return null;
      }
      start(tag);
      next = close + 1;
    } else if (after === "/") {
      const close = xml.indexOf(">", lt + 2);
      if (close < 0) break;
      end(xml.slice(lt + 2, close).trim());
      next = close + 1;
    } else if (after === "?") {
      next = xml.indexOf("?>", lt + 2) + 2;
      if (next < 2) break;
    } else if (xml.startsWith("!--", lt + 1)) {
      next = xml.indexOf("-->", lt + 4) + 3;
      if (next < 3) break;
    } else if (xml.startsWith("![CDATA[", lt + 1)) {
      const close = xml.indexOf("]]>", lt + 9);
      if (close < 0) break;
      read(xml.slice(lt + 9, close));
      next = close + 3;
    } else if (after === "!") {
      next = doctypeEnd(xml, lt);
      if (next < 0) break;
    } else {
      if (!kind) return null;
      read("<");
      next = lt + 1;
    }
    i = next;
  }
  return kind ? { format: kind.format, entries } : null;
}
