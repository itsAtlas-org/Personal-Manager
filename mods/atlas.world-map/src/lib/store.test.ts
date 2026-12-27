// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { fakeMapData, townArea } from "../../../../src/kit/fakeMapData";
import { TOWN_BOUNDS } from "../../../../src/kit/fakeTown";
import { area, memoryPm, refuse, status, testClock } from "../testing";
import { MOST_OUT } from "../map/tiles";
import { FIRST_VIEW, squaresIn, type View } from "../map/view";
import { connectPm, type Bounds, type TileId } from "./pm";
import { MapStore, NOTHING_MISSING, VIEW_SAVE_MS, hasSource, mustChoose } from "./store";

afterEach(() => connectPm(null));

const HERE: View = { lng: -30, lat: 35, zoom: 12.5, bearing: 0 };
/** Four squares at zoom 12, round Larkhaven. */
const BOUNDS: Bounds = [-30.05, 34.98, -29.95, 35.06];

async function started(options: Parameters<typeof memoryPm>[0] = {}) {
  const pm = await memoryPm(options);
  const time = testClock();
  const store = new MapStore(pm.host, time.clock);
  const start = store.start();
  await pm.quiet();
  await start;
  /** Ask for a square as the drawing does. */
  const want = async (id: TileId) => {
    const square = store.desk.want(id, new AbortController().signal);
    await pm.quiet();
    return square;
  };
  return { pm, store, want, advance: time.advance, said: () => store.get() };
}

describe("the start", () => {
  it("reads what was stored and asks what there is", async () => {
    const { pm, said } = await started({ seed: { view: HERE, settings: { showAreas: false } } });
    expect(said()).toMatchObject({ isReady: true, view: HERE, showAreas: false });
    expect(pm.methods().sort()).toEqual(["map.status", "storage.get"]);
  });

  it("asks for no part of the map before PM has said what there is, and whose it is", async () => {
    let answer = (): void => undefined;
    const pm = await memoryPm({
      answers: { "map.status": () => new Promise((done) => (answer = () => done(status()))) },
    });
    const store = new MapStore(pm.host, testClock().clock);
    void store.start();
    await pm.quiet();
    const want = () => store.desk.want({ z: 1, x: 0, y: 0 }, new AbortController().signal);
    expect(await want()).toEqual({ kind: "miss", why: "unavailable" });
    expect(pm.of("map.tile")).toEqual([]);
    answer();
    await pm.quiet();
    void want();
    await pm.quiet();
    expect(pm.of("map.tile")).toHaveLength(1);
  });

  it("starts on the whole world when nothing, or nonsense, was stored", async () => {
    expect((await started()).said()).toMatchObject({ view: FIRST_VIEW, showAreas: true });
    const odd = await started({ seed: { view: { lng: "x" }, settings: 7 } });
    expect(odd.said()).toMatchObject({ view: FIRST_VIEW, showAreas: true });
  });

  it("starts all the same when storage can't be read, and then never writes over it", async () => {
    const { pm, store, advance } = await started({
      answers: { "storage.get": refuse("MOD-9001") },
    });
    expect(store.get().isReady).toBe(true);
    store.moved(HERE);
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    expect(pm.of("storage.set")).toEqual([]);
  });
});

