// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A talk, point by point and in order: say it aloud, then look at what was written. Nothing is counted here; it is a
// rehearsal, with a clock.

import { useEffect, useState } from "react";
import { Button } from "../../../../src/kit";
import { formatElapsed } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import type { Deck, Point } from "../recall/types";

export const pointsOf = (deck: Deck): Point[] =>
  deck.items.filter((item): item is Point => item.kind === "point");

const useElapsed = (running: boolean): number => {
  const [began] = useState(() => Date.now());
  const [now, setNow] = useState(began);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now - began;
};

export function RunThrough({ deck, onDone }: { deck: Deck; onDone: () => void }) {
  const [points] = useState(() => pointsOf(deck));
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const elapsed = useElapsed(at < points.length);
  const go = (to: number) => {
    setOpen(false);
    setAt(to);
  };
  const point = points[at];
  const time = formatElapsed(elapsed);

  if (point === undefined) {
    return (
      <div className="space-y-4">
        <p className="text-base text-ink">{say("That was all of it, in {time}.", { time })}</p>
        <Button variant="primary" onClick={onDone}>
          {say("Back to the set")}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div
        aria-live="polite"
        className="pm-scrollbars max-h-[32rem] min-h-0 flex-1 space-y-4 overflow-y-auto rounded-[var(--radius)] border border-border bg-panel p-6"
      >
        <p className="text-xs text-ink3">
          {say("Point {n} of {all}", { n: at + 1, all: points.length })}
        </p>
        <h2 className="break-words font-head text-2xl font-semibold text-ink">{point.front}</h2>
        {open && (
          <p className="whitespace-pre-line break-words border-t border-rule pt-4 text-base text-ink">
            {point.back}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => go(at + 1)}>
          {at + 1 === points.length ? say("Finish") : say("Next point")}
        </Button>
        {point.back !== "" && !open && (
          <Button onClick={() => setOpen(true)}>{say("Show what I wrote")}</Button>
        )}
        {at > 0 && (
          <Button variant="tertiary" onClick={() => go(at - 1)}>
            {say("Back")}
          </Button>
        )}
        <span role="timer" className="ml-auto font-num text-sm text-ink3">
          {time}
        </span>
      </div>
    </div>
  );
}
