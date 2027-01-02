// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Stand-ins the World Map tests share. Ships nowhere: only tests import it.
//
// - PM, over the real bridge (the kit's `fakePm`: the page's own reading rules, the backend's own limits).
//   It keeps what PM keeps for this mod (storage keys with their revisions, as `storage.rs` does: a write
//   over a stale revision is MOD-4001 and changes nothing) and answers every other call from a table the
//   test fills in, or the map's calls from the kit's own stand-in for them (`fakeMapData`), which holds
//   the page to PM's rules for them. Every call that reached PM is recorded, in order.
// - The drawing: an engine that draws nothing and remembers what it was told.
//
// Every name and place here is invented.

import {
  connectWith,
  ModCallError,
  type ModError,
  type ModEventName,
  type ModHost,
} from "../../../src/kit/host";
import type { FakeMapData } from "../../../src/kit/fakeMapData";
import { FakeClock, fakePm, type FakePm, type Handler } from "../../../src/kit/fakePm";
import { MAP_CALL } from "../../../src/kit/mapData";
import type { Spot } from "./lib/people";
import {
  connectPm,
  type Area,
  type Bounds,
  type MapStatus,
  type OwnPlace,
  type Place,
  type SharedLayer,
} from "./lib/pm";
import type { EngineOptions, MapEngine, StartEngine } from "./map/engine";
import type { Scene } from "./map/style";
import type { Clock } from "./map/tiles";
import type { View } from "./map/view";

// --- PM -------------------------------------------------------------------------------------------

/** A refusal PM would answer a call with. */
export interface Refusal {
  refuse: { code: string; message: string; revision?: number };
}

/** PM refuses with `code` and its sentence. */
export const refuse = (code: string, message = "PM refused.", revision?: number): Refusal => ({
  refuse: { code, message, ...(revision === undefined ? {} : { revision }) },
});

/** What a test says a call answers: a value, a refusal, or a function of the call's arguments. */
export type Answer = unknown;
export type Answers = Record<string, Answer | ((args: any) => Answer | Promise<Answer>)>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface CallRecord {
  method: string;
  args: unknown;
}

export interface MemoryPm {
  host: ModHost;
  pm: FakePm;
  /** Every call that reached PM, in order. */
  calls: CallRecord[];
  /** The storage keys as PM holds them. */
  storage: Map<string, { value: unknown; revision: number }>;
  /** The methods called, once each. */
  methods(): string[];
  /** The arguments of every call of one method. */
  of(method: string): unknown[];
  /** PM's answer to a method from now on. */
  answer(method: string, answer: Answer | ((args: never) => Answer | Promise<Answer>)): void;
  /** PM tells the frame something, after dropping `missed` events when that is given. */
  tell(name: ModEventName, extra?: { payload?: unknown; missed?: number }): void;
  /** Wait until nothing more is asked of PM. */
  quiet(): Promise<void>;
}

/** What PM answers a call with, as the fake takes it. */
type BackendReply = Awaited<ReturnType<Handler>>;

const isRefusal = (v: unknown): v is Refusal =>
  typeof v === "object" && v !== null && "refuse" in v;

/** What `map.status` answers, with nothing chosen unless said otherwise. */
export const status = (over: Partial<MapStatus> = {}): MapStatus => ({
  streaming: false,
  streamMaxZoom: 14,
  minZoom: 0,
  maxZoom: 14,
  schema: "openmaptiles",
  attribution: "OpenFreeMap © OpenMapTiles Data from OpenStreetMap",
  placesAttribution: null,
  areas: [],
  ...over,
});

/** An area round the invented town of Larkhaven. */
export const area = (over: Partial<Area> = {}): Area => ({
  id: "a1",
  name: "Merrow Isle",
  bounds: [-30.2, 34.8, -29.8, 35.2],
  maxZoom: 14,
  state: "ready",
  bytes: 5_000_000,
  ...over,
});

/** Somebody's place in Larkhaven, as PM answers it. */
export const place = (over: Partial<Place> = {}): Place => ({
  person: "p1",
  name: "Wren Alder",
  id: "a1",
  kind: "address",
  label: "Home",
  text: "3 Gull Steps, Larkhaven",
  since: null,
  position: { lat: 35, lon: -30, precision: "building" },
  needs: null,
  ...over,
});

