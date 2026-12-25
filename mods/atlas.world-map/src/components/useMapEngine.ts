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

export const useMapState = (store: MapStore): MapState =>
  useSyncExternalStore(store.subscribe, store.get);

/** The map is drawn; this computer can't draw it; or it could, and lost the means to. */
export type Picture = "drawn" | "none" | "lost";

export function useMapEngine(store: MapStore, theme: FrameThemeStore, startEngine: StartEngine) {
  const { isReady, status, showAreas, round } = useMapState(store);
  const look = useSyncExternalStore(theme.subscribe, theme.snapshot);
  const calm = look?.reduceMotion === true || prefersReducedMotion();
  const holder = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [picture, setPicture] = useState<Picture>("drawn");
  const [attempt, setAttempt] = useState(0);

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
          moved: (view) => store.moved(view),
          settled: () => store.settled(started.bounds(), started.view().zoom),
          lost: () => setPicture("lost"),
          back: () => setPicture("drawn"),
        },
      });
    } catch {
      setPicture("none");
      return;
    }
    engine.current = started;
    return () => {
      engine.current = null;
      started.destroy();
    };
  }, [store, startEngine, isReady, calm, attempt]);

  // What the map is drawn from changed, or the person asked for what failed once more.
  const drawnRound = useRef(round);
  useEffect(() => {
    if (drawnRound.current === round) return;
    drawnRound.current = round;
    engine.current?.reload();
  }, [round]);

  const drawAgain = useCallback(() => {
    setPicture("drawn");
    setAttempt((n) => n + 1);
  }, []);
  const current = useCallback(() => engine.current, []);
  return { holder, engine: current, picture, drawAgain };
}
