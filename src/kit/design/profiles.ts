// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The axes of PM's design and their data tables: the looks (System), their fonts and corners, and the
// status hues. The looks' colours are in looks.ts. Components never import these directly: they read
// the CSS custom properties that themeVars() (tokens.ts) computes from them.
// See design-system-docs/DESIGN_TOKENS.md.

import { SCHEMES, SCHEME_NAMES } from "./looks";
import type { LCH } from "./oklab";
import { say } from "../lib/plainWords";

/** A look: corners, type, background and motion together. "System" is its name in the code and in
 *  what is stored, from when there were three (see {@link LEGACY_SYSTEMS}). */
export type System = "daybook" | "front" | "strip" | "sky" | "plain" | "poster" | "margin";
export type Mode = "dark" | "light";
/** What the user *picked* for Mode. Resolves to a concrete {@link Mode} at runtime:
 *  `light`/`dark` are explicit; `system` follows the OS light/dark setting; `auto` follows
 *  sunrise/sunset at the user's location (see resolveMode.ts). Only the resolved Mode ever
 *  reaches tokens/components — this preference is what's persisted and shown in Settings. */
export type ModePref = Mode | "system" | "auto";
export type Depth = "min" | "standard" | "power";
/** Control density / touch-target size (Accessibility). `standard` meets WCAG 2.5.8 (24px) and is the
 *  default; `comfortable` reaches the 44px AAA (2.5.5) target for lower motor precision. See
 *  {@link DENSITIES} and the density vars in tokens.ts.
 *
 *  A third level, `compact`, held PM's original tighter sizing so the accessibility epic wouldn't
 *  change an existing install's look under it. It is gone: it was a below-baseline default nobody
 *  chose on purpose, so the migration is simply to drop it — `oneOf` coerces a stored `compact` to
 *  `standard` on the next read (see ThemeContext). */
export type Density = "standard" | "comfortable";
/** Contrast level (Accessibility). `aa` is the default and lifts the lowest text tier to WCAG 1.4.3
 *  AA (4.5:1); `high` reaches AAA (7:1) for body text and firms up `faint` + the borders. Applied
 *  by the RAMP table in tokens.ts. See {@link CONTRASTS}.
 *
 *  `legacy` (PM's original, softer ramp) is gone for the same reason `compact` is — see above. */
export type Contrast = "aa" | "high";
export type Role =
  | "bg"
  | "panel"
  | "surface"
  | "border"
  | "border2"
  | "rule"
  | "ink"
  | "ink2"
  | "ink3"
  | "ink4"
  /** DECORATIVE/DISABLED ONLY — separators, placeholder glyphs, `disabled:` control colour. It is
   *  the one role `aa` does not lift (see RAMP in tokens.ts), so it can render
   *  well under 4.5:1: the TEXT ramp is `ink`→`ink4`, and `designGuards.test.ts` keeps it that way. */
  | "faint";
export type StatusKey = "due" | "blocked" | "quick" | "look" | "part" | "track";

/** The order of the pickers. The first is the default. */
export const SYSTEMS: readonly System[] = [
  "daybook",
  "front",
  "strip",
  "sky",
  "plain",
  "poster",
  "margin",
];

/** Light and dark inside a sentence. */
export const MODE_WORDS = { light: say("light"), dark: say("dark") } as const;

/** What a look is called, and the one line that says what it's like. */
export const LOOK_NAMES: Record<System, { name: string; about: string }> = {
  daybook: { name: say("Daybook"), about: say("A desk diary. Soft corners and one highlighter.") },
  front: { name: say("Front Page"), about: say("A newspaper. What matters most is the headline.") },
  strip: { name: say("Strip Bay"), about: say("A control tower. Compact strips in a rack.") },
  sky: { name: say("Skylight"), about: say("Clear glass under an open sky.") },
  plain: { name: say("Plain"), about: say("Only type. The bigger it is, the more it needs you.") },
  poster: { name: say("Poster"), about: say("Colour blocks, with a shape for every status.") },
  margin: { name: say("Margin"), about: say("Lined paper, handwriting and a red pen.") },
};

