// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map's colours, made from PM's theme. The drawing library reads `rgb()` and hex but not `oklch()`,
// which is how PM writes most of its colours, so every colour is read here, mixed in OKLab (where equal
// steps look equal) and written back as `rgb()`. The fuller street map's are in streetColors.ts.

/** A colour in OKLab: lightness 0 to 1, and two axes of hue. */
export interface Lab {
  L: number;
  a: number;
  b: number;
}

// The matrices of OKLab (Björn Ottosson, public domain), as PM's own src/kit/design/oklab.ts has them.
function fromLinear(r: number, g: number, b: number): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function toLinear({ L, a, b }: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** One sRGB channel, 0 to 255, as light; and light as a channel. */
const decode = (channel: number): number => {
  const n = channel / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
};
const encode = (light: number): number => {
  const n = clamp(light, 0, 1);
  return Math.round(255 * (n <= 0.0031308 ? 12.92 * n : 1.055 * n ** (1 / 2.4) - 0.055));
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/i;
const OKLCH = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+(-?[\d.]+)(?:deg)?(?:\s*\/\s*[\d.]+%?)?\s*\)$/i;

/** A colour as PM writes one (`#hex`, `rgb()`, `oklch()`), any transparency left out. Null for anything
 *  else. */
export function parseColor(text: string): Lab | null {
  const value = text.trim();
  const hex = HEX.exec(value)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    const [r, g, b] = [0, 2, 4].map((i) => decode(Number.parseInt(full.slice(i, i + 2), 16)));
    return fromLinear(r, g, b);
  }
  const rgb = RGB.exec(value);
  if (rgb) {
    const [r, g, b] = rgb.slice(1, 4).map((n) => decode(clamp(Number(n), 0, 255)));
    return fromLinear(r, g, b);
  }
  const lch = OKLCH.exec(value);
  if (lch) {
    const L = Number(lch[1]) / (lch[2] === "%" ? 100 : 1);
    const C = Number(lch[3]);
    const H = (Number(lch[4]) * Math.PI) / 180;
    if (![L, C, H].every(Number.isFinite)) return null;
    return { L: clamp(L, 0, 1), a: C * Math.cos(H), b: C * Math.sin(H) };
  }
  return null;
}

/** The colour `t` of the way from `from` to `to`. */
export const mix = (from: Lab, to: Lab, t: number): Lab => ({
  L: from.L + (to.L - from.L) * t,
  a: from.a + (to.a - from.a) * t,
  b: from.b + (to.b - from.b) * t,
});

