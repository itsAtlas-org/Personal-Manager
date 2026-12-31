// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// People Map says what somebody is to you in the words of PM's People tab. A mod can't import PM's own list
// (src/lib/relations.ts), so it has a copy, and this holds the two together.

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** `partner: say("Partner")` and so on, from where the list begins to where it ends. */
function wordsIn(file) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const from = source.indexOf("const SHOWN");
  const list = source.slice(from, source.indexOf("}", from));
  return Array.from(list.matchAll(/^\s+"?([a-z][a-z -]*)"?: say\("([^"]+)"\),$/gm)).map(
    ([, stored, shown]) => [stored, shown],
  );
}

it("People Map has every word the People tab offers, and says it the same", () => {
  const own = wordsIn("mods/atlas.people-map/src/people/words.ts");
  expect(own.length).toBeGreaterThan(20);
  expect(own).toEqual(wordsIn("src/lib/relations.ts"));
});
