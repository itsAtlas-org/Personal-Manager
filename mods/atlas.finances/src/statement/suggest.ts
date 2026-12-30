// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Payments that look like a subscription: the same payee, about the same amount, at an even pace, and still
// going on when the statements end. It is only ever a suggestion.

import { tidyLine } from "../money/line";
import { addDays, addMonths, daysBetween, nextCharge } from "../money/recur";
import { NAME_MOST } from "../money/stored";
import type { Day, Subscription, SubscriptionDraft, Unit } from "../money/types";
import type { Payment } from "./payments";

export interface Found {
  /** Names it from one look to the next, so that an answer is kept. */
  key: string;
  draft: SubscriptionDraft;
  times: number;
  last: Day;
}

/** Words that say how something was paid, not who was. */
const NOISE = new Set(
  (
    "A ACH AND AT AUTOPAY BACS BILL BY CARD CO COM CONTACTLESS CREDIT CT DD DEBIT DIRECT EFT FASTER FOR FROM " +
    "GMBH HTTPS INC INTERNET INTL LASTSCHRIFT LIMITED LLC LTD MANDATE MASTERCARD NET NO NUMBER OF ON ONLINE " +
    "ORDER PAID PAYMENT PAYMENTS PLC POS PURCHASE RECURRING REF REFERENCE SEPA STANDING THE TO TRANSACTION " +
    "TRANSFER VIA VISA WWW"
  ).split(" "),
);

