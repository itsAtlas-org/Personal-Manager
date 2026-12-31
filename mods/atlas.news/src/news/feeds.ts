// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// From a feed's text to the stories in it. This is where a stranger's text becomes the page's own
// data: every string that leaves here is plain and short, and every address is https on a host the
// catalogue names. A story that can't be made so is dropped by itself, and the rest carry on.

import { clip, htmlToText, plain } from "./text";
import type { FeedStory, Source } from "./types";
import { readEntries, type FeedEntry, type XmlField } from "./xml";
import { say, sayCommas } from "../../../../src/kit/lib/words";

/** Entries looked at in one feed. arXiv lists hundreds, most of them not new papers, so this is far
 *  above any source's `takeMost`; it only stops a feed made of nothing but tiny entries. */
const ENTRIES_MOST = 5000;

// What a story's text is cut to. A stored one is held to the same (news/stored.ts).
export const TITLE_MOST = 500;
export const EXCERPT_MOST = 280;
export const AUTHOR_MOST = 120;
export const URL_MOST = 2048;

/** A time before this is a feed's way of having none (many write 1970). */
const FIRST_TIME = Date.UTC(2000, 0, 1);

/** Every element of an entry that is called `name`. */
const all = (entry: FeedEntry, name: string): readonly XmlField[] => entry.fields.get(name) ?? [];

/** The text of the first of these elements that has any, or "". */
function firstText(entry: FeedEntry, ...names: string[]): string {
  for (const name of names) {
    const field = all(entry, name).find((f) => f.text !== "");
    if (field) return field.text;
  }
  return "";
}

/** The first of these elements that has something to read, as plain text, or "". */
function firstPlain(
  entry: FeedEntry,
  isHtml: (field: XmlField) => boolean,
  ...names: string[]
): string {
  for (const name of names) {
    for (const field of all(entry, name)) {
      const text = plain(isHtml(field) ? htmlToText(field.text) : field.text);
      if (text) return text;
    }
  }
  return "";
}

/** `written` as an address this source may link to, or null. The marks publishers add to count
 *  clicks go: they say where a reader came from, and they would make one story look like two. */
function storyUrl(source: Source, written: string): string | null {
  let url: URL;
  try {
    url = new URL(written);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!source.linkHosts.includes(url.hostname)) return null;
  url.hash = "";
  // Cut out of the query as written: `searchParams` would spell the rest of it another way.
  url.search = url.search
    .slice(1)
    .split("&")
    .filter((part) => !part.toLowerCase().startsWith("utm_"))
    .join("&");
  return url.href.length <= URL_MOST ? url.href : null;
}

/** Where an entry says its story is, as written. */
function linkOf(entry: FeedEntry, atom: boolean): string {
  if (atom) {
    const link = all(entry, "link").find((l) => (l.attrs.rel ?? "alternate") === "alternate");
    return link?.attrs.href ?? "";
  }
  const guid = all(entry, "guid").find((g) => g.attrs.isPermaLink !== "false");
  return firstText(entry, "link") || (guid?.text ?? "");
}

/** The first of these times that can be read, in epoch ms, or null. A feed can't bring news from
 *  later than now. */
function timeOf(entry: FeedEntry, now: number, ...names: string[]): number | null {
  for (const name of names) {
    const at = Date.parse(firstText(entry, name));
    if (at >= FIRST_TIME) return Math.min(at, now);
  }
  return null;
}

/** arXiv's authors: "A (Some University, Town), B, C, D" gives "A and others". The commas inside
 *  brackets are not between authors, and where an author works is left out. */
function paperAuthors(written: string): string {
  let names = "";
  let depth = 0;
  for (const c of written) {
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) names += c;
  }
  const authors = names.split(",").map(plain).filter(Boolean);
  return authors.length > 3 ? say("{x} and others", { x: authors[0] }) : sayCommas(authors);
}

/** Who wrote it, or "". A newsletter only names itself, which its line on the page says already. */
function authorOf(source: Source, entry: FeedEntry, atom: boolean): string {
  if (source.kind === "issue") return "";
  const read = (name: string): string[] =>
    all(entry, name)
      .map((f) => plain(atom || source.plainText ? f.text : htmlToText(f.text)))
      .filter(Boolean);
  let names = read(atom ? "author/name" : "dc:creator");
  // RSS's own `author` is an email address by the format's rules, which is not ours to show.
  if (!atom && names.length === 0) names = read("author").filter((name) => !name.includes("@"));
  const line = sayCommas(names);
  return clip(source.kind === "paper" ? paperAuthors(line) : line, AUTHOR_MOST);
}

/** The text says no more than the title does: it is the title, perhaps cut or with a full stop. */
function repeats(text: string, title: string): boolean {
  const a = text.toLowerCase();
  const b = title.toLowerCase();
  return b.startsWith(a) || (a.startsWith(b) && a.length <= b.length + "...".length);
}

function readStory(source: Source, entry: FeedEntry, atom: boolean, now: number): FeedStory | null {
  // arXiv lists revised and cross-listed papers beside the new ones.
  const announced = firstText(entry, "arxiv:announce_type");
  if (source.kind === "paper" && announced !== "" && announced !== "new") return null;

  const url = storyUrl(source, linkOf(entry, atom));
  if (url === null) return null;
  const isHtml = (field: XmlField) => (atom ? field.attrs.type === "html" : !source.plainText);
  const title = firstPlain(entry, isHtml, "title");
  if (title === "") return null;

  let about = "";
  if (source.kind !== "issue") {
    about = atom
      ? firstPlain(entry, isHtml, "summary", "content")
      : firstPlain(entry, isHtml, "description");
  }
  if (source.kind === "paper") {
    const abstract = about.indexOf("Abstract:");
    if (abstract >= 0) about = about.slice(abstract + say("Abstract:").length).trim();
  }

  const published = atom
    ? timeOf(entry, now, "published")
    : timeOf(entry, now, "pubDate", "dc:date");
  const updated = atom && published === null ? timeOf(entry, now, "updated") : null;
  return {
    id: `${source.id}|${url}`,
    source: source.id,
    title: clip(title, TITLE_MOST),
    url,
    excerpt: repeats(about, title) ? "" : clip(about, EXCERPT_MOST),
    author: authorOf(source, entry, atom),
    at: published ?? updated,
    atKind: updated === null ? "published" : "updated",
  };
}

/** The stories of one reading of a source's feed, in the feed's own order, or null when `body` is
 *  not a feed. */
export function parseFeed(source: Source, body: string, now: number): FeedStory[] | null {
  const feed = readEntries(body, ENTRIES_MOST);
  if (!feed) return null;
  const stories = new Map<string, FeedStory>();
  for (const entry of feed.entries) {
    if (stories.size >= source.takeMost) break;
    const story = readStory(source, entry, feed.format === "atom", now);
    if (story && !stories.has(story.id)) stories.set(story.id, story);
  }
  return [...stories.values()];
}
