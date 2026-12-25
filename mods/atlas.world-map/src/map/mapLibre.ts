// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map, drawn by MapLibre GL JS. This is the only file that runs any of it.
//
// What the frame's policy asks for: the library's worker comes from text the build put in the page (the
// frame can fetch nothing), its data comes from the desk (`pmtile:` addresses, never the web), and its
// own buttons, credit and logo are left out, because their pictures are `data:` addresses. The page draws
// its own.

import {
  Map as LibreMap,
  addProtocol,
  removeProtocol,
  setWorkerUrl,
  type VectorTileSource,
} from "maplibre-gl";
import type { Bounds } from "../lib/pm";
import type { MapEngine, StartEngine } from "./engine";
import { withGround } from "./ground";
import { DATA, SCHEME, buildStyle, dataAddress } from "./style";
import type { TileDesk } from "./tiles";
import { CLOSEST_ZOOM, roundView, type View } from "./view";

/** How long the computer has to give its graphics back before the page says that they are gone. After a
 *  sleep it takes a moment. */
export const GRAPHICS_GRACE_MS = 4000;

/** Give the library its worker, as text. The ending makes it a plain script: without it the library asks
 *  for a `data:` one, which the policy refuses. */
export function setMapWorker(code: string): void {
  const file = new Blob([code], { type: "text/javascript" });
  setWorkerUrl(`${URL.createObjectURL(file)}#worker.cjs`);
}

/** There is nothing to draw for a square, whatever the reason. A 404 makes the library draw it from a coarser
 *  one. A square refused with any other error it never asks for again while that is in view, not even when
 *  told that all of the data changed (6.23.1). */
class NothingToDraw extends Error {
  readonly status = 404;
}

const ADDRESS = /\/(\d+)\/(\d+)\/(\d+)$/;

/** Answer the library's requests for data from the desk. Say when one failed, and when one that had failed
 *  is there after all. */
function serve(desk: TileDesk, onFailed: () => void, onMended: () => void): void {
  addProtocol(SCHEME, async ({ url }, { signal }) => {
    const [z, x, y] = (ADDRESS.exec(url) ?? []).slice(1).map(Number);
    const id = { z, x, y };
    const hadFailed = desk.outcome(id) === "failed";
    const square = await desk.want(id, signal);
    if (square.kind === "miss") {
      if (square.why === "failed") onFailed();
      throw new NothingToDraw(`Nothing to draw: ${square.why}.`);
    }
    if (hadFailed) onMended();
    return { data: withGround(square.kind === "data" ? square.data : new ArrayBuffer(0)) };
  });
}

export const startMapLibre: StartEngine = ({ container, view, scene, calm, desk, events }) => {
  let map: LibreMap;
  let isOver = false;
  const report = () => {
    if (!isOver) events.settled(map.getZoom());
  };
  /** Everything is to be asked for again, as soon as nothing is on its way any more. */
  let again = false;
  // The page hears of a failure at once. The library is done only when it has tried every coarser square in
  // turn, and without a network that takes a while. It keeps what it drew instead of a failed square, also
  // while that is out of view, and doesn't ask for the square again: so if the square turns up later, for a
  // closer view, everything is asked for again.
  serve(desk, report, () => (again = true));
  try {
    map = new LibreMap({
      container,
      style: buildStyle(scene),
      center: [view.lng, view.lat],
      zoom: view.zoom,
      bearing: view.bearing,
      // By itself the library goes further away than 0, and no view is stored from there (view.ts).
      minZoom: 0,
      maxZoom: CLOSEST_ZOOM,
      // The map is a flat sheet: it turns, and never tilts.
      maxPitch: 0,
      attributionControl: false,
      reduceMotion: calm,
      fadeDuration: calm ? 0 : 200,
      locale: { "Map.Title": "World map" },
    });
  } catch (error) {
    removeProtocol(SCHEME);
    throw error;
  }

  // The library takes a change only once it has read the style it started with, and none while its
  // graphics are gone; coming back, it draws what it last had.
  let isReady = false;
  let wanted = scene;
  let shown = scene;
  let round = 0;
  const draw = () => {
    if (!isReady || shown === wanted) return;
    shown = wanted;
    map.setStyle(buildStyle(wanted, round));
  };
  map.on("style.load", () => {
    isReady = true;
    draw();
  });

  let isLost = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  map.on("webglcontextlost", () => {
    isReady = false;
    clearTimeout(grace);
    grace = setTimeout(() => {
      isLost = true;
      events.lost();
    }, GRAPHICS_GRACE_MS);
  });
  map.on("webglcontextrestored", () => {
    clearTimeout(grace);
    if (isLost) events.back();
    isLost = false;
  });

  // Everything asked for once more, under a new address. What is drawn stays until the answer is there.
  // While anything is still on its way this waits: a square that is asked for a second time meanwhile keeps
  // both requests, and the older one, from before the change or for a coarser square, may well end last.
  const reload = () => {
    const source = isReady ? map.getSource<VectorTileSource>(DATA) : undefined;
    if (!source) return;
    again = !map.areTilesLoaded();
    if (again) return;
    desk.forgetFailures();
    round += 1;
    source.setTiles([dataAddress(round)]);
  };
  map.on("idle", () => {
    if (again) reload();
    else report();
  });

  // The furthest depends on the window, and comes out a hair off what the map then stands at.
  const isFurthest = () => map.getZoom() <= map.getMinZoom(true) + 0.005;
  const now = (): View => {
    const { lng, lat } = map.getCenter();
    return roundView({ lng, lat, zoom: map.getZoom(), bearing: map.getBearing() });
  };
  map.on("moveend", () => events.moved(now(), isFurthest()));

  const engine: MapEngine = {
    show(next) {
      wanted = next;
      draw();
    },
    isFurthest,
    bounds(): Bounds {
      const area = map.getBounds();
      return [area.getWest(), area.getSouth(), area.getEast(), area.getNorth()];
    },
    zoom(step) {
      if (step === 1) map.zoomIn();
      else map.zoomOut();
    },
    faceNorth() {
      map.resetNorth();
    },
    focus() {
      map.getCanvas().focus({ preventScroll: true });
    },
    reload,
    destroy() {
      isOver = true;
      clearTimeout(grace);
      map.remove();
      removeProtocol(SCHEME);
    },
  };
  return engine;
};
