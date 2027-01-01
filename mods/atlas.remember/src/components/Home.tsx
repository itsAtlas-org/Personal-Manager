// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first page: what to look at now, a way to add something, and every set.

import { useState } from "react";
import { Button, Callout, Select } from "../../../../src/kit";
import { formatEventWhen } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { progressOf, timed } from "../recall/cards";
import { reminders } from "../recall/dates";
import { coming as comingDecks, reminderText } from "../recall/focus";
import type { RememberStore } from "../recall/store";
import { isOver } from "../recall/timing";
import type { Deck } from "../recall/types";
import { AddBar } from "./AddBar";
import { linkable } from "./DayField";
import { DeckDialog } from "./DeckDialog";
import { Group, Row } from "./Group";
import { useRemember } from "./useRemember";
import { awayText, dayText, nextText, whenText } from "./words";

/** How many of the next days and meetings are listed. */
const DAYS_MOST = 6;
const EVENTS_MOST = 6;

export function Home({
  store,
  now,
  onOpen,
  onPractise,
}: {
  store: RememberStore;
  now: number;
  onOpen: (deck: string) => void;
  onPractise: () => void;
}) {
  const { decks, coming, comingWhy } = useRemember(store);
  const [making, setMaking] = useState(false);
  const [into, setInto] = useState<string | null>(null);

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

  // The set last chosen, or the first without a day. None yet: one is made when something is added.
  const chosen = open.find(({ id }) => id === into) ?? forGood[0];

  const row = (deck: Deck) => {
    const { sure, all } = progressOf(deck);
    const waiting = times.filter((one) => one.card.deck.id === deck.id && one.due <= now).length;
    const about = [
      whenText(deck),
      all === 0 ? say("Empty") : say("{sure} of {all} sit well", { sure, all }),
      waiting === 0 ? "" : sayCount(waiting, "{n} to look at", "{n} to look at"),
    ];
    return (
      <Row key={deck.id} title={deck.title} about={about.filter((text) => text !== "").join(" · ")}>
        <Button
          size="sm"
          aria-label={say("Open {title}", { title: deck.title })}
          onClick={() => onOpen(deck.id)}
        >
          {say("Open")}
        </Button>
      </Row>
    );
  };

  return (
    <div className="space-y-8">
      <section
        aria-label={say("Now")}
        data-help="remember-quiz"
        className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius)] border border-border bg-panel p-5"
      >
        <div className="min-w-0">
          <h1 className="font-head text-xl font-semibold text-ink">
            {due > 0
              ? sayCount(due, "{n} thing to look at", "{n} things to look at")
              : times.length > 0
                ? say("Nothing to look at now")
                : say("What do you want to remember?")}
          </h1>
          <p className="max-w-prose text-sm text-ink3">
            {due > 0
              ? say("A short look now keeps it. What you know well comes less and less often.")
              : next !== undefined
                ? say("The next one comes {when}.", { when: nextText(next.due, now) })
                : say(
                    "People, birthdays, what is in a test, what you want to say in a talk. Remember asks you often at the start, then less and less.",
                  )}
          </p>
        </div>
        {due > 0 && (
          <Button variant="primary" size="lg" onClick={onPractise}>
            {say("Go through them")}
          </Button>
        )}
      </section>

      <section aria-label={say("Add something")} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
          <span>{say("Add something to remember")}</span>
          {open.length > 1 && (
            <Select
              compact
              aria-label={say("Which set it goes into")}
              value={chosen?.id ?? ""}
              onChange={(event) => setInto(event.target.value)}
            >
              {chosen === undefined && <option value="">{say("In general")}</option>}
              {open.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          )}
        </div>
        <AddBar store={store} into={chosen?.id ?? null} />
      </section>

      <div data-help="remember-sets" className="space-y-8">
        {comingDecks(decks, now).length > 0 && (
          <Group title={say("Coming up")}>{comingDecks(decks, now).map(row)}</Group>
        )}
        {forGood.length > 0 && <Group title={say("For good")}>{forGood.map(row)}</Group>}
        <Button onClick={() => setMaking(true)}>
          {say("New set for a test, a talk or a topic")}
        </Button>
      </div>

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

      {over.length > 0 && <Group title={say("Over")}>{over.map(row)}</Group>}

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
