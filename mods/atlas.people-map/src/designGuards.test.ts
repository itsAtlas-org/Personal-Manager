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

  it("every colour is one of PM's tokens, but the labels' (people/palette.ts says why)", () => {
    expect(filesWith(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i)).toEqual([
      "people/palette.ts",
    ]);
  });

  it("every <label> names its control", () => {
    const [, view] = SOURCES.find(([path]) => path === "components/Switch.tsx") ?? [];
    expect(filesWith(/<label\s/)).toEqual(["components/Switch.tsx"]);
    expect(view?.match(/<label\s/g)).toHaveLength(view?.match(/htmlFor=/g)?.length ?? 0);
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
