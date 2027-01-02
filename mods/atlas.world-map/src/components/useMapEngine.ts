// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Ties the drawing to the page: it starts in the page's element once the last view has been read, is told
// each new scene, and tells the store where it went. It starts afresh when the person turns motion on or
// off (the library is told that only at its start) or asks for the picture back.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { prefersReducedMotion } from "../../../../src/kit";
import type { FrameThemeStore } from "../frame/theme";
import { downloaded, showsTravels, type MapState, type MapStore } from "../lib/store";
import type { Spot } from "../lib/people";
import { palette } from "../map/colors";
import type { MapEngine, StartEngine } from "../map/engine";
import { Pins, type Pin } from "../map/pins";
import { drawOwn, drawSaved } from "../map/saved";
import { streetPalette } from "../map/streetColors";
import type { Scene } from "../map/style";
import { drawTravels } from "../map/travels";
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

const pinWith = (n: number, pins: readonly Pin[]): Pin | undefined =>
  pins.find(({ members }) => members.includes(n));

export interface People {
  /** The places to put on the map. */
  spots: readonly Spot[];
  /** The number of the one whose card is open. */
  chosen: number | null;
  /** The person pressed on a pin, given by the numbers of the places in it, or beside them all. */
  onPicked: (members: readonly number[] | null) => void;
}

export interface SavedPins {
  /** The number of the saved place whose card is open. */
  chosenSaved: number | null;
  /** The person pressed on one, or beside them all. */
  onPickedSaved: (n: number | null) => void;
  /** The same for their own places. */
  chosenOwn: number | null;
  onPickedOwn: (n: number | null) => void;
}

export function useMapEngine(
  store: MapStore,
  theme: FrameThemeStore,
  startEngine: StartEngine,
  {
    spots,
    chosen,
    onPicked,
    chosenSaved,
    onPickedSaved,
    chosenOwn,
    onPickedOwn,
  }: People & SavedPins,
) {
  const state = useMapState(store);
  const { isReady, status, showAreas, look: drawnAs, round } = state;
  const { travels: known, showRoutes, showSpots, year } = state;
  const { saved: places, showSaved, savedList, own: ownPlaces } = state;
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

  const picked = useRef({ onPicked, onPickedSaved, onPickedOwn });
  useEffect(() => {
    picked.current = { onPicked, onPickedSaved, onPickedOwn };
  }, [onPicked, onPickedSaved, onPickedOwn]);

  /** How many whole steps in the map is, which is what the pins are grouped by. */
  const [step, setStep] = useState(0);
  const textScale = look?.textScale ?? 1;
  const pins = useMemo(() => new Pins(spots, textScale), [spots, textScale]);

  const colors = useMemo(
    () =>
      drawnAs === "streets"
        ? streetPalette(look?.vars ?? {})
        : { colors: palette(look?.vars ?? {}), streets: null },
    [look, drawnAs],
  );
  const travels = useMemo(
    () =>
      known && showsTravels({ showRoutes, showSpots })
        ? drawTravels(known, { showRoutes, showSpots, year }, step)
        : null,
    [known, showRoutes, showSpots, year, step],
  );
  const saved = useMemo(
    () => (showSaved && places.length > 0 ? drawSaved(places, savedList, chosenSaved) : null),
    [showSaved, places, savedList, chosenSaved],
  );
  const own = useMemo(
    () => (ownPlaces && ownPlaces.length > 0 ? drawOwn(ownPlaces, chosenOwn) : null),
    [ownPlaces, chosenOwn],
  );
  const scene = useMemo<Scene>(
    () => ({
      ...colors,
      textScale,
      hasData: status !== null,
      areas: status && showAreas ? downloaded(status) : [],
      travels,
      saved,
      own,
      pins: pins.at(step),
      chosen,
    }),
    [colors, textScale, status, showAreas, travels, saved, own, pins, step, chosen],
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
          stepped: (next) => {
            store.stepped(next);
            setStep(next);
          },
          picked: (n) => {
            const pin = n === null ? null : pinWith(n, latest.current.pins);
            // A pin that went in this very moment is as good as none.
            picked.current.onPicked(pin?.members ?? null);
          },
          pickedSaved: (n) => picked.current.onPickedSaved(n),
          pickedOwn: (n) => picked.current.onPickedOwn(n),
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
  return { holder, engine: current, picture, isFurthest, failures, drawAgain, pins, step };
}
