// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Relation to you" (#1308): what someone is to the user. It is stored as `to_you` details whose
// value is one of the words below, in small letters, or the user's own word. No IPC, no React.

import { foldName } from "./people";
import { say } from "../kit/lib/words";

/** The words PM offers, in the groups the picker draws. */
export const RELATION_GROUPS: readonly { title: string; values: readonly string[] }[] = [
  { title: say("Partner"), values: ["partner"] },
  {
    title: say("Family"),
    values: [
      "mum",
      "dad",
      "parent",
      "brother",
      "sister",
      "sibling",
      "son",
      "daughter",
      "child",
      "grandma",
      "grandad",
      "grandparent",
      "aunt",
      "uncle",
      "cousin",
      "niece",
      "nephew",
      "in-law",
      "extended family",
    ],
  },
  { title: say("Friends"), values: ["friend", "close friend"] },
  { title: say("Around you"), values: ["flatmate", "classmate", "colleague", "neighbour"] },
];

/** The groups the side panel filters as one. */
const WHOLE_GROUPS = RELATION_GROUPS.filter(
  (g) => g.values.includes("mum") || g.values.includes("friend"),
);

const OFFERED = new Set(RELATION_GROUPS.flatMap((g) => g.values));

export const isOffered = (value: string) => OFFERED.has(value);

/** How PM's own words read; what is stored stays in English. */
const SHOWN: Record<string, string> = {
  partner: say("Partner"),
  mum: say("Mum"),
  dad: say("Dad"),
  parent: say("Parent"),
  brother: say("Brother"),
  sister: say("Sister"),
  sibling: say("Sibling"),
  son: say("Son"),
  daughter: say("Daughter"),
  child: say("Child"),
  grandma: say("Grandma"),
  grandad: say("Grandad"),
  grandparent: say("Grandparent"),
  aunt: say("Aunt"),
  uncle: say("Uncle"),
  cousin: say("Cousin"),
  niece: say("Niece"),
  nephew: say("Nephew"),
  "in-law": say("In-law"),
  "extended family": say("Extended family"),
  friend: say("Friend"),
  "close friend": say("Close friend"),
  flatmate: say("Flatmate"),
  classmate: say("Classmate"),
  colleague: say("Colleague"),
  neighbour: say("Neighbour"),
};

/** How a stored value reads: "close friend" is "Close friend", an own word is as typed. */
export const relationWord = (value: string) => SHOWN[value] ?? value;

/** "Friend · Colleague"; empty with none. */
export const relationWords = (values: readonly string[]) => values.map(relationWord).join(" · ");

/** What to store for a word the user typed: PM's own when it is one of them, however typed. */
export function relationValue(typed: string): string {
  const word = typed.trim().replace(/\s+/g, " ");
  const plain = foldName(word);
  if (isOffered(plain)) return plain;
  return Object.keys(SHOWN).find((value) => foldName(SHOWN[value]) === plain) ?? word;
}

export const sameRelation = (a: string, b: string) => foldName(a) === foldName(b);

/** Which values everyone given has, and which only some have, by folded word. */
export function relationCoverage(targets: readonly (readonly string[])[]) {
  const counts = new Map<string, number>();
  for (const values of targets) {
    for (const v of new Set(values.map(foldName))) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const all = new Set<string>();
  const some = new Set<string>();
  for (const [v, n] of counts) (n === targets.length ? all : some).add(v);
  return { all, some };
}

/** The words of `lists` that PM doesn't offer, each once, in the alphabet's order. */
export function ownWords(lists: readonly (readonly string[])[]): string[] {
  const found = new Map<string, string>();
  for (const value of lists.flat()) {
    if (!isOffered(value) && !found.has(foldName(value))) found.set(foldName(value), value);
  }
  return [...found.values()].sort((a, b) => a.localeCompare(b, "en-GB"));
}

export interface RelationFilter {
  name: string;
  /** What the list is filtered by: anyone with any of these. */
  values: string[];
  count: number;
  /** A single word under its group ("Mum" under "Family"). */
  inGroup: boolean;
}

/** The side panel's filters from each person's relations: Family and Friends with the words in use
 *  under them, then every other word in use, then own words. Only what somebody has. */
export function relationFilters(lists: readonly (readonly string[])[]): RelationFilter[] {
  const people = lists.map((values) => new Set(values.map(foldName)));
  const entry = (name: string, values: readonly string[], inGroup = false): RelationFilter => ({
    name,
    values: [...values],
    count: people.filter((has) => values.some((v) => has.has(foldName(v)))).length,
    inGroup,
  });
  const word = (value: string, inGroup = false) => entry(relationWord(value), [value], inGroup);
  const grouped = WHOLE_GROUPS.flatMap((g) => [
    entry(g.title, g.values),
    ...g.values.map((v) => word(v, true)),
  ]);
  const rest = RELATION_GROUPS.filter((g) => !WHOLE_GROUPS.includes(g))
    .flatMap((g) => g.values)
    .concat(ownWords(lists))
    .map((v) => word(v));
  return [...grouped, ...rest].filter((f) => f.count > 0);
}

/** What the list is headed when it shows these values. */
export function relationFilterName(values: readonly string[]): string {
  const group = WHOLE_GROUPS.find(
    (g) => g.values.length === values.length && g.values.every((v, i) => v === values[i]),
  );
  return group ? group.title : relationWords(values);
}
