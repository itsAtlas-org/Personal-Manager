// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The picture: that the names fit on it, and what is drawn.

import { describe, expect, it } from "vitest";
import type { Been } from "../trips/been";
import { drawPicture, lines, PICTURE, type Pen } from "./draw";

const fits = (text: string) => text.length <= 20;

describe("the countries' names on the picture", () => {
  it("breaks between names, and a comma stays with the one before it", () => {
    expect(lines(["Portugal", "Norway", "Greece", "Japan"], 3, fits)).toEqual([
      "Portugal, Norway,",
      "Greece, Japan",
    ]);
  });

  it("says how many had no room", () => {
    const names = ["Portugal", "Norway", "Greece", "Japan", "Chile", "Peru"];
    expect(lines(names, 2, fits)).toEqual(["Portugal, Norway,", "Greece and 3 more"]);
    expect(lines([], 2, fits)).toEqual([]);
  });
});

const been = (more: Partial<Been>): Been => ({
  ...{ countries: [], towns: [], nights: 0, flights: 0, flown: 0, hours: 0 },
  ...{ airports: [], airlines: [], unnamed: 0, ways: [] },
  ...more,
});
const colours = {
  back: "back",
  ink: "ink",
  quiet: "quiet",
  land: "land",
  seen: "seen",
  way: "way",
};
const letters = { head: "head", text: "text", number: "number" };

/** What was done with the pen, each with the colour it was done in. */
function draw(more: Partial<Been>, ways = false) {
  const done: string[] = [];
  const state: Record<string, unknown> = {};
  const pen = new Proxy(state, {
    get: (on, name: string) =>
      name === "measureText"
        ? (text: string) => ({ width: text.length * 20 })
        : (on[name] ??
          ((what: unknown, _x: unknown, y: unknown) => {
            if (name === "fillText") done.push(`text ${String(what)}`);
            if (name === "fillText" && Number(y) > PICTURE.height) done.push("off the picture");
            if (name === "fill") done.push(`fill ${String(state.fillStyle)}`);
            if (name === "stroke") done.push(`line ${String(state.strokeStyle)}`);
          })),
  }) as unknown as Pen;
  const names = Array.from({ length: 200 }, (_, n) => `Land ${n}`);
  const picture = { title: "My year", numbers: [["Flights", "2"]] as const, names };
  drawPicture(pen, { ...picture, been: been(more), ways }, colours, letters, () => ({}) as Path2D);
  return done;
}

describe("the picture", () => {
  it("colours the countries that were seen, with a dot for one too small to have a shape", () => {
    expect(draw({}).filter((d) => d === "fill seen")).toHaveLength(0);
    expect(draw({ countries: ["PT"] }).filter((d) => d === "fill seen")).toHaveLength(1);
    expect(draw({ countries: ["PT", "GI"] }).filter((d) => d === "fill seen")).toHaveLength(2);
  });

  it("draws the flights only when they were asked for", () => {
    const ways = [{ from: [0, 51], to: [-9, 38] }] as unknown as Been["ways"];
    expect(draw({ ways })).not.toContain("line way");
    expect(draw({ ways }, true).filter((d) => d === "line way")).toHaveLength(1);
  });

  it("writes the title and the numbers, and no name below its edge", () => {
    const done = draw({});
    expect(done).toEqual(expect.arrayContaining(["text My year", "text Flights", "text 2"]));
    expect(done).not.toContain("off the picture");
    expect(done.some((d) => / and \d+ more$/.test(d))).toBe(true);
  });
});
