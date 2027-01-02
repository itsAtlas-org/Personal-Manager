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
import { pinImage } from "./pinImage";
import { PIN_LAYERS, type Scene } from "./style";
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
    getContainer = () => ({ clientWidth: 600, clientHeight: 400 });
    /** 100 pixels to a degree, with the middle of the map in the middle. */
    project = ([lng, lat]: [number, number]) => ({
      x: 300 + (lng - 330) * 100,
      y: 200 - (lat - 35) * 100,
    });
    canvas = { focus: () => this.told.push("focus"), style: { cursor: "" } };
    getCanvas = () => this.canvas;
    resolve: (name: string) => void = () => undefined;
    setMissingStyleImageResolver = (resolve: (name: string) => void) => (this.resolve = resolve);
    addImage = vi.fn();
    flyTo = vi.fn();
    stop = () => this.told.push("stop");
    jumpTo = (to: object) => this.told.push(`jump ${JSON.stringify(to)}`);
    /** What stands where the person presses, topmost first. */
    under: { properties: Record<string, unknown> }[] = [];
    queryRenderedFeatures = vi.fn(() => this.under);
    easeTo = vi.fn();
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

vi.mock("./pinImage", async (original) => ({
  ...(await original<typeof import("./pinImage")>()),
  drawPin: ({ shape }: { shape: string }, density: number) => ({ shape, density }),
}));

interface FakeMap {
  options: Record<string, unknown>;
  told: string[];
  hasAll: boolean;
  zoom: number;
  source: { setTiles: ReturnType<typeof vi.fn> };
  setStyle: ReturnType<typeof vi.fn>;
  canvas: { style: { cursor: string } };
  resolve(name: string): void;
  addImage: ReturnType<typeof vi.fn>;
  flyTo: ReturnType<typeof vi.fn>;
  easeTo: ReturnType<typeof vi.fn>;
  under: { properties: Record<string, unknown> }[];
  queryRenderedFeatures: ReturnType<typeof vi.fn>;
  fire(name: string, event?: Record<string, unknown>): void;
}

const scene = (over: Partial<Scene> = {}): Scene => ({
  colors: palette({}),
  streets: null,
  textScale: 1,
  hasData: true,
  areas: [],
  travels: null,
  saved: null,
  own: null,
  pins: [],
  chosen: null,
  ...over,
});

function start(answer: () => Promise<TileAnswer> = async () => ({ status: "empty" }), over = {}) {
  const time = testClock();
  const desk = new TileDesk(answer, time.clock);
  desk.open();
  const events = {
    ...{ moved: vi.fn(), settled: vi.fn(), stepped: vi.fn(), picked: vi.fn() },
    ...{ pickedSaved: vi.fn(), pickedOwn: vi.fn() },
    ...{ lost: vi.fn(), back: vi.fn() },
  };
  const container = new EventTarget();
  const options: EngineOptions = {
    container: container as HTMLElement,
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
  const map = library.maps[library.maps.length - 1] as FakeMap;
  return { engine, events, ask, time, desk, map, container };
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
  expect(map.easeTo.mock.calls).toEqual([[{ zoom: 12.996 }], [{ zoom: 10.996 }]]);
  engine.faceNorth();
  engine.focus();
  expect(map.told).toEqual(["north", "focus"]);
});

