// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Made-up things to remember, for the tests. Ships nowhere.

import type { PickedFact } from "../../../../src/kit/peoplePick";
import { withAsks } from "./cards";
import type { DateItem, Deck, Item, Person, Point } from "./types";

/** A Tuesday, ten in the morning, on this computer's clock. */
export const NOW = new Date(2027, 2, 2, 10).getTime();
export const HOUR = 3_600_000;
export const at = (day: number, hour = 7, month = 3): number =>
  new Date(2027, month - 1, day, hour).getTime();

export const fact = (kind: PickedFact["kind"], value: string, more: Partial<PickedFact> = {}) => ({
  kind,
  label: "",
  value,
  title: null,
  on: null,
  ...more,
});

const base = (id: string) => ({ id, by: "person" as const, stopped: false, asks: {} });

export const person = (id: string, more: Partial<Person> = {}): Item =>
  withAsks(
    {
      kind: "person",
      ...base(id),
      key: `key-${id}`,
      name: "Ada Quist",
      facts: [fact("work", "Fennel Bikes", { title: "Product lead" })],
      note: "",
      seen: null,
      ...more,
    },
    NOW,
  );
export const point = (id: string, front: string, back = "", more: Partial<Point> = {}): Item =>
  withAsks({ kind: "point", ...base(id), front, back, ...more }, NOW);
export const date = (id: string, what: string, on: string, more: Partial<DateItem> = {}): Item =>
  withAsks(
    { kind: "date", ...base(id), what, on, yearly: false, link: null, seen: null, ...more },
    NOW,
  );
export const deck = (id: string, items: Item[] = [], more: Partial<Deck> = {}): Deck => ({
  id,
  title: `Set ${id}`,
  when: null,
  link: null,
  keep: false,
  items,
  ...more,
});
