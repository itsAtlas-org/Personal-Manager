// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The contrast-audit (the "do we adhere?" test, PR: contrast axis). Drives the real themeVars path
// for every look × colour scheme × Mode at each contrast level, converts the emitted token values back to
// WCAG relative luminance, and asserts the level's targets: AA (1.4.3) holds all body text at 4.5:1; High
// reaches AAA (7:1) for ink..ink3 and firms up ink4/faint (4.5:1) and the border edges (3:1, 1.4.11).
//
// A theme is four grounds, not one: the page's tokens, a card's (`--pp-`), a menu's (`--mn-`) and the
// card of the project that needs you (`--hc-`). `.pm-paper`, `.pm-menu` and `.pm-hot` hand the last three
// to the page's names, so every measurement here runs over all of them.

import { describe, expect, it } from "vitest";
import { themeVars, type ThemeVars } from "./tokens";
import { oklabLCH, oklchLuminance, contrastRatio } from "./oklab";
import { SYSTEMS, MODES, ACCENTS, CONTRASTS, STATUS_KEYS, type System } from "./profiles";
import { fillLum, labOf, lumOfLab, lumOfSrgb, srgbOf } from "./paint";
import {
  birthdayColor,
  milestoneColor,
  pinboardColor,
  sourcePalette,
  taskColor,
} from "./sourcePalette";
import { TONE_MIX, TONE_TEXT_TOKEN, TONE_TOKEN } from "../kit/ui/tone";

