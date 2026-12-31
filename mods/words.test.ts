// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
// @ts-expect-error no @types/node (this repo has none: the root vite.config.ts says the same)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { appLanguage, say, setWords } from "../src/kit/lib/plainWords";
import { speakPmsLanguage } from "./words";

const WORDS = { de: { Open: "Öffnen" }, hi: {}, "zh-Hans": {} };

afterEach(() => {
  setWords("en", {});
  document.documentElement.lang = "";
});

it("takes PM's language from the page's address", () => {
  speakPmsLanguage(WORDS, "?lang=de&entry=abc");
  expect(say("Open")).toBe("Öffnen");
  expect(document.documentElement.lang).toBe("de");
});

it("stays English when PM names no language, or one there is not", () => {
  for (const search of ["", "?entry=abc", "?lang=fr", "?lang=en"]) {
    speakPmsLanguage(WORDS, search);
    expect([search, appLanguage(), say("Open")]).toEqual([search, "en", "Open"]);
  }
});

it("has the words before anything of the mod's own is loaded", () => {
  // The folder as a string: `URL` is jsdom's here, and node:fs takes only its own.
  const here = (import.meta as unknown as { dirname: string }).dirname;
  const pages = (readdirSync(here) as string[])
    .filter((name) => existsSync(`${here}/${name}/src/locales/index.ts`))
    .map((name) => {
      const main = ["main.tsx", "main.ts"].find((f) => existsSync(`${here}/${name}/src/${f}`));
      return [name, readFileSync(`${here}/${name}/src/${main}`, "utf8") as string] as const;
    });
  expect(pages.length).toBeGreaterThanOrEqual(7);
  for (const [name, source] of pages) {
    const code = source.split("\n").filter((l) => /^import\b(?!.*\.css";)/.test(l));
    expect([name, code[0]]).toEqual([name, 'import "./locales";']);
  }
});
