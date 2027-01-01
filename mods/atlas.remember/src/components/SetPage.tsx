// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One set: what is in it, when each thing comes next, and the ways to go through it.

import { useState } from "react";
import { Button, ConfirmDialog } from "../../../../src/kit";
import { factWords, partialDay } from "../../../../src/kit/peoplePick";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { askOf, cardsOf, progressOf, timed } from "../recall/cards";
import type { RememberStore } from "../recall/store";
import { isAsked } from "../recall/timing";
import type { Deck, Item } from "../recall/types";
import { AddBar } from "./AddBar";
import { DeckDialog } from "./DeckDialog";
import { Group, Row } from "./Group";
import { DateDialog, PersonDialog, PointDialog } from "./ItemDialog";
import { pointsOf } from "./RunThrough";
import { useRemember } from "./useRemember";
import { inOneLine, nextText, whenText } from "./words";

const titleOf = (item: Item): string =>
  item.kind === "person" ? item.name : item.kind === "point" ? item.front : item.what;

function aboutOf(item: Item): string {
  if (item.kind === "point") return inOneLine(item.back);
  if (item.kind === "date") {
    const on = partialDay(item.on);
    return item.yearly ? say("{day}, every year", { day: on }) : on;
  }
  return [...item.facts.map((fact) => factWords(fact).said), item.note]
    .filter((said) => said !== "")
    .join(" · ");
}

export function SetPage({
  deck,
  store,
  now,
  onBack,
  onPractise,
  onRun,
}: {
  deck: Deck;
  store: RememberStore;
  now: number;
  onBack: () => void;
  /** Everything in it, or only what is due. */
  onPractise: (all: boolean) => void;
  onRun: () => void;
}) {
  const { coming } = useRemember(store);
  const [editing, setEditing] = useState<Item | "set" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const close = () => setEditing(null);

  const times = timed([deck], now);
  const due = times.filter((one) => one.due <= now).length;
  const nextOf = (item: Item): string => {
    if (item.stopped || !isAsked(deck, now)) return say("Not asked");
    const next = times.find(({ card }) => card.item.id === item.id);
    if (next !== undefined) return say("Next: {when}", { when: nextText(next.due, now) });
    return item.kind === "person" ? say("Write something about them first") : "";
  };
  const { sure, all } = progressOf(deck);
  const groups: [string, Item[]][] = [
    [say("People"), deck.items.filter(({ kind }) => kind === "person")],
    [say("Things to know"), deck.items.filter(({ kind }) => kind === "point")],
    [say("Days"), deck.items.filter(({ kind }) => kind === "date")],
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
            <Button size="sm" onClick={() => setEditing("set")}>
              {say("Change")}
            </Button>
            <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
              {say("Delete")}
            </Button>
          </div>
        </div>
        {cardsOf(deck).some((card) => askOf(card) !== undefined) && (
          <div data-help="remember-quiz" className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => onPractise(due === 0)}>
              {due > 0
                ? sayCount(due, "Go through {n} question", "Go through {n} questions")
                : say("Go through all of it")}
            </Button>
            {pointsOf(deck).length > 1 && (
              <Button onClick={onRun}>{say("Run through it aloud")}</Button>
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
            <Group key={title} title={title}>
              {items.map((item) => (
                <Row
                  key={item.id}
                  title={titleOf(item)}
                  about={
                    <>
                      <span className="block whitespace-pre-line">{aboutOf(item)}</span>
                      <span className="block">{nextOf(item)}</span>
                    </>
                  }
                >
                  <Button
                    size="sm"
                    aria-label={say("Change {name}", { name: titleOf(item) })}
                    onClick={() => setEditing(item)}
                  >
                    {say("Change")}
                  </Button>
                </Row>
              ))}
            </Group>
          ))}
      </div>
      {editing === "set" && (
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
      {editing !== null && editing !== "set" && editing.kind === "point" && (
        <PointDialog item={editing} store={store} deck={deck.id} onClose={close} />
      )}
      {editing !== null && editing !== "set" && editing.kind === "date" && (
        <DateDialog item={editing} coming={coming} store={store} deck={deck.id} onClose={close} />
      )}
      {editing !== null && editing !== "set" && editing.kind === "person" && (
        <PersonDialog item={editing} store={store} onClose={close} />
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
