// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's data: the mailboxes, the pages of one list, and the reads that keep both in step with
// PM's copy. A reply that lands after a newer question was asked is dropped, so a slow list never
// stands under another folder's name.

import { useCallback, useEffect, useRef, useState } from "react";
import { listMail, mailLists, mailOverview, onMailChanged, syncMailIfDue } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { MailAccount, MailAfter, MailLists, MailRow, MailScope } from "../../lib/types";

/** How long after a notice before PM's copy is read again: a sync sends many. */
const REFRESH_DELAY_MS = 300;

export interface MailWanted {
  scope: MailScope;
  words: string;
  unreadOnly: boolean;
  /** One row for a conversation. */
  stacked: boolean;
}

export function useMailData(wanted: MailWanted) {
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [lists, setLists] = useState<MailLists | null>(null);
  // `of` is the question these rows answer: until it is the one asked, the list is still loading.
  const [list, setList] = useState<{ rows: MailRow[]; next: MailAfter | null; of: string } | null>(
    null,
  );
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const key = JSON.stringify([wanted.scope, wanted.words, wanted.unreadOnly, wanted.stacked]);
  const asked = useRef({ n: 0, pages: 1 });

  const reloadAccounts = useCallback(async () => {
    try {
      setAccounts(await mailOverview());
      setAccountsError(null);
    } catch (e) {
      setAccountsError(String(e));
    }
    // Only numbers beside three names: without them the tab is whole.
    await mailLists().then(setLists, () => {});
  }, []);

  /** Read `pages` pages from the newest, or one more under what is there. */
  const read = useCallback(
    async (pages: number) => {
      const n = ++asked.current.n;
      const [scope, words, unread_only, stacked] = JSON.parse(key) as [
        MailScope,
        string,
        boolean,
        boolean,
      ];
      try {
        const rows: MailRow[] = [];
        let after: MailAfter | null = null;
        let got = 0;
        do {
          const page = await listMail({ scope, words, unread_only, stacked, after });
          if (n !== asked.current.n) return;
          rows.push(...page.rows);
          after = page.next;
          got++;
        } while (after && got < pages);
        asked.current.pages = pages;
        setList({ rows, next: after, of: key });
        setListError(null);
      } catch (e) {
        if (n === asked.current.n) setListError(String(e));
      } finally {
        if (n === asked.current.n) setLoadingMore(false);
      }
    },
    [key],
  );

  useEffect(() => {
    void reloadAccounts();
  }, [reloadAccounts]);
  useEffect(() => {
    void read(1);
    // Whatever was asked before is no longer wanted, nor once the tab is gone.
    const latest = asked.current;
    return () => {
      latest.n++;
    };
  }, [read]);

  // PM's copy moved: read again what is on screen, as far down as it goes.
  const reload = useRef(() => {});
  reload.current = () => {
    void reloadAccounts();
    void read(asked.current.pages);
  };
  useEffect(() => {
    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => reload.current(), REFRESH_DELAY_MS);
    };
    const off = subscribeUntilCleanup(() => onMailChanged(soon));
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, []);

  // Look for new mail on opening the tab and on coming back to the window. The backend does it at
  // most once a minute, and says how it went in the accounts.
  useEffect(() => {
    const nudge = () => void syncMailIfDue().catch(() => {});
    nudge();
    window.addEventListener("focus", nudge);
    return () => window.removeEventListener("focus", nudge);
  }, []);

  const current = list?.of === key ? list : null;
  return {
    accounts,
    accountsError,
    lists,
    rows: current?.rows ?? null,
    more: current?.next != null,
    listError,
    loadingMore,
    loadMore: () => {
      setLoadingMore(true);
      void read(asked.current.pages + 1);
    },
    reloadAccounts,
    /** Read again what is on screen, as far down as it goes. */
    reload: () => Promise.all([reloadAccounts(), read(asked.current.pages)]),
    /** Show a change to mails at once; the next read has it too. */
    patch: (
      ids: readonly number[],
      change: Partial<MailRow> | ((row: MailRow) => Partial<MailRow>),
    ) =>
      setList((l) => {
        const these = new Set(ids);
        const changed = (r: MailRow): MailRow => ({
          ...r,
          ...(these.has(r.id) && (typeof change === "function" ? change(r) : change)),
          ...(r.rest && { rest: r.rest.map(changed) }),
        });
        return l && { ...l, rows: l.rows.map(changed) };
      }),
  };
}
