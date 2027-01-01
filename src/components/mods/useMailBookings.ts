// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Looking for bookings in the person's mail, from their press on. PM asks the mailbox for the mails that look
// like one, a few at a time, so it can say how far it is and be told to stop. The person can tick that it should look
// each time the list opens (INVARIANTS.md I-47): that is theirs to say, and no mod's.

import { useEffect, useRef, useState } from "react";

import { mailLookForBookings } from "../../lib/ipc";
import { lookInMailAlways, setLookInMailAlways } from "../../lib/mailPrefs";
import type { MailBookingsLook } from "../../lib/modsTypes";

/** After so many mails it waits to be asked again: more than a minute's worth. */
export const LOOKS_A_PRESS = 150;

export interface MailBookings {
  /** What came of it up to now, or null before the first answer. */
  look: MailBookingsLook | null;
  looking: boolean;
  /** The accounts that didn't answer in this look. */
  stopped: MailBookingsLook["stopped"];
  wrong: string | null;
  /** Whether it looks each time the list opens. */
  always: boolean;
  start: () => void;
  stop: () => void;
  setAlways: (always: boolean) => void;
}

export function useMailBookings(): MailBookings {
  const [look, setLook] = useState<MailBookingsLook | null>(null);
  const [looking, setLooking] = useState(false);
  const [stopped, setStopped] = useState<MailBookingsLook["stopped"]>([]);
  const [wrong, setWrong] = useState<string | null>(null);
  /** The look that goes on, if any. Another one, or none, and it ends. */
  const run = useRef(0);

  const [always, putAlways] = useState(lookInMailAlways);

  const stop = () => {
    run.current += 1;
    setLooking(false);
  };

  const start = () => {
    const mine = (run.current += 1);
    setLooking(true);
    setStopped([]);
    setWrong(null);
    void (async () => {
      const silent: MailBookingsLook["stopped"] = [];
      let first: number | null = null;
      let last = -1;
      try {
        for (;;) {
          const now = await mailLookForBookings(silent.map((s) => s.source));
          if (run.current !== mine) return;
          silent.push(...now.stopped);
          first ??= now.looked;
          setLook(now);
          setStopped([...silent]);
          const isStuck = now.stopped.length === 0 && now.looked === last;
          if (now.looked >= now.of || isStuck || now.looked - first >= LOOKS_A_PRESS) break;
          last = now.looked;
        }
      } catch (e) {
        if (run.current !== mine) return;
        setWrong(String(e));
      }
      setLooking(false);
    })();
  };

  useEffect(() => {
    if (always) start();
    return () => {
      run.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as the list opens
  }, []);

  const setAlways = (on: boolean) => {
    putAlways(on);
    setLookInMailAlways(on);
    if (on && look === null && !looking) start();
  };

  return { look, looking, stopped, wrong, always, start, stop, setAlways };
}
