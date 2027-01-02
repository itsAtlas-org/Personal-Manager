// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Map data and people's places, as a mod's page sees them (#1269): the names, the shapes and the
// strict readers. First-party only, and outside the mod API's stability promise.
//
// `map.*` and `ui.openMapData` came with mod API 1.2, where `streamMaxZoom` is always 14 and a country
// `ui.openMapData` is asked to open on is checked and not used. `people.*` and `ui.openPerson` came with
// 1.3 and answer MOD-1001 before it. `map.showPlace` came with 1.4, and an older PM simply never sends it.
// `map.layer.set`, `map.layers` and `map.layersDone` came with 1.12: what one mod of Atlas's, Travel, leaves for
// the map of another. `places.read` and `places.done` came with 1.25: the person's own places,
// and `places.offer` with 1.26, for a mod that knows some of them from a file.
// An area or a country only fills in PM's window: downloading is the
// person's own press there. A mod is built and tested on `fakeMapData.ts`, which stands in for all of it,
// and `tests/map-data-fixtures.json` holds the examples that the readers here and PM's Rust side
// (`src-tauri/src/mods/api/map_calls.rs`, `place_calls.rs`) must both agree with.
//
// PM fetches, stores and decides; the mod draws. A mod never names a website: it asks for a square of
// the map by three whole numbers. The readers throw on anything but the shape written here, so a PM
// that answers something else is an error at the call and not a hole in the map; a field they don't
// know is left out, because a later PM may add one.
//
// Names, labels and addresses are other people's words. Draw them as plain text, never as HTML or
// Markdown, and keep none of them: PM answers `people.places` afresh each time, so that nothing is
// left behind when a person goes.

import type { ModHost } from "./host";
import { say } from "./lib/plainWords";

/** The permissions these calls need. Only a first-party mod may ask for any of them, and one that asks
 *  for `people.places` may ask for `storage`, `ui.tab`, `map.tiles`, `map.layers` and `places.read` beside it and nothing else. For
 *  `places.read` the same list holds, the other way round. */
export const MAP_PERMISSION = "map.tiles";
export const PLACES_PERMISSION = "people.places";
export const SHARE_PERMISSION = "map.share";
export const LAYERS_PERMISSION = "map.layers";
export const OWN_PLACES_PERMISSION = "places.read";
/** Travel and World Map have it, to offer places for the person's own list. */
export const OFFER_PERMISSION = "places.offer";

/** Every call and event, by name. */
export const MAP_CALL = {
  status: "map.status",
  tile: "map.tile",
  openMapData: "ui.openMapData",
  places: "people.places",
  /** No arguments, `{ done: true }`: this page shows nobody any more. Call it when the people's layer goes
   *  off: until then PM streams this mod's map to town level only, also when it is opened again. */
  placesDone: "people.done",
  openPerson: "ui.openPerson",
  /** Leave a layer for the map, in place of the one before ([`MapLayer`]). An empty one takes it away. */
  setLayer: "map.layer.set",
  /** What the person's other mods left. It can show where the person lives, so from here on PM streams this
   *  mod's map to town level only, as after `people.places`. */
  layers: "map.layers",
  /** `people.done` under this permission: the page shows no layer and nobody any more. There is one mark for
   *  all, so say any of them only when none is on the map. */
  layersDone: "map.layersDone",
  /** The person's own places ([`OwnPlace`]). They show where the person lives, so from here on PM streams this mod's
   *  map to town level only, as after `people.places`. */
  ownPlaces: "places.read",
  /** `people.done` under this permission, with the one mark they all share. */
  ownPlacesDone: "places.done",
  /** Open PM's own window with places that may be the person's ([`PlacesOffered`]). Nothing is kept until they tick it
   *  there, and the page is told only that it opened. */
  offerPlaces: "places.offer",
} as const;
/** `map.changed`: read `map.status` again. The person changed a setting or an area changed, or this page
 *  asked for people, or said it shows none any more, and how close PM streams changed with that
 *  (`MapStatus.streamMaxZoom`). `people.changed`: ask for the places again. `map.showPlace`: the person
 *  pressed "Show on map" on somebody's record in PM, so open on that place ([`readShowPlace`]). It can come
 *  before the page asked for anything, and again while the page is open: the newest counts. `places.changed`:
 *  ask for the person's own places again. */
