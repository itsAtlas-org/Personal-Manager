// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design system's rules, held for this mod's own sources. Core's guards (src/theme/designGuards.test.ts)
// read PM's src/ tree and never see a mod's folder, so the ones that apply to what is drawn by hand here are
// held here, with the house rule on the words themselves.

import { describe, expect, it } from "vitest";
import manifest from "../manifest.json";

const RAW = import.meta.glob("./**/*.{ts,tsx,css,html}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Source path (relative to the mod's src/) and contents, tests excluded: a test may quote what is
 *  forbidden. */
const SOURCES = Object.entries(RAW)
  .map(([path, text]) => [path.replace(/^\.\//, ""), text] as const)
  .filter(([path]) => !/\.test\.tsx?$/.test(path));

const filesWith = (pattern: RegExp): string[] =>
  SOURCES.filter(([, text]) => pattern.test(text)).map(([path]) => path);

describe("the design system's rules", () => {
  it("`text-faint` is decorative, and nothing here is", () => {
    expect(filesWith(/text-faint/)).toEqual([]);
  });

  it("every colour is one of PM's tokens, but the areas' and the stages of sleep's (health/palette.ts says why)", () => {
    expect(filesWith(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i)).toEqual([
      "health/palette.ts",
    ]);
  });

  // `--border2` is too faint to be the only edge of a control (WCAG 1.4.11).
  it("nothing is edged in border-border2", () => {
    expect(filesWith(/(?<![\w-])border-border2\b/)).toEqual([]);
  });
});

it("nothing the mod says has an en or em dash or an arrow in it", () => {
  const marks = /[\u2013\u2014\u2190-\u21ff]/;
  expect(filesWith(marks)).toEqual([]);
  expect(JSON.stringify(manifest)).not.toMatch(marks);
});

it("nothing the mod says tells the person what is healthy", () => {
  const judges =
    /\b(?:healthy|unhealthy|too (?:low|high|little)|should|goal|normal range|better|worse)\b/i;
  // "Better days" are those whose mood the person logged as higher (#1729), no judgement of PM's.
  const own = (text: string) => text.replace(/better days/gi, "");
  const said = SOURCES.flatMap(([, text]) =>
    Array.from(text.matchAll(/say\w*\(\s*"([^"]*)"/g)).map((m) => own(m[1])),
  );
  expect(said.length).toBeGreaterThan(50);
  expect(said.filter((text) => judges.test(text))).toEqual([]);
  expect(own(JSON.stringify(manifest.contributions))).not.toMatch(judges);
});
