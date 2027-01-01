// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A stand-in for PM's half of the map contract (src/kit/mapData.ts), so a map mod can be built and
// tested before PM serves all of it, and without the desktop app after (#1269). It answers its
// calls and sends the events by the rules PM will hold them to, and a test turns the switches a
// person or the network would: streaming on or off, the town-level rule, an area that is ready, half
// here or gone, a square that fails or is slow, a person who changed or went. Its map is an invented
// town (fakeTown.ts) and its people are invented too. Ships nowhere: only tests import it.
//
//   const pm = fakeMapData({ areas: [townArea("ready")] });
//   startMap(pm.host);
//   pm.setStreaming(true);            // sends map.changed
//   pm.failTiles("MOD-6004");         // as if the network went
//   pm.removePerson(FAKE_PLACES[0].person); // sends people.changed
//   pm.showPlace(FAKE_PLACES[1]);     // sends map.showPlace
//
// It is the contract only. The port, the pace every call shares (16 at once, 50 a second) and the end
// of a session are fakePm.ts's to stand in for. Slow squares use `setTimeout`, and the rate reads
// `Date.now()`, so a test's fake timers move both.

import { ModCallError } from "./host";
import { TOWN_BOUNDS, TOWN_NAME, tileBounds, townPosition, townTile } from "./fakeTown";
import {
  LAYERS_PERMISSION,
  MAP_CALL,
  MAP_ERROR,
  MAP_EVENT,
  MAP_PERMISSION,
  MAX_TILES_AT_ONCE,
  MAX_ZOOM,
  MIN_ZOOM,
  OFFER_PERMISSION,
  OWN_PLACES_PERMISSION,
  readOffered,
  PLACES_PERMISSION,
  PLACES_PER_PAGE,
  SHARE_PERMISSION,
  TILES_PER_SECOND,
  TILE_BURST,
  TOWN_ZOOM,
  isCountryCode,
  isMapBounds,
  isTileAddress,
  readLayer,
  type AreaState,
  type MapArea,
  type MapHost,
  type MapHostEvent,
  type MapStatus,
  type MapTile,
  type OwnPlace,
  type Place,
  type PlaceKey,
  type PlacesPage,
  type SharedLayer,
  type TileAddress,
} from "./mapData";

/** The ways a square that has to be fetched can fail. */
export type TileFault =
  | typeof MAP_ERROR.timedOut
  | typeof MAP_ERROR.hostNotPublic
  | typeof MAP_ERROR.hostUnresolved
  | typeof MAP_ERROR.unreachable
  | typeof MAP_ERROR.tooLarge;

export interface FakeMapOptions {
  /** Whether the person has turned streaming on. Off, as in a PM nobody has asked yet. */
  streaming?: boolean;
  /** Whether PM streams only to town level while people are shown. On, as in PM. */
  townRule?: boolean;
  /** Whether this mod showed people when it was last open and never said that it stopped: PM then holds
   *  streets back from the start. */
  showedPeople?: boolean;
  areas?: MapArea[];
  /** The address book's places. `FAKE_PLACES` unless given. */
  places?: Place[];
  /** What the person's other mods left for the map. */
  layers?: SharedLayer[];
  /** The person's own places. */
  ownPlaces?: OwnPlace[];
  /** Answers every call that isn't this contract's (`storage.get` and the like). Without it they are
   *  refused as unknown. */
  other?: (method: string, args: unknown) => unknown;
}

/** The permissions of the contract. */
export type MapPermission =
  | typeof MAP_PERMISSION
  | typeof PLACES_PERMISSION
  | typeof SHARE_PERMISSION
  | typeof LAYERS_PERMISSION
  | typeof OWN_PLACES_PERMISSION
  | typeof OFFER_PERMISSION;

/** One call as the mod made it. */
export interface FakeCall {
  method: string;
  args: unknown;
}

const PERSON = {
  baker: "0a1b2c3d4e5f60718293a4b5c6d7e8f9",
  keeper: "1b2c3d4e5f60718293a4b5c6d7e8f90a",
  sailor: "2c3d4e5f60718293a4b5c6d7e8f90a1b",
};

