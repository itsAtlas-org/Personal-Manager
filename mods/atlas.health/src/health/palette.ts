// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours of the page's three areas (sleep, movement, body), of the days away from home, and of the three stages of
// sleep. DOCUMENTED EXCEPTION
// to PM's "no hex literals" rule, as People Map's labels are: an area has to be told from the others at a glance on
// every theme, and PM's tokens (one accent and tinted neutrals) can't express that. Everything else the page draws
// comes from the tokens.
//
// Checked for people who see fewer colours, light and dark each on its own background. The stages are one violet in
// three steps, from the deepest sleep to the lightest, so they never look like another area. A colour never stands
// alone: an area has its heading and a picture, a stage its name beside it. None of them means good or bad.

import type { CSSProperties } from "react";
import type { HealthFigure, MoodStep } from "../../../../src/kit/healthData";
import { isMovement, type Stage } from "./figures";

export type Mode = "dark" | "light";
export type Area = "sleep" | "movement" | "body" | "mood" | "away";

type Mood = `mood${MoodStep}`;

const COLOURS: Record<Mode, Record<Area | Stage | Mood, string>> = {
  light: {
    sleep: "#6a4ce2",
    movement: "#0f9d76",
    body: "#2a7fd4",
    away: "#b4640a",
    mood: "#b83a8e",
    mood1: "#e29acb",
    mood2: "#cf70b2",
    mood3: "#b83a8e",
    mood4: "#8f2770",
    mood5: "#641349",
    deep: "#4a2fb8",
    light: "#7d60ea",
    rem: "#b09df5",
  },
  dark: {
    sleep: "#9a86f5",
    movement: "#1fa985",
    body: "#4a97ea",
    away: "#dd9a3c",
    mood: "#dc6bb4",
    mood1: "#7d3a67",
    mood2: "#a84e92",
    mood3: "#dc6bb4",
    mood4: "#ee9dd1",
    mood5: "#fbd3ec",
    deep: "#7455e0",
    light: "#a08cf6",
    rem: "#d0c6fc",
  },
};

/** For the page's outermost element: everything in it then asks for a colour by name. */
export const colourVars = (mode: Mode): CSSProperties =>
  Object.fromEntries(
    Object.entries(COLOURS[mode]).map(([name, colour]) => [`--health-${name}`, colour]),
  );
export const colourOf = (name: Area | Stage): string => `var(--health-${name})`;
/** The five steps of a mood, from the palest for the lowest to the strongest for the best, and none of them red. */
export const moodColour = (step: MoodStep): string => `var(--health-mood${step})`;
/** The same colour as a wash behind something. */
export const washOf = (area: Area, percent = 16): string =>
  `color-mix(in oklab, ${colourOf(area)} ${percent}%, transparent)`;

export const areaOf = (figure: HealthFigure | "sleep"): Area => {
  if (figure === "sleep") return "sleep";
  return isMovement(figure) ? "movement" : "body";
};

/** A night nobody told the stages of. */
export const PLAIN = "var(--ink4)";
