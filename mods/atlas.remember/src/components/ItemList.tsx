// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The things of a set: what each is, when it comes next, and its form. A set from Anki can have thousands, so there is
// a box to search in, and only so many are drawn until more are asked for.

import { useState } from "react";
import { Button, Input } from "../../../../src/kit";
import { factWords, partialDay } from "../../../../src/kit/peoplePick";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { nameOf, timed } from "../recall/cards";
import { withGap } from "../recall/gaps";
import type { RememberStore } from "../recall/store";
import { isAsked } from "../recall/timing";
import type { Deck, Item } from "../recall/types";
import { Group, Row } from "./Group";
import { DateDialog, CardDialog, PersonDialog } from "./ItemDialog";
import { useRemember } from "./useRemember";
import { inOneLine, nextText } from "./words";

const SHOWN = 50;
/** From so many on there is a box to search in. */
const SEARCH_FROM = 12;

export function aboutOf(item: Item): string {
  switch (item.kind) {
    case "point":
      return [item.place, inOneLine(item.back)].filter((text) => text !== "").join(" · ");
    case "gap":
      return withGap(item.text, null);
    case "steps":
      return item.steps.map((step, at) => `${at + 1}. ${step}`).join(" · ");
    case "hidden":
      return sayCount(item.boxes.length, "{n} hidden part", "{n} hidden parts");
    case "date": {
      const on = partialDay(item.on);
      return item.yearly ? say("{day}, every year", { day: on }) : on;
    }
    case "person":
      return [...item.facts.map((fact) => factWords(fact).said), item.note]
        .filter((said) => said !== "")
        .join(" · ");
  }
}

export function ItemList({
  title,
  deck,
  items,
  store,
  now,
  onEditPicture,
}: {
  title: string;
  deck: Deck;
  items: readonly Item[];
  store: RememberStore;
  now: number;
  /** A picture with hidden parts has a page of its own. */
  onEditPicture: (item: Item) => void;
}) {
  const { coming } = useRemember(store);
  const [editing, setEditing] = useState<Item | null>(null);
  const [wanted, setWanted] = useState("");
  const [most, setMost] = useState(SHOWN);
  const close = () => setEditing(null);

  const next = new Map<string, number>();
  for (const { card, due } of timed([deck], now)) {
    next.set(card.item.id, Math.min(due, next.get(card.item.id) ?? Infinity));
  }
  const nextOf = (item: Item): string => {
    if (item.stopped || !isAsked(deck, now)) return say("Not asked");
    const due = next.get(item.id);
    if (due !== undefined) return say("Next: {when}", { when: nextText(due, now) });
    return item.kind === "person" ? say("Write something about them first") : "";
  };
  const words = wanted.trim().toLocaleLowerCase();
  const found =
    words === ""
      ? items
      : items.filter((item) =>
          `${nameOf(item)}\n${aboutOf(item)}`.toLocaleLowerCase().includes(words),
        );

  return (
    <div className="space-y-2">
      {items.length >= SEARCH_FROM && (
        <Input
          type="search"
          value={wanted}
          aria-label={say("Search in {title}", { title })}
          placeholder={say("Search")}
          onChange={(event) => {
            setWanted(event.target.value);
            setMost(SHOWN);
          }}
        />
      )}
      <Group title={title}>
        {found.slice(0, most).map((item) => (
          <Row
            key={item.id}
            title={nameOf(item)}
            about={
              <>
                <span className="line-clamp-2 block whitespace-pre-line">{aboutOf(item)}</span>
                <span className="block">{nextOf(item)}</span>
              </>
            }
          >
            <Button
              size="sm"
              aria-label={say("Change {name}", { name: nameOf(item) })}
              onClick={() => (item.kind === "hidden" ? onEditPicture(item) : setEditing(item))}
            >
              {say("Change")}
            </Button>
          </Row>
        ))}
      </Group>
      {found.length === 0 && (
        <p className="text-sm text-ink3">{say("Nothing with these words.")}</p>
      )}
      {found.length > most && (
        <Button size="sm" onClick={() => setMost(most + SHOWN)}>
          {sayCount(found.length - most, "Show more, {n} is left", "Show more, {n} are left")}
        </Button>
      )}
      {editing !== null &&
        (editing.kind === "point" || editing.kind === "gap" || editing.kind === "steps") && (
          <CardDialog item={editing} store={store} deck={deck.id} onClose={close} />
        )}
      {editing?.kind === "date" && (
        <DateDialog item={editing} coming={coming} store={store} deck={deck.id} onClose={close} />
      )}
      {editing?.kind === "person" && <PersonDialog item={editing} store={store} onClose={close} />}
    </div>
  );
}