/** The same, as the page holds it. */
export const spot = (over: Partial<Spot> = {}): Spot => ({
  ...place(),
  n: 1,
  group: "home",
  ...over,
});

/** The person's own places: a home that PM knows to the spot, and a town. */
export const OWN: OwnPlace[] = [
  { id: "h", name: "Gull Steps", kind: "home", at: [-30, 35], exact: "spot" },
  { id: "o", name: "Aunt Rowan's", kind: "other", at: [10, 50], exact: "town" },
];

/** What Travel left: two flights between invented places, and three spots in one of them. */
export const travels = (over: Partial<SharedLayer> = {}): SharedLayer => ({
  mod: "atlas.travel",
  name: "Travel",
  places: [
    { name: "Larkhaven (LKH)", at: [-30, 35] },
    { name: "Fernwick (FWK)", at: [10, 50] },
    { name: "Fernwick", at: [10.1, 50.1] },
  ],
  routes: [
    { from: 0, to: 1, year: 2026, count: 2 },
    { from: 1, to: 0, year: 2025, count: 1 },
  ],
  spots: [
    [10.1, 50.1, 2, 2026, 40],
    [10.1, 50.1, 2, 2025, 60],
    [10.2, 50.2, 2, 2024, 1],
  ],
  ...over,
});

const MAP_CALLS: readonly string[] = Object.values(MAP_CALL);

/** What `map` answers, as the bridge carries it: a square goes over as bytes. */
async function fromMap(map: FakeMapData, method: string, args: unknown): Promise<BackendReply> {
  try {
    const value = await map.host.call(method, args as Record<string, unknown>);
    const data = method === MAP_CALL.tile && (value as { data?: ArrayBuffer }).data;
    return data ? { kind: "square", data } : { kind: "value", value };
  } catch (error) {
    if (!(error instanceof ModCallError)) throw error;
    const { code, message, permission } = error;
    return { kind: "error", error: { code, message, permission } as ModError };
  }
}

/** Whether what `map.status` answers in a test has anything to draw from. */
const hasAny = (answer: unknown): boolean => {
  const { streaming, areas } = answer as Partial<MapStatus>;
  return streaming === true || (areas?.length ?? 0) > 0;
};

/** A fake PM already connected to a host, with this mod's `lib/pm` pointed at it. `seed` fills storage
 *  (key to value, revision 1); `answers` fills the other calls; `map` answers the map's calls instead. */
export async function memoryPm(
  options: { seed?: Record<string, unknown>; answers?: Answers; map?: FakeMapData } = {},
): Promise<MemoryPm> {
  const { map } = options;
  const storage = new Map<string, { value: unknown; revision: number }>();
  for (const [key, value] of Object.entries(options.seed ?? {})) {
    storage.set(key, { value, revision: 1 });
  }
  const calls: CallRecord[] = [];
  const table: Answers = {
    "theme.get": { vars: {}, mode: "dark" },
    "map.status": status(),
    // Bare land, once there is anything to draw from.
    "map.tile": () => ({ status: hasAny(table["map.status"]) ? "empty" : "unavailable" }),
    "ui.openMapData": { opened: true },
    ...options.answers,
  };

  const handle = async (method: string, args: unknown): Promise<BackendReply> => {
    calls.push({ method, args });
    if (map && MAP_CALLS.includes(method)) return fromMap(map, method, args);
    let result: unknown;
    if (method === "storage.get" && !(method in table)) {
      const row = storage.get((args as { key: string }).key);
      result = { value: row?.value ?? null, revision: row?.revision ?? 0 };
    } else if (method === "storage.set" && !(method in table)) {
      const a = args as { key: string; value: unknown; expectedRevision: number };
      const have = storage.get(a.key)?.revision ?? 0;
      if (a.expectedRevision !== have) {
        result = refuse("MOD-4001", "That value changed since it was read: read it again.", have);
      } else {
        storage.set(a.key, { value: a.value, revision: have + 1 });
        result = { revision: have + 1 };
      }
    } else if (method in table) {
      const answer = table[method];
      result = typeof answer === "function" ? await answer(args) : answer;
    } else {
      result = refuse("MOD-1001", "PM doesn't know that call.");
    }
    if (isRefusal(result)) return { kind: "error", error: result.refuse };
    return { kind: "value", value: result };
  };

  const pm = fakePm(handle);
  const pending = connectWith(pm.env);
  await pm.settle();
  const host = await pending;
  connectPm(host);
  let told = 0;
  const tell: MemoryPm["tell"] = (name, { payload = {}, missed } = {}) => {
    // By hand, as the fake only says that it dropped any when it really had to.
    told += 1;
    pm.forge({ event: name, seq: told, payload, ...(missed === undefined ? {} : { missed }) });
  };
  map?.host.onEvent(({ name, payload }) => tell(name as ModEventName, { payload }));
  return {
    host,
    pm,
    calls,
    storage,
    methods: () => [...new Set(calls.map((c) => c.method))],
    of: (method) => calls.filter((c) => c.method === method).map((c) => c.args),
    answer: (method, answer) => {
      table[method] = answer as Answer;
    },
    tell,
    quiet: async () => {
      let before: number;
      do {
        before = calls.length;
        await pm.settle();
      } while (calls.length !== before);
    },
  };
}