/** Three invented people of Exampleton: two addresses placed to the door and to the street, one "now",
 *  and one address abroad that no list on this computer can place. */
export const FAKE_PLACES: readonly Place[] = [
  {
    person: PERSON.baker,
    name: "Bea Baker",
    id: "home-1",
    kind: "address",
    label: "Home",
    text: `1 First Street, ${TOWN_NAME}`,
    since: null,
    position: { ...townPosition(-1500, -1560), precision: "building" },
    needs: null,
  },
  {
    person: PERSON.baker,
    name: "Bea Baker",
    id: "work-1",
    kind: "address",
    label: "Work",
    text: `The Bakery, Harbour Road, ${TOWN_NAME}`,
    since: null,
    position: { ...townPosition(300, 0), precision: "street" },
    needs: null,
  },
  {
    person: PERSON.keeper,
    name: "Kit Keeper",
    id: "now-1",
    kind: "now",
    label: "Staying at the lighthouse",
    text: `Lighthouse Road, ${TOWN_NAME}`,
    since: "2026-11",
    position: { ...townPosition(0, 4800), precision: "town" },
    needs: null,
  },
  {
    person: PERSON.sailor,
    name: "Sam Sailor",
    id: "home-2",
    kind: "address",
    label: "Home",
    text: "2 Example Quay, Elsewhere",
    since: null,
    position: null,
    needs: "GB",
  },
];

