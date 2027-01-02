// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words PM offers for what somebody is to you, for the People tab (src/lib/relations.ts) and for a mod that is
// told of it. What is stored is the small English word on the left, in every language.

import { say } from "./words";

/** How each of PM's own words reads. */
export const SHOWN: Record<string, string> = {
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
export const toYouWord = (stored: string): string =>
  Object.prototype.hasOwnProperty.call(SHOWN, stored) ? SHOWN[stored] : stored;
