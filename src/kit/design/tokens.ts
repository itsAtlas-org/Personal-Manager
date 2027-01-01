// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// themeVars(): a look, a mode and a colour scheme in, every CSS custom property out, plus the DOM glue
// that applies them to a root element. This is the single source of visual truth: a component reads
// only the resulting var(--…), never a table.
//
// Four sets of the same names come out of it: the page's own (`--bg`, `--ink`, …), the card's (`--pp-…`),
// the menu's (`--mn-…`, the card's except in Poster) and the hot card's (`--hc-…`). `.pm-paper`, `.pm-menu`
// and `.pm-hot` (looks.css) hand their set to the page's names for everything inside them, so `text-ink3`
// or `border-border` is right on a menu in cream card and on the yellow card of the project that needs
// you, and no component has to know which one it is on.

import { hexA, hexContrast, legible, lchHex, mixHex, type LCH } from "./oklab";
import { SCHEMES } from "./looks";
import {
  ACCENTS,
  CORNER_RADII,
  FONTS,
  FONT_STACKS,
  RADII,
  STATUS,
  STATUS_KEYS,
  STATUS_CVD,
  type System,
  type Mode,
  type Depth,
  type Density,
  type Contrast,
  type Corners,
  DOT_GRID,
  DOT_RADIUS,
  type Dots,
  type DotWeight,
  type FontChoice,
  type Motion,
  type Role,
} from "./profiles";

/** Skylight's glass: how much of a pane is its own colour, and what a menu's may have behind it. The
 *  inks are worked out against these, so src/kit/looks.css must paint the same shares
 *  (scripts/design-tokens.test.mjs holds them together). */
export const GLASS = {
  /** A pane on the page. */
  pane: 0.58,
  /** A menu, over whatever it opens on. */
  float: 0.8,
  /** The hot colour in the pane of the project that needs you (src/styles/focus.css). */
  hot: 0.14,
  /** The white in a pane's lit corner. */
  sheen: { light: 0.35, dark: 0.09 },
  /** White behind a menu in a dark look, after the backdrop's `brightness(0.6)`. */
  brightest: "#999999",
  /** A solid dark block behind a menu in a light look, blurred into what is round it. */
  darkest: "#5a6274",
} as const;

export type ThemeVars = Record<`--${string}`, string>;

/** What a person changes over the look itself, and the accessibility settings. `fontScale: 1`,
 *  `corners`/`font` "theme" and `motion` "full" are "leave it alone"; `density` and `contrast` have no
 *  such neutral: their defaults are the compliant baseline (`standard` / `aa`). */
export interface A11yTheme {
  /** Whole-UI text scale (1 = 100%). Multiplies the root font-size, so all rem sizing scales. */
  fontScale: number;
  /** "off" forces motion off regardless of the OS `prefers-reduced-motion` setting. */
  motion: Motion;
  /** A click leaves a mark (`lib/pointerFeedback`), while `motion` is "full". */
  ripples: boolean;
  /** The soft light that follows the pointer (`lib/pointerFeedback`), while `motion` is "full". */
  glow: boolean;
  /** Skylight's menus show what is behind them, blurred. Left out, they do. */
  clearGlass?: boolean;
  font: FontChoice;
  corners: Corners;
  /** The dots on Daybook's page. Other looks have none and ignore it. */
  dots: Dots;
  dotWeight: DotWeight;
  /** Control density / touch-target size (WCAG 2.5.8 / 2.5.5). */
  density: Density;
  /** Use the colour-blind-safe (Okabe–Ito) categorical + status palettes. */
  colorblind: boolean;
  /** Contrast level of the text, the edges and the status colours (WCAG 1.4.3). */
  contrast: Contrast;
}

