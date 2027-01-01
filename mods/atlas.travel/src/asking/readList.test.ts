// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What becomes of a model's answer, good and bad. The lists and the answers are invented.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type Answer, type MemoryPm } from "../testing";
import { linesOf } from "./list";
import { readList, withLines } from "./readList";

let pm: MemoryPm;
beforeEach(async () => {
  pm = await memoryPm();
});
afterEach(() => {
  connectPm(null);
  vi.restoreAllMocks();
});

const says = (trips: unknown) => ({ text: JSON.stringify({ trips }), truncated: false });
const answers = (...all: Answer[]) => {
  const left = [...all];
  pm.answer("ai.complete", () => (left.length > 1 ? left.shift() : left[0]));
};
const read = (list: string, over = {}) =>
  readList(linesOf(list), {
    ...{ online: false, onProgress: () => {}, signal: new AbortController().signal },
    ...over,
  });
const many = (n: number) => Array.from({ length: n }, (_, i) => `Trip ${i + 1}`).join("\n");

describe("a list a model read", () => {
  it("becomes trips, each with its lines, and the lines of none are told", async () => {
    answers(
      says([
        {
          ...{ lines: [2], name: "Fjords", from: "2019-05-03", to: "2019-05-10" },
          ...{ people: "4", places: [{ town: "Bergen", country: "Norway" }] },
          journeys: [
            {
              ...{ by: "boat", day: "2019-05-05" },
              ...{ from: { town: "Bergen", country: "NO" }, to: { town: "Oslo", country: "NO" } },
            },
          ],
          costs: [{ amount: "240.50", currency: "EUR" }],
        },
      ]),
    );
    const got = await read(
      "2019\nFjords, 3-10 May, Bergen, boat to Oslo, 240.50 EUR, 4 of us\nsocks",
    );
    expect(got.made).toHaveLength(1);
    const [{ trip, lines, check }] = got.made;
    expect(trip).toMatchObject({
      ...{ name: "Fjords", from: "2019-05-03", to: "2019-05-10", known: "day", people: 4 },
      stays: [{ town: "Bergen", country: "NO" }],
      journeys: [{ by: "ferry", day: "2019-05-05" }],
      costs: [{ amount: 24050, currency: "EUR" }],
    });
    expect(lines.map(({ n }) => n)).toEqual([2]);
    expect(check).toEqual([]);
    expect(got.left.map(({ text }) => text)).toEqual(["socks"]);
    expect(got.heads.map(({ text }) => text)).toEqual(["2019"]);
    expect(got.why).toBeNull();
  });

  it("says what isn't in the lines and what was left out, and never drops the trip for it", async () => {
    answers(
      says([
        {
          ...{ lines: [1], from: "2018-06-01", to: "unknown", mood: "great" },
          places: [
            { town: "Porto", country: "PT" },
            { town: "Somewhere", country: "Nowhere" },
          ],
          costs: [{ amount: 50, currency: "euros", what: "Dinner" }],
        },
      ]),
    );
    const { made } = await read("Lisbon in June, dinner 50 euros");
    expect(made[0].trip).toMatchObject({
      from: "2018-06-01",
      stays: [{ town: "Porto" }],
      costs: [],
    });
    expect(made[0].check).toEqual([
      "“2018” isn't in its lines.",
      "“Porto” isn't in its lines.",
      "Left out, because Travel can't read it: Somewhere, Nowhere",
      "Left out, because Travel can't read it: 50, euros, Dinner",
      "Left out, because Travel can't read it: great",
    ]);
  });

  it("has no trip that is from no line, from a line that isn't there, or without a name or a place", async () => {
    answers(says([{ name: "Made up" }, { lines: [9], name: "Mars" }, { lines: [1], people: 2 }]));
    const { made, left } = await read("Porto\nBergen");
    expect(made).toEqual([]);
    expect(left).toHaveLength(2);
  });

  it("takes an answer with words round it, or one that was cut off", async () => {
    const whole = JSON.stringify({ trips: [{ lines: [1], name: "Porto" }, { lines: [2] }] });
    answers({ text: `Here you are:\n\`\`\`json\n${whole.slice(0, -8)}`, truncated: true });
    const { made, left } = await read("Porto\nBergen");
    expect(made.map(({ trip }) => trip.name)).toEqual(["Porto"]);
    expect(left.map(({ text }) => text)).toEqual(["Bergen"]);
  });
});

describe("asking", () => {
  it("is for a model on this computer, unless the person lets an online one", async () => {
    answers(says([]));
    await read("Porto");
    await read("Porto", { online: true });
    expect(pm.of("ai.complete").map(({ args }) => (args as { only?: string }).only)).toEqual([
      "this-computer",
      undefined,
    ]);
  });

  it("goes on after an answer that makes no sense, asks for it once more, and says what wasn't read", async () => {
    const good = says([{ lines: [15], name: "Trip 15" }]);
    answers({ text: "Sorry" }, { text: "Sorry" }, good);
    const got = await read(many(20));
    expect(pm.of("ai.complete")).toHaveLength(3);
    expect(got.made.map(({ trip }) => trip.name)).toEqual(["Trip 15"]);
    expect(got.left).toHaveLength(19);
    expect(got.why).toBe("The model's answer couldn't be read.");
  });

  it("stops when PM refuses, and keeps what was read when that comes later", async () => {
    answers(refuse("MOD-5004", "No model."));
    await expect(read(many(20))).rejects.toThrow("No model.");
    answers(says([{ lines: [1], name: "Trip 1" }]), refuse("MOD-5003", "It failed."));
    const got = await read(many(60));
    expect(got.made).toHaveLength(1);
    expect(got.left).toHaveLength(59);
    expect(got.why).toBe("It failed.");
    // One refusal, the one part, and two more: the rest isn't asked for.
    expect(pm.of("ai.complete")).toHaveLength(4);
  });

  it("waits when it asks too often", async () => {
    const real = globalThis.setTimeout;
    const waits: number[] = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((go: () => void, ms = 0) => {
      if (ms > 1000) waits.push(ms);
      return real(go, 0);
    }) as typeof setTimeout);
    answers(refuse("MOD-3001", "Too often."), says([{ lines: [1], name: "Porto" }]));
    expect((await read("Porto")).made).toHaveLength(1);
    expect(waits).toContain(4000);
  });

  it("can be stopped, and keeps what was read before", async () => {
    const stop = new AbortController();
    answers(says([{ lines: [1], name: "Trip 1" }]));
    const got = await read(many(40), {
      signal: stop.signal,
      onProgress: (done: number) => done === 1 && stop.abort(),
    });
    expect(got.made).toHaveLength(1);
    expect(got.left).toHaveLength(39);
    expect(got.why).toBe("You stopped before this was read.");
  });
});

it("puts a trip's lines in its note, as many as fit", async () => {
  answers(says([{ lines: [1, 2], name: "Porto", note: "Rain" }]));
  const { made } = await read("Porto with Ola\nRain");
  expect(withLines(made[0]).note).toBe("Rain\n\nPorto with Ola\nRain");
  const long = { ...made[0], trip: { ...made[0].trip, note: "x".repeat(9990) } };
  expect(withLines(long).note).toHaveLength(9990);
});