// --- time -----------------------------------------------------------------------------------------

/** A clock the test moves on. */
export function testClock(): { clock: Clock; advance(ms: number): void } {
  const time = new FakeClock();
  return {
    clock: { set: time.setTimer, clear: time.clearTimer },
    advance: (ms) => time.advance(ms),
  };
}

// --- the drawing ----------------------------------------------------------------------------------

export interface FakeDrawing {
  start: StartEngine;
  /** What the engine that is running was started with. */
  options(): EngineOptions;
  /** Everything it was told to draw, first to last. */
  scenes: Scene[];
  /** What it draws now. */
  now(): Scene | undefined;
  /** Everything else it was told, in order. */
  told: string[];
  /** Where it was told to go, first to last. */
  went: { lng: number; lat: number; zoom: number }[];
  /** The next start throws, as it does without WebGL 2. */
  isBroken: boolean;
  /** Where the map is. */
  view: View;
  /** The part of the world in view. */
  inView: Bounds;
  /** That is as far away as it goes. */
  isFurthest: boolean;
}

export function fakeDrawing(): FakeDrawing {
  let current: EngineOptions | null = null;
  const drawing: FakeDrawing = {
    scenes: [],
    told: [],
    went: [],
    isBroken: false,
    view: { lng: -30, lat: 35, zoom: 12, bearing: 0 },
    inView: [-30.1, 34.9, -29.9, 35.1],
    isFurthest: false,
    now: () => drawing.scenes[drawing.scenes.length - 1],
    options() {
      if (!current) throw new Error("Nothing is being drawn.");
      return current;
    },
    start(options) {
      if (drawing.isBroken) throw new Error("No WebGL 2.");
      current = options;
      // The library's own picture can hold the keyboard, and goes with the map.
      const picture = document.createElement("canvas");
      picture.tabIndex = 0;
      options.container.append(picture);
      drawing.told.push("start");
      drawing.scenes.push(options.scene);
      options.events.stepped(Math.floor(options.view.zoom));
      const engine: MapEngine = {
        show: (scene) => void drawing.scenes.push(scene),
        bounds: () => drawing.inView,
        zoom: (step) => void drawing.told.push(step === 1 ? "closer" : "further"),
        faceNorth: () => void drawing.told.push("north"),
        goTo: (place) => void drawing.went.push(place),
        isFurthest: () => drawing.isFurthest,
        stop: () => void drawing.told.push("stop"),
        backTo: (zoom) => {
          drawing.told.push(`back to ${zoom}`);
          drawing.view = { ...drawing.view, zoom };
          options.events.moved(drawing.view, false);
        },
        focus: () => picture.focus(),
        reload: () => void drawing.told.push("reload"),
        destroy: () => {
          drawing.told.push("destroy");
          picture.remove();
          current = null;
        },
      };
      return engine;
    },
  };
  return drawing;
}
