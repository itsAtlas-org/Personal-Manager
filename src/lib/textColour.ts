// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours a document's words can have, and how they are drawn. A document says a colour as `#rrggbb`,
// chosen for white paper; PM's pages are cream, dark and everything between. So a colour of the text is
// drawn as its hue in a middle lightness, mixed with the page's own ink by the stylesheet
// (`.pm-text-colour`), which can be read on all of them. It also means that no document can hide words
// by giving them the colour of the page. A highlight is drawn as it is, with black or white words on it.

import { hexLuminance, lchHex, oklabLCH } from "../kit/design/oklab";
import { say } from "../kit/lib/words";

/** `#rrggbb`, whichever of the two lengths it was written in; null for anything else. */
export function hexColour(value: string): string | null {
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[0].toLowerCase();
  if (!hex) return null;
  return hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
}

/** What `<mark>` without a colour of its own is drawn in. */
export const HIGHLIGHT = "#fff176";

/** The colours the editor offers. Any other a document has is kept and drawn. */
export const TEXT_COLOURS: readonly { name: string; hex: string }[] = [
  { name: say("Grey"), hex: "#5f6368" },
  { name: say("Red"), hex: "#c5221f" },
  { name: say("Orange"), hex: "#c26401" },
  { name: say("Gold"), hex: "#947600" },
  { name: say("Green"), hex: "#188038" },
  { name: say("Teal"), hex: "#007b83" },
  { name: say("Blue"), hex: "#1967d2" },
  { name: say("Purple"), hex: "#8430ce" },
  { name: say("Pink"), hex: "#b80672" },
];
export const HIGHLIGHTS: readonly { name: string; hex: string | null }[] = [
  { name: say("Yellow"), hex: null },
  { name: say("Orange"), hex: "#fdc69c" },
  { name: say("Red"), hex: "#f6aea9" },
  { name: say("Pink"), hex: "#fba9d6" },
  { name: say("Purple"), hex: "#d7aefb" },
  { name: say("Blue"), hex: "#aecbfa" },
  { name: say("Teal"), hex: "#a1e4f2" },
  { name: say("Green"), hex: "#a8dab5" },
  { name: say("Grey"), hex: "#dadce0" },
];

/** The middle: as far from a white page as from a black one. */
const MIDDLE = [0.16, 0.2] as const;

/** The colour to mix with the page's ink, or null for one that is the ink: black, and white. */
export function shownColour(hex: string): string | null {
  const { L, C, H } = oklabLCH(hex);
  if (C < 0.03 && (L < 0.32 || L > 0.93)) return null;
  const light = hexLuminance(hex);
  if (light >= MIDDLE[0] && light <= MIDDLE[1]) return hex;
  let [low, high] = [0, 1];
  let shown = hex;
  for (let i = 0; i < 12; i++) {
    const mid = (low + high) / 2;
    shown = lchHex([mid, C, H]);
    const now = hexLuminance(shown);
    if (now < MIDDLE[0]) low = mid;
    else if (now > MIDDLE[1]) high = mid;
    else break;
  }
  return shown;
}

/** Black or white: which one can be read on `hex`. */
export const inkOn = (hex: string): string => (hexLuminance(hex) > 0.18 ? "#14131a" : "#ffffff");

type Vars = Record<`--pm-${string}`, string>;

/** What `.pm-text-colour` needs, and `.pm-highlight`. Put on the element one by one: PM's content security
 *  policy lets no document bring a style of its own. */
export function textColourVars(hex: string): Vars {
  const shown = shownColour(hex);
  return shown ? { "--pm-words": shown } : { "--pm-words": "var(--ink)" };
}
export function highlightVars(hex: string | null): Vars {
  const on = hex ?? HIGHLIGHT;
  return { "--pm-behind": on, "--pm-on": inkOn(on) };
}
