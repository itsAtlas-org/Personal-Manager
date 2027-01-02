// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page in its tab: what there is today, the pages where things are made, one set, or a sitting.

import { useLayoutEffect, useRef, useState } from "react";
import { Button, Callout, cn } from "../../../../src/kit";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { cardsOf, dueNow, type Card } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import type { Hidden, Item } from "../recall/types";
import { CardsPage } from "./CardsPage";
import { Home } from "./Home";
import { PicturePage } from "./PicturePage";
import { Practise, type Given } from "./Practise";
import { RunThrough } from "./RunThrough";
import { SetPage } from "./SetPage";
import { TakeDialog } from "./TakeDialog";
import { useRemember } from "./useRemember";
import { WalkPage } from "./WalkPage";

/** As much as one sitting holds: a pile of forty is where people stop. */
export const SITTING = 20;

type Place =
  | { at: "home" }
  | { at: "cards" }
  | { at: "walks" }
  /** With the picture that is being changed, and the set to go back to after. */
  | { at: "pictures"; item: Hidden | null; from: string | null }
  | { at: "set"; deck: string }
  | { at: "run"; deck: string; walk: boolean }
  | {
      at: "sitting";
      cards: Card[];
      deck: string | null;
      done: number | null;
      last: Given | null;
    };

const PAGES = [
  { at: "home", label: say("Today") },
  { at: "cards", label: say("Flashcards") },
  { at: "pictures", label: say("Pictures") },
  { at: "walks", label: say("Memory walk") },
] as const;

const goTo = (at: (typeof PAGES)[number]["at"]): Place =>
  at === "pictures" ? { at, item: null, from: null } : { at };

export function RememberView({ store }: { store: RememberStore }) {
  const { ready, locked, decks, paper } = useRemember(store);
  // The tick moves the page on; the time itself is read new, so that what was just added is due now.
  useNowTick();
  const now = Date.now();
  const [place, setPlace] = useState<Place>({ at: "home" });
  // Each page begins at its top, however far down the one before it was.
  const page = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (page.current !== null) page.current.scrollTop = 0;
  }, [place]);
  /** The set that what is made goes into, on every page. */
  const [into, setInto] = useState<string | null>(null);
  const home = () => setPlace({ at: "home" });
  const editPicture = (from: string | null) => (item: Item | null) => {
    if (item === null) setPlace(from === null ? goTo("pictures") : { at: "set", deck: from });
    else if (item.kind === "hidden") setPlace({ at: "pictures", item, from });
  };
  const back = (deck: string | null) =>
    setPlace(deck === null ? { at: "home" } : { at: "set", deck });

  const sit = (deck: string | null, all: boolean, most = SITTING) => {
    const these = deck === null ? decks : decks.filter(({ id }) => id === deck);
    const cards = all ? these.flatMap(cardsOf) : dueNow(these, Date.now());
    if (cards.length > 0) {
      setPlace({ at: "sitting", cards: cards.slice(0, most), deck, done: null, last: null });
    }
  };

  const shown = () => {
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
      const { deck, done, last } = place;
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
              onDone={(looked, last) => setPlace({ ...place, done: looked, last })}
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
            {last !== null && (
              <Button
                variant="tertiary"
                onClick={() => {
                  store.putBack(last.card.item.id, last.card.kind, last.ask);
                  setPlace({ ...place, cards: [last.card], done: null, last: null });
                }}
              >
                {say("Take back the last answer")}
              </Button>
            )}
          </div>
        </div>
      );
    }
    if (place.at === "cards") {
      return (
        <CardsPage
          store={store}
          now={now}
          into={into}
          onInto={setInto}
          onEditPicture={editPicture(null)}
        />
      );
    }
    if (place.at === "walks") {
      return (
        <WalkPage
          store={store}
          now={now}
          into={into}
          onInto={setInto}
          onWalk={(deck) => setPlace({ at: "run", deck, walk: true })}
        />
      );
    }
    if (place.at === "pictures") {
      return (
        <PicturePage
          key={place.item?.id ?? ""}
          store={store}
          now={now}
          into={into}
          item={place.item}
          onInto={setInto}
          onEdit={editPicture(place.from)}
        />
      );
    }
    const deck = place.at === "home" ? undefined : decks.find(({ id }) => id === place.deck);
    if (place.at === "run" && deck !== undefined) {
      return <RunThrough deck={deck} walk={place.walk} onDone={() => back(deck.id)} />;
    }
    if (deck !== undefined) {
      return (
        <SetPage
          deck={deck}
          store={store}
          now={now}
          onBack={home}
          onPractise={(all) => sit(deck.id, all)}
          onRun={() => setPlace({ at: "run", deck: deck.id, walk: false })}
          onWalk={() => setPlace({ at: "run", deck: deck.id, walk: true })}
          onEditPicture={editPicture(deck.id)}
        />
      );
    }
    return (
      <Home
        store={store}
        now={now}
        onOpen={(id) => setPlace({ at: "set", deck: id })}
        onPractise={(most) => sit(null, false, most)}
        into={into}
        onInto={setInto}
        onEditPicture={editPicture(null)}
      />
    );
  };

  // While questions are asked, there is nothing beside them.
  const isOpen =
    ready && !locked && place.at !== "run" && (place.at !== "sitting" || place.done !== null);

  return (
    <main
      ref={page}
      aria-label={say("Remember")}
      className="pm-scrollbars min-h-0 flex-1 overflow-y-auto"
      tabIndex={-1}
    >
      <div
        className={cn(
          "mx-auto flex min-h-full flex-col gap-6 p-6",
          place.at === "sitting" || place.at === "run" ? "max-w-3xl" : "max-w-5xl",
        )}
      >
        {isOpen && (
          <nav aria-label={say("Remember")} className="flex flex-wrap gap-1">
            {PAGES.map(({ at, label }) => (
              <Button
                key={at}
                variant={at === place.at ? "secondary" : "tertiary"}
                aria-current={at === place.at ? "page" : undefined}
                onClick={() => setPlace(goTo(at))}
              >
                {label}
              </Button>
            ))}
          </nav>
        )}
        <div className="flex min-h-0 flex-1 flex-col">{shown()}</div>
      </div>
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
