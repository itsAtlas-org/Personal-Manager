// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What opens in Remember's panel on PM's Focus, on the press of a line: a short quiz that begins with the question
// that was pressed, a last look at a set, or a day to remember. PM's Close button ends it, at any time.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { cardKey, cardsOf, dueNow, timed, type Card } from "../recall/cards";
import { reminders } from "../recall/dates";
import { DAY, DECK, reminderText } from "../recall/focus";
import type { RememberStore } from "../recall/store";
import type { Deck } from "../recall/types";
import { Practise, type Given } from "./Practise";
import { useRemember } from "./useRemember";
import { awayText, dayText, nextText } from "./words";

/** A quiz on Focus takes a minute, not ten. */
export const SHORT = 5;
const LAST_LOOK_MOST = 20;

/** What a line stands for: the pressed question and what else is due, or a whole set. */
export function cardsFor(line: string, decks: readonly Deck[], now: number): Card[] {
  if (line.startsWith(DECK)) {
    const deck = decks.find(({ id }) => `${DECK}${id}` === line);
    if (deck === undefined) return [];
    // What sits least well comes first.
    return timed([deck], now)
      .map(({ card }) => card)
      .slice(0, LAST_LOOK_MOST);
  }
  const pressed = decks.flatMap(cardsOf).find((card) => cardKey(card) === line);
  const others = dueNow(decks, now).filter((card) => card.item.id !== pressed?.item.id);
  return [...(pressed ? [pressed] : []), ...others].slice(0, SHORT);
}

const Said = ({ children }: { children: React.ReactNode }) => (
  <div className="space-y-3 p-3 text-sm text-ink2">{children}</div>
);

export function FocusQuiz({
  store,
  line,
  now,
}: {
  store: RememberStore;
  line: string;
  now: () => number;
}) {
  const { ready, locked, decks } = useRemember(store);
  const [looked, setLooked] = useState<number | null>(null);
  const [last, setLast] = useState<Given | null>(null);
  const [sitting, setSitting] = useState(0);
  const [begun, setBegun] = useState<Card[] | null>(null);
  if (!ready) return <Said>{say("Opening…")}</Said>;
  if (locked) return <Said>{say("Open Remember's tab to see what is wrong.")}</Said>;

  if (line.startsWith(DAY)) {
    const reminder = reminders(decks, now()).find(({ item }) => `${DAY}${item.id}` === line);
    const today = todayIso(new Date(now()));
    if (reminder === undefined) return <Said>{say("Done.")}</Said>;
    if (reminder.from > today) {
      return (
        <Said>
          {reminder.from === reminder.day
            ? say("Done. You see it again on the day.")
            : say("Done. It comes back before the next one.")}
        </Said>
      );
    }
    return (
      <Said>
        <p className="font-head text-lg font-semibold text-ink">{reminderText(reminder)}</p>
        <p>
          {say("{day}, {away}", {
            day: dayText(reminder.day),
            away: awayText(reminder.day, now()),
          })}
        </p>
        <Button variant="primary" onClick={() => store.saw(reminder.item.id, today)}>
          {say("Got it")}
        </Button>
      </Said>
    );
  }

  const done = (count: number, given: Given | null) => {
    setLooked(count);
    setLast(given);
  };
  /** Another go, with these, or with what is due. */
  const again = (these: Card[] | null) => {
    setSitting(sitting + 1);
    setBegun(these);
    setLooked(null);
    setLast(null);
  };
  const cards = begun ?? cardsFor(sitting === 0 ? line : "", decks, now());
  if (looked === null && cards.length > 0) {
    if (begun === null) setBegun(cards);
    return <Practise key={sitting} small cards={cards} store={store} onDone={done} />;
  }
  const more = dueNow(decks, now()).length;
  const next = timed(decks, now())[0];
  return (
    <Said>
      <p className="text-base text-ink">
        {looked === null || looked === 0
          ? say("Nothing to look at here now.")
          : sayCount(looked, "Done. You looked at {n} thing.", "Done. You looked at {n} things.")}
      </p>
      {last !== null && (
        <Button
          variant="tertiary"
          onClick={() => {
            store.putBack(last.card.item.id, last.card.kind, last.ask);
            again([last.card]);
          }}
        >
          {say("Take back the last answer")}
        </Button>
      )}
      {more > 0 ? (
        <Button onClick={() => again(null)}>{sayCount(more, "{n} more", "{n} more")}</Button>
      ) : (
        next !== undefined && (
          <p>{say("The next one comes {when}.", { when: nextText(next.due, now()) })}</p>
        )
      )}
    </Said>
  );
}
