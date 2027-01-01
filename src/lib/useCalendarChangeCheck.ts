// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Between full syncs, changes made in Google show within about half a minute (#884, F3), or ten seconds
// while the window shows a calendar, and changes made in iCloud within about two minutes: while the window is on screen, a cheap check asks each
// which calendars changed and fetches only those (the backend spaces checks out and skips while a
// sync runs). Hidden or in the tray it pauses; coming back into view or into focus checks at once.
// The views re-read on `calendar://synced`.
//
// A hook so the pop-out Calendar can run it too: with PM's main window hidden in the tray the pop-out
// may be the only one on screen, and each window pauses on ITS OWN visibility, so main's check would
// not be running for it. Two windows asking is safe: the backend is single-flight and keeps each
// provider's checks apart (Google's at least 7 s, iCloud's 30 s).

import { useEffect, useRef } from "react";
import {
  CHECK_EVERY_MS,
  ICLOUD_CHECK_EVERY_MS,
  LOOKING_CHECK_EVERY_MS,
  nextCheckDelay,
  SAVING_TIMES,
  shouldCheck,
} from "./calendarPoll";
import { checkGoogleCalendars, checkIcloudCalendars } from "./ipc";
import { savesOn } from "./powerSaving";

/** The wait while power is being saved on checks, where it is `every` otherwise. */
const seldomer = (every: number) => (savesOn("checks") ? every * SAVING_TIMES : every);

/**
 * Run the change checks (Google about every 30 s, iCloud about every 2 min) while `enabled` is true.
 *
 * @param looking whether the window shows a calendar: Google is then asked at once, and about every 10 s.
 * @param onTeardown the app's "PM is being erased" subscription (`lib/teardown`), for the window that
 *   has one: it ends the schedule when the wipe starts. The pop-out doesn't pass it, since it is
 *   destroyed before the wipe runs.
 */
export function useCalendarChangeCheck(
  enabled: boolean,
  looking: boolean,
  onTeardown?: (stop: () => void) => () => void,
): void {
  // Not an effect's dependency: opening the Calendar must not begin iCloud's two minutes again.
  const googleEvery = useRef(CHECK_EVERY_MS);
  googleEvery.current = looking ? LOOKING_CHECK_EVERY_MS : CHECK_EVERY_MS;
  const googleNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const schedules = [
      { check: checkGoogleCalendars, every: () => seldomer(googleEvery.current) },
      { check: checkIcloudCalendars, every: () => seldomer(ICLOUD_CHECK_EVERY_MS) },
    ];
    const timers: (ReturnType<typeof setTimeout> | undefined)[] = [];
    const run = async (ask: () => Promise<unknown>) => {
      if (!stopped && shouldCheck(document.visibilityState)) {
        await ask().catch(() => {
          // A provider being unreachable is surfaced by the full sync, not here.
        });
      }
    };
    // One after the other: the backend's checks share the sync's lock, and a check that finds it
    // taken does nothing, so asked together only the first would ever run. Google's goes at once;
    // iCloud's waits for one of Google's still on its way, from the timer as on focus.
    let google: Promise<void> | null = null;
    const ask = (check: () => Promise<unknown>) => {
      if (check === checkGoogleCalendars) {
        const running = run(check);
        // All of Google's still on their way: a later one that found the lock taken ends first.
        const all = google ? Promise.all([google, running]).then(() => {}) : running;
        google = all;
        void all.then(() => {
          if (google === all) google = null;
        });
      } else if (google) {
        void google.then(() => run(check));
      } else {
        void run(check);
      }
    };
    const schedule = (i: number) => {
      const { check, every } = schedules[i];
      timers[i] = setTimeout(
        () => {
          ask(check);
          if (!stopped) schedule(i);
        },
        nextCheckDelay(Math.random(), every()),
      );
    };
    schedules.forEach((_, i) => schedule(i));
    googleNow.current = () => {
      if (stopped) return;
      clearTimeout(timers[0]);
      ask(checkGoogleCalendars);
      schedule(0);
    };
    const check = () => {
      ask(checkGoogleCalendars);
      ask(checkIcloudCalendars);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    const stop = () => {
      stopped = true;
      googleNow.current = null;
      timers.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
    };
    const off = onTeardown?.(stop);
    return () => {
      stop();
      off?.();
    };
  }, [enabled, onTeardown]);
  // After the one above, which it needs, and not at the start: the full sync has just been asked for.
  const looked = useRef(looking);
  useEffect(() => {
    if (looking && !looked.current) googleNow.current?.();
    looked.current = looking;
  }, [looking]);
}
