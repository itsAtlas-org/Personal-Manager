// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Power saving, as this window knows it. Rust decides when it is on and what it saves on
// (src-tauri/src/power_saving.rs) and does most of it there. What only a page can do less of, moving things
// and drawing light, is read from here, as is the sign in the title bar.

import { useSyncExternalStore } from "react";

import { onPowerSaving, powerSaving } from "./ipc";
import type { PowerSaving, PowerSave } from "./types";

let now: PowerSaving | null = null;
const listeners = new Set<() => void>();
/** Answers can land out of order: only the newest question's counts. */
let asked = 0;

/** Ask Rust again. While the vault is locked, or outside PM's own app, what was known stays. */
export async function readPowerSaving(): Promise<void> {
  const turn = ++asked;
  try {
    const view = await powerSaving();
    if (turn !== asked) return;
    now = view;
    for (const tell of [...listeners]) tell();
  } catch {
    // Nothing is saved on that nobody said is.
  }
}

/** Follow it for as long as this window is open. */
export function watchPowerSaving(): void {
  void readPowerSaving();
  void onPowerSaving(() => void readPowerSaving()).catch(() => {});
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

/** What is chosen and what is on, or null while this window hasn't been told. */
export const usePowerSaving = (): PowerSaving | null => useSyncExternalStore(subscribe, () => now);

/** Whether PM does less of `what` now. */
export const savesOn = (what: PowerSave): boolean => now?.saving.includes(what) ?? false;

/** The same, for what is drawn by it. */
export const useSavesOn = (what: PowerSave): boolean =>
  useSyncExternalStore(subscribe, () => savesOn(what));

// ---- The way to Settings › Power, from a window that has Settings ------------------------------

let open: (() => void) | null = null;

/** The main window says how its Settings opens on Power. Returns the way to take that back. */
export function offerPowerSettings(way: () => void): () => void {
  open = way;
  return () => {
    if (open === way) open = null;
  };
}

export const powerSettings = (): (() => void) | null => open;
