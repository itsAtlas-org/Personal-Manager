// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Going through the questions: think, look at the answer, and say how it went. What was forgotten comes round again
// in the same sitting until it is there. The same on the page and, smaller, on Focus.
//
// Each answer is stored as it is given, so leaving at any moment loses nothing.

import { useEffect, useRef, useState } from "react";
import { Button, cn } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { answerOf, cardKey, hintsOf, questionOf, type Card, type Said } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import type { Rating } from "../recall/types";

/** How many others come before what was forgotten is asked again. */
const AGAIN_AFTER = 3;

const RATINGS: readonly { rating: Rating; label: string }[] = [
  { rating: "no", label: say("Not yet") },
  { rating: "almost", label: say("Almost") },
  { rating: "knew", label: say("Knew it") },
];

const Lines = ({ lines, strong }: { lines: readonly Said[]; strong: boolean }) => (
  <dl className={cn("space-y-1", strong ? "text-base text-ink" : "text-sm text-ink2")}>
    {lines.map(({ about, said }, at) => (
      <div key={at}>
        {about !== null && <dt className="text-xs text-ink3">{about}</dt>}
        <dd className="whitespace-pre-line break-words">{said}</dd>
      </div>
    ))}
  </dl>
);

/** Typing in a box, or pressing a button with the keyboard, is no answer. */
const isElsewhere = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest("input, textarea, select, [role='dialog']") !== null;

export function Practise({
  cards,
  store,
  small = false,
  onDone,
}: {
  /** What to go through, as it was when this began: an answer changes what is due, not what is asked. */
  cards: readonly Card[];
  store: RememberStore;
  /** In the panel on Focus. */
  small?: boolean;
  onDone: (looked: number) => void;
}) {
  const [queue, setQueue] = useState(cards);
  const [open, setOpen] = useState(false);
  const [looked, setLooked] = useState(0);
  const shown = useRef<HTMLDivElement>(null);
  const card = queue[0];

  const next = (rest: readonly Card[], count: number) => {
    setOpen(false);
    setLooked(count);
    setQueue(rest);
    if (rest.length === 0) onDone(count);
  };
  const rate = (rating: Rating) => {
    store.answer(card.item.id, card.kind, rating);
    const rest = queue.slice(1);
    if (rating === "no")
      next([...rest.slice(0, AGAIN_AFTER), card, ...rest.slice(AGAIN_AFTER)], looked);
    else next(rest, looked + 1);
  };
  const later = () => {
    store.later(card.item.id, card.kind);
    next(queue.slice(1), looked);
  };

  // The question that came takes the focus, so that a screen reader says it and the keys go on working.
  const key = card === undefined ? "" : cardKey(card);
  useEffect(() => shown.current?.focus(), [key, open, queue]);

  if (card === undefined) return null;
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isElsewhere(event.target)) return;
    const onButton = event.target instanceof Element && event.target.closest("button") !== null;
    if (!open && !onButton && (event.key === " " || event.key === "Enter")) {
      event.preventDefault();
      setOpen(true);
    }
    const rated = open ? RATINGS[Number(event.key) - 1] : undefined;
    if (rated !== undefined) {
      event.preventDefault();
      rate(rated.rating);
    }
  };

  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", small ? "gap-3 p-3" : "gap-5")}
      onKeyDown={onKeyDown}
    >
      <div
        ref={shown}
        tabIndex={-1}
        aria-live="polite"
        className={cn(
          "pm-scrollbars min-h-0 flex-1 space-y-4 overflow-y-auto outline-none",
          !small && "max-h-[32rem] rounded-[var(--radius)] border border-border bg-panel p-6",
        )}
      >
        <p className="text-xs text-ink3">{card.deck.title}</p>
        <h2
          className={cn(
            "break-words font-head font-semibold text-ink",
            small ? "text-lg" : "text-2xl",
          )}
        >
          {questionOf(card)}
        </h2>
        <Lines lines={hintsOf(card)} strong={false} />
        {open && (
          <div className="border-t border-rule pt-4">
            <Lines lines={answerOf(card)} strong />
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {open ? (
          RATINGS.map(({ rating, label }) => (
            <Button
              key={rating}
              variant={rating === "knew" ? "primary" : "secondary"}
              onClick={() => rate(rating)}
            >
              {label}
            </Button>
          ))
        ) : (
          <Button variant="primary" onClick={() => setOpen(true)}>
            {say("Show the answer")}
          </Button>
        )}
        <Button variant="tertiary" title={say("Ask this tomorrow instead")} onClick={later}>
          {say("Later")}
        </Button>
        <span className="ml-auto text-xs text-ink3">
          {sayCount(queue.length, "{n} left", "{n} left")}
        </span>
      </div>
      {!small && (
        <p className="text-xs text-ink3">
          {say("With the keyboard: Space shows the answer, then 1, 2 and 3 say how it went.")}
        </p>
      )}
    </div>
  );
}
