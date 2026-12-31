// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours of PM's seven looks (System), each with three colour schemes in light and dark. A row is
// what a designer picks and nothing more: the ground, the sidebar, the card, the ink, the accent, and
// "hot", the one strong colour a look saves for the project that needs you. Everything else a component
// reads (the softer inks, the edges, the status colours) is worked out from the row by tokens.ts, which
// also moves a text colour in lightness when the row alone would leave it too faint. So a palette
// change is a change here, never in a component.
//
// Every colour is OKLCH: [lightness, chroma, hue in degrees].

import type { LCH } from "./oklab";
import type { Mode, System } from "./profiles";
import { say } from "../lib/plainWords";

export interface SchemeRow {
  ground: LCH;
  side: LCH;
  /** Menus, dialogs and the look's own cards. */
  card: LCH;
  /** The words on a card, where they aren't the page's own ink (a pale card in a dark look). */
  cardInk?: LCH;
  ink: LCH;
  accent: LCH;
  hot: LCH;
  /** Margin: the ruled lines, the red margin line and the binder holes. */
  ruled?: LCH;
  margin?: LCH;
  hole?: LCH;
  /** Skylight: the sky from the top of the window down. */
  sky?: readonly [LCH, LCH, LCH];
  /** Poster: the colour blocks, by status (needs you, main, take a look, quick win, on track). */
  blocks?: readonly [LCH, LCH, LCH, LCH, LCH];
}

/** By look, then by scheme. The first scheme is the look's own default. A scheme's id is stored on
 *  people's computers, so renaming one loses their choice: change its name in SCHEME_NAMES instead. */
