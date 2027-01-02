// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { FAKE_PLACES, fakeMapData, townArea } from "../../../../src/kit/fakeMapData";
import { TOWN_BOUNDS } from "../../../../src/kit/fakeTown";
import {
  area,
  memoryPm,
  place,
  refuse,
  status,
  testClock,
  OWN,
  travels,
  type MemoryPm,
} from "../testing";
import { MOST_OUT } from "../map/tiles";
import { FIRST_VIEW, squaresIn, type View } from "../map/view";
import { connectPm, type Bounds, type Place, type TileId } from "./pm";
import {
  FIRST_SHOWN,
  MapStore,
  NOTHING_MISSING,
  VIEW_SAVE_MS,
  hasSource,
  mustChoose,
} from "./store";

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
    expect([said().wantsArea, mustChoose(said())]).toEqual(["only", false]);
    await now([area()]);
    expect([said().wantsArea, mustChoose(said())]).toEqual([null, false]);
    pm.answer("map.tile", { status: "unavailable" });
    await now([]);
    expect(mustChoose(said())).toBe(true);
  });

  it("is still to choose when both were wanted and neither came, and an area is still wanted after streaming", async () => {
    const { pm, store, said, want } = await started();
    await want({ z: 12, x: 1706, y: 1621 });
    store.settled(BOUNDS, 12);
    store.wantBoth();
    await pm.quiet();
    expect(pm.of("ui.openMapData")).toEqual([{}]);
    const now = async (answer: ReturnType<typeof status>) => {
      pm.answer("map.status", answer);
      pm.tell("map.changed");
      await pm.quiet();
      return [said().wantsArea, mustChoose(said())];
    };
    expect(await now(status())).toEqual(["too", true]);
    expect(await now(status({ streaming: true }))).toEqual(["too", false]);
    expect(await now(status({ streaming: true, areas: [area()] }))).toEqual([null, false]);
    // Whoever wanted an area only has what they need as soon as the map is streamed.
    store.wantArea();
    expect(await now(status({ streaming: true }))).toEqual([null, false]);
    store.wantBoth();
    store.leaveArea();
    expect(said().wantsArea).toBeNull();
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
    const value = { ...FIRST_SHOWN, showAreas: false };
    expect(pm.storage.get("settings")).toEqual({ value, revision: 6 });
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
    expect(said().windowProblem).toMatchObject({ window: "data", error: { code: "MOD-9001" } });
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

describe("the people", () => {
  const ON = { settings: { showPeople: true } };
  const names = (store: MapStore) => store.get().spots?.map(({ name }) => name) ?? null;

  it("are asked for only once the person turns them on, whatever PM tells before that", async () => {
    const map = fakeMapData({ streaming: true });
    const { pm, store, said } = await started({ map });
    for (const name of ["people.changed", "grants.changed", "map.changed"] as const) pm.tell(name);
    await pm.quiet();
    expect(pm.of("people.places")).toEqual([]);
    expect(said()).toMatchObject({ showPeople: false, spots: null });
    expect(pm.of("people.done")).toEqual([]);
    store.setShowPeople(true);
    await pm.quiet();
    expect(pm.of("people.places")).toEqual([{}]);
    expect(names(store)).toEqual(["Bea Baker", "Bea Baker", "Kit Keeper", "Sam Sailor"]);
  });

  it("who has gone is gone, and all of the rest is as PM has it now", async () => {
    const map = fakeMapData();
    const { pm, store } = await started({ map, seed: ON });
    const [baker] = FAKE_PLACES;
    map.removePerson(baker.person);
    await pm.quiet();
    expect(names(store)).toEqual(["Kit Keeper", "Sam Sailor"]);
    map.changePlace("now-1", { name: "Kit Mender", position: null });
    await pm.quiet();
    expect(names(store)).toEqual(["Kit Mender", "Sam Sailor"]);
    expect(store.get().spots?.every(({ position }) => position === null)).toBe(true);
    // Each time all of them, from the start.
    expect(pm.of("people.places")).toEqual([{}, {}, {}]);
  });

  it.each<[string, (pm: MemoryPm) => void]>([
    ["what it may do changed", (pm) => pm.tell("grants.changed")],
    ["PM left something out", (pm) => pm.tell("theme.changed", { missed: 3 })],
  ])("are asked for again when %s", async (_, tell) => {
    const { pm } = await started({ map: fakeMapData(), seed: ON });
    tell(pm);
    await pm.quiet();
    expect(pm.of("people.places")).toHaveLength(2);
  });

  it("start over when they change while they are being read", async () => {
    const answers = [
      { places: [place()], next: "2" },
      { places: [place({ id: "b", name: "Lark Moss" })], next: null },
    ];
    let answer = (): void => undefined;
    const { pm, store } = await started({
      answers: {
        "people.places": () =>
          new Promise((done) => (answer = () => done(answers.shift() as object))),
      },
    });
    store.setShowPeople(true);
    await pm.quiet();
    pm.tell("people.changed");
    answer();
    await pm.quiet();
    // The page that was on its way counts for nothing, and its cursor isn't followed.
    expect(pm.of("people.places")).toEqual([{}, {}]);
    expect(names(store)).toBeNull();
    answer();
    await pm.quiet();
    expect(names(store)).toEqual(["Lark Moss"]);
  });

  it("go at once when they are turned off, and what was on its way is let go", async () => {
    const map = fakeMapData();
    const { pm, store, said } = await started({ map, seed: ON });
    expect(said().spots).toHaveLength(4);
    store.setShowPeople(false);
    expect(said().spots).toBeNull();
    map.removePerson(FAKE_PLACES[0].person);
    await pm.quiet();
    expect(pm.of("people.places")).toHaveLength(1);
    store.setShowPeople(true);
    store.setShowPeople(false);
    await pm.quiet();
    expect(said()).toMatchObject({ spots: null, peopleProblem: null });
    store.setShowPeople(true);
    await pm.quiet();
    expect(names(store)).toEqual(["Kit Keeper", "Sam Sailor"]);
  });

  it("aren't shown any more once PM can't say who they are, until it can", async () => {
    const map = fakeMapData();
    const { pm, store, said } = await started({ map, seed: ON });
    map.setPermission("people.places", false);
    pm.tell("grants.changed");
    await pm.quiet();
    expect(said()).toMatchObject({ spots: null, peopleProblem: { code: "MOD-2001" } });
    store.retry();
    expect(said().peopleProblem).toBeNull();
    await pm.quiet();
    expect(said().peopleProblem).not.toBeNull();
    map.setPermission("people.places", true);
    store.retry();
    await pm.quiet();
    expect(said()).toMatchObject({ peopleProblem: null, spots: { length: 4 } });
  });

  it("come before the map when they were left on, so that no street is fetched first", async () => {
    const { pm, want } = await started({
      map: fakeMapData({ streaming: true }),
      seed: { ...ON, view: { ...HERE, zoom: 15 } },
    });
    expect(pm.methods().slice(0, 3)).toEqual(["storage.get", "people.places", "map.status"]);
    expect(await want({ z: 14, x: 6826, y: 6489 })).toEqual({ kind: "miss", why: "held" });

    // PM is asked about the map only once it has answered about people.
    let answer = (): void => undefined;
    const slow = await memoryPm({
      answers: {
        "people.places": () =>
          new Promise((done) => (answer = () => done({ places: [], next: null }))),
      },
      seed: ON,
    });
    void new MapStore(slow.host, testClock().clock).start();
    await slow.quiet();
    expect(slow.methods()).toEqual(["storage.get", "people.places"]);
    answer();
    await slow.quiet();
    expect(slow.methods()).toEqual(["storage.get", "people.places", "map.status"]);
    expect(slow.of("map.status")).toHaveLength(1);
  });

  it("the map waits for them no longer than anyone wants them", async () => {
    // PM never says; or it says "too fast", and they are turned off before they are asked for again.
    for (const answer of [() => new Promise(() => undefined), () => refuse("MOD-3001")]) {
      const pm = await memoryPm({ answers: { "people.places": answer }, seed: ON });
      const store = new MapStore(pm.host, testClock().clock);
      void store.start();
      await pm.quiet();
      expect(pm.of("map.status")).toEqual([]);
      store.setShowPeople(false);
      await pm.quiet();
      expect(pm.of("map.status")).toHaveLength(1);
      expect(store.get().status).not.toBeNull();
    }
  });

  it("the map comes all the same when they are many, or PM can't say", async () => {
    const people = Array.from({ length: 1200 }, (_, i) => place({ person: `p${i}`, id: `a${i}` }));
    const many = await started({ map: fakeMapData({ places: people }), seed: ON });
    const order = many.pm.calls.map(({ method }) => method);
    expect(order.indexOf("map.status")).toBeLessThan(order.lastIndexOf("people.places"));
    expect(many.said().spots).toHaveLength(1200);
    const none = await started({ answers: { "people.places": refuse("MOD-9001") }, seed: ON });
    expect(none.said()).toMatchObject({ status: {}, peopleProblem: { code: "MOD-9001" } });
  });

  it("while they are asked for streets are held back, and come back once they are off", async () => {
    const map = fakeMapData({ streaming: true });
    const { pm, store, said, want } = await started({ map });
    const [STREET] = squaresIn([...TOWN_BOUNDS], 14);
    expect(await want(STREET)).toMatchObject({ kind: "data" });
    expect(said().status?.streamMaxZoom).toBe(14);
    store.setShowPeople(true);
    await pm.quiet();
    expect(said()).toMatchObject({ round: 1, status: { streamMaxZoom: 10 } });
    store.setShowPeople(false);
    await pm.quiet();
    expect(pm.methods().slice(-2)).toEqual(["people.places", "people.done"]);
    expect(said()).toMatchObject({ round: 2, status: { streamMaxZoom: 14 } });
    const [, OTHER] = squaresIn([...TOWN_BOUNDS], 14);
    expect(await want(OTHER)).toMatchObject({ kind: "data" });
  });

  it("PM is told so at the start when it goes by the last time, and nobody is asked about", async () => {
    const map = fakeMapData({ streaming: true, showedPeople: true });
    const { pm, said } = await started({ map });
    expect(said().status?.streamMaxZoom).toBe(14);
    expect(pm.of("people.done")).toHaveLength(1);
    expect(pm.of("people.places")).toEqual([]);
    // Once is enough, whatever happens after that.
    for (const name of ["people.changed", "grants.changed", "map.changed"] as const) pm.tell(name);
    await pm.quiet();
    expect(pm.of("people.done")).toHaveLength(1);
  });

  it("PM is told, and asked, one after the other, however fast they are turned on and off", async () => {
    const waiting: (() => void)[] = [];
    let out = 0;
    const slowly = (answer: object) => () => {
      out += 1;
      expect(out).toBe(1);
      return new Promise<object>((done) =>
        waiting.push(() => {
          out -= 1;
          done(answer);
        }),
      );
    };
    const { pm, store, said } = await started({
      answers: {
        "people.places": slowly({ places: [place()], next: null }),
        "people.done": slowly({ done: true }),
      },
    });
    const about = () =>
      pm.calls.map(({ method }) => method).filter((method) => method.startsWith("people."));
    const next = async () => {
      waiting.shift()?.();
      await pm.quiet();
    };
    for (const on of [true, false, true, false]) store.setShowPeople(on);
    await pm.quiet();
    expect(about()).toEqual(["people.places"]);
    await next();
    expect(about()).toEqual(["people.places", "people.done"]);
    // Turned on while PM is being told: it is asked after that, so that it holds streets back again.
    store.setShowPeople(true);
    await pm.quiet();
    expect(about()).toHaveLength(2);
    await next();
    await next();
    expect(about()).toEqual(["people.places", "people.done", "people.places"]);
    expect(said().spots).toHaveLength(1);
    expect(waiting).toEqual([]);
  });

  it("PM is told only once no street is on its way, or it would still be streamed", async () => {
    let answer = (): void => undefined;
    const { pm, store, want } = await started({
      answers: {
        "map.status": status({ streaming: true, streamMaxZoom: 10 }),
        "map.tile": () => new Promise((done) => (answer = () => done({ status: "held" }))),
        "people.places": { places: [place()], next: null },
        "people.done": { done: true },
      },
      seed: ON,
    });
    const [STREET] = squaresIn(BOUNDS, 14);
    void want(STREET);
    await pm.quiet();
    store.setShowPeople(false);
    await pm.quiet();
    expect(pm.of("people.done")).toEqual([]);
    // Nor when they are shown again meanwhile.
    store.setShowPeople(true);
    answer();
    await pm.quiet();
    expect(pm.of("people.done")).toEqual([]);
    expect(pm.of("people.places")).toHaveLength(2);
    void want({ ...STREET, x: STREET.x + 1 });
    await pm.quiet();
    store.setShowPeople(false);
    answer();
    await pm.quiet();
    expect(pm.of("people.done")).toHaveLength(1);
  });

  it("count as held back until PM has said how close it streams since they were turned on", async () => {
    const STREET: Bounds = [-30.001, 34.999, -29.999, 35.001];
    const [square] = squaresIn(STREET, 14);
    for (const answer of [refuse("MOD-3005"), () => new Promise<object>(() => undefined)]) {
      const { pm, store, want } = await started({
        answers: {
          "map.status": status({ streaming: true }),
          "people.places": { places: [], next: null },
          "people.done": { done: true },
        },
      });
      store.moved({ ...HERE, zoom: 14 });
      expect(store.isTownOnly).toBe(false);
      pm.answer("map.status", answer);
      store.setShowPeople(true);
      await pm.quiet();
      expect(pm.of("map.status")).toHaveLength(2);
      expect(store.get().status?.streamMaxZoom).toBe(14);
      expect([store.isTownOnly, store.isHeldBack(STREET)]).toEqual([true, true]);
      // Streamed before they were shown: there is nothing to leave.
      pm.answer("map.tile", { status: "empty" });
      for (const id of squaresIn(STREET, 14)) await want(id);
      expect(store.isHeldBack(STREET)).toBe(false);
    }
    // Nor is it known once PM can't say, whatever it said before; and with nobody shown, it doesn't matter.
    const map = fakeMapData({ streaming: true, townRule: false });
    const lifted = await started({ map, seed: ON });
    expect(lifted.store.isTownOnly).toBe(false);
    map.setPermission("map.tiles", false);
    lifted.pm.tell("map.changed");
    await lifted.pm.quiet();
    expect(lifted.store.isTownOnly).toBe(true);
    lifted.store.setShowPeople(false);
    expect(lifted.store.isTownOnly).toBe(false);
    // PM's answer to a square is its word for it, whatever it said before.
    const { store, want } = await started({
      answers: {
        "map.status": status({ streaming: true }),
        "map.tile": { status: "held" },
        "people.places": { places: [], next: null },
      },
      seed: ON,
    });
    store.moved({ ...HERE, zoom: 14 });
    expect([store.isTownOnly, store.isHeldBack(STREET)]).toEqual([false, false]);
    await want(square);
    expect(store.isHeldBack(STREET)).toBe(true);
  });

  it("count as held back until PM has said how close it streams since it answered about them", async () => {
    // PM can answer about the map first, though it was asked about the people before that.
    let answer = (): void => undefined;
    const overtaken = await started({
      answers: {
        "map.status": status({ streaming: true }),
        "people.places": () => new Promise((d) => (answer = () => d({ places: [], next: null }))),
      },
    });
    overtaken.store.setShowPeople(true);
    overtaken.pm.tell("map.changed");
    await overtaken.pm.quiet();
    expect(overtaken.pm.of("map.status")).toHaveLength(2);
    expect(overtaken.store.isTownOnly).toBe(true);
    answer();
    await overtaken.pm.quiet();
    expect(overtaken.pm.of("map.status")).toHaveLength(3);
    expect(overtaken.store.isTownOnly).toBe(false);

    // Allowed only later on, when both are asked at once.
    const map = fakeMapData({ streaming: true });
    map.setPermission("people.places", false);
    const allowed = await started({ map, seed: ON });
    expect(allowed.said().status?.streamMaxZoom).toBe(14);
    expect(allowed.store.isTownOnly).toBe(true);
    map.setPermission("people.places", true);
    allowed.pm.tell("grants.changed");
    await allowed.pm.quiet();
    expect(allowed.said().status?.streamMaxZoom).toBe(10);

    // A second time as well, though PM's word from the time before came in only after they were turned off.
    const late: ((answer: object) => void)[] = [];
    const again = await started({
      answers: {
        "map.status": status({ streaming: true }),
        "people.places": { places: [], next: null },
        "people.done": { done: true },
      },
    });
    again.store.setShowPeople(true);
    again.pm.answer("map.status", () => new Promise<object>((done) => late.push(done)));
    await again.pm.quiet();
    again.store.setShowPeople(false);
    await again.pm.quiet();
    late.shift()?.(status({ streaming: true, streamMaxZoom: 10 }));
    await again.pm.quiet();
    while (late.length > 0) {
      late.shift()?.(status({ streaming: true }));
      await again.pm.quiet();
    }
    const before = again.pm.of("map.status").length;
    again.store.setShowPeople(true);
    await again.pm.quiet();
    expect(again.pm.of("map.status")).toHaveLength(before + 1);
    expect(again.store.isTownOnly).toBe(true);
  });

  it("and PM's last word that it streams nothing counts only as long as it is the last", async () => {
    const STREET: Bounds = [-30.001, 34.999, -29.999, 35.001];
    for (const answer of [refuse("MOD-3005"), () => new Promise<object>(() => undefined)]) {
      const { pm, store, want } = await started({
        answers: {
          "map.status": status(),
          "map.tile": { status: "unavailable" },
          "people.places": { places: [], next: null },
        },
        seed: ON,
      });
      store.moved({ ...HERE, zoom: 14 });
      for (const id of squaresIn(STREET, 14)) await want(id);
      expect(store.isHeldBack(STREET)).toBe(false);
      // Streaming may have been turned on just now.
      pm.answer("map.status", answer);
      pm.tell("map.changed");
      await pm.quiet();
      expect(store.isHeldBack(STREET)).toBe(true);
    }
  });

  it("turned on and off at once, leave nothing held back behind them", async () => {
    const { pm, store, said, want } = await started({
      answers: {
        // PM tells of both changes at once, so it says the same before and after.
        "map.status": status({ streaming: true }),
        "map.tile": { status: "held" },
        "people.places": { places: [], next: null },
        "people.done": { done: true },
      },
    });
    const [STREET] = squaresIn(BOUNDS, 14);
    store.setShowPeople(true);
    await want(STREET);
    store.setShowPeople(false);
    pm.answer("map.tile", { status: "empty" });
    await pm.quiet();
    expect(said()).toMatchObject({ round: 1, missing: NOTHING_MISSING });
    expect(await want(STREET)).toEqual({ kind: "empty" });
    // Nothing was held back this time, and nothing is asked for anew.
    store.setShowPeople(true);
    store.setShowPeople(false);
    await pm.quiet();
    expect(said().round).toBe(1);
    // Nor each time PM says something while they are shown.
    store.setShowPeople(true);
    pm.answer("map.tile", { status: "held" });
    expect(await want({ ...STREET, x: STREET.x + 1 })).toEqual({ kind: "miss", why: "held" });
    pm.tell("map.changed");
    await pm.quiet();
    expect(said().round).toBe(1);
  });

  it("PM isn't told for ever when it goes on holding streets back, only when somebody asks", async () => {
    const { pm, store, said, want } = await started({
      answers: {
        "map.status": status({ streaming: true, streamMaxZoom: 10 }),
        "map.tile": { status: "held" },
        "people.done": { done: true },
      },
    });
    expect(pm.of("people.done")).toHaveLength(1);
    await want(squaresIn(BOUNDS, 14)[0]);
    store.settled(BOUNDS, 14);
    expect(said().missing.held).toBe(true);
    store.retry();
    await pm.quiet();
    expect(pm.of("people.done")).toHaveLength(2);
  });

  it.each([
    [true, 0],
    [false, 1],
  ])("PM is told nothing before the page knows whether they are shown (%s)", async (on, times) => {
    let read = (): void => undefined;
    const pm = await memoryPm({
      answers: {
        "storage.get": ({ key }: { key: string }) =>
          new Promise((done) => {
            const answer = { value: key === "settings" ? { showPeople: on } : null, revision: 1 };
            const before = read;
            read = () => {
              before();
              done(answer);
            };
          }),
        "map.status": status({ streaming: true, streamMaxZoom: 10 }),
        "people.places": { places: [place()], next: null },
        "people.done": { done: true },
      },
    });
    const store = new MapStore(pm.host, testClock().clock);
    void store.start();
    await pm.quiet();
    for (const name of ["map.changed", "people.changed", "grants.changed"] as const) {
      pm.tell(name);
      await pm.quiet();
    }
    expect(pm.of("people.done")).toEqual([]);
    read();
    await pm.quiet();
    expect(store.get().spots?.length).toBe(on ? 1 : undefined);
    expect(pm.of("people.places")).toHaveLength(on ? 1 : 0);
    expect(pm.of("people.done")).toHaveLength(times);
  });

  it("bring the credit of a list with them that came or went, which PM tells of no other way", async () => {
    const { pm, said } = await started({
      answers: {
        "map.status": status({ streaming: true }),
        "people.places": { places: [], next: null },
      },
      seed: ON,
    });
    pm.answer("map.status", status({ streaming: true, placesAttribution: "Places: a list" }));
    pm.tell("people.changed");
    await pm.quiet();
    expect(said().status?.placesAttribution).toBe("Places: a list");
    expect(pm.of("map.status")).toHaveLength(2);
    // The map is none the worse for it.
    expect(said().round).toBe(0);
  });

  it("don't have the whole map drawn anew when they change while an area comes in", async () => {
    const coming = (bytes: number) => status({ areas: [area({ state: "downloading", bytes })] });
    const { pm, store, said, want } = await started({
      answers: {
        "map.status": coming(1),
        "map.tile": { status: "unavailable" },
        "people.places": { places: [], next: null },
      },
      seed: ON,
    });
    for (const id of squaresIn(BOUNDS, 12)) await want(id);
    store.settled(BOUNDS, 12);
    pm.answer("map.status", coming(2));
    pm.tell("people.changed");
    await pm.quiet();
    expect(said()).toMatchObject({ round: 0, missing: { unavailable: "all" } });
    expect(said().status?.areas[0].bytes).toBe(2);
    // Once it is all here, it is.
    pm.answer("map.status", status({ areas: [area({ bytes: 2 })] }));
    pm.tell("map.changed");
    await pm.quiet();
    expect(said()).toMatchObject({ round: 1, missing: NOTHING_MISSING });
  });

  it("once the map has left the streets, none is asked for until it goes there again", async () => {
    const { store, said, want } = await started({ map: fakeMapData({ streaming: true }) });
    store.moved({ ...HERE, zoom: 16 });
    store.leaveStreets();
    expect(said().view).toEqual({ ...HERE, zoom: 10 });
    const [STREET] = squaresIn(BOUNDS, 14);
    store.stepped(10);
    expect(await want(STREET)).toEqual({ kind: "miss", why: "held" });
    store.stepped(11);
    expect(await want(STREET)).not.toEqual({ kind: "miss", why: "held" });
  });

  it("take the word about streets that are held back with them, before PM has answered", async () => {
    const { store, said, want } = await started({
      map: fakeMapData({ streaming: true }),
      seed: ON,
    });
    await want(squaresIn([...TOWN_BOUNDS], 14)[0]);
    store.settled([...TOWN_BOUNDS], 14);
    expect(said().missing.held).toBe(true);
    store.setShowPeople(false);
    expect(said().missing.held).toBe(false);
  });

  it("PM is told again on Try again when it couldn't be, and no street comes before that", async () => {
    const map = fakeMapData({ streaming: true });
    const { pm, store, said, want } = await started({ map, seed: ON });
    map.setPermission("people.places", false);
    map.setPermission("map.layers", false);
    map.setPermission("places.read", false);
    store.setShowPeople(false);
    await pm.quiet();
    const [STREET] = squaresIn([...TOWN_BOUNDS], 14);
    expect(await want(STREET)).toEqual({ kind: "miss", why: "held" });
    store.settled([...TOWN_BOUNDS], 14);
    expect(said()).toMatchObject({ missing: { held: true }, peopleProblem: null });
    map.setPermission("people.places", true);
    store.retry();
    await pm.quiet();
    expect(said().status?.streamMaxZoom).toBe(14);
    expect(await want(STREET)).toMatchObject({ kind: "data" });
    expect(pm.of("people.done")).toHaveLength(2);
  });

  it("hold back only what PM would stream closer than a town, and hasn't here", async () => {
    const STREET: Bounds = [-30.001, 34.999, -29.999, 35.001];
    const at = async (zoom: number, options: Parameters<typeof fakeMapData>[0], asked = true) => {
      const { store, want } = await started({ map: fakeMapData(options), seed: ON });
      store.moved({ ...HERE, zoom });
      if (asked) for (const id of squaresIn(STREET, zoom)) await want(id);
      return [store.isHeldBack(STREET), store.isHeldBack()];
    };
    expect(await at(14, { streaming: true })).toEqual([true, true]);
    // Not asked for yet, but about to be.
    expect(await at(14, { streaming: true }, false)).toEqual([true, true]);
    expect(await at(10.99, { streaming: true })).toEqual([false, false]);
    expect(await at(14, { streaming: false })).toEqual([false, false]);
    expect(await at(14, { streaming: true, townRule: false })).toEqual([false, false]);
    // An area has it. Where nobody knows what is in view, that is no use.
    expect(await at(14, { streaming: true, areas: [area()] })).toEqual([false, true]);
    // One that failed would be asked for again.
    const { store: failed, want: wantFailed } = await started({
      answers: {
        "map.status": status({ streaming: true, streamMaxZoom: 10 }),
        "map.tile": refuse("MOD-2001"),
        "people.places": { places: [], next: null },
      },
      seed: ON,
    });
    failed.moved({ ...HERE, zoom: 14 });
    for (const id of squaresIn(STREET, 14)) {
      expect(await wantFailed(id)).toEqual({ kind: "miss", why: "failed" });
    }
    expect(failed.isHeldBack(STREET)).toBe(true);
    // PM was asked about people, and hasn't said anything about the map yet.
    const pm = await memoryPm({
      answers: { "people.places": () => new Promise(() => undefined) },
      seed: { ...ON, view: HERE },
    });
    const store = new MapStore(pm.host, testClock().clock);
    void store.start();
    await pm.quiet();
    expect(store.isHeldBack(STREET)).toBe(true);
  });

  it("where the map was before they were shown is brought back to the town too", async () => {
    const TOWN = { lng: -30, lat: 35, zoom: 10, bearing: 0 };
    const DOOR = { lng: -30.00213, lat: 35.00121, zoom: 17, bearing: 20 };
    const views = ({ pm }: { pm: MemoryPm }) =>
      (pm.of("storage.set") as { key: string; value: unknown }[])
        .filter(({ key }) => key === "view")
        .map(({ value }) => value);

    // Stored already, and the map isn't moved again.
    const stored = await started({ map: fakeMapData(), seed: { view: DOOR } });
    stored.store.setShowPeople(true);
    await stored.pm.quiet();
    stored.pm.tell("lifecycle.suspend");
    await stored.pm.quiet();
    expect(views(stored)).toEqual([TOWN]);
    // The map itself stays where it is.
    expect(stored.said().view).toEqual(DOOR);

    // Still on its way there.
    const waiting = await started({ map: fakeMapData() });
    waiting.store.moved(DOOR);
    waiting.store.setShowPeople(true);
    waiting.advance(VIEW_SAVE_MS);
    await waiting.pm.quiet();
    expect(views(waiting)).toEqual([TOWN]);

    // Left on, with nothing closer stored: there is nothing to write.
    const left = await started({ map: fakeMapData(), seed: { ...ON, view: TOWN } });
    left.advance(VIEW_SAVE_MS);
    await left.pm.quiet();
    expect(views(left)).toEqual([]);
  });

  it("nothing of them is ever stored: a choice, and which town the map was at", async () => {
    const map = fakeMapData({ streaming: true, areas: [townArea()] });
    const { pm, store, advance } = await started({ map });
    store.moved(HERE);
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    expect(pm.of("storage.set")).toMatchObject([{ key: "view", value: HERE }]);
    store.setShowPeople(true);
    await pm.quiet();
    const { lon: lng, lat } = FAKE_PLACES[0].position as { lon: number; lat: number };
    store.moved({ lng, lat, zoom: 16, bearing: 20 });
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    store.setKindShown("work", false);
    // Turned off again: where the map is may still be somebody's door.
    store.setShowPeople(false);
    await pm.quiet();
    expect(pm.of("people.done")).toHaveLength(1);
    store.moved({ lng, lat, zoom: 15, bearing: 20 });
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    const kept = pm.of("storage.set").slice(1) as { key: string; value: unknown }[];
    expect(kept.filter(({ key }) => key === "view").map(({ value }) => value)).toEqual(
      Array(2).fill({
        lng: Math.round(lng * 10) / 10,
        lat: Math.round(lat * 10) / 10,
        ...{ zoom: 10, bearing: 0 },
      }),
    );
    for (const { key, value } of kept.filter((write) => write.key !== "view")) {
      expect([key, Object.keys(value as object).sort()]).toEqual([
        "settings",
        [
          "hidden",
          "look",
          "showAreas",
          "showOwn",
          "showPeople",
          "showRoutes",
          "showSaved",
          "showSpots",
        ],
      ]);
    }
    const written = JSON.stringify(kept);
    for (const { person, name, id, text } of FAKE_PLACES) {
      for (const words of [person, name, id, text]) expect(written).not.toContain(words);
    }
  });

  it("how the map looks is remembered, and is the street map before that and for nonsense", async () => {
    const { pm, store, advance } = await started();
    expect(store.get().look).toBe("streets");
    store.setLook("pm");
    advance(0);
    await pm.quiet();
    expect(pm.storage.get("settings")?.value).toEqual({ ...FIRST_SHOWN, look: "pm" });
    const again = await started({ seed: { settings: { look: "pm" } } });
    expect(again.store.get().look).toBe("pm");
    // "plain" is what an older version wrote whether or not anybody had chosen it.
    for (const look of ["satellite", "plain"]) {
      const odd = await started({ seed: { settings: { look } } });
      expect(odd.store.get().look).toBe("streets");
    }
  });

  it("which kinds are shown is remembered, and nonsense in its place is not", async () => {
    const { pm, store, advance } = await started({ map: fakeMapData(), seed: ON });
    store.setKindShown("now", false);
    store.setKindShown("home", false);
    store.setKindShown("now", false);
    expect(store.get().hidden).toEqual(["home", "now"]);
    store.setKindShown("home", true);
    advance(0);
    await pm.quiet();
    expect(pm.storage.get("settings")?.value).toEqual({
      ...{ look: "streets", showAreas: true, showPeople: true },
      ...{ showRoutes: false, showSpots: false, showOwn: false, showSaved: false },
      hidden: ["now"],
    });
    const odd = await started({
      map: fakeMapData(),
      seed: { settings: { showPeople: "yes", hidden: ["now", "later", 7] } },
    });
    expect(odd.said()).toMatchObject({ showPeople: false, hidden: ["now"] });
  });

  it("opens one in PM's People tab, or a country's list in its window, and says when it can't", async () => {
    const map = fakeMapData();
    const { pm, store, said } = await started({ map, seed: ON });
    void store.openPerson(FAKE_PLACES[0].person);
    void store.openCountry("GB");
    await pm.quiet();
    expect(pm.of("ui.openPerson")).toEqual([{ person: FAKE_PLACES[0].person }]);
    expect(pm.of("ui.openMapData")).toEqual([{ country: "GB" }]);
    expect(said().windowProblem).toBeNull();
    map.setPermission("people.places", false);
    void store.openPerson(FAKE_PLACES[0].person);
    await pm.quiet();
    expect(said().windowProblem).toMatchObject({ window: "person", error: { code: "MOD-2001" } });
  });
});

describe("a place that PM is asked to show here", () => {
  const ON = { settings: { showPeople: true } };
  const [HOME, WORK, NOW] = FAKE_PLACES;
  const keyOf = ({ person, kind, id }: Place) => ({ person, kind, id });
  /** What is stored of what the person chose. */
  const settings = async ({ pm, advance }: Awaited<ReturnType<typeof started>>) => {
    advance(0);
    await pm.quiet();
    return pm.storage.get("settings")?.value;
  };

  it("turns people on, which is what was asked for, and is known by PM's own keys", async () => {
    const map = fakeMapData({ streaming: true });
    const page = await started({ map });
    const { pm, said, advance } = page;
    map.showPlace(WORK);
    await pm.quiet();
    expect(said()).toMatchObject({ showPeople: true, asked: { ...keyOf(WORK), press: 1 } });
    expect(said().spots).not.toBeNull();
    expect(await settings(page)).toEqual({
      ...FIRST_SHOWN,
      showPeople: true,
    });
    // Of the place itself nothing is stored.
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    expect(JSON.stringify([...pm.storage])).not.toContain(WORK.id);
    map.showPlace(WORK);
    await pm.quiet();
    expect(said().asked?.press).toBe(2);
  });

  it("was pressed before the tab was open: people are on from the start, and stay so", async () => {
    const map = fakeMapData({ streaming: true });
    map.showPlace(HOME);
    const page = await started({ map, seed: { settings: { hidden: ["work"] } } });
    const { pm, said } = page;
    expect(said()).toMatchObject({ showPeople: true, asked: keyOf(HOME), hidden: ["work"] });
    expect(await settings(page)).toMatchObject({ showPeople: true, hidden: ["work"] });
    // Streets are held back before the first of the map is asked for, as whenever people are on at the start.
    const methods = pm.calls.map(({ method }) => method);
    expect(methods.indexOf("people.places")).toBeLessThan(methods.indexOf("map.status"));
    // Nothing is written over what was stored before that was read.
    const already = fakeMapData({ streaming: true });
    already.showPlace(HOME);
    const seed = { settings: { showPeople: true, hidden: ["work"] } };
    const again = await started({ map: already, seed });
    expect(await settings(again)).toMatchObject({ showPeople: true, hidden: ["work"] });
  });

  it("shows its kind if that was hidden, and no other", async () => {
    const map = fakeMapData();
    const hidden = ["work", "other", "now"];
    const page = await started({ map, seed: { settings: { showPeople: true, hidden } } });
    const { pm, said } = page;
    map.showPlace(NOW);
    await pm.quiet();
    expect(said()).toMatchObject({ hidden: ["work", "other"], asked: keyOf(NOW) });
    expect(await settings(page)).toMatchObject({ hidden: ["work", "other"] });
    // The same when people come on with it.
    const off = await started({ map: fakeMapData(), seed: { settings: { hidden } } });
    off.pm.tell("map.showPlace", { payload: keyOf(WORK) });
    await off.pm.quiet();
    expect(off.said()).toMatchObject({ showPeople: true, hidden: ["other", "now"] });
  });

  it("is looked for once more when it is new, and let go of when it isn't there", async () => {
    const map = fakeMapData();
    const { pm, said } = await started({ map, seed: ON });
    // PM has it, and the page hasn't heard of it.
    pm.answer("people.places", { places: [], next: null });
    const gone = keyOf(place({ person: "nobody" }));
    pm.tell("map.showPlace", { payload: gone });
    await pm.quiet();
    expect(pm.of("people.places")).toHaveLength(2);
    expect(said().asked).toBeNull();
    // One that goes after it was found is let go of too.
    map.showPlace(HOME);
    await pm.quiet();
    expect(said().asked).toMatchObject(keyOf(HOME));
    map.removePerson(HOME.person);
    await pm.quiet();
    expect(said().asked).toBeNull();
  });

  it("is let go of when people, or its kind, are turned off", async () => {
    const map = fakeMapData();
    const { pm, store, said } = await started({ map, seed: ON });
    const ask = async () => {
      map.showPlace(HOME);
      await pm.quiet();
      expect(said().asked).toMatchObject(keyOf(HOME));
    };
    await ask();
    store.setKindShown("work", false);
    expect(said().asked).toMatchObject(keyOf(HOME));
    store.setKindShown("home", false);
    expect(said().asked).toBeNull();
    await ask();
    store.setShowPeople(false);
    expect(said().asked).toBeNull();
    await ask();
    store.doneAsking();
    expect(said().asked).toBeNull();
  });

  it("is nothing when PM's word can't be read", async () => {
    const { pm, said } = await started({ map: fakeMapData() });
    pm.tell("map.showPlace", { payload: { person: HOME.person, kind: "secret", id: HOME.id } });
    await pm.quiet();
    expect(said()).toMatchObject({ asked: null, showPeople: false });
  });
});

describe("the person's travels", () => {
  const STREET = squaresIn([...TOWN_BOUNDS], 14)[0];
  const withTravels = (seed?: Record<string, unknown>) => {
    const map = fakeMapData({ streaming: true, layers: [travels()] });
    return started({ map, seed }).then((page) => ({ map, ...page }));
  };

  it("are asked for only once the person turns either on, and once for both", async () => {
    const { pm, store, said } = await withTravels();
    expect([pm.of("map.layers"), said().travels]).toEqual([[], null]);
    store.setShowTravels({ showRoutes: true });
    store.setShowTravels({ showSpots: true });
    await pm.quiet();
    expect(said()).toMatchObject({ showRoutes: true, showSpots: true, travels: [travels()] });
    expect(pm.of("map.layers")).toHaveLength(1);
    expect(pm.of("people.places")).toEqual([]);
  });

  it("hold streets back as people do, until neither is shown", async () => {
    const { pm, store, said, want } = await withTravels();
    store.setShowTravels({ showSpots: true });
    await pm.quiet();
    expect(said().status?.streamMaxZoom).toBe(10);
    expect(store.isTownOnly).toBe(true);
    expect(await want(STREET)).toEqual({ kind: "miss", why: "held" });
    store.setShowPeople(true);
    await pm.quiet();
    expect(store.endsPrivate({ showSpots: false })).toBe(false);
    store.setShowTravels({ showSpots: false });
    await pm.quiet();
    expect([said().travels, pm.of("people.done")]).toEqual([null, []]);
    expect(store.isTownOnly).toBe(true);
    expect(store.endsPrivate({ showPeople: false })).toBe(true);
    store.setShowPeople(false);
    await pm.quiet();
    expect(pm.of("people.done")).toHaveLength(1);
    expect(said().status?.streamMaxZoom).toBe(14);
    expect(await want(STREET)).toMatchObject({ kind: "data" });
  });

  it("come before the map when they were left on, so that no street is fetched first", async () => {
    const { pm, said } = await withTravels({ settings: { showRoutes: true } });
    expect(said()).toMatchObject({ showRoutes: true, showSpots: false, travels: [travels()] });
    const calls = pm.calls.map(({ method }) => method);
    expect(calls.indexOf("map.layers")).toBeLessThan(calls.indexOf("map.status"));
  });

  it("the map comes all the same when PM can't say, and Try again asks once more", async () => {
    const map = fakeMapData({ streaming: true, layers: [travels()] });
    map.setPermission("map.layers", false);
    const { pm, store, said } = await started({ map, seed: { settings: { showSpots: true } } });
    expect(said()).toMatchObject({ travels: null, travelsProblem: { code: "MOD-2001" } });
    expect(said().status).not.toBeNull();
    map.setPermission("map.layers", true);
    store.retry();
    await pm.quiet();
    expect(said()).toMatchObject({ travels: [travels()], travelsProblem: null });
  });

  it("are asked for anew only when a right changed, and not when a person did", async () => {
    const { pm, store } = await withTravels();
    store.setShowTravels({ showSpots: true });
    await pm.quiet();
    pm.tell("people.changed");
    await pm.quiet();
    expect(pm.of("map.layers")).toHaveLength(1);
    pm.tell("grants.changed");
    await pm.quiet();
    expect(pm.of("map.layers")).toHaveLength(2);
  });

  it("the place of the map is stored as a town once they were shown", async () => {
    const { pm, store, advance } = await withTravels({ view: HERE });
    store.setShowTravels({ showSpots: true });
    await pm.quiet();
    store.moved({ ...HERE, lng: -30.01234, lat: 35.01234, zoom: 15 });
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    expect((pm.storage.get("view")?.value as View).zoom).toBeLessThanOrEqual(10);
  });

  it("are gone, with the year that was chosen, once both are off", async () => {
    const { pm, store, said } = await withTravels();
    store.setShowTravels({ showSpots: true });
    await pm.quiet();
    store.setYear(2025);
    store.setShowTravels({ showRoutes: true });
    expect(said()).toMatchObject({ year: 2025, travels: [travels()] });
    store.setShowTravels({ showSpots: false });
    store.setShowTravels({ showRoutes: false });
    expect(said()).toMatchObject({ year: null, travels: null });
    await pm.quiet();
    expect(JSON.stringify([...pm.storage.values()])).not.toMatch(/Fernwick|2025/);
  });
});

describe("the person's own places", () => {
  const withOwn = (seed?: Record<string, unknown>) => {
    const map = fakeMapData({ streaming: true, ownPlaces: OWN });
    return started({ map, seed }).then((page) => ({ map, ...page }));
  };

  it("are asked for only once they are turned on, and hold streets back until they are off", async () => {
    const { map, pm, store, said } = await withOwn();
    map.setOwnPlaces(OWN);
    await pm.quiet();
    expect([pm.of("places.read"), said().own]).toEqual([[], null]);
    store.setShowOwn(true);
    await pm.quiet();
    expect(said()).toMatchObject({ own: OWN, ownProblem: null });
    expect([said().status?.streamMaxZoom, store.isTownOnly]).toEqual([10, true]);
    expect(store.endsPrivate({ showOwn: false })).toBe(true);
    store.setShowOwn(false);
    await pm.quiet();
    expect([said().own, said().status?.streamMaxZoom]).toEqual([null, 14]);
    expect(pm.of("people.done")).toHaveLength(1);
    expect(pm.of("people.places")).toEqual([]);
  });

  it("are asked for anew when the list changes, and only then", async () => {
    const { map, pm, store, said } = await withOwn({ settings: { showOwn: true } });
    expect(said().own).toEqual(OWN);
    store.setShowPeople(true);
    await pm.quiet();
    expect(pm.of("places.read")).toHaveLength(1);
    map.setOwnPlaces(OWN.slice(1));
    await pm.quiet();
    expect(said().own).toEqual(OWN.slice(1));
    expect(pm.of("places.read")).toHaveLength(2);
  });

  it("are gone when PM can't say, until it can; and nothing of them is stored", async () => {
    const { map, pm, store, said, advance } = await withOwn({ view: HERE });
    store.setShowOwn(true);
    await pm.quiet();
    map.setPermission("places.read", false);
    pm.tell("grants.changed");
    await pm.quiet();
    expect(said()).toMatchObject({ own: null, ownProblem: { code: "MOD-2001" } });
    map.setPermission("places.read", true);
    store.retry();
    await pm.quiet();
    expect(said()).toMatchObject({ own: OWN, ownProblem: null });
    advance(VIEW_SAVE_MS);
    await pm.quiet();
    const kept = JSON.stringify(pm.of("storage.set"));
    for (const { id, name } of OWN) {
      expect(kept).not.toContain(name);
      expect(kept).not.toContain(`"${id}"`);
    }
    expect((pm.storage.get("view")?.value as { zoom: number }).zoom).toBe(10);
  });
});
