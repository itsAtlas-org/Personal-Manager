// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { CODE, PmAnswerError, PmError, type TileAnswer, type TileId } from "../lib/pm";
import { testClock } from "../testing";
import { MOST_OUT, PAUSE_MS, RETRY_MS, TileDesk, type Square } from "./tiles";

/** A desk over a PM whose every answer the test gives by hand. */
function desk({ open = true } = {}) {
  const time = testClock();
  const asked: string[] = [];
  const waiting = new Map<
    string,
    { answer(value: TileAnswer): void; fail(error: PmError): void }[]
  >();
  let out = 0;
  const seen = { most: 0 };
  const it = new TileDesk(({ z, x, y }) => {
    const key = `${z}/${x}/${y}`;
    asked.push(key);
    out += 1;
    seen.most = Math.max(seen.most, out);
    return new Promise<TileAnswer>((answer, fail) => {
      waiting.set(key, [...(waiting.get(key) ?? []), { answer, fail }]);
    }).finally(() => (out -= 1));
  }, time.clock);
  if (open) it.open();
  const next = (key: string) => {
    const call = waiting.get(key)?.shift();
    if (!call) throw new Error(`${key} isn't being asked for`);
    return call;
  };
  const settle = () => new Promise<void>((done) => setTimeout(done));
  return {
    desk: it,
    asked,
    seen,
    advance: time.advance,
    settle,
    async answer(key: string, value: TileAnswer) {
      next(key).answer(value);
      await settle();
    },
    async fail(key: string, code: string | null = "MOD-6002") {
      next(key).fail(new PmError("No.", code));
      await settle();
    },
    async failWith(key: string, error: PmError) {
      next(key).fail(error);
      await settle();
    },
  };
}

const id = (z: number, x = 0, y = 0): TileId => ({ z, x, y });
const forever = () => new AbortController().signal;
const bytes = (...values: number[]) => Uint8Array.from(values).buffer;
/** How a request ended: the square, or the name of the error. */
const ended = (request: Promise<Square>) =>
  request.then(
    (square) => square,
    (error: Error) => error.name,
  );

describe("before PM has said what there is to draw from", () => {
  it("asks PM for nothing", async () => {
    const d = desk({ open: false });
    expect(await d.desk.want(id(3), forever())).toEqual({ kind: "miss", why: "unavailable" });
    expect(d.asked).toEqual([]);
  });
});

describe("the queue", () => {
  it("never has more than eight calls out, and sends the rest in order as they come back", async () => {
    const d = desk();
    const wanted = Array.from({ length: 30 }, (_, x) => d.desk.want(id(5, x), forever()));
    expect(d.asked).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"].map((x) => `5/${x}/0`));
    for (let x = 0; x < 30; x += 1) await d.answer(`5/${x}/0`, { status: "empty" });
    await Promise.all(wanted);
    expect(d.asked).toEqual(Array.from({ length: 30 }, (_, x) => `5/${x}/0`));
    expect(d.seen.most).toBe(8);
  });

  it("drops a square the map no longer wants before it is asked for", async () => {
    const d = desk();
    for (let x = 0; x < MOST_OUT; x += 1) void d.desk.want(id(5, x), forever());
    const gone = new AbortController();
    const dropped = ended(d.desk.want(id(5, 20), gone.signal));
    void d.desk.want(id(5, 21), forever());
    gone.abort();
    expect(await dropped).toBe("AbortError");
    await d.answer("5/0/0", { status: "empty" });
    await d.answer("5/1/0", { status: "empty" });
    expect(d.asked).toContain("5/21/0");
    expect(d.asked).not.toContain("5/20/0");
  });

  it("asks for nothing when the map let go before it asked", async () => {
    const d = desk();
    expect(await ended(d.desk.want(id(5), AbortSignal.abort()))).toBe("AbortError");
    expect(d.asked).toEqual([]);
  });

  it("asks once for a square two parts of the map want, and keeps it for the one that stays", async () => {
    const d = desk();
    const gone = new AbortController();
    const first = ended(d.desk.want(id(14), gone.signal));
    const second = d.desk.want(id(14), forever());
    gone.abort();
    expect(await first).toBe("AbortError");
    await d.answer("14/0/0", { status: "ok", data: bytes(1, 2) });
    expect(await second).toEqual({ kind: "data", data: bytes(1, 2) });
    expect(d.asked).toEqual(["14/0/0"]);
  });
});