export const SCHEMES: Record<System, Record<string, Record<Mode, SchemeRow>>> = {
  daybook: {
    ink: {
      light: {
        ground: [0.985, 0.009, 90],
        side: [0.955, 0.017, 88],
        card: [0.985, 0.009, 90],
        ink: [0.27, 0.055, 266],
        accent: [0.43, 0.14, 264],
        hot: [0.9, 0.155, 98],
      },
      dark: {
        ground: [0.27, 0.016, 74],
        side: [0.225, 0.014, 72],
        card: [0.27, 0.016, 74],
        ink: [0.93, 0.022, 88],
        accent: [0.8, 0.085, 262],
        hot: [0.86, 0.15, 95],
      },
    },
    moss: {
      light: {
        ground: [0.984, 0.01, 115],
        side: [0.953, 0.02, 118],
        card: [0.984, 0.01, 115],
        ink: [0.27, 0.035, 150],
        accent: [0.42, 0.09, 150],
        hot: [0.86, 0.115, 58],
      },
      dark: {
        ground: [0.272, 0.02, 150],
        side: [0.225, 0.018, 150],
        card: [0.272, 0.02, 150],
        ink: [0.93, 0.02, 115],
        accent: [0.8, 0.09, 145],
        hot: [0.83, 0.12, 60],
      },
    },
    plum: {
      light: {
        ground: [0.984, 0.007, 350],
        side: [0.952, 0.014, 350],
        card: [0.984, 0.007, 350],
        ink: [0.27, 0.055, 340],
        accent: [0.43, 0.14, 345],
        hot: [0.87, 0.13, 84],
      },
      dark: {
        ground: [0.275, 0.024, 335],
        side: [0.225, 0.02, 335],
        card: [0.275, 0.024, 335],
        ink: [0.93, 0.014, 350],
        accent: [0.82, 0.09, 345],
        hot: [0.86, 0.13, 84],
      },
    },
  },
  front: {
    newsprint: {
      light: {
        ground: [0.962, 0.003, 100],
        side: [0.962, 0.003, 100],
        card: [0.962, 0.003, 100],
        ink: [0.17, 0.004, 60],
        accent: [0.53, 0.205, 29],
        hot: [0.53, 0.205, 29],
      },
      dark: {
        ground: [0.19, 0.003, 80],
        side: [0.19, 0.003, 80],
        card: [0.19, 0.003, 80],
        ink: [0.93, 0.008, 90],
        accent: [0.71, 0.17, 33],
        hot: [0.71, 0.17, 33],
      },
    },
    cobalt: {
      light: {
        ground: [0.978, 0.006, 250],
        side: [0.978, 0.006, 250],
        card: [0.978, 0.006, 250],
        ink: [0.2, 0.035, 265],
        accent: [0.45, 0.23, 264],
        hot: [0.45, 0.23, 264],
      },
      dark: {
        ground: [0.2, 0.045, 266],
        side: [0.2, 0.045, 266],
        card: [0.2, 0.045, 266],
        ink: [0.95, 0.012, 250],
        accent: [0.78, 0.11, 255],
        hot: [0.78, 0.11, 255],
      },
    },
    bottle: {
      light: {
        ground: [0.955, 0.018, 165],
        side: [0.955, 0.018, 165],
        card: [0.955, 0.018, 165],
        ink: [0.23, 0.035, 168],
        accent: [0.5, 0.19, 8],
        hot: [0.5, 0.19, 8],
      },
      dark: {
        ground: [0.23, 0.035, 168],
        side: [0.23, 0.035, 168],
        card: [0.23, 0.035, 168],
        ink: [0.94, 0.02, 160],
        accent: [0.78, 0.12, 12],
        hot: [0.78, 0.12, 12],
      },
    },
  },
  strip: {
    tower: {
      light: {
        ground: [0.83, 0.018, 185],
        side: [0.79, 0.022, 188],
        card: [0.965, 0.018, 95],
        ink: [0.24, 0.025, 215],
        accent: [0.5, 0.095, 232],
        hot: [0.78, 0.165, 66],
      },
      dark: {
        ground: [0.265, 0.028, 205],
        side: [0.23, 0.026, 205],
        card: [0.905, 0.032, 92],
        ink: [0.93, 0.015, 190],
        accent: [0.77, 0.085, 225],
        hot: [0.79, 0.165, 68],
        cardInk: [0.24, 0.025, 215],
      },
    },
    radar: {
      light: {
        ground: [0.93, 0.012, 245],
        side: [0.9, 0.016, 245],
        card: [0.985, 0.004, 245],
        ink: [0.25, 0.035, 250],
        accent: [0.5, 0.11, 235],
        hot: [0.72, 0.18, 48],
      },
      dark: {
        ground: [0.18, 0.022, 250],
        side: [0.155, 0.02, 250],
        card: [0.255, 0.026, 250],
        ink: [0.92, 0.015, 235],
        accent: [0.82, 0.11, 205],
        hot: [0.76, 0.17, 52],
      },
    },
    lamplight: {
      light: {
        ground: [0.9, 0.028, 60],
        side: [0.87, 0.034, 58],
        card: [0.965, 0.018, 70],
        ink: [0.27, 0.04, 35],
        accent: [0.47, 0.12, 40],
        hot: [0.8, 0.15, 75],
      },
      dark: {
        ground: [0.185, 0.018, 35],
        side: [0.16, 0.016, 35],
        card: [0.25, 0.022, 38],
        ink: [0.88, 0.045, 62],
        accent: [0.74, 0.12, 48],
        hot: [0.8, 0.15, 75],
      },
    },
  },
  sky: {
    clear: {
      light: {
        ground: [0.875, 0.055, 236],
        side: [0.93, 0.03, 232],
        card: [0.985, 0.006, 235],
        ink: [0.25, 0.045, 255],
        accent: [0.46, 0.16, 255],
        hot: [0.68, 0.17, 40],
        sky: [
          [0.8, 0.085, 240],
          [0.9, 0.045, 225],
          [0.955, 0.035, 75],
        ],
      },
      dark: {
        ground: [0.24, 0.055, 272],
        side: [0.27, 0.05, 272],
        card: [0.325, 0.05, 272],
        ink: [0.95, 0.015, 265],
        accent: [0.8, 0.1, 262],
        hot: [0.8, 0.13, 60],
        sky: [
          [0.17, 0.05, 272],
          [0.27, 0.07, 280],
          [0.4, 0.085, 320],
        ],
      },
    },
    overcast: {
      light: {
        ground: [0.885, 0.014, 200],
        side: [0.93, 0.01, 200],
        card: [0.985, 0.004, 200],
        ink: [0.27, 0.02, 215],
        accent: [0.44, 0.08, 205],
        hot: [0.66, 0.16, 30],
        sky: [
          [0.8, 0.022, 215],
          [0.89, 0.014, 200],
          [0.945, 0.012, 150],
        ],
      },
      dark: {
        ground: [0.25, 0.018, 215],
        side: [0.285, 0.018, 215],
        card: [0.335, 0.02, 215],
        ink: [0.94, 0.008, 200],
        accent: [0.82, 0.07, 195],
        hot: [0.79, 0.13, 45],
        sky: [
          [0.19, 0.016, 220],
          [0.27, 0.022, 205],
          [0.37, 0.03, 180],
        ],
      },
    },
    desert: {
      light: {
        ground: [0.885, 0.045, 48],
        side: [0.94, 0.024, 55],
        card: [0.988, 0.008, 65],
        ink: [0.29, 0.045, 25],
        accent: [0.47, 0.15, 15],
        hot: [0.48, 0.12, 265],
        sky: [
          [0.82, 0.07, 20],
          [0.9, 0.055, 48],
          [0.95, 0.04, 85],
        ],
      },
      dark: {
        ground: [0.245, 0.045, 335],
        side: [0.28, 0.042, 335],
        card: [0.335, 0.042, 335],
        ink: [0.95, 0.014, 50],
        accent: [0.82, 0.1, 25],
        hot: [0.84, 0.12, 80],
        sky: [
          [0.18, 0.045, 310],
          [0.28, 0.07, 345],
          [0.44, 0.1, 35],
        ],
      },
    },
  },
  plain: {
    eigengrau: {
      light: {
        ground: [0.995, 0, 0],
        side: [0.995, 0, 0],
        card: [0.995, 0, 0],
        ink: [0.17, 0.008, 285],
        accent: [0.17, 0.008, 285],
        hot: [0.64, 0.215, 33],
      },
      dark: {
        ground: [0.2, 0.015, 285],
        side: [0.2, 0.015, 285],
        card: [0.2, 0.015, 285],
        ink: [0.95, 0.003, 285],
        accent: [0.95, 0.003, 285],
        hot: [0.7, 0.19, 38],
      },
    },
    fog: {
      light: {
        ground: [0.925, 0.006, 220],
        side: [0.925, 0.006, 220],
        card: [0.925, 0.006, 220],
        ink: [0.24, 0.012, 230],
        accent: [0.24, 0.012, 230],
        hot: [0.48, 0.21, 262],
      },
      dark: {
        ground: [0.29, 0.012, 230],
        side: [0.29, 0.012, 230],
        card: [0.29, 0.012, 230],
        ink: [0.94, 0.005, 220],
        accent: [0.94, 0.005, 220],
        hot: [0.8, 0.11, 245],
      },
    },
    chalk: {
      light: {
        ground: [0.965, 0.006, 100],
        side: [0.965, 0.006, 100],
        card: [0.965, 0.006, 100],
        ink: [0.26, 0.03, 165],
        accent: [0.26, 0.03, 165],
        hot: [0.5, 0.13, 150],
      },
      dark: {
        ground: [0.27, 0.032, 168],
        side: [0.27, 0.032, 168],
        card: [0.27, 0.032, 168],
        ink: [0.95, 0.012, 110],
        accent: [0.95, 0.012, 110],
        hot: [0.88, 0.14, 98],
      },
    },
  },
  poster: {
    lido: {
      light: {
        ground: [0.955, 0.018, 205],
        side: [0.955, 0.018, 205],
        card: [0.985, 0.006, 205],
        ink: [0.25, 0.06, 255],
        accent: [0.42, 0.12, 250],
        hot: [0.7, 0.17, 32],
        blocks: [
          [0.7, 0.17, 32],
          [0.42, 0.12, 250],
          [0.8, 0.09, 205],
          [0.88, 0.07, 90],
          [0.9, 0.035, 205],
        ],
      },
      dark: {
        ground: [0.22, 0.045, 250],
        side: [0.22, 0.045, 250],
        card: [0.27, 0.05, 250],
        ink: [0.95, 0.015, 205],
        accent: [0.8, 0.09, 205],
        hot: [0.72, 0.16, 34],
        blocks: [
          [0.72, 0.16, 34],
          [0.45, 0.11, 240],
          [0.6, 0.09, 210],
          [0.84, 0.09, 88],
          [0.31, 0.05, 245],
        ],
      },
    },
    market: {
      light: {
        ground: [0.955, 0.022, 85],
        side: [0.955, 0.022, 85],
        card: [0.985, 0.008, 85],
        ink: [0.27, 0.06, 340],
        accent: [0.38, 0.11, 340],
        hot: [0.62, 0.21, 30],
        blocks: [
          [0.62, 0.21, 30],
          [0.38, 0.11, 340],
          [0.8, 0.145, 80],
          [0.6, 0.09, 125],
          [0.9, 0.035, 85],
        ],
      },
      dark: {
        ground: [0.22, 0.035, 340],
        side: [0.22, 0.035, 340],
        card: [0.275, 0.04, 340],
        ink: [0.95, 0.018, 85],
        accent: [0.82, 0.13, 80],
        hot: [0.68, 0.19, 32],
        blocks: [
          [0.68, 0.19, 32],
          [0.48, 0.12, 345],
          [0.8, 0.14, 80],
          [0.61, 0.085, 125],
          [0.32, 0.045, 340],
        ],
      },
    },
    metro: {
      light: {
        ground: [0.95, 0.003, 250],
        side: [0.95, 0.003, 250],
        card: [0.985, 0.002, 250],
        ink: [0.2, 0.01, 260],
        accent: [0.45, 0.2, 262],
        hot: [0.87, 0.17, 95],
        blocks: [
          [0.87, 0.17, 95],
          [0.45, 0.2, 262],
          [0.24, 0.01, 260],
          [0.74, 0.02, 250],
          [0.885, 0.005, 250],
        ],
      },
      dark: {
        ground: [0.19, 0.008, 260],
        side: [0.19, 0.008, 260],
        card: [0.245, 0.01, 260],
        ink: [0.96, 0.003, 250],
        accent: [0.76, 0.13, 255],
        hot: [0.87, 0.17, 95],
        blocks: [
          [0.87, 0.17, 95],
          [0.5, 0.19, 262],
          [0.93, 0.004, 250],
          [0.55, 0.02, 250],
          [0.3, 0.012, 260],
        ],
      },
    },
  },
  margin: {
    exercise: {
      light: {
        ground: [0.984, 0.006, 95],
        side: [0.984, 0.006, 95],
        card: [0.935, 0.105, 100],
        ink: [0.34, 0.13, 264],
        accent: [0.34, 0.13, 264],
        hot: [0.55, 0.215, 25],
        cardInk: [0.27, 0.06, 264],
        ruled: [0.84, 0.05, 240],
        margin: [0.66, 0.18, 22],
        hole: [0.8, 0.028, 250],
      },
      dark: {
        ground: [0.255, 0.045, 262],
        side: [0.255, 0.045, 262],
        card: [0.87, 0.105, 98],
        ink: [0.93, 0.025, 240],
        accent: [0.85, 0.075, 235],
        hot: [0.76, 0.145, 25],
        cardInk: [0.25, 0.05, 262],
        ruled: [0.36, 0.05, 255],
        margin: [0.62, 0.15, 20],
        hole: [0.17, 0.03, 262],
      },
    },
    legal: {
      light: {
        ground: [0.955, 0.075, 100],
        side: [0.955, 0.075, 100],
        card: [0.985, 0.012, 100],
        ink: [0.25, 0.03, 270],
        accent: [0.38, 0.12, 262],
        hot: [0.53, 0.205, 28],
        ruled: [0.83, 0.055, 215],
        margin: [0.63, 0.18, 25],
        hole: [0.62, 0.06, 65],
      },
      dark: {
        ground: [0.245, 0.022, 85],
        side: [0.245, 0.022, 85],
        card: [0.84, 0.085, 62],
        ink: [0.91, 0.075, 98],
        accent: [0.88, 0.105, 95],
        hot: [0.75, 0.15, 32],
        cardInk: [0.24, 0.03, 60],
        ruled: [0.36, 0.03, 95],
        margin: [0.6, 0.14, 28],
        hole: [0.165, 0.014, 85],
      },
    },
    pencil: {
      light: {
        ground: [0.915, 0.012, 75],
        side: [0.915, 0.012, 75],
        card: [0.975, 0.006, 75],
        ink: [0.3, 0.008, 260],
        accent: [0.3, 0.008, 260],
        hot: [0.5, 0.19, 20],
        ruled: [0.79, 0.012, 75],
        margin: [0.62, 0.15, 20],
        hole: [0.7, 0.03, 65],
      },
      dark: {
        ground: [0.265, 0.012, 165],
        side: [0.265, 0.012, 165],
        card: [0.87, 0.055, 160],
        ink: [0.94, 0.008, 120],
        accent: [0.94, 0.008, 120],
        hot: [0.87, 0.13, 95],
        cardInk: [0.24, 0.02, 165],
        ruled: [0.36, 0.014, 165],
        margin: [0.66, 0.13, 15],
        hole: [0.18, 0.01, 165],
      },
    },
  },
};

export const SCHEME_NAMES: Record<string, string> = {
  ink: say("Ink"),
  moss: say("Moss"),
  plum: say("Plum"),
  newsprint: say("Newsprint"),
  cobalt: say("Cobalt"),
  bottle: say("Bottle"),
  tower: say("Tower"),
  radar: say("Radar"),
  lamplight: say("Lamplight"),
  clear: say("Clear"),
  overcast: say("Overcast"),
  desert: say("Desert"),
  eigengrau: say("Eigengrau"),
  fog: say("Fog"),
  chalk: say("Chalk"),
  lido: say("Lido"),
  market: say("Market"),
  metro: say("Metro"),
  exercise: say("Exercise"),
  legal: say("Legal"),
  pencil: say("Pencil"),
};
