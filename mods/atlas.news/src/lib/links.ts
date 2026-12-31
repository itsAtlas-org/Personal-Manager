// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening a story or a page of terms, and the one notice that says when it did not open. A frame can't
// open a page itself: PM opens https addresses in the person's browser and refuses everything else, in
// a sentence of its own that never repeats the address. That sentence is what the notice shows, except
// when News isn't allowed to open links at all (permissions.ts).
//
// There is one notice at a time, whichever link failed, so it is a tiny store of its own: a click
// reports here, and one component draws it.

import { useSyncExternalStore } from "react";
import { LINKS_OFF, isNotAllowed } from "./permissions";
import { CODE, PmError, SAID_NO, openUrl } from "./pm";
import { say } from "../../../../src/kit/lib/words";

let current: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Show `text` in the link notice, in place of any notice already up. */
export function showLinkFailure(text: string): void {
  current = text;
  emit();
}

/** Take the link notice down (its Dismiss, or a new click on a link). */
export function dismissLinkFailure(): void {
  if (current === null) return;
  current = null;
  emit();
}

/** Open `href` through PM. The last link's notice goes at once, and this one's failure shows in it. */
export function openLink(href: string): void {
  dismissLinkFailure();
  void openUrl(href).catch((error: unknown) => {
    // PM asked about this one address and the person said no: there is nothing to tell them. A question
    // that ran out has the same code, and its sentence is shown.
    if (error instanceof PmError && error.code === CODE.declined && error.message === SAID_NO)
      return;
    if (isNotAllowed(error)) return showLinkFailure(LINKS_OFF);
    showLinkFailure(error instanceof Error ? error.message : say("PM couldn't open the link."));
  });
}

/** What the link notice says now; null when it is down. */
export function useLinkFailure(): string | null {
  return useSyncExternalStore(subscribe, () => current);
}