/** The colour as `rgb(r, g, b)`. */
export function css(color: Lab): string {
  const [r, g, b] = toLinear(color).map(encode);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Every colour the map draws with. */
export interface Palette {
  sea: string;
  land: string;
  shore: string;
  green: string;
  sand: string;
  ice: string;
  town: string;
  building: string;
  street: string;
  road: string;
  mainRoad: string;
  roadEdge: string;
  path: string;
  rail: string;
  border: string;
  area: string;
  label: string;
  quietLabel: string;
  seaLabel: string;
  /** A pin at an address, one where somebody is now, and the edge that parts both from the map. */
  pin: string;
  now: string;
  pinEdge: string;
  /** Where the person was, from now and then to very often; and the ways they flew. */
  heat: readonly [low: string, middle: string, high: string];
  route: string;
  /** The places they saved, and their own. */
  saved: string;
  own: string;
}

/** What is drawn with when PM's theme lacks a colour: the page's own first paint (style.css). */
const FALLBACK: Record<string, string> = {
  "--bg": "oklch(0.165 0.016 46.3)",
  "--surface": "oklch(0.205 0.018 46.3)",
  "--border2": "oklch(0.315 0.016 46.3)",
  "--ink": "oklch(0.915 0.018 46.3)",
  "--ink2": "oklch(0.845 0.02 46.3)",
  "--ink4": "oklch(0.575 0.016 46.3)",
  "--accent-text": "oklch(0.683 0.113 46.3)",
  "--st-due": "oklch(0.7 0.13 29)",
  "--st-quick": "oklch(0.712 0.095 120.2)",
  "--st-look": "oklch(0.741 0.116 79.3)",
  "--st-part": "oklch(0.688 0.04 190)",
};

/** How bright a colour is as drawn (WCAG), and the contrast between two. */
const luminance = (color: Lab): number => {
  const [r, g, b] = toLinear(color).map((n) => decode(encode(n)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (one: Lab, other: Lab): number => {
  const [hi, lo] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
};

/** `color`, moved no further towards `toward` than it takes to reach `min` against all of `grounds`. */
export function standingOut(color: Lab, toward: Lab, grounds: readonly Lab[], min: number): Lab {
  for (let t = 0; t < 1; t += 0.02) {
    const next = mix(color, toward, t);
    if (grounds.every((ground) => contrast(next, ground) >= min)) return next;
  }
  return toward;
}

/** The parts of PM's theme the map's colours are made from. */
export function readTheme(vars: Readonly<Record<string, string>>) {
  const token = (name: string): Lab =>
    parseColor(vars[name] ?? "") ?? (parseColor(FALLBACK[name]) as Lab);
  const bg = token("--bg");
  const ink = token("--ink");
  // Light on dark, or dark on light.
  const dark = ink.L > bg.L;
  /** The far end of the scale: what a name or a line is pushed towards when a look's own falls short. */
  const far: Lab = { L: dark ? 1 : 0, a: 0, b: 0 };
  return { token, bg, ink, dark, far };
}

/** The warmth where the person was, the lines of their flights, and their places. The warmth goes from
 *  PM's red to its amber in the dark, where more is brighter, and the other way in the light, where more is
 *  deeper. Of PM's own it has the hue alone: those are made to be read as words, and as a wash they are brown or pale. Neither is the pins'
 *  colour, since pins may stand on them. */
export function travelColors(
  vars: Readonly<Record<string, string>>,
  land: Lab,
  grounds: readonly Lab[],
): Pick<Palette, "heat" | "route" | "saved" | "own"> {
  const { token, dark, far } = readTheme(vars);
  const hue = (color: Lab) => Math.atan2(color.b, color.a);
  const [red, amber] = [hue(token("--st-due")), hue(token("--st-look"))];
  const at = (L: number, C: number, h: number): Lab => ({
    L,
    a: C * Math.cos(h),
    b: C * Math.sin(h),
  });
  const between = (red + amber) / 2;
  const [low, middle, high] = dark
    ? [at(0.48, 0.13, red), at(0.66, 0.16, between), at(0.86, 0.14, amber)]
    : [at(0.82, 0.12, amber), at(0.7, 0.16, between), at(0.55, 0.2, red)];
  return {
    heat: [
      css(standingOut(low, far, [land], 1.25)),
      css(middle),
      css(standingOut(high, far, [land], 3)),
    ],
    route: css(
      standingOut(mix(token("--st-part"), token("--accent-text"), 0.25), far, grounds, 3.5),
    ),
    // From PM's red on towards violet: the hue that nothing else on the map has.
    saved: css(standingOut(at(dark ? 0.76 : 0.5, 0.18, red - 1.1), far, grounds, 3.5)),
    // And further on, past violet to blue.
    own: css(standingOut(at(dark ? 0.74 : 0.48, 0.16, red - 2.35), far, grounds, 3.5)),
  };
}

/** The map's colours in PM's theme. `vars` is what PM set on its own page (theme.get). */
export function palette(vars: Readonly<Record<string, string>>): Palette {
  const { token, bg, ink, dark, far } = readTheme(vars);
  const surface = token("--surface");
  const ink2 = token("--ink2");
  const ink4 = token("--ink4");
  const water = token("--st-part");
  const plant = token("--st-quick");
  const earth = token("--st-look");
  const accent = token("--accent-text");
  // The land is lighter than the page behind it in the dark, and as light as it in the light.
  const land = dark ? mix(surface, ink, 0.05) : bg;
  // What a look has beyond the usual tokens gives its map its own water and green: a sky's blue,
  // ruled paper's lines, a poster's colour blocks. A theme without them has none of these.
  const set = (name: string): Lab | null => parseColor(vars[name] ?? "");
  const differs = (name: string, from: string): Lab | null =>
    vars[name] !== vars[from] ? set(name) : null;
  const ruled = set("--ruled");
  const sky = differs("--sky1", "--bg");
  const blocks = differs("--block2", "--surface");
  const mainBlock = blocks ? set("--block1") : null;
  const plantBlock = blocks ? set("--block3") : null;
  let sea = dark ? { ...mix(bg, water, 0.4), L: Math.max(0, bg.L - 0.01) } : mix(bg, water, 0.28);
  if (ruled) sea = mix(sea, ruled, 0.6);
  else if (sky) sea = mix(sea, sky, 0.5);
  else if (blocks) sea = mix(sea, blocks, dark ? 0.3 : 0.45);
  // Water is told from land by its lightness, and never so strong that a name on it is lost.
  const down = { L: dark ? 0 : Math.max(0, land.L - 0.2), a: sea.a, b: sea.b };
  for (let i = 0; i < 40 && Math.abs(land.L - sea.L) < 0.06; i += 1) sea = mix(sea, down, 0.05);
  const names = [ink, ink2, mix(ink2, water, 0.2)];
  for (let i = 0; i < 40 && names.some((name) => contrast(name, sea) < 4.5); i += 1) {
    const eased = mix(sea, land, 0.1);
    if (Math.abs(land.L - eased.L) < 0.055) break;
    sea = eased;
  }
  const grounds = [land, sea];
  const [label, quietLabel, seaLabel] = names.map((name) => standingOut(name, far, grounds, 4.5));
  const border = standingOut(ink4, far, grounds, 3);
  const area = standingOut(accent, far, grounds, 3);
  const pinGrounds = [...grounds, bg];
  const pin = standingOut(accent, far, pinGrounds, 3);
  const now = standingOut(mix(plant, ink, dark ? 0.1 : 0.3), far, pinGrounds, 3);
  const toward = (color: Lab, t: number) => css(mix(land, color, t));
  return {
    sea: css(sea),
    land: css(land),
    shore: css(mix(sea, ink, dark ? 0.28 : 0.35)),
    green: toward(plantBlock ?? plant, plantBlock ? 0.3 : dark ? 0.16 : 0.2),
    sand: toward(earth, dark ? 0.1 : 0.14),
    ice: toward(water, 0.1),
    town: toward(ink, 0.035),
    building: toward(ink, dark ? 0.12 : 0.11),
    street: toward(ink, dark ? 0.2 : 0.16),
    road: toward(ink, dark ? 0.28 : 0.22),
    mainRoad: mainBlock
      ? css(standingOut(mix(land, mainBlock, 0.7), far, [land], 1.6))
      : toward(accent, dark ? 0.55 : 0.5),
    roadEdge: css(mix(land, dark ? bg : ink, dark ? 0.7 : 0.3)),
    path: toward(ink, 0.3),
    rail: toward(ink, 0.38),
    border: css(border),
    area: css(area),
    label: css(label),
    quietLabel: css(quietLabel),
    seaLabel: css(seaLabel),
    pin: css(pin),
    now: css(now),
    pinEdge: css(bg),
    ...travelColors(vars, land, grounds),
  };
}
