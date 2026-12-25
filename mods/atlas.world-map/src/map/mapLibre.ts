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
import { DATA, SCHEME, buildStyle } from "./style";
import type { Miss, TileDesk } from "./tiles";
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

/** There is nothing to draw for a square. A 404 makes the library draw it from a coarser one; any other
 *  answer leaves what was there. */
class NothingToDraw extends Error {
  readonly status: number;

  constructor(why: Miss) {
    super(`Nothing to draw: ${why}.`);
    this.name = "NothingToDraw";
    this.status = why === "failed" ? 503 : 404;
  }
}

const ADDRESS = /\/(\d+)\/(\d+)\/(\d+)$/;

/** Answer the library's requests for data from the desk. */
function serve(desk: TileDesk): void {
  addProtocol(SCHEME, async ({ url }, { signal }) => {
    const [z, x, y] = (ADDRESS.exec(url) ?? []).slice(1).map(Number);
    const square = await desk.want({ z, x, y }, signal);
    if (square.kind === "miss") throw new NothingToDraw(square.why);
    return { data: square.kind === "data" ? withGround(square.data) : new ArrayBuffer(0) };
  });
}

export const startMapLibre: StartEngine = ({ container, view, scene, calm, desk, events }) => {
  serve(desk);
  let map: LibreMap;
  try {
    map = new LibreMap({
      container,
      style: buildStyle(scene),
      center: [view.lng, view.lat],
      zoom: view.zoom,
      bearing: view.bearing,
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
  const draw = () => {
    if (!isReady || shown === wanted) return;
    shown = wanted;
    map.setStyle(buildStyle(wanted));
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
  // A square that failed is the desk's to report (the page's one line says it), so all that is left is
  // to have the library look again: only then does it draw the coarser square there instead.
  map.on("error", (event) => {
    if ("tile" in event && isReady) map.setRenderWorldCopies(true);
  });

  const now = (): View => {
    const { lng, lat } = map.getCenter();
    return roundView({ lng, lat, zoom: map.getZoom(), bearing: map.getBearing() });
  };
  map.on("moveend", () => events.moved(now()));
  map.on("idle", () => events.settled());

  const engine: MapEngine = {
    show(next) {
      wanted = next;
      draw();
    },
    bounds(): Bounds {
      const area = map.getBounds();
      return [area.getWest(), area.getSouth(), area.getEast(), area.getNorth()];
    },
    view: now,
    zoom(step) {
      if (step === 1) map.zoomIn();
      else map.zoomOut();
    },
    faceNorth() {
      map.resetNorth();
    },
    reload() {
      if (!isReady) return;
      const source = map.getSource<VectorTileSource>(DATA);
      // The same address again: that is what makes the library throw away what it has.
      source?.setTiles(source.tiles);
    },
    destroy() {
      clearTimeout(grace);
      map.remove();
      removeProtocol(SCHEME);
    },
  };
  return engine;
};
