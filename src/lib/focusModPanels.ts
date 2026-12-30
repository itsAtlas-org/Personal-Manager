// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What mods put on Focus: their panels (#1309), and the line of the day along the top (#1272), which can
// be PM's own. PM reads them from the lines each mod last sent, so no mod runs for it: on mount, when the
// window regains focus, and whenever PM says a mod sent its lines, arrived, left, was paused or resumed.

import { useEffect, useState } from "react";
import { civilToday } from "./meetings";
import { focusPanels, focusStrip, onFocusPanelsChanged } from "./ipc";
import { MOD_ID, modTabLabel } from "./nav";
import { subscribeUntilCleanup } from "./subscribe";
import type { FocusModPanel, FocusStripLine } from "./types";

interface Kept<T> {
  value: T;
  /** The first read came back, or failed. Before it, nobody knows what there is. */
  loaded: boolean;
}

/** A hook that keeps what `read` gives fresh while mounted, and reads again when its `on` changes; a
 *  failed read keeps the last good one. One read is on its way at a time, and one more follows it however
 *  many changes came meanwhile (`useCalendarOverlays` says why). */
function keptFresh<T>(first: T, read: () => Promise<T>) {
  // Last-good, in module scope, so returning to the tab doesn't draw it without them first. Another
  // vault is another page load.
  let cached: Kept<T> = { value: first, loaded: false };
  return function useKept(on?: string): Kept<T> {
    const [state, setState] = useState(cached);
    useEffect(() => {
      let alive = true;
      let reading = false;
      let again = false;
      const refresh = async () => {
        again = true;
        if (reading) return;
        reading = true;
        while (again && alive) {
          again = false;
          const next = await read().catch(() => cached.value);
          if (!alive) return;
          cached = { value: next, loaded: true };
          setState(cached);
        }
        reading = false;
      };
      const onChange = () => void refresh();
      onChange();
      const stop = subscribeUntilCleanup(() => onFocusPanelsChanged(onChange));
      window.addEventListener("focus", onChange);
      return () => {
        alive = false;
        stop();
        window.removeEventListener("focus", onChange);
      };
    }, [on]);
    return state;
  };
}

/** A mod's own names, cleaned and cut as its tab's is. */
const named = <T extends { label: string; tab: string | null }>(m: T): T => ({
  ...m,
  label: modTabLabel(m.label, ""),
  tab: m.tab === null ? null : modTabLabel(m.tab, m.label),
});

export const useFocusModPanels = keptFresh<readonly FocusModPanel[]>([], async () =>
  // An id the page couldn't keep a place for has no panel.
  (await focusPanels()).filter((p) => MOD_ID.test(p.mod_id)).map(named),
);

const useStripOn = keptFresh<FocusStripLine | null>(null, async () => {
  const got = await focusStrip();
  return got?.line ? { ...got, from: got.from && named(got.from) } : null;
});

/** The line of the day in `zone`, asked for again when tomorrow comes. */
export function useFocusStrip(zone: string | null | undefined): FocusStripLine | null {
  const [day, setDay] = useState(() => civilToday(zone, new Date()));
  useEffect(() => {
    const look = () => setDay(civilToday(zone, new Date()));
    look();
    const id = setInterval(look, 60_000);
    return () => clearInterval(id);
  }, [zone]);
  return useStripOn(day).value;
}
