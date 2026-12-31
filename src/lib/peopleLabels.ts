// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Labels under labels, as the People page draws them: the tree and its order, what is above and below a
// label, and where one may go. A label's place is its `parent_id` alone; a "/" in a name says nothing by
// itself. The rules themselves are the backend's (`people/labels.rs`). Pure.

import { say } from "../kit/lib/words";
import { foldName } from "./people";
import type { PeopleFilter, PersonLabel, PersonLabelRef } from "./types";

/** The lists above and below the labels, as they are called on the page. */
export const PEOPLE_LISTS: Record<Extract<PeopleFilter, string>, string> = {
  All: say("All"),
  Starred: say("Starred"),
  Unlabelled: say("Unlabelled"),
  Trash: say("Trash"),
};

/** A label in the order the page lists them: under its parent, and by its own name among its siblings. */
export interface LabelRow {
  label: PersonLabel;
  /** How many labels it is under. */
  depth: number;
  hasBelow: boolean;
  /** Every label directly under it has its row: neither it nor one it is under is folded. */
  open: boolean;
}

/** How far in a label is drawn: half a rem for each label it is under and no further than four, so one deep
 *  down still has room for its name in a narrow column. */
export const labelIndent = (depth: number) => `${Math.min(depth, 4) * 0.5}rem`;

/** The labels directly under each one, by its id (null: at the top), each list by name. A label whose parent
 *  isn't here is at the top. */
function childrenOf(labels: readonly PersonLabel[]): Map<number | null, PersonLabel[]> {
  const ids = new Set(labels.map((l) => l.id));
  const under = new Map<number | null, PersonLabel[]>();
  for (const label of labels) {
    const parent = label.parent_id !== null && ids.has(label.parent_id) ? label.parent_id : null;
    const list = under.get(parent);
    if (list) list.push(label);
    else under.set(parent, [label]);
  }
  for (const list of under.values()) {
    const keys = new Map(list.map((l) => [l.id, foldName(l.short)]));
    list.sort((a, b) => {
      const [x, y] = [keys.get(a.id) ?? "", keys.get(b.id) ?? ""];
      return x < y ? -1 : x > y ? 1 : a.id - b.id;
    });
  }
  return under;
}

/** Every label from the top down, each followed by those below it. Those below one of `closed` are left out,
 *  but for the `shown` label (the one being looked at) and those it is under, which always have their row. */
export function labelRows(
  labels: readonly PersonLabel[],
  closed: ReadonlySet<number> = new Set(),
  shown: number | null = null,
): LabelRow[] {
  const under = childrenOf(labels);
  const kept = new Set(
    shown === null ? [] : [shown, ...labelsAbove(labels, shown).map((l) => l.id)],
  );
  const rows: LabelRow[] = [];
  const add = (parent: number | null, depth: number, folded: boolean) => {
    for (const label of under.get(parent) ?? []) {
      if (folded && !kept.has(label.id)) continue;
      const hasBelow = under.has(label.id);
      const open = hasBelow && !folded && !closed.has(label.id);
      rows.push({ label, depth, hasBelow, open });
      if (hasBelow) add(label.id, depth + 1, !open);
    }
  };
  add(null, 0, false);
  return rows;
}

/** The labels a label is under, nearest first. */
export function labelsAbove(labels: readonly PersonLabel[], id: number): PersonLabel[] {
  const byId = new Map(labels.map((l) => [l.id, l]));
  const above: PersonLabel[] = [];
  const seen = new Set([id]);
  let at = byId.get(id);
  while (at && at.parent_id !== null && !seen.has(at.parent_id)) {
    seen.add(at.parent_id);
    at = byId.get(at.parent_id);
    if (at) above.push(at);
  }
  return above;
}

/** The ids of every label below a label, itself left out. */
export function labelsBelow(labels: readonly PersonLabel[], id: number): Set<number> {
  const under = childrenOf(labels);
  const below = new Set<number>();
  const queue = [id];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    for (const label of under.get(at) ?? []) {
      if (label.id !== id && !below.has(label.id)) {
        below.add(label.id);
        queue.push(label.id);
      }
    }
  }
  return below;
}

/** The labels a label may be put under, in the page's order: any but itself, those below it, and the one it is
 *  under already. */
export function labelsToGoUnder(labels: readonly PersonLabel[], id: number): PersonLabel[] {
  const below = labelsBelow(labels, id);
  const parent = labels.find((l) => l.id === id)?.parent_id ?? null;
  return labelRows(labels)
    .map((r) => r.label)
    .filter((l) => l.id !== id && l.id !== parent && !below.has(l.id));
}

