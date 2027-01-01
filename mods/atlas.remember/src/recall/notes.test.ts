// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { BACK_MOST, FRONT_MOST } from "./stored";
import { DRAFTS_MOST, pointsIn } from "./notes";

describe("pointsIn", () => {
  it("takes a word and its meaning apart, however they are joined", () => {
    expect(
      pointsIn(
        "- **Mitosis**: one cell becomes two\n2. Ohm = volt per ampere\nH2O\twater\nParis – capital of France\n\nJust a line",
      ),
    ).toEqual([
      { front: "Mitosis", back: "one cell becomes two" },
      { front: "Ohm", back: "volt per ampere" },
      { front: "H2O", back: "water" },
      { front: "Paris", back: "capital of France" },
      { front: "Just a line", back: "" },
    ]);
  });

  it("leaves a time, an address and a long sentence whole", () => {
    const lines = [
      "Meet at 10:30 by the gate",
      "See https://example.com/a",
      `${"word ".repeat(30)}: and more`,
    ];
    expect(pointsIn(lines.join("\n")).map(({ back }) => back)).toEqual(["", "", ""]);
  });

  it("makes each heading a point, with what stands under it", () => {
    expect(
      pointsIn(
        "intro\n# Why now\n- It is *cheap*\n- See [the plan](https://example.com)\n---\n## The plan ##\n",
      ),
    ).toEqual([
      { front: "Why now", back: "It is cheap\nSee the plan" },
      { front: "The plan", back: "" },
    ]);
  });

  it("offers each once, and no more or longer than can be kept", () => {
    expect(pointsIn("a\na\n\n  \n")).toEqual([{ front: "a", back: "" }]);
    const [long] = pointsIn(`# ${"f".repeat(1500)}\n${"b".repeat(5000)}\n# two`);
    expect([long.front.length, long.back.length]).toEqual([FRONT_MOST, BACK_MOST]);
    expect(pointsIn(Array.from({ length: 500 }, (_, n) => `line ${n}`).join("\n"))).toHaveLength(
      DRAFTS_MOST,
    );
  });
});
