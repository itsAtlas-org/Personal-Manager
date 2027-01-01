// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One key of PM's storage, and the changes that are not in it yet. What a person typed is never
// overwritten blind: a change is held as a change ("add this one"), so when PM says that another window
// wrote first, it is made again on top of what is there now. A value that can't be read is left alone.

import type { Read } from "../recall/stored";
import { getStored, PmError, setStored, STALE_REVISION } from "./pm";
import { say } from "../../../../src/kit/lib/words";

export type Change<T> = (value: T) => T;

/** Runs one job after another. Null when the job threw. */
export type Queue = <R>(job: () => Promise<R>) => Promise<R | null>;

export interface Shelf<T> {
  /** Read the key, and `show` what it holds. Never rejects. */
  open(): Promise<void>;
  /** The key is new: nothing is in it, and it needs no reading. */
  begin(): void;
  /** Make a change, show it, and store it. Never rejects, and does nothing when the key isn't open. */
  change(change: Change<T>): void;
}

export interface ShelfOptions<T> {
  key: string;
  /** What a key with nothing in it holds. */
  empty: T;
  read(raw: unknown): Read<T>;
  write(value: T): unknown;
  /** Told what the key holds with every change made so far, whenever that is news to the page. Null:
   *  what is there can't be read, and the key is never written. `problem` says why the last changes
   *  were not kept. */
  show(value: T | null, problem: string | null): void;
  queue: Queue;
}

/** How often a change is made again because another window wrote first. */
const STALE_TRIES = 3;

/** What to say about a failure: PM's own sentence when it is one. */
export const reasonOf = (error: unknown): string =>
  error instanceof PmError ? error.message : say("Something went wrong. Try again.");

export function shelf<T>({ key, empty, read, write, show, queue }: ShelfOptions<T>): Shelf<T> {
  let stored = empty;
  let open = false;
  let changes: Change<T>[] = [];
  let queued = false;

  const made = (list: readonly Change<T>[]): T =>
    list.reduce((value, change) => change(value), stored);

  const load = async () => {
    const got = read(await getStored(key));
    open = got.kind !== "unreadable";
    stored = got.kind === "ok" ? got.value : empty;
  };

  const flush = async (): Promise<void> => {
    queued = false;
    const mine = changes;
    changes = [];
    let problem = "";
    for (let tries = 0; open && tries <= STALE_TRIES; tries += 1) {
      const value = made(mine);
      try {
        await setStored(key, write(value));
        stored = value;
        if (tries > 0) show(made(changes), null);
        return;
      } catch (error) {
        problem = reasonOf(error);
        if (!(error instanceof PmError) || error.code !== STALE_REVISION) break;
      }
      problem = say("It was changed somewhere else at the same time. Try again.");
      try {
        await load();
      } catch (error) {
        problem = reasonOf(error);
        break;
      }
    }
    show(open ? made(changes) : null, problem);
  };

  return {
    async open() {
      try {
        await load();
      } catch {
        // PM refused, so what is there isn't known: the key stays closed.
      }
      show(open ? stored : null, null);
    },
    begin() {
      open = true;
    },
    change(change) {
      if (!open) return;
      changes.push(change);
      show(made(changes), null);
      if (!queued) {
        queued = true;
        void queue(flush);
      }
    },
  };
}