/** The three looks PM had before, and the one each became: Editorial's serif headlines are Front
 *  Page's, Terminal's dense rows are Strip Bay's, and Slate was the default, so it is the new one. */
export const LEGACY_SYSTEMS: Readonly<Record<string, System>> = {
  editorial: "front",
  slate: "daybook",
  terminal: "strip",
};

/** The corners a person can choose over the look's own ("theme"). */
export type Corners = "theme" | "square" | "soft" | "round";
export const CORNERS: readonly Corners[] = ["theme", "square", "soft", "round"];
/** How far apart the dots on Daybook's page are. */
export type Dots = "small" | "medium" | "large" | "xlarge" | "huge";
export const DOT_SIZES: readonly Dots[] = ["small", "medium", "large", "xlarge", "huge"];
export const DEFAULT_DOTS: Dots = "medium";
export const DOT_GRID: Record<Dots, string> = {
  small: "14px",
  medium: "22px",
  large: "34px",
  xlarge: "48px",
  huge: "68px",
};
/** How big each of those dots is. */
export type DotWeight = "fine" | "medium" | "big" | "huge";
export const DOT_WEIGHTS: readonly DotWeight[] = ["fine", "medium", "big", "huge"];
export const DEFAULT_DOT_WEIGHT: DotWeight = "fine";
/** From the middle of a dot to its edge. */
export const DOT_RADIUS: Record<DotWeight, string> = {
  fine: "1px",
  medium: "1.75px",
  big: "2.75px",
  huge: "4px",
};
/** The font a person can choose over the look's own ("theme"). `atkinson` is the legible one. */
export type FontChoice = "theme" | "serif" | "mono" | "system" | "atkinson";
export const FONT_CHOICES: readonly FontChoice[] = ["theme", "serif", "mono", "system", "atkinson"];
/** How much moves. `calm` keeps what says something happened and drops the looks' own flourishes. */
export type Motion = "full" | "calm" | "off";
export const MOTIONS: readonly Motion[] = ["full", "calm", "off"];
export const MODES: readonly Mode[] = ["dark", "light"];
// The four Mode *preferences* offered in Settings (see {@link ModePref}). Order is the picker order.
export const MODE_PREFS: readonly ModePref[] = ["light", "dark", "system", "auto"];
export const DEPTHS: readonly Depth[] = ["min", "standard", "power"];
export const DENSITIES: readonly Density[] = ["standard", "comfortable"];
export const CONTRASTS: readonly Contrast[] = ["aa", "high"];

// Order is load-bearing: themeVars maps these positionally onto each ramp / status row.
export const ROLES: readonly Role[] = [
  "bg",
  "panel",
  "surface",
  "border",
  "border2",
  "rule",
  "ink",
  "ink2",
  "ink3",
  "ink4",
  "faint",
];
export const STATUS_KEYS: readonly StatusKey[] = [
  "due",
  "blocked",
  "quick",
  "look",
  "part",
  "track",
];

export interface Fonts {
  head: string;
  ui: string;
  /** Code, keys, paths and ids: always fixed-width. */
  mono: string;
  /** Times, dates and counts. */
  num: string;
}

const SANS = "system-ui,sans-serif";
const CODE = "'JetBrains Mono',monospace";

