// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page and the manifest agree. The manifest is what the person is shown and what PM enforces: a call
// whose permission it lacks is refused at run time, in the person's vault, long after every test here went
// green, and a storage key it does not declare is `content` whatever the page meant. So this reads the
// committed manifest and the Rust dispatch table (as text) and holds the page to both.
//
// Two lists have to be the same one: the calls the source names, and the calls the real page makes when a
// person goes through all of it. A call added to the source with no way to reach it fails here.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import tableRs from "../../../src-tauri/src/mods/api/table.rs?raw";
import changelog from "../CHANGELOG.md?raw";
import manifest from "../manifest.json";
import { boot } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { VIEW_SAVE_MS } from "./lib/store";
import { area, fakeDrawing, memoryPm, status, type MemoryPm } from "./testing";

// ---- what PM says ---------------------------------------------------------------------------------

/** The dispatch table's rows (the part of the file before its tests), name to permission; null is an
 *  event any session hears. */
const tableBody = tableRs.slice(0, tableRs.indexOf("#[cfg(test)]"));
const PM_ROWS = new Map<string, string | null>([
  ...Array.from(
    tableBody.matchAll(/\b(?:call|family_call|experimental_call)\(\s*"([\w.]+)",\s*"([\w.]+)"/g),
  ).map((m): [string, string] => [m[1], m[2]]),
  ...Array.from(tableBody.matchAll(/\bevent\(\s*"([\w.]+)",\s*(?:Some\("([\w.]+)"\)|None)/g)).map(
    (m): [string, string | null] => [m[1], m[2] ?? null],
  ),
]);
/** The rows PM's side of #1269 adds, as its contract gives them. */
const COMING = new Map<string, string>([
  ["map.status", "map.tiles"],
  ["map.tile", "map.tiles"],
  ["ui.openMapData", "map.tiles"],
  ["map.changed", "map.tiles"],
]);
const ROWS = new Map<string, string | null>([...COMING, ...PM_ROWS]);

// ---- what the page's source names -----------------------------------------------------------------

const RAW = import.meta.glob("./**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The page's own sources without their comment lines: prose that names a call is not a use of it. */
const CODE = Object.entries(RAW)
  .filter(([path]) => !/\.test\.tsx?$/.test(path) && path !== "./testing.ts")
  .map(([, text]) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n"),
  )
  .join("\n");
const named = [...ROWS.keys()].filter((name) => CODE.includes(`"${name}"`)).sort();
const EVENTS = ["grants.changed", "lifecycle.suspend", "map.changed", "theme.changed"];

// ---- what the page does ---------------------------------------------------------------------------

/** Every call of a run through the whole page: the first choice, the map, an area, a move, a switch. */
let run: MemoryPm;

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  run = await memoryPm();
  const drawing = fakeDrawing();
  await act(async () => {
    const started = boot({
      doc: document,
      win: window,
      connect: async () => run.host,
      startEngine: drawing.start,
    });
    await run.quiet();
    await started;
  });
  const doing = (what: () => void, ms = 5) =>
    act(async () => {
      what();
      await new Promise((done) => setTimeout(done, ms));
      await run.quiet();
    });
  await doing(() => fireEvent.click(screen.getByRole("button", { name: "Stream the map" })));
  run.answer("map.status", status({ streaming: true, areas: [area()] }));
  await doing(() => run.tell("map.changed"));
  await doing(() => {
    const { desk, events } = drawing.options();
    void desk.want({ z: 0, x: 0, y: 0 }, new AbortController().signal);
    events.moved(drawing.view, false);
  }, VIEW_SAVE_MS + 50);
  await doing(() => fireEvent.click(screen.getByRole("switch")));
  act(() => void window.dispatchEvent(new Event("pagehide")));
  connectPm(null);
});

/** The keys a storage call was made with, each once. */
const keysOf = (method: string): string[] =>
  [...new Set(run.of(method).map((args) => (args as { key: string }).key))].sort();

// ---- the tests ------------------------------------------------------------------------------------

describe("what the page does is covered by what the manifest asks for", () => {
  it("the calls the source names are the calls a run makes, and these six", () => {
    const calls = [
      ...["map.status", "map.tile", "storage.get", "storage.set", "theme.get"],
      "ui.openMapData",
    ];
    expect(named).toEqual([...calls, ...EVENTS].sort());
    expect(run.methods().sort()).toEqual(calls);
    // Every call as it is written, so that a name PM doesn't have, or a call nothing reaches, is seen too.
    const written = Array.from(CODE.matchAll(/\bhost\.call\(\s*"([^"]*)"/g)).map((m) => m[1]);
    expect([...new Set(written)].sort()).toEqual(calls);
    expect(written).toHaveLength(CODE.split(/\bhost\.call\(/).length - 1);
  });

  it("asks for storage, a tab and map data, and nothing else", () => {
    const declared = manifest.permissions.map((p) => p.id).sort();
    expect(declared).toEqual(["map.tiles", "storage", "ui.tab"]);
    const needed = new Set<string | null>([
      "ui.tab", // the tab itself, not a call
      ...named.map((name) => ROWS.get(name) ?? null),
    ]);
    needed.delete(null);
    expect(declared).toEqual([...needed].sort());
    // No way out of PM: no sites, no keys to any.
    expect(manifest).not.toHaveProperty("internetHosts");
    expect(manifest).not.toHaveProperty("secrets");
  });

  it("the rows this mod waits for are the ones PM has, as soon as it has them", () => {
    for (const [name, permission] of COMING) {
      expect(PM_ROWS.has(name) ? PM_ROWS.get(name) : permission, name).toBe(permission);
    }
  });

  it("PM waits for the last save, as the page answers when it is about to go", () => {
    expect(manifest.answersSuspend).toBe(true);
    expect(CODE).toContain(".flushed()");
  });

  it("adds a tab and help to PM, and nothing else", () => {
    expect(Object.keys(manifest.contributions).sort()).toEqual(["help", "nav.tab"]);
  });
});

describe("the storage keys", () => {
  it("are what the person chose, which is kept, and where the map was, which may go", () => {
    const { keys } = manifest.data;
    expect(Object.fromEntries(keys.map((k) => [k.key, k.class]))).toEqual({
      settings: "content",
      view: "cache",
    });
  });

  it("are the ones the page reads and writes", () => {
    expect(keysOf("storage.get")).toEqual(["settings", "view"]);
    expect(keysOf("storage.set")).toEqual(["settings", "view"]);
  });
});

describe("the help", () => {
  const { help } = manifest.contributions;

  it("has an entry for every part of the page that points at one, and no other", () => {
    const anchors = Array.from(CODE.matchAll(/data-help="([^"]*)"/g)).map((m) => m[1]);
    expect(help.map((h) => h.id).sort()).toEqual([...new Set(anchors)].sort());
    // Every anchor is written out, so the line above has seen them all.
    expect(anchors).toHaveLength(CODE.split("data-help").length - 1);
  });

  it("says who made the map, with a link to each", () => {
    const body = help.find((h) => h.id === "world-map-credit")?.body ?? "";
    for (const [name, link] of [
      ["OpenFreeMap", "https://openfreemap.org"],
      ["OpenMapTiles", "https://openmaptiles.org"],
      ["OpenStreetMap", "https://www.openstreetmap.org/copyright"],
      ["Natural Earth", "https://www.naturalearthdata.com"],
    ]) {
      expect(body).toContain(name);
      expect(body).toContain(link);
    }
  });
});

it("the changelog's newest entry is this version", () => {
  expect(/^## (.*)$/m.exec(changelog)?.[1]).toBe(manifest.version);
});
