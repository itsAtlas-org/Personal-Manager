// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps one thing in PM's storage for this mod: the newest value wins, one write goes out at a time, and
// a burst of changes becomes one write. A value that couldn't be kept is let go without a word: it is
// where the map was or what was shown, and the next change tries again.

import type { Clock } from "../map/tiles";
import { CODE, PmError, getStored, setStored } from "./pm";

export class Keeper {
  private readonly key: string;
  private readonly clock: Clock;
  /** How long to wait for a later value before writing. */
  private readonly waitMs: number;
  private next: { value: unknown } | null = null;
  private timer: unknown = null;
  private writing: Promise<void> | null = null;

  constructor(key: string, clock: Clock, waitMs = 0) {
    this.key = key;
    this.clock = clock;
    this.waitMs = waitMs;
  }

  /** What is stored, or null when nothing is or it can't be read (it is then not written over). */
  read(): Promise<unknown> {
    return getStored(this.key).catch(() => null);
  }

  put(value: unknown): void {
    this.next = { value };
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = this.clock.set(() => void this.flush(), this.waitMs);
  }

  /** Write what is waiting now. Resolves when it is stored, or couldn't be. */
  flush(): Promise<void> {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
    this.writing ??= this.drain().finally(() => (this.writing = null));
    return this.writing;
  }

  private async drain(): Promise<void> {
    while (this.next) {
      const { value } = this.next;
      this.next = null;
      try {
        await setStored(this.key, value);
      } catch (error) {
        if (!(error instanceof PmError) || error.code !== CODE.staleRevision) continue;
        // Another window wrote since: read its revision, then this value is the newer one.
        await this.read();
        await setStored(this.key, value).catch(() => undefined);
      }
    }
  }
}
