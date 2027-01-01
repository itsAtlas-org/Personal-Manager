// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Answers to choose from. The wrong ones are what the person wrote for other things, nearest first: the same set, then
// the others, and there the ones as long as the right one, because a short answer among long ones gives itself away.
// Days have others near them. No AI is asked, and nothing is made up but a day.
//
// The same question at the same point of its rhythm has the same choice, however often the page draws it, and another
// one the next time it comes.

import { partialDay } from "../../../../src/kit/peoplePick";
import { answerOf, askOf, cardKey, type Card } from "./cards";
import { birthdayOf } from "./dates";
import { gapAnswer, gapNumbers } from "./gaps";
import type { Deck, Item } from "./types";

/** With the right one. */
export const OPTIONS_MOST = 4;
/** One right and one wrong is a coin to toss. */
const WRONG_LEAST = 2;
/** A longer answer isn't read four times over. */
const LONGEST = 300;
/** From so many of the nearest the wrong ones are taken, so that they aren't the same each time. */
const NEAREST = 10;

/** A number from 0 up to 1, and another with each call: always the same row of them for the same text (mulberry32). */
function rowOf(text: string): () => number {
  let seed = 0;
  for (const letter of text) seed = (Math.imul(seed, 31) + (letter.codePointAt(0) ?? 0)) | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function mixed<T>(all: readonly T[], next: () => number): T[] {
  const left = [...all];
  for (let at = left.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [left[at], left[other]] = [left[other], left[at]];
  }
  return left;
}

const sameWords = (text: string): string => text.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/** What another point would put among the answers of a question of that kind, or null for one of another sort. */
function pointFor({ item, kind }: Card, other: Item): string | null {
  if (item.kind !== "point" || other.kind !== "point") return null;
  if (kind === "front") return other.back === "" ? null : other.front;
  // A point of a talk is asked by its place, among points; an answer stands among answers.
  if (item.back === "") return other.back === "" ? other.front : null;
  return other.back === "" ? null : other.back;
}

/** What this item would put among the answers. */
function offered(card: Card, other: Item): readonly string[] {
  const { item, kind } = card;
  if (item.kind === "person" && kind === "name") return other.kind === "person" ? [other.name] : [];
  if (item.kind === "gap" && other.kind === "gap") {
    return gapNumbers(other.text).map((n) => gapAnswer(other.text, n));
  }
  if (item.kind === "hidden" && other.kind === "hidden")
    return other.boxes.map(({ label }) => label);
  const point = pointFor(card, other);
  return point === null ? [] : [point];
}

/** The point before it stands in the question itself. */
const isAskedFrom = ({ deck, item }: Card, other: Item): boolean =>
  item.kind === "point" &&
  item.back === "" &&
  deck.items[deck.items.findIndex(({ id }) => id === item.id) - 1]?.id === other.id;

/** What its own set has, and what the others have, each with the nearest first. */
function othersFor(card: Card, decks: readonly Deck[]): [string[], string[]] {
  const length = answerOf(card)[0]?.said.length ?? 0;
  const from = (items: readonly Item[]): string[] =>
    items
      .filter((other) => other.id !== card.item.id && !isAskedFrom(card, other))
      .flatMap((other) => offered(card, other))
      .filter((text) => text !== "")
      .sort((a, b) => Math.abs(a.length - length) - Math.abs(b.length - length));
  const elsewhere = decks.filter(({ id }) => id !== card.deck.id);
  // The places in a talk are this talk's alone.
  const isPlace = card.item.kind === "point" && card.item.back === "";
  // The other parts of the same picture are nearer than anything.
  const beside = card.item.kind === "hidden" ? card.item.boxes.map(({ label }) => label) : [];
  const own = [...beside.filter((text) => text !== ""), ...from(card.deck.items)];
  return [own, isPlace ? [] : from(elsewhere.flatMap(({ items }) => items))];
}

/** So many days, months or years beside it, by how much of the day is known. */
const DAYS = [-75, -40, -26, -12, -5, 4, 11, 24, 43, 80];
const STEPS = [-4, -3, -2, -1, 1, 2, 3, 4];
const two = (n: number): string => String(n).padStart(2, "0");

/** Other days near this one, as much of each known as of this one. */
export function daysNear(on: string): string[] {
  const [, year, month, day] = /^(\d{4}|-)(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(on) ?? [];
  if (year === undefined) return [];
  // A leap year, so that 29 February stays itself.
  const inYear = year === "-" ? 2000 : Number(year);
  if (month === undefined) return STEPS.map((step) => String(inYear + step));
  if (day === undefined) {
    return STEPS.map((step) => new Date(inYear, Number(month) - 1 + step, 1)).map(
      (at) => `${at.getFullYear()}-${two(at.getMonth() + 1)}`,
    );
  }
  return DAYS.map((days) => new Date(inYear, Number(month) - 1, Number(day) + days)).map(
    (at) =>
      `${year === "-" ? "-" : at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
  );
}

const dayAsked = ({ item, kind }: Card): string | null =>
  item.kind === "date" ? item.on : kind === "birthday" ? birthdayOf(item) : null;

/** The answers to choose from, the right one among them; null when there aren't enough others, or when what is asked is
 *  everything there is to know of somebody. */
export function optionsFor(card: Card, decks: readonly Deck[]): string[] | null {
  if (card.kind === "who" || card.kind === "steps") return null;
  const right = answerOf(card)[0]?.said ?? "";
  if (right === "" || right.length > LONGEST) return null;
  const on = dayAsked(card);
  const [own, elsewhere] =
    on === null ? othersFor(card, decks) : [daysNear(on).map(partialDay), []];
  const seen = new Set([sameWords(right)]);
  const once = (text: string): boolean => {
    const words = sameWords(text);
    return !seen.has(words) && seen.add(words).size > 0;
  };
  const near = own.filter(once);
  const far = elsewhere.filter(once);
  if (near.length + far.length < WRONG_LEAST) return null;
  const next = rowOf(`${cardKey(card)} ${askOf(card)?.trace?.last ?? 0}`);
  const some = (from: readonly string[]) => mixed(from.slice(0, NEAREST), next);
  const few = [...some(near), ...some(far)].slice(0, OPTIONS_MOST - 1);
  return mixed([right, ...few], next);
}
