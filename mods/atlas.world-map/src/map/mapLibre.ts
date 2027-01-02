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
  type MapMouseEvent,
  type VectorTileSource,
} from "maplibre-gl";
import type { Bounds } from "../lib/pm";
import type { MapEngine, StartEngine } from "./engine";
import { withGround } from "./ground";
import { drawPin, readPinImage } from "./pinImage";
import { DATA } from "./parts";
import { OWN_DOTS, SAVED_DOTS } from "./saved";
import { PIN_LAYERS, SCHEME, buildStyle, dataAddress } from "./style";
import type { TileDesk } from "./tiles";
import { CLOSEST_ZOOM, roundView, type View } from "./view";
import { say } from "../../../../src/kit/lib/words";

/** How long the computer has to give its graphics back before the page says that they are gone. After a
 *  sleep it takes a moment. */
export const GRAPHICS_GRACE_MS = 4000;

/** The longest the map glides to a place. Further than that takes it, it jumps. */
const LONGEST_GLIDE_MS = 2500;
/** How far beside a pin a press still counts as on it, in pixels. */
const NEAR_PX = 3;
/** How finely the pins are drawn: sharp on a fine screen, and smooth on a coarse one. It is the same on every
 *  screen, because the library draws a picture once and the window may move to another screen. */
const PIN_DENSITY = 2;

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
      locale: { "Map.Title": say("World map") },
    });
  } catch (error) {
    removeProtocol(SCHEME);
    throw error;
  }

  // The pins' pictures are drawn when the library first asks for one by its name (pinImage.ts).
  map.setMissingStyleImageResolver((name) => {
    const look = readPinImage(name);
    const image = look && drawPin(look, PIN_DENSITY);
    if (image) map.addImage(name, image, { pixelRatio: PIN_DENSITY });
  });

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

  // The map's own word for it, from the start: in a tall window it stands closer than it was asked to, and
  // making the window taller takes it closer without a move.
  let step: number | null = null;
  const tellStep = () => {
    const next = Math.floor(map.getZoom());
    if (next === step) return;
    step = next;
    events.stepped(next);
  };
  map.on("zoom", tellStep);
  map.on("moveend", tellStep);
  tellStep();

  /** What is drawn at a point of the picture in one of these layers, by its number. The chosen one is drawn over
   *  the others, and found before them. */
  const numberAt = ({ point: { x, y } }: MapMouseEvent, layers: string[]): number | null => {
    if (!isReady) return null;
    const [found] = map.queryRenderedFeatures(
      [
        [x - NEAR_PX, y - NEAR_PX],
        [x + NEAR_PX, y + NEAR_PX],
      ],
      { layers },
    );
    return found ? Number(found.properties.n) : null;
  };
  const pinAt = (event: MapMouseEvent) => numberAt(event, PIN_LAYERS);
  // The library has each layer only while they are shown.
  const ownAt = (event: MapMouseEvent) => (shown.own ? numberAt(event, [OWN_DOTS]) : null);
  const savedAt = (event: MapMouseEvent) => (shown.saved ? numberAt(event, [SAVED_DOTS]) : null);
  map.on("click", (event) => {
    const pin = pinAt(event);
    const own = pin === null ? ownAt(event) : null;
    events.picked(pin);
    events.pickedOwn(own);
    events.pickedSaved(pin === null && own === null ? savedAt(event) : null);
  });
  map.on("mousemove", (event) => {
    const isOnPin = wanted.pins.length > 0 && pinAt(event) !== null;
    const isOnAny = isOnPin || ownAt(event) !== null || savedAt(event) !== null;
    map.getCanvas().style.cursor = isOnAny ? "pointer" : "";
  });

  /** Where the pin of the open card is, while it is in view. The map goes closer to it, and not past it: it
   *  doesn't stand in the middle (`goTo`), and would soon be over the edge. */
  const aboutChosen = (): { around: [number, number] } | undefined => {
    const { pins, chosen } = wanted;
    const pin = chosen === null ? undefined : pins.find(({ members }) => members.includes(chosen));
    if (!pin) return undefined;
    // The world repeats itself: the one of its places that is nearest to the middle.
    const lng = pin.lng + 360 * Math.round((map.getCenter().lng - pin.lng) / 360);
    const { x, y } = map.project([lng, pin.lat]);
    const { clientWidth, clientHeight } = map.getContainer();
    const isInView = x >= 0 && x <= clientWidth && y >= 0 && y <= clientHeight;
    return isInView ? { around: [lng, pin.lat] } : undefined;
  };
  /** Go this many steps closer. */
  const stepIn = (steps: number) =>
    void map.easeTo({ zoom: map.getZoom() + steps, ...aboutChosen() });
  // The library's own + and - go to the middle, so with a pin chosen these come first. All else about them is as
  // the library has it: Shift goes twice as far, and with any other key held they are the browser's.
  const onKey = (event: KeyboardEvent) => {
    const step = { "+": 1, "=": 1, "-": -1, _: -1 }[event.key];
    if (step === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!aboutChosen()) return;
    event.preventDefault();
    event.stopPropagation();
    stepIn(step * (event.shiftKey ? 2 : 1));
  };
  container.addEventListener("keydown", onKey, { capture: true });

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
    zoom: stepIn,
    faceNorth() {
      map.resetNorth();
    },
    goTo({ lng, lat, zoom }) {
      // A quarter of the way down, and not in the middle, which in a small window is under the card.
      const offset: [number, number] = [0, -map.getContainer().clientHeight / 4];
      map.flyTo({ center: [lng, lat], zoom, offset, maxDuration: LONGEST_GLIDE_MS });
    },
    stop() {
      map.stop();
      // The library tells where a glide was cut short, but not where the wheel had brought the map.
      events.moved(now(), isFurthest());
    },
    backTo(zoom) {
      map.jumpTo({ zoom });
    },
    focus() {
      map.getCanvas().focus({ preventScroll: true });
    },
    reload,
    destroy() {
      isOver = true;
      clearTimeout(grace);
      container.removeEventListener("keydown", onKey, { capture: true });
      map.remove();
      removeProtocol(SCHEME);
    },
  };
  return engine;
};
