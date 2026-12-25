// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Ties the drawing to the page: it starts in the page's element once the last view has been read, is told
// each new scene, and tells the store where it went. It starts afresh when the person turns motion on or
// off (the library is told that only at its start) or asks for the picture back.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { prefersReducedMotion } from "../../../../src/kit";
import type { FrameThemeStore } from "../frame/theme";
import { canDraw, downloaded, type MapState, type MapStore } from "../lib/store";
import { palette } from "../map/colors";
import type { MapEngine, StartEngine } from "../map/engine";
import type { Scene } from "../map/style";
import { giveKeyboard, holdsKeyboard } from "./keyboard";

export const useMapState = (store: MapStore): MapState =>
  useSyncExternalStore(store.subscribe, store.get);

/** The system's own wish for less motion, now and whenever it changes. */
const systemCalm = {
  query(): MediaQueryList | null {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)");
    } catch {
      return null;
    }
  },
  get: (): boolean => systemCalm.query()?.matches ?? false,
  subscribe(listener: () => void): () => void {
    const query = systemCalm.query();
    query?.addEventListener("change", listener);
    return () => query?.removeEventListener("change", listener);
  },
};

/** The map is drawn; this computer can't draw it; or it could, and lost the means to. */
export type Picture = "drawn" | "none" | "lost";

export function useMapEngine(store: MapStore, theme: FrameThemeStore, startEngine: StartEngine) {
  const { isReady, status, showAreas, round } = useMapState(store);
  const look = useSyncExternalStore(theme.subscribe, theme.snapshot);
  const isSystemCalm = useSyncExternalStore(systemCalm.subscribe, systemCalm.get);
  // PM's setting from PM's theme, not from the mark the kit leaves on the page (`prefersReducedMotion`): the
  // mark changes a moment after this has run, and nothing would have it run again until the next move.
  const calm = look ? look.reduceMotion || isSystemCalm : prefersReducedMotion();
  const holder = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [picture, setPicture] = useState<Picture>("drawn");
  const [isFurthest, setIsFurthest] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const current = useCallback(() => engine.current, []);
  /** The person asked for the picture, and hasn't got an answer yet. */
  const hasAsked = useRef(false);
  /** How often in a row that was no use. */
  const [failures, setFailures] = useState(0);
  /** The keyboard was on the map that was taken down: the next one gets it. */
  const hadKeyboard = useRef(false);

  const scene = useMemo<Scene>(
    () => ({
      colors: palette(look?.vars ?? {}),
      textScale: look?.textScale ?? 1,
      hasData: canDraw(status),
      areas: status && showAreas ? downloaded(status) : [],
    }),
    [look, status, showAreas],
  );
  const latest = useRef(scene);

  useEffect(() => {
    latest.current = scene;
    engine.current?.show(scene);
  }, [scene]);

  useEffect(() => {
    const container = holder.current;
    if (!isReady || !container) return;
    let started: MapEngine;
    try {
      started = startEngine({
        container,
        view: store.get().view,
        scene: latest.current,
        calm,
        desk: store.desk,
        events: {
          moved: (view, furthest) => {
            store.moved(view);
            setIsFurthest(furthest);
          },
          settled: (zoom) => store.settled(started.bounds(), zoom),
          lost: () => setPicture("lost"),
          back: () => setPicture("drawn"),
        },
      });
    } catch {
      setPicture("none");
      if (hasAsked.current) setFailures((n) => n + 1);
      hasAsked.current = false;
      return;
    }
    engine.current = started;
    setPicture("drawn");
    setIsFurthest(started.isFurthest());
    setFailures(0);
    hasAsked.current = false;
    if (hadKeyboard.current) giveKeyboard(current);
    hadKeyboard.current = false;
    return () => {
      hadKeyboard.current = holdsKeyboard(container);
      engine.current = null;
      started.destroy();
    };
  }, [store, startEngine, isReady, calm, attempt, current]);

  // What the map is drawn from changed, or the person asked for what failed once more.
  const drawnRound = useRef(round);
  useEffect(() => {
    if (drawnRound.current === round) return;
    drawnRound.current = round;
    engine.current?.reload();
  }, [round]);

  const drawAgain = useCallback(() => {
    hasAsked.current = true;
    setAttempt((n) => n + 1);
  }, []);
  return { holder, engine: current, picture, isFurthest, failures, drawAgain };
}
