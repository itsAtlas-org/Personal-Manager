// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a change to a label is about to do, in words, from the backend's answer (`previewLabelChange`):
// the labels and the lists that are renamed with it, and the name that is already taken. Said in the
// dialogs before anything changes. Pure.

import { canSendTo, contactsBookName } from "./contactsProvider";
import type { ContactsAccount, LabelChangePreview, LabelRenamedLists } from "./types";
import { say, sayCount, sayList } from "../kit/lib/words";

/** "Friends", "University and Friends", "A, B and C". */
export const listed = (parts: readonly string[]) =>
  parts.length < 2 ? parts.join("") : sayList(parts);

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

/** "2 lists in Google Contacts and iCloud Contacts". */
const listsIn = (rows: readonly LabelRenamedLists[], linked: Linked) =>
  sayCount(total(rows), "{n} list in {place}", "{n} lists in {place}", {
    place: places(rows, linked),
  });

/** "2 lists in iCloud Contacts keep their old names until PM sends changes there." A provider PM only reads
 *  keeps them for good. */
function laterWords(rows: readonly LabelRenamedLists[], linked: Linked): string[] {
  const sent = rows.filter((a) => canSendTo(a.provider));
  const read = rows.filter((a) => !canSendTo(a.provider));
  return [
    ...(sent.length > 0
      ? [
          sayCount(
            total(sent),
            "{n} list in {some} keeps its old name until PM sends changes there.",
            "{n} lists in {some} keep their old names until PM sends changes there.",
            { some: places(sent, linked) },
          ),
        ]
      : []),
    ...(read.length > 0
      ? [
          sayCount(
            total(read),
            "{n} category in {some} keeps its old name.",
            "{n} categories in {some} keep their old names.",
            { some: places(read, linked) },
          ),
        ]
      : []),
  ];
}

/** What renaming or moving a label renames besides the label itself: the labels below it, and the lists on
 *  accounts PM is sending to. Empty when it is only the label. */
export function alsoRenamedWords(p: LabelChangePreview, linked: Linked): string[] {
  const { now, later } = listsOf(p, linked);
  const below = Math.max(0, p.labels - 1);
  if (below === 0 && now.length === 0) return [];
  const labels = sayCount(below, "{n} label below it", "{n} labels below it");
  const lists = now.length > 0 ? listsIn(now, linked) : null;
  return [
    lists === null
      ? say("This also renames {labels}.", { labels })
      : below === 0
        ? say("This also renames {lists}.", { lists })
        : say("This also renames {labels}, and {lists}.", { labels, lists }),
    ...laterWords(later, linked),
  ];
}

/** The button that goes ahead with a rename once `alsoRenamedWords` has said what goes with it. */
export function renameAlsoButton(p: LabelChangePreview, linked: Linked): string {
  if (p.labels > 1) return say("Rename them all");
  return total(listsOf(p, linked).now) === 1 ? say("Rename both") : say("Rename anyway");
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
  const words = [
    parent === null
      ? sayCount(
          p.sublabels,
          "The label under it moves up to the top level.",
          "The {n} labels under it move up to the top level.",
        )
      : sayCount(
          p.sublabels,
          "The label under it moves up to {parent}.",
          "The {n} labels under it move up to {parent}.",
          { parent },
        ),
  ];
  if (p.staying > 0) {
    words.push(
      one
        ? say("It keeps its whole name, because the shorter one is taken.")
        : p.staying === 1
          ? say("1 of them keeps its whole name, because the shorter one is taken.")
          : say("{staying} of them keep their whole names, because the shorter ones are taken.", {
              staying: p.staying,
            }),
    );
  }
  const { now, later } = listsOf(p, linked);
  if (p.labels > 0) {
    // More than those just said to move: the labels under them take the new names too.
    const deeper = p.labels > p.sublabels - p.staying;
    const labels = deeper
      ? sayCount(
          p.labels,
          "{n} label in all, counting those further down",
          "{n} labels in all, counting those further down",
        )
      : sayCount(p.labels, "{n} label", "{n} labels");
    words.push(
      now.length > 0
        ? say("That renames {labels}, and {lists}.", { labels, lists: listsIn(now, linked) })
        : say("That renames {labels}.", { labels }),
    );
  }
  return [...words, ...laterWords(later, linked)];
}

/** Which name was taken. Nothing has changed when this is said. */
export const clashWords = (name: string) =>
  say("There is already a label called {name}.", { name });

/** Undo couldn't put a label back under the one it was under (null: at the top level), and why. */
export const notPutBackWords = (label: string, under: string | null, because: string) =>
  under === null
    ? say("PM couldn't put {label} back at the top level, because {because}.", { label, because })
    : say("PM couldn't put {label} back under {under}, because {because}.", {
        label,
        under,
        because,
      });

/** The people the offer added are on a label still, and on those above it they went onto with it. */
export const stillOnWords = (n: number, [label, ...above]: readonly string[]) =>
  above.length > 0
    ? sayCount(
        n,
        "The person added to {label} is still on it, and on {above}.",
        "The {n} people added to {label} are still on it, and on {above}.",
        { label, above: listed(above) },
      )
    : sayCount(
        n,
        "The person added to {label} is still on it.",
        "The {n} people added to {label} are still on it.",
        { label },
      );

/** "Add 2 more people from the labels below to Friends?": `n` leaves out those who are on it already. */
export const addBelowQuestion = (n: number, name: string) =>
  sayCount(
    n,
    "Add {n} more person from the labels below to {name}?",
    "Add {n} more people from the labels below to {name}?",
    { name },
  );
