// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one daily briefing, shared by every surface that shows it.
//
// The briefing used to belong to the Focus tab, held in a module-scope cache there. That was fine
// while Focus was its only reader. It stops being fine the moment a second surface exists, because
// the Sidebar renders in EVERY view: a sidebar panel and the Focus card are mounted AT THE SAME TIME
// whenever the user is on Focus. Two independent copies of the old logic would each run its own
// mount effect, each call `getDailyBriefing()`, and each hit the "if stale, regenerate" branch —
// two model calls, two usage-log rows, and a last-write-wins race on the stored keys that can pair
// an OLDER body with a NEWER timestamp. A Refresh clicked in one surface also wouldn't reach the
// other, because the module cache was only read in a `useState` initialiser.
//
// So this is a provider, mirroring `reader.tsx`: one piece of state, one in-flight latch, one set of
// subscribers. Every surface renders `<Briefing>` against `useBriefing()` and they cannot disagree.
//
// This latch covers ONE webview. Since #540 the same guarantee holds ACROSS windows — the backend
// command is single-flighted too — so the two are layered rather than duplicated: this one keeps a
// window's own surfaces in step and drives their shared busy state, and the backend one stops the
// main window, the always-on-top window and the schedulers from overlapping.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { DailyBriefing, Planning } from "./types";
import {
  getDailyBriefing,
  onBriefingUpdated,
  onPlanning,
  refreshDailyBriefing,
  syncDailyBriefing,
} from "./ipc";
import { say } from "../kit/lib/words";

interface BriefingState {
  /** The current briefing, or null before the first load (and if the load failed). */
  briefing: DailyBriefing | null;
  /** True while a regeneration is in flight — drives every surface's Refresh affordance at once. */
  busy: boolean;
  /** How far the assistant is with the day's plan, while it makes one, whoever asked for it. */
  planning: Planning | null;
  /** Regenerate from the current projects, flags and calendar. Best-effort: a missing key or a model
   *  hiccup leaves the previous briefing in place. Concurrent calls share the one in-flight request
   *  rather than starting a second model call. */
  refresh: () => Promise<void>;
  /** Why the last Refresh the USER clicked failed, in the backend's own words; null otherwise. Set
   *  only by {@link requestRefresh}: the automatic runs and the post-flag refresh stay silent, as
   *  the briefing is optional and an hourly check must not manufacture an error nobody asked for. */
  error: string | null;
  /** The Refresh button's call: clears the old message, regenerates, and shows (and returns) the
   *  failure if there is one. Resolves to null on success. */
  requestRefresh: () => Promise<string | null>;
}

/** The backend rejects with a bare string (`Error` serialises to its message); anything else is an
 *  `Error` from the bridge, or something we have no words for. */
function failureText(e: unknown): string {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : "";
  return text.trim() || say("Something went wrong.");
}

const BriefingContext = createContext<BriefingState | null>(null);

