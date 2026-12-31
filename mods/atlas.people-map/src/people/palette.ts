// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map's label colours. DOCUMENTED EXCEPTION to PM's "no hex literals" rule, as the Document Map's
// palette is: a label is told from the others by its hue alone, which needs as many hues as there are
// labels, and PM's tokens (one accent and tinted neutrals) can't express that. Everything else the map draws
// comes from the tokens.
//
// The eight are in a fixed order that keeps neighbours apart for people who see fewer colours, light and
// dark each chosen for its own background. More than eight can't be told apart, so the labels after them
// share one neutral. A colour never stands alone: a dot has its name, a card says somebody's labels, and
// pressing a label in the list shows who has it.

export type Mode = "dark" | "light";

const LIGHT: readonly string[] = [
  "#257de0",
  "#f47230",
  "#00b894",
  "#f2a600",
  "#ee7fac",
  "#008a17",
  "#6a4ce2",
  "#ec4647",
];
const DARK: readonly string[] = [
  "#338ced",
  "#e76624",
  "#00a888",
  "#d28e05",
  "#e24d8b",
  "#0aac23",
  "#9887ef",
  "#eb6263",
];

/** How many labels get a colour of their own. */
export const COLOURS = LIGHT.length;

/** What every other label, and nobody's, is drawn in. */
export const NEUTRAL = "var(--ink4)";

export const colourAt = (slot: number | undefined, mode: Mode): string =>
  slot === undefined ? NEUTRAL : (mode === "light" ? LIGHT : DARK)[slot];
