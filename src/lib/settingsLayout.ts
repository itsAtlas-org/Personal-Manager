// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How Settings shows a page: its sections in a list with the one picked open beside it, or all of them
// at once as a board of panels. Display-only and per device, so it lives in localStorage and announces on
// the app-wide `pm:settings-changed` signal (as focusPrefs and briefingPrefs do).

import { useSyncExternalStore } from "react";

export type SettingsLayout = "beside" | "board";

const KEY = "pm.settings.layout";
const CHANGED_EVENT = "pm:settings-changed";
/** What was picked in this window, for a browser that keeps nothing. */
let picked: SettingsLayout | null = null;

/** The stored layout; anything but "board" (absent included) is the default, a section beside its list. */
export function readSettingsLayout(): SettingsLayout {
  try {
    return localStorage.getItem(KEY) === "board" ? "board" : "beside";
  } catch {
    return picked ?? "beside";
  }
}

export function writeSettingsLayout(layout: SettingsLayout): void {
  picked = layout;
  try {
    localStorage.setItem(KEY, layout);
  } catch {
    /* best-effort: it holds for this window */
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

const subscribe = (onChange: () => void) => {
  window.addEventListener(CHANGED_EVENT, onChange);
  return () => window.removeEventListener(CHANGED_EVENT, onChange);
};

/** The layout in force, live. */
export const useSettingsLayout = (): SettingsLayout =>
  useSyncExternalStore(subscribe, readSettingsLayout);
