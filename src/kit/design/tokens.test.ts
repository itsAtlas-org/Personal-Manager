// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The accessibility-axis half of applyTheme (Accessibility settings): --font-scale, the legible-font
// override of --ui/--head, the data-reduced-motion stamp, the density control vars, and the
// colour-blind status swap. Verifies the defaults are inert and that toggling an axis is re-derived
// cleanly, since the whole theme is re-applied on every change.

import { describe, expect, it } from "vitest";
import { ACCENTS, MODES, SYSTEMS } from "./profiles";
import { applyTheme, themeVars, type A11yTheme } from "./tokens";

// A base config at every axis default; spread overrides per test, so adding an axis doesn't churn
// every call site here.
const BASE: A11yTheme = {
  fontScale: 1,
  motion: "full",
  ripples: true,
  glow: true,
  font: "theme",
  corners: "theme",
  dots: "medium",
  dotWeight: "fine",
  density: "standard",
  colorblind: false,
  contrast: "aa",
};

describe("applyTheme accessibility axes", () => {
  it("stamps the font scale and leaves the defaults inert", () => {
    const el = document.createElement("div");
    applyTheme(el, "daybook", "dark", "ink", "standard", BASE);
    expect(el.style.getPropertyValue("--font-scale")).toBe("1");
    expect(el.dataset.reducedMotion).toBeUndefined();
    expect(el.style.getPropertyValue("--ui")).not.toContain("Atkinson");
    expect(el.dataset.density).toBe("standard");
  });

  it("applies a larger scale, forced reduced motion, and the legible font when set", () => {
    const el = document.createElement("div");
    applyTheme(el, "daybook", "dark", "ink", "standard", {
      ...BASE,
      fontScale: 1.3,
      motion: "off",
      font: "atkinson",
    });
    expect(el.style.getPropertyValue("--font-scale")).toBe("1.3");
    expect(el.dataset.reducedMotion).toBe("on");
    expect(el.style.getPropertyValue("--ui")).toContain("Atkinson Hyperlegible");
    expect(el.style.getPropertyValue("--head")).toContain("Atkinson Hyperlegible");
  });

  it("says whether a click leaves its mark", () => {
    const el = document.createElement("div");
    const ripples = () => el.style.getPropertyValue("--pm-ripples");
    applyTheme(el, "daybook", "light", "ink", "standard", { ...BASE, ripples: false });
    expect(ripples()).toBe("off");
    applyTheme(el, "daybook", "light", "ink", "standard", BASE);
    expect(ripples()).toBe("on");
  });

  it("says whether the light follows the pointer", () => {
    const el = document.createElement("div");
    const light = () => el.style.getPropertyValue("--pm-light");
    applyTheme(el, "daybook", "light", "ink", "standard", { ...BASE, glow: false });
    expect(light()).toBe("off");
    applyTheme(el, "daybook", "light", "ink", "standard", BASE);
    expect(light()).toBe("on");
  });

  it("clears the reduced-motion stamp when it's toggled back off", () => {
    const el = document.createElement("div");
    applyTheme(el, "daybook", "dark", "ink", "standard", { ...BASE, motion: "off" });
    expect(el.dataset.reducedMotion).toBe("on");
    applyTheme(el, "daybook", "dark", "ink", "standard", BASE);
    expect(el.dataset.reducedMotion).toBeUndefined();
  });

  it("stamps the density vars + data-density and re-derives when the level changes", () => {
    const el = document.createElement("div");
    applyTheme(el, "daybook", "dark", "ink", "standard", BASE);
    expect(el.dataset.density).toBe("standard");
    // The default level already meets WCAG 2.5.8 on both the hit area and the drawn track.
    expect(el.style.getPropertyValue("--tap-min")).toBe("24px");
    expect(el.style.getPropertyValue("--tg-track-h")).toBe("24px");

    applyTheme(el, "daybook", "dark", "ink", "standard", { ...BASE, density: "comfortable" });
    expect(el.dataset.density).toBe("comfortable");
    expect(el.style.getPropertyValue("--tap-min")).toBe("44px");
    expect(el.style.getPropertyValue("--tg-track-h")).toBe("28px");
  });

  it("swaps the semantic status colours for the CVD set when colour-blind is on", () => {
    const base = themeVars("daybook", "dark", "ink", false);
    const cvd = themeVars("daybook", "dark", "ink", true);
    // The status vars differ under the axis...
    expect(cvd["--st-due"]).not.toBe(base["--st-due"]);
    // ...while the neutral ramp is untouched (only status is swapped).
    expect(cvd["--bg"]).toBe(base["--bg"]);
  });

  it("lays a person's own corners over the look's, and gives the look's back", () => {
    const el = document.createElement("div");
    const radius = () => el.style.getPropertyValue("--radius");
    applyTheme(el, "daybook", "light", "ink", "standard", BASE);
    const own = radius();
    applyTheme(el, "daybook", "light", "ink", "standard", { ...BASE, corners: "square" });
    expect([radius(), el.dataset.corners]).toEqual(["0px", "square"]);
    applyTheme(el, "daybook", "light", "ink", "standard", BASE);
    expect([radius(), el.dataset.corners]).toEqual([own, "theme"]);
  });

  it("sets how far apart Daybook's dots are, and gives the look's own back", () => {
    const el = document.createElement("div");
    const grid = () => el.style.getPropertyValue("--dot-grid");
    applyTheme(el, "daybook", "light", "ink", "standard", { ...BASE, dots: "large" });
    expect(grid()).toBe("34px");
    applyTheme(el, "daybook", "light", "ink", "standard", BASE);
    expect(grid()).toBe("22px");
  });

  it("sets the same names in every look, so none is left over from the last one", () => {
    const names = (v: object) => Object.keys(v).sort();
    const first = names(themeVars("daybook", "light", "ink"));
    for (const system of SYSTEMS)
      for (const mode of MODES)
        expect(names(themeVars(system, mode, ACCENTS[system][0])), system).toEqual(first);
    // A mod's frame is given all of them, and refuses more than 200 (modTheme.ts).
    expect(first.length).toBeLessThan(150);
  });
});