describe("when PM says that it is asked too fast", () => {
  it("the whole desk waits a moment, and nothing has failed", async () => {
    const d = desk();
    const wanted = Array.from({ length: MOST_OUT + 1 }, (_, x) => d.desk.want(id(5, x), forever()));
    await d.fail("5/1/0", CODE.tooFast);
    await d.answer("5/0/0", { status: "empty" });
    // Two places are free, and neither is used yet.
    expect(d.asked).toHaveLength(MOST_OUT);
    d.advance(PAUSE_MS);
    expect(d.asked.slice(MOST_OUT)).toEqual(["5/1/0", `5/${MOST_OUT}/0`]);
    await d.answer("5/1/0", { status: "empty" });
    expect(await wanted[1]).toEqual({ kind: "empty" });
    expect(d.seen.most).toBe(MOST_OUT);
    expect(d.desk.lastFailure).toBeNull();
  });

  it("a square dropped meanwhile isn't asked for again", async () => {
    const d = desk();
    const gone = new AbortController();
    const dropped = ended(d.desk.want(id(5), gone.signal));
    await d.fail("5/0/0", CODE.tooFast);
    gone.abort();
    expect(await dropped).toBe("AbortError");
    d.advance(PAUSE_MS);
    expect(d.asked).toEqual(["5/0/0"]);
  });

  it("a square it says so to for ever fails in the end", async () => {
    const d = desk();
    const wanted = d.desk.want(id(5), forever());
    for (let i = 0; i < 7; i += 1) {
      await d.fail("5/0/0", CODE.tooFast);
      d.advance(RETRY_MS);
    }
    expect(await wanted).toEqual({ kind: "miss", why: "failed" });
    expect(d.asked).toHaveLength(7);
  });
});

describe("what PM answers", () => {
  it("ok: the data, kept for a while for the parts cut from the same square", async () => {
    const d = desk();
    const wanted = d.desk.want(id(14), forever());
    await d.answer("14/0/0", { status: "ok", data: bytes(7) });
    expect(await wanted).toEqual({ kind: "data", data: bytes(7) });
    expect(await d.desk.want(id(14), forever())).toEqual({ kind: "data", data: bytes(7) });
    expect(d.asked).toHaveLength(1);
    expect(d.desk.outcome(id(14))).toBe("data");
  });

  it("lets the squares used longest ago go", async () => {
    const d = desk();
    for (let x = 0; x < 25; x += 1) {
      const wanted = d.desk.want(id(9, x), forever());
      await d.answer(`9/${x}/0`, { status: "ok", data: bytes(x) });
      await wanted;
      // The first is used all along, so it isn't the one to go.
      if (x > 0) await d.desk.want(id(9, 0), forever());
    }
    expect(d.asked).toHaveLength(25);
    void d.desk.want(id(9, 1), forever());
    expect(d.asked).toHaveLength(26);
  });

  it.each(["empty", "unavailable", "held"] as const)(
    "%s: says so, and isn't asked again until something changes",
    async (status) => {
      const d = desk();
      const wanted = d.desk.want(id(9), forever());
      await d.answer("9/0/0", { status });
      const square = status === "empty" ? { kind: "empty" } : { kind: "miss", why: status };
      expect(await wanted).toEqual(square);
      expect(await d.desk.want(id(9), forever())).toEqual(square);
      expect(d.asked).toHaveLength(1);
      expect(d.desk.outcome(id(9))).toBe(status);
      d.desk.forget();
      expect(d.desk.outcome(id(9))).toBeUndefined();
      void d.desk.want(id(9), forever());
      expect(d.asked).toHaveLength(2);
    },
  );
});

