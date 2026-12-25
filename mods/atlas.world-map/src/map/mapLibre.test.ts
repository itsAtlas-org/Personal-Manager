// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How the drawing library is driven, over a stand-in for it: what it is started with, what it is answered,
// and what it is told when. That it then draws was seen in a browser, not here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TileAnswer } from "../lib/pm";
import { testClock } from "../testing";
import { palette } from "./colors";
import type { EngineOptions } from "./engine";
import { withGround } from "./ground";
import { GRAPHICS_GRACE_MS, setMapWorker, startMapLibre } from "./mapLibre";
import type { Scene } from "./style";
import { RETRY_MS, TileDesk } from "./tiles";

type Handler = (event: Record<string, unknown>) => void;
type Protocol = (
  request: { url: string },
  controller: AbortController,
) => Promise<{ data: ArrayBuffer }>;

const library = vi.hoisted(() => ({
  protocols: new Map<string, unknown>(),
  maps: [] as unknown[],
  worker: "",
  isBroken: false,
}));

vi.mock("maplibre-gl", () => {
  class Map_ {
    options: Record<string, unknown>;
    handlers = new Map<string, Handler[]>();
    told: string[] = [];
    source = { setTiles: vi.fn() };
    /** Every square in view has its answer. */
    hasAll = true;
    constructor(options: Record<string, unknown>) {
      if (library.isBroken) throw new Error("No WebGL 2.");
      this.options = options;
      library.maps.push(this);
    }
    on(name: string, handler: Handler) {
      this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
    }
    fire(name: string, event: Record<string, unknown> = {}) {
      for (const handler of this.handlers.get(name) ?? []) handler(event);
    }
    setStyle = vi.fn();
    getSource = () => this.source;
    getCenter = () => ({ lng: 330, lat: 35 });
    zoom = 12.345;
    getZoom = () => this.zoom;
    getBearing = () => 0;
    getBounds = () => ({
      getWest: () => 1,
      getSouth: () => 2,
      getEast: () => 3,
      getNorth: () => 4,
    });
    getMinZoom = (constrained: boolean) => (constrained ? 0.57 : 0);
    areTilesLoaded = () => this.hasAll;
    getCanvas = () => ({ focus: () => this.told.push("focus") });
    zoomIn = () => this.told.push("in");
    zoomOut = () => this.told.push("out");
    resetNorth = () => this.told.push("north");
    remove = () => this.told.push("remove");
  }
  return {
    Map: Map_,
    addProtocol: (name: string, protocol: unknown) => library.protocols.set(name, protocol),
    removeProtocol: (name: string) => library.protocols.delete(name),
    setWorkerUrl: (url: string) => (library.worker = url),
  };
});

interface FakeMap {
  options: Record<string, unknown>;
  told: string[];
  hasAll: boolean;
  zoom: number;
  source: { setTiles: ReturnType<typeof vi.fn> };
  setStyle: ReturnType<typeof vi.fn>;
  fire(name: string, event?: Record<string, unknown>): void;
}

const scene = (over: Partial<Scene> = {}): Scene => ({
  colors: palette({}),
  textScale: 1,
  hasData: true,
  areas: [],
  ...over,
});

function start(answer: () => Promise<TileAnswer> = async () => ({ status: "empty" }), over = {}) {
  const time = testClock();
  const desk = new TileDesk(answer, time.clock);
  desk.setOpen(true);
  const events = { moved: vi.fn(), settled: vi.fn(), lost: vi.fn(), back: vi.fn() };
  const options: EngineOptions = {
    container: {} as HTMLElement,
    view: { lng: -30, lat: 35, zoom: 12, bearing: 15 },
    scene: scene(),
    calm: false,
    desk,
    events,
    ...over,
  };
  const engine = startMapLibre(options);
  const ask = (controller = new AbortController()) =>
    (library.protocols.get("pmtile") as Protocol)({ url: "pmtile://0/12/1706/1621" }, controller);
  return { engine, events, ask, time, desk, map: library.maps[library.maps.length - 1] as FakeMap };
}

beforeEach(() => {
  vi.useFakeTimers();
  library.maps.length = 0;
  library.protocols.clear();
  library.isBroken = false;
});
afterEach(() => vi.useRealTimers());

