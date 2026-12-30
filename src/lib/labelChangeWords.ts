// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a change to a label is about to do, in words, from the backend's answer (`previewLabelChange`):
// the labels and the lists that are renamed with it, and the name that is already taken. Said in the
// dialogs before anything changes. Pure.

import { canSendTo, contactsBookName } from "./contactsProvider";
import type { ContactsAccount, LabelChangePreview, LabelRenamedLists } from "./types";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** "Friends", "University and Friends", "A, B and C". */
export const listed = (parts: readonly string[]) =>
  parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

/** The accounts linked now. `null` until they are read: then every account the backend names is said. */
type Linked = readonly Pick<ContactsAccount, "provider" | "email">[] | null;

function listsOf(p: LabelChangePreview, linked: Linked) {
  const known = p.accounts.filter(
    (a) => !linked || linked.some((l) => l.provider === a.provider && l.email === a.account),
  );
  return { now: known.filter((a) => a.sending), later: known.filter((a) => !a.sending) };
}

/** "Google Contacts and iCloud Contacts", with the address where a provider has several accounts. */
function places(rows: readonly LabelRenamedLists[], linked: Linked): string {
  const several = (provider: string) =>
    (linked ?? rows).filter((a) => a.provider === provider).length > 1;
  return listed(
    rows.map((a) => contactsBookName(a.provider) + (several(a.provider) ? ` (${a.account})` : "")),
  );
}

const total = (rows: readonly LabelRenamedLists[]) => rows.reduce((n, a) => n + a.lists, 0);

/** "2 lists in iCloud Contacts keep their old names until PM sends changes there." A provider PM only reads
 *  keeps them for good. */
function laterWords(rows: readonly LabelRenamedLists[], linked: Linked): string[] {
  const say = (some: readonly LabelRenamedLists[], until: string) => {
    if (some.length === 0) return [];
    const n = total(some);
    const keep = n === 1 ? "keeps its old name" : "keep their old names";
    const lists = until ? count(n, "list") : `${n} ${n === 1 ? "category" : "categories"}`;
    return [`${lists} in ${places(some, linked)} ${keep}${until}.`];
  };
  return [
    ...say(
      rows.filter((a) => canSendTo(a.provider)),
      " until PM sends changes there",
    ),
    ...say(
      rows.filter((a) => !canSendTo(a.provider)),
      "",
    ),
  ];
}

/** What renaming or moving a label renames besides the label itself: the labels below it, and the lists on
 *  accounts PM is sending to. Empty when it is only the label. */
export function alsoRenamedWords(p: LabelChangePreview, linked: Linked): string[] {
  const { now, later } = listsOf(p, linked);
  const below = Math.max(0, p.labels - 1);
  if (below === 0 && now.length === 0) return [];
  const parts = [
    ...(below > 0 ? [`${count(below, "label")} below it`] : []),
    ...(now.length > 0 ? [`${count(total(now), "list")} in ${places(now, linked)}`] : []),
  ];
  return [`This also renames ${parts.join(", and ")}.`, ...laterWords(later, linked)];
}

/** The button that goes ahead with a rename once `alsoRenamedWords` has said what goes with it. */
export function renameAlsoButton(p: LabelChangePreview, linked: Linked): string {
  if (p.labels > 1) return "Rename them all";
  return total(listsOf(p, linked).now) === 1 ? "Rename both" : "Rename anyway";
}

/** What deleting a label does to those under it: where they go, any that keep their whole name, and what
 *  that renames. `parent` is the label it is under. Empty when it has none under it. */
export function sublabelsMoveUpWords(
  p: LabelChangePreview,
  parent: string | null,
  linked: Linked,
): string[] {
  if (p.sublabels === 0) return [];
  const one = p.sublabels === 1;
  const to = parent === null ? "to the top level" : `to ${parent}`;
  const words = [
    `The ${one ? "label" : `${p.sublabels} labels`} under it ${one ? "moves" : "move"} up ${to}.`,
  ];
  if (p.staying > 0) {
    words.push(
      one
        ? "It keeps its whole name, because the shorter one is taken."
        : p.staying === 1
          ? "1 of them keeps its whole name, because the shorter one is taken."
          : `${p.staying} of them keep their whole names, because the shorter ones are taken.`,
    );
  }
  const { now, later } = listsOf(p, linked);
  if (p.labels > 0) {
    const lists =
      now.length > 0 ? `, and ${count(total(now), "list")} in ${places(now, linked)}` : "";
    // More than those just said to move: the labels under them take the new names too.
    const deeper = p.labels > p.sublabels - p.staying;
    const all = deeper ? " in all, counting those further down" : "";
    words.push(`That renames ${count(p.labels, "label")}${all}${lists}.`);
  }
  return [...words, ...laterWords(later, linked)];
}

/** Which name was taken. Nothing has changed when this is said. */
export const clashWords = (name: string) => `There is already a label called ${name}.`;

/** Undo couldn't put a label back under the one it was under (null: at the top level), and why. */
export const notPutBackWords = (label: string, under: string | null, because: string) =>
  `PM couldn't put ${label} back ${under === null ? "at the top level" : `under ${under}`}, because ${because}.`;

/** The people the offer added are on a label still, and on those above it they went onto with it. */
export const stillOnWords = (n: number, [label, ...above]: readonly string[]) =>
  `The ${n === 1 ? "person" : `${n} people`} added to ${label} ${n === 1 ? "is" : "are"} still on it${
    above.length > 0 ? `, and on ${listed(above)}` : ""
  }.`;

/** "Add 2 more people from the labels below to Friends?": `n` leaves out those who are on it already. */
export const addBelowQuestion = (n: number, name: string) =>
  `Add ${n} more ${n === 1 ? "person" : "people"} from the labels below to ${name}?`;