describe("while an area comes in", () => {
  it("asks for what wasn't here whenever it is wanted again, and for nothing else twice", async () => {
    const d = desk();
    const ask = async (x: number, status: "unavailable" | "held" | "empty") => {
      void d.desk.want(id(9, x), forever());
      await d.answer(`9/${x}/0`, { status });
    };
    await ask(0, "unavailable");
    await ask(1, "held");
    await ask(2, "empty");
    const askAll = () => [0, 1, 2].forEach((x) => void d.desk.want(id(9, x), forever()));
    d.desk.setComingIn(true);
    askAll();
    // PM looks on this computer first: what it held back may have come in since.
    expect(d.asked.slice(3)).toEqual(["9/0/0", "9/1/0"]);
    await d.answer("9/0/0", { status: "unavailable" });
    await d.answer("9/1/0", { status: "held" });
    d.desk.setComingIn(false);
    askAll();
    expect(d.asked).toHaveLength(5);
  });
});

describe("whether PM gave anything", () => {
  it("is so once one square came with data, until what there is to draw from changes", async () => {
    const d = desk();
    void d.desk.want(id(9, 0), forever());
    void d.desk.want(id(9, 1), forever());
    await d.answer("9/0/0", { status: "unavailable" });
    expect(d.desk.hasGiven).toBe(false);
    await d.answer("9/1/0", { status: "ok", data: bytes(1) });
    expect(d.desk.hasGiven).toBe(true);
    d.desk.forget();
    expect(d.desk.hasGiven).toBe(false);
  });
});

describe("a call that fails", () => {
  it("is made once more after a moment, and the answer counts", async () => {
    const d = desk();
    const wanted = d.desk.want(id(9), forever());
    await d.fail("9/0/0");
    d.advance(RETRY_MS - 1);
    expect(d.asked).toHaveLength(1);
    d.advance(1);
    expect(d.asked).toHaveLength(2);
    await d.answer("9/0/0", { status: "empty" });
    expect(await wanted).toEqual({ kind: "empty" });
    expect(d.desk.lastFailure).toBeNull();
  });

  it("has failed after the second time, and is asked for afresh when it is next wanted", async () => {
    const d = desk();
    const wanted = d.desk.want(id(9), forever());
    await d.fail("9/0/0");
    d.advance(RETRY_MS);
    await d.fail("9/0/0", "MOD-3005");
    expect(await wanted).toEqual({ kind: "miss", why: "failed" });
    d.advance(RETRY_MS * 10);
    expect(d.asked).toHaveLength(2);
    expect(d.desk.outcome(id(9))).toBe("failed");
    expect(d.desk.lastFailure?.code).toBe("MOD-3005");
    void d.desk.want(id(9), forever());
    expect(d.asked).toHaveLength(3);
  });

  it("can be forgotten by itself, with everything that didn't fail still known", async () => {
    const d = desk();
    void d.desk.want(id(9, 0), forever());
    void d.desk.want(id(9, 1), forever());
    await d.fail("9/0/0", CODE.unknownCall);
    await d.answer("9/1/0", { status: "unavailable" });
    d.desk.forgetFailures();
    expect(d.desk.outcome(id(9, 0))).toBeUndefined();
    expect(d.desk.outcome(id(9, 1))).toBe("unavailable");
  });

  it("leaves its place to others while it waits, and is dropped when nobody waits for it", async () => {
    const d = desk();
    const gone = new AbortController();
    const wanted = ended(d.desk.want(id(5, 0), gone.signal));
    for (let x = 1; x <= MOST_OUT; x += 1) void d.desk.want(id(5, x), forever());
    expect(d.asked).toHaveLength(MOST_OUT);
    await d.fail("5/0/0");
    expect(d.asked).toHaveLength(MOST_OUT + 1);
    gone.abort();
    expect(await wanted).toBe("AbortError");
    d.advance(RETRY_MS);
    await d.answer("5/1/0", { status: "empty" });
    expect(d.asked.filter((key) => key === "5/0/0")).toHaveLength(1);
  });

  it.each([
    ["an older PM", new PmError("No.", CODE.unknownCall)],
    ["bad numbers", new PmError("No.", CODE.badArgs)],
    ["the permission being off", new PmError("No.", CODE.permissionOff)],
    ["PM being gone", new PmError("No.", null, true)],
    ["an answer that makes no sense", new PmAnswerError("map.tile")],
  ])("isn't tried again for %s", async (_, error) => {
    const d = desk();
    const wanted = d.desk.want(id(9), forever());
    await d.failWith("9/0/0", error);
    expect(await wanted).toEqual({ kind: "miss", why: "failed" });
    d.advance(RETRY_MS * 2);
    expect(d.asked).toHaveLength(1);
    expect(d.desk.lastFailure).toBe(error);
  });
});

