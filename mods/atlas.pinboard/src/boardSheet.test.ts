// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A card's header must be readable on every note colour in every look (4.5:1, WCAG 1.4.3). The
// grounds are worked out as style.css paints them: its color-mix percentages are read from the sheet,
// so a stronger wash there is measured here too.

// @ts-expect-error no @types/node (this repo has none); vitest stubs CSS imports, so read from disk
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { hexContrast, lchHex, oklabLCH } from "../../../src/kit/design/oklab";
import { SCHEMES } from "../../../src/kit/design/looks";
import { themeVars, type ThemeVars } from "../../../src/kit/design/tokens";
import { NOTE_COLORS } from "./lib/pinboard/palette";

type Look = keyof typeof SCHEMES;

const css: string = readFileSync(new URL("./style.css", import.meta.url), "utf8");

/** `color-mix(in oklab, a t%, b)` of two opaque colours. */
function mix(a: string, t: number, b: string): string {
  const lab = (hex: string) => {
    const { L, C, H } = oklabLCH(hex);
    const rad = (H * Math.PI) / 180;
    return [L, C * Math.cos(rad), C * Math.sin(rad)];
  };
  const [x, y] = [lab(a), lab(b)];
  const [L, p, q] = x.map((v, i) => v * t + y[i] * (1 - t));
  return lchHex([L, Math.hypot(p, q), ((Math.atan2(q, p) * 180) / Math.PI + 360) % 360]);
}

const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
  (m) => ({ selector: m[1].replace(/\s+/g, " ").trim(), body: m[2] }),
);

/** The share of the tint in the wash the rule with exactly this selector paints. */
function share(selector: string): number {
  const body = rules.find((r) => r.selector === selector)?.body ?? "";
  const hit = /var\(--pin-(?:tint|hue)\) (\d+)%/.exec(body);
  if (!hit) throw new Error(`no wash in ${selector}`);
  return Number(hit[1]) / 100;
}