describe("what there is to draw from", () => {
  it.each<[boolean, string, ReturnType<typeof status>]>([
    [false, "nothing", status()],
    [true, "streaming", status({ streaming: true })],
    [true, "an area", status({ areas: [area()] })],
    [true, "part of an area", status({ areas: [area({ state: "partial" })] })],
    [true, "an area on its way", status({ areas: [area({ state: "downloading" })] })],
    [false, "an area that went missing", status({ areas: [area({ state: "missing" })] })],
  ])("%s: %s", async (canBe, _, answer) => {
    const { pm, said, want } = await started({ answers: { "map.status": answer } });
    expect(hasSource(said().status!)).toBe(canBe);
    // Whichever it is, PM is asked: what it kept while it streamed is there all the same.
    await want({ z: 1, x: 0, y: 0 });
    expect(pm.of("map.tile")).toHaveLength(1);
  });

  it("is the person's to choose when there is nothing at all, and only then", async () => {
    const choosing = async (answer: ReturnType<typeof status>, square: string) => {
      const { store, said, want } = await started({
        answers: { "map.status": answer, "map.tile": { status: square } },
      });
      // Nothing was asked for yet, so nothing is known.
      store.settled(BOUNDS, 12);
      expect(said().hasPieces).toBeNull();
      expect(mustChoose(said())).toBe(false);
      await want({ z: 12, x: 1706, y: 1621 });
      store.settled(BOUNDS, 12);
      const is = mustChoose(said());
      store.wantArea();
      expect(mustChoose(said())).toBe(false);
      return is;
    };
    expect(await choosing(status(), "unavailable")).toBe(true);
    expect(await choosing(status({ streaming: true }), "unavailable")).toBe(false);
    expect(await choosing(status({ areas: [area({ state: "missing" })] }), "unavailable")).toBe(
      false,
    );
  });

  it("is theirs to choose again once the area they wanted has come and gone", async () => {
    const { pm, store, said, want } = await started();
    const rest = async () => {
      await want({ z: 12, x: 1706, y: 1621 });
      store.settled(BOUNDS, 12);
    };
    const now = async (areas: ReturnType<typeof area>[]) => {
      pm.answer("map.status", status({ areas }));
      pm.tell("map.changed");
      await pm.quiet();
      await rest();
    };
    await rest();
    store.wantArea();
    // Something else changed in PM's window: they still want one.
    await now([]);
    expect([said().wantsArea, mustChoose(said())]).toEqual([true, false]);
    await now([area()]);
    expect([said().wantsArea, mustChoose(said())]).toEqual([false, false]);
    pm.answer("map.tile", { status: "unavailable" });
    await now([]);
    expect(mustChoose(said())).toBe(true);
  });

  it("asks anew for what wasn't here while an area comes in", async () => {
    const { pm, want } = await started({
      answers: {
        "map.status": status({ areas: [area({ state: "downloading" })] }),
        "map.tile": { status: "unavailable" },
      },
    });
    const SQUARE = { z: 12, x: 1706, y: 1621 };
    await want(SQUARE);
    await want(SQUARE);
    expect(pm.of("map.tile")).toHaveLength(2);
    pm.answer("map.status", status({ areas: [area()] }));
    pm.tell("map.changed");
    await pm.quiet();
    await want(SQUARE);
    await want(SQUARE);
    expect(pm.of("map.tile")).toHaveLength(3);
  });

  it("is asked again when PM says it changed, and the map with it only when it did", async () => {
    const { pm, said } = await started({ answers: { "map.status": status({ streaming: true }) } });
    pm.tell("map.changed");
    await pm.quiet();
    expect(pm.of("map.status")).toHaveLength(2);
    expect(said().round).toBe(0);
    // Streaming no closer than before is a change; so is an area that grew.
    pm.answer("map.status", status({ streaming: true, streamMaxZoom: 10, areas: [area()] }));
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().round).toBe(1);
    pm.answer(
      "map.status",
      status({ streaming: true, streamMaxZoom: 10, areas: [area({ bytes: 6_000_000 })] }),
    );
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().round).toBe(2);
    // One that can't be found changes nothing on the map; one that begins to come in does.
    const grown = area({ bytes: 6_000_000 });
    for (const [state, round] of [
      ["missing", 2],
      ["downloading", 3],
    ] as const) {
      pm.answer("map.status", {
        ...status({ streaming: true, streamMaxZoom: 10 }),
        areas: [grown, area({ id: "b", state })],
      });
      pm.tell("map.changed");
      await pm.quiet();
      expect(said().round).toBe(round);
      expect(said().status?.areas).toHaveLength(2);
    }
  });

  it("is asked again after events PM had to drop, and after a permission changed", async () => {
    const { pm } = await started();
    pm.tell("theme.changed");
    await pm.quiet();
    expect(pm.of("map.status")).toHaveLength(1);
    pm.tell("theme.changed", { missed: 3 });
    await pm.quiet();
    pm.tell("grants.changed");
    await pm.quiet();
    expect(pm.of("map.status")).toHaveLength(3);
  });

  it("a burst of changes is one more question after the one that is out", async () => {
    const { pm } = await started();
    for (let i = 0; i < 10; i += 1) pm.tell("map.changed");
    await pm.quiet();
    expect(pm.of("map.status")).toHaveLength(3);
  });

  it("the old answer stays when PM can't say, and a new try clears the trouble", async () => {
    const { pm, store, said } = await started({
      answers: { "map.status": status({ streaming: true }) },
    });
    pm.answer("map.status", refuse("MOD-9001"));
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().statusProblem?.code).toBe("MOD-9001");
    expect(said().status?.streaming).toBe(true);
    pm.answer("map.status", status({ streaming: true }));
    store.retry();
    await pm.quiet();
    expect(said().statusProblem).toBeNull();
    expect(said().round).toBe(0);
  });
});

