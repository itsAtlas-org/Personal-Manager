// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rows of a card's menu that stand in for a drag (#1197): one grid square at a time, and the
// sentence said once the card has gone there. Only a menu asked for without a mouse has them.

import type { MenuItem } from "../../../../../src/kit/lib/contextMenu";
import { IS_MAC, SHIFT } from "../../../../../src/kit/lib/setupGuide";
import { stepRect, type Min, type Step } from "./grid";
import type { Rect } from "./types";
import { say } from "../../../../../src/kit/lib/words";

/** The key that moves a card, as it is written on this computer's keyboard. */
export const ALT = IS_MAC ? "⌥" : "Alt+";

/** Each step, its row in the menu, and the arrow that does it straight from the card. */
const MOVES: [Step, string, string][] = [
  ["left", say("Move left"), "←"],
  ["right", say("Move right"), "→"],
  ["up", say("Move up"), "↑"],
  ["down", say("Move down"), "↓"],
];
const RESIZES: [Step, string, string][] = [
  ["wider", say("Wider"), "→"],
  ["narrower", say("Narrower"), "←"],
  ["taller", say("Taller"), "↓"],
  ["shorter", say("Shorter"), "↑"],
];

/** What is said for a step there is no room for: which way the card can't grow or shrink. */
const NO_ROOM: Partial<Record<Step, (name: string) => string>> = {
  wider: (name) => say("{name} can’t be any wider.", { name }),
  narrower: (name) => say("{name} can’t be any narrower.", { name }),
  taller: (name) => say("{name} can’t be any taller.", { name }),
  shorter: (name) => say("{name} can’t be any shorter.", { name }),
};

export const stepKind = (step: Step): "move" | "resize" =>
  MOVES.some(([move]) => move === step) ? "move" : "resize";

/** Move and resize rows for a card at `rect` on a `cols`×`rows` board. A step with nowhere to go is
 *  greyed out. */
export function stepItems(
  rect: Rect,
  { cols, rows }: { cols: number; rows: number },
  min: Min,
  take: (kind: "move" | "resize", next: Rect) => void,
): MenuItem[] {
  const items = (kind: "move" | "resize", steps: [Step, string, string][]): MenuItem[] =>
    steps.map(([step, label, arrow]) => {
      const next = stepRect(rect, step, cols, rows, min);
      const hint = `${kind === "move" ? ALT : SHIFT}${arrow}`;
      return { label, hint, disabled: next === rect, onSelect: () => take(kind, next) };
    });
  return [...items("move", MOVES), { kind: "separator" }, ...items("resize", RESIZES)];
}

/** What is said after a step: where the card is now, or how big. */
export function stepSentence(name: string, kind: "move" | "resize", rect: Rect): string {
  return kind === "move"
    ? say("{name} moved to column {x}, row {x2}.", { name, x: rect.x + 1, x2: rect.y + 1 })
    : say("{name} is now {w} squares wide and {h} tall.", { name, w: rect.w, h: rect.h });
}

/** What is said when a key asks for a step there is no room for (the menu greys it out instead). */
export function noStepSentence(name: string, step: Step): string {
  return NO_ROOM[step]?.(name) ?? say("{name} is at the edge of the board.", { name });
}

/** Folders as the menu names them: by title, else "Folder", with a number where two share a name. */
export function folderNames(folders: readonly { title?: string }[]): string[] {
  const names = folders.map((f) => f.title?.trim() || say("Folder"));
  return names.map((name, i) => {
    if (names.filter((n) => n === name).length < 2) return name;
    return `${name} ${names.slice(0, i + 1).filter((n) => n === name).length}`;
  });
}
