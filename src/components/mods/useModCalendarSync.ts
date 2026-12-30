// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's list in the person's Google Calendar (#1405): the one file that may ask PM to write it
// (INVARIANTS.md I-22; ESLint and `scripts/check-calendar-write-fence.mjs` hold the wrappers to it). PM's own
// window (SyncCalendarWindow.tsx) turns it on and off through `useModCalendarSync`, and the main window keeps
// it going through `useModCalendarSyncRuns`. No mod can ask: a mod only leaves its list with PM.

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  checkGoogleCalendars,
  modCalendarSyncView,
  onCalendarSynced,
  onModCalendarSyncDue,
  runModCalendarSync,
  turnOffModCalendarSync,
  turnOnModCalendarSync,
} from "../../lib/ipc";
import type { ModCalendarSyncView } from "../../lib/modsTypes";
import { subscribeUntilCleanup } from "../../lib/subscribe";

/** After a mod's list changed, so that several changes in a row are sent as one. */
export const DUE_AFTER_MS = 3_000;
/** The least between two looks that a sync of PM's calendars asks for, and the first one after the start. */
export const LOOK_EVERY_MS = 10 * 60_000;
export const FIRST_LOOK_MS = 30_000;

/** What was written is Google's: PM reads it from there, as it does everything on the Calendar. */
const readBack = () => void checkGoogleCalendars().catch(() => {});

/** Keep every list that is on and Google Calendar together, while `enabled`: soon after a mod's list changed,
 *  and now and then after PM read the calendars, which is how a change made in Google is noticed. For the
 *  main window alone. `onTeardown`: the app's "PM is being erased" subscription. */
export function useModCalendarSyncRuns(
  enabled: boolean,
  onTeardown?: (stop: () => void) => () => void,
): void {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let at = Infinity;
    let last = 0;
    const run = async () => {
      timer = undefined;
      at = Infinity;
      last = Date.now();
      // What went wrong is kept with the sync and shown in its window.
      if (await runModCalendarSync(null, false).catch(() => false)) readBack();
    };
    /** Run in `ms`, or sooner when that is planned already. */
    const plan = (ms: number) => {
      const when = Date.now() + ms;
      if (stopped || when >= at) return;
      clearTimeout(timer);
      at = when;
      timer = setTimeout(() => void run(), ms);
    };
    plan(FIRST_LOOK_MS);
    const offs = [
      subscribeUntilCleanup(() => onModCalendarSyncDue(() => plan(DUE_AFTER_MS))),
      subscribeUntilCleanup(() =>
        onCalendarSynced(() => plan(Math.max(DUE_AFTER_MS, last + LOOK_EVERY_MS - Date.now()))),
      ),
    ];
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      offs.forEach((off) => off());
    };
    const off = onTeardown?.(stop);
    return () => {
      stop();
      off?.();
    };
  }, [enabled, onTeardown]);
}

export interface ModCalendarSync {
  /** Null until it has been read. */
  view: ModCalendarSyncView | null;
  /** The calendar being looked at, "" for none. */
  calendar: string;
  choose: (id: string) => void;
  /** Something is on its way. */
  busy: boolean;
  /** What went wrong, in words. */
  wrong: string | null;
  /** Answers whether it is on: not when the list had changed since it was shown. */
  turnOn: (own: string[]) => Promise<boolean>;
  run: (yes: boolean) => Promise<void>;
  /** Answers whether it is off: not while an event is still in the calendar. */
  turnOff: (remove: boolean) => Promise<boolean>;
}

/** What PM's window for the list of `modId` shows and does. */
export function useModCalendarSync(modId: string): ModCalendarSync {
  const [view, setView] = useState<ModCalendarSyncView | null>(null);
  const [calendar, setCalendar] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  /** Read again, after something was done. */
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let over = false;
    modCalendarSyncView(modId, calendar || null).then(
      (found) => {
        if (over) return;
        setView(found);
        const open = found.calendars.filter((c) => c.blocked === null);
        if (found.on === null && calendar === "" && open.length === 1) setCalendar(open[0].id);
      },
      (e: unknown) => {
        if (!over) setWrong(String(e));
      },
    );
    return () => {
      over = true;
    };
  }, [modId, calendar, again]);

  /** Do `work`, then read again whatever came of it. */
  const during = useCallback(async <T>(work: () => Promise<T>, failed: T): Promise<T> => {
    setBusy(true);
    setWrong(null);
    try {
      const done = await work();
      readBack();
      return done;
    } catch (e) {
      setWrong(String(e));
      return failed;
    } finally {
      setBusy(false);
      setAgain((n) => n + 1);
    }
  }, []);

  const digest = view?.digest ?? "";
  return useMemo(
    () => ({
      view,
      calendar,
      choose: (id) => {
        setWrong(null);
        setCalendar(id);
      },
      busy,
      wrong,
      turnOn: (own) => during(() => turnOnModCalendarSync(modId, calendar, digest, own), false),
      run: (yes) =>
        during(async () => {
          await runModCalendarSync(modId, yes);
        }, undefined),
      turnOff: (remove) => during(() => turnOffModCalendarSync(modId, remove), false),
    }),
    [view, calendar, busy, wrong, digest, modId, during],
  );
}
