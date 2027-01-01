// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a mod gets for `theme.get` (Mods spec §1.5, §3's theme kit): PM's live theme, so a mod's own
// page can wear PM's tokens. The backend authorises the call; the page answers, because the theme is
// the page's (ThemeContext, applied to the root by tokens.ts's applyTheme). `theme.changed` (part 4)
// posts the same snapshot.
//
// - `vars`: every CSS custom property PM's theme sets on the root element (`--bg`, `--ink`, `--accent`,
//   `--head`, `--radius`, the density sizes…), exactly as applied, so the mod sees what PM shows.
// - The axes a mod may branch on: the resolved mode (never `system`/`auto`), the system, the accent,
//   the colour-blind palette, the depth, and `reduceMotion` (PM's own Reduced motion setting, since
//   mod API 1.1; the system's setting is a media query the frame reads for itself).
//
// - What the person chose over the look (how much moves, the corners, the font), which the root
//   carries as data attributes, goes as three more variables: `--pm-motion`, `--pm-corners` and
//   `--pm-font`. The snapshot's fields are fixed by the backend (events.rs rebuilds them), and its
//   variables aren't, so an older mod takes them and does nothing with them.
// - The region format PM writes with goes the same way, as `--pm-region` ("en-GB"): `lib/regionFormat.ts`
//   puts it on the root, and a change of it is a `theme.changed`.
//
// Nothing else on the root (its other styles, its classes, its other data attributes) and nothing from
// the rest of the page reaches a mod.

import type { ThemeState } from "../../theme/ThemeContext";

export type ModThemeAxes = Pick<
  ThemeState,
  "mode" | "system" | "accent" | "colorblind" | "depth" | "reduceMotion"
>;

export interface ModTheme extends ModThemeAxes {
  vars: Record<string, string>;
}

/** PM's theme as a mod receives it: `root`'s custom properties, and `theme`'s axes. */
export function themeSnapshot(root: HTMLElement, theme: ModThemeAxes): ModTheme {
  const vars: Record<string, string> = {};
  const style = root.style;
  for (let i = 0; i < style.length; i += 1) {
    const name = style.item(i);
    if (name.startsWith("--")) vars[name] = style.getPropertyValue(name).trim();
  }
  for (const axis of ["motion", "corners", "font", "contrast", "region"] as const) {
    const chosen = root.dataset[axis];
    if (chosen) vars[`--pm-${axis}`] = chosen;
  }
  return {
    vars,
    mode: theme.mode,
    system: theme.system,
    accent: theme.accent,
    colorblind: theme.colorblind,
    depth: theme.depth,
    // Also while PM saves power on it, which the person's own choice says nothing of.
    reduceMotion: theme.reduceMotion || root.dataset.reducedMotion === "on",
  };
}