// The neutral ramp: each role is the ground with some of the ink in it, `ink` the least diluted. `t` is
// how much of the ground is let in, and `min` the contrast it has to keep on every ground it can sit on:
// where the scheme can't give both, `min` wins and less ground is let in. `high` asks for AAA (7:1) of
// everything read as text, and for edges and `faint` that can be seen (WCAG 1.4.11).
//
// `faint` has almost no floor at `aa`, and that is WHY it is decorative only: at 4.5:1 it would land on
// top of ink4 and the ramp would lose a tier. No text a person must read may wear it:
// `designGuards.test.ts` holds the line with a named allow-list.
type Step = { t: number; min: number };
const RAMP: Record<Contrast, Record<Exclude<Role, "bg" | "panel" | "surface" | "ink">, Step>> = {
  aa: {
    ink2: { t: 0.16, min: 7 },
    ink3: { t: 0.3, min: 5.4 },
    ink4: { t: 0.42, min: 4.7 },
    faint: { t: 0.62, min: 1.6 },
    border: { t: 0.85, min: 1 },
    border2: { t: 0.76, min: 1 },
    rule: { t: 0.89, min: 1 },
  },
  high: {
    ink2: { t: 0.06, min: 9 },
    ink3: { t: 0.18, min: 7.1 },
    ink4: { t: 0.3, min: 5.6 },
    faint: { t: 0.5, min: 4.6 },
    border: { t: 0.6, min: 3.1 },
    border2: { t: 0.54, min: 3.4 },
    rule: { t: 0.8, min: 1 },
  },
};

/** `ink` with `t` of `ground` in it, or as much of it as leaves `min` contrast on all of `on`. */
function soften(ink: string, ground: string, on: readonly string[], { t, min }: Step): string {
  for (let k = t; k > 0; k -= 0.01) {
    const hex = mixHex(ink, ground, k);
    if (on.every((bg) => hexContrast(hex, bg) >= min)) return hex;
  }
  return ink;
}

/** The ramp for words in `ink` on these grounds, as [role, colour] pairs. */
function ramp(
  ink: string,
  bg: string,
  panel: string,
  surface: string,
  also: readonly string[],
  contrast: Contrast,
): [Role, string][] {
  const on = [bg, panel, surface, ...also];
  const steps = Object.entries(RAMP[contrast]) as [Role, Step][];
  return [
    ["bg", bg],
    ["panel", panel],
    ["surface", surface],
    ["ink", ink],
    ...steps.map(([role, step]): [Role, string] => [role, soften(ink, bg, on, step)]),
  ];
}

/** Whichever of near-black and white reads better on `bg`. */
const wordsOn = (bg: string, dark: string): string =>
  hexContrast(dark, bg) >= hexContrast("#ffffff", bg) ? dark : "#ffffff";

// Density → control-sizing custom properties, read by the ui/ primitives (never a blunt global
// `button{}` rule, which would swell calendar chips etc.). The visible switch track is separated from
// its tap target so `--tap-min` can floor a ≥24px HIT area independently of the drawn size (WCAG
// 2.5.8 is satisfied by the actionable region, padding included). `standard` draws a 24px track;
// `comfortable` reaches the 44px AAA target. `--tap-min` also floors Button / Select /
// SegmentedControl. Components fall back to the `standard` values via var()'s second arg, so the very
// first paint (before applyTheme runs) is already compliant.
export const DENSITY_VARS: Record<Density, Record<`--${string}`, string>> = {
  standard: {
    "--tap-min": "24px",
    "--tg-track-h": "24px",
    "--tg-track-w": "44px",
    "--tg-knob": "20px",
    "--tg-on": "20px",
  },
  comfortable: {
    "--tap-min": "44px",
    "--tg-track-h": "28px",
    "--tg-track-w": "52px",
    "--tg-knob": "24px",
    "--tg-on": "24px",
  },
};

/** The scheme `accent` names in this look, or the look's own default. */
const rowOf = (system: System, mode: Mode, accent: string) =>
  (SCHEMES[system][accent] ?? SCHEMES[system][ACCENTS[system][0]])[mode];

/** The accent of a colour scheme as it is drawn: for a swatch, and for keeping it to itself. */
export function accentHex(system: System, mode: Mode, accent: string): string {
  const row = rowOf(system, mode, accent);
  return legible(row.accent, [lchHex(row.ground), lchHex(row.side)], 4.7);
}