export const FONTS: Record<System, Fonts> = {
  daybook: {
    head: `'Familjen Grotesk',${SANS}`,
    ui: `'Figtree',${SANS}`,
    mono: CODE,
    num: `'Figtree',${SANS}`,
  },
  front: {
    head: "'Newsreader',Georgia,serif",
    ui: `'Libre Franklin',${SANS}`,
    mono: CODE,
    num: `'Libre Franklin',${SANS}`,
  },
  strip: {
    head: `'IBM Plex Sans Condensed',${SANS}`,
    ui: `'IBM Plex Sans Condensed',${SANS}`,
    mono: "'IBM Plex Mono',monospace",
    num: "'IBM Plex Mono',monospace",
  },
  sky: {
    head: `'Hanken Grotesk',${SANS}`,
    ui: `'Hanken Grotesk',${SANS}`,
    mono: CODE,
    num: `'Hanken Grotesk',${SANS}`,
  },
  plain: {
    head: `'Instrument Sans',${SANS}`,
    ui: `'Instrument Sans',${SANS}`,
    mono: CODE,
    num: `'Instrument Sans',${SANS}`,
  },
  poster: {
    head: `'Archivo',${SANS}`,
    ui: `'Archivo',${SANS}`,
    mono: CODE,
    num: `'Archivo',${SANS}`,
  },
  margin: {
    head: "'Kalam',cursive",
    ui: "'Kalam',cursive",
    mono: CODE,
    num: "'Kalam',cursive",
  },
};

/** The faces of the font choice, for headings and text alike. */
export const FONT_STACKS: Record<Exclude<FontChoice, "theme">, string> = {
  serif: "'Newsreader',Georgia,serif",
  mono: CODE,
  system: SANS,
  atkinson: '"Atkinson Hyperlegible", system-ui, sans-serif',
};

/** [corner, small corner, the corner of the page itself]. */
type Radii = readonly [string, string, string];
export const RADII: Record<System, Radii> = {
  daybook: ["16px", "10px", "28px"],
  front: ["0px", "0px", "0px"],
  strip: ["3px", "2px", "4px"],
  sky: ["24px", "14px", "28px"],
  plain: ["0px", "0px", "0px"],
  poster: ["6px", "6px", "8px"],
  margin: ["10px", "4px", "10px"],
};
export const CORNER_RADII: Record<Exclude<Corners, "theme">, Radii> = {
  square: ["0px", "0px", "0px"],
  soft: ["10px", "6px", "14px"],
  round: ["22px", "14px", "28px"],
};

/** Each look's colour schemes, by id. The axis is still `accent` in the code and in what is stored:
 *  it was one colour, and it is now a whole scheme. Index 0 is the look's default. */
export const ACCENTS = Object.fromEntries(
  SYSTEMS.map((s) => [s, Object.keys(SCHEMES[s])]),
) as unknown as Record<System, readonly string[]>;

/** The display name of a colour scheme, falling back to its id. */
export function accentName(accent: string): string {
  return SCHEME_NAMES[accent] ?? accent;
}

// The status colours, by STATUS_KEYS: the hue and chroma that say which status it is, and the lightness
// to start from. tokens.ts moves the lightness until each clears its contrast on every ground of the
// scheme it is drawn in, so these are recipes and not the colours themselves. They are the same in every
// look, so that red is always "due", and they are never the scheme's accent or its hot colour.
export const STATUS: Record<Mode, readonly LCH[]> = {
  light: [
    [0.52, 0.17, 29],
    [0.52, 0.15, 350],
    [0.5, 0.11, 140],
    [0.53, 0.11, 78],
    [0.51, 0.08, 215],
    [0.5, 0.015, 260],
  ],
  dark: [
    [0.73, 0.14, 29],
    [0.76, 0.11, 350],
    [0.8, 0.12, 140],
    [0.82, 0.12, 78],
    [0.8, 0.08, 215],
    [0.74, 0.015, 260],
  ],
};

// The colour-blind-safe status colours (after Okabe and Ito), used when that setting is on: vermilion
// against bluish green breaks the red and green pair, and amber is kept well away from vermilion. Same
// order, same treatment.
export const STATUS_CVD: Record<Mode, readonly LCH[]> = {
  light: [
    [0.52, 0.15, 42],
    [0.52, 0.12, 345],
    [0.5, 0.1, 165],
    [0.47, 0.09, 78],
    [0.51, 0.12, 250],
    [0.5, 0.015, 260],
  ],
  dark: [
    [0.74, 0.13, 45],
    [0.77, 0.1, 345],
    [0.76, 0.13, 165],
    [0.82, 0.13, 82],
    [0.73, 0.11, 248],
    [0.76, 0.015, 260],
  ],
};
