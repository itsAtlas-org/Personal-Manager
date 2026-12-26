// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The stand-in for PM's map data (fakeMapData.ts) and the invented town it draws (fakeTown.ts): the
// rules a map mod will be tested against, and squares that MapLibre's own reader can read. The call
// shapes themselves are held to the shared examples by src/components/mods/mapDataContract.test.ts.

// MapLibre's own reader of a square and what it reads with: both come with maplibre-gl, which PM pins.
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FAKE_PLACES, fakeMapData, townArea, type FakeMapData } from "./fakeMapData";
import { TOWN_MIDDLE, TOWN_NAME, tileAt, tileBounds, townTile } from "./fakeTown";
import {
  MAP_CALL,
  MAP_ERROR,
  MAP_EVENT,
  MAX_TILES_AT_ONCE,
  PLACES_PER_PAGE,
  TILE_BURST,
  TILES_PER_SECOND,
  readMapStatus,
  readMapTile,
  readPlacesPage,
  type MapHostEvent,
  type Place,
} from "./mapData";

const TOWN = (z: number) => tileAt(z, TOWN_MIDDLE);
const status = async (pm: FakeMapData) => readMapStatus(await pm.host.call(MAP_CALL.status));
const places = async (pm: FakeMapData, cursor?: string) =>
  readPlacesPage(await pm.host.call(MAP_CALL.places, cursor === undefined ? {} : { cursor }));