export const MAP_EVENT = {
  mapChanged: "map.changed",
  peopleChanged: "people.changed",
  showPlace: "map.showPlace",
  ownPlacesChanged: "places.changed",
} as const;

/** The zooms PM has squares for. */
export const MIN_ZOOM = 0;
export const MAX_ZOOM = 14;
/** Town level: as close as PM streams while this mod shows people, which is from its first
 *  `people.places` until its `people.done`, over a closed tab as well (a square is about 24 km wide in the
 *  UK). Closer squares then come only from what is already on the computer. */
export const TOWN_ZOOM = 10;

/** What PM allows of `map.tile`, inside its general limits for every call: out at once, a second, and
 *  in a burst. A mod stays under them with a queue of its own. */
export const MAX_TILES_AT_ONCE = 12;
export const TILES_PER_SECOND = 40;
export const TILE_BURST = 80;
/** The most rows one `people.places` answer carries. */
export const PLACES_PER_PAGE = 500;

/** The most one layer has, and how long a place's name may be. All of it fits one call's 1 MiB with room for
 *  names of an ordinary length; a mod with more leaves out what says the least. */
export const LAYER_LIMITS = { places: 5000, routes: 5000, spots: 20_000, nameChars: 120 } as const;

/** PM's stable codes these calls can fail with (ERROR_CODES.md): what a mod branches on. */
export const MAP_ERROR = {
  /** This PM is older than the call. */
  unknownMethod: "MOD-1001",
  badArgs: "MOD-1003",
  /** The permission is off. */
  notGranted: "MOD-2001",
  rateLimited: "MOD-3001",
  timedOut: "MOD-3005",
  /** The four ways a square can fail to arrive over the network. */
  hostNotPublic: "MOD-6002",
  hostUnresolved: "MOD-6003",
  unreachable: "MOD-6004",
  tooLarge: "MOD-6006",
} as const;

/** West, south, east, north, in degrees. As in GeoJSON, `west` is the larger of the two where an area
 *  crosses the 180th meridian. */
export type MapBounds = [west: number, south: number, east: number, north: number];

export const AREA_STATES = ["ready", "partial", "downloading", "missing"] as const;
/** `partial`: some of it is on the computer. `missing`: the folder it was kept in isn't there now. */
export type AreaState = (typeof AREA_STATES)[number];

/** An area the person downloaded, or is downloading. */
export interface MapArea {
  id: string;
  name: string;
  bounds: MapBounds;
  maxZoom: number;
  state: AreaState;
  bytes: number;
}

/** `map.status` (no arguments). */
export interface MapStatus {
  /** The person's choice; false until they make it. */
  streaming: boolean;
  /** `TOWN_ZOOM` while this mod shows people and the town-level rule is on. It can be that from the start,
   *  and a status read before the first `people.places` is out of date after it: this can have dropped from
   *  14 to 10. Read it again then, and after `people.done`; PM also sends `map.changed` when it changes. */
  streamMaxZoom: typeof TOWN_ZOOM | typeof MAX_ZOOM;
  minZoom: typeof MIN_ZOOM;
  maxZoom: typeof MAX_ZOOM;
  schema: "openmaptiles";
  /** The credit for the data, always on screen. Draw it as given, as text. */
  attribution: string;
  /** The credit for the lists people are placed by, on screen beside the other while people are on the map.
   *  Null while none is on the computer, and from a PM older than 1.3. */
  placesAttribution: string | null;
  areas: MapArea[];
}

/** One square of the map, by the usual numbering: `x` and `y` run from 0 to 2^z - 1. */
export interface TileAddress {
  z: number;
  x: number;
  y: number;
}