export function BriefingProvider({
  children,
  autoRefresh = true,
}: {
  children: ReactNode;
  /** Whether this provider runs the launch check. The main window's provider owns it; the
   *  always-on-top window passes false and simply follows `briefing://updated`. Since #540 a second
   *  check would be harmless (the backend folds it into the running one), but a small side window
   *  has no business deciding when the model runs -- it shows what the app decided. */
  autoRefresh?: boolean;
}) {
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planning, setPlanning] = useState<Planning | null>(null);

  // These calls resolve after the user may have navigated away or the app may have unmounted; don't
  // write state then. Re-armed on mount because StrictMode double-invokes effects in dev
  // (mount → unmount → mount) and a flag left false would silently drop every later write.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => void (aliveRef.current = false);
  }, []);

  // The single-flight latch. Held as the in-flight PROMISE rather than a boolean so a second caller
  // awaits the same regeneration instead of returning early while the first is still running — which
  // matters for `onFlagResolved`, whose `Promise.all` must not resolve before the briefing lands.
  // Assigned BEFORE the first await, so StrictMode's double mount cannot slip a second call past it.
  const inFlight = useRef<Promise<string | null> | null>(null);

  // `force` separates the user asking (the Refresh button, always regenerates) from the app
  // checking (the launch check, which regenerates only if the facts moved). Both go through the
  // one latch, and the backend applies the same distinction again across windows.
  //
  // Resolves to why a FORCED run failed (null on success, and always null unforced): a failure
  // keeps the previous briefing either way, but only a forced one is worth telling anyone about.
  // Whether to SHOW it is the caller's call — `refresh` (after a flag is resolved) drops it,
  // `requestRefresh` (the button) shows it.
  const run = useCallback((force: boolean) => {
    if (inFlight.current) return inFlight.current;
    setBusy(true);
    const started = (async (): Promise<string | null> => {
      try {
        const next = force ? await refreshDailyBriefing() : await syncDailyBriefing();
        if (aliveRef.current) setBriefing(next);
        return null;
      } catch (e) {
        // Keep whatever we have — the briefing is optional.
        return force ? failureText(e) : null;
      } finally {
        inFlight.current = null;
        if (aliveRef.current) setBusy(false);
      }
    })();
    inFlight.current = started;
    return started;
  }, []);

  const refresh = useCallback(async () => void (await run(true)), [run]);

  const requestRefresh = useCallback(async () => {
    setError(null);
    const failed = await run(true);
    if (aliveRef.current) setError(failed);
    return failed;
  }, [run]);

  // Load the stored briefing once at app scope, then run the LAUNCH CHECK: the backend rebuilds the
  // facts and regenerates only if they differ from the ones the stored briefing was written from.
  // That covers the app having been closed for a day (dates move, so the facts move) without
  // spending a model call on a relaunch five minutes later. Runs here instead of per-surface, so
  // turning a surface on or off never triggers one either.
  useEffect(() => {
    void (async () => {
      try {
        // Paint the stored briefing first — the check may take a model call's worth of seconds.
        const stored = await getDailyBriefing();
        if (!aliveRef.current) return;
        setBriefing(stored);
        // One that began before this window was there.
        setPlanning(stored.planning ?? null);
        if (autoRefresh) void run(false);
      } catch {
        /* the briefing is optional — every surface renders without it */
      }
    })();
  }, [run, autoRefresh]);

  // Follow regenerations this provider didn't start: the hourly scheduler, an inputs-changed nudge
  // (calendar sync, milestone edit, flag resolved), or a Refresh clicked in the OTHER window. The
  // event carries no payload deliberately — every listener re-reads, so nobody renders a briefing
  // assembled from a stale event.
  useEffect(() => {
    const pending = onBriefingUpdated(() => {
      void getDailyBriefing()
        .then((next) => {
          if (!aliveRef.current) return;
          setBriefing(next);
          setPlanning(next.planning ?? null);
          // A fresh briefing has landed, so "couldn't refresh" is no longer the news.
          setError(null);
        })
        .catch(() => {
          /* optional, as everywhere else */
        });
    });
    return () => void pending.then((un) => un()).catch(() => {});
  }, []);

  // The making of a plan, step by step.
  useEffect(() => {
    const pending = onPlanning((now) => {
      if (aliveRef.current) setPlanning(now);
    });
    return () => void pending.then((un) => un()).catch(() => {});
  }, []);

  return (
    <BriefingContext.Provider value={{ briefing, busy, planning, refresh, error, requestRefresh }}>
      {children}
    </BriefingContext.Provider>
  );
}

/** Where the plan is, for a page that is also drawn without the provider. */
export const usePlanning = (): Planning | null => useContext(BriefingContext)?.planning ?? null;

export function useBriefing(): BriefingState {
  const ctx = useContext(BriefingContext);
  if (!ctx) throw new Error("useBriefing must be used within <BriefingProvider>");
  return ctx;
}