const tile = async (pm: FakeMapData, z: number) =>
  readMapTile(await pm.host.mapTile(TOWN(z))).status;
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "answered",
    (e: { code?: string }) => e.code,
  );

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the stand-in's map", () => {
  it("has nothing until the person chooses, then what they chose", async () => {
    const pm = fakeMapData();
    expect(await status(pm)).toMatchObject({ streaming: false, streamMaxZoom: 14, areas: [] });
    expect(await tile(pm, 5)).toBe("unavailable");
    pm.setStreaming(true);
    expect(await tile(pm, 5)).toBe("ok");
    pm.setStreaming(false);
    // Fetched once is kept; its neighbour never was.
    expect(await tile(pm, 5)).toBe("ok");
    expect(await tile(pm, 6)).toBe("unavailable");
  });

  it("serves an area by what is really on the computer", async () => {
    const pm = fakeMapData({ areas: [townArea("ready")] });
    expect(await tile(pm, 14)).toBe("ok");
    expect(await pm.host.mapTile({ z: 14, x: 0, y: 0 })).toEqual({ status: "unavailable" });

    // Part way: the western half is here and the eastern isn't.
    pm.setArea(townArea("partial"));
    const { x, y } = TOWN(14);
    expect((await pm.host.mapTile({ z: 14, x: x - 1, y })).status).toBe("ok");
    expect((await pm.host.mapTile({ z: 14, x: x + 1, y })).status).toBe("unavailable");

    pm.setArea(townArea("missing"));
    expect((await status(pm)).areas).toHaveLength(1);
    expect(await tile(pm, 14)).toBe("unavailable");
    pm.removeArea("exampleton");
    expect((await status(pm)).areas).toEqual([]);

    // One across the 180th meridian is the short way round, on both sides of it.
    pm.setArea({ ...townArea(), bounds: [179, -10, -179, 10] });
    expect((await pm.host.mapTile({ z: 6, x: 63, y: 32 })).status).toBe("ok");
    expect((await pm.host.mapTile({ z: 6, x: 0, y: 32 })).status).toBe("ok");
    expect((await pm.host.mapTile({ z: 6, x: 32, y: 32 })).status).toBe("unavailable");
  });

  it("answers bare land as empty, and each square with a buffer of its own", async () => {
    const pm = fakeMapData({ streaming: true });
    const { x, y } = TOWN(14);
    expect(await pm.host.mapTile({ z: 14, x: x + 1, y: y - 2 })).toEqual({ status: "empty" });
    const [a, b] = [await pm.host.mapTile(TOWN(14)), await pm.host.mapTile(TOWN(14))];
    if (a.status !== "ok" || b.status !== "ok") throw new Error("the town is there");
    expect(a.data).not.toBe(b.data);
    new Uint8Array(a.data).fill(0);
    expect(new Uint8Array(b.data)).toEqual(new Uint8Array(townTile(TOWN(14))!));
  });

  it("holds streets back from the first time people are asked for, whatever comes after", async () => {
    const pm = fakeMapData({ streaming: true });
    expect(await tile(pm, 12)).toBe("ok");
    await places(pm);
    expect((await status(pm)).streamMaxZoom).toBe(10);
    expect(await tile(pm, 10)).toBe("ok");
    expect(await tile(pm, 11)).toBe("held");
    // What is on the computer already is not streamed, so it isn't held.
    expect(await tile(pm, 12)).toBe("ok");
    pm.setArea(townArea("ready"));
    expect(await tile(pm, 14)).toBe("ok");
    pm.removeArea("exampleton");
    expect(await tile(pm, 14)).toBe("held");
    // With streaming off, that is the reason given.
    pm.setStreaming(false);
    expect(await tile(pm, 14)).toBe("unavailable");
    pm.setStreaming(true);
    pm.setTownRule(false);
    expect((await status(pm)).streamMaxZoom).toBe(14);
    expect(await tile(pm, 14)).toBe("ok");
  });

  it("holds streets back until the mod says it shows nobody, over a closed tab too", async () => {
    const pm = fakeMapData({ streaming: true, showedPeople: true });
    expect((await status(pm)).streamMaxZoom).toBe(10);
    expect(await tile(pm, 12)).toBe("held");
    const heard: string[] = [];
    pm.host.onEvent((event: MapHostEvent) => heard.push(event.name));
    expect(await pm.host.call(MAP_CALL.placesDone)).toEqual({ done: true });
    expect(heard).toEqual([MAP_EVENT.mapChanged]);
    expect(await tile(pm, 12)).toBe("ok");
    await places(pm);
    expect(await tile(pm, 13)).toBe("held");
  });

  it("says the map changed when asking for people lowers how close it streams, and only then", async () => {
    const heardBy = (pm: FakeMapData) => {
      const heard: string[] = [];
      pm.host.onEvent((event: MapHostEvent) => heard.push(event.name));
      return heard;
    };
    const pm = fakeMapData({ streaming: true });
    const heard = heardBy(pm);
    await status(pm);
    expect(heard).toEqual([]);
    await places(pm);
    expect(heard).toEqual([MAP_EVENT.mapChanged]);
    expect((await status(pm)).streamMaxZoom).toBe(10);
    // It is as low as it goes: the next page changes nothing.
    await places(pm);
    expect(heard).toHaveLength(1);

    const free = fakeMapData({ streaming: true, townRule: false });
    const nothing = heardBy(free);
    await places(free);
    expect(nothing).toEqual([]);
    expect((await status(free)).streamMaxZoom).toBe(14);
  });

  it("fails and dawdles only over squares it has to fetch", async () => {
    const pm = fakeMapData({ streaming: true, areas: [townArea()] });
    for (const code of ["MOD-3005", "MOD-6002", "MOD-6003", "MOD-6004", "MOD-6006"] as const) {
      pm.failTiles(code);
      expect(await codeOf(pm.host.mapTile({ z: 9, x: 0, y: 0 }))).toBe(code);
      expect(await tile(pm, 14)).toBe("ok");
    }
    pm.failTiles(null);
    pm.slowTiles(3000);
    let done = false;
    const slow = pm.host.mapTile({ z: 9, x: 0, y: 0 }).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await slow).status).toBe("ok");
  });

  it("allows twelve squares at once and forty a second", async () => {
    const pm = fakeMapData({ streaming: true });
    pm.slowTiles(1000);
    const sent = Array.from({ length: MAX_TILES_AT_ONCE + 1 }, (_, x) =>
      codeOf(pm.host.mapTile({ z: 9, x, y: 0 })),
    );
    await vi.advanceTimersByTimeAsync(1000);
    const said = await Promise.all(sent);
    expect(said.filter((s) => s === "answered")).toHaveLength(MAX_TILES_AT_ONCE);
    expect(said[MAX_TILES_AT_ONCE]).toBe(MAP_ERROR.rateLimited);
    expect(pm.mostTilesAtOnce).toBe(MAX_TILES_AT_ONCE);

    // Nor is a square that needs no fetch free: one on the computer, or one PM holds back. A queue that
    // sends too many is found out on a downloaded area too, where nothing is slow.
    const quick = fakeMapData({ streaming: true, areas: [townArea()] });
    await places(quick);
    for (const at of [TOWN(14), { z: 14, x: 0, y: 0 }]) {
      const all = Array.from({ length: MAX_TILES_AT_ONCE + 1 }, () =>
        codeOf(quick.host.mapTile(at)),
      );
      const answers = await Promise.all(all);
      expect(answers.filter((s) => s === "answered")).toHaveLength(MAX_TILES_AT_ONCE);
      expect(answers.filter((s) => s === MAP_ERROR.rateLimited)).toHaveLength(1);
    }
    expect(quick.mostTilesAtOnce).toBe(MAX_TILES_AT_ONCE);

    // One after another, no time passing: the burst, and then the pace.
    const fresh = fakeMapData({ areas: [townArea()] });
    for (let i = 0; i < TILE_BURST; i++) expect(await tile(fresh, 14)).toBe("ok");
    expect(await codeOf(fresh.host.mapTile(TOWN(14)))).toBe(MAP_ERROR.rateLimited);
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < TILES_PER_SECOND; i++) expect(await tile(fresh, 14)).toBe("ok");
    expect(await codeOf(fresh.host.mapTile(TOWN(14)))).toBe(MAP_ERROR.rateLimited);
  });
});

