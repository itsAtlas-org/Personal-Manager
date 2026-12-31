// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beside the map: who was picked, or whom a search found, and the labels with their colours.

import { Button } from "../../../../src/kit";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { YOU, labelWords, tiesOf, type Dot, type Graph, type LabelCount } from "../people/graph";
import { NEUTRAL, colourAt, type Mode } from "../people/palette";
import { DotShape, Swatch, coloursOf, type Slots } from "./DotShape";
import { nameOf, wordsOf } from "./names";

const HEADING = "text-xs font-semibold text-ink3";
const ROW =
  "flex min-h-[var(--tap-min,24px)] w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink2 hover:bg-surface";

interface Look {
  slots: Slots;
  mode: Mode;
}

/** Somebody as a row to press. */
export function PersonRow({
  dot,
  detail,
  look: { slots, mode },
  onPick,
}: {
  dot: Dot;
  detail?: string;
  look: Look;
  onPick: (id: string) => void;
}) {
  return (
    <button type="button" className={ROW} onClick={() => onPick(dot.id)}>
      <Swatch colours={coloursOf(dot, slots, mode)} hollow={dot.kind === "name"} />
      <span className="min-w-0 flex-1 break-words">{nameOf(dot)}</span>{" "}
      {detail && <span className="min-w-0 break-words text-xs text-ink3">{detail}</span>}
    </button>
  );
}

export function PersonCard({
  dot,
  graph,
  look,
  onPick,
  onOpen,
}: {
  dot: Dot;
  graph: Graph;
  look: Look;
  onPick: (id: string | null) => void;
  onOpen: (person: string) => void;
}) {
  const ties = tiesOf(dot.id, graph);
  const writtenBy = dot.kind === "name" ? ties[0]?.other : undefined;
  const record = writtenBy ?? (dot.id === YOU ? undefined : dot);
  return (
    <section aria-labelledby="picked" className="space-y-3">
      <div className="flex items-start gap-2">
        <svg aria-hidden viewBox="-12 -12 24 24" className="mt-0.5 h-6 w-6 shrink-0">
          <DotShape
            colours={coloursOf(dot, look.slots, look.mode)}
            r={9}
            line={1}
            hollow={dot.kind === "name"}
          />
        </svg>
        <h2
          id="picked"
          className="min-w-0 flex-1 break-words font-head text-lg font-semibold text-ink"
        >
          {nameOf(dot)}
        </h2>
        <Button variant="tertiary" size="xs" onClick={() => onPick(null)}>
          {say("Close")}
        </Button>
      </div>
      {dot.labels.length > 0 && (
        <p className="break-words text-xs text-ink3">{sayCommas(dot.labels.map(labelWords))}</p>
      )}
      {writtenBy && (
        <p className="text-xs text-ink3">
          {say(
            "This name is written on {name}'s record and linked to no contact. You can link it there.",
            { name: nameOf(writtenBy) },
          )}
        </p>
      )}
      <ul>
        {ties.map((tie) => (
          <li key={tie.other.id}>
            <PersonRow dot={tie.other} detail={wordsOf(tie)} look={look} onPick={onPick} />
          </li>
        ))}
      </ul>
      {record && record.id !== YOU && (
        <Button variant="secondary" size="sm" onClick={() => onOpen(record.id)}>
          {writtenBy
            ? say("Open {name} in People", { name: nameOf(writtenBy) })
            : say("Open in People")}
        </Button>
      )}
    </section>
  );
}

/** More than this aren't listed for a search: the list view has them all. */
const MOST_FOUND = 20;

export function Found({
  found,
  graph,
  look,
  onPick,
}: {
  found: ReadonlySet<string>;
  graph: Graph;
  look: Look;
  onPick: (id: string) => void;
}) {
  const dots = graph.dots.filter((dot) => found.has(dot.id));
  return (
    <section aria-labelledby="found">
      <h2 id="found" className={HEADING} aria-live="polite">
        {dots.length === 0 ? say("Nobody by that name") : say("Found")}
      </h2>
      <ul className="mt-1">
        {dots.slice(0, MOST_FOUND).map((dot) => (
          <li key={dot.id}>
            <PersonRow dot={dot} look={look} onPick={onPick} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Labels({
  labels,
  mode,
  picked,
  onPick,
}: {
  labels: readonly LabelCount[];
  mode: Mode;
  picked: string | null;
  onPick: (label: string | null) => void;
}) {
  return (
    <section aria-labelledby="labels" data-help="people-map-labels">
      <h2 id="labels" className={HEADING}>
        {say("Labels")}
      </h2>
      {labels.length === 0 ? (
        <p className="mt-1 text-xs text-ink3">
          {say("Nobody here has a label. Give people labels in People, and each gets its colour.")}
        </p>
      ) : (
        <ul className="mt-1">
          {labels.map(({ label, count, slot }) => (
            <li key={label}>
              <button
                type="button"
                aria-pressed={picked === label}
                className={`${ROW} ${picked === label ? "bg-accent-soft font-semibold text-ink" : ""}`}
                onClick={() => onPick(picked === label ? null : label)}
              >
                <Swatch colours={[slot === undefined ? NEUTRAL : colourAt(slot, mode)]} />
                <span className="min-w-0 flex-1 break-words">{labelWords(label)}</span>{" "}
                <span className="font-num text-xs text-ink3">{count}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
