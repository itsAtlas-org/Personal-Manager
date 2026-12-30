// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a model's answer into a briefing's points. The model is whatever the person chose, so the
// answer may come with its reasoning first, in Markdown, numbered, wrapped, or cut off part-way. What
// can be read is kept and the rest is dropped. Two things are never taken from the answer: a link,
// and a point that names no story it was given.
//
// An answer can be 64 KiB of anything, so no expression here has two ways to match the same text.

import { sourceOf } from "./sources";
import { clip, plain } from "./text";
import type { BriefingPoint, BriefingRef } from "./types";

const POINTS_MOST = 12;
const REFS_MOST = 6;
export const POINT_MOST = 600;

/** One citation: [3], [3, 7], [3-5], and what small models make of that: [n=3], [Stories 3 and 7].
 *  An empty one, or one that only says "source", is a citation of nothing. */
const CITATION = String.raw`\[(?:[ \d,;&#^:=\u3001\uff0c\u2010-\u2015-]|and|n|stor(?:y|ies)|sources?)+\]`;
/** Citations side by side, whatever joins them, with a "Source:" and the space before the first. */
const CITATIONS = new RegExp(
  String.raw` ?(?:\b(?:stor(?:y|ies)|sources?): ?)?` +
    `${CITATION}(?:(?: and | & | ?[,;] ?| )?${CITATION})*`,
  "gi",
);
/** The line ends with a citation, as every point was asked to. */
const ENDS_CITED = new RegExp(`${CITATION}[ .)*_]*$`, "i");
/** A story's number, or the first and last of several. */
const NUMBERS = /(\d+)(?: ?[\u2010-\u2015-] ?(\d+))?/g;

/** With a scheme, starting "www.", or a site's name and a path. A bare "GOV.UK" is a name. */
const ADDRESS =
  /(?:[A-Za-z][A-Za-z0-9+.-]{0,15}:\/\/|\b[Ww]{3}\.|(?:[a-z0-9-]{1,63}\.){1,3}[a-z]{2,24}\/)[^\s()[\]<>"]*/g;

const LINE_END = /\r\n|[\n\r\u0085\u2028\u2029]/;
const HEADING = /^#{1,6} /;
const BULLETS = /^(?:[-*+\u2013\u2014] |[\u2022\u2023\u25aa\u25cf\u25e6\u00b7] ?|\d{1,2}[.)] )+/;
/** Only in pairs: the search method A* keeps its star. */
const EMPHASIS = /(^|[^\p{L}\p{N}])([*_])([^*_\s][^*_]*)\2(?![\p{L}\p{N}])/gu;

/** What follows the model's reasoning. Its opening tag can be missing (some models' templates write
 *  it for them). One that is never closed means that the answer itself was never reached. */
function afterReasoning(answer: string): string {
  const parts = answer.split(/<\/think(?:ing)?>/i);
  const rest = parts[parts.length - 1];
  return /<think(?:ing)?>/i.test(rest) ? "" : rest;
}

/** Without the web addresses. One can take the sentence's own full stop with it: that is put back. */
const withoutAddresses = (text: string): string =>
  text.replace(ADDRESS, (address) => /[.,;:!?]$/.exec(address)?.[0] ?? "");

/** One line as plain text, with its citations in ordinary brackets and no web address. */
function readLine(raw: string): string {
  const line = plain(raw)
    .replace(/[\u3010\uff3b]/g, "[")
    .replace(/[\u3011\uff3d]/g, "]");
  return (
    withoutAddresses(line)
      // A link whose address is gone is its words again, or its citation.
      .replace(/(\[[^[\]]*\])\( ?\)/g, (_, words: string) =>
        ENDS_CITED.test(words) ? words : words.slice(1, -1),
      )
      .replace(/\*\*|__|`/g, "")
  );
}

/** The answer's points as they were written, each on one line. */
function pointsIn(answer: string, cutShort: boolean): string[] {
  const points: string[] = [];
  /** The next line may belong to the last point. */
  let open = false;
  /** The last point's last line ends with a citation. */
  let cited = false;
  for (const raw of answer.split(LINE_END)) {
    const line = readLine(raw);
    // A line with no words is a blank one, a rule or a code fence.
    if (!/[\p{L}\p{N}]/u.test(line) || HEADING.test(line) || raw.trim().startsWith("```")) {
      open = false;
      continue;
    }
    const bullet = BULLETS.exec(line)?.[0] ?? "";
    const words = line.slice(bullet.length);
    // A point ends with its citation, so what comes after one is a new point, or a closing remark,
    // unless it is set in under its bullet.
    if (open && !bullet && (!cited || /^(?: {2}|\t)/.test(raw))) {
      points[points.length - 1] += ` ${words}`;
    } else if (!bullet && words.endsWith(":")) {
      // "Here is your briefing:" or "Tech:" is no part of the point under it.
      open = false;
      continue;
    } else {
      points.push(words);
    }
    open = true;
    cited = ENDS_CITED.test(words);
  }
  // Half a sentence can say the opposite of the whole one.
  if (cutShort && !cited) points.pop();
  return points;
}

/** The places in the list of `count` stories that a run of citations names. Numbers outside the list
 *  are nobody's. */
function placesIn(citations: string, count: number): number[] {
  const places: number[] = [];
  for (const [, first, last] of citations.matchAll(NUMBERS)) {
    const end = Math.min(Number(last ?? first), count);
    for (let n = Math.max(Number(first), 1); n <= end; n++) places.push(n - 1);
  }
  return places;
}

/** A point without its citations, and the places of the stories they name, each once. */
function takeCitations(point: string, count: number): { text: string; places: number[] } {
  const places = new Set<number>();
  const without = point.replace(CITATIONS, (citations) => {
    for (const place of placesIn(citations, count)) places.add(place);
    return "";
  });
  const bare = without.replace(EMPHASIS, "$1$3").replace(/\( ?\)|< ?>/g, "");
  // Once more: what was taken out can have stood in the middle of an address.
  const text = plain(withoutAddresses(bare))
    // It can also leave a dash at the end, a space before the full stop, or two of those.
    .replace(/ [\u2010-\u2015-]$/, "")
    .replace(/ (?=[.,;:!?](?: |$))/g, "")
    .replace(/([^.])\.\.(?![.\p{L}\p{N}])/gu, "$1.");
  return { text, places: [...places] };
}

/**
 * The points of a model's answer. `used` is the list the model was given: [1] is its first story. The
 * links a point gets are those stories' own, never anything the model wrote. `cutShort`: the model
 * ran out of room.
 */
export function readBriefing(
  text: string,
  used: readonly BriefingRef[],
  cutShort: boolean,
): BriefingPoint[] {
  const points: BriefingPoint[] = [];
  const said = new Set<string>();
  for (const point of pointsIn(afterReasoning(text), cutShort)) {
    if (points.length === POINTS_MOST) break;
    const { text: words, places } = takeCitations(point, used.length);
    // A line that names no story can't be checked by the reader, so it isn't shown. Nor is a list of
    // sources with nothing said about them.
    if (places.length === 0 || !/\p{L}/u.test(words)) continue;
    // A small model can get stuck and repeat itself.
    if (said.has(words)) continue;
    said.add(words);
    const refs = places.slice(0, REFS_MOST).map((place) => used[place]);
    points.push({
      topic: sourceOf(refs[0].source).topic,
      text: clip(words, POINT_MOST),
      refs: refs.map(({ source, title, url }) => ({ source, title, url })),
    });
  }
  return points;
}
