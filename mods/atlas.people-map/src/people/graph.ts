// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who is on the map and what joins them, from what PM says of people. Pure: no DOM and no calls.
//
// A relation is written on one person's record and says what the other is to them: "Sister, Bea" on Ada's
// record makes Bea the sister. Both may have one written, so a line is a pair of people with what each
// record says, and not a relation.

import type { RelatedPerson } from "../../../../src/kit/relationData";
import { toYouWord, typedWord } from "./words";

/** The person themselves, when PM doesn't know which contact they are. */
export const YOU = "you";

export interface Dot {
  id: string;
  /** Empty for [`YOU`] with no record. */
  name: string;
  /** `name`: only typed on somebody's record, so PM knows nothing else of them. */
  kind: "you" | "person" | "name";
  labels: readonly string[];
  /** How many others they are joined to. */
  ties: number;
}

/** What one record says: `of` is the one the word describes, `by` whose record it is written on. */
export interface Word {
  of: string;
  by: string;
  /** Ready to be shown; empty when the record only names somebody. */
  word: string;
}

export interface Line {
  id: string;
  a: string;
  b: string;
  words: readonly Word[];
  /** Between somebody and the person themselves. */
  you: boolean;
}

export interface Graph {
  dots: readonly Dot[];
  lines: readonly Line[];
  byId: ReadonlyMap<string, Dot>;
  /** Everybody joined to somebody, by id. */
  near: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface Shown {
  /** The person themselves, and what others are to them. */
  you: boolean;
  /** Names that are typed on a record and linked to no contact. */
  names: boolean;
}

const pairOf = (a: string, b: string): string => (a < b ? `${a} ${b}` : `${b} ${a}`);

export function buildGraph(people: readonly RelatedPerson[], shown: Shown): Graph {
  const known = new Map(people.map((p) => [p.person, p]));
  const you = people.find((p) => p.me)?.person ?? YOU;
  const typed: { id: string; name: string }[] = [];
  const lines = new Map<string, Line & { words: Word[] }>();
  const join = (by: string, of: string, word: string) => {
    // Somebody related to themselves is a slip of the pen.
    if (by === of) return;
    const id = pairOf(by, of);
    let line = lines.get(id);
    if (!line) {
      line = { id, a: by, b: of, words: [], you: by === you || of === you };
      lines.set(id, line);
    }
    if (!line.words.some((w) => w.of === of && w.word === word)) line.words.push({ of, by, word });
  };

  for (const { person, me, toYou, relations } of people) {
    if (!shown.you && person === you) continue;
    if (shown.you && !me) for (const word of toYou) join(you, person, toYouWord(word));
    relations.forEach((relation, n) => {
      if (relation.person !== null) {
        const there = known.has(relation.person) && (shown.you || relation.person !== you);
        if (there) join(person, relation.person, typedWord(relation.word));
      } else if (shown.names && relation.name.trim() !== "") {
        // Two records with the same name typed can mean two people, so each is a dot of its own.
        const id = `${person}:${n}`;
        typed.push({ id, name: relation.name.trim() });
        join(person, id, typedWord(relation.word));
      }
    });
  }

  const near = new Map<string, Set<string>>();
  const nearOf = (id: string) => {
    const has = near.get(id) ?? new Set<string>();
    near.set(id, has);
    return has;
  };
  for (const { a, b } of lines.values()) {
    nearOf(a).add(b);
    nearOf(b).add(a);
  }
  // Whoever has no line now has nothing to say on a map of lines.
  const ties = (id: string) => near.get(id)?.size ?? 0;
  const dots: Dot[] = [];
  if (you === YOU && ties(YOU) > 0) {
    dots.push({ id: YOU, name: "", kind: "you", labels: [], ties: ties(YOU) });
  }
  for (const { person, name, me, labels } of people) {
    if (ties(person) === 0) continue;
    dots.push({ id: person, name, kind: me ? "you" : "person", labels, ties: ties(person) });
  }
  for (const { id, name } of typed) {
    dots.push({ id, name, kind: "name", labels: [], ties: ties(id) });
  }
  return { dots, lines: [...lines.values()], byId: new Map(dots.map((d) => [d.id, d])), near };
}

// --- labels ---------------------------------------------------------------------------------------

export interface LabelCount {
  label: string;
  /** How many on the map have it. */
  count: number;
  /** Its place among the colours, for as many labels as there are colours. */
  slot: number | undefined;
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export const compareNames = (a: string, b: string): number => byName.compare(a, b);

/** The labels of everybody PM told of, the ones most people have first. The colours go by all of them, so
 *  turning a switch gives no label another colour. */
export function countLabels(
  people: readonly RelatedPerson[],
  graph: Graph,
  colours: number,
): LabelCount[] {
  const all = new Map<string, number>();
  for (const { labels } of people) {
    for (const label of labels) all.set(label, (all.get(label) ?? 0) + 1);
  }
  const order = [...all].sort(([a, n], [b, m]) => m - n || compareNames(a, b));
  return order
    .map(([label], at) => ({
      label,
      count: graph.dots.filter((d) => d.labels.includes(label)).length,
      slot: at < colours ? at : undefined,
    }))
    .filter(({ count }) => count > 0);
}

/** A label's path with room to read it: "Friends/Choir" is "Friends / Choir". */
export const labelWords = (label: string): string => label.split("/").join(" / ");

// --- what a card and the list say ------------------------------------------------------------------

/** One of somebody's relations as their card has it. */
export interface Tie {
  other: Dot;
  /** What the other is to them, by their own record. */
  words: string[];
  /** Else, what they are to the other, by the other's record. */
  wordsOf: string[];
}

export function tiesOf(id: string, graph: Graph): Tie[] {
  const ties: Tie[] = [];
  for (const { a, b, words } of graph.lines) {
    if (a !== id && b !== id) continue;
    const other = graph.byId.get(a === id ? b : a);
    if (!other) continue;
    const said = (of: string) =>
      words.filter((w) => w.of === of && w.word !== "").map((w) => w.word);
    const own = said(other.id);
    ties.push({ other, words: own, wordsOf: own.length > 0 ? [] : said(id) });
  }
  const rank = (d: Dot) => (d.kind === "you" ? 0 : 1);
  return ties.sort(
    (x, y) => rank(x.other) - rank(y.other) || compareNames(x.other.name, y.other.name),
  );
}

const folded = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** Everybody whose name has every word of `typed` in it, whatever its accents. Null for nothing typed. */
export function findPeople(typed: string, graph: Graph): Set<string> | null {
  const wanted = folded(typed).split(/\s+/).filter(Boolean);
  if (wanted.length === 0) return null;
  return new Set(
    graph.dots
      .filter(({ name }) => {
        const has = folded(name);
        return wanted.every((word) => has.includes(word));
      })
      .map(({ id }) => id),
  );
}
