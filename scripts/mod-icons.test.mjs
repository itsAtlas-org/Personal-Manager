// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every one of Atlas's own mods has a picture, in both places that show it. The pictures are in
// src/styles/shell.css, which Vitest gives a test under src/ as an empty string, so this reads the files.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const css = read("src/styles/shell.css");
const listed = [...read("src/lib/modIcons.ts").matchAll(/^ {2}"([\w.-]+)",$/gm)].map((m) => m[1]);
const mods = readdirSync(new URL("../mods", import.meta.url)).filter((dir) =>
  existsSync(new URL(`../mods/${dir}/manifest.json`, import.meta.url)),
);

describe("the pictures of Atlas's own mods", () => {
  it("lists exactly the mods in mods/", () => {
    expect(listed.toSorted()).toEqual(mods.toSorted());
  });

  it.each(mods)("%s has one for its row in the Mods tab", (id) => {
    expect(css).toContain(`[data-mod-icon="${id}"]`);
  });

  it.each(
    mods.filter((id) => JSON.parse(read(`mods/${id}/manifest.json`)).contributions?.["nav.tab"]),
  )("%s has one for its tab", (id) => {
    expect(css).toContain(`.pm-side [data-nav-id="mod:${id}"]`);
  });

  it("has one for the Meetings tab, which is PM's own", () => {
    expect(css).toContain('.pm-side [data-nav-id="meetings"]');
  });
});