describe("the pins", () => {
  const PIN = { n: 7, members: [7], shape: "address" as const, lng: -30, lat: 35 };
  const at = { point: { x: 100, y: 50 } };

  it("a press on one tells the page which, and one beside them all tells it that", () => {
    const { events, map } = start(undefined, { scene: scene({ pins: [PIN] }) });
    // Before the library has read its style there is nothing on it to press.
    map.fire("click", at);
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
    map.fire("style.load");
    map.under = [{ properties: { n: 7 } }, { properties: { n: 8 } }];
    map.fire("click", at);
    map.under = [];
    map.fire("click", at);
    expect(events.picked.mock.calls).toEqual([[null], [7], [null]]);
    // Only pins are looked for, a little beside them too: never a name or a road.
    expect(map.queryRenderedFeatures.mock.calls[0]).toEqual([
      [
        [97, 47],
        [103, 53],
      ],
      { layers: PIN_LAYERS },
    ]);
  });

  it("a saved place is found where no pin is, and looked for only while they are shown", () => {
    const saved = { type: "FeatureCollection" as const, features: [] };
    const { engine, events, map } = start(undefined, { scene: scene({ saved, pins: [PIN] }) });
    map.fire("style.load");
    const under = (pins: number[], places: number[]) => {
      map.queryRenderedFeatures.mockImplementation((_: unknown, { layers }: { layers: string[] }) =>
        (layers === PIN_LAYERS ? pins : places).map((n) => ({ properties: { n } })),
      );
    };
    under([7], [3]);
    map.fire("click", at);
    under([], [3]);
    map.fire("click", at);
    map.fire("mousemove", at);
    expect(map.canvas.style.cursor).toBe("pointer");
    engine.show(scene({ pins: [PIN] }));
    map.fire("click", at);
    expect(events.picked.mock.calls).toEqual([[7], [null], [null]]);
    expect(events.pickedSaved.mock.calls).toEqual([[null], [3], [null]]);
  });

  it("one of their own places is found before a saved one, and only while they are shown", () => {
    const none = { type: "FeatureCollection" as const, features: [] };
    const { engine, events, map } = start(undefined, { scene: scene({ saved: none, own: none }) });
    map.fire("style.load");
    map.queryRenderedFeatures.mockImplementation((_: unknown, { layers }: { layers: string[] }) =>
      layers === PIN_LAYERS ? [] : [{ properties: { n: layers[0] === "own-dots" ? 1 : 2 } }],
    );
    map.fire("click", at);
    engine.show(scene({ saved: none }));
    map.fire("click", at);
    expect(events.pickedOwn.mock.calls).toEqual([[1], [null]]);
    expect(events.pickedSaved.mock.calls).toEqual([[null], [2]]);
  });

  it("the pointer is a hand over one", () => {
    const { map } = start(undefined, { scene: scene({ pins: [PIN] }) });
    map.fire("style.load");
    map.under = [{ properties: { n: 7 } }];
    map.fire("mousemove", at);
    expect(map.canvas.style.cursor).toBe("pointer");
    map.under = [];
    map.fire("mousemove", at);
    expect(map.canvas.style.cursor).toBe("");
  });

  it("nothing is looked for under the pointer while there are none", () => {
    const { map } = start();
    map.fire("style.load");
    map.fire("mousemove", at);
    expect(map.queryRenderedFeatures).not.toHaveBeenCalled();
  });

  // The library keeps the picture when the window moves to a finer screen.
  it("are drawn when the library first asks for one, finely whatever the screen is", () => {
    const { map } = start();
    const name = pinImage({
      ...{ shape: "now", isChosen: false, scale: 1 },
      ...{ fill: "rgb(1, 2, 3)", edge: "rgb(4, 5, 6)", mark: "rgb(7, 8, 9)" },
    });
    map.resolve(name);
    expect(map.addImage.mock.calls).toEqual([
      [name, { shape: "now", density: 2 }, { pixelRatio: 2 }],
    ]);
    map.resolve("somebody-else's");
    expect(map.addImage).toHaveBeenCalledTimes(1);
  });

  it("the page hears of each whole step, the first included, for how they are grouped", () => {
    const { events, map } = start(undefined, { view: { lng: -30, lat: 35, zoom: 0, bearing: 0 } });
    // The map's own word: in a tall window it doesn't go as far away as it was asked to.
    expect(events.stepped.mock.calls).toEqual([[12]]);
    for (const zoom of [12.4, 12.99, 13, 13.5, 14.2, 11.9]) {
      map.zoom = zoom;
      map.fire("zoom");
    }
    expect(events.stepped.mock.calls).toEqual([[12], [13], [14], [11]]);
    // A window made taller takes the map closer without a zoom.
    map.zoom = 12.1;
    map.fire("moveend");
    map.fire("moveend");
    expect(events.stepped.mock.calls.slice(4)).toEqual([[12]]);
  });

  // Going to a place leaves it a quarter of the way down, for its card: closer to the middle would take it over the
  // edge at once.
  it("the map goes closer to the chosen one while it is in view, and else to its middle", () => {
    const chosen = (over: object) =>
      start(undefined, { scene: scene({ pins: [{ ...PIN, ...over }], chosen: 7 }) });
    const steps = ({ engine, map }: ReturnType<typeof start>) => {
      engine.zoom(1);
      engine.zoom(-1);
      return map.easeTo.mock.calls.map(([to]) => to.around);
    };
    // The map here stands at 330 degrees, one turn from -30: the pin is found all the same.
    expect(steps(chosen({ lng: -30, lat: 36 }))).toEqual(Array(2).fill([330, 36]));
    expect(steps(chosen({ members: [3, 7], shape: "group" }))).toEqual(Array(2).fill([330, 35]));
    // Out of view on each side.
    for (const over of [{ lat: 37.1 }, { lat: 32.9 }, { lng: -33.1 }, { lng: -26.9 }]) {
      expect(steps(chosen(over))).toEqual([undefined, undefined]);
    }
    expect(steps(start(undefined, { scene: scene({ pins: [PIN] }) }))).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("the keys do as the buttons, and are the library's own while none is chosen", () => {
    const { container, engine, map } = start(undefined, {
      scene: scene({ pins: [PIN], chosen: 7 }),
    });
    const press = (key: string, held: object = {}) => {
      const event = Object.assign(new Event("keydown", { cancelable: true }), {
        ...{ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false },
        ...held,
      });
      container.dispatchEvent(event);
      // Kept from the library too, which would go to the middle as well.
      return event.defaultPrevented && event.cancelBubble;
    };
    const taken = [press("="), press("+", { shiftKey: true }), press("-")];
    expect([...taken, press("_", { shiftKey: true })]).toEqual([true, true, true, true]);
    expect(map.easeTo.mock.calls.map(([{ zoom }]) => Math.round(zoom * 1000))).toEqual([
      ...[13345, 14345, 11345, 10345],
    ]);
    expect(map.easeTo.mock.calls[0][0].around).toEqual([330, 35]);
    expect([
      press("ArrowUp"),
      press("+", { ctrlKey: true }),
      press("-", { metaKey: true }),
    ]).toEqual([false, false, false]);
    engine.show(scene({ pins: [PIN] }));
    expect(press("+")).toBe(false);
    engine.show(scene({ pins: [PIN], chosen: 7 }));
    engine.destroy();
    expect(press("+")).toBe(false);
    expect(map.easeTo).toHaveBeenCalledTimes(4);
  });

  it("the map glides to a place, or jumps when that would take long, and leaves room for its card", () => {
    const { engine, map } = start();
    engine.goTo({ lng: -30, lat: 35, zoom: 10 });
    expect(map.flyTo.mock.calls).toEqual([
      [{ center: [-30, 35], zoom: 10, offset: [0, -100], maxDuration: 2500 }],
    ]);
  });

  it("the map stays where it is on its way, or goes back to a town in one jump", () => {
    const { engine, map, events } = start();
    map.told.length = 0;
    // The wheel has brought it closer, and the library won't say so once it is stopped.
    map.zoom = 13.5;
    engine.stop();
    expect(events.moved).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 13.5 }), false);
    engine.backTo(10);
    expect(map.told).toEqual(["stop", 'jump {"zoom":10}']);
  });
});
