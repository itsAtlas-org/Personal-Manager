// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A re-read that brought nothing new, told apart from one that did. The Calendar reads everything
// again whenever its window gets the focus back, and a fresh array with the same rows in it would
// make every list built from it, and the whole view, be worked out again. Pure.

/** Whether two values that came from JSON say the same: strings, numbers, booleans and null by
 *  value, lists in order, objects field by field (a missing field and an undefined one are equal). */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  const was = a as Record<string, unknown>;
  const now = b as Record<string, unknown>;
  for (const key in was) if (!sameData(was[key], now[key])) return false;
  for (const key in now) if (!(key in was) && now[key] !== undefined) return false;
  return true;
}

/** What a new read leaves in place: `was` itself when `now` says the same, else `now`. */
export function keepSame<T>(was: T, now: T): T {
  return sameData(was, now) ? was : now;
}
