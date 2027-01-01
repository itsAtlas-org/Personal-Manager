// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map contract (#1269) held to its examples: tests/map-data-fixtures.json says what each call takes,
// answers and refuses, and the mod kit's readers (src/kit/mapData.ts) and its stand-in for PM
// (src/kit/fakeMapData.ts) must both agree with it. PM's Rust side reads the same file for the calls it
// serves (src-tauri/src/mods/api/map_tests.rs), which is what keeps the stand-in and PM from drifting
// apart.
//
// It lives here and not in src/kit because the kit's import fence gives no kit file a way to the
// repository's tests/ or to the bridge, and this needs both.

import { describe, expect, it } from "vitest";

import fixtures from "../../../tests/map-data-fixtures.json";
import { ModCallError } from "../../kit/host";
import { FAKE_PLACES, fakeMapData, townArea, type MapPermission } from "../../kit/fakeMapData";
import {
  LAYER_LIMITS,
  LAYERS_PERMISSION,
  MAP_CALL,
  MAP_ERROR,
  MAP_EVENT,
  MAP_PERMISSION,
  MAX_TILES_AT_ONCE,
  MAX_ZOOM,
  MIN_ZOOM,
  MapAnswerError,
  OFFER_PERMISSION,
  OWN_PLACES_PERMISSION,
  PLACES_PERMISSION,
  PLACES_PER_PAGE,
  SHARE_PERMISSION,
  TILES_PER_SECOND,
  TILE_BURST,
  TOWN_ZOOM,
  readLayers,
  readMapStatus,
  readMapTile,
  readOwnPlaces,
  readPlacesPage,
  readShowPlace,
  type MapHostEvent,
  type PlaceKey,
} from "../../kit/mapData";
import { MOD_ERRORS, MOD_EVENTS } from "./modBridge";

interface Examples {
  permission: string;
  args: { accepted: unknown[]; refused: unknown[] };
  replies: { accepted: unknown[]; refused: { why: string; reply: unknown }[] };
}
const CALLS = Object.entries(fixtures.calls as Record<string, Examples>);

/** An example answer as the page gets it: a square's length becomes a buffer of that length. */
function asAnswered(example: unknown): unknown {
  if (typeof example !== "object" || example === null || !("byteLength" in example)) return example;
  const { byteLength, ...rest } = example as { byteLength: number };
  return { ...rest, data: new ArrayBuffer(byteLength) };
}

const opened = (value: unknown) => {
  expect(value).toEqual({ opened: true });
  return value;
};
const done = (value: unknown) => {
  expect(value).toEqual({ done: true });
  return value;
};
const PERMISSIONS: readonly MapPermission[] = [
  MAP_PERMISSION,
  PLACES_PERMISSION,
  SHARE_PERMISSION,
  LAYERS_PERMISSION,
  OWN_PLACES_PERMISSION,
  OFFER_PERMISSION,
];
const READERS: Record<string, (value: unknown) => unknown> = {
  [MAP_CALL.status]: readMapStatus,
  [MAP_CALL.tile]: readMapTile,
  [MAP_CALL.places]: readPlacesPage,
  [MAP_CALL.placesDone]: done,
  [MAP_CALL.layers]: (value) => ({ layers: readLayers(value) }),
  [MAP_CALL.layersDone]: done,
  [MAP_CALL.ownPlaces]: (value) => ({ places: readOwnPlaces(value) }),
  [MAP_CALL.ownPlacesDone]: done,
  [MAP_CALL.setLayer]: (value) => {
    expect(value).toEqual({ count: expect.any(Number) });
    return value;
  },
  [MAP_CALL.openMapData]: opened,
  [MAP_CALL.openPerson]: opened,
  [MAP_CALL.offerPlaces]: opened,
};

