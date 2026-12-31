// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The doing behind "Link everything at once" (Everything.tsx draws it).

import { useCallback, useEffect, useState } from "react";
import type { SignInCompany } from "../../lib/everything";
import {
  accountsNotEverything,
  linkGoogleEverything,
  linkMicrosoftEverything,
  syncCalendar,
} from "../../lib/ipc";
import type { AccountLeft, AccountService, LinkedEverything } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";

/** The one page, and what it came to. `onLinked`: the blocks of each service read their accounts again. */
export function useEverything(company: SignInCompany, onLinked: () => unknown) {
  const { busy, error, run } = useBusyRun();
  const [came, setCame] = useState<LinkedEverything | null>(null);
  const settle = useCallback(
    async (out: LinkedEverything) => {
      setCame(out);
      // Linking lists the calendars; their events come with a sync, which nobody waits for here.
      if (out.services.some((s) => s.service === "calendar" && s.came !== "not"))
        void syncCalendar().catch(() => {});
      await onLinked();
    },
    [onLinked],
  );
  const link = (services: AccountService[], email?: string) =>
    run(email ?? "new", async () => {
      setCame(null);
      await settle(
        company === "Google"
          ? await linkGoogleEverything(services, { email })
          : await linkMicrosoftEverything(services, email),
      );
    });
  return { busy, error, came, link, settle, clear: () => setCame(null) };
}
export type Everything = ReturnType<typeof useEverything>;

/** The accounts of a company that don't let PM do everything yet. Read again when `signal` changes, and when
 *  PM's window comes back to the front, as it does after a page in the browser. */
export function useAccountsLeft(company: SignInCompany, signal: unknown): AccountLeft[] {
  const [left, setLeft] = useState<AccountLeft[]>([]);
  useEffect(() => {
    let live = true;
    const read = () =>
      void accountsNotEverything()
        .then((all) => {
          if (live && Array.isArray(all))
            setLeft(all.filter((a) => a.company === company.toLowerCase()));
        })
        // It is an offer, not a state: without an answer it just isn't made.
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [company, signal]);
  return left;
}
