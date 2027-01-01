// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A set on the first page: how it stands as one bar, the same in words, and the way in.

import { Button } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { progressOf } from "../recall/cards";
import type { Deck } from "../recall/types";
import { whenText } from "./words";

/** From what sits to what is new: one colour that fades into the card, so the order shows without knowing the
 *  colours, in every look. */
export const PARTS = [
  { part: "sure", fill: "bg-accent", label: say("sits well") },
  {
    part: "some",
    fill: "bg-[color-mix(in_oklab,var(--accent)_55%,var(--panel))]",
    label: say("on the way"),
  },
  { part: "none", fill: "bg-[color-mix(in_oklab,var(--ink)_16%,var(--panel))]", label: say("new") },
] as const;

export const Legend = () => (
  <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2">
    {PARTS.map(({ part, fill, label }) => (
      <li key={part} className="flex items-center gap-1.5">
        <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-[3px] ${fill}`} />
        {label}
      </li>
    ))}
  </ul>
);

export function SetCard({
  deck,
  waiting,
  onOpen,
}: {
  deck: Deck;
  /** How many questions of it are due now. */
  waiting: number;
  onOpen: () => void;
}) {
  const progress = progressOf(deck);
  const { sure, some, none, all } = progress;
  const when = whenText(deck);
  return (
    <li className="flex flex-col gap-3 rounded-[var(--radius)] border border-border bg-panel p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 break-words font-head text-base font-semibold text-ink">
          {deck.title}
        </h3>
        {when !== "" && <span className="shrink-0 text-xs text-ink3">{when}</span>}
      </div>
      {all === 0 ? (
        <p className="text-xs text-ink3">{say("Empty")}</p>
      ) : (
        <div className="space-y-1.5">
          <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-[4px]">
            {PARTS.map(
              ({ part, fill }) =>
                progress[part] > 0 && (
                  <span
                    key={part}
                    style={{ flexGrow: progress[part] }}
                    className={`min-w-1 ${fill}`}
                  />
                ),
            )}
          </div>
          <p className="text-xs text-ink2">
            {[
              sayCount(sure, "{n} sits well", "{n} sit well"),
              sayCount(some, "{n} on the way", "{n} on the way"),
              sayCount(none, "{n} new", "{n} new"),
            ].join(" · ")}
          </p>
        </div>
      )}
      <div className="mt-auto flex items-center justify-between gap-3">
        <span className="text-xs text-ink2">
          {waiting > 0 && sayCount(waiting, "{n} to look at", "{n} to look at")}
        </span>
        <Button size="sm" aria-label={say("Open {title}", { title: deck.title })} onClick={onOpen}>
          {say("Open")}
        </Button>
      </div>
    </li>
  );
}