describe("the map contract's examples", () => {
  it("name every call and event, and no other", () => {
    expect(CALLS.map(([name]) => name).sort()).toEqual(Object.values(MAP_CALL).sort());
    expect(Object.keys(fixtures.events).sort()).toEqual(Object.values(MAP_EVENT).sort());
  });

  it("say the limits the kit says", () => {
    expect(fixtures.limits).toEqual({
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      townZoom: TOWN_ZOOM,
      tilesAtOnce: MAX_TILES_AT_ONCE,
      tilesPerSecond: TILES_PER_SECOND,
      tileBurst: TILE_BURST,
      placesPerPage: PLACES_PER_PAGE,
    });
    expect(fixtures.layerLimits).toEqual(LAYER_LIMITS);
  });

  it("are what the kit's readers accept, field for field", () => {
    for (const [name, { replies }] of CALLS) {
      expect(replies.accepted.length, name).toBeGreaterThan(0);
      for (const example of replies.accepted) {
        const answer = asAnswered(example);
        expect(READERS[name](answer), name).toEqual(answer);
      }
    }
  });

  it("are refused by the readers where they should be, without repeating the answer", () => {
    for (const [name, { replies }] of CALLS) {
      for (const { why, reply } of replies.refused) {
        const read = () => READERS[name](asAnswered(reply));
        expect(read, `${name}: ${why}`).toThrow(MapAnswerError);
        expect(read, why).not.toThrow(/Bea|First Street|Exampleton/);
      }
    }
  });

  it("are read without the fields a later PM may add", () => {
    const [first] = fixtures.calls["people.places"].replies.accepted[1].places;
    const page = { places: [{ ...first, phone: "a later field" }], next: null, total: 1 };
    expect(readPlacesPage(page)).toEqual({ places: [first], next: null });
  });

  it("are read from the PM before the credit for the lists as if no list were there", () => {
    const { placesAttribution, ...before } = fixtures.calls["map.status"].replies.accepted[1];
    expect(placesAttribution).toBeTruthy();
    expect(readMapStatus(before).placesAttribution).toBeNull();
    expect(() => readMapStatus({ ...before, placesAttribution: "" })).toThrow(MapAnswerError);
  });

  it("are answered alike by the stand-in, from the permission each call needs", async () => {
    for (const [name, { args, permission }] of CALLS) {
      expect(PERMISSIONS, name).toContain(permission);
      const pm = fakeMapData({ streaming: true, areas: [townArea()] });
      for (const example of args.accepted) {
        const answer = await pm.host.call(name, example);
        expect(READERS[name](answer), name).toEqual(answer);
      }
      for (const example of args.refused) {
        const said = await pm.host.call(name, example).catch((e: unknown) => e);
        expect(said, `${name} ${JSON.stringify(example)}`).toBeInstanceOf(ModCallError);
        expect((said as ModCallError).code, JSON.stringify(example)).toBe(MAP_ERROR.badArgs);
      }
      pm.setPermission(permission as MapPermission, false);
      const said = await pm.host.call(name, args.accepted[0]).catch((e: unknown) => e);
      expect(said, name).toMatchObject({ code: MAP_ERROR.notGranted, permission });
      // And no other permission is asked for.
      const only = fakeMapData();
      for (const other of PERMISSIONS) if (other !== permission) only.setPermission(other, false);
      await expect(only.host.call(name, args.accepted[0]), name).resolves.toBeDefined();
    }
  });

  it("send the events they show, and none for a permission that is off", async () => {
    for (const [name, { permission, payload }] of Object.entries(fixtures.events)) {
      const pm = fakeMapData();
      const heard: MapHostEvent[] = [];
      pm.host.onEvent((event) => heard.push(event));
      const change = () => {
        if (name === MAP_EVENT.mapChanged) pm.setStreaming(true);
        else if (name === MAP_EVENT.showPlace) pm.showPlace(payload as PlaceKey);
        else if (name === MAP_EVENT.ownPlacesChanged) pm.setOwnPlaces([]);
        else pm.setPlaces([]);
      };
      change();
      await Promise.resolve();
      expect(heard).toEqual([{ name, payload }]);
      pm.setPermission(permission as typeof MAP_PERMISSION, false);
      change();
      await Promise.resolve();
      expect(heard, name).toHaveLength(1);
    }
  });
});

describe("the place a map is asked to open on", () => {
  const { accepted, refused } = fixtures.events["map.showPlace"];

  it("is read as its three keys, and as nothing from anything else", () => {
    for (const example of accepted) expect(readShowPlace(example)).toEqual(example);
    for (const example of refused) {
      expect(readShowPlace(example), JSON.stringify(example)).toBeNull();
    }
    for (const other of [null, undefined, "12"]) expect(readShowPlace(other)).toBeNull();
    // A field of a later PM's is left out.
    expect(readShowPlace({ ...accepted[0], since: "2026" })).toEqual(accepted[0]);
  });

  it("is sent without who it is or where", async () => {
    const pm = fakeMapData();
    const heard: MapHostEvent[] = [];
    pm.host.onEvent((event) => heard.push(event));
    pm.showPlace(FAKE_PLACES[0]);
    await Promise.resolve();
    const { person, kind, id } = FAKE_PLACES[0];
    expect(heard).toEqual([{ name: MAP_EVENT.showPlace, payload: { person, kind, id } }]);
  });
});

describe("the map contract and the PM there is today", () => {
  it("uses the codes PM already has", () => {
    expect(MAP_ERROR).toEqual({
      unknownMethod: MOD_ERRORS.unknownMethod,
      badArgs: MOD_ERRORS.badArgs,
      notGranted: MOD_ERRORS.notGranted,
      rateLimited: MOD_ERRORS.rateLimited,
      timedOut: MOD_ERRORS.callTimedOut,
      hostNotPublic: MOD_ERRORS.hostNotPublic,
      hostUnresolved: MOD_ERRORS.hostUnresolved,
      unreachable: MOD_ERRORS.networkUnavailable,
      tooLarge: MOD_ERRORS.responseTooLarge,
    });
  });

  it("passes on every event of it", () => {
    for (const name of Object.values(MAP_EVENT)) expect(MOD_EVENTS).toContain(name);
  });
});
