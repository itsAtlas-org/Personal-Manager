// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// sRGB hex -> OKLab (design-system-docs/DESIGN_TOKENS.md §5). The matrix
// constants are load-bearing colour maths — do not refactor or "simplify" them.

export interface OkLCH {
  L: number;
  C: number;
  H: number; // hue in degrees, 0..360
}

export function oklabLCH(hex: string): OkLCH {
  const h = hex.replace("#", "");
  const lin = (v: string): number => {
    const n = parseInt(v, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const r = lin(h.slice(0, 2)),
    g = lin(h.slice(2, 4)),
    b = lin(h.slice(4, 6));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  let H = (Math.atan2(B, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { L: +L.toFixed(3), C: +Math.hypot(A, B).toFixed(3), H: +H.toFixed(1) };
}

// rgba(...) from a hex + alpha — used for the --accent-soft tint. See DESIGN_TOKENS.md §6.
export function hexA(hex: string, a: number): string {
  const h = hex.replace("#", "");
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}

// WCAG relative luminance of an oklch(L C H) colour: the inverse of oklabLCH's forward transform
// (OKLab → linear-light sRGB, the standard OKLab matrices) followed by the 0.2126/0.7152/0.0722
// weighting. Lets the contrast-audit test measure the token ramps as the browser would render them.
// Load-bearing colour maths — do not "simplify" the constants.
export function oklchLuminance(L: number, C: number, Hdeg: number): number {
  const a = C * Math.cos((Hdeg * Math.PI) / 180);
  const b = C * Math.sin((Hdeg * Math.PI) / 180);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3,
    m = m_ ** 3,
    s = s_ ** 3;
  const R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  const cl = (x: number): number => Math.max(0, Math.min(1, x));
  return 0.2126 * cl(R) + 0.7152 * cl(G) + 0.0722 * cl(B);
}

/** WCAG 2.x contrast ratio between two relative luminances (order-independent, 1–21). */
export function contrastRatio(y1: number, y2: number): number {
  return (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
}

/** A colour as [L, C, H]: OKLCH, the hue in degrees. What the looks' tables are written in. */
export type LCH = readonly [number, number, number];

/** OKLCH to sRGB hex. A colour outside sRGB gives up chroma, never lightness or hue, until it fits, so
 *  the contrast a table was written for is the contrast it draws. */
export function lchHex([L, C0, H]: LCH): string {
  const rad = (H * Math.PI) / 180;
  let C = C0;
  let rgb = [0, 0, 0];
  for (let i = 0; i < 60; i += 1) {
    const a = C * Math.cos(rad);
    const b = C * Math.sin(rad);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (rgb.every((v) => v > -0.0005 && v < 1.0005)) break;
    C *= 0.96;
  }
  return `#${rgb
    .map((v) => {
      const x = Math.max(0, Math.min(1, v));
      const e = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
      return Math.round(e * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Every channel value there is, linear. A look's colours are found by trying thousands of them. */
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
});

/** WCAG relative luminance of a `#rrggbb`. */
export function hexLuminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => LINEAR[v]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast of two `#rrggbb` colours, 1 to 21. */
export function hexContrast(a: string, b: string): number {
  return contrastRatio(hexLuminance(a), hexLuminance(b));
}

/** `a` with `t` (0 to 1) of `b` in it, channel by channel as an sRGB overlay is painted. */
export function mixHex(a: string, b: string, t: number): string {
  const [x, y] = [channels(a), channels(b)];
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i] - v) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** `c`, moved in lightness only as far as it has to be to reach `min` contrast on every one of `on`. */
export function legible(c: LCH, on: readonly string[], min: number): string {
  const [L0, C, H] = c;
  const step = hexLuminance(on[0]) > 0.18 ? -0.006 : 0.006;
  for (let L = L0; L > 0 && L < 1; L += step) {
    const hex = lchHex([L, C, H]);
    if (on.every((bg) => hexContrast(hex, bg) >= min)) return hex;
  }
  return step < 0 ? "#000000" : "#ffffff";
}