/** The three colours a scheme is shown by in a picker: its ground, its accent and its hot colour. */
export function schemeSwatch(system: System, mode: Mode, accent: string): [string, string, string] {
  const row = rowOf(system, mode, accent);
  return [lchHex(row.ground), accentHex(system, mode, accent), lchHex(row.hot)];
}

export function themeVars(
  system: System,
  mode: Mode,
  accent: string,
  colorblind = false,
  contrast: Contrast = "aa",
): Readonly<ThemeVars> {
  // Worked out once for each choice: finding readable colours takes thousands of tries, and the look picker
  // asks for all seven looks each time it is drawn.
  const key = `${system} ${mode} ${accent} ${colorblind} ${contrast}`;
  let vars = workedOut.get(key);
  if (!vars) {
    vars = Object.freeze(workOut(system, mode, accent, colorblind, contrast));
    workedOut.set(key, vars);
  }
  return vars;
}

const workedOut = new Map<string, Readonly<ThemeVars>>();

function workOut(
  system: System,
  mode: Mode,
  accent: string,
  colorblind: boolean,
  contrast: Contrast,
): ThemeVars {
  const row = rowOf(system, mode, accent);
  const v: ThemeVars = {};
  const put = (prefix: string, pairs: readonly (readonly [string, string])[]) => {
    for (const [name, value] of pairs) v[`--${prefix}${name}`] = value;
  };

  const bg = lchHex(row.ground);
  const panel = lchHex(row.side);
  const card = lchHex(row.card);
  const sky = row.sky?.map((c) => lchHex(c)) ?? [];
  const ink = legible(row.ink, [bg, panel, ...sky], 9);
  const cardInk = row.cardInk ? lchHex(row.cardInk) : legible(row.ink, [card], 9);
  // A raised surface on the page. The look's own card where the page's ink can be read on it and it can
  // be told from the ground; otherwise a step off the ground in the tone of the side, so it stays paper. (The
  // ground with ink in it went grey wherever the ink is a blue on a warm page.)
  const stepped = lchHex([
    mode === "light"
      ? Math.min(row.side[0] - 0.015, row.ground[0] - 0.045)
      : Math.max(row.side[0], row.ground[0]) + 0.04,
    row.side[1] * 1.1,
    row.side[2],
  ]);
  const surface =
    !row.cardInk && hexContrast(ink, card) >= 9 && hexContrast(card, bg) >= 1.04 ? card : stepped;
  const status = (colorblind ? STATUS_CVD : STATUS)[mode];
  const textMin = contrast === "high" ? 7 : 4.9;
  const accents = (on: readonly string[], dark: string) => {
    const fill = legible(row.accent, on, contrast === "high" ? 7 : 4.7);
    return [
      ["accent", fill],
      ["accent-text", onItsTint(row.accent, on, textMin)],
      ["accent-ink", wordsOn(fill, dark)],
      ["accent-soft", hexA(fill, mode === "light" ? 0.12 : 0.16)],
    ] as const;
  };

  const page = [bg, panel, surface, ...sky];
  put("", ramp(ink, bg, panel, surface, sky, contrast));
  put("", alertOn(mode));
  put("", statusesOn(page, status, mode, textMin));
  put("", accents(page, mode === "dark" ? bg : "#14131a"));

  // Skylight's cards are panes the sky shows through, with a sheen of white across a corner.
  const panes = sky.flatMap((c) => {
    const pane = mixHex(c, card, GLASS.pane);
    const tinted = mixHex(pane, lchHex(row.hot), GLASS.hot);
    return [pane, tinted].flatMap((p) => [p, mixHex(p, "#ffffff", GLASS.sheen[mode])]);
  });
  // Its menus lie over the page itself: at worst a white block in a dark look, which `--glass-behind` dims
  // first, or a dark one in a light look.
  const floats = sky.length
    ? [mixHex(mode === "dark" ? GLASS.brightest : GLASS.darkest, card, GLASS.float)]
    : [];
  const set = (prefix: string, ground: string, words: string, on: Mode, also: string[]) => {
    const soft = mixHex(ground, words, 0.06);
    const grounds = [ground, soft, ...also];
    put(prefix, ramp(words, ground, ground, soft, also, contrast));
    put(prefix, statusesOn(grounds, status, on, textMin));
    put(prefix, accents(grounds, "#14131a"));
    put(prefix, alertOn(on));
    v[`--${prefix}scheme`] = on;
  };
  // Margin's card is a sticky note: right for a menu, a great deal of yellow for a dialog, which is
  // another sheet of the paper instead.
  const cardMode: Mode = row.cardInk ? "light" : mode;
  if (row.ruled) set("pp-", bg, ink, mode, []);
  else set("pp-", card, cardInk, cardMode, panes);

  // Poster's menus are its main colour block, with the words doing the accent's work.
  if (row.blocks) {
    const [, C, H] = row.blocks[1];
    let L = row.blocks[1][0];
    const words = wordsOn(lchHex([L, C, H]), "#14131a");
    // Deep enough (or pale enough) to hold a red and a green as well as its words.
    while (L > 0.02 && L < 0.98 && hexContrast(words, lchHex([L, C, H])) < 9)
      L += words === "#ffffff" ? -0.01 : 0.01;
    const main = lchHex([L, C, H]);
    set("mn-", main, words, words === "#ffffff" ? "dark" : "light", []);
    put("mn-", [
      ["accent", words],
      ["accent-text", words],
      ["accent-ink", main],
      ["accent-soft", hexA(words, 0.18)],
    ]);
  } else set("mn-", card, cardInk, cardMode, [...panes, ...floats]);

  const hot = lchHex(row.hot);
  const hotInk = wordsOn(hot, mode === "dark" ? "#14131a" : lchHex([0.2, 0.03, row.ink[2]]));
  // Away from the words, not towards them: a strong colour has no contrast to give away.
  const hotSoft = mixHex(hot, hotInk === "#ffffff" ? "#14131a" : "#ffffff", 0.14);
  put("hc-", ramp(hotInk, hot, hot, hotSoft, [], contrast));
  put("hc-", alertOn(hotInk === "#ffffff" ? "dark" : "light"));
  put("", [
    ["hot", hot],
    ["hot-ink", hotInk],
    ["hot-text", legible(row.hot, page, textMin)],
    ["hot-soft", hexA(hot, mode === "light" ? 0.22 : 0.18)],
  ]);

  // Every look sets all of these, its own or nothing at all, so none is left over from the look before.
  put("", [
    ["ruled", row.ruled ? lchHex(row.ruled) : "transparent"],
    ["margin-line", row.margin ? lchHex(row.margin) : "transparent"],
    ["hole", row.hole ? lchHex(row.hole) : "transparent"],
    ...[0, 1, 2].map((i) => [`sky${i}`, sky[i] ?? bg] as const),
    ...[0, 1, 2, 3, 4].flatMap((i) => {
      const block = row.blocks ? lchHex(row.blocks[i]) : surface;
      return [
        [`block${i}`, block],
        [`block${i}-ink`, row.blocks ? wordsOn(block, "#14131a") : ink],
      ] as const;
    }),
  ]);

  const fonts = FONTS[system];
  put("", [
    ["head", fonts.head],
    ["ui", fonts.ui],
    ["mono", fonts.mono],
    ["num", fonts.num],
    ["radius", RADII[system][0]],
    ["radius-sm", RADII[system][1]],
    ["radius-page", RADII[system][2]],
  ]);
  return v;
}

