// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Splitting and joining trips that are written down, with everything they hold.

import { say } from "../../../../src/kit/lib/words";
import { joined, splitAt } from "./cut";
import { withPapers } from "./papers";
import {
  COSTS_MOST,
  DAY_MOST,
  DETAILS_MOST,
  DIARY_MOST,
  diaryLength,
  NAME_MOST,
  NOTE_MOST,
  PAPERS_MOST,
  PARTS_MOST,
  PEOPLE_MOST,
  readBudget,
  TODOS_MOST,
} from "./stored";
import { bareTrip, staysInOrder } from "./trip";
import type { Budget, DiaryDay, Trip } from "./types";

/** The trip up to the place, and a new one from there on. What belongs to no day stays with the first. */
export function splitTrip(trip: Trip, stay: string, newId: () => string): [Trip, Trip] | null {
  const stays = staysInOrder(trip.stays);
  const n = stays.findIndex(({ id }) => id === stay);
  if (n < 1) return null;
  const [one, other] = splitAt({ ...trip, stays }, n);
  const isLater = ({ day }: DiaryDay): boolean => day >= other.from;
  return [
    { ...trip, ...one, diary: trip.diary.filter((d) => !isLater(d)) },
    {
      ...bareTrip(other.from, other.to),
      ...other,
      id: newId(),
      kind: trip.kind,
      people: trip.people,
      diary: trip.diary.filter(isLater),
    },
  ];
}

const TOO_MUCH = say("Together these two hold more than one trip can, so they stay two.");
const TWO_BUDGETS = say(
  "Their budgets are in two currencies. Remove one of the budgets, and then join them.",
);

function budgetOf(a: Budget | null, b: Budget | null): Budget | null | undefined {
  if (a === null || b === null) return a ?? b;
  return a.currency === b.currency ? { ...a, amount: a.amount + b.amount } : undefined;
}

/** Two days of a diary that are the same one are written under each other. */
function diaryOf(a: readonly DiaryDay[], b: readonly DiaryDay[]): DiaryDay[] {
  const days = new Map(a.map(({ day, text }) => [day, text]));
  for (const { day, text } of b) {
    const have = days.get(day);
    days.set(day, have === undefined ? text : `${have}\n\n${text}`);
  }
  return [...days].map(([day, text]) => ({ day, text })).sort((x, y) => (x.day < y.day ? -1 : 1));
}

/** Both as one under the id of the first, or why not, in words. Nothing of either is left out without a word. */
export function joinTrips(one: Trip, other: Trip): Trip | string {
  const [a, b] = one.from <= other.from ? [one, other] : [other, one];
  const names = [...new Set([a.name, b.name].filter((name) => name !== ""))];
  const name = names.join(" + ");
  const isLong = name.length > NAME_MOST;
  const budget = budgetOf(a.budget, b.budget);
  if (budget === undefined) return TWO_BUDGETS;
  if (budget !== null && readBudget(budget) === null) return TOO_MUCH;
  const trip: Trip = {
    ...a,
    ...joined({ ...a, stays: staysInOrder(a.stays) }, { ...b, stays: staysInOrder(b.stays) }),
    name: isLong ? a.name : name,
    kind: a.kind === "" ? b.kind : a.kind,
    people:
      a.people === null || b.people === null
        ? (a.people ?? b.people)
        : Math.max(a.people, b.people),
    note: [...new Set([a.note, isLong ? b.name : "", b.note].filter((note) => note !== ""))].join(
      "\n\n",
    ),
    details: [...a.details, ...b.details],
    papers: withPapers(a.papers, b.papers),
    costs: [...a.costs, ...b.costs],
    budget,
    diary: diaryOf(a.diary, b.diary),
    todos: [...a.todos, ...b.todos],
    cover: a.cover === "" ? b.cover : a.cover,
  };
  const fits =
    trip.stays.length <= PARTS_MOST &&
    trip.journeys.length <= PARTS_MOST &&
    trip.note.length <= NOTE_MOST &&
    trip.details.length <= DETAILS_MOST &&
    trip.papers.length <= PAPERS_MOST &&
    trip.costs.length <= COSTS_MOST &&
    trip.todos.length <= TODOS_MOST &&
    (trip.people ?? 0) <= PEOPLE_MOST &&
    trip.diary.every(({ text }) => text.length <= DAY_MOST) &&
    diaryLength(trip.diary) <= DIARY_MOST;
  return fits ? trip : TOO_MUCH;
}