describe("what the part in view lacks", () => {
  const SQUARES = [1706, 1707].flatMap((x) => [1621, 1622].map((y) => ({ z: 12, x, y })));

  /** The four squares in view, each answered by its place in the list. */
  async function inView(...answers: unknown[]) {
    const all = await started({
      answers: {
        "map.status": status({ areas: [area()] }),
        "map.tile": ({ x, y }: TileId) => answers[SQUARES.findIndex((s) => s.x === x && s.y === y)],
      },
    });
    for (const id of SQUARES) void all.want(id);
    await all.pm.quiet();
    all.advance(5000);
    await all.pm.quiet();
    all.store.settled(BOUNDS, 12.7);
    return all;
  }
  const EMPTY = { status: "empty" };
  const GONE = { status: "unavailable" };

  it("is nothing when all of it is there", async () => {
    const { said } = await inView(EMPTY, EMPTY, EMPTY, EMPTY);
    expect(said().missing).toEqual(NOTHING_MISSING);
  });

  it("is some of it, or all of it", async () => {
    expect((await inView(EMPTY, GONE, EMPTY, EMPTY)).said().missing.unavailable).toBe("some");
    expect((await inView(GONE, GONE, GONE, GONE)).said().missing.unavailable).toBe("all");
  });

  it("is what PM holds back, and what failed twice", async () => {
    const { said, store } = await inView({ status: "held" }, refuse("MOD-6002"), EMPTY, EMPTY);
    expect(said().missing).toEqual({ unavailable: "none", held: true, failed: true });
    expect(said().drawProblem?.code).toBe("MOD-6002");
    // Trying again asks for the map anew, and says nothing until that is done.
    store.retry();
    expect(said()).toMatchObject({ round: 1, missing: NOTHING_MISSING, drawProblem: null });
  });

  it("is forgotten when what there is to draw from changes", async () => {
    const { pm, said } = await inView(GONE, GONE, GONE, GONE);
    pm.answer("map.status", status({ streaming: true }));
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().missing).toEqual(NOTHING_MISSING);
  });
});

