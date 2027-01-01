// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first page: what to look at now, a way to add something, and every set.

import { useState } from "react";
import { Button, Callout } from "../../../../src/kit";
import { formatEventWhen } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { askOf, missedOften, nameOf, timed } from "../recall/cards";
import { reminders } from "../recall/dates";
import { coming as comingDecks, reminderText } from "../recall/focus";
import { inMinutes, minutesFor, outlook } from "../recall/outlook";
import type { RememberStore } from "../recall/store";
import { isOver } from "../recall/timing";
import type { Deck, Item } from "../recall/types";
import { AddBar } from "./AddBar";
import { Ahead } from "./Ahead";
import { linkable } from "./DayField";
import { DeckDialog } from "./DeckDialog";
import { Group, Row } from "./Group";
import { CardDialog } from "./ItemDialog";
import { Legend, SetCard } from "./SetCard";
import { SetChoice, useChosenSet } from "./SetChoice";
import { useRemember } from "./useRemember";
import { awayText, dayText, nextText } from "./words";

/** How many of the next days and meetings are listed. */
const DAYS_MOST = 6;
const EVENTS_MOST = 6;
/** And of what keeps being forgotten. */
const MISSED_MOST = 5;
/** What the short sitting takes, in minutes. */
const SHORT = 2;

