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
import { answerOf, cardKey, type Card } from "../recall/cards";
import { optionsFor } from "../recall/options";
import type { RememberStore } from "../recall/store";
import { nextAfter } from "../recall/timing";
import type { Ask, Deck, Rating } from "../recall/types";
import { Answer, Lines, Question } from "./Face";
import { Options } from "./Options";
import { useRemember } from "./useRemember";
import { nextText } from "./words";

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

/** What an answer changed, so that it can be taken back. */
export interface Given {
  card: Card;
  ask: Ask;
}

/** What was before it: the questions that were left, and how many had been looked at. */
interface Step extends Given {
  queue: readonly Card[];
  looked: number;
}

/** The question as it stands in the sets now, which an answer may have changed since this began. */
function standing(card: Card, decks: readonly Deck[]): { ask: Ask; deck: Deck } | null {
  const deck = decks.find(({ id }) => id === card.deck.id);
  const ask = deck?.items.find(({ id }) => id === card.item.id)?.asks[card.kind];
  return deck === undefined || ask === undefined ? null : { ask, deck };
}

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
  /** With the last answer that was given, which can still be taken back (`store.putBack`). */
  onDone: (looked: number, last: Given | null) => void;
}) {
  const { decks, choices } = useRemember(store);
  const [queue, setQueue] = useState(cards);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [looked, setLooked] = useState(0);
  const [before, setBefore] = useState<readonly Step[]>([]);
  /** How many steps of a list are open. */
  const [steps, setSteps] = useState(0);
  const shown = useRef<HTMLDivElement>(null);
  const card = queue[0];
  // Worked out as the question comes: an answer changes the sets, and the choice stays as it is meanwhile.
  const [all] = useState(decks);
  const options = useMemo(() => (card === undefined ? null : optionsFor(card, all)), [card, all]);

  /** What it is before it is answered or put off. */
  const kept = (): readonly Step[] => {
    const now = standing(card, store.get().decks);
    return now === null ? before : [...before, { card, ask: now.ask, queue, looked }];
  };
  const go = (rest: readonly Card[], count: number, was = before) => {
    setOpen(false);
    setChosen(null);
    setSteps(0);
    setLooked(count);
    setQueue(rest);
    setBefore(was);
    if (rest.length === 0) onDone(count, was[was.length - 1] ?? null);
  };
  const undo = () => {
    const last = before[before.length - 1];
    if (before.length === 0) return;
    store.putBack(last.card.item.id, last.card.kind, last.ask);
    go(last.queue, last.looked, before.slice(0, -1));
  };
  const again = (was = before) => {
    const rest = queue.slice(1);
    go([...rest.slice(0, AGAIN_AFTER), card, ...rest.slice(AGAIN_AFTER)], looked, was);
  };
  const rate = (rating: Rating) => {
    const was = kept();
    store.answer(card.item.id, card.kind, rating);
    if (rating === "no") again(was);
    else go(queue.slice(1), looked + 1, was);
  };
  const later = () => {
    const was = kept();
    store.later(card.item.id, card.kind);
    go(queue.slice(1), looked, was);
  };

  // The question that came takes the focus, so that a screen reader says it and the keys go on working.
  const key = card === undefined ? "" : cardKey(card);
  useEffect(() => shown.current?.focus(), [key, open, steps, chosen, choices, queue]);

  if (card === undefined) return null;
  const answer = answerOf(card);
  const right = answer[0]?.said ?? "";
  // The steps of a list come one by one, and the last of them is the whole answer.
  const isList = card.item.kind === "steps";
  const show = () => {
    if (!isList || steps + 1 >= answer.length) setOpen(true);
    else setSteps(steps + 1);
  };
  const choosing = choices && options !== null && !open;
  const missed = chosen !== null && chosen !== right;
  const choose = (option: string) => {
    setChosen(option);
    // Kept at once, as every answer: what comes after it is only the way on.
    if (option === right) return;
    setBefore(kept());
    store.answer(card.item.id, card.kind, "no");
  };
  const now = Date.now();
  const stands = standing(card, decks);
  const nextOf = (rating: Rating): string =>
    stands === null
      ? ""
      : rating === "no"
        ? say("in a moment")
        : nextText(nextAfter(stands.ask, rating, stands.deck, now), now);
  const ratings = open ? RATINGS : chosen === right ? CHOSEN_RIGHT : [];
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isElsewhere(event.target)) return;
    const onButton = event.target instanceof Element && event.target.closest("button") !== null;
    const nth = Number(event.key) - 1;
    const act = (what: () => void) => {
      event.preventDefault();
      what();
    };
    if (!onButton && (event.key === " " || event.key === "Enter")) {
      if (missed) act(() => again());
      else if (chosen !== null) act(() => rate("knew"));
      else if (!open && !choosing) act(show);
    }
    const option = choosing && chosen === null ? options[nth] : undefined;
    if (option !== undefined) act(() => choose(option));
    const rated = ratings[nth];
    if (rated !== undefined) act(() => rate(rated.rating));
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
            : "max-h-[44rem] rounded-[var(--radius)] border border-border bg-panel p-6",
        )}
      >
        <Question card={card} open={open || chosen !== null} small={small} />
        {steps > 0 && !open && <Lines lines={answer.slice(0, steps)} strong />}
        {choosing ? (
          <Options options={options} right={right} chosen={chosen} onChoose={choose} />
        ) : open ? (
          <Answer card={card} small={small} />
        ) : (
          // Where the answer comes.
          <button
            type="button"
            onClick={show}
            className={cn(
              "w-full rounded-[var(--radius-sm)] border border-dashed border-ink4 bg-surface px-3 text-sm text-ink2 hover:border-accent-text hover:text-ink",
              small ? "py-4" : "py-8",
            )}
          >
            {isList
              ? say("Click to show step {n} of {all}", { n: steps + 1, all: answer.length })
              : say("Click to show the answer")}
          </button>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {ratings.map(({ rating, label }) => (
          <Button
            key={rating}
            variant={rating === "knew" ? "primary" : "secondary"}
            aria-label={`${label}: ${nextOf(rating)}`}
            onClick={() => rate(rating)}
          >
            <span className="flex flex-col items-center leading-tight">
              {label}
              <span className="text-xs font-normal">{nextOf(rating)}</span>
            </span>
          </Button>
        ))}
        {missed && (
          <Button variant="primary" onClick={() => again()}>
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
        {before.length > 0 && chosen === null && (
          <Button variant="tertiary" title={say("Take back the last answer")} onClick={undo}>
            {say("Undo")}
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