/** The standard colours the sheet sets on the page, by name without `--pin-`, as the cascade has them. */
function standard(mode: "light" | "dark", blind: boolean, contrast: "aa" | "high") {
  const on = [
    ":root",
    contrast === "high" && ':root[data-contrast="high"]',
    blind && ":root[data-pin-cvd]",
    mode === "dark" && ':root[data-mode="dark"]',
    mode === "dark" && contrast === "high" && ':root[data-mode="dark"][data-contrast="high"]',
    mode === "dark" && blind && ':root[data-mode="dark"][data-pin-cvd]',
  ];
  const out: Record<string, string> = {};
  for (const selector of on) {
    for (const rule of rules.filter((r) => r.selector === selector)) {
      for (const [, name, L, C, H] of rule.body.matchAll(
        /--pin-([a-z0-9-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g,
      )) {
        out[name] = lchHex([Number(L), Number(C), Number(H)]);
      }
    }
  }
  return out;
}

const root = (look: Look) => `:root[data-system="${look}"]`;

/** The ground under a card's header: the sheet's rules for this look, kind and tint. */
function ground(
  look: Look,
  vars: ThemeVars,
  hues: Record<string, string>,
  note: boolean,
  tint?: string,
): string {
  const v = (name: string) => (vars as Record<string, string>)[`--${name}`];
  const own = look === "margin" && note ? "mn-" : "pp-";
  if (!tint) {
    if (look === "poster") return v("block4");
    return look === "strip" ? v("pp-panel") : v(`${own}bg`);
  }
  // A sticky note hands --st-due to the menu's set on the card itself, so the tint follows it.
  const colour = v(`${tint === "st-due" ? own : "pp-"}${tint}`);
  switch (look) {
    case "daybook":
      return mix(colour, share(`${root(look)} .pm-pin-card[data-tint]`), v("pp-bg"));
    case "front":
      return mix(colour, share(`${root(look)} .pm-pin-card[data-tint]`), v("pp-bg"));
    case "strip":
      return v("pp-panel");
    case "sky":
      return mix(hues[tint], share(`${root(look)} .pm-pin-card[data-tint]`), v("pp-bg"));
    case "plain":
      return v("pp-bg");
    case "poster":
      return colour;
    case "margin":
      return note
        ? mix(colour, share(`${root(look)} .pm-pin-card[data-kind="note"][data-tint]`), v("mn-bg"))
        : v("pp-bg");
  }
}

/** The token the sheet's rule gives the quiet words and the placeholder of a tinted header. */
function quiet(): string {
  const selector =
    ".pm-pin-card[data-tint] .pm-pin-head .text-ink4:not(:hover), " +
    ".pm-pin-card[data-tint] .pm-pin-head input::placeholder";
  const hit = /color: var\(--([a-z0-9-]+)\)/.exec(
    rules.find((r) => r.selector === selector)?.body ?? "",
  );
  if (!hit) throw new Error(`no colour in ${selector}`);
  return hit[1];
}

/** What the header writes in: the title, the actions, and the quiet words with the placeholder. */
function words(look: Look, tint?: string): string[] {
  if (look === "poster") return [tint ? "panel" : "block4-ink"];
  return ["ink", "accent-text", tint ? quiet() : "ink4"];
}

describe("a card's header can be read on every note colour in every look", () => {
  it("holds 4.5:1", () => {
    const failures: string[] = [];
    for (const look of Object.keys(SCHEMES) as Look[]) {
      for (const mode of ["light", "dark"] as const) {
        for (const accent of Object.keys(SCHEMES[look])) {
          for (const [blind, contrast] of [
            [false, "aa"],
            [true, "aa"],
            [false, "high"],
          ] as const) {
            const vars = themeVars(look, mode, accent, blind, contrast);
            const hues = standard(mode, blind, contrast);
            for (const note of [true, false]) {
              for (const tint of [undefined, ...NOTE_COLORS]) {
                const set = look === "margin" && note ? "mn-" : "pp-";
                const bg = ground(look, vars, hues, note, tint);
                for (const role of words(look, tint)) {
                  // The blocks are the page's own; a card hands over no set of them.
                  const prefix = role.startsWith("block") ? "" : set;
                  const fg = (vars as Record<string, string>)[`--${prefix}${role}`];
                  const ratio = hexContrast(fg, bg);
                  if (ratio < 4.5)
                    failures.push(
                      `${look} ${mode} ${tint ?? "plain"} ${note ? "note" : "card"} ${role} ${ratio.toFixed(2)}`,
                    );
                }
              }
            }
          }
        }
      }
    }
    expect([...new Set(failures)]).toEqual([]);
  });
});

describe("a card's words can be read in the standard colours", () => {
  it("holds 4.5:1, and no two notes come out the same", () => {
    const card = '[data-pin-cards="standard"][data-system] .pm-pin-card[data-kind][data-kind]';
    const failures: string[] = [];
    for (const mode of ["light", "dark"] as const) {
      const wash = share(`:root${mode === "dark" ? '[data-mode="dark"]' : ""}${card}[data-tint]`);
      for (const blind of [false, true]) {
        for (const contrast of ["aa", "high"] as const) {
          const own = standard(mode, blind, contrast);
          const grounds = NOTE_COLORS.map((t) => mix(own[t], wash, own["panel"]));
          expect(new Set([own["panel"], ...grounds]).size).toBe(NOTE_COLORS.length + 1);
          for (const [i, bg] of [own["panel"], ...grounds].entries()) {
            for (const role of ["ink", "ink2", "accent", i === 0 ? "ink4" : quiet()]) {
              const ratio = hexContrast(own[role], bg);
              if (ratio < 4.5)
                failures.push(
                  `${mode} ${blind} ${contrast} ${i && NOTE_COLORS[i - 1]} ${role} ${ratio.toFixed(2)}`,
                );
            }
          }
        }
      }
    }
    expect([...new Set(failures)]).toEqual([]);
  });
});

describe("a game piece's label can be read on its fill", () => {
  it("holds 4.5:1", () => {
    const game: string = readFileSync(
      new URL("./components/FolderGame.tsx", import.meta.url),
      "utf8",
    );
    const strengths = /const strength = spent \? (\d+) : (\d+);/.exec(game);
    if (!strengths) throw new Error("fillOf's strengths moved");
    const failures: string[] = [];
    for (const look of Object.keys(SCHEMES) as Look[]) {
      for (const mode of ["light", "dark"] as const) {
        for (const accent of Object.keys(SCHEMES[look])) {
          for (const blind of [false, true]) {
            const vars = themeVars(look, mode, accent, blind) as Record<string, string>;
            for (const tint of NOTE_COLORS) {
              for (const [share, role] of [
                [Number(strengths[2]), "ink"],
                [Number(strengths[1]), "ink2"],
              ] as const) {
                const fill = mix(vars[`--pp-${tint}`], share / 100, vars["--pp-panel"]);
                const ratio = hexContrast(vars[`--pp-${role}`], fill);
                if (ratio < 4.5)
                  failures.push(`${look} ${mode} ${tint} ${role} ${ratio.toFixed(2)}`);
              }
            }
          }
        }
      }
    }
    expect([...new Set(failures)]).toEqual([]);
  });
});

describe("the board's dots", () => {
  it("are where cards snap to in every look that draws them", () => {
    // A radial gradient draws its dot in the middle of a square; a card's corner is at the square's.
    const dotted = rules
      .filter((r) => /\.pm-pin-board$/.test(r.selector) && r.body.includes("radial-gradient"))
      .map((r) => /\[data-system="(\w+)"\]/.exec(r.selector)?.[1]);
    expect(dotted.sort()).toEqual(["daybook", "plain", "sky"]);
    const moved = rules.find(
      (r) =>
        /\.pm-pin-board$/.test(r.selector) &&
        r.body.includes(
          "background-position: calc(var(--pin-cell) / -2) calc(var(--pin-cell) / -2)",
        ),
    );
    for (const look of dotted) expect(moved?.selector).toContain(`[data-system="${look}"]`);
  });
});
