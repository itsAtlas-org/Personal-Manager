// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";

import { getSettings, onRouteChanged } from "./ipc";
import type { Settings } from "./types";

/** Keeps the app's settings snapshot current when a model list or a row's health changes
 *  (`route://changed`: a chat or background walk that marked rows not working, or a list edit), and
 *  when the window comes back to the front.
 *  The sidebar footer's model name and "+N" are read from that snapshot (`footerRow`), and `useRoutes`
 *  is mounted only inside Settings and onboarding, so without this the footer waited for Settings to
 *  be opened and closed.
 *
 *  A settings-only re-read: it calls `setSettings` and nothing else. The full `refreshSettings` also
 *  sets help mode from the stored value, which could undo a toggle whose write has not landed yet.
 *  Reads are coalesced: one is in flight at a time, and any number of events that arrive meanwhile
 *  cost exactly one more read when it lands. A failing local-first route emits an event per walk, so
 *  a 200-document run would otherwise be 200 settings reads, each taking the DB mutex and probing the
 *  keychain. Being serial, a slow older answer can never overwrite a newer one. */
export function useSettingsOnRouteChange(setSettings: (s: Settings) => void): void {
  const set = useRef(setSettings);
  set.current = setSettings;

  useEffect(() => {
    let gone = false;
    let inFlight = false;
    let dirty = false;
    const reread = () => {
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      dirty = false;
      const done = (s?: Settings) => {
        inFlight = false;
        if (gone) return;
        if (s) set.current(s);
        // A failed read leaves the footer as it was; the next event or Settings close reads again.
        if (dirty) reread();
      };
      getSettings().then(done, () => done());
    };
    // The route's terms in the snapshot (the chat chip's and the footer's "free" or "paused") are
    // worked out from the system's time zone, which moves with no event at all (#1201). Coming back
    // to the window reads them again.
    window.addEventListener("focus", reread);
    let off: (() => void) | undefined;
    try {
      void Promise.resolve(onRouteChanged(reread))
        .then((un) => {
          if (gone) un();
          else off = un;
        })
        .catch(() => {});
    } catch {
      /* no event bridge: the footer still catches up when Settings closes */
    }
    return () => {
      gone = true;
      window.removeEventListener("focus", reread);
      off?.();
    };
  }, []);
}
