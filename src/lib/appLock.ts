// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM locking itself while it runs, as this window knows it. Rust decides when (src-tauri/src/autolock.rs)
// and says so; `AppLockCover` is what is seen of it. Two things only a page can do are here: saying that
// somebody is at it, and keeping every key from what lies under the cover.
//
// The lock PM starts with is another screen: App asks for that one before it draws anything.

import { useSyncExternalStore } from "react";

import { appLockInput, onAppLockChanged } from "./ipc";

let covered = false;
const listeners = new Set<() => void>();
const openers = new Set<() => void>();

/** Rust said that PM locked or opened. Opening tells also a window that wasn't covered: it may stand at a
 *  lock screen of its own. */
export function setAppLocked(locked: boolean): void {
  if (locked !== covered) {
    covered = locked;
    document.documentElement.toggleAttribute("data-app-locked", locked);
    listeners.forEach((tell) => tell());
  }
  if (!locked) openers.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
export const useAppCovered = (): boolean => useSyncExternalStore(subscribe, () => covered);

/** Calls `act` whenever PM is unlocked, from any of its windows. */
export function whenAppOpens(act: () => void): () => void {
  openers.add(act);
  return () => void openers.delete(act);
}

/** How often this window says that somebody is at it. Rust counts in minutes. */
export const INPUT_EVERY_MS = 15_000;
const KINDS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
/** What a mod's frame says for the same (src-tauri/src/mods/frame_input.js). */
const FROM_FRAME = "pm:input";

/** The Mac's own keys for its windows: PM can still be closed, hidden and put away. */
const MAC_WINDOW_KEYS = ["q", "w", "h", "m"];

/** No key reaches the page under the cover. The button on it needs none of this: Tab, Enter and Space are
 *  the browser's. What the browser would do with a shortcut (find in the page, print it) is stopped too. */
function keepFromPage(e: KeyboardEvent): void {
  if (!covered) return;
  e.stopImmediatePropagation();
  const shortcut =
    (e.ctrlKey && !e.altKey) ||
    (e.metaKey && !MAC_WINDOW_KEYS.includes(e.key.toLowerCase())) ||
    (/^F\d+$/.test(e.key) && !e.altKey);
  if (shortcut) e.preventDefault();
}

/** Every page may read which window another one is in. */
function isFrameOfThisPage(source: MessageEventSource | null): boolean {
  const page = document.defaultView;
  return source !== null && source !== page && "parent" in source && source.parent === page;
}

/** Call once and first, before anything else listens for keys. Returns the way to stop, for a test. */
export function watchAppLock(): () => void {
  for (const kind of ["keydown", "keypress", "keyup"] as const)
    window.addEventListener(kind, keepFromPage, true);

  let last = -Infinity;
  const input = () => {
    const now = performance.now();
    if (covered || now - last < INPUT_EVERY_MS) return;
    last = now;
    void appLockInput().catch(() => {});
  };
  const how = { capture: true, passive: true } as const;
  for (const kind of KINDS) window.addEventListener(kind, input, how);
  const heard = (e: MessageEvent) => {
    if (e.data === FROM_FRAME && document.hasFocus() && isFrameOfThisPage(e.source)) input();
  };
  window.addEventListener("message", heard);

  let off: (() => void) | null = null;
  let stopped = false;
  void onAppLockChanged(setAppLocked)
    .then((stop) => (stopped ? stop() : (off = stop)))
    .catch(() => {});
  return () => {
    stopped = true;
    off?.();
    for (const kind of ["keydown", "keypress", "keyup"] as const)
      window.removeEventListener(kind, keepFromPage, true);
    for (const kind of KINDS) window.removeEventListener(kind, input, how);
    window.removeEventListener("message", heard);
  };
}
