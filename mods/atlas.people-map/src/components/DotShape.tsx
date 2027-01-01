// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A dot as it is drawn: filled in the colours of somebody's labels, split when they have more than one,
// hollow for a name that is only typed, and in PM's accent for the person themselves. The edge is a neutral
// line that is seen on every background, so a pale colour is still a dot.

import { colourAt, NEUTRAL, type Mode } from "../people/palette";
import type { Dot } from "../people/graph";

/** Where a label's colour is, for those that have one of their own. */
export type Slots = ReadonlyMap<string, number>;

/** A dot is split into three at the most: more can't be told apart at its size. */
const PARTS = 3;

export function coloursOf(dot: Dot, slots: Slots, mode: Mode): string[] {
  if (dot.kind === "you") return ["var(--accent)"];
  const own = dot.labels
    .map((label) => slots.get(label))
    .filter((slot) => slot !== undefined)
    .sort((a, b) => a - b)
    .slice(0, PARTS);
  return own.length === 0 ? [NEUTRAL] : own.map((slot) => colourAt(slot, mode));
}

/** One of `of` equal parts of a circle, from the top round to the right. */
function part(r: number, n: number, of: number): string {
  const at = (share: number) => {
    const turn = 2 * Math.PI * share - Math.PI / 2;
    return `${(r * Math.cos(turn)).toFixed(2)} ${(r * Math.sin(turn)).toFixed(2)}`;
  };
  return `M0 0L${at(n / of)}A${r} ${r} 0 ${of === 1 ? 1 : 0} 1 ${at((n + 1) / of)}Z`;
}

export function DotShape({
  colours,
  r,
  line,
  hollow = false,
}: {
  colours: readonly string[];
  r: number;
  /** How wide its edge is. */
  line: number;
  hollow?: boolean;
}) {
  if (hollow) {
    return (
      <circle
        r={r}
        fill="var(--bg)"
        stroke="var(--ink3)"
        strokeWidth={line * 1.4}
        strokeDasharray={`${line * 2.5} ${line * 1.8}`}
      />
    );
  }
  return (
    <>
      {/* The page's colour round it, so that lines end before the dot. */}
      <circle r={r + 2 * line} fill="var(--bg)" />
      {colours.length > 1 ? (
        colours.map((colour, n) => <path key={n} d={part(r, n, colours.length)} fill={colour} />)
      ) : (
        <circle r={r} fill={colours[0]} />
      )}
      <circle r={r} fill="none" stroke="var(--ink3)" strokeWidth={line} />
    </>
  );
}

/** The same dot beside a word. */
export function Swatch({ colours, hollow }: { colours: readonly string[]; hollow?: boolean }) {
  return (
    <svg aria-hidden viewBox="-8 -8 16 16" className="h-3.5 w-3.5 shrink-0">
      <DotShape colours={colours} r={5.5} line={1} hollow={hollow} />
    </svg>
  );
}
