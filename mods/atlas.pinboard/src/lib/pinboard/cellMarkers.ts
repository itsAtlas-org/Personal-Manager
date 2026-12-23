// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A table cell's one list marker. A Markdown cell is one line and can't hold a list, so the marker is
// plain text at the cell's start ("[ ] x", "[x] x", "• x", "1. x"): an older Pinboard, the vault copy
// and the document reader show it as typed and lose nothing. Only the rich editor draws the box as
// something to tick. Pure; shared by the rich editor, the Markdown editor and "To tasks".

export type CellMarkerKind = "bullet" | "number" | "checkbox";

/** A cell's box: group 1 is the mark inside it, group 2 the space after it, kept as typed. */
export const CELL_BOX_RE = /^\[([ xX])\](\s+|$)/;

const MARKERS: [CellMarkerKind, RegExp][] = [
  ["checkbox", CELL_BOX_RE],
  ["bullet", /^•(\s+|$)/],
  ["number", /^\d+\.(\s+|$)/],
];

/** Whether the leading numbers of these cells are a numbering of ours: every cell with something in
 *  it starts with one, and they count 1, 2, 3… in order. Otherwise a number is the user's own text
 *  ("2024. Budget"), which no button may take away. */
export function countsFromOne(cells: string[]): boolean {
  const filled = cells.filter((text) => text !== "");
  return (
    filled.length > 0 && filled.every((text, i) => new RegExp(`^${i + 1}\\.(\\s|$)`).test(text))
  );
}

/** The marker a cell's text starts with, and how many characters it takes, or null. `numbered` says
 *  whether a leading number is a marker here (`countsFromOne`). The text is the Markdown, where a
 *  link or bold label starts with its own delimiter and so never reads as a marker. */
export function cellMarker(
  text: string,
  numbered: boolean,
): { kind: CellMarkerKind; length: number } | null {
  for (const [kind, re] of MARKERS) {
    if (kind === "number" && !numbered) continue;
    const m = re.exec(text);
    if (m) return { kind, length: m[0].length };
  }
  return null;
}

/** The marker written for `kind`; `n` is a numbered cell's place in the selection. */
export function cellMarkerText(kind: CellMarkerKind, n = 1): string {
  if (kind === "checkbox") return "[ ] ";
  return kind === "bullet" ? "• " : `${n}. `;
}