/** A text colour that can also be read on a tint of itself (a callout, a badge: `tone.ts`), on any of
 *  `on`. The tint follows the colour, so it is worked out twice. */
function onItsTint(own: LCH, on: readonly string[], min: number): string {
  let hex = legible(own, on, min);
  for (let i = 0; i < 2; i++) {
    hex = legible(own, [...on, ...on.map((ground) => mixHex(ground, hex, 0.22))], min);
  }
  return hex;
}

/** A warning's own box: red in every look, accent and palette, and only light or dark with the ground it
 *  is on. A status colour can't do this: bent until it reads on a look's ground, a red ends up nearly
 *  white or nearly black, and a tint of that is no red at all. */
const ALERT: Record<Mode, readonly [ground: LCH, edge: LCH, words: LCH]> = {
  light: [
    [0.915, 0.055, 22],
    [0.56, 0.215, 27],
    [0.34, 0.125, 27],
  ],
  dark: [
    [0.29, 0.1, 25],
    [0.66, 0.21, 27],
    [0.95, 0.025, 25],
  ],
};

function alertOn(on: Mode): (readonly [string, string])[] {
  const [ground, edge, words] = ALERT[on];
  return [
    ["alert", lchHex(ground)],
    ["alert-edge", lchHex(edge)],
    ["alert-ink", lchHex(words)],
  ];
}

