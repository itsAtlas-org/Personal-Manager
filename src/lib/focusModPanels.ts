// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The panels mods put on Focus (#1309). PM reads them from the lines each mod last sent
// (`focus_panels`), so no mod runs for it: on mount, when the window regains focus, and whenever PM says
// a mod sent its lines, arrived, left, was paused or resumed.

import { useEffect, useState } from "react";
import { focusPanels, onFocusPanelsChanged } from "./ipc";
import { MOD_ID, modTabLabel } from "./nav";
import { subscribeUntilCleanup } from "./subscribe";
import type { FocusModPanel } from "./types";

interface ModPanels {
  panels: readonly FocusModPanel[];
  /** The first read came back, or failed. Before it, nobody knows whether there are any. */
  loaded: boolean;
}

// Last-good, in module scope, so returning to the tab doesn't draw it without them first. Another vault
// is another page load.
let cached: ModPanels = { panels: [], loaded: false };

/** Kept fresh while mounted; a failed read keeps the last good panels. One read is on its way at a time,
 *  and one more follows it however many changes came meanwhile (`useCalendarOverlays` says why). */
export function useFocusModPanels(): ModPanels {
  const [state, setState] = useState(cached);
  useEffect(() => {
    let alive = true;
    let reading = false;
    let again = false;
    const read = async () => {
      let next: ModPanels;
      try {
        const got = await focusPanels();
        next = {
          loaded: true,
          // An id the page couldn't keep a place for has no panel. The names are the mods' own words:
          // cleaned and cut as their tabs' are.
          panels: got
            .filter((p) => MOD_ID.test(p.mod_id))
            .map((p) => ({
              ...p,
              label: modTabLabel(p.label, ""),
              tab: p.tab === null ? null : modTabLabel(p.tab, p.label),
            })),
        };
      } catch {
        next = { ...cached, loaded: true };
      }
      if (!alive) return;
      cached = next;
      setState(next);
    };
    const refresh = async () => {
      again = true;
      if (reading) return;
      reading = true;
      while (again && alive) {
        again = false;
        await read();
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
  }, []);
  return state;
}
