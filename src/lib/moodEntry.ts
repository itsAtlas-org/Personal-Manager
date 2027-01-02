// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One entry of the Moods tab while it is being written. Everything is kept as it is done: the first press on a
// mood makes the entry and each one after that changes it, so there is no Save to forget. What is typed waits a
// moment for the next letter. Writes go one after the other, the newest state only, so an early one that is slow
// never undoes a later one.

import { useCallback, useEffect, useRef, useState } from "react";

import { deleteMood, saveMood } from "./ipc";
import type { MoodDraft } from "./types";

/** How long typing rests before it is kept. */
const REST = 700;

/** An entry without a mood yet is nothing that can be kept. */
export type Writing = Omit<MoodDraft, "id" | "step"> & { step: number | null };

export interface EntryWriter {
  now: Writing;
  /** Null while there is nothing to keep. */
  state: "saving" | "saved" | null;
  error: string | null;
  /** Change something. `typed` waits for a pause. */
  change: (what: Partial<Writing>, typed?: boolean) => void;
  /** Keep what was typed now, or try again what failed. */
  keep: () => void;
  /** Delete the entry, after what is on its way. Resolves to whether it is gone. */
  remove: () => Promise<boolean>;
}

export function useMoodEntry(
  first: Writing & { id: string | null },
  onKept: (id: string) => void,
): EntryWriter {
  const { id: known, ...start } = first;
  const [now, setNow] = useState<Writing>(start);
  const [state, setState] = useState<EntryWriter["state"]>(known === null ? null : "saved");
  const [error, setError] = useState<string | null>(null);
  const id = useRef(known);
  const latest = useRef(now);
  const wanted = useRef(false);
  const gone = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const running = useRef<Promise<void> | null>(null);
  const kept = useRef(onKept);
  useEffect(() => {
    kept.current = onKept;
  });

  const keep = useCallback(() => {
    window.clearTimeout(timer.current);
    const write = async () => {
      while (wanted.current && !gone.current) {
        const { step, ...rest } = latest.current;
        if (step === null) return;
        wanted.current = false;
        setState("saving");
        try {
          const fresh = id.current === null;
          id.current = await saveMood({ ...rest, step, id: id.current });
          setError(null);
          if (fresh) kept.current(id.current);
          if (!wanted.current) setState("saved");
        } catch (e) {
          // Still to be kept: the next change, or Try again, does it.
          wanted.current = true;
          setState(null);
          setError(String(e));
          return;
        }
      }
    };
    running.current ??= write().finally(() => (running.current = null));
  }, []);

  const change = useCallback(
    (what: Partial<Writing>, typed = false) => {
      latest.current = { ...latest.current, ...what };
      setNow(latest.current);
      wanted.current = true;
      if (!typed) return keep();
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(keep, REST);
    },
    [keep],
  );

  const remove = useCallback(async () => {
    window.clearTimeout(timer.current);
    wanted.current = false;
    await running.current;
    if (id.current === null) return true;
    try {
      await deleteMood(id.current);
      gone.current = true;
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }, []);

  // Another day, another tab, or PM out of sight: what was typed is kept first.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden" && wanted.current) keep();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      if (wanted.current) keep();
    };
  }, [keep]);

  return { now, state, error, change, keep, remove };
}
