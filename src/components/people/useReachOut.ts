// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who it is time to be in touch with (#1689), for the People badge and the top of the People tab. PM
// works it out whenever it looks and nothing fires when a day passes, so it is read when the open tab
// changes, when the window gains focus and when People change. A reply that lands after a newer request
// (or after the store closes) is dropped; a failed read keeps the list: it is a hint, never an error.

import { useCallback, useEffect, useRef, useState } from "react";
import { onPeopleChanged, peopleToReach } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { ReachOut } from "../../lib/types";

/** How long after a notice before the list is read again. */
const REFRESH_DELAY_MS = 300;

const NOBODY: ReachOut[] = [];

export function useReachOut(enabled: boolean, view: unknown): ReachOut[] {
  const [people, setPeople] = useState<ReachOut[]>(NOBODY);
  const sent = useRef(0);

  const reload = useCallback(() => {
    const n = ++sent.current;
    peopleToReach()
      .then((list) => {
        if (n === sent.current && Array.isArray(list)) setPeople(list);
      })
      .catch(() => {
        // A hint: keep what was there.
      });
  }, []);

  // Names are not kept behind a lock; the read after it brings them back.
  useEffect(() => {
    if (enabled) return;
    sent.current++;
    setPeople(NOBODY);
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

  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, REFRESH_DELAY_MS);
    };
    const off = subscribeUntilCleanup(() => onPeopleChanged(soon));
    window.addEventListener("focus", reload);
    return () => {
      off();
      window.removeEventListener("focus", reload);
      window.clearTimeout(timer);
    };
  }, [enabled, reload]);

  return people;
}
