// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Invented people for the tests. Ships nowhere: only tests import it.

import type { RelatedPerson, Relation } from "../../../../src/kit/relationData";

export const to = (word: string, person: string): Relation => ({ word, person, name: null });
export const typed = (word: string, name: string): Relation => ({ word, person: null, name });

export function person(
  key: string,
  name: string,
  rest: Partial<Omit<RelatedPerson, "person" | "name">> = {},
): RelatedPerson {
  return { person: key, name, me: false, toYou: [], labels: [], relations: [], ...rest };
}

/** Ada's sister is Bea, who has written it too; Cy is Bea's boss; Dee has only typed names. */
export const PEOPLE: RelatedPerson[] = [
  person("ada", "Ada Example", {
    toYou: ["close friend"],
    labels: ["Friends/Choir", "Family"],
    relations: [to("sister", "bea")],
  }),
  person("bea", "Bea Example", {
    labels: ["Family"],
    relations: [to("Sister", "ada"), to("Boss", "cy")],
  }),
  person("cy", "Cy Sample"),
  person("dee", "Dee Sample", { relations: [typed("Son", "Theo"), typed("", "Theo")] }),
];