/** `map.tile`. All four are ordinary answers; a square that couldn't be fetched is an error. */
export type MapTile =
  /** An unpacked Mapbox Vector Tile. The buffer is the caller's to keep or transfer. */
  | { status: "ok"; data: ArrayBuffer }
  /** Nothing is mapped there. That is bare land, a stretch of desert for one, and never open sea,
   *  which comes as "ok" with its water in it: leave the land colour showing. */
  | { status: "empty" }
  /** Not on this computer, and streaming is off. */
  | { status: "unavailable" }
  /** PM won't stream this close while people are shown. */
  | { status: "held" };

/** `ui.openMapData`: PM's own window, on nothing in particular, on an area to download, or at the
 *  postcodes, from somebody in a country (ISO 3166-1, two capitals: "GB"). */
export type OpenMapData = { area?: { bounds: MapBounds; name?: string } } | { country?: string };

export const PLACE_PRECISIONS = ["building", "street", "postcode", "town"] as const;
export type PlacePrecision = (typeof PLACE_PRECISIONS)[number];

export interface PlacePosition {
  lat: number;
  lon: number;
  /** How exactly PM could place it. */
  precision: PlacePrecision;
}

/** One address, or one "where they are now", of one person. */
export interface Place {
  /** The person, for `ui.openPerson`. Means nothing outside this vault. */
  person: string;
  name: string;
  /** This address or place; another one when the row is replaced. */
  id: string;
  kind: "address" | "now";
  /** "Home", "Work", or anything they typed. */
  label: string;
  /** The address as written. */
  text: string;
  /** For "now" only: YYYY, YYYY-MM or YYYY-MM-DD. */
  since: string | null;
  position: PlacePosition | null;
  /** With no position: the country whose list would place it, when PM knows. */
  needs: string | null;
}

/** Which row of `people.places` is meant: its three keys as given there. */
export type PlaceKey = Pick<Place, "person" | "kind" | "id">;

/** `ui.openPerson`: PM's People tab, on that person. A pin can outlive its person, so one who has gone
 *  isn't an error: the answer is still `opened: true`, and the tab is simply open. */
export type OpenPerson = { person: Place["person"] };

/** `people.places({ cursor? })`. */
export interface PlacesPage {
  places: Place[];
  /** Send it back as `cursor` for the next page; null on the last one. */
  next: string | null;
}

/** Longitude, then latitude, in degrees. */
export type LayerPosition = readonly [lon: number, lat: number];

export interface LayerPlace {
  /** One line, drawn as plain text. */
  name: string;
  at: LayerPosition;
}

/** A way that was flown `count` times in `year`. `from` and `to` are numbers of the layer's `places`. */
export interface LayerRoute {
  from: number;
  to: number;
  year: number;
  count: number;
}

/** Where the person was: the number of the place it is in, the year, and how many photos or visits it stands
 *  for. */
export type LayerSpot = readonly [
  lon: number,
  lat: number,
  place: number,
  year: number,
  count: number,
];

/** `map.layer.set`: where somebody was, and which way they flew. */
export interface MapLayer {
  places: readonly LayerPlace[];
  routes: readonly LayerRoute[];
  spots: readonly LayerSpot[];
}

/** One of `map.layers`: which mod left it, and what that is called. */
export interface SharedLayer extends MapLayer {
  mod: string;
  name: string;
}

export const OWN_PLACE_KINDS = ["home", "work", "other"] as const;
export type OwnPlaceKind = (typeof OWN_PLACE_KINDS)[number];
/** How exactly PM knows where it is: to the spot, or somewhere in a postcode or a town. */
export const OWN_PLACE_EXACT = ["spot", "postcode", "town"] as const;
export type OwnPlaceExact = (typeof OWN_PLACE_EXACT)[number];

/** One of the person's own places, from the list PM keeps. */
export interface OwnPlace {
  id: string;
  /** Their own word for it: one line, drawn as plain text. */
  name: string;
  kind: OwnPlaceKind;
  at: LayerPosition;
  exact: OwnPlaceExact;
}

/** One that may be the person's own, from a file they gave a mod. */
export interface PlaceOffered {
  /** One line to call it by until they give it another. */
  name: string;
  kind: OwnPlaceKind;
  at: LayerPosition;
  exact: OwnPlaceExact;
  /** How many nights and days they were there, where the mod knows. */
  nights?: number;
  days?: number;
}

