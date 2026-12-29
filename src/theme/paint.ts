// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Measuring a tint as the browser paints it, for the contrast tests. `color-mix(in oklab, X p%, base)`
// is linear in OKLab; a mix into `transparent` is X at alpha p, which the browser then composites over
// what's behind it in gamma-encoded sRGB.

import { oklabLCH, oklchLuminance } from "./oklab";

type Lab = readonly [number, number, number];

export function labOf(value: string): Lab {
  let L: number, C: number, H: number;
  if (value.startsWith("#")) {
    ({ L, C, H } = oklabLCH(value));
  } else {
    const m = value.match(/oklch\(([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\)/);
    if (!m) throw new Error(`un-parseable colour: ${value}`);
    [L, C, H] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const h = (H * Math.PI) / 180;
  return [L, C * Math.cos(h), C * Math.sin(h)];
}

export const lumOfLab = ([L, a, b]: Lab): number =>
  oklchLuminance(L, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI);

// OKLab -> gamma-encoded sRGB (the inverse transform oklchLuminance uses), for alpha compositing.
export function srgbOf([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => Math.max(0, Math.min(1, x)));
  const enc = (x: number) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
  return [enc(lin[0]), enc(lin[1]), enc(lin[2])];
}

export function lumOfSrgb(rgb: readonly number[]): number {
  const dec = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * dec(rgb[0]) + 0.7152 * dec(rgb[1]) + 0.0722 * dec(rgb[2]);
}

/** Luminance of `fill` at `p` over `under`: mixed in OKLab when opaque, composited when not. */
export function fillLum(fill: Lab, p: number, under: Lab, opaque: boolean): number {
  const at = (i: number) => fill[i] * p + under[i] * (1 - p);
  if (opaque) return lumOfLab([at(0), at(1), at(2)]);
  const [f, u] = [srgbOf(fill), srgbOf(under)];
  return lumOfSrgb([0, 1, 2].map((i) => f[i] * p + u[i] * (1 - p)));
}