describe("when the map leaves the streets", () => {
  it("what it hasn't got of them yet isn't asked for any more, and nothing is taken for held", async () => {
    const d = desk();
    const streets = Array.from({ length: MOST_OUT + 2 }, (_, x) =>
      ended(d.desk.want(id(14, x), forever())),
    );
    const towns = [ended(d.desk.want(id(10, 1), forever())), ended(d.desk.want(id(4), forever()))];
    expect(d.asked).toHaveLength(MOST_OUT);
    d.desk.limit(10);
    expect(await Promise.all(streets)).toEqual(streets.map(() => ({ kind: "miss", why: "held" })));
    expect(d.desk.outcome(id(14, MOST_OUT + 1))).toBeUndefined();
    // Told that it asks too fast, or that something went wrong, it doesn't ask for one of them again.
    await d.fail("14/0/0", CODE.tooFast);
    await d.fail("14/1/0");
    await d.answer("14/2/0", { status: "held" });
    d.advance(PAUSE_MS);
    d.advance(RETRY_MS);
    await d.settle();
    expect(d.asked.slice(MOST_OUT)).toEqual(["10/1/0", "4/0/0"]);
    await d.answer("10/1/0", { status: "empty" });
    await d.answer("4/0/0", { status: "empty" });
    expect(await Promise.all(towns)).toEqual([{ kind: "empty" }, { kind: "empty" }]);
    // The library still wants one, until it draws the next time.
    const LAST = id(14, MOST_OUT + 1);
    expect(await d.desk.want(LAST, forever())).toEqual({ kind: "miss", why: "held" });
    expect(d.asked).toHaveLength(MOST_OUT + 2);
    // The map goes there again.
    d.desk.limit(Infinity);
    void d.desk.want(LAST, forever());
    expect(d.asked).toHaveLength(MOST_OUT + 3);
  });

  it("says when none of them is on its way any more, also one that nothing waits for", async () => {
    const d = desk();
    let isDone = false;
    const gone = new AbortController();
    void ended(d.desk.want(id(14), gone.signal));
    void d.desk.want(id(11), forever());
    void d.desk.want(id(10), forever());
    gone.abort();
    d.desk.forget();
    void d.desk.noneCloser(10).then(() => (isDone = true));
    await d.answer("11/0/0", { status: "empty" });
    expect(isDone).toBe(false);
    await d.answer("14/0/0", { status: "held" });
    expect(isDone).toBe(true);
    await d.desk.noneCloser(10);
  });
});

describe("when what there is to draw from changes", () => {
  it("an answer asked for before that isn't kept, nor given to whoever asks after it", async () => {
    const d = desk();
    const before = d.desk.want(id(9), forever());
    d.desk.forget();
    const after = d.desk.want(id(9), forever());
    expect(d.asked).toHaveLength(2);
    await d.answer("9/0/0", { status: "unavailable" });
    expect(await before).toEqual({ kind: "miss", why: "unavailable" });
    expect(d.desk.outcome(id(9))).toBeUndefined();
    await d.answer("9/0/0", { status: "ok", data: bytes(3) });
    expect(await after).toEqual({ kind: "data", data: bytes(3) });
    expect(d.desk.outcome(id(9))).toBe("data");
  });
});
