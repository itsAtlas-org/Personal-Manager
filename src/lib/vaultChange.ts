// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether PM is changing the vault's key or place right now (`vault::migrate`), as this window knows it.
//
// Such a change holds the store until it is over, which can be minutes. A command that needs the store
// waits for it, and the ones Tauri runs on the main thread stop every window while they wait. So while it
// runs `lib/ipc` sends nothing (`vaultStill`), and `VaultChangeCover` says what is going on. What a page
// asked for meanwhile is asked for afterwards, whichever way the change ended.
//
// A tiny store, like the link notice's: `lib/vaultChangeWatch` fills it. Nobody watching (a test, a page
// outside PM) means nothing ever waits.

import { inEnglish, said } from "./said";
import { useSyncExternalStore } from "react";
import { say } from "../kit/lib/words";

/** `closing`: changing, and PM was asked to close, which it does when that is over. `failed`: one stopped
 *  half-way. PM works, but the next launch puts the vault back as it was before the change, so whatever is
 *  done until then is lost. */
export type VaultChange = "still" | "changing" | "closing" | "failed";

export const isChanging = (change: string): boolean =>
  change === "changing" || change === "closing";

// "asking" is a window that has just loaded, perhaps in the middle of a change, and doesn't know yet.
let state: VaultChange | "asking" = "still";
let waiting: { over: Promise<void>; end: () => void } | null = null;
const listeners = new Set<() => void>();

export function setVaultChange(next: VaultChange | "asking"): void {
  if (next === state) return;
  state = next;
  if (isChanging(next) || next === "asking") {
    if (!waiting) {
      let end = () => {};
      const over = new Promise<void>((resolve) => (end = resolve));
      waiting = { over, end };
    }
  } else {
    waiting?.end();
    waiting = null;
  }
  listeners.forEach((listener) => listener());
}

/** When a command may be sent: `null` for now, else a promise that never rejects. */
export function vaultStill(): Promise<void> | null {
  return waiting?.over ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVaultChange(): VaultChange {
  return useSyncExternalStore(subscribe, () => (state === "asking" ? "still" : state));
}

/** How Rust's refusals begin while a change waits for PM to restart (`IndexHolder::busy_message`). */
const REFUSED_UNTIL_RESTART = "A change to your vault didn't finish.";

/** An error to show under the strip that says to restart PM (`VaultChangeFailedStrip`), without telling
 *  the person the same thing twice: what it says before the refusal, if anything. */
export function useErrorUnderStrip(error: string | null): string | null {
  const failed = useVaultChange() === "failed";
  const at = failed && error ? inEnglish(error).indexOf(REFUSED_UNTIL_RESTART) : -1;
  if (at < 0) return error;
  return (
    said(inEnglish(error!).slice(0, at).trim()) || say("PM can't do that until it has restarted.")
  );
}
