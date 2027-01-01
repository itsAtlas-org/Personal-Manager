// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sums behind `just search-bench`. The search itself is measured by hand
// (src-tauri/src/search_bench.rs); these hold what is made of its answers.

import { describe, expect, it } from "vitest";

import { report, summary } from "./search-bench.mjs";

const asked = (more) => ({
  kind: "same words",
  connected: false,
  needs: 1,
  places: [1],
  old_place: null,
  sent: 6,
  characters: 1000,
  top_score: 5,
  ...more,
});
const run = (questions) => ({
  embedder: "embedder",
  reranker: "reranker",
  language: "en",
  files: 2,
  passages: 9,
  threshold: -8.5,
  seconds: 0.5,
  memory: 300e6,
  asked: questions,
});
const all = (questions) => summary(run(questions), -8.5).rows.find((row) => row.name === "all");

describe("the numbers of the search bench", () => {
  it("count a question with two parts as found only when both are", () => {
    const both = { needs: 2, places: [1, 2] };
    expect(all([asked(both)])).toMatchObject({ sent: 100, first20: 100, place: 1 });
    const oneLate = { needs: 2, places: [1, 9] };
    expect(all([asked(both), asked(oneLate)])).toMatchObject({ sent: 50, first20: 100 });
    const oneMissing = { needs: 2, places: [1, null] };
    expect(all([asked(oneMissing)])).toMatchObject({ sent: 0, first20: 0, place: 0 });
  });

  it("judge the gate by the questions with an answer and by those without one", () => {
    const nothing = { kind: "no answer", needs: 0, places: [] };
    const { rows, ...gate } = summary(
      run([
        asked(),
        asked({ top_score: -9 }),
        asked(nothing),
        asked({ ...nothing, top_score: -9 }),
      ]),
      -8.5,
    );
    expect(gate).toMatchObject({ weakThoughFound: 1, found: 2, sureOfNothing: 1, unanswerable: 2 });
    expect(rows.find((row) => row.name === "no answer")).toBeUndefined();
  });

  it("see an old version above the new one, also where the new one wasn't found", () => {
    const versions = (places, old_place) => asked({ kind: "two versions", places, old_place });
    const result = summary(
      run([versions([1], 2), versions([2], 1), versions([null], 3), versions([null], null)]),
      -8.5,
    );
    expect(result).toMatchObject({ oldAbove: 2, versions: 4 });
  });

  it("show what changed since an earlier run of the same models and language", () => {
    const result = (questions) => ({
      passages: 6,
      runs: [run(questions)],
      downloads: [["m", 1e6]],
    });
    const before = result([asked(), asked({ places: [8] })]);
    const text = report(result([asked(), asked()]), before);
    expect(text).toMatch(/^all +2 +100 \(\+50\) +100 +1\.00 \(\+0\.44\)$/m);
    expect(text).toContain("0.50 s a question, 300 MB of memory");
    expect(report(before)).not.toContain("(+");
  });
});
