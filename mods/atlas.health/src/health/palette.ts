// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours of the three stages of sleep. DOCUMENTED EXCEPTION to PM's "no hex literals" rule, as People Map's
// labels are: a stage is told from its neighbours by its hue alone, and PM's tokens (one accent and tinted neutrals)
// can't express that. Everything else the page draws comes from the tokens.
//
// Checked for people who see fewer colours, light and dark each on its own background, in the order the stages are
// stacked (figures.ts). Green is under 3:1 on a light page, so a colour never stands alone: the line above the chart
// says each stage in words, and the table says them all.

import type { Stage } from "./figures";

export type Mode = "dark" | "light";

const STAGE: Record<Mode, Record<Stage, string>> = {
  light: { deep: "#6a4ce2", light: "#00b894", rem: "#257de0" },
  dark: { deep: "#9887ef", light: "#00a888", rem: "#338ced" },
};
export const stageColour = (stage: Stage, mode: Mode): string => STAGE[mode][stage];

/** One series by itself: the accent as PM makes it legible on every theme. */
export const SERIES = "var(--accent-text)";
/** A night nobody told the stages of. */
export const PLAIN = "var(--ink4)";