export function Home({
  store,
  now,
  onOpen,
  onPractise,
  into,
  onInto,
  onEditPicture,
}: {
  store: RememberStore;
  now: number;
  onOpen: (deck: string) => void;
  /** Go through what is due, or only so many of it. */
  onPractise: (most?: number) => void;
  into: string | null;
  onInto: (deck: string) => void;
  onEditPicture: (item: Item) => void;
}) {
  const { decks, coming, comingWhy } = useRemember(store);
  const [making, setMaking] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);

  const times = timed(decks, now);
  const due = times.filter((one) => one.due <= now).length;
  const next = times.find((one) => one.due > now);
  const open = decks.filter((deck) => !isOver(deck, now));
  const forGood = decks.filter(({ when }) => when === null);
  const over = decks.filter((deck) => isOver(deck, now));
  const days = reminders(decks, now).slice(0, DAYS_MOST);
  const had = new Set(decks.map(({ link }) => (link === null ? "" : `${link.uid} ${link.start}`)));
  const events = linkable(coming)
    .filter(({ uid, start }) => !had.has(`${uid} ${start}`))
    .slice(0, EVENTS_MOST);

  const chosen = useChosenSet(decks, into, now);
  const waiting = new Map<string, number>();
  for (const { card, due: at } of times) {
    if (at <= now) waiting.set(card.deck.id, (waiting.get(card.deck.id) ?? 0) + 1);
  }
  // The set with a day that most of it is for.
  const [forIt, ofIt] = open
    .filter(({ when }) => when !== null)
    .map((deck): [Deck, number] => [deck, waiting.get(deck.id) ?? 0])
    .reduce<[Deck | null, number]>((most, one) => (one[1] > most[1] ? one : most), [null, 0]);
  const slipping = missedOften(decks).slice(0, MISSED_MOST);

  const cardsOfSets = (sets: readonly Deck[]) => (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {sets.map((deck) => (
        <SetCard
          key={deck.id}
          deck={deck}
          waiting={waiting.get(deck.id) ?? 0}
          onOpen={() => onOpen(deck.id)}
        />
      ))}
    </ul>
  );
  const upcoming = comingDecks(decks, now);

  return (
    <div className="space-y-8">
      <div className={times.length > 0 ? "grid gap-4 md:grid-cols-2" : ""}>
        <section
          aria-label={say("Now")}
          data-help="remember-quiz"
          className="flex min-w-0 flex-col justify-between gap-6 rounded-[var(--radius)] border border-border bg-accent-soft p-6"
        >
          <div>
            <h1 className="font-head text-3xl font-semibold text-ink">
              {due > 0
                ? sayCount(due, "{n} thing to look at", "{n} things to look at")
                : times.length > 0
                  ? say("Nothing to look at now")
                  : say("What do you want to remember?")}
            </h1>
            <p className="mt-2 max-w-prose text-sm text-ink2">
              {due > 0
                ? [
                    sayCount(minutesFor(due), "About {n} minute.", "About {n} minutes."),
                    forIt === null
                      ? ""
                      : sayCount(ofIt, "{n} is for {title}.", "{n} are for {title}.", {
                          title: forIt.title,
                        }),
                  ].join(" ")
                : next !== undefined
                  ? say("The next one comes {when}.", { when: nextText(next.due, now) })
                  : say(
                      "People, birthdays, what is in a test, what you want to say in a talk. Remember asks you often at the start, then less and less.",
                    )}
            </p>
          </div>
          {due > 0 && (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="lg" onClick={() => onPractise()}>
                {say("Go through them")}
              </Button>
              {due > inMinutes(SHORT) && (
                <Button size="lg" onClick={() => onPractise(inMinutes(SHORT))}>
                  {say("Only two minutes")}
                </Button>
              )}
            </div>
          )}
        </section>
        {times.length > 0 && <Ahead days={outlook(times, decks, now)} />}
      </div>

      <section aria-label={say("Add something")} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
          <span>{say("Add something to remember")}</span>
          {decks.length > 0 && (
            <SetChoice store={store} decks={decks} chosen={chosen} now={now} onChange={onInto} />
          )}
        </div>
        <AddBar store={store} into={chosen?.id ?? null} />
      </section>

      <div data-help="remember-sets" className="space-y-6">
        {decks.length > over.length && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="pm-h2 font-head text-xl font-semibold text-ink">{say("Your sets")}</h2>
            <Legend />
          </div>
        )}
        {upcoming.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-sm font-medium text-ink2">{say("Coming up")}</h3>
            {cardsOfSets(upcoming)}
          </section>
        )}
        {forGood.length > 0 && (
          <section className="space-y-3">
            {upcoming.length > 0 && (
              <h3 className="text-sm font-medium text-ink2">{say("For good")}</h3>
            )}
            {cardsOfSets(forGood)}
          </section>
        )}
        <Button onClick={() => setMaking(true)}>
          {say("New set for a test, a talk or a topic")}
        </Button>
      </div>

      {slipping.length > 0 && (
        <div data-help="remember-slipping">
          <Group title={say("These keep slipping away")}>
            {slipping.map((card) => {
              const { item, kind, deck } = card;
              const missed = askOf(card)?.missed ?? 0;
              const isCard = item.kind === "point" || item.kind === "gap" || item.kind === "steps";
              return (
                <Row
                  key={item.id + kind}
                  title={nameOf(item)}
                  about={sayCount(
                    missed,
                    "{title}. Forgotten {n} time. Another look won't help much: make it smaller, or add a picture or a reason to it.",
                    "{title}. Forgotten {n} times. Another look won't help much: make it smaller, or add a picture or a reason to it.",
                    { title: deck.title },
                  )}
                >
                  <Button
                    size="sm"
                    aria-label={say("Change {name}", { name: nameOf(item) })}
                    onClick={() =>
                      isCard
                        ? setEditing(item)
                        : item.kind === "hidden"
                          ? onEditPicture(item)
                          : onOpen(deck.id)
                    }
                  >
                    {say("Change")}
                  </Button>
                </Row>
              );
            })}
          </Group>
        </div>
      )}

      {days.length > 0 && (
        <div data-help="remember-days">
          <Group title={say("Days to remember")}>
            {days.map((reminder) => (
              <Row
                key={reminder.item.id}
                title={reminderText(reminder)}
                about={say("{day}, {away}", {
                  day: dayText(reminder.day),
                  away: awayText(reminder.day, now),
                })}
              />
            ))}
          </Group>
        </div>
      )}

      {events.length > 0 && (
        <Group title={say("Next on your calendar")}>
          {events.map(({ uid, title, start, allDay }) => (
            <Row key={`${uid} ${start}`} title={title} about={formatEventWhen(start, allDay)}>
              <Button
                size="sm"
                aria-label={say("Prepare for {title}", { title })}
                onClick={() => {
                  const id = store.addDeck({
                    title,
                    when: { start, allDay },
                    link: { uid, start },
                    keep: false,
                  });
                  if (id !== null) onOpen(id);
                }}
              >
                {say("Prepare")}
              </Button>
            </Row>
          ))}
        </Group>
      )}
      {comingWhy !== null && (
        <Callout tone="info" size="sm">
          {say("Your calendar isn't shown here. {why}", { why: comingWhy })}
        </Callout>
      )}

      {over.length > 0 && (
        <section className="space-y-3">
          <h2 className="pm-h2 font-head text-lg font-semibold text-ink">{say("Over")}</h2>
          {cardsOfSets(over)}
        </section>
      )}
      {(editing?.kind === "point" || editing?.kind === "gap" || editing?.kind === "steps") && (
        <CardDialog item={editing} store={store} deck={null} onClose={() => setEditing(null)} />
      )}

      {making && (
        <DeckDialog
          deck={null}
          coming={coming}
          onClose={() => setMaking(false)}
          onSave={(draft) => {
            setMaking(false);
            const id = store.addDeck(draft);
            if (id !== null) onOpen(id);
          }}
        />
      )}
    </div>
  );
}