/** The payee's words: without numbers, codes and the words around them. */
function payee(text: string): string[] {
  const words = text.split(/[^\p{L}\p{N}&'+]+/u).filter((w) => w !== "" && !/\d/.test(w));
  const kept = words.filter((w) => !NOISE.has(w.toUpperCase()));
  return (kept.length > 0 ? kept : words).slice(0, 4);
}

const title = (words: readonly string[]): string => {
  const line = words.join(" ");
  if (line !== line.toUpperCase()) return line;
  return words.map((w) => w[0] + w.slice(1).toLowerCase()).join(" ");
};

interface Pace {
  every: number;
  unit: Unit;
  /** The fewest and most days between two charges: weekends and short months move them. */
  least: number;
  most: number;
  /** How many payments make it more than chance. */
  need: number;
}

const PACES: readonly Pace[] = [
  { every: 1, unit: "week", least: 6, most: 8, need: 4 },
  { every: 2, unit: "week", least: 13, most: 15, need: 4 },
  { every: 4, unit: "week", least: 28, most: 28, need: 4 },
  { every: 1, unit: "month", least: 26, most: 35, need: 3 },
  { every: 2, unit: "month", least: 57, most: 65, need: 3 },
  { every: 3, unit: "month", least: 86, most: 96, need: 3 },
  { every: 6, unit: "month", least: 177, most: 188, need: 3 },
  { every: 1, unit: "year", least: 358, most: 372, need: 2 },
];

/** The newest payments in `run` (the newest first) that keep one pace. */
function paceOf(run: readonly Payment[]): { pace: Pace; count: number } | null {
  let best: { pace: Pace; count: number } | null = null;
  for (const pace of PACES) {
    let count = 1;
    while (count < run.length) {
      const gap = daysBetween(run[count].day, run[count - 1].day);
      if (gap < pace.least || gap > pace.most) break;
      count += 1;
    }
    // The first that fits as many: four weeks is asked before a month, and needs every gap to be 28 days.
    if (count >= pace.need && (best === null || count > best.count)) best = { pace, count };
  }
  return best;
}

/** The day it is counted from. Weekends move a charge, so the day of the month most of them have is its own. */
function anchor(run: readonly Payment[], unit: Unit): Day {
  if (unit === "week") return run[0].day;
  const of = (p: Payment) => p.day.slice(8);
  const count = (d: string) => run.filter((p) => of(p) === d).length;
  // The later one of two that are as common: the 31st is the 30th in a short month.
  const best = run.map(of).sort((a, b) => count(b) - count(a) || (a < b ? 1 : -1))[0];
  return run.find((p) => of(p) === best)?.day ?? run[0].day;
}

/** Payments of one payee, parted where the amount jumps: two subscriptions can have the same payee. */
function byAmount(payments: readonly Payment[]): Payment[][] {
  const sizes = [...payments].sort((a, b) => b.amount - a.amount);
  const groups: Payment[][] = [];
  for (const p of sizes) {
    const group = groups[groups.length - 1];
    const before = group?.[group.length - 1];
    if (before && -p.amount <= -before.amount * 1.15) group.push(p);
    else groups.push([p]);
  }
  return groups.map((g) => g.sort((a, b) => (a.day < b.day ? 1 : -1)));
}

const wordsOf = (name: string): string[] => payee(name).map((w) => w.toUpperCase());

const sameName = (sub: Subscription, { draft }: Found): boolean => {
  const [mine, theirs] = [wordsOf(sub.name), wordsOf(draft.name)];
  const [few, many] = mine.length <= theirs.length ? [mine, theirs] : [theirs, mine];
  return few.length > 0 && few.every((w) => many.includes(w));
};

const sameCost = (sub: Subscription, { draft }: Found): boolean =>
  sub.amount === draft.amount && sub.currency === draft.currency;

function samePace(sub: Subscription, { draft, last }: Found): boolean {
  if (sub.unit !== draft.unit || sub.every !== draft.every) return false;
  // Whichever of the two begins later has to be one of the other's charges, give or take a weekend.
  const [first, then] = sub.from <= last ? [sub, last] : [draft, sub.from];
  return daysBetween(then, nextCharge(first, addDays(then, -3))) <= 3;
}

/** The ones that no subscription is already: by its name, or by what it costs and when. Each subscription
 *  stands for one of them, so a second one from the same payee is still suggested. */
function notHere(found: readonly Found[], subscriptions: readonly Subscription[]): Found[] {
  let left = [...found];
  let subs = [...subscriptions];
  const ways: ((sub: Subscription, one: Found) => boolean)[] = [
    (sub, one) => sameName(sub, one) && sameCost(sub, one),
    (sub, one) => sameCost(sub, one) && samePace(sub, one),
    sameName,
  ];
  for (const same of ways) {
    left = left.filter((one) => {
      const sub = subs.find((s) => same(s, one));
      if (sub) subs = subs.filter((s) => s !== sub);
      return !sub;
    });
  }
  return left;
}

/** Whether an even pace is only chance: a shop somebody goes to all the time, where some sums are alike. A
 *  subscription costs the same, or has the payee nearly to itself. */
function isChance(run: readonly Payment[], all: readonly Payment[]): boolean {
  if (new Set(run.map((p) => p.amount)).size <= 2) return false;
  const [to, from] = [run[0].day, run[run.length - 1].day];
  return all.filter((p) => p.day >= from && p.day <= to).length > run.length * 1.5;
}

/** What to suggest, the dearest first. `answered` are the ones the person said yes or no to. */
export function suggest(
  payments: readonly Payment[],
  subscriptions: readonly Subscription[],
  answered: readonly string[],
): Found[] {
  /** The last day each account's statements reach. */
  const ends = new Map<string, Day>();
  const payees = new Map<string, Payment[]>();
  for (const p of payments) {
    if (p.day > (ends.get(p.account) ?? "")) ends.set(p.account, p.day);
    const words = payee(p.text);
    if (p.amount >= 0 || words.length === 0) continue;
    const key = [p.account, p.currency, words.join(" ").toUpperCase()].join("\u001f");
    const all = payees.get(key);
    if (all) all.push(p);
    else payees.set(key, [p]);
  }
  const found: Found[] = [];
  for (const all of payees.values()) {
    for (const run of byAmount(all)) {
      const paced = paceOf(run);
      if (!paced || isChance(run.slice(0, paced.count), all)) continue;
      const { every, unit } = paced.pace;
      const [last] = run;
      const due =
        unit === "week"
          ? addDays(last.day, 7 * every)
          : addMonths(last.day, every * (unit === "year" ? 12 : 1));
      // It should have been paid again by now, so it has stopped.
      if (addDays(due, 7) < (ends.get(last.account) ?? "")) continue;
      const words = payee(last.text);
      const named = [words.join(" ").toUpperCase(), last.currency, `${every}${unit}`].join(" ");
      const before = found.filter((f) => f.key.startsWith(`${named} `)).length;
      found.push({
        key: `${named} ${before + 1}`,
        draft: {
          name: tidyLine(title(words), NAME_MOST),
          amount: -last.amount,
          currency: last.currency,
          every,
          unit,
          from: anchor(run.slice(0, paced.count), unit),
          cancelDays: null,
          note: "",
        },
        times: paced.count,
        last: last.day,
      });
    }
  }
  const said = new Set(answered);
  return notHere(found, subscriptions)
    .filter((one) => !said.has(one.key))
    .sort((a, b) => b.draft.amount - a.draft.amount);
}
