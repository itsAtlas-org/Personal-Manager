// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import type { ModHost } from "../../../../src/kit/host";
import { area, memoryPm, refuse, status, type MemoryPm } from "../testing";
import {
  CODE,
  connectPm,
  getStored,
  mapStatus,
  mapTile,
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
    const pm = await memoryPm({
      answers: { "map.status": status({ streaming: true, streamMaxZoom: 10, areas: [area()] }) },
    });
    expect(await answerTo(pm, mapStatus())).toEqual({
      streaming: true,
      streamMaxZoom: 10,
      attribution: "OpenFreeMap © OpenMapTiles Data from OpenStreetMap",
      areas: [area()],
    });
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another schema", status({ schema: "other" })],
    ["streaming as text", status({ streaming: "no" })],
    ["no credit", status({ attribution: undefined })],
    ["no list", status({ areas: {} })],
    ["an area without a name", status({ areas: [{ ...area(), name: undefined }] })],
    ["an unknown state", status({ areas: [{ ...area(), state: "asleep" }] })],
    ["bounds off the globe", status({ areas: [area({ bounds: [0, 0, 400, 1] })] })],
    ["bounds upside down", status({ areas: [area({ bounds: [0, 9, 1, 1] })] })],
    ["bounds that aren't numbers", status({ areas: [{ ...area(), bounds: ["0", 0, 1, 1] }] })],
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

  it("goes through the kit's own method once it has one, which can carry the data", async () => {
    const data = Uint8Array.of(26, 1, 0).buffer;
    const asked: unknown[] = [];
    connectPm({
      call: () => Promise.reject(new Error("not this way")),
      mapTile: (id: unknown) => {
        asked.push(id);
        return Promise.resolve({ status: "ok", data });
      },
    } as unknown as ModHost);
    expect(await mapTile({ ...SQUARE, extra: 1 } as typeof SQUARE)).toEqual({ status: "ok", data });
    expect(asked).toEqual([SQUARE]);
  });

  /** What a kit with a method of its own hands over for these bytes. */
  const given = (...bytes: number[]) => {
    const data = Uint8Array.from(bytes).buffer;
    connectPm({ mapTile: async () => ({ status: "ok", data }) } as unknown as ModHost);
    return mapTile(SQUARE);
  };

  it.each([
    ["no pieces at all", []],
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
  it("opens plainly, or on an area", async () => {
    const pm = await memoryPm();
    await answerTo(pm, openMapData());
    await answerTo(pm, openMapData([1, 2, 3, 4]));
    expect(pm.of("ui.openMapData")).toEqual([{}, { area: { bounds: [1, 2, 3, 4] } }]);
  });

  it("says so when PM opened nothing", async () => {
    const pm = await memoryPm({ answers: { "ui.openMapData": {} } });
    expect(await errorOf(pm, openMapData())).toBeInstanceOf(PmAnswerError);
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
    pm.pm.emit("session.closed", { reason: "tab" });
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
