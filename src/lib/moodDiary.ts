// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Moods tab reads: the entries of some days and what can be picked, kept fresh. Entries from another app
// and those made here come from the same place, so the tab has no list of its own to keep in step.

import { useCallback, useEffect, useState } from "react";

import { say } from "../kit/lib/words";
import { formatNumber } from "./format";
import { keepSame } from "./keepSame";
import { moodDiary, moodEntries, onHealthChanged } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { MoodDiary, MoodEntry } from "./types";

interface Read<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

/** Reads when it is first drawn, when `key` changes, and whenever PM's health data does. What was read for
 *  another key is never shown under this one. */
function useFresh<T>(key: string, read: () => Promise<T>): Read<T> & { put: (data: T) => void } {
  const [kept, setKept] = useState<{ key: string; data: T | null; error: string | null } | null>(
    null,
  );
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let turn = 0;
    const refresh = () => {
      const mine = ++turn;
      read().then(
        (data) => {
          if (mine !== turn) return;
          setKept((was) => ({
            key,
            data: was?.key === key && was.data !== null ? keepSame(was.data, data) : data,
            error: null,
          }));
        },
        (e) => {
          if (mine !== turn) return;
          setKept((was) => ({ key, data: was?.key === key ? was.data : null, error: String(e) }));
        },
      );
    };
    refresh();
    const stop = subscribeUntilCleanup(() => onHealthChanged(refresh));
    return () => {
      turn = -1;
      stop();
    };
    // `read` is told apart by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, again]);
  const now = kept?.key === key ? kept : null;
  return {
    data: now?.data ?? null,
    error: now?.error ?? null,
    reload: useCallback(() => setAgain((n) => n + 1), []),
    put: useCallback((data: T) => setKept({ key, data, error: null }), [key]),
  };
}

/** The entries from the day `from` up to `to`, which isn't in them. */
export const useMoodEntries = (from: string, to: string): Read<MoodEntry[]> =>
  useFresh(`${from}/${to}`, () => moodEntries(from, to));

/** What can be picked. `put` takes what a change answered. */
export const useMoodDiary = (): Read<MoodDiary> & { put: (diary: MoodDiary) => void } =>
  useFresh("diary", moodDiary);

// The offer to pick from what another app had, on this computer only once it was put away.
const PUT_AWAY = "pm.moods.elsewherePutAway";

export function readElsewhereAway(): boolean {
  try {
    return localStorage.getItem(PUT_AWAY) === "true";
  } catch {
    return false;
  }
}

export function putElsewhereAway(): void {
  try {
    localStorage.setItem(PUT_AWAY, "true");
  } catch {
    // Best-effort: it is offered again next time.
  }
}

/** The average of each day that has an entry. */
export function averages(entries: readonly MoodEntry[]): Map<string, number> {
  const steps = new Map<string, number[]>();
  for (const { day, step } of entries) steps.set(day, [...(steps.get(day) ?? []), step]);
  return new Map(
    [...steps].map(([day, all]) => [day, all.reduce((a, b) => a + b, 0) / all.length]),
  );
}

/** "Good", or "3.5 of 5" for a day between two, or that there is none. */
export function moodWord(mood: number | undefined, words: readonly string[]): string {
  if (mood === undefined) return say("No mood");
  if (Number.isInteger(mood)) return words[mood - 1];
  return say("{n} of 5", { n: formatNumber(Math.round(mood * 10) / 10) });
}
