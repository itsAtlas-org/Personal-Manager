// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The World Map page's door to PM: the five calls it makes, each over the bridge (src/kit/host.ts). The
// frame has no network and no `localStorage` of its own; this file and the page's start-up (frame/) are
// the only places that know that.
//
// The types of the three map calls are this mod's own copy of PM's contract (#1269). PM's side adds
// `src/kit/mapData.ts` with the same ones; this copy goes when that is on main.
//
// What PM answers is read defensively: a reply that is not the shape the call documents is the page being
// handed something it cannot use, and says so (`PmAnswerError`) instead of drawing from it. What PM
// refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { HostError, ModCallError, type ModHost } from "../../../../src/kit/host";

/** PM refused or failed a call. Its text is PM's own sentence, never the call's arguments. */
export class PmError extends Error {
  /** PM's stable code, or null when the call never reached PM or its answer made no sense. */
  readonly code: string | null;
  /** The connection to PM has ended, so no later call will do better. */
  readonly gone: boolean;

  constructor(message: string, code: string | null = null, gone = false) {
    super(message);
    this.name = "PmError";
    this.code = code;
    this.gone = gone;
  }
}

/** PM answered, but not in the shape the call documents. */
export class PmAnswerError extends PmError {
  constructor(call: string) {
    super(`PM's answer to ${call} wasn't what World Map expected.`);
    this.name = "PmAnswerError";
  }
}

/** The codes the page acts on (pm.test.ts pins them to PM's list). Every other refusal is treated alike. */
export const CODE = {
  unknownCall: "MOD-1001",
  badArgs: "MOD-1003",
  permissionOff: "MOD-2001",
  tooFast: "MOD-3001",
  staleRevision: "MOD-4001",
} as const;

let current: ModHost | null = null;

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revisions.clear();
}