describe("the stand-in's people", () => {
  const many = (count: number): Place[] =>
    Array.from({ length: count }, (_, i) => ({
      ...FAKE_PLACES[0],
      person: String(i).padStart(32, "0"),
      id: `row-${i}`,
    }));

  it("come a page at a time, each once, and nobody who went meanwhile", async () => {
    const all = many(2 * PLACES_PER_PAGE + 1);
    const pm = fakeMapData({ places: [...all].reverse() });
    const first = await places(pm);
    expect(first.places).toEqual(all.slice(0, PLACES_PER_PAGE));
    // One person goes from the page already read and one from the page still to come.
    pm.removePerson(all[3].person);
    pm.removePerson(all[PLACES_PER_PAGE].person);
    const second = await places(pm, first.next!);
    expect(second.places).toEqual(all.slice(PLACES_PER_PAGE + 1));
    expect(second.next).toBeNull();
  });

  it("say when they change, and a copy handed out is not the address book", async () => {
    const pm = fakeMapData();
    const heard: string[] = [];
    // Nobody listens yet: the event waits, as the SDK holds it.
    pm.changePlace("home-1", { label: "Mum's" });
    const stop = pm.host.onEvent((event: MapHostEvent) => heard.push(event.name));
    await Promise.resolve();
    expect(heard).toEqual([MAP_EVENT.peopleChanged]);
    const read = await places(pm);
    expect(read.places.find((p) => p.id === "home-1")?.label).toBe("Mum's");
    // Asking for people turned street detail off, so the first read says that the map changed too.
    await Promise.resolve();
    expect(heard).toEqual([MAP_EVENT.peopleChanged, MAP_EVENT.mapChanged]);
    read.places[0].name = "changed by the mod";
    pm.removePerson(FAKE_PLACES[0].person);
    await Promise.resolve();
    const all = [MAP_EVENT.peopleChanged, MAP_EVENT.mapChanged, MAP_EVENT.peopleChanged];
    expect(heard).toEqual(all);
    const names = (await places(pm)).places.map((p) => p.name);
    expect(names).toEqual(["Kit Keeper", "Sam Sailor"]);
    // A pin can outlive its person by a moment: the click still opens PM's People tab, on nobody.
    expect(await pm.host.call(MAP_CALL.openPerson, { person: FAKE_PLACES[0].person })).toEqual({
      opened: true,
    });
    stop();
    pm.setPlaces([]);
    await Promise.resolve();
    expect(heard).toEqual(all);
  });

  it("writes down every call, and passes on the ones that aren't the map's", async () => {
    const pm = fakeMapData({ other: (method) => ({ method, value: null, revision: 0 }) });
    await pm.host.call("storage.get", { key: "view" });
    await pm.host.call(MAP_CALL.openPerson, { person: FAKE_PLACES[0].person });
    expect(pm.calls).toEqual([
      { method: "storage.get", args: { key: "view" } },
      { method: MAP_CALL.openPerson, args: { person: FAKE_PLACES[0].person } },
    ]);
    expect(pm.callsTo(MAP_CALL.openPerson)).toHaveLength(1);
    expect(await codeOf(fakeMapData().host.call("storage.get", { key: "view" }))).toBe(
      MAP_ERROR.unknownMethod,
    );
  });
});