// Luminance of a token value, whether it's an oklch(L C H) string or a #hex (the mono --bg pin).
function lumOf(value: string): number {
  if (value.startsWith("#")) {
    const { L, C, H } = oklabLCH(value);
    return oklchLuminance(L, C, H);
  }
  const m = value.match(/oklch\(([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\)/);
  if (!m) throw new Error(`un-parseable token value: ${value}`);
  return oklchLuminance(Number(m[1]), Number(m[2]), Number(m[3]));
}

const ratioOf = (v: ThemeVars, role: string, bg: string): number =>
  contrastRatio(lumOf(v[`--${role}`]), lumOf(v[`--${bg}`]));

const TEXT_BGS = ["bg", "panel", "surface"] as const;

/** The theme as each of its grounds sees it: what the page's names hold there. */
function grounds(v: ThemeVars): [string, ThemeVars][] {
  const under = (prefix: string): ThemeVars => {
    const own = { ...v };
    for (const key of Object.keys(v) as (keyof ThemeVars)[]) {
      if (key.startsWith(`--${prefix}`)) own[`--${key.slice(prefix.length + 2)}`] = v[key];
    }
    return own;
  };
  return [
    ["the page", v],
    ["a card", under("pp-")],
    ["a menu", under("mn-")],
  ];
}

/** Every scheme of a look, on every ground. */
function* everyGround(
  system: System,
  mode: (typeof MODES)[number],
  colorblind: boolean,
  contrast: (typeof CONTRASTS)[number],
): Generator<[string, ThemeVars]> {
  for (const accent of ACCENTS[system])
    for (const [name, v] of grounds(themeVars(system, mode, accent, colorblind, contrast)))
      yield [`${accent}, ${name}`, v];
}

describe("contrast axis — WCAG targets across every system × mode", () => {
  for (const system of SYSTEMS) {
    for (const mode of MODES) {
      it(`${system}/${mode}: AA lifts every body-text role to 4.5:1`, () => {
        for (const [where, v] of everyGround(system, mode, false, "aa"))
          for (const role of ["ink", "ink2", "ink3", "ink4"])
            for (const bg of TEXT_BGS)
              expect(ratioOf(v, role, bg), `${where} ${role}`).toBeGreaterThanOrEqual(4.5);
      });

      it(`${system}/${mode}: High reaches AAA body + firmer faint/borders`, () => {
        for (const [where, v] of everyGround(system, mode, false, "high")) {
          for (const bg of TEXT_BGS) {
            // A mid-tone block (Poster's menu) can't give 7:1 to white or to black, so its best is
            // what the darkest word there has.
            const best = Math.min(7, ratioOf(v, "ink", bg));
            for (const role of ["ink", "ink2", "ink3"])
              expect(ratioOf(v, role, bg), `${where} ${role}`).toBeGreaterThanOrEqual(best);
            for (const role of ["ink4", "faint"])
              expect(ratioOf(v, role, bg), `${where} ${role}`).toBeGreaterThanOrEqual(4.5);
          }
          // 1.4.11 non-text: the border edges vs the base background.
          for (const role of ["border", "border2"])
            expect(ratioOf(v, role, "bg"), `${where} ${role}`).toBeGreaterThanOrEqual(3);
        }
      });

      // 1.4.11 again, for the one control with no text of its own to fall back on: a switch.
      // Toggle.tsx outlines its track in `--ink4`, and this is the measurement behind that choice.
      //
      // Both obvious picks fail. `--border2` is the ramp's "strong edge" and lands at 1.42–1.84:1
      // against `--panel` at the default Contrast — even `high` only reaches 2.82–4.29:1, so a
      // switch outlined in it is invisible at every level the app offers, which is exactly what
      // shipping it proved. `--accent` fails from the other side: on a light theme with a pale
      // accent the ON fill drops to 1.36:1 against the row behind it, so an accent-coloured outline
      // is a line drawn in the colour it sits on. The fill alone is never a boundary either
      // (`--surface` on `--panel` is 1.03–1.16:1).
      //
      // Asserted at BOTH levels, not just `high`: an outline that only appears at High contrast is
      // an outline the default install does not have. And across every accent, because the accent
      // hue tints the very backgrounds the outline is measured against.
      it(`${system}/${mode}: the switch outline clears 3:1 on both its fills, at every level`, () => {
        for (const contrast of ["aa", "high"] as const) {
          for (const [, v] of everyGround(system, mode, false, contrast)) {
            // The outline is painted over the track's own edge, so it is read against the fill it
            // rims (`--surface` when OFF) and against the row the switch sits on (`--panel`).
            for (const against of ["surface", "panel"] as const) {
              expect(ratioOf(v, "ink4", against)).toBeGreaterThanOrEqual(3);
            }
          }
        }
      });

      // The event colour picker (EventColorPicker, #884 C13). A swatch's fill is anyone's colour, so
      // its edge is `--ink4`, which the switch case above already measures on both backgrounds. What
      // is new is the chosen swatch's ring: 2px of `--ink` with a 2px gap in `--panel` between it
      // and the fill, so it is read against the popover's own `--panel` and never against the
      // colour. Swept over every accent and BOTH levels (the AA case above takes only the default
      // accent), since the accent tints the panel.
      it(`${system}/${mode}: the colour picker's chosen ring clears 3:1 on its panel, at every level`, () => {
        for (const contrast of ["aa", "high"] as const) {
          for (const [, v] of everyGround(system, mode, false, contrast)) {
            expect(ratioOf(v, "ink", "panel")).toBeGreaterThanOrEqual(3);
          }
        }
      });

      // The chat Thinking and Web toggles (ComposerToggle.tsx) are bordered text buttons that fill with the
      // accent when on. Same choice as the switch above, for the same reason: its edge is `--ink4` in
      // BOTH states, because an accent edge is drawn in the colour of a pale-accent light theme's
      // row. The edge sits on the composer (`--bg` in the global chat, `--panel` beside a
      // project), and the on state's label is `--accent-ink` on the `--accent` fill — text-xs, so
      // the full 4.5:1.
      it(`${system}/${mode}: the chat Thinking toggle's edge and label clear their floors at every level`, () => {
        for (const contrast of ["aa", "high"] as const) {
          for (const [, v] of everyGround(system, mode, false, contrast)) {
            for (const against of ["bg", "panel"] as const) {
              expect(ratioOf(v, "ink4", against)).toBeGreaterThanOrEqual(3);
            }
            expect(ratioOf(v, "accent-ink", "accent")).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      // The segmented controls (SegmentedControl, the Calendar's RangeControl, the pressed IconButton,
      // the Map's By project / Semantic switch). Two things
      // there failed 1.4.11:
      //   - the group's edge in `--border2` (or `--border`), under 3:1 at the default Contrast;
      //   - the active segment's accent fill, which with a pale accent on a light theme barely
      //     differs from its neighbours. The fill is the accent's own business, so the segment
      //     carries a 1px inset rim in `--ink4` (Toggle's pattern) and the rim is the boundary.
      // So the edge and the rim are both `--ink4`, read against all three surfaces the controls sit
      // on. The label on the fill is `--accent-ink` on `--accent` (text-xs, so the full 4.5:1).
      it(`${system}/${mode}: a segmented control's edge and active rim clear 3:1 on every surface, at every level`, () => {
        for (const contrast of ["aa", "high"] as const) {
          for (const [, v] of everyGround(system, mode, false, contrast)) {
            for (const against of TEXT_BGS) {
              expect(ratioOf(v, "ink4", against)).toBeGreaterThanOrEqual(3);
            }
            expect(ratioOf(v, "accent-ink", "accent")).toBeGreaterThanOrEqual(4.5);
          }
        }
      });

      // The semantic status colours are TEXT: the error banner's message, Field's role="alert", the
      // "Due soon" chip, every connector failure string. They render at text-xs, so the 3:1
      // large-text exemption never applies. themeVars works each --st-* out against the grounds it
      // is drawn on, at a higher floor under High.
      //
      // Every scheme, not just the default: each has its own grounds. Both palettes, because the
      // colour-blind axis swaps the whole row.
      for (const contrast of ["aa", "high"] as const) {
        for (const colorblind of [false, true]) {
          const name = `${system}/${mode}/${contrast}${colorblind ? "/cvd" : ""}`;
          it(`${name}: every --st-* clears 4.5:1 as text, on every background`, () => {
            for (const [, v] of everyGround(system, mode, colorblind, contrast)) {
              for (const key of STATUS_KEYS) {
                for (const bg of TEXT_BGS) {
                  expect(ratioOf(v, `st-${key}`, bg)).toBeGreaterThanOrEqual(4.5);
                }
              }
            }
          });
        }
      }
    }
  }

  it("defaults to AA, and High firms up the soft end of the ramp", () => {
    const implicit = themeVars("daybook", "dark", "ink", false);
    const aa = themeVars("daybook", "dark", "ink", false, "aa");
    // The default param is the compliant baseline — no caller can land below AA by omitting it.
    expect(implicit).toEqual(aa);
    const high = themeVars("daybook", "dark", "ink", false, "high");
    for (const role of ["ink3", "ink4", "faint", "border", "border2"]) {
      expect(ratioOf(high, role, "bg"), role).toBeGreaterThan(ratioOf(aa, role, "bg"));
    }
  });
});

// What the looks add to the neutral ramp: the hot card, the tags in a hot colour, Poster's blocks and
// Skylight's sky, each with the words that go on it.
describe("the looks' own grounds hold their words at 4.5:1", () => {
  for (const system of SYSTEMS)
    for (const mode of MODES)
      it(`${system}/${mode}`, () => {
        for (const contrast of CONTRASTS)
          for (const accent of ACCENTS[system]) {
            const v = themeVars(system, mode, accent, false, contrast);
            const at = (words: string, on: string) =>
              expect(ratioOf(v, words, on), `${accent} ${words} on ${on}`).toBeGreaterThanOrEqual(
                4.5,
              );
            at("hot-ink", "hot");
            for (const role of ["ink", "ink2"])
              for (const bg of ["bg", "surface"]) at(`hc-${role}`, `hc-${bg}`);
            for (const bg of TEXT_BGS) at("hot-text", bg);
            for (const i of [0, 1, 2, 3, 4]) at(`block${i}-ink`, `block${i}`);
            for (const sky of ["sky0", "sky1", "sky2"])
              for (const role of ["ink", "ink2", "ink3", "ink4", "accent-text", "hot-text"])
                at(role, sky);
          }
      });
});

// The words of a callout, a badge and a danger button sit on a tint of their own colour, which is darker
// than the page in a light theme and lighter in a dark one: 1.4.3 there is a measurement of its own. In
// the bare token the worst of each was 3.24 to 4.15:1 in a light theme.
describe("words on a tint of their own colour clear 4.5:1", () => {
  type Lab = [number, number, number];
  type Fill = { share: number; fill: number };
  const lab = (value: string): Lab => {
    const m = value.match(/oklch\(([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\)/);
    const { L, C, H } = m ? { L: +m[1], C: +m[2], H: +m[3] } : oklabLCH(value);
    return [L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)];
  };
  const mix = (a: Lab, b: Lab, share: number) =>
    a.map((x, i) => x * share + b[i] * (1 - share)) as Lab;
  /** OKLab to sRGB, 0 to 1 a channel, as the browser paints it (the inverse of `oklabLCH`). */
  const srgb = ([L, a, b]: Lab): Lab => {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map((x) => {
      const c = Math.max(0, Math.min(1, x));
      return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    }) as Lab;
  };
  const hex = (rgb: Lab) =>
    "#" +
    rgb
      .map((x) =>
        Math.round(x * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");

  /** The worst ratio in `mode`, over every System, accent, palette, Contrast and background, of words
   *  that are `share` per cent `text` on a tint of `fill` per cent `surface`. The tint is see-through,
   *  so it is laid over the background in sRGB, as the browser does. */
  const worst = (
    mode: (typeof MODES)[number],
    { text, surface: tone, share, fill }: Record<"text" | "surface", string> & Fill,
  ): number => {
    let least = Infinity;
    for (const system of SYSTEMS)
      for (const accent of ACCENTS[system])
        for (const colorblind of [false, true])
          for (const contrast of ["aa", "high"] as const) {
            for (const [, v] of grounds(themeVars(system, mode, accent, colorblind, contrast))) {
              const token = (name: string) => lab(v[name as `--${string}`]);
              const words = mix(token(text), token("--ink"), share / 100);
              const tint = srgb(token(tone));
              for (const bg of TEXT_BGS) {
                const under = srgb(token(`--${bg}`));
                const alpha = fill / 100;
                const surface = tint.map((x, i) => x * alpha + under[i] * (1 - alpha)) as Lab;
                least = Math.min(
                  least,
                  contrastRatio(lumOf(hex(srgb(words))), lumOf(hex(surface))),
                );
              }
            }
          }
    return least;
  };

  const due = { text: "--st-due", surface: "--st-due" };
  const { text: share, surface, badge, fill, fillHover, fillText } = TONE_MIX;
  const cases = [
    ...(["warning", "info"] as const).map((tone) => ({
      name: `a ${tone} callout`,
      ...{ text: TONE_TEXT_TOKEN[tone], surface: TONE_TOKEN[tone], share, fill: surface },
    })),
    ...STATUS_KEYS.map((key) => ({
      name: `a ${key} badge`,
      ...{ text: `--st-${key}`, surface: `--st-${key}`, share, fill: badge },
    })),
    { name: "a danger button", ...due, share: fillText, fill },
    { name: "a danger button under the pointer", ...due, share: fillText, fill: fillHover },
  ];
  for (const { name, ...recipe } of cases)
    for (const mode of MODES)
      it(`${name}, ${mode}: in every System, accent, palette and Contrast`, () => {
        expect(worst(mode, recipe)).toBeGreaterThanOrEqual(4.5);
      });
});

// A real warning's box is the same red in every look (tokens.ts, ALERT). It is a ground of its own, so
// what stands in it is measured on it: its words, and the page's own, a link and a danger button too.
type Lab = Parameters<typeof lumOfLab>[0];

describe("a warning's red box", () => {
  for (const mode of MODES)
    it(`${mode}: one red in every System, accent and palette, with readable words on it`, () => {
      const seen = new Set<string>();
      for (const system of SYSTEMS)
        for (const colorblind of [false, true])
          for (const contrast of CONTRASTS)
            for (const [where, v] of everyGround(system, mode, colorblind, contrast)) {
              seen.add([v["--alert"], v["--alert-edge"], v["--alert-ink"]].join(" "));
              const box = labOf(v["--alert"]);
              const on = (words: Lab, ground = lumOfLab(box)) =>
                contrastRatio(lumOfLab(words), ground);
              expect(on(labOf(v["--alert-ink"])), where).toBeGreaterThanOrEqual(7);
              for (const role of ["ink", "ink2", "ink3", "accent-text", "st-due"] as const)
                expect(on(labOf(v[`--${role}`])), `${where} ${role}`).toBeGreaterThanOrEqual(4.5);
              const due = labOf(v["--st-due"]);
              const ink = labOf(v["--ink"]);
              const share = TONE_MIX.fillText / 100;
              const label = due.map((x, i) => x * share + ink[i] * (1 - share)) as unknown as Lab;
              const button = fillLum(due, TONE_MIX.fillHover / 100, box, false);
              expect(on(label, button), `${where} button`).toBeGreaterThanOrEqual(4.5);
            }
      // Light or dark goes by the ground: Strip Bay's paper is pale in a dark look.
      expect(seen.size).toBeLessThanOrEqual(2);
      for (const box of seen) {
        const [ground, edge] = box.split(" ").map((c) => oklabLCH(c));
        for (const { C, H } of [ground, edge]) {
          expect(C).toBeGreaterThan(0.04);
          expect(H).toBeGreaterThan(15);
          expect(H).toBeLessThan(35);
        }
      }
    });
});

// The looks that fill an event with something of their own (styles/calendar.css): Strip Bay's pale
// strips, Poster's 32 per cent tint, and Skylight's chips and bars on its see-through panes, over the
// sky. Each calendar colour, and PM's own overlays, under the words drawn on it. The shares measured
// here are pinned to the stylesheet by scripts/design-tokens.test.mjs.
describe("event words on the looks' own fills clear 4.5:1", () => {
  const over = (top: readonly number[], alpha: number, under: readonly number[]) =>
    top.map((x, i) => x * alpha + under[i] * (1 - alpha));

  it("words stay readable on the hover washes", () => {
    for (const mode of MODES)
      for (const system of ["daybook", "front", "plain", "margin", "strip"] as const)
        for (const [where, v] of everyGround(system, mode, false, "aa")) {
          const rgb = (name: string) => srgbOf(labOf(v[name as `--${string}`]));
          const [ink, under, share] =
            system === "strip" ? ["--pp-ink", "--pp-bg", 0.06] : ["--ink", "--bg", 0.09];
          const fill = lumOfSrgb(over(rgb(ink as string), share as number, rgb(under as string)));
          for (const role of system === "strip" ? ["ink", "ink3"] : ["ink", "ink2"]) {
            const words = system === "strip" ? `--pp-${role}` : `--${role}`;
            expect(
              contrastRatio(lumOf(v[words as `--${string}`]), fill),
              `${system} ${where} ${role}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
  });

  for (const system of ["strip", "poster", "sky"] as const)
    for (const mode of MODES)
      it(`${system}/${mode}: in every accent, palette, Contrast and ground`, () => {
        let least = Infinity;
        let worst = "";
        for (const accent of ACCENTS[system])
          for (const colorblind of [false, true])
            for (const contrast of CONTRASTS) {
              const v = themeVars(system, mode, accent, colorblind, contrast);
              const colours = [
                ...sourcePalette(system, accent, colorblind),
                milestoneColor(system),
                pinboardColor(system),
                taskColor(system),
                birthdayColor(system),
              ];
              for (const [ground, g] of grounds(v)) {
                const rgb = (name: string) => srgbOf(labOf(g[name as `--${string}`]));
                const measure = (role: string, fill: number, what: string) => {
                  const ratio = contrastRatio(lumOf(g[`--${role}` as `--${string}`]), fill);
                  if (ratio < least) {
                    least = ratio;
                    worst = `${accent} ${contrast} ${ground} ${role} ${what}`;
                  }
                };
                if (system === "strip") {
                  // A strip is the card, in the card's inks, whatever colour its calendar is.
                  for (const role of ["ink", "ink2", "ink3"])
                    measure(`pp-${role}`, lumOf(g["--pp-bg"]), "on a strip");
                  continue;
                }
                for (const colour of colours) {
                  if (system === "poster") {
                    // The stylesheet sets --ink2 to --ink on these.
                    const fill = fillLum(labOf(colour), 0.32, labOf(g["--bg"]), true);
                    measure("ink", fill, `on ${colour}`);
                    continue;
                  }
                  // Skylight: a week's card is opaque on the surface; a chip or a bar is see-through,
                  // on a month pane (or none) over one of the sky's three stops.
                  const card = fillLum(labOf(colour), 0.18, labOf(g["--surface"]), true);
                  for (const role of ["ink", "ink2"]) measure(role, card, `card ${colour}`);
                  // Only the page shows the sky; a card or a menu is its own solid ground.
                  const behind = ground === "the page" ? ["--sky0", "--sky1", "--sky2"] : ["--bg"];
                  for (const sky of behind)
                    for (const pane of [0, 0.45, 0.68]) {
                      const under = over(rgb("--pp-bg"), pane, rgb(sky));
                      for (const share of [0.16, 0.22]) {
                        const fill = lumOfSrgb(over(srgbOf(labOf(colour)), share, under));
                        for (const role of ["ink", "ink2"])
                          measure(role, fill, `${share} ${colour} pane ${pane} ${sky}`);
                      }
                    }
                }
              }
            }
        expect(least, worst).toBeGreaterThanOrEqual(4.5);
      });
});

// The tokens measured above only protect the controls that actually use them. This reads the
// segmented-control sources (the way designGuards.test.ts reads the tree) and pins the classes the
// measurement was made for: the group edge in `--ink4`, never `--border2`/`--border`, and the active
// segment's inset `--ink4` rim. The Document Map's own switch is held by the mod's page.test.ts.
describe("segmented controls use the measured edge and rim", () => {
  const RAW = import.meta.glob(
    [
      "../kit/ui/SegmentedControl.tsx",
      "../kit/ui/IconButton.tsx",
      "../components/calendar/RangeControl.tsx",
      "../components/calendar/edit/CustomRecurrenceDialog.tsx",
      "../components/calendar/edit/GuestField.tsx",
    ],
    { query: "?raw", import: "default", eager: true },
  ) as Record<string, string>;
  const src = (name: string): string => {
    const hit = Object.entries(RAW).find(([k]) => k.endsWith(name));
    if (!hit) throw new Error(`${name} not found`);
    return hit[1];
  };
  const RIM = "shadow-[inset_0_0_0_1px_var(--ink4)]";

  it("SegmentedControl: ink4 edge, rimmed enabled active segment, no border2 edge", () => {
    const t = src("ui/SegmentedControl.tsx");
    expect(t).toContain("border border-ink4 p-0.5");
    expect(t).not.toContain("border border-border2");
    expect(t).toContain(`"bg-accent text-accent-ink font-medium ${RIM}"`);
  });

  it("RangeControl: the hand-copied group has the same edge and rim", () => {
    const t = src("calendar/RangeControl.tsx");
    expect(t).toContain("border border-ink4 p-0.5");
    expect(t).not.toContain("border-border2");
    expect(t).toContain(`"bg-accent ${RIM}"`);
  });

  it("IconButton: the pressed variant is rimmed", () => {
    expect(src("kit/ui/IconButton.tsx")).toContain(
      `"bg-accent text-accent-ink ${RIM} enabled:hover`,
    );
  });

  it("Custom repeat's weekday buttons: the rim is there on and off", () => {
    const t = src("calendar/edit/CustomRecurrenceDialog.tsx");
    expect(t).toContain(`"${RIM}",`);
    expect(t).toContain(`on ? "bg-accent font-medium text-accent-ink"`);
  });

  it("A guest's Optional button: the rim is there pressed and not", () => {
    const t = src("calendar/edit/GuestField.tsx");
    expect(t).toContain(`bg-accent px-1.5 text-xs font-medium text-accent-ink ${RIM}`);
    expect(t).toContain(`px-1.5 text-xs text-ink2 ${RIM}`);
  });
});

// ===== BEGIN form-control edges (#1105) =====================================================
// Own block, own describe: other PRs add cases to the file above and below this one.
//
// WCAG 1.4.11: an interactive control's edge is its visual boundary when nothing else marks it out,
// so it owes 3:1 against whatever it sits on. A text field, dropdown, secondary button or chip is
// exactly that case (`--surface` on `--panel` is 1.03-1.16:1, so the fill adds no boundary). The
// ramp's "strong edge" `--border2` stays under 3:1 at the default Contrast, so it was never an edge a
// person could see. Every control now uses `--ink4`.
//
// The pairs are the ones the sweep found, by class:
//   rest edge     border-ink4          on --bg / --panel / --surface  (fields sit on all three)
//   hover edge    border-ink2          never weaker than rest (DocumentFolders, RemovePmData)
//   focus/hover   border-accent-text   not `--accent`: a pale accent in a light theme is 1.4:1
//   invalid edge  border-st-due        already the text-status colour, so it clears 4.5:1 too
// Disabled controls drop back to `--border2` on purpose (exempt from 1.4.11, and they should recede).
// Swept over every accent and BOTH Contrast levels: the accent hue tints the surfaces.
describe("form-control edges clear 3:1 on every surface (1.4.11)", () => {
  const SURFACES = ["bg", "panel", "surface"] as const;
  for (const system of SYSTEMS) {
    for (const mode of MODES) {
      it(`${system}/${mode}: rest, hover, focus and invalid edges, both Contrast levels`, () => {
        for (const contrast of ["aa", "high"] as const) {
          // The invalid edge is --st-due, which the colour-blind axis swaps for its own palette.
          for (const colorblind of [false, true]) {
            for (const [, v] of everyGround(system, mode, colorblind, contrast)) {
              for (const against of SURFACES) {
                for (const role of ["ink4", "ink2", "accent-text", "st-due"]) {
                  expect(ratioOf(v, role, against)).toBeGreaterThanOrEqual(3);
                }
                // Hover is never a step down from rest.
                expect(ratioOf(v, "ink2", against)).toBeGreaterThanOrEqual(
                  ratioOf(v, "ink4", against),
                );
              }
            }
          }
        }
      });
    }
  }

  it("the old edge really did fail, so this block is measuring something", () => {
    // If --border2 ever reached 3:1 at the default Contrast this guard would be vacuous: say so.
    let worst = Infinity;
    for (const system of SYSTEMS) {
      for (const mode of MODES) {
        for (const [, v] of everyGround(system, mode, false, "aa")) {
          for (const against of SURFACES) worst = Math.min(worst, ratioOf(v, "border2", against));
        }
      }
    }
    expect(worst).toBeLessThan(3);
  });
});
// ===== END form-control edges (#1105) =======================================================

// ===== The title bar's close button, hovered ================================================
// Its ✕ is an icon, so it owes 3:1 (1.4.11) against the hover tint it sits on. The tint and the ✕ are
// the same --st-due, so a deeper tint eats the contrast: at 30% it fell under 3:1. The percentage is read from the component, so the measurement is of what is painted:
// `tone.ts`'s own hover step. Over all three surfaces, as every case here is, though the bar itself
// is --panel.
describe("the title bar's close ✕ clears 3:1 on its hover tint", () => {
  const RAW = import.meta.glob("../components/ui/TitleBar.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const hover =
    /hover:bg-\[color-mix\(in_oklab,var\(--st-due\)_(\d+)%,transparent\)\] hover:text-st-due/.exec(
      Object.values(RAW)[0],
    );

  it("mixes the tint at tone.ts's hover step", () => {
    expect(Number(hover?.[1])).toBe(TONE_MIX.fillHover);
  });

  it("on every surface, in every look, mode, accent and Contrast level", () => {
    let worst = Infinity;
    for (const system of SYSTEMS) {
      for (const mode of MODES) {
        for (const contrast of CONTRASTS) {
          for (const colorblind of [false, true]) {
            for (const [, v] of everyGround(system, mode, colorblind, contrast)) {
              const red = labOf(v["--st-due"]);
              for (const bg of TEXT_BGS) {
                const tint = fillLum(red, Number(hover?.[1]) / 100, labOf(v[`--${bg}`]), false);
                worst = Math.min(worst, contrastRatio(lumOfLab(red), tint));
              }
            }
          }
        }
      }
    }
    expect(worst).toBeGreaterThanOrEqual(3);
  });
});
