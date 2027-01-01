// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Building flashcards: a shape, its boxes, and the card beside them as it will be asked. Saving leaves the boxes empty
// for the next one.

import { useRef, useState } from "react";
import { Button, SegmentedControl } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { kindsOf, withAsks } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import type { Deck, Item } from "../recall/types";
import { draftOf, NOTHING, type Shape, type Written } from "../recall/write";
import { AddBar } from "./AddBar";
import { CardFields } from "./CardFields";
import { Answer, Question } from "./Face";
import { ItemList } from "./ItemList";
import { SetChoice, useChosenSet } from "./SetChoice";
import { useRemember } from "./useRemember";

/** The card as it is asked, turned over by a press. */
function Preview({ written, deck }: { written: Written; deck: Deck | undefined }) {
  const [side, setSide] = useState(0);
  const draft = draftOf(written);
  if (draft === null) {
    return (
      <p className="rounded-[var(--radius)] border border-dashed border-ink4 p-6 text-sm text-ink3">
        {say("Your card shows here as you write it.")}
      </p>
    );
  }
  const base = { id: "", by: "person" as const, stopped: false, added: 0, asks: {} };
  const item = withAsks({ ...base, ...draft } as Item, 0);
  const title = deck?.title ?? say("In general");
  const all: Deck = {
    ...{ id: "", when: null, link: null, keep: false, perDay: 1, items: [], ...deck },
    title,
  };
  const kinds = kindsOf(item);
  const at = side % (kinds.length * 2);
  const card = { deck: all, item, kind: kinds[Math.floor(at / 2)] };
  const open = at % 2 === 1;
  return (
    <div className="space-y-2">
      <div className="relative min-h-48 space-y-4 rounded-[var(--radius)] border border-border bg-panel p-6">
        <Question card={card} open={open} small />
        {open && <Answer card={card} small />}
        <button
          type="button"
          aria-label={say("Turn the card over")}
          onClick={() => setSide(at + 1)}
          className="absolute inset-0 rounded-[var(--radius)] border border-transparent hover:border-accent-text"
        />
      </div>
      <p className="text-xs text-ink3">
        {say("Press the card to turn it over.")}{" "}
        {kinds.length > 1 &&
          sayCount(kinds.length, "It asks {n} question.", "It asks {n} questions.")}
      </p>
    </div>
  );
}

export function CardsPage({
  store,
  now,
  into,
  onInto,
  onEditPicture,
}: {
  store: RememberStore;
  now: number;
  into: string | null;
  onInto: (deck: string) => void;
  onEditPicture: (item: Item) => void;
}) {
  const { decks } = useRemember(store);
  const deck = useChosenSet(decks, into, now);
  const [written, setWritten] = useState(NOTHING);
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const save = () => {
    const draft = draftOf(written);
    setTried(draft === null);
    if (draft === null || !store.addCard(deck?.id ?? null, draft)) return;
    setSaved(saved + 1);
    setWritten({ ...NOTHING, shape: written.shape, both: written.both });
    form.current?.querySelector("textarea")?.focus();
  };
  const cards = (deck?.items ?? []).filter(
    ({ kind }) => kind === "point" || kind === "gap" || kind === "steps",
  );
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-head text-2xl font-semibold text-ink">{say("Flashcards")}</h1>
        <SetChoice store={store} decks={decks} chosen={deck} now={now} onChange={onInto} />
      </div>
      <div className="grid gap-8 md:grid-cols-2">
        <form
          ref={form}
          noValidate
          data-help="remember-cards"
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            save();
          }}
        >
          <SegmentedControl<Shape>
            ariaLabel={say("What kind of card")}
            value={written.shape}
            onChange={(shape) => {
              setTried(false);
              setWritten({ ...written, shape });
            }}
            options={[
              { value: "point", label: say("Question and answer") },
              { value: "gap", label: say("Fill the gap") },
              { value: "steps", label: say("A list in order") },
            ]}
          />
          <CardFields written={written} onChange={setWritten} tried={tried} />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" type="submit">
              {say("Save and write the next")}
            </Button>
            <span role="status" className="text-xs text-ink3">
              {saved > 0
                ? sayCount(saved, "{n} card added", "{n} cards added")
                : say("With the keyboard: Ctrl and Enter, or Command and Enter on a Mac.")}
            </span>
          </div>
        </form>
        <div className="min-w-0">
          <Preview key={`${written.shape} ${saved}`} written={written} deck={deck} />
        </div>
      </div>
      <div className="space-y-2">
        <p className="text-sm text-ink2">{say("Or bring in what you have:")}</p>
        <AddBar store={store} into={deck?.id ?? null} bring />
      </div>
      {deck !== undefined && cards.length > 0 && (
        <ItemList
          title={sayCount(cards.length, "{n} card in this set", "{n} cards in this set")}
          deck={deck}
          items={cards}
          store={store}
          now={now}
          onEditPicture={onEditPicture}
        />
      )}
    </div>
  );
}
