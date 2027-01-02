// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Tell me about alpha releases" (#1737). From 4.0.0-beta on everybody is offered the betas, and only who
// switches this on gets the alphas too. On GitHub an alpha is a pre-release (`scripts/release-channel.mjs`),
// so the ordinary update check passes over it.
//
// In localStorage, per computer: PM looks for an update before a vault is open.

import { useSyncExternalStore } from "react";

const KEY = "pm.update.alphas";
const CHANGED_EVENT = "pm:settings-changed";

export function alphaReleases(): boolean {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

export function setAlphaReleases(on: boolean): void {
  try {
    localStorage.setItem(KEY, String(on));
  } catch {
    // Nothing is kept, so it stays off.
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

const subscribe = (tell: () => void) => {
  window.addEventListener(CHANGED_EVENT, tell);
  return () => window.removeEventListener(CHANGED_EVENT, tell);
};

export const useAlphaReleases = (): boolean => useSyncExternalStore(subscribe, alphaReleases);

/** What has to be said beside the switch for the version that runs:
 *  - `everybody`: alphas aren't apart yet, so it changes nothing. They are after 4.0.0-beta, the first beta;
 *    the release script draws the same line, and a test holds the two together.
 *  - `waits`: an alpha runs and the switch is off. PM stays on it until a beta is newer, because it never
 *    goes back to an older version (INVARIANTS.md I-28).
 *  Null when there is nothing to say, or the version can't be read. */
export function alphaNote(running: string, on: boolean): "everybody" | "waits" | null {
  const version = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta)\b)?/.exec(running);
  if (!version) return null;
  const [major, minor, patch] = version.slice(1, 4).map(Number);
  const alpha = version[4] === "alpha";
  const first = major === 4 && minor === 0 && patch === 0;
  if (major < 4 || (first && version[4] !== undefined)) return "everybody";
  return alpha && !on ? "waits" : null;
}
