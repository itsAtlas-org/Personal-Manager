// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { GROUND_LAYER, withGround } from "./ground";

type Field = [id: number, value: number | Uint8Array];

/** The numbers in `bytes`, seven bits a byte. */
function* numbers(bytes: Uint8Array): Generator<number> {
  let value = 0;
  let shift = 0;
  for (const byte of bytes) {
    value += (byte & 127) * 2 ** shift;
    shift += 7;
    if (byte > 127) continue;
    yield value;
    value = 0;
    shift = 0;
  }
}

/** The fields of a message in the format's own layout (Protocol Buffers): plain numbers and bytes. */
function fields(bytes: Uint8Array): Field[] {
  const out: Field[] = [];
  let at = 0;
  const number = () => {
    let end = at;
    while (bytes[end] > 127) end += 1;
    const [value] = numbers(bytes.subarray(at, end + 1));
    at = end + 1;
    return value;
  };
  while (at < bytes.length) {
    const tag = number();
    if ((tag & 7) === 0) out.push([tag >> 3, number()]);
    else {
      expect(tag & 7).toBe(2);
      const length = number();
      out.push([tag >> 3, bytes.subarray(at, at + length)]);
      at += length;
    }
  }
  return out;
}
const one = (all: Field[], id: number) => all.find(([n]) => n === id)?.[1];
const unstep = (n: number) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

describe("the ground", () => {
  const data = Uint8Array.from([26, 2, 1, 2]);

  it("goes after a copy of the square's own data, which stays as it was", () => {
    const out = new Uint8Array(withGround(data.buffer));
    expect([...out.subarray(0, 4)]).toEqual([26, 2, 1, 2]);
    expect(out.length).toBeGreaterThan(4);
    expect([...data]).toEqual([26, 2, 1, 2]);
  });

  it("is one layer: a sheet over the whole square and a little past each edge", () => {
    const [[id, layer], ...rest] = fields(new Uint8Array(withGround(new ArrayBuffer(0))));
    expect([id, rest]).toEqual([3, []]);
    const all = fields(layer as Uint8Array);
    expect(one(all, 15)).toBe(2);
    expect(new TextDecoder().decode(one(all, 1) as Uint8Array)).toBe(GROUND_LAYER);
    expect(one(all, 5)).toBe(4096);
    const polygon = fields(one(all, 2) as Uint8Array);
    expect(one(polygon, 3)).toBe(3);

    const shape = [...numbers(one(polygon, 4) as Uint8Array)];
    // Go to a corner, draw three sides, close.
    expect([shape[0], shape[3], shape[10]]).toEqual([9, 26, 15]);
    const steps = [shape[1], shape[2], ...shape.slice(4, 10)].map(unstep);
    let [x, y] = [0, 0];
    const corners = [0, 2, 4, 6].map((i) => [(x += steps[i]), (y += steps[i + 1])]);
    expect(corners).toEqual([
      [-128, -128],
      [4224, -128],
      [4224, 4224],
      [-128, 4224],
    ]);
  });
});