/** The labels someone put on this one is put on too: those above it, up to the first that doesn't ask for the
 *  people of the labels under it. Nearest first. */
export function labelsAddedToo(labels: readonly PersonLabel[], id: number): PersonLabel[] {
  const above = labelsAbove(labels, id);
  const stop = above.findIndex((l) => !l.inherit);
  return stop < 0 ? above : above.slice(0, stop);
}

/** The label a name typed at the top puts it under, and the whole name it then has: everything before the
 *  last "/" is that label's name ("Friends/Hiking"). Null for a name that is an ordinary label's. */
export function namedUnder(
  labels: readonly PersonLabel[],
  typed: string,
): { parent: PersonLabel; name: string } | null {
  const cut = typed.lastIndexOf("/");
  if (cut < 0) return null;
  const key = foldName(typed.slice(0, cut));
  const short = typed.slice(cut + 1).trim();
  if (key === "" || short === "") return null;
  const parent = labels.find((l) => foldName(l.name) === key);
  return parent ? { parent, name: `${parent.name}/${short}` } : null;
}

/** [`labelsAddedToo`] for a label given by its whole name, which may be one still to be made. */
export function labelsAddedTooFor(labels: readonly PersonLabel[], name: string): PersonLabel[] {
  const existing = labels.find((l) => foldName(l.name) === foldName(name));
  if (existing) return labelsAddedToo(labels, existing.id);
  const parent = namedUnder(labels, name)?.parent;
  return parent?.inherit ? [parent, ...labelsAddedToo(labels, parent.id)] : [];
}

/** What each label's chip says, by id: its own name, with as many of the labels it is under in front as it
 *  takes to tell it from another with the same one ("University/Photography", "Work/Photography"). */
export function chipNames(labels: readonly PersonLabel[]): Map<number, string> {
  const paths = new Map(
    labels.map((l) => [l.id, [l.short, ...labelsAbove(labels, l.id).map((a) => a.short)]]),
  );
  const last = (id: number, parts: number) =>
    (paths.get(id) ?? []).slice(0, parts).reverse().join("/");
  const alike = new Map<string, number[]>();
  for (const l of labels) {
    const key = foldName(l.short);
    alike.set(key, [...(alike.get(key) ?? []), l.id]);
  }
  const names = new Map<number, string>();
  for (const ids of alike.values()) {
    for (const id of ids) {
      const longest = paths.get(id)?.length ?? 1;
      const taken = (parts: number) =>
        ids.some((o) => o !== id && foldName(last(o, parts)) === foldName(last(id, parts)));
      let parts = 1;
      while (parts < longest && taken(parts)) parts++;
      names.set(id, last(id, parts));
    }
  }
  return names;
}

/** A chip with a name past this many characters is the first to be cut short, down to `CUT_CHIP_REM`. */
const CHIP_CHARS = 11;
const CUT_CHIP_REM = 5;
export const isLongChip = (name: string) => name.length > CHIP_CHARS;
/** "+2" and the gap before it. */
const MORE_REM = 1.4;
/** The least a chip says anything in. */
const LEAST_CHIP_REM = 2.5;

/** The chips a row of the list draws in `room` rem, three at most, and how many labels that leaves out. A
 *  label with another of the person's under it isn't counted either way: with people added to the labels
 *  above, most would carry a whole branch, and its lowest label says it. `above`: the labels each is under.
 *  A guess, by the length of the names: some letters and some fonts are wider, and then the chips narrow. */
export function rowChips(
  carried: readonly PersonLabelRef[],
  above: ReadonlyMap<number, readonly number[]>,
  names: ReadonlyMap<number, string>,
  room: number,
): { shown: { id: number; name: string }[]; more: number } {
  const implied = new Set(carried.flatMap((l) => above.get(l.id) ?? []));
  const chips = carried
    .filter((l) => !implied.has(l.id))
    .map((l) => ({ id: l.id, name: names.get(l.id) ?? l.name }));
  // As CSS lays them out: the gaps, each chip's padding and edge, and "+2" after the last.
  let used = 0;
  let fit = 0;
  while (fit < Math.min(chips.length, 3)) {
    const { name } = chips[fit];
    used += (fit > 0 ? 0.25 : 0) + (isLongChip(name) ? CUT_CHIP_REM : 1.15 + name.length * 0.4);
    if (used + (fit + 1 < chips.length ? MORE_REM : 0) > room) break;
    fit++;
  }
  // The first is cut shorter still rather than left out.
  const forOne = room - (chips.length > 1 ? MORE_REM : 0);
  if (fit === 0 && chips.length > 0 && forOne >= LEAST_CHIP_REM) fit = 1;
  return { shown: chips.slice(0, fit), more: chips.length - fit };
}
