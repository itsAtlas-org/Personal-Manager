// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map in words: everybody by name, each with whom they know. It says all the map says.

import { say } from "../../../../src/kit/lib/words";
import { compareNames, labelWords, tiesOf, type Graph } from "../people/graph";
import type { Mode } from "../people/palette";
import { Swatch, coloursOf, type Slots } from "./DotShape";
import { nameOf, sentenceOf } from "./names";

export function PeopleList({
  graph,
  slots,
  mode,
  found,
  onPick,
}: {
  graph: Graph;
  slots: Slots;
  mode: Mode;
  found: ReadonlySet<string> | null;
  onPick: (id: string) => void;
}) {
  const dots = graph.dots
    .filter((dot) => found === null || found.has(dot.id))
    .sort(
      (a, b) =>
        Number(b.kind === "you") - Number(a.kind === "you") || compareNames(nameOf(a), nameOf(b)),
    );
  if (dots.length === 0)
    return <p className="p-4 text-sm text-ink3">{say("Nobody by that name")}</p>;
  return (
    <ul aria-label={say("Who knows whom")} className="divide-y divide-rule px-4">
      {dots.map((dot) => (
        <li key={dot.id} className="py-2">
          <button
            type="button"
            className="flex min-h-[var(--tap-min,24px)] items-center gap-2 text-left text-sm font-medium text-ink hover:underline"
            onClick={() => onPick(dot.id)}
          >
            <Swatch colours={coloursOf(dot, slots, mode)} hollow={dot.kind === "name"} />
            {nameOf(dot)}
          </button>
          {dot.labels.length > 0 && (
            <p className="pl-[1.375rem] text-xs text-ink3">
              {dot.labels.map(labelWords).join(" · ")}
            </p>
          )}
          <ul className="flex flex-wrap gap-x-4 pl-[1.375rem] text-sm text-ink2">
            {tiesOf(dot.id, graph).map((tie) => (
              <li key={tie.other.id} className="break-words">
                {sentenceOf(tie)}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
