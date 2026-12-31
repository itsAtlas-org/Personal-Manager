// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the People tab, the record and the dialogs know about Google, iCloud and Outlook Contacts: the linked
// accounts (and whether each is sending), each account's sync state and the "Changes to check" list. All
// three reads are the store's and the sync's own memory: no network. The People tab can unmount, so
// this reads on mount and again on `people://changed` (every answer, every sync pass and every write
// announces it). A failed read keeps what was there; a reply older than the newest request is dropped.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  contactsGoogleStatus,
  contactsSyncStatus,
  listContactsChangesToCheck,
  onPeopleChanged,
} from "../../lib/ipc";
import { canSendTo } from "../../lib/contactsProvider";
import { isSending, sendGate } from "../../lib/contactsWords";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { ContactChange, ContactsAccount, ContactsSyncStatus, Person } from "../../lib/types";

const REFRESH_DELAY_MS = 300;
/** How soon to read again while an account is mid-pass, and how many such reads at most (about 4 min). */
const SYNC_RECHECK_MS = 2000;
const MAX_SYNC_RECHECKS = 120;
/** When the two extra reads after a link or Sync now run: the first read can land before the pass has
 *  started, and a pass that changes nothing announces nothing. Two, never a loop. */
export const SETTLING_READS_MS = [3000, 10_000];

/** An account by its identity: two providers can hold one address. */
export interface AccountRef {
  provider: string;
  email: string;
}

export interface ContactsState {
  accounts: ContactsAccount[];
  statuses: ContactsSyncStatus[];
  changes: ContactChange[];
  /** The first read has landed (or failed): until then nothing is offered. */
  loaded: boolean;
  /** The accounts have never been read, so having none here says nothing. */
  unread?: boolean;
  /** The accounts PM is sending for now: where the Add, import and delete ticks may go. */
  sending: AccountRef[];
  /** Whether PM is sending for this account. */
  isSendingFor: (provider: string, acct: string) => boolean;
  reload: () => void;
  /** [`reload`], then two more reads a few seconds on: for after a link or Sync now, whose pass starts
   *  in the background and, changing nothing, announces nothing. */
  reloadSettling: () => void;
}

/** The accounts PM keeps in sync, sending or not: a person is in each of them, or isn't. (One copied once
 *  or no longer syncing holds nobody PM could speak for.) */
export const keptInSync = (contacts: Pick<ContactsState, "accounts">) =>
  contacts.accounts.filter((a) => a.mode === "live");

/** Whether a record has anything to put under Sources: a link of any kind, or an account the person
 *  could be added to (nobody in Trash is added to one, and nobody to one PM only reads). */
export const sourcesWorthShowing = (
  person: Pick<Person, "sources">,
  contacts: ContactsState,
  trashed: boolean,
) =>
  person.sources.length > 0 ||
  (!trashed && keptInSync(contacts).some((a) => canSendTo(a.provider)));

/** The addresses of one provider's accounts that PM is sending for, for a screen that offers one
 *  provider's accounts. */
export const sendingAddresses = (contacts: Pick<ContactsState, "sending">, provider: string) =>
  contacts.sending.filter((a) => a.provider === provider).map((a) => a.email);

/** The status line of an account, if the sync has reported one. */
export const statusOf = (
  statuses: readonly ContactsSyncStatus[],
  a: { provider: string; email: string },
) => statuses.find((s) => s.provider === a.provider && s.account === a.email);

/** What an account waits for before PM sends for it, by its address. */
export const gateOf = (
  contacts: Pick<ContactsState, "accounts" | "statuses">,
  provider: string,
  email: string,
) =>
  sendGate(
    contacts.accounts.find((a) => a.provider === provider && a.email === email),
    statusOf(contacts.statuses, { provider, email }),
  );

/** No Google Contacts at all: what a screen that was handed nothing draws with. */
export const NO_CONTACTS: ContactsState = {
  accounts: [],
  statuses: [],
  changes: [],
  loaded: false,
  sending: [],
  isSendingFor: () => false,
  reload: () => {},
  reloadSettling: () => {},
};

export function useContactsState(watch?: unknown): ContactsState {
  const [accounts, setAccounts] = useState<ContactsAccount[]>([]);
  const [statuses, setStatuses] = useState<ContactsSyncStatus[]>([]);
  const [changes, setChanges] = useState<ContactChange[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [everRead, setEverRead] = useState(false);
  const sent = useRef(0);

  const reload = useCallback(() => {
    const n = ++sent.current;
    void Promise.allSettled([
      contactsGoogleStatus(),
      contactsSyncStatus(),
      listContactsChangesToCheck(),
    ]).then(([a, s, c]) => {
      if (n !== sent.current) return;
      if (a.status === "fulfilled" && Array.isArray(a.value)) setAccounts(a.value);
      if (s.status === "fulfilled" && Array.isArray(s.value)) setStatuses(s.value);
      if (c.status === "fulfilled" && Array.isArray(c.value)) setChanges(c.value);
      if (a.status === "fulfilled") setEverRead(true);
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    reload();
  }, [reload, watch]);

  // The extra reads after a link or Sync now; a newer action replaces the ones still waiting.
  const settling = useRef<number[]>([]);
  const clearSettling = useCallback(() => {
    for (const t of settling.current) window.clearTimeout(t);
    settling.current = [];
  }, []);
  const reloadSettling = useCallback(() => {
    reload();
    clearSettling();
    settling.current = SETTLING_READS_MS.map((ms) => window.setTimeout(reload, ms));
  }, [reload, clearSettling]);

  // Gone with the screen: a read still in flight must not set state afterwards, and none waits.
  useEffect(
    () => () => {
      sent.current++;
      clearSettling();
    },
    [clearSettling],
  );

  // A pass that changes nothing announces nothing, so a read that caught an account mid-pass (the
  // first read after a link runs in the background) would keep saying "Syncing…". While some account
  // is syncing, read again shortly: the loop ends the moment none is (and after a bounded number of
  // tries, should a pass never report its end), so nothing polls while nothing happens.
  const rechecks = useRef(0);
  const anySyncing = statuses.some((s) => s.syncing);
  useEffect(() => {
    if (!anySyncing) {
      rechecks.current = 0;
      return;
    }
    if (rechecks.current >= MAX_SYNC_RECHECKS) return;
    const t = window.setTimeout(() => {
      rechecks.current++;
      reload();
    }, SYNC_RECHECK_MS);
    return () => window.clearTimeout(t);
  }, [anySyncing, statuses, reload]);

  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const soon = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(reload, REFRESH_DELAY_MS);
    };
    const off = subscribeUntilCleanup(() => onPeopleChanged(soon));
    return () => {
      off();
      window.clearTimeout(timer.current);
    };
  }, [reload]);

  return useMemo(() => {
    const sending = accounts
      .filter((a) => isSending(a, statusOf(statuses, a)))
      .map((a) => ({ provider: a.provider, email: a.email }));
    return {
      accounts,
      statuses,
      changes,
      loaded,
      unread: loaded && !everRead,
      sending,
      isSendingFor: (provider: string, acct: string) =>
        sending.some((a) => a.provider === provider && a.email === acct),
      reload,
      reloadSettling,
    };
  }, [accounts, statuses, changes, loaded, everRead, reload, reloadSettling]);
}
