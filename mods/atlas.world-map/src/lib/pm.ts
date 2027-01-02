// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The World Map page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts). The
// frame has no network and no `localStorage` of its own; this file and the page's start-up (frame/) are
// the only places that know that.
//
// What the map calls take and answer is PM's contract with first-party mods, `src/kit/mapData.ts` (#1269):
// its types, and its readers, are used as they are.
//
// What PM answers is read defensively: a reply that is not the shape the call documents is the page being
// handed something it cannot use, and says so (`PmAnswerError`) instead of drawing from it. What PM
// refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { HostError, ModCallError, type ModHost } from "../../../../src/kit/host";
import {
  MAX_ZOOM,
  TOWN_ZOOM,
  MapAnswerError,
  readLayers,
  readMapStatus,
  readOwnPlaces,
  readPlacesPage,
  readShowPlace,
  type MapArea,
  type MapBounds,
  type MapStatus,
  type MapTile,
  type OwnPlace,
  type Place,
  type PlaceOffered,
  type PlaceKey,
  type PlacesPage,
  type SharedLayer,
  type TileAddress,
} from "../../../../src/kit/mapData";
import { say } from "../../../../src/kit/lib/words";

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
    super(say("PM's answer to {call} wasn't what World Map expected.", { call }));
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

async function ask<T>(send: (host: ModHost) => Promise<T>): Promise<T> {
  if (!current) throw new PmError(say("World Map isn't connected to PM."), null, true);
  try {
    return await send(current);
  } catch (error) {
    if (error instanceof ModCallError) throw new PmError(error.message, error.code);
    // The kit's own reader refused it. Only `mapTile` reads for the page.
    if (error instanceof MapAnswerError) throw new PmAnswerError("map.tile");
    const gone = error instanceof HostError && error.kind !== "queue-full";
    throw new PmError(
      error instanceof Error ? error.message : say("PM didn't answer."),
      null,
      gone,
    );
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isWhole = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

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
    throw new PmError(say("That was never read, so it won't be saved over."));
  }
  const reply = await ask((host) => host.call("storage.set", { key, value, expectedRevision }));
  if (!isRecord(reply) || !isWhole(reply.revision)) throw new PmAnswerError("storage.set");
  revisions.set(key, reply.revision);
}

// --- the map --------------------------------------------------------------------------------------

export { TOWN_ZOOM, readShowPlace };
export type { MapStatus, OwnPlace, Place, PlaceKey, PlaceOffered, SharedLayer };
export type Bounds = MapBounds;
export type Area = MapArea;
export type TileId = TileAddress;
export type TileAnswer = MapTile;

/** Store `value` whatever was there: over the newest revision, which another window may have written. */
export async function replaceStored(key: string, value: unknown): Promise<void> {
  await getStored(key);
  await setStored(key, value);
}

/** The closest zoom PM has map data for; closer than that, the same data is drawn larger. */
export const DEEPEST_ZOOM = MAX_ZOOM;

/** An answer, read by the kit's reader for it. */
function read<T>(call: string, reader: (value: unknown) => T, reply: unknown): T {
  try {
    return reader(reply);
  } catch (error) {
    if (error instanceof MapAnswerError) throw new PmAnswerError(call);
    throw error;
  }
}

/** What there is to draw from, now. */
export async function mapStatus(): Promise<MapStatus> {
  const reply = await ask((host) => host.call("map.status"));
  return read("map.status", readMapStatus, reply);
}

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
  const answer = await ask((host) => host.mapTile({ z, x, y }));
  if (answer.status === "ok" && !isMapData(answer.data)) throw new PmAnswerError("map.tile");
  return answer;
}

/** What PM's own "Map data" window opens on: an area to download, the postcodes, from a country, or
 *  nothing in particular. */
export type WindowOn = { bounds?: Bounds; country?: string };

/** Open PM's own "Map data" window. PM answers at once and the window is its own: what the person does there
 *  arrives as a `map.changed` or `people.changed` event. */
export async function openMapData({ bounds, country }: WindowOn = {}): Promise<void> {
  const args = bounds ? { area: { bounds } } : country ? { country } : {};
  const reply = await ask((host) => host.call("ui.openMapData", args));
  if (!isRecord(reply) || reply.opened !== true) throw new PmAnswerError("ui.openMapData");
}

// --- people ---------------------------------------------------------------------------------------

/** One page of the address book's places. From the first of these calls until this tab is opened again, PM
 *  streams the map only down to town level (unless the person turned that rule off). */
export async function peoplePlaces(cursor: string | null): Promise<PlacesPage> {
  const args = cursor === null ? {} : { cursor };
  const reply = await ask((host) => host.call("people.places", args));
  return read("people.places", readPlacesPage, reply);
}

/** Where the person was and which way they flew, as their other mods left it. It can show where they live, so
 *  PM streams no closer than a town from here on, as after `peoplePlaces`. */
export async function mapLayers(): Promise<SharedLayer[]> {
  const reply = await ask((host) => host.call("map.layers"));
  return read("map.layers", readLayers, reply);
}

/** The person's own places, from the list PM keeps. Their home is among them, so PM streams no closer than a town
 *  from here on, as after `peoplePlaces`. */
export async function ownPlaces(): Promise<OwnPlace[]> {
  const reply = await ask((host) => host.call("places.read"));
  return read("places.read", readOwnPlaces, reply);
}

/** Show these to the person in PM's own window, to tick the ones PM should know as theirs. What they tick arrives
 *  only as the list they keep, and only if the page may read that. */
export async function offerPlaces(places: readonly PlaceOffered[]): Promise<void> {
  const reply = await ask((host) => host.call("places.offer", { places }));
  if (!isRecord(reply) || reply.opened !== true) throw new PmAnswerError("places.offer");
}

/** Tell PM that this page shows neither anybody, nor where the person was, nor their places any more, so that it may
 *  stream streets again. PM has one mark for all, and takes this from whoever may show any of them. */
export async function nothingPrivate(): Promise<void> {
  const ways: [string, (host: ModHost) => Promise<unknown>][] = [
    ["people.done", (host) => host.call("people.done")],
    ["map.layersDone", (host) => host.call("map.layersDone")],
    ["places.done", (host) => host.call("places.done")],
  ];
  for (const [n, [call, send]] of ways.entries()) {
    try {
      const reply = await ask(send);
      if (!isRecord(reply) || reply.done !== true) throw new PmAnswerError(call);
      return;
    } catch (error) {
      const isNotAllowed = error instanceof PmError && error.code === CODE.permissionOff;
      if (!isNotAllowed || n === ways.length - 1) throw error;
    }
  }
}

/** Open PM's People tab, on that person. */
export async function openPerson(person: string): Promise<void> {
  const reply = await ask((host) => host.call("ui.openPerson", { person }));
  if (!isRecord(reply) || reply.opened !== true) throw new PmAnswerError("ui.openPerson");
}
