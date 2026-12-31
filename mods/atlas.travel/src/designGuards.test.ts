// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design system's rules, held for this mod's own sources. Core's guards
// (src/theme/designGuards.test.ts) read PM's src/ tree and never see a mod's folder. The kit's controls
// are core's; what is held here is what the page draws by hand, and the house rule on the words.

import { expect, it } from "vitest";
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

it("`text-faint` is decorative, and nothing here is", () => {
  expect(filesWith(/text-faint/)).toEqual([]);
});

it("every colour is one of PM's tokens, so every theme and contrast level reaches it", () => {
  expect(filesWith(/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i)).toEqual([]);
});

it("every <label> names its control: Field has one, and Choice is one round its box", () => {
  expect(filesWith(/<label\s/).sort()).toEqual(["components/Choice.tsx", "components/Field.tsx"]);
  expect(filesWith(/<label id=\{`\$\{id\}-label`\} htmlFor=\{id\}/)).toEqual([
    "components/Field.tsx",
  ]);
});

it("nothing the page says has an en or em dash or an arrow in it", () => {
  const marks = /[\u2013\u2014\u2190-\u21ff]/;
  expect(filesWith(marks)).toEqual([]);
  expect(JSON.stringify(manifest)).not.toMatch(marks);
});
