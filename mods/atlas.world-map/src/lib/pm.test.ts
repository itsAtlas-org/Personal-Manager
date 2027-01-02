// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { TOWN_BOUNDS, townTile } from "../../../../src/kit/fakeTown";
import type { ModHost } from "../../../../src/kit/host";
import { squaresIn } from "../map/view";
import { OWN, area, memoryPm, refuse, status, type MemoryPm } from "../testing";
import {
  CODE,
  connectPm,
  getStored,
  mapStatus,
  mapLayers,
  ownPlaces,
  mapTile,
  nothingPrivate,
  openMapData,
  PmAnswerError,
  PmError,
  setStored,
} from "./pm";

afterEach(() => connectPm(null));

/** The error `asking` ended with, once PM has answered. */
async function errorOf(pm: MemoryPm, asking: Promise<unknown>): Promise<PmError> {
  const caught = asking.then(
    () => null,
    (error: unknown) => error,
  );
  await pm.quiet();
  const error = await caught;
  expect(error).toBeInstanceOf(PmError);
  return error as PmError;
}
async function answerTo<T>(pm: MemoryPm, asking: Promise<T>): Promise<T> {
  await pm.quiet();
  return asking;
}

describe("map.status", () => {
  it("is read as PM gives it", async () => {
    const answer = status({ streaming: true, streamMaxZoom: 10, areas: [area()] });
    const pm = await memoryPm({ answers: { "map.status": answer } });
    expect(await answerTo(pm, mapStatus())).toEqual(answer);
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another schema", { ...status(), schema: "other" }],
    ["no credit", status({ attribution: " " })],
    ["an area off the globe", status({ areas: [area({ bounds: [0, 0, 400, 1] })] })],
  ])("is refused when it is %s", async (_, answer) => {
    const pm = await memoryPm({ answers: { "map.status": answer } });
    expect(await errorOf(pm, mapStatus())).toBeInstanceOf(PmAnswerError);
  });
});

describe("map.tile", () => {
  const SQUARE = { z: 3, x: 4, y: 5 };

  it.each(["empty", "unavailable", "held"])("%s is passed on", async (answer) => {
    const pm = await memoryPm({ answers: { "map.tile": { status: answer } } });
    expect(await answerTo(pm, mapTile(SQUARE))).toEqual({ status: answer });
    expect(pm.of("map.tile")).toEqual([SQUARE]);
  });

  it("brings the data over the bridge, for a square and nothing more", async () => {
    const map = fakeMapData({ streaming: true });
    const pm = await memoryPm({ map });
    const { x, y } = squaresIn([...TOWN_BOUNDS], 14)[0];
    const asked = { z: 14, x, y, extra: 1 };
    const answer = await answerTo(pm, mapTile(asked));
    expect(answer).toEqual({ status: "ok", data: townTile({ z: 14, x, y }) });
    expect(pm.of("map.tile")).toEqual([{ z: 14, x, y }]);
  });

  /** What the kit hands over for these bytes. */
  const given = (...bytes: number[]) => {
    const data = Uint8Array.from(bytes).buffer;
    connectPm({ mapTile: async () => ({ status: "ok", data }) } as unknown as ModHost);
    return mapTile(SQUARE);
  };

  it.each([
    ["one piece", [26, 1, 0]],
    ["two pieces", [26, 1, 0, 26, 2, 0, 0]],
    ["a piece longer than one byte can say", [26, 128, 1, ...Array<number>(128).fill(0)]],
  ])("takes data of %s", async (_, bytes) => {
    expect(await given(...bytes)).toMatchObject({ status: "ok" });
  });

  it.each([
    ["still packed", [31, 139, 8, 0, 0, 0]],
    ["cut short", [26, 1, 0, 26, 9, 0, 0]],
    ["cut short inside a length", [26, 128]],
    ["cut short after a piece's number", [26]],
    ["a web page", [...new TextEncoder().encode("<!doctype html>")]],
  ])("refuses data that is %s", async (_, bytes) => {
    await expect(given(...bytes)).rejects.toBeInstanceOf(PmAnswerError);
  });

  it.each([null, {}, { status: "ok" }, { status: "ok", data: [1] }, { status: "later" }])(
    "is refused when it is %j",
    async (answer) => {
      const pm = await memoryPm({ answers: { "map.tile": answer } });
      expect(await errorOf(pm, mapTile(SQUARE))).toBeInstanceOf(PmAnswerError);
    },
  );
});

describe("ui.openMapData", () => {
  it("opens plainly, on an area, or on a country's postcode list", async () => {
    const pm = await memoryPm();
    await answerTo(pm, openMapData());
    await answerTo(pm, openMapData({ bounds: [1, 2, 3, 4] }));
    await answerTo(pm, openMapData({ country: "GB" }));
    expect(pm.of("ui.openMapData")).toEqual([
      {},
      { area: { bounds: [1, 2, 3, 4] } },
      { country: "GB" },
    ]);
  });

  it("says so when PM opened nothing", async () => {
    const pm = await memoryPm({ answers: { "ui.openMapData": {} } });
    expect(await errorOf(pm, openMapData())).toBeInstanceOf(PmAnswerError);
  });
});