describe("the invented town", () => {
  const read = (z: number, dx = 0, dy = 0) => {
    const at = TOWN(z);
    const bytes = townTile({ z, x: at.x + dx, y: at.y + dy });
    return bytes && new VectorTile(new PbfReader(bytes));
  };
  const named = (map: VectorTile, layer: string) => {
    const features = map.layers[layer];
    return Array.from({ length: features.length }, (_, i) => features.feature(i));
  };

  it("draws squares MapLibre's reader reads, in the schema's layers, at every zoom", () => {
    for (let z = 0; z <= 14; z++) {
      const map = read(z)!;
      expect(map.layers.place?.length ?? 0, `zoom ${z}`).toBe(1);
      expect(named(map, "place")[0].properties).toMatchObject({ class: "town", name: TOWN_NAME });
      for (const layer of Object.values(map.layers)) {
        expect(layer.version).toBe(2);
        expect(layer.extent).toBe(4096);
        for (let i = 0; i < layer.length; i++) {
          const feature = layer.feature(i);
          const [west, north, east, south] = feature.bbox();
          // Far inside what MapLibre accepts, so nothing is cut or complained of.
          expect(Math.min(west, north), `${layer.name} at ${z}`).toBeGreaterThanOrEqual(-128);
          expect(Math.max(east, south), `${layer.name} at ${z}`).toBeLessThanOrEqual(4096 + 128);
        }
      }
    }
    expect(Object.keys(read(14)!.layers).sort()).toEqual([
      "building",
      "landcover",
      "landuse",
      "place",
      "transportation",
      "transportation_name",
    ]);
    // Streets come in as it gets closer, as they do on a real map.
    expect(read(6)!.layers.transportation).toBeUndefined();
    expect(named(read(8)!, "transportation")).toHaveLength(2);
    expect(read(12)!.layers.transportation.length).toBeGreaterThan(10);
  });

  it("puts its shapes where its addresses are", () => {
    const at = TOWN(14);
    const place = named(read(14)!, "place")[0].toGeoJSON(at.x, at.y, at.z);
    expect(place.geometry.type).toBe("Point");
    const [lon, lat] = (place.geometry as { coordinates: number[] }).coordinates;
    expect(lon).toBeCloseTo(TOWN_MIDDLE.lon, 4);
    expect(lat).toBeCloseTo(TOWN_MIDDLE.lat, 4);
    const [west, south, east, north] = tileBounds(at);
    expect(west <= lon && lon < east && south < lat && lat <= north).toBe(true);
  });

  it("is an island with sea all round it, cut out as a hole", () => {
    const water = named(read(10)!, "water")[0];
    expect(water.type).toBe(3);
    const { geometry } = water.toGeoJSON(TOWN(10).x, TOWN(10).y, 10);
    // One polygon of two rings: the reader sorts rings by the way they wind.
    expect(geometry.type).toBe("Polygon");
    expect((geometry as { coordinates: unknown[] }).coordinates).toHaveLength(2);
    // Mid-town has no sea in it; far off there is only sea, over the whole square; and on the
    // island's bare land there is nothing at all.
    expect(read(14)!.layers.water).toBeUndefined();
    const sea = read(14, 20, 0)!;
    expect(Object.keys(sea.layers)).toEqual(["water"]);
    expect(named(sea, "water").map((f) => f.bbox())).toEqual([[-128, -128, 4224, 4224]]);
    expect(read(14, 1, -2)).toBeNull();
  });
});
