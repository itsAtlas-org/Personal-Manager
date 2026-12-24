// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rows of a card's menu that stand in for a drag (#1197): one grid square at a time, and the
// sentence said once the card has gone there. Only a menu asked for without a mouse has them.

import type { MenuItem } from "../../../../../src/kit/lib/contextMenu";
import { stepRect, type Min, type Step } from "./grid";
import type { Rect } from "./types";

const MOVES: [Step, string][] = [
  ["left", "Move left"],
  ["right", "Move right"],
  ["up", "Move up"],
  ["down", "Move down"],
];
const RESIZES: [Step, string][] = [
  ["wider", "Wider"],
  ["narrower", "Narrower"],
  ["taller", "Taller"],
  ["shorter", "Shorter"],
];

/** Move and resize rows for a card at `rect` on a `cols`×`rows` board. A step with nowhere to go is
 *  greyed out. */
export function stepItems(
  rect: Rect,
  { cols, rows }: { cols: number; rows: number },
  min: Min,
  take: (kind: "move" | "resize", next: Rect) => void,
): MenuItem[] {
  const items = (kind: "move" | "resize", steps: [Step, string][]): MenuItem[] =>
    steps.map(([step, label]) => {
      const next = stepRect(rect, step, cols, rows, min);
      return { label, disabled: next === rect, onSelect: () => take(kind, next) };
    });
  return [...items("move", MOVES), { kind: "separator" }, ...items("resize", RESIZES)];
}

/** What is said after a step: where the card is now, or how big. */
export function stepSentence(name: string, kind: "move" | "resize", rect: Rect): string {
  return kind === "move"
    ? `${name} moved to column ${rect.x + 1}, row ${rect.y + 1}.`
    : `${name} is now ${rect.w} squares wide and ${rect.h} tall.`;
}

/** Folders as the menu names them: by title, else "Folder", with a number where two share a name. */
export function folderNames(folders: readonly { title?: string }[]): string[] {
  const names = folders.map((f) => f.title?.trim() || "Folder");
  return names.map((name, i) => {
    if (names.filter((n) => n === name).length < 2) return name;
    return `${name} ${names.slice(0, i + 1).filter((n) => n === name).length}`;
  });
}