export interface PlacesOffered {
  places: readonly PlaceOffered[];
}

/** The most places in one offer, the longest name in characters, and the most nights or days. */
export const OFFER_LIMITS = { places: 500, nameChars: 80, times: 50_000 } as const;

/** An event as this contract needs it. `map.changed`, `people.changed` and `places.changed` carry `{}`: "ask again".
 *  `map.showPlace` carries a [`PlaceKey`]. */
export interface MapHostEvent {
  name: string;
  payload: unknown;
}

/** The part of PM a map uses. The SDK's own host (src/kit/host.ts) is one, and so is `fakeMapData.ts`. */
export interface MapHost {
  call: ModHost["call"];
  /** `map.tile` has a method of its own because its answer is binary. */
  mapTile(tile: TileAddress): Promise<MapTile>;
  onEvent(handler: (event: MapHostEvent) => void): () => void;
}

/** What a bad answer says. Our words only: nothing PM answered is repeated, since an answer about
 *  people would carry a name or an address into a log. */
export class MapAnswerError extends Error {
  constructor(what: string) {
    super(say("PM's answer to {what} was not what the map expects.", { what }));
    this.name = "MapAnswerError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isText = (v: unknown): v is string => typeof v === "string";
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0;

const isWithin = (v: unknown, low: number, high: number): v is number =>
  typeof v === "number" && v >= low && v <= high;

const isOneOf = <T extends string>(v: unknown, all: readonly T[]): v is T =>
  (all as readonly unknown[]).includes(v);

/** Two capital letters: an ISO 3166-1 country code. */
export const isCountryCode = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Z]{2}$/.test(v);

/** Whether `v` is an area of the world, by [`MapBounds`]'s rule. */
export function isMapBounds(v: unknown): v is MapBounds {
  if (!Array.isArray(v) || v.length !== 4) return false;
  const [west, south, east, north] = v as unknown[];
  return (
    isWithin(west, -180, 180) &&
    isWithin(east, -180, 180) &&
    isWithin(south, -90, 90) &&
    isWithin(north, -90, 90) &&
    west !== east &&
    south < north
  );
}

/** Whether PM has a square by that address: whole numbers, inside the zooms and the world. */
export function isTileAddress(v: unknown): v is TileAddress {
  if (!isRecord(v)) return false;
  const { z, x, y } = v;
  if (!Number.isInteger(z) || !isWithin(z, MIN_ZOOM, MAX_ZOOM)) return false;
  const last = 2 ** z - 1;
  return Number.isInteger(x) && isWithin(x, 0, last) && Number.isInteger(y) && isWithin(y, 0, last);
}

function readArea(v: unknown): MapArea | null {
  if (!isRecord(v)) return null;
  const { id, name, bounds, maxZoom, state, bytes } = v;
  if (
    !isId(id) ||
    !isText(name) ||
    !isMapBounds(bounds) ||
    !Number.isInteger(maxZoom) ||
    !isWithin(maxZoom, MIN_ZOOM, MAX_ZOOM) ||
    !isOneOf(state, AREA_STATES) ||
    !Number.isSafeInteger(bytes) ||
    !isWithin(bytes, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  const [west, south, east, north] = bounds;
  return { id, name, bounds: [west, south, east, north], maxZoom, state, bytes };
}

/** `map.status`'s answer. */
export function readMapStatus(value: unknown): MapStatus {
  const broken = () => new MapAnswerError(MAP_CALL.status);
  if (!isRecord(value) || !Array.isArray(value.areas)) throw broken();
  const { streaming, streamMaxZoom, minZoom, maxZoom, schema, attribution } = value;
  const placesAttribution = value.placesAttribution ?? null;
  if (
    typeof streaming !== "boolean" ||
    (streamMaxZoom !== TOWN_ZOOM && streamMaxZoom !== MAX_ZOOM) ||
    minZoom !== MIN_ZOOM ||
    maxZoom !== MAX_ZOOM ||
    schema !== "openmaptiles" ||
    // The credit is a condition of using the data, so a status without one is no status.
    !isText(attribution) ||
    attribution.trim() === "" ||
    (placesAttribution !== null && !isId(placesAttribution))
  ) {
    throw broken();
  }
  const areas = value.areas.map((raw: unknown) => {
    const area = readArea(raw);
    if (!area) throw broken();
    return area;
  });
  return {
    streaming,
    streamMaxZoom,
    minZoom,
    maxZoom,
    schema,
    attribution,
    placesAttribution,
    areas,
  };
}

/** `map.tile`'s answer, as it reaches the page. */
export function readMapTile(value: unknown): MapTile {
  const broken = () => new MapAnswerError(MAP_CALL.tile);
  if (!isRecord(value)) throw broken();
  switch (value.status) {
    case "ok": {
      const { data } = value;
      // By its tag, not `instanceof`: the buffer was made in another page's realm.
      if (Object.prototype.toString.call(data) !== "[object ArrayBuffer]") throw broken();
      // A square with nothing in it is `empty`.
      if ((data as ArrayBuffer).byteLength === 0) throw broken();
      return { status: "ok", data: data as ArrayBuffer };
    }
    case "empty":
    case "unavailable":
    case "held":
      return { status: value.status };
    default:
      throw broken();
  }
}

function readPosition(v: unknown): PlacePosition | null {
  if (!isRecord(v)) return null;
  const { lat, lon, precision } = v;
  if (
    !isWithin(lat, -90, 90) ||
    !isWithin(lon, -180, 180) ||
    !isOneOf(precision, PLACE_PRECISIONS)
  ) {
    return null;
  }
  return { lat, lon, precision };
}

const isCount = (v: unknown, below: number): v is number =>
  Number.isInteger(v) && isWithin(v, 0, below - 1);
const isYear = (v: unknown): v is number => Number.isInteger(v) && isWithin(v, 1900, 2200);
const isTimes = (v: unknown): v is number => Number.isInteger(v) && isWithin(v, 1, 1_000_000);
const isLonLat = (lon: unknown, lat: unknown): boolean =>
  isWithin(lon, -180, 180) && isWithin(lat, -90, 90);

/** A layer by PM's rules, or null. */
export function readLayer(v: unknown): MapLayer | null {
  if (!isRecord(v)) return null;
  const { places, routes, spots } = v;
  if (!Array.isArray(places) || !Array.isArray(routes) || !Array.isArray(spots)) return null;
  const { places: most, routes: mostRoutes, spots: mostSpots, nameChars } = LAYER_LIMITS;
  if (places.length > most || routes.length > mostRoutes || spots.length > mostSpots) return null;
  const isPlace = (p: unknown): p is LayerPlace =>
    isRecord(p) &&
    isId(p.name) &&
    [...p.name].length <= nameChars &&
    Array.isArray(p.at) &&
    p.at.length === 2 &&
    isLonLat(p.at[0], p.at[1]);
  const isRoute = (r: unknown): r is LayerRoute =>
    isRecord(r) &&
    isCount(r.from, places.length) &&
    isCount(r.to, places.length) &&
    r.from !== r.to &&
    isYear(r.year) &&
    isTimes(r.count);
  const isSpot = (s: unknown): s is LayerSpot =>
    Array.isArray(s) &&
    s.length === 5 &&
    isLonLat(s[0], s[1]) &&
    isCount(s[2], places.length) &&
    isYear(s[3]) &&
    isTimes(s[4]);
  if (!places.every(isPlace) || !routes.every(isRoute) || !spots.every(isSpot)) return null;
  return {
    places: places.map(({ name, at }) => ({ name, at: [at[0], at[1]] })),
    routes: routes.map(({ from, to, year, count }) => ({ from, to, year, count })),
    spots,
  };
}

/** `map.layers`'s answer. */
export function readLayers(value: unknown): SharedLayer[] {
  const broken = () => new MapAnswerError(MAP_CALL.layers);
  if (!isRecord(value) || !Array.isArray(value.layers)) throw broken();
  return value.layers.map((raw: unknown) => {
    const layer = readLayer(raw);
    if (!layer || !isRecord(raw) || !isId(raw.mod) || !isId(raw.name)) throw broken();
    return { mod: raw.mod, name: raw.name, ...layer };
  });
}

/** `places.read`'s answer. */
export function readOwnPlaces(value: unknown): OwnPlace[] {
  const broken = () => new MapAnswerError(MAP_CALL.ownPlaces);
  if (!isRecord(value) || !Array.isArray(value.places)) throw broken();
  return value.places.map((raw: unknown) => {
    if (!isRecord(raw)) throw broken();
    const { id, name, kind, at, exact } = raw;
    if (
      !isId(id) ||
      !isId(name) ||
      !isOneOf(kind, OWN_PLACE_KINDS) ||
      !isOneOf(exact, OWN_PLACE_EXACT) ||
      !Array.isArray(at) ||
      at.length !== 2 ||
      !isLonLat(at[0], at[1])
    ) {
      throw broken();
    }
    return { id, name, kind, at: [at[0] as number, at[1] as number], exact };
  });
}

const SINCE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;

function readPlace(v: unknown): Place | null {
  if (!isRecord(v)) return null;
  const { person, name, id, kind, label, text, since, needs } = v;
  if (
    !isId(person) ||
    !isText(name) ||
    !isId(id) ||
    (kind !== "address" && kind !== "now") ||
    !isText(label) ||
    !isText(text)
  ) {
    return null;
  }
  // "Since" belongs to "now"; an address that carries one is a row read as the wrong kind.
  if (since !== null && (kind !== "now" || !isText(since) || !SINCE.test(since))) return null;
  // A place that has a position needs nothing to get one.
  if (needs !== null && (!isCountryCode(needs) || v.position !== null)) return null;
  const position = v.position === null ? null : readPosition(v.position);
  if (position === null && v.position !== null) return null;
  return { person, name, id, kind, label, text, since, position, needs };
}

/** One `people.places` answer. */
export function readPlacesPage(value: unknown): PlacesPage {
  const broken = () => new MapAnswerError(MAP_CALL.places);
  if (!isRecord(value) || !Array.isArray(value.places)) throw broken();
  const { next } = value;
  if ((next !== null && !isId(next)) || value.places.length > PLACES_PER_PAGE) throw broken();
  const places = value.places.map((raw: unknown) => {
    const place = readPlace(raw);
    if (!place) throw broken();
    return place;
  });
  return { places, next };
}

/** What `map.showPlace` carries, or null for anything else, which is left alone. Who it is and where isn't in
 *  it: look the row up in `people.places`, and open on the plain map when it isn't there any more. */
export function readShowPlace(payload: unknown): PlaceKey | null {
  if (!isRecord(payload)) return null;
  const { person, kind, id } = payload;
  if (!isId(person) || !isId(id) || (kind !== "address" && kind !== "now")) return null;
  return { person, kind, id };
}

/** What `places.offer` takes, or null for anything else: PM's own page reads it with this too. */
export function readOffered(value: unknown): PlaceOffered[] | null {
  if (!isRecord(value) || !Array.isArray(value.places)) return null;
  const { places: most, nameChars, times } = OFFER_LIMITS;
  if (value.places.length === 0 || value.places.length > most) return null;
  const isTimes = (v: unknown): v is number | undefined => v === undefined || isCount(v, times + 1);
  const places: PlaceOffered[] = [];
  for (const raw of value.places as unknown[]) {
    if (!isRecord(raw)) return null;
    const { name, kind, at, exact, nights, days } = raw;
    if (
      !isId(name) ||
      [...name].length > nameChars ||
      !isOneOf(kind, OWN_PLACE_KINDS) ||
      !isOneOf(exact, OWN_PLACE_EXACT) ||
      !Array.isArray(at) ||
      at.length !== 2 ||
      !isLonLat(at[0], at[1]) ||
      !isTimes(nights) ||
      !isTimes(days)
    ) {
      return null;
    }
    places.push({
      ...{ name, kind, at: [at[0] as number, at[1] as number], exact },
      ...(nights === undefined ? {} : { nights }),
      ...(days === undefined ? {} : { days }),
    });
  }
  return places;
}