/** The status colours on a card: a pale card in a dark look needs the light row's darker ones. */
function statusesOn(
  on: readonly string[],
  own: readonly LCH[],
  mode: Mode,
  min: number,
): (readonly [string, string])[] {
  const light = mode === "light";
  return STATUS_KEYS.map((k, i) => {
    const [L, C, H] = own[i];
    return [`st-${k}`, onItsTint([light ? Math.min(L, 0.52) : L, C, H], on, min)] as const;
  });
}

/** Skylight's menus without the blur, which is the one dear thing in its glass: the same shapes, solid. */
const SOLID_GLASS = { "--glass-behind": "none", "--glass-float": "var(--mn-bg)" } as const;

// Apply the computed properties to a root element and stamp the data-* hooks the looks' stylesheet
// (looks.css) keys on. Call with document.documentElement so var(--…) resolves app-wide, including
// portals/overlays mounted outside the React root.
export function applyTheme(
  el: HTMLElement,
  system: System,
  mode: Mode,
  accent: string,
  depth: Depth,
  a11y?: A11yTheme,
): void {
  const vars = themeVars(system, mode, accent, a11y?.colorblind ?? false, a11y?.contrast ?? "aa");
  for (const key of Object.keys(vars) as Array<keyof ThemeVars>) {
    el.style.setProperty(key, vars[key]);
  }
  el.dataset.system = system;
  el.dataset.mode = mode;
  el.dataset.depth = depth;
  el.style.colorScheme = mode; // native controls + scrollbars follow light/dark

  // What the person chose over the look, AFTER the token loop so it wins over what themeVars just
  // wrote. Re-derived on every call, so going back to "theme" restores the look's own.
  if (a11y) {
    el.style.setProperty("--font-scale", String(a11y.fontScale));
    if (a11y.font !== "theme") {
      const face = FONT_STACKS[a11y.font];
      for (const name of ["--ui", "--head", "--num"]) el.style.setProperty(name, face);
    }
    if (a11y.corners !== "theme") {
      const [radius, small, page] = CORNER_RADII[a11y.corners];
      el.style.setProperty("--radius", radius);
      el.style.setProperty("--radius-sm", small);
      el.style.setProperty("--radius-page", page);
    }
    el.style.setProperty("--dot-grid", DOT_GRID[a11y.dots]);
    el.style.setProperty("--dot-radius", DOT_RADIUS[a11y.dotWeight]);
    // The looks draw back the edges they leave out (looks.css).
    el.dataset.contrast = a11y.contrast;
    el.dataset.corners = a11y.corners;
    el.dataset.font = a11y.font;
    el.dataset.motion = a11y.motion;
    // Variables, not stamps: a mod's page is given every one of PM's variables, so these reach it too.
    el.style.setProperty("--pm-ripples", a11y.ripples ? "on" : "off");
    el.style.setProperty("--pm-light", a11y.glow ? "on" : "off");
    // Over the stylesheet's own (looks.css), and as variables for the same reason.
    for (const [name, solid] of Object.entries(SOLID_GLASS)) {
      if (a11y.clearGlass === false && system === "sky") el.style.setProperty(name, solid);
      else el.style.removeProperty(name);
    }
    if (a11y.motion === "off") el.dataset.reducedMotion = "on";
    else delete el.dataset.reducedMotion;
    el.dataset.density = a11y.density;
    const dv = DENSITY_VARS[a11y.density];
    for (const key of Object.keys(dv) as Array<keyof typeof dv>) {
      el.style.setProperty(key, dv[key]);
    }
  }
}