/** The town as an area the person downloaded. */
export function townArea(state: AreaState = "ready", id = "exampleton"): MapArea {
  const bytes = { ready: 480_000, partial: 240_000, downloading: 240_000, missing: 480_000 };
  return {
    id,
    name: TOWN_NAME,
    bounds: [...TOWN_BOUNDS],
    maxZoom: MAX_ZOOM,
    state,
    bytes: bytes[state],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const tileKey = ({ z, x, y }: TileAddress) => `${z}/${x}/${y}`;

/** Whether an area on the computer holds this square: all of a ready one, the western half of one that
 *  is part way, nothing of one whose folder is gone. */
function holds(area: MapArea, tile: TileAddress): boolean {
  if (area.state === "missing" || tile.z > area.maxZoom) return false;
  const [west, south, east, north] = tileBounds(tile);
  const [areaWest, areaSouth, areaEast, areaNorth] = area.bounds;
  // One that crosses the 180th meridian is as wide as the way round it.
  const width = areaEast > areaWest ? areaEast - areaWest : areaEast - areaWest + 360;
  const here = area.state === "ready" ? width : width / 2;
  const overlaps = [0, 360].some((turn) => west + turn < areaWest + here && east + turn > areaWest);
  return overlaps && south < areaNorth && north > areaSouth;
}

export class FakeMapData {
  /** What the mod is given in place of PM. */
  readonly host: MapHost;
  /** Every call made, refused ones included, in order. */
  readonly calls: FakeCall[] = [];
  /** The most `map.tile` calls that were ever waiting for an answer at one time. */
  mostTilesAtOnce = 0;

  private streaming: boolean;
  private townRule: boolean;
  private areas: MapArea[];
  private places: Place[];
  private layers: SharedLayer[];
  private ownPlaces: OwnPlace[];
  private readonly other: FakeMapOptions["other"];
  private readonly off = new Set<string>();
  /** Squares fetched once: PM keeps them, so they need no second fetch. */
  private readonly kept = new Set<string>();
  private showsPeople: boolean;
  private fault: TileFault | null = null;
  private delay = 0;

  private tilesOut = 0;
  private tokens = TILE_BURST;
  private filledAt = Date.now();

  private readonly handlers = new Set<(event: MapHostEvent) => void>();
  /** Events from before the mod listens wait for it, as the SDK holds them. */
  private early: MapHostEvent[] = [];
  private readonly cursors = new Map<string, Place>();

  constructor(options: FakeMapOptions = {}) {
    this.streaming = options.streaming ?? false;
    this.townRule = options.townRule ?? true;
    this.areas = structuredClone(options.areas ?? []);
    this.places = structuredClone([...(options.places ?? FAKE_PLACES)]);
    this.layers = structuredClone(options.layers ?? []);
    this.ownPlaces = structuredClone(options.ownPlaces ?? []);
    this.showsPeople = options.showedPeople ?? false;
    this.other = options.other;
    this.host = {
      call: (method, args) => this.call(method, args),
      mapTile: (tile) => this.call(MAP_CALL.tile, tile) as Promise<MapTile>,
      onEvent: (handler) => this.listen(handler),
    };
  }

  // ---- the switches --------------------------------------------------------------------------------

  /** The person turns streaming on or off in PM's window. */
  setStreaming(on: boolean) {
    this.streaming = on;
    this.mapChanged();
  }

  /** The person turns "only down to town level while people are shown" on or off. */
  setTownRule(on: boolean) {
    this.townRule = on;
    this.mapChanged();
  }

  /** An area appears, or the one with its id changes. */
  setArea(area: MapArea) {
    const at = this.areas.findIndex((a) => a.id === area.id);
    this.areas.splice(at < 0 ? this.areas.length : at, 1, structuredClone(area));
    this.mapChanged();
  }

  removeArea(id: string) {
    this.areas = this.areas.filter((a) => a.id !== id);
    this.mapChanged();
  }

  /** Every square that has to be fetched fails this way, until it is told `null`. What is already on
   *  the computer is not affected. */
  failTiles(code: TileFault | null) {
    this.fault = code;
  }

  /** Every square that has to be fetched takes this long. */
  slowTiles(ms: number) {
    this.delay = ms;
  }

  /** The person turns a permission off or on again in the Mods tab. */
  setPermission(permission: MapPermission, on: boolean) {
    if (on) this.off.delete(permission);
    else this.off.add(permission);
  }

  /** The address book is now this. */
  setPlaces(places: readonly Place[]) {
    this.places = structuredClone([...places]);
    this.peopleChanged();
  }

  /** The person's own places are now these. */
  setOwnPlaces(places: readonly OwnPlace[]) {
    this.ownPlaces = structuredClone([...places]);
    this.announce(MAP_EVENT.ownPlacesChanged, OWN_PLACES_PERMISSION);
  }

  /** One address or place changed, found by its `id`. */
  changePlace(id: string, change: Partial<Place>) {
    this.setPlaces(this.places.map((p) => (p.id === id ? { ...p, ...change } : p)));
  }

  /** A person was deleted, or moved to Trash. */
  removePerson(person: string) {
    this.setPlaces(this.places.filter((p) => p.person !== person));
  }

  /** The person presses "Show on map" on somebody's record. Sent as PM sends it: the keys, and nothing of
   *  who that is or where. */
  showPlace({ person, kind, id }: PlaceKey) {
    this.announce(MAP_EVENT.showPlace, PLACES_PERMISSION, { person, kind, id });
  }

  /** The calls made to one method, by their arguments. */
  callsTo(method: string): unknown[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }

  // ---- events --------------------------------------------------------------------------------------

  private listen(handler: (event: MapHostEvent) => void): () => void {
    this.handlers.add(handler);
    const waiting = this.early;
    this.early = [];
    for (const event of waiting) queueMicrotask(() => this.deliver(event));
    return () => this.handlers.delete(handler);
  }

  private deliver(event: MapHostEvent) {
    for (const handler of [...this.handlers]) handler(event);
  }

  private announce(name: string, permission: string, payload: unknown = {}) {
    if (this.off.has(permission)) return;
    const event: MapHostEvent = { name, payload };
    if (this.handlers.size === 0) this.early.push(event);
    else queueMicrotask(() => this.deliver(event));
  }

  private mapChanged() {
    this.announce(MAP_EVENT.mapChanged, MAP_PERMISSION);
  }

  private peopleChanged() {
    this.announce(MAP_EVENT.peopleChanged, PLACES_PERMISSION);
  }

  // ---- calls ---------------------------------------------------------------------------------------

  private async call(method: string, args?: unknown): Promise<unknown> {
    // What crosses the bridge is a copy, both ways: neither side can change what the other holds.
    const given = structuredClone(args) ?? {};
    this.calls.push({ method, args: given });
    // PM never answers in the turn it was asked in.
    await Promise.resolve();
    switch (method) {
      case MAP_CALL.status:
        this.allowed(MAP_PERMISSION);
        this.fields(given, []);
        return this.status();
      case MAP_CALL.tile:
        this.allowed(MAP_PERMISSION);
        return this.tile(given);
      case MAP_CALL.openMapData:
        this.allowed(MAP_PERMISSION);
        this.checkOpenMapData(given);
        return { opened: true };
      case MAP_CALL.places:
        this.allowed(PLACES_PERMISSION);
        return this.page(given);
      case MAP_CALL.placesDone:
        this.allowed(PLACES_PERMISSION);
        this.fields(given, []);
        this.setShowsPeople(false);
        return { done: true };
      case MAP_CALL.openPerson: {
        this.allowed(PLACES_PERMISSION);
        const { person } = this.fields(given, ["person"]);
        if (typeof person !== "string" || person === "") throw badArgs();
        // Opened for a person who has gone too: PM's People tab, on nobody.
        return { opened: true };
      }
      case MAP_CALL.setLayer:
        this.allowed(SHARE_PERMISSION);
        return this.takeLayer(given);
      case MAP_CALL.layers:
        this.allowed(LAYERS_PERMISSION);
        this.fields(given, []);
        this.setShowsPeople(true);
        return { layers: structuredClone(this.layers) };
      case MAP_CALL.layersDone:
        this.allowed(LAYERS_PERMISSION);
        this.fields(given, []);
        this.setShowsPeople(false);
        return { done: true };
      case MAP_CALL.ownPlaces:
        this.allowed(OWN_PLACES_PERMISSION);
        this.fields(given, []);
        this.setShowsPeople(true);
        return { places: structuredClone(this.ownPlaces) };
      case MAP_CALL.ownPlacesDone:
        this.allowed(OWN_PLACES_PERMISSION);
        this.fields(given, []);
        this.setShowsPeople(false);
        return { done: true };
      case MAP_CALL.offerPlaces:
        this.allowed(OFFER_PERMISSION);
        if (readOffered(this.fields(given, ["places"])) === null) throw badArgs();
        return { opened: true };
      default:
        if (this.other) return structuredClone(await this.other(method, given));
        throw refused(MAP_ERROR.unknownMethod, "PM has no call by that name.");
    }
  }

  private allowed(permission: string) {
    if (!this.off.has(permission)) return;
    throw new ModCallError({
      code: MAP_ERROR.notGranted,
      message: "That permission is off for this mod.",
      permission,
    });
  }

  /** The arguments, once they are an object with no field PM doesn't know. */
  private fields(args: unknown, known: string[]): Record<string, unknown> {
    if (!isRecord(args) || Object.keys(args).some((k) => !known.includes(k))) throw badArgs();
    return args;
  }

  private get streamMaxZoom(): MapStatus["streamMaxZoom"] {
    return this.showsPeople && this.townRule ? TOWN_ZOOM : MAX_ZOOM;
  }

  private status(): MapStatus {
    return {
      streaming: this.streaming,
      streamMaxZoom: this.streamMaxZoom,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      schema: "openmaptiles",
      attribution: "An invented town, not a real map",
      placesAttribution: "Places: an invented list",
      areas: structuredClone(this.areas),
    };
  }

  private async tile(args: unknown): Promise<MapTile> {
    this.takeToken();
    this.tilesOut++;
    this.mostTilesAtOnce = Math.max(this.mostTilesAtOnce, this.tilesOut);
    try {
      // Counted first, then answered: every square is out for a moment, the ones that need no fetch too,
      // so a mod that sends them all at once meets the limit here and not first in a real PM.
      await Promise.resolve();
      this.fields(args, ["z", "x", "y"]);
      if (!isTileAddress(args)) throw badArgs();
      // Only the network is slow or fails, so what the computer holds is answered first.
      if (!this.areas.some((a) => holds(a, args)) && !this.kept.has(tileKey(args))) {
        if (!this.streaming) return { status: "unavailable" };
        if (args.z > this.streamMaxZoom) return { status: "held" };
        await this.fetch(args);
      }
      const data = townTile(args);
      return data ? { status: "ok", data } : { status: "empty" };
    } finally {
      this.tilesOut--;
    }
  }

  private async fetch(tile: TileAddress) {
    const { delay, fault } = this;
    if (delay > 0) await new Promise((done) => setTimeout(done, delay));
    if (fault) throw refused(fault, FAULTS[fault]);
    this.kept.add(tileKey(tile));
  }

  private takeToken() {
    const now = Date.now();
    const earned = (Math.max(0, now - this.filledAt) * TILES_PER_SECOND) / 1000;
    this.tokens = Math.min(TILE_BURST, this.tokens + earned);
    this.filledAt = now;
    if (this.tilesOut >= MAX_TILES_AT_ONCE || this.tokens < 1) {
      throw refused(MAP_ERROR.rateLimited, "This mod is asking PM for the map too fast.");
    }
    this.tokens--;
  }

  private checkOpenMapData(args: unknown) {
    const { area, country } = this.fields(args, ["area", "country"]);
    if (area !== undefined && country !== undefined) throw badArgs();
    if (country !== undefined && !isCountryCode(country)) throw badArgs();
    if (area === undefined) return;
    const { bounds, name } = this.fields(area, ["bounds", "name"]);
    if (!isMapBounds(bounds) || (name !== undefined && typeof name !== "string")) throw badArgs();
  }

  /** When this changes how close PM streams, the status the mod read before is out of date, and it is told. */
  private setShowsPeople(on: boolean) {
    const before = this.streamMaxZoom;
    this.showsPeople = on;
    if (this.streamMaxZoom !== before) this.mapChanged();
  }

  /** The mod under test stands for Travel here. */
  private takeLayer(args: unknown): { count: number } {
    const layer = readLayer(this.fields(args, ["places", "routes", "spots"]));
    if (!layer) throw badArgs();
    const mod = "atlas.travel";
    const count = layer.routes.length + layer.spots.length;
    this.layers = this.layers.filter((l) => l.mod !== mod);
    if (count > 0) this.layers.push({ mod, name: "Travel", ...structuredClone(layer) });
    return { count };
  }

  private page(args: unknown): PlacesPage {
    const { cursor } = this.fields(args, ["cursor"]);
    this.places.sort(inOrder);
    let from = 0;
    if (cursor !== undefined) {
      const last = typeof cursor === "string" ? this.cursors.get(cursor) : undefined;
      if (!last) throw badArgs();
      // The row after the last one sent, by its place in the order and not by a count, so a person who
      // went meanwhile neither shifts the page nor comes back on it.
      from = this.places.findIndex((p) => inOrder(last, p) < 0);
    }
    // From here on this mod shows people, so the town-level rule holds until it says it doesn't.
    this.setShowsPeople(true);
    const rest = from < 0 ? [] : this.places.slice(from);
    const places = structuredClone(rest.slice(0, PLACES_PER_PAGE));
    if (rest.length <= PLACES_PER_PAGE) return { places, next: null };
    const next = `page-${this.cursors.size + 1}`;
    this.cursors.set(next, places[places.length - 1]);
    return { places, next };
  }
}

/** The fixed order pages are cut in: by person, then by row. */
function inOrder(a: Place, b: Place): number {
  const [x, y] = [`${a.person} ${a.id}`, `${b.person} ${b.id}`];
  return x < y ? -1 : x > y ? 1 : 0;
}

const refused = (code: string, message: string) => new ModCallError({ code, message });
const badArgs = () => refused(MAP_ERROR.badArgs, "Those aren't the arguments the call takes.");

/** PM's own sentences: a message never says what a website answered. */
const FAULTS: Record<TileFault, string> = {
  [MAP_ERROR.timedOut]: "The call took longer than PM allows.",
  [MAP_ERROR.hostNotPublic]: "PM won't connect to that address.",
  [MAP_ERROR.hostUnresolved]: "PM couldn't find that website.",
  [MAP_ERROR.unreachable]: "PM couldn't reach that website.",
  [MAP_ERROR.tooLarge]: "That website's answer is larger than PM allows.",
};

export function fakeMapData(options?: FakeMapOptions): FakeMapData {
  return new FakeMapData(options);
}
