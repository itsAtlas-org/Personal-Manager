// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The design system's rules, held for World Map's own sources. Core's guards
// (src/theme/designGuards.test.ts) read PM's src/ tree and never see a mod's folder, so the ones that
// apply to what this page draws by hand are here: its panels and its one label. The kit's controls are
// core's. The house rules on the words themselves are held here too. The style sheet isn't read: this
// runner hands every sheet over empty.

import { describe, expect, it } from "vitest";
import manifest from "../manifest.json";

const RAW = import.meta.glob("./**/*.{ts,tsx,html}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Source path (relative to the mod's src/) and contents, tests and their stand-ins excluded: a test may
 *  quote what is forbidden. */
const SOURCES = Object.entries(RAW)
  .map(([path, text]) => [path.replace(/^\.\//, ""), text] as const)
  .filter(([path]) => !/\.test\.tsx?$|^testing/.test(path));

const filesWith = (pattern: RegExp): string[] =>
  SOURCES.filter(([, text]) => pattern.test(text)).map(([path]) => path);

const HEX_COLOR = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b(?!-)/i;

describe("the design system's rules", () => {
  it("`text-faint` is decorative, and World Map has nothing that is", () => {
    expect(filesWith(/text-faint/)).toEqual([]);
  });

  it("every colour is one of PM's tokens, so every theme and contrast level reaches it", () => {
    // An issue's number ("#1269") is no colour: only what isn't a comment line counts.
    const coloured = SOURCES.filter(([, text]) =>
      text.split("\n").some((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line) && HEX_COLOR.test(line)),
    );
    // A street map is read by its colours (streetColors.ts says why); colors.test.ts holds its names, lines
    // and pins to every theme and contrast level.
    expect(coloured.map(([path]) => path)).toEqual(["map/streetColors.ts"]);
    // The first paint's own values (style.css), which the map falls back on until PM's arrive.
    expect(filesWith(/oklch\(0/)).toEqual(["map/colors.ts"]);
  });

  it("no button is drawn by hand: every one is the kit's", () => {
    expect(filesWith(/<(?:button|a|select|textarea)[\s>]/)).toEqual([]);
    // The kit has none for files. This one is out of sight, behind the kit's button.
    const inputs = SOURCES.flatMap(([, text]) => text.split(/<input(?=\s)/).slice(1));
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatch(/^[^>]*type="file"[^>]*className="hidden"/);
  });

  it("the one <label> names its switch", () => {
    const labels = SOURCES.flatMap(([, text]) => text.split(/<label(?=\s)/).slice(1));
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatch(/^ id=\{`\$\{switchId\}-label`\} htmlFor=\{switchId\}>/);
  });

  it("nothing is written into the page as markup, and no style is", () => {
    expect(filesWith(/dangerouslySetInnerHTML|innerHTML|<style/)).toEqual([]);
  });

  it("only one file runs the drawing library, so everything else is tested without it", () => {
    expect(filesWith(/^import (?!type )[^;]*from "maplibre-gl"/m)).toEqual(["map/mapLibre.ts"]);
  });
});

describe("the words", () => {
  /** What a person reads: the text between tags and in plain strings of the page, and the manifest. */
  const page = SOURCES.filter(([path]) =>
    /^(?:components|frame)\/|^lib\/(?:notice|people|saved)/.test(path),
  )
    .map(([, text]) => text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "").replace(/^import .*$/gm, ""))
    .join("\n");
  const strings = [/"([^"\n]*[a-z] [^"\n]*)"/g, /`([^`\n]*[a-z] [^`\n]*)`/g, />\s*([^<>{}]+?)\s*</g]
    .flatMap((written) => [...page.matchAll(written)].map((m) => m[1]))
    .filter((text) => !/\b(?:flex|rounded|text-|border)\b/.test(text));
  const help = JSON.stringify(manifest);

  it("have been found", () => {
    expect(strings).toContain("Choose a map");
    expect(strings).toContain("Part of the map didn't load.");
    expect(strings).toContain("Pinned to the building.");
    expect(strings).toContain("Get the list for {country}");
    expect(strings.length).toBeGreaterThan(20);
  });

  it("have no jargon in them", () => {
    const jargon = /\b(?:tiles?|vectors?|geocod\w*|zoom|cache|render\w*|layers?|API)\b/i;
    expect(strings.filter((text) => jargon.test(text))).toEqual([]);
    // `map.tiles` and `map.layers` are permissions' names, and OpenMapTiles is one.
    expect(help.replace(/map\.(?:tiles|layers)|"cache"/g, "")).not.toMatch(jargon);
  });

  it("have no en or em dash or arrow in them", () => {
    const marks = /[\u2013\u2014\u2190-\u21ff]/;
    expect(filesWith(marks)).toEqual([]);
    expect(help).not.toMatch(marks);
  });
});