describe("the start", () => {
  it("is flat, where the map was, without the library's own credit, which the page draws", () => {
    const { map } = start();
    expect(map.options).toMatchObject({
      center: [-30, 35],
      zoom: 12,
      bearing: 15,
      minZoom: 0,
      maxZoom: 18,
      maxPitch: 0,
      attributionControl: false,
      reduceMotion: false,
    });
  });

  it("jumps instead of gliding when motion is reduced", () => {
    expect(start(undefined, { calm: true }).map.options).toMatchObject({
      reduceMotion: true,
      fadeDuration: 0,
    });
  });

  it("leaves nothing behind when this computer can't draw", () => {
    library.isBroken = true;
    expect(() => start()).toThrow("No WebGL 2.");
    expect(library.protocols.size).toBe(0);
  });

  it("gives the library its worker as a plain script made from text", () => {
    setMapWorker("self.x = 1");
    expect(library.worker).toMatch(/^blob:.*#worker\.cjs$/);
  });
});

describe("what the library is answered", () => {
  it("data comes with the ground added, and leaves the desk's own copy alone", async () => {
    const data = Uint8Array.of(26, 0).buffer;
    const { ask } = start(async () => ({ status: "ok", data }));
    const answer = new Uint8Array((await ask()).data);
    expect([...answer.subarray(0, 2)]).toEqual([26, 0]);
    expect(answer.length).toBeGreaterThan(2);
    expect((await ask()).data).not.toBe(data);
    expect(data.byteLength).toBe(2);
  });

  it("empty is bare land: the ground alone, never the sea of the outline under it", async () => {
    const { data } = await start(async () => ({ status: "empty" })).ask();
    expect(data).toEqual(withGround(new ArrayBuffer(0)));
    expect(data.byteLength).toBeGreaterThan(0);
  });

  it.each(["unavailable", "held"] as const)(
    "%s is a 404, which has the library draw a coarser square",
    async (status) => {
      const { ask } = start(async () => ({ status }));
      await expect(ask()).rejects.toMatchObject({ status: 404 });
    },
  );

  it("so is a failure, and the page hears of it at once, not when the library is done", async () => {
    const { ask, events, time } = start(() => Promise.reject(new Error("no network")));
    const failed = expect(ask()).rejects.toMatchObject({ status: 404 });
    await vi.advanceTimersByTimeAsync(0);
    expect(events.settled).not.toHaveBeenCalled();
    time.advance(RETRY_MS);
    await failed;
    expect(events.settled.mock.calls).toEqual([[12.345]]);
  });

  it("a failure that comes after the map is gone is nobody's", async () => {
    const { ask, engine, events, time } = start(() => Promise.reject(new Error("no network")));
    const failed = expect(ask()).rejects.toMatchObject({ status: 404 });
    await vi.advanceTimersByTimeAsync(0);
    engine.destroy();
    time.advance(RETRY_MS);
    await failed;
    expect(events.settled).not.toHaveBeenCalled();
  });

  it("a square it takes back is dropped", async () => {
    const { ask } = start(() => new Promise(() => {}));
    const controller = new AbortController();
    const dropped = expect(ask(controller)).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await dropped;
  });
});

describe("a new scene", () => {
  it("waits until the library has read the first, and only the newest is drawn", () => {
    const { engine, map } = start();
    engine.show(scene({ textScale: 1.1 }));
    engine.show(scene({ hasData: false }));
    expect(map.setStyle).not.toHaveBeenCalled();
    map.fire("style.load");
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    expect(Object.keys(map.setStyle.mock.calls[0][0].sources)).not.toContain("map");
    engine.show(scene());
    expect(map.setStyle).toHaveBeenCalledTimes(2);
  });
});

// What the library then does with a new address, and that it would do nothing for a square refused with
// anything but a 404, was seen in a browser: a stand-in can't show it.
describe("asking for everything again", () => {
  it("gives the library a new address each time, and keeps to it in the next scene", () => {
    const { engine, map } = start();
    // Nothing to ask for yet.
    engine.reload();
    expect(map.source.setTiles).not.toHaveBeenCalled();
    map.fire("style.load");
    engine.reload();
    engine.reload();
    expect(map.source.setTiles.mock.calls).toEqual([
      [["pmtile://1/{z}/{x}/{y}"]],
      [["pmtile://2/{z}/{x}/{y}"]],
    ]);
    engine.show(scene({ textScale: 1.3 }));
    // Any other address here would have the library drop the whole map and start over.
    expect(map.setStyle.mock.calls[0][0].sources.map.tiles).toEqual(["pmtile://2/{z}/{x}/{y}"]);
  });

  it("waits while answers are still on their way, then does so once, and only then says it is done", () => {
    const { engine, map, events } = start();
    map.fire("style.load");
    map.hasAll = false;
    engine.reload();
    engine.reload();
    // Asked now, a square would have two requests out, and the older one could end last.
    expect(map.source.setTiles).not.toHaveBeenCalled();
    map.hasAll = true;
    map.fire("idle");
    expect(map.source.setTiles).toHaveBeenCalledTimes(1);
    expect(events.settled).not.toHaveBeenCalled();
    map.fire("idle");
    expect(map.source.setTiles).toHaveBeenCalledTimes(1);
    expect(events.settled).toHaveBeenCalledTimes(1);
  });

  it("is done by itself when a square that had failed is there after all", async () => {
    let isAway = true;
    const { ask, map, time } = start(() =>
      isAway ? Promise.reject(new Error("no network")) : Promise.resolve({ status: "empty" }),
    );
    map.fire("style.load");
    const failed = expect(ask()).rejects.toMatchObject({ status: 404 });
    await vi.advanceTimersByTimeAsync(0);
    time.advance(RETRY_MS);
    await failed;
    map.fire("idle");
    expect(map.source.setTiles).not.toHaveBeenCalled();
    isAway = false;
    await ask();
    map.fire("idle");
    expect(map.source.setTiles).toHaveBeenCalledTimes(1);
    // A square that never failed is no reason to.
    await ask();
    map.fire("idle");
    expect(map.source.setTiles).toHaveBeenCalledTimes(1);
  });

  it("forgets what failed, but not before it does ask again", async () => {
    const { ask, desk, engine, map, time } = start(() => Promise.reject(new Error("no network")));
    map.fire("style.load");
    const failed = expect(ask()).rejects.toMatchObject({ status: 404 });
    await vi.advanceTimersByTimeAsync(0);
    time.advance(RETRY_MS);
    await failed;
    const outcome = () => desk.outcome({ z: 12, x: 1706, y: 1621 });
    map.hasAll = false;
    engine.reload();
    expect(outcome()).toBe("failed");
    map.hasAll = true;
    map.fire("idle");
    expect(outcome()).toBeUndefined();
  });
});

describe("the computer's graphics", () => {
  it("may go and come back without a word, and what changed meanwhile is drawn then", () => {
    const { engine, map, events } = start();
    map.fire("style.load");
    map.fire("webglcontextlost");
    engine.show(scene({ textScale: 1.3 }));
    engine.reload();
    expect(map.setStyle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(GRAPHICS_GRACE_MS - 1);
    map.fire("style.load");
    map.fire("webglcontextrestored");
    vi.advanceTimersByTime(GRAPHICS_GRACE_MS);
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    expect(events.lost).not.toHaveBeenCalled();
    expect(events.back).not.toHaveBeenCalled();
  });

  it("are said to be gone after a while, and to be back when they are", () => {
    const { map, events } = start();
    map.fire("webglcontextlost");
    vi.advanceTimersByTime(GRAPHICS_GRACE_MS);
    expect(events.lost).toHaveBeenCalledTimes(1);
    map.fire("webglcontextrestored");
    expect(events.back).toHaveBeenCalledTimes(1);
  });

  it("are nobody's business once the map is taken down", () => {
    const { engine, map, events } = start();
    map.fire("webglcontextlost");
    engine.destroy();
    vi.advanceTimersByTime(GRAPHICS_GRACE_MS * 2);
    expect(events.lost).not.toHaveBeenCalled();
    expect(map.told).toEqual(["remove"]);
    expect(library.protocols.size).toBe(0);
  });
});

it("tells the page where the map came to rest, and moves it by the page's buttons", () => {
  const { engine, map, events } = start();
  map.fire("moveend");
  const here = { lng: -30, lat: 35, zoom: 12.35, bearing: 0 };
  expect(events.moved).toHaveBeenLastCalledWith(here, false);
  expect(engine.isFurthest()).toBe(false);
  // As far away as the window lets it, give or take the last digits.
  map.zoom = 0.5701;
  map.fire("moveend");
  expect(events.moved).toHaveBeenLastCalledWith({ ...here, zoom: 0.57 }, true);
  expect(engine.isFurthest()).toBe(true);
  // A hair under a whole step isn't the step, for what is missing.
  map.zoom = 11.996;
  map.fire("idle");
  expect(events.settled.mock.calls).toEqual([[11.996]]);
  expect(engine.bounds()).toEqual([1, 2, 3, 4]);
  engine.zoom(1);
  engine.zoom(-1);
  engine.faceNorth();
  engine.focus();
  expect(map.told).toEqual(["in", "out", "north", "focus"]);
});
