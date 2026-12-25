// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Outlets' articles about one thing, shown once. Only the titles are compared, and a wrong merge
// (two events shown as one) is worse than a missed one (the same event twice), so every rule here
// leans towards leaving stories apart.

import { sourceOf } from "./sources";
import { DAY, type Story, type StoryGroup } from "./types";

/** Articles further apart than this are not about the same news. */
const APART_MOST = 3 * DAY;
/** The fewest significant words two titles share. */
const SHARED_LEAST = 3;

/** Words that say nothing about which story a title tells. The last lines are the words of
 *  government press offices: "Prime Minister meets President" from two countries is two meetings.
 *  A plural of one of these is left out too, so only the singular is listed. */
const STOP_WORDS = new Set(
  (
    "a about after all also an and any are as at be been before being but by can could did do does " +
    "down during for from had has have he her here his how i if in into is it its just may might " +
    "more most must my new no not now of off on one or our out over own per say she " +
    "should so some such than that the their them then there these they this those to too under up " +
    "us was we were what when where which while who whom whose why will with would you your " +
    "department government meet meeting minister ministry pm press president prime release secretary " +
    "speech statement visit"
  ).split(" "),
);

/** What a title is matched by. A word holds at least one letter; the numbers stand apart, because
 *  sharing "2026" says little and sharing no number at all says a lot. */
interface Fingerprint {
  words: Set<string>;
  numbers: Set<string>;
}

/** "prices" and "price" are one word. Only plain Latin words have this plural. */
function singular(word: string): string {
  if (word.length < 4 || !/^[a-z0-9]+$/.test(word)) return word;
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:ss|sh|ch|x)es$/.test(word)) return word.slice(0, -2);
  return /[^siu]s$/.test(word) ? word.slice(0, -1) : word;
}

function fingerprint(title: string): Fingerprint {
  const text = title
    .toLowerCase()
    // Latin, Greek and Cyrillic accents only (U+0300 to U+036F): the vowel signs of Hindi and many
    // other scripts are marks too, and a word without them is another word.
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['\u2019]s(?![\p{L}\p{N}])/gu, "")
    .replace(/['\u2019]/g, "")
    // 1,200 and 1200 are one number.
    .replace(/(\p{Nd}),(?=\p{Nd})/gu, "$1");
  const words = new Set<string>();
  const numbers = new Set<string>();
  for (const token of text.match(/\p{Nd}+(?:\.\p{Nd}+)+|[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    for (const n of token.match(/[\p{Nd}.]+/gu) ?? []) numbers.add(n);
    if (token.length === 1 || !/\p{L}/u.test(token)) continue;
    const word = singular(token);
    if (!STOP_WORDS.has(token) && !STOP_WORDS.has(word)) words.add(word);
  }
  return { words, numbers };
}

/** Two titles that both count something must agree on a number: "3 dead" is not "40 dead". */
function numbersAgree(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return true;
  for (const n of a) if (b.has(n)) return true;
  return false;
}

/**
 * The stories as groups, by the lead's time, newest first. Every story is in exactly one group, and a
 * group holds at most one story of a source. For stories of the catalogue's sources only.
 */
export function groupStories(stories: readonly Story[]): StoryGroup[] {
  const groups: StoryGroup[] = [];
  // For each group its lead's fingerprint, and for each word the groups whose lead has it: a story is
  // compared with the leads it shares a word with, not with every other story.
  const leads: Fingerprint[] = [];
  const leadsWith = new Map<string, number[]>();

  // Newest first, so a group's first story is its newest and leads it. The sort is stable: stories of
  // one time keep the order they came in.
  for (const story of [...stories].sort((a, b) => b.time - a.time)) {
    const article = sourceOf(story.source).kind === "story";
    const print = fingerprint(story.title);
    const shared = new Map<number, number>();
    if (article) {
      for (const word of print.words) {
        for (const i of leadsWith.get(word) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
      }
    }

    let best = -1;
    let bestScore = 0;
    for (const [i, count] of shared) {
      if (count < SHARED_LEAST) continue;
      // Jaccard: the shared words over all the words of both titles.
      const score = count / (leads[i].words.size + print.words.size - count);
      // Of two equal matches the newer lead, which has the lower number.
      if (score < 0.5 || score < bestScore || (score === bestScore && i > best)) continue;
      const { lead, others } = groups[i];
      if (lead.time - story.time > APART_MOST) continue;
      if (lead.source === story.source || others.some((o) => o.source === story.source)) continue;
      if (!numbersAgree(leads[i].numbers, print.numbers)) continue;
      best = i;
      bestScore = score;
    }

    if (best >= 0) {
      groups[best].others.push(story);
      continue;
    }
    groups.push({ lead: story, others: [] });
    leads.push(print);
    if (!article) continue;
    for (const word of print.words) {
      const at = leadsWith.get(word);
      if (at) at.push(groups.length - 1);
      else leadsWith.set(word, [groups.length - 1]);
    }
  }
  return groups;
}
