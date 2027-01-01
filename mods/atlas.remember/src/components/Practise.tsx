// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Going through the questions: think, press where the answer is, and say how it went; or choose it from a few. Which of
// the two it is, the person says here, and it stays so. What was forgotten comes round again in the same sitting until it
// is there. The same on the page and, smaller, on Focus.
//
// Each answer is stored as it is given, so leaving at any moment loses nothing.

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, cn } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { answerOf, cardKey, hintsOf, questionOf, type Card, type Said } from "../recall/cards";
import { optionsFor } from "../recall/options";
import type { RememberStore } from "../recall/store";
import type { Rating } from "../recall/types";
import { Options } from "./Options";
import { useRemember } from "./useRemember";

/** How many others come before what was forgotten is asked again. */
const AGAIN_AFTER = 3;

const RATINGS: readonly { rating: Rating; label: string }[] = [
  { rating: "no", label: say("Not yet") },
  { rating: "almost", label: say("Almost") },
  { rating: "knew", label: say("Knew it") },
];

/** The right one was chosen: it was known, or it was luck. */
const CHOSEN_RIGHT: typeof RATINGS = [
  { rating: "almost", label: say("I guessed") },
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
  /** In the panel on Focus, which is as tall as what is in it. */
  small?: boolean;
  onDone: (looked: number) => void;
}) {
  const { decks, choices } = useRemember(store);
  const [queue, setQueue] = useState(cards);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [looked, setLooked] = useState(0);
  const shown = useRef<HTMLDivElement>(null);
  const card = queue[0];
  // Worked out as the question comes: an answer changes the sets, and the choice stays as it is meanwhile.
  const [all] = useState(decks);
  const options = useMemo(() => (card === undefined ? null : optionsFor(card, all)), [card, all]);

  const next = (rest: readonly Card[], count: number) => {
    setOpen(false);
    setChosen(null);
    setLooked(count);
    setQueue(rest);
    if (rest.length === 0) onDone(count);
  };
  const again = () => {
    const rest = queue.slice(1);
    next([...rest.slice(0, AGAIN_AFTER), card, ...rest.slice(AGAIN_AFTER)], looked);
  };
  const rate = (rating: Rating) => {
    store.answer(card.item.id, card.kind, rating);
    if (rating === "no") again();
    else next(queue.slice(1), looked + 1);
  };
  const later = () => {
    store.later(card.item.id, card.kind);
    next(queue.slice(1), looked);
  };

  // The question that came takes the focus, so that a screen reader says it and the keys go on working.
  const key = card === undefined ? "" : cardKey(card);
  useEffect(() => shown.current?.focus(), [key, open, chosen, choices, queue]);

  if (card === undefined) return null;
  const right = answerOf(card)[0]?.said ?? "";
  const choosing = choices && options !== null && !open;
  const missed = chosen !== null && chosen !== right;
  const choose = (option: string) => {
    setChosen(option);
    // Kept at once, as every answer: what comes after it is only the way on.
    if (option !== right) store.answer(card.item.id, card.kind, "no");
  };
  const ratings = open ? RATINGS : chosen === right ? CHOSEN_RIGHT : [];
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isElsewhere(event.target)) return;
    const onButton = event.target instanceof Element && event.target.closest("button") !== null;
    const nth = Number(event.key) - 1;
    const go = (act: () => void) => {
      event.preventDefault();
      act();
    };
    if (!onButton && (event.key === " " || event.key === "Enter")) {
      if (missed) go(again);
      else if (chosen !== null) go(() => rate("knew"));
      else if (!open && !choosing) go(() => setOpen(true));
    }
    const option = choosing && chosen === null ? options[nth] : undefined;
    if (option !== undefined) go(() => choose(option));
    const rated = ratings[nth];
    if (rated !== undefined) go(() => rate(rated.rating));
  };

  return (
    <div
      className={cn("flex min-h-0 flex-col", small ? "gap-3 p-3" : "flex-1 gap-5")}
      onKeyDown={onKeyDown}
    >
      <div
        ref={shown}
        tabIndex={-1}
        aria-live="polite"
        className={cn(
          "pm-scrollbars min-h-0 space-y-4 overflow-y-auto outline-none",
          // On Focus the buttons stay in sight under a long answer: PM's box ends at 480 pixels.
          small
            ? "max-h-[24rem]"
            : "max-h-[32rem] rounded-[var(--radius)] border border-border bg-panel p-6",
        )}
      >
        <div className={small ? "space-y-1" : "space-y-4"}>
          <p className="text-xs text-ink3">{card.deck.title}</p>
          <h2
            className={cn(
              "break-words font-head font-semibold text-ink",
              small ? "text-lg" : "text-2xl",
            )}
          >
            {questionOf(card)}
          </h2>
        </div>
        <Lines lines={hintsOf(card)} strong={false} />
        {choosing ? (
          <Options options={options} right={right} chosen={chosen} onChoose={choose} />
        ) : open ? (
          <div className="border-t border-rule pt-4">
            <Lines lines={answerOf(card)} strong />
          </div>
        ) : (
          // Where the answer comes.
          <button
            type="button"
            onClick={() => setOpen(true)}
            className={cn(
              "w-full rounded-[var(--radius-sm)] border border-dashed border-ink4 bg-surface px-3 text-sm text-ink2 hover:border-accent-text hover:text-ink",
              small ? "py-4" : "py-8",
            )}
          >
            {say("Click to show the answer")}
          </button>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {ratings.map(({ rating, label }) => (
          <Button
            key={rating}
            variant={rating === "knew" ? "primary" : "secondary"}
            onClick={() => rate(rating)}
          >
            {label}
          </Button>
        ))}
        {missed && (
          <Button variant="primary" onClick={again}>
            {say("Next")}
          </Button>
        )}
        {!open && chosen === null && options !== null && (
          <Button variant="secondary" onClick={() => store.setChoices(!choices)}>
            {choices ? say("Without choices") : say("Give me choices")}
          </Button>
        )}
        {chosen === null && (
          <Button variant="tertiary" title={say("Ask this tomorrow instead")} onClick={later}>
            {say("Later")}
          </Button>
        )}
        <span className="ml-auto text-xs text-ink3">
          {sayCount(queue.length, "{n} left", "{n} left")}
        </span>
      </div>
      {!small && (
        <p className="text-xs text-ink3">
          {choosing
            ? say("With the keyboard: the number of an answer chooses it, and Space goes on.")
            : say("With the keyboard: Space shows the answer, then 1, 2 and 3 say how it went.")}
        </p>
      )}
    </div>
  );
}
