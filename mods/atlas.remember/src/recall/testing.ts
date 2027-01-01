// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Made-up things to remember, for the tests. Ships nowhere.

import type { PickedFact } from "../../../../src/kit/peoplePick";
import { withAsks } from "./cards";
import { pointOf } from "./store";
import { writeIndex, writeKept, writeLearnt, type Kept } from "./stored";
import type { DateItem, Deck, Gap, Hidden, Item, Person, Point, Steps } from "./types";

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

const base = (id: string) => ({ id, by: "person" as const, stopped: false, added: NOW, asks: {} });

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
  withAsks({ ...base(id), ...pointOf({ front, back }), ...more } as Point, NOW);
export const gap = (id: string, text: string, more: Partial<Gap> = {}): Item =>
  withAsks({ kind: "gap", ...base(id), text, hook: "", picture: null, ...more }, NOW);
export const steps = (
  id: string,
  front: string,
  steps: string[],
  more: Partial<Steps> = {},
): Item => withAsks({ kind: "steps", ...base(id), front, steps, hook: "", ...more }, NOW);
/** A picture with these parts hidden, one beside the other. */
export const hidden = (id: string, labels: string[], more: Partial<Hidden> = {}): Item =>
  withAsks(
    {
      kind: "hidden",
      ...base(id),
      title: "",
      picture: `pic-${id}`,
      boxes: labels.map((label, at) => ({ n: at + 1, x: at / 10, y: 0, w: 0.1, h: 0.1, label })),
      all: false,
      hook: "",
      ...more,
    },
    NOW,
  );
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
  perDay: 20,
  items,
  ...more,
});

/** These sets as PM's storage holds them, in one part. None of them may have people. */
export function storedAs(decks: readonly Deck[]): Record<string, unknown> {
  const items = decks.flatMap(({ id, items }) =>
    items.map((item) => ({ ...item, deck: id }) as Kept),
  );
  return {
    sets: writeIndex({
      parts: 1,
      decks: decks.map(({ items: _, ...rest }) => (void _, rest)),
      old: [],
    }),
    "cards-1": writeKept(items),
    "private-recall-1": writeLearnt(
      items.filter(({ asks }) => Object.values(asks).some((ask) => ask?.trace || ask?.moved)),
    ),
  };
}
