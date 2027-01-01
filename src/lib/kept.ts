// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, useContext, useEffect } from "react";

/** What the pages of Settings last read, for as long as Settings is open. A page is drawn anew each time
 *  it is opened and asks PM for everything again; without this it was empty until the answers were there,
 *  a second or more while PM is busy. Null outside Settings. */
export const KeptAnswers = createContext<Map<string, unknown> | null>(null);

/** What a page last read under this name, to begin from: `useState(useLastRead("voice", null))`. The page
 *  still asks again, so what it shows is never older than that one answer. */
export function useLastRead<T>(name: string, initial: T): T {
  const kept = useContext(KeptAnswers);
  return kept?.has(name) ? (kept.get(name) as T) : initial;
}

/** Keep what a page has read, for its next opening. Not for what somebody typed or opened, nor a secret. */
export function useKeepRead(name: string, value: unknown): void {
  const kept = useContext(KeptAnswers);
  useEffect(() => {
    kept?.set(name, value);
  }, [kept, name, value]);
}
