// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the app shell needs to know about the linked contacts accounts (Google's and Apple's), from
// one cheap read of the sync's state (no network): how many "Changes to check" wait (they join the
// owed meetings in the People badge, spec 3.1), which accounts signed PM out (the Settings attention
// dot, worded for any provider), and the nudge that makes the backend read when it is due. That nudge is asked on opening the People
// tab and whenever the window gains focus, at most once a minute here (the backend throttles too),
// and only when an account keeps in sync, so a PM with no linked account never calls it.
//
// A failed read keeps what was there: a badge is a hint, never an error. A reply that lands after a
// newer request was sent is dropped.

import { useCallback, useEffect, useRef, useState } from "react";
import { contactsSyncStatus, onPeopleChanged, syncContactsIfDue } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { ContactsSyncStatus } from "../../lib/types";

/** How long after a notice before the state is read again. */
const REFRESH_DELAY_MS = 300;
/** The fewest milliseconds between two nudges. */
export const NUDGE_EVERY_MS = 60_000;

/** The People badge: meetings owed a note, the Google Contacts changes to check, and the people it is
 *  time to be in touch with. */
export const peopleBadgeCount = (owedMeetings: number, contactsChanges: number, toReach: number) =>
  owedMeetings + contactsChanges + toReach;

export interface ContactsAttention {
  /** Items waiting in "Changes to check", across every account. */
  changes: number;
  /** The accounts that signed PM out of Contacts (any provider's). */
  signedOut: string[];
  /** Read again now. Stable. */
  reload: () => void;
}

export function useContactsAttention(enabled: boolean, view: unknown): ContactsAttention {
  const [statuses, setStatuses] = useState<ContactsSyncStatus[]>([]);
  const sent = useRef(0);
  const lastNudge = useRef(0);

  const reload = useCallback(() => {
    const n = ++sent.current;
    contactsSyncStatus()
      .then((list) => {
        if (n === sent.current && Array.isArray(list)) setStatuses(list);
      })
      .catch(() => {
        // A hint: keep what was there.
      });
  }, []);

  // Gone with the store: nothing about an address book stays on screen behind a lock.
  useEffect(() => {
    if (enabled) return;
    sent.current++;
    setStatuses([]);
  }, [enabled]);
  useEffect(
    () => () => {
      sent.current++;
    },
    [],
  );

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, view, reload]);

  const keepsInSync = statuses.some((s) => s.mode === "live" && !s.signed_out);
  const keeps = useRef(keepsInSync);
  keeps.current = keepsInSync;

  /** Ask the backend to read what is due, once a minute at most. Answers at once: the pass runs in
   *  the background and announces what it changed. */
  const nudge = useCallback(() => {
    if (!keeps.current) return;
    const now = Date.now();
    if (now - lastNudge.current < NUDGE_EVERY_MS) return;
    lastNudge.current = now;
    syncContactsIfDue().catch(() => {
      // The status line says when Google can't be reached; the nudge itself has nothing to show.
    });
  }, []);

  // The People tab opened (or the first read found an account that keeps in sync while it is open).
  useEffect(() => {
    if (enabled && view === "people") nudge();
  }, [enabled, view, keepsInSync, nudge]);

  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => {
      nudge();
      reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, nudge, reload]);

  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const soon = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(reload, REFRESH_DELAY_MS);
    };
    const off = subscribeUntilCleanup(() => onPeopleChanged(soon));
    return () => {
      off();
      window.clearTimeout(timer.current);
    };
  }, [enabled, reload]);

  return {
    changes: statuses.reduce((n, s) => n + s.changes_to_check, 0),
    signedOut: statuses.filter((s) => s.signed_out).map((s) => s.account),
    reload,
  };
}
