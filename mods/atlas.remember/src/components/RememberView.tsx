// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page in its tab: the sets, one of them, or a sitting.

import { useState } from "react";
import { Button, Callout } from "../../../../src/kit";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { cardsOf, dueNow, type Card } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import { Home } from "./Home";
import { Practise } from "./Practise";
import { RunThrough } from "./RunThrough";
import { SetPage } from "./SetPage";
import { TakeDialog } from "./TakeDialog";
import { useRemember } from "./useRemember";

/** As much as one sitting holds: a pile of forty is where people stop. */
export const SITTING = 20;

type Place =
  | { at: "home" }
  | { at: "set"; deck: string }
  | { at: "run"; deck: string }
  | { at: "sitting"; cards: Card[]; deck: string | null; done: number | null };

export function RememberView({ store }: { store: RememberStore }) {
  const { ready, locked, decks, paper } = useRemember(store);
  // The tick moves the page on; the time itself is read new, so that what was just added is due now.
  useNowTick();
  const now = Date.now();
  const [place, setPlace] = useState<Place>({ at: "home" });
  const home = () => setPlace({ at: "home" });
  const back = (deck: string | null) =>
    setPlace(deck === null ? { at: "home" } : { at: "set", deck });

  const sit = (deck: string | null, all: boolean) => {
    const these = deck === null ? decks : decks.filter(({ id }) => id === deck);
    const cards = all ? these.flatMap(cardsOf) : dueNow(these, Date.now());
    if (cards.length > 0) {
      setPlace({ at: "sitting", cards: cards.slice(0, SITTING), deck, done: null });
    }
  };

  const page = () => {
    if (!ready) return <p className="text-sm text-ink3">{say("Opening what you remember…")}</p>;
    if (locked) {
      return (
        <Callout tone="warning" size="md">
          {say(
            "Remember couldn't read what it kept, so it has left it as it is. Open this tab again, or update Remember, to try again.",
          )}
        </Callout>
      );
    }
    if (place.at === "sitting") {
      const { deck, done } = place;
      if (done === null) {
        return (
          <>
            <Button
              variant="tertiary"
              size="sm"
              className="mb-3 self-start"
              onClick={() => back(deck)}
            >
              {say("Stop here")}
            </Button>
            <Practise
              key={place.cards.map(({ item, kind }) => item.id + kind).join()}
              cards={place.cards}
              store={store}
              onDone={(looked) => setPlace({ ...place, done: looked })}
            />
          </>
        );
      }
      const more = dueNow(
        deck === null ? decks : decks.filter(({ id }) => id === deck),
        now,
      ).length;
      return (
        <div role="status" className="space-y-4">
          <h1 className="font-head text-2xl font-semibold text-ink">
            {sayCount(done, "Done. You looked at {n} thing.", "Done. You looked at {n} things.")}
          </h1>
          <p className="text-sm text-ink3">
            {say("Each comes back just before you would forget it. Focus shows it then.")}
          </p>
          <div className="flex flex-wrap gap-2">
            {more > 0 && (
              <Button variant="primary" onClick={() => sit(deck, false)}>
                {sayCount(more, "{n} more", "{n} more")}
              </Button>
            )}
            <Button onClick={() => back(deck)}>{say("Back")}</Button>
          </div>
        </div>
      );
    }
    const deck = place.at === "home" ? undefined : decks.find(({ id }) => id === place.deck);
    if (place.at === "run" && deck !== undefined) {
      return <RunThrough deck={deck} onDone={() => back(deck.id)} />;
    }
    if (deck !== undefined) {
      return (
        <SetPage
          deck={deck}
          store={store}
          now={now}
          onBack={home}
          onPractise={(all) => sit(deck.id, all)}
          onRun={() => setPlace({ at: "run", deck: deck.id })}
        />
      );
    }
    return (
      <Home
        store={store}
        now={now}
        onOpen={(id) => setPlace({ at: "set", deck: id })}
        onPractise={() => sit(null, false)}
      />
    );
  };

  return (
    <main
      aria-label={say("Remember")}
      className="pm-scrollbars min-h-0 flex-1 overflow-y-auto"
      tabIndex={-1}
    >
      <div className="mx-auto flex min-h-full max-w-3xl flex-col p-6">{page()}</div>
      {paper !== null && (
        <TakeDialog
          paper={paper}
          onClose={store.paperDone}
          onAdd={(points) => {
            store.addPoints(paper.deck, points);
            store.paperDone();
          }}
        />
      )}
    </main>
  );
}
