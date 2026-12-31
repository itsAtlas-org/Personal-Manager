// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was ticked in PM's list of repeating events and isn't a subscription yet: a calendar doesn't say what
// anything costs. It is kept, so a tab that is left in the middle loses nothing.

import { tidyLine } from "./line";
import { EVERY_MOST, isDay } from "./recur";
import { NAME_MOST, type Read } from "./stored";
import type { Subscription, Waiting } from "./types";
import { say } from "../../../../src/kit/lib/words";

/** The most that wait at once: more than PM hands over in one go. */
export const WAITING_MOST = 300;
/** The longest `uid` PM gives. */
const UID_MOST = 512;

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isSource = (v: unknown): v is string =>
  typeof v === "string" && v !== "" && Array.from(v).length <= UID_MOST;

/** `{every, unit}`, null for null, and undefined for anything else. */
function readRepeat(raw: unknown): Waiting["repeat"] | undefined {
  if (raw === null) return null;
  if (!isFields(raw)) return undefined;
  const { every, unit } = raw;
  if (typeof every !== "number" || !Number.isInteger(every)) return undefined;
  if (every < 1 || every > EVERY_MOST) return undefined;
  if (unit !== "week" && unit !== "month" && unit !== "year") return undefined;
  return { every, unit };
}

/** What `calendar.picked` carries, without what isn't an event. An event with no title gets a name. */
export function readPicked(payload: unknown): Omit<Waiting, "id">[] {
  if (!isFields(payload) || !Array.isArray(payload.events)) return [];
  return payload.events.flatMap((raw: unknown) => {
    if (!isFields(raw) || typeof raw.title !== "string" || !isDay(raw.next)) return [];
    const repeat = readRepeat(raw.repeat);
    if (repeat === undefined) return [];
    return {
      source: isSource(raw.uid) ? raw.uid : null,
      name: tidyLine(raw.title, NAME_MOST) || say("No title"),
      next: raw.next,
      repeat,
    };
  });
}

function readOne(raw: unknown): Waiting | null {
  if (!isFields(raw)) return null;
  const { id, source, name, next } = raw;
  const repeat = readRepeat(raw.repeat);
  if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)) return null;
  if (source !== null && !isSource(source)) return null;
  if (typeof name !== "string" || name === "" || !isDay(next) || repeat === undefined) return null;
  return { id, source, name: tidyLine(name, NAME_MOST), next, repeat };
}

export function readWaiting(raw: unknown): Read<readonly Waiting[]> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1 || !Array.isArray(raw.items)) return { kind: "unreadable" };
  const items = raw.items.map(readOne);
  const ids = new Set(items.map((w) => w?.id));
  if (items.includes(null) || ids.size !== items.length) return { kind: "unreadable" };
  return { kind: "ok", value: items as Waiting[] };
}

export const writeWaiting = (items: readonly Waiting[]): unknown => ({ v: 1, items });

/** The picked ones that are neither a subscription nor waiting already. One without a `source` can't be told
 *  apart by it, so its name and day are. */
export function newOnes<T extends Omit<Waiting, "id">>(
  picked: readonly T[],
  subscriptions: readonly Subscription[],
  waiting: readonly Waiting[],
): T[] {
  const keyOf = (w: Omit<Waiting, "id">) =>
    w.source === null ? `n${w.next} ${w.name}` : `s${w.source}`;
  const here = new Set([
    ...waiting.map(keyOf),
    ...subscriptions.flatMap((s) => (s.source === null ? [] : [`s${s.source}`])),
  ]);
  return picked.filter((p) => {
    const key = keyOf(p);
    if (here.has(key)) return false;
    here.add(key);
    return true;
  });
}
