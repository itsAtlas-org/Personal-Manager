// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mail with somebody (#1506), for their timeline: the conversations they are in, found by the addresses on
// their record, while the one switch for it is on. It is read out of PM's copy of the mailboxes each time and
// kept nowhere, so a mail that is gone leaves no line.

import { useCallback, useEffect, useRef, useState } from "react";
import { mailWithPerson, onMailChanged, showMailWithPeople } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { MailAfter, MailWith, Person } from "../../lib/types";

/** How long after a notice before PM's copy is read again: a sync sends many. */
const REFRESH_DELAY_MS = 500;

interface Read {
  of: string;
  shown: boolean;
  entries: MailWith[];
  next: MailAfter | null;
}

export interface PersonMail {
  /** There is a mailbox and an address to look for, so the switch means something. */
  offered: boolean;
  shown: boolean;
  entries: readonly MailWith[];
  more: boolean;
  /** One more page. */
  loadMore: () => Promise<void>;
  /** Mail on everybody's page, or on nobody's. Throws what PM said if it couldn't. */
  show: (on: boolean) => Promise<void>;
}

/** Nothing is asked for somebody with no address, for somebody in Trash and for the person themselves. */
export function usePersonMail(person: Person): PersonMail {
  const addresses =
    person.trashed_at !== null || person.is_me === true
      ? ""
      : person.details
          .filter((d) => d.kind === "email")
          .map((d) => d.value)
          .join("\n");
  // Whose mail, by which addresses: another one added is another question.
  const key = addresses === "" ? "" : `${person.id}\n${addresses}`;
  const [read, setRead] = useState<Read | null>(null);
  const asked = useRef({ n: 0, pages: 1 });

  const ask = useCallback(
    async (pages: number) => {
      if (key === "") return;
      const n = ++asked.current.n;
      const id = Number(key.slice(0, key.indexOf("\n")));
      const entries: MailWith[] = [];
      let after: MailAfter | null = null;
      let got = 0;
      let shown: boolean;
      do {
        const page = await mailWithPerson(id, after);
        if (n !== asked.current.n) return;
        if (!page.linked) return setRead(null);
        shown = page.shown;
        entries.push(...page.entries);
        after = page.next;
        got++;
      } while (after && got < pages);
      asked.current.pages = pages;
      setRead({ of: key, shown, entries, next: after });
    },
    [key],
  );

  useEffect(() => {
    // Beside the record: a read that fails is not worth a message, and the next notice reads it again.
    ask(1).catch(() => {});
    let timer: number | undefined;
    const off = subscribeUntilCleanup(() =>
      onMailChanged(() => {
        window.clearTimeout(timer);
        timer = window.setTimeout(
          () => void ask(asked.current.pages).catch(() => {}),
          REFRESH_DELAY_MS,
        );
      }),
    );
    const latest = asked.current;
    return () => {
      // What is still on its way is another person's by then.
      latest.n++;
      latest.pages = 1;
      window.clearTimeout(timer);
      off();
    };
  }, [ask]);

  const now = key !== "" && read?.of === key ? read : null;
  return {
    offered: now !== null,
    shown: now?.shown ?? false,
    entries: now?.entries ?? [],
    more: now?.next != null,
    loadMore: () => ask(asked.current.pages + 1),
    show: async (on) => {
      await showMailWithPeople(on);
      await ask(1);
    },
  };
}