describe("where the map is", () => {
  it("is stored once it rests, the last place only", async () => {
    const { pm, store, advance } = await started();
    store.moved({ ...HERE, zoom: 4 });
    advance(VIEW_SAVE_MS - 1);
    store.moved(HERE);
    advance(VIEW_SAVE_MS - 1);
    await pm.quiet();
    expect(pm.of("storage.set")).toEqual([]);
    advance(1);
    await pm.quiet();
    expect(pm.of("storage.set")).toEqual([{ key: "view", value: HERE, expectedRevision: 0 }]);
    // Coming to rest in the same place again stores nothing.
    store.moved({ ...HERE });
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    expect(pm.of("storage.set")).toHaveLength(1);
  });

  it("is stored before PM takes the page down", async () => {
    const { pm, store } = await started();
    let kept = () => {};
    pm.answer("storage.set", () => new Promise((done) => (kept = () => done({ revision: 1 }))));
    store.moved(HERE);
    pm.tell("lifecycle.suspend");
    await pm.quiet();
    expect(pm.of("storage.set")).toHaveLength(1);
    expect(pm.pm.stats.flushes).toBe(0);
    kept();
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("goes for what is shown too, chosen a moment before", async () => {
    const { pm, store } = await started();
    let kept = () => {};
    pm.answer("storage.set", () => new Promise((done) => (kept = () => done({ revision: 1 }))));
    store.setShowAreas(false);
    pm.tell("lifecycle.suspend");
    await pm.quiet();
    expect(pm.of("storage.set")).toMatchObject([{ key: "settings", value: { showAreas: false } }]);
    expect(pm.pm.stats.flushes).toBe(0);
    kept();
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("keeps the newer value when another window wrote in between", async () => {
    const { pm, store, advance } = await started({ seed: { settings: { showAreas: true } } });
    pm.storage.set("settings", { value: { showAreas: true }, revision: 5 });
    store.setShowAreas(false);
    advance(0);
    await pm.quiet();
    expect(pm.storage.get("settings")).toEqual({ value: { showAreas: false }, revision: 6 });
  });
});

describe("PM's Map data window", () => {
  it("opens plainly or on the part in view, inside the edges of the world", async () => {
    const { pm, store } = await started();
    void store.openWindow();
    void store.openWindow([170, -89, 188, 10]);
    await pm.quiet();
    expect(pm.of("ui.openMapData")).toEqual([{}, { area: { bounds: [170, -85.05113, -172, 10] } }]);
  });

  it("says when it didn't open, until it does", async () => {
    const { pm, store, said } = await started({
      answers: { "ui.openMapData": refuse("MOD-9001") },
    });
    void store.openWindow();
    await pm.quiet();
    expect(said().windowProblem?.code).toBe("MOD-9001");
    pm.answer("ui.openMapData", { opened: true });
    void store.openWindow();
    await pm.quiet();
    expect(said().windowProblem).toBeNull();
  });

  it("says so only until the map moves or its data changes: the line is needed for those", async () => {
    const { pm, store, said } = await started({
      answers: {
        "map.status": status({ streaming: true }),
        "ui.openMapData": refuse("MOD-9001"),
      },
    });
    const fail = async () => {
      void store.openWindow();
      await pm.quiet();
      expect(said().windowProblem).not.toBeNull();
    };
    await fail();
    store.moved(HERE);
    expect(said().windowProblem).toBeNull();
    await fail();
    pm.answer("map.status", status({ areas: [area()] }));
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().windowProblem).toBeNull();
  });
});

describe("by the rules PM holds a map to", () => {
  const TOWN: Bounds = [...TOWN_BOUNDS];
  /** What the drawing asks for, all at once, over the whole town. */
  const SCREENFUL = squaresIn(TOWN, 14).slice(0, 60);
  const kinds = async (squares: Promise<{ kind: string }>[]) =>
    new Set((await Promise.all(squares)).map(({ kind }) => kind));

  it("has nothing before a choice, and never asks too much at once or too fast", async () => {
    const map = fakeMapData();
    const { pm, store } = await started({ map });
    const ask = (squares: TileId[]) =>
      squares.map((id) => store.desk.want(id, new AbortController().signal));
    expect(await kinds(ask(SCREENFUL.slice(0, 5)))).toEqual(new Set(["miss"]));
    map.setStreaming(true);
    map.slowTiles(1);
    await pm.quiet();
    expect(await kinds(ask(SCREENFUL))).toEqual(new Set(["data"]));
    expect(map.mostTilesAtOnce).toBe(MOST_OUT);
    expect(map.callsTo("map.tile")).toHaveLength(SCREENFUL.length + 5);
  });

  it("knows the half of an area that is here from the half that isn't", async () => {
    const map = fakeMapData({ areas: [townArea("partial")] });
    const { pm, store, said } = await started({ map });
    await Promise.all(
      squaresIn(TOWN, 14).map((id) => store.desk.want(id, new AbortController().signal)),
    );
    store.settled(TOWN, 14);
    expect(said().missing).toEqual({ unavailable: "some", held: false, failed: false });
    map.setArea(townArea("ready"));
    await pm.quiet();
    expect(said()).toMatchObject({ round: 1, missing: NOTHING_MISSING });
  });
});
