// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One set: what is in it, when each thing comes next, and the ways to go through it.

import { useState } from "react";
import { Button, ConfirmDialog } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { cardsOf, progressOf, timed } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import type { Deck, Item } from "../recall/types";
import { pointsOf, stopsOf } from "../recall/walk";
import { AddBar } from "./AddBar";
import { DeckDialog } from "./DeckDialog";
import { ItemList } from "./ItemList";
import { useRemember } from "./useRemember";
import { whenText } from "./words";

export function SetPage({
  deck,
  store,
  now,
  onBack,
  onPractise,
  onRun,
  onWalk,
  onEditPicture,
}: {
  deck: Deck;
  store: RememberStore;
  now: number;
  onBack: () => void;
  /** Everything in it, or only what is due. */
  onPractise: (all: boolean) => void;
  onRun: () => void;
  onWalk: () => void;
  onEditPicture: (item: Item) => void;
}) {
  const { coming } = useRemember(store);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const close = () => setEditing(false);

  const times = timed([deck], now);
  const due = times.filter((one) => one.due <= now).length;
  const { sure, all } = progressOf(deck);
  const of = (...kinds: Item["kind"][]) => deck.items.filter(({ kind }) => kinds.includes(kind));
  const groups: [string, Item[]][] = [
    [say("People"), of("person")],
    [say("Things to know"), of("point", "gap", "steps")],
    [say("Pictures with hidden parts"), of("hidden")],
    [say("Days"), of("date")],
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Button variant="tertiary" size="sm" onClick={onBack}>
          {say("Back to all sets")}
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="break-words font-head text-2xl font-semibold text-ink">{deck.title}</h1>
            <p className="text-sm text-ink3">
              {[whenText(deck), all === 0 ? "" : say("{sure} of {all} sit well", { sure, all })]
                .filter((text) => text !== "")
                .join(" · ")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEditing(true)}>
              {say("Change")}
            </Button>
            <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
              {say("Delete")}
            </Button>
          </div>
        </div>
        {cardsOf(deck).length > 0 && (
          <div data-help="remember-quiz" className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onPractise(due === 0)}>
              {due > 0
                ? sayCount(due, "Go through {n} question", "Go through {n} questions")
                : say("Go through all of it")}
            </Button>
            {pointsOf(deck).length > 1 && (
              <Button onClick={onRun}>{say("Run through it aloud")}</Button>
            )}
            {stopsOf(deck).length > 1 && (
              <Button onClick={onWalk}>{say("Walk it in your head")}</Button>
            )}
          </div>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-sm text-ink2">{say("Add to it:")}</p>
        <AddBar store={store} into={deck.id} />
      </div>
      <div data-help="remember-assistant" className="space-y-6">
        {groups
          .filter(([, items]) => items.length > 0)
          .map(([title, items]) => (
            <ItemList
              key={title}
              title={title}
              deck={deck}
              items={items}
              store={store}
              now={now}
              onEditPicture={onEditPicture}
            />
          ))}
      </div>
      {editing && (
        <DeckDialog
          deck={deck}
          coming={coming}
          onClose={close}
          onSave={(draft) => {
            store.editDeck(deck.id, draft);
            close();
          }}
        />
      )}
      <ConfirmDialog
        open={deleting}
        danger
        title={say("Delete {title}?", { title: deck.title })}
        confirmLabel={say("Delete")}
        onClose={() => setDeleting(false)}
        onConfirm={() => {
          setDeleting(false);
          onBack();
          store.removeDeck(deck.id);
        }}
      >
        {say(
          "What is in it goes too, and it can't be brought back. Your contacts, documents and calendar stay as they are.",
        )}
      </ConfirmDialog>
    </div>
  );
}
