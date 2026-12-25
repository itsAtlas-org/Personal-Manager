// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How the drawing library is driven, over a stand-in for it: what it is started with, what it is answered,
// and what it is told when. That it then draws was seen in a browser, not here.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TileAnswer } from "../lib/pm";
import { testClock } from "../testing";
import { palette } from "./colors";
import type { EngineOptions } from "./engine";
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
    source = { tiles: ["pmtile://t/{z}/{x}/{y}"], setTiles: vi.fn() };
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
    getZoom = () => 12.345;
    getBearing = () => 0;
    getBounds = () => ({
      getWest: () => 1,
      getSouth: () => 2,
      getEast: () => 3,
      getNorth: () => 4,
    });
    setRenderWorldCopies = (on: boolean) => this.told.push(`look again ${on}`);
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
    (library.protocols.get("pmtile") as Protocol)({ url: "pmtile://t/12/1706/1621" }, controller);
  return { engine, events, ask, time, map: library.maps[library.maps.length - 1] as FakeMap };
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

  it("nothing there is an empty square", async () => {
    expect((await start().ask()).data.byteLength).toBe(0);
  });

  it.each(["unavailable", "held"] as const)(
    "%s is a 404, which has the library draw a coarser square",
    async (status) => {
      const { ask } = start(async () => ({ status }));
      await expect(ask()).rejects.toMatchObject({ status: 404 });
    },
  );

  it("a failure is anything but a 404, which would count as an answer", async () => {
    const { ask, time } = start(() => Promise.reject(new Error("no network")));
    const failed = expect(ask()).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(0);
    time.advance(RETRY_MS);
    await failed;
  });

  it("a square it takes back is dropped", async () => {
    const { ask } = start(() => new Promise(() => {}));
    const controller = new AbortController();
    const dropped = expect(ask(controller)).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await dropped;
  });

  it("after a failure it is told to look again, and not for anything else", () => {
    const { map } = start();
    map.fire("error", { tile: {} });
    expect(map.told).toEqual([]);
    map.fire("style.load");
    map.fire("error", { error: new Error("other") });
    expect(map.told).toEqual([]);
    map.fire("error", { tile: {} });
    expect(map.told).toEqual(["look again true"]);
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

  it("asks for everything again by giving the same address again, once there is something to ask", () => {
    const { engine, map } = start();
    engine.reload();
    expect(map.source.setTiles).not.toHaveBeenCalled();
    map.fire("style.load");
    engine.reload();
    expect(map.source.setTiles).toHaveBeenCalledWith(["pmtile://t/{z}/{x}/{y}"]);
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
  expect(events.moved).toHaveBeenCalledWith({ lng: -30, lat: 35, zoom: 12.35, bearing: 0 });
  map.fire("idle");
  expect(events.settled).toHaveBeenCalledTimes(1);
  expect(engine.bounds()).toEqual([1, 2, 3, 4]);
  engine.zoom(1);
  engine.zoom(-1);
  engine.faceNorth();
  expect(map.told).toEqual(["in", "out", "north"]);
});