async function ask(send: (host: ModHost) => Promise<unknown>): Promise<unknown> {
  if (!current) throw new PmError("World Map isn't connected to PM.", null, true);
  try {
    return await send(current);
  } catch (error) {
    if (error instanceof ModCallError) throw new PmError(error.message, error.code);
    const gone = error instanceof HostError && error.kind !== "queue-full";
    throw new PmError(error instanceof Error ? error.message : "PM didn't answer.", null, gone);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isWhole = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isBetween = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && v >= min && v <= max;

// --- storage --------------------------------------------------------------------------------------

/** The revision each key was last read or written at: a write names it, and PM refuses one made over
 *  a value that changed since. A key never read has none, and is never written. */
const revisions = new Map<string, number>();

/** What the key holds, or null for nothing stored. */
export async function getStored(key: string): Promise<unknown> {
  const reply = await ask((host) => host.call("storage.get", { key }));
  if (!isRecord(reply) || !isWhole(reply.revision) || !("value" in reply)) {
    throw new PmAnswerError("storage.get");
  }
  revisions.set(key, reply.revision);
  return reply.value;
}

/** Store `value` over the revision the key was read at. A stale write is refused (`PmError.code` is
 *  `CODE.staleRevision`) and nothing is overwritten: read the key again first. */
export async function setStored(key: string, value: unknown): Promise<void> {
  const expectedRevision = revisions.get(key);
  if (expectedRevision === undefined) {
    throw new PmError("That was never read, so it won't be saved over.");
  }
  const reply = await ask((host) => host.call("storage.set", { key, value, expectedRevision }));
  if (!isRecord(reply) || !isWhole(reply.revision)) throw new PmAnswerError("storage.set");
  revisions.set(key, reply.revision);
}

// --- the map --------------------------------------------------------------------------------------

/** West, south, east, north, in degrees. */
export type Bounds = [w: number, s: number, e: number, n: number];

const AREA_STATES = ["ready", "partial", "downloading", "missing"] as const;

/** An area the person downloaded, as PM lists it. */
export interface Area {
  id: string;
  name: string;
  bounds: Bounds;
  maxZoom: number;
  state: (typeof AREA_STATES)[number];
  bytes: number;
}

/** What PM can draw the map from. */
export interface MapStatus {
  /** PM fetches the map as it is looked at. False until the person turns it on. */
  streaming: boolean;
  /** The closest PM streams. */
  streamMaxZoom: number;
  /** The credit the map is shown under. */
  attribution: string;
  areas: Area[];
}

/** The closest zoom PM has map data for; closer than that, the same data is drawn larger. */
export const DEEPEST_ZOOM = 14;

function readBounds(value: unknown): Bounds | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [w, s, e, n] = value as unknown[];
  if (!isBetween(w, -180, 180) || !isBetween(e, -180, 180)) return null;
  if (!isBetween(s, -90, 90) || !isBetween(n, -90, 90) || s > n) return null;
  return [w, s, e, n];
}

function readArea(value: unknown): Area | null {
  if (!isRecord(value)) return null;
  const { id, name, maxZoom, bytes } = value;
  const bounds = readBounds(value.bounds);
  const state = AREA_STATES.find((s) => s === value.state);
  if (typeof id !== "string" || typeof name !== "string" || !bounds || !state) return null;
  if (!isWhole(maxZoom) || !isWhole(bytes)) return null;
  return { id, name, bounds, maxZoom, state, bytes };
}

/** What there is to draw from, now. */
export async function mapStatus(): Promise<MapStatus> {
  const reply = await ask((host) => host.call("map.status"));
  const broken = () => new PmAnswerError("map.status");
  // The style reads one way of naming what is on a map; data in another would draw as nothing.
  if (!isRecord(reply) || reply.schema !== "openmaptiles") throw broken();
  const { streaming, streamMaxZoom, attribution } = reply;
  if (typeof streaming !== "boolean" || !isWhole(streamMaxZoom)) throw broken();
  if (typeof attribution !== "string" || !Array.isArray(reply.areas)) throw broken();
  const areas = reply.areas.map((raw: unknown) => {
    const area = readArea(raw);
    if (!area) throw broken();
    return area;
  });
  return { streaming, streamMaxZoom, attribution, areas };
}

/** One square of the map, by how far in and which one. */
export interface TileId {
  z: number;
  x: number;
  y: number;
}

/** PM's answer for one square: its data; bare land with nothing on it (open sea has data: a water shape);
 *  not on this computer; or too close to stream. */
export type TileAnswer =
  { status: "ok"; data: ArrayBuffer } | { status: "empty" | "unavailable" | "held" };

/** The kit's host once PM's side of #1269 is on main: a method of its own, as the answer is binary. The
 *  plain call carries the same answer, and is all today's kit has. */
type MapHost = ModHost & { mapTile?: (id: TileId) => Promise<unknown> };

// `instanceof` is wrong for a buffer from another realm.
const isBuffer = (v: unknown): v is ArrayBuffer =>
  Object.prototype.toString.call(v) === "[object ArrayBuffer]";

/** Whether the bytes look like map data from the outside: pieces one after the other, each with its length
 *  in front, to the very end. Data that is cut short or still packed doesn't, and the drawing library would
 *  draw nothing for it without a word. */
function isMapData(data: ArrayBuffer): boolean {
  const bytes = new Uint8Array(data);
  let at = 0;
  const number = (): number => {
    let value = 0;
    for (let scale = 1; at < bytes.length; scale *= 128) {
      const byte = bytes[at++];
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    return Number.NaN;
  };
  while (at < bytes.length) {
    if ((number() & 7) !== 2) return false;
    const length = number();
    at += length;
  }
  return at === bytes.length;
}

/** One square of the map. The bytes are the page's own to keep. */
export async function mapTile({ z, x, y }: TileId): Promise<TileAnswer> {
  const reply = await ask((host: MapHost) =>
    host.mapTile ? host.mapTile({ z, x, y }) : host.call("map.tile", { z, x, y }),
  );
  if (isRecord(reply)) {
    const { status, data } = reply;
    if (status === "ok" && isBuffer(data) && isMapData(data)) return { status, data };
    if (status === "empty" || status === "unavailable" || status === "held") return { status };
  }
  throw new PmAnswerError("map.tile");
}

/** Open PM's own "Map data" window, on `bounds` when given. PM answers at once and the window is its own:
 *  what the person does there arrives as a `map.changed` event. */
export async function openMapData(bounds?: Bounds): Promise<void> {
  const args = bounds ? { area: { bounds } } : {};
  const reply = await ask((host) => host.call("ui.openMapData", args));
  if (!isRecord(reply) || reply.opened !== true) throw new PmAnswerError("ui.openMapData");
}