describe("nothing private is shown any more", () => {
  it("counts only once PM has said that it knows", async () => {
    const pm = await memoryPm({ answers: { "people.done": { done: true } } });
    await answerTo(pm, nothingPrivate());
    pm.answer("people.done", {});
    expect(await errorOf(pm, nothingPrivate())).toBeInstanceOf(PmAnswerError);
    expect(pm.of("map.layersDone")).toEqual([]);
  });

  it("is said by the other right when the one to people was taken away, and by none for any other trouble", async () => {
    const pm = await memoryPm({
      answers: { "people.done": refuse("MOD-2001"), "map.layersDone": { done: true } },
    });
    await answerTo(pm, nothingPrivate());
    expect(pm.of("map.layersDone")).toHaveLength(1);
    pm.answer("people.done", refuse("MOD-9001"));
    expect((await errorOf(pm, nothingPrivate())).code).toBe("MOD-9001");
    expect(pm.of("map.layersDone")).toHaveLength(1);
    // With both of them gone there is the right to the person's own places, and after that nothing.
    for (const call of ["people.done", "map.layersDone"]) pm.answer(call, refuse("MOD-2001"));
    pm.answer("places.done", { done: true });
    await answerTo(pm, nothingPrivate());
    pm.answer("places.done", refuse("MOD-2001"));
    expect((await errorOf(pm, nothingPrivate())).code).toBe("MOD-2001");
    expect(pm.of("places.done")).toHaveLength(2);
  });
});

describe("the travels", () => {
  it("are read by the kit's rules, and refused whole when they break one", async () => {
    const layer = { mod: "atlas.travel", name: "Travel", places: [], routes: [], spots: [] };
    const pm = await memoryPm({ answers: { "map.layers": { layers: [layer] } } });
    expect(await answerTo(pm, mapLayers())).toEqual([layer]);
    pm.answer("map.layers", { layers: [{ ...layer, spots: [[0, 0, 0, 2026, 1]] }] });
    expect(await errorOf(pm, mapLayers())).toBeInstanceOf(PmAnswerError);
  });
});

describe("the person's own places", () => {
  it("are read by the kit's rules, and refused whole when they break one", async () => {
    const pm = await memoryPm({ answers: { "places.read": { places: OWN } } });
    expect(await answerTo(pm, ownPlaces())).toEqual(OWN);
    pm.answer("places.read", { places: [{ ...OWN[0], at: [0, 91] }] });
    expect(await errorOf(pm, ownPlaces())).toBeInstanceOf(PmAnswerError);
  });
});

describe("storage", () => {
  it("is written over the revision it was read at, and never before it was read", async () => {
    const pm = await memoryPm({ seed: { view: 1 } });
    expect((await errorOf(pm, setStored("view", 2))).code).toBeNull();
    expect(await answerTo(pm, getStored("view"))).toBe(1);
    await answerTo(pm, setStored("view", 2));
    await answerTo(pm, setStored("view", 3));
    expect(pm.storage.get("view")).toEqual({ value: 3, revision: 3 });
    pm.storage.set("view", { value: 9, revision: 9 });
    expect((await errorOf(pm, setStored("view", 4))).code).toBe(CODE.staleRevision);
    expect(pm.storage.get("view")?.value).toBe(9);
  });
});

describe("what goes wrong", () => {
  it("PM's refusal keeps its code and its words", async () => {
    const pm = await memoryPm({ answers: { "map.status": refuse("MOD-6002", "No network.") } });
    const error = await errorOf(pm, mapStatus());
    expect([error.code, error.message, error.gone]).toEqual(["MOD-6002", "No network.", false]);
  });

  it("a connection that ended is told apart from a refusal", async () => {
    const pm = await memoryPm();
    pm.tell("session.closed", { payload: { reason: "tab" } });
    await pm.pm.settle();
    expect((await errorOf(pm, mapStatus())).gone).toBe(true);
    connectPm(null);
    await expect(mapStatus()).rejects.toMatchObject({ gone: true });
  });

  it("the codes acted on are PM's", () => {
    const rust = (name: string) => new RegExp(`Self::${name} => "(MOD-\\d{4})"`).exec(errorRs)?.[1];
    expect(CODE).toEqual({
      unknownCall: rust("UnknownMethod"),
      badArgs: rust("BadArgs"),
      permissionOff: rust("NotGranted"),
      tooFast: rust("RateLimited"),
      staleRevision: rust("StaleRevision"),
    });
  });
});
