// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page holds and every way to change it. What is kept stands in two keys of PM's storage: `sets`, with the
// points and the dates, and `private-people`, with whoever is in a set (stored.ts says why). The page sees them as one.
// A third, `settings`, holds how the quiz is answered.
//
// Every answer is stored at once, because PM's panel on Focus can go at any time, and after every change PM gets the
// lines for Focus again, and its assistant the list of what it may suggest to move or to pause. Nothing is sent for
// what didn't change.

import {
  PEOPLE_PICKED_EVENT,
  readPeoplePicked,
  type PickedPerson,
} from "../../../../src/kit/peoplePick";
import { say } from "../../../../src/kit/lib/words";
import {
  askForDocument,
  askForPeople,
  getComing,
  listThings,
  readPaper,
  setFocus,
  type Paper,
} from "../lib/pm";
import { reasonOf, shelf, type Queue } from "../lib/shelf";
import * as change from "./change";
import type { Change } from "./change";
import { focusLines } from "./focus";
import {
  DECKS_MOST,
  ITEMS_MOST,
  readDecks,
  readPeople,
  readSettings,
  writeDecks,
  writePeople,
  writeSettings,
  type Placed,
  type Settings,
  type Shelved,
} from "./stored";
import { carryOut, thingsOf } from "./things";
import { morningIn } from "./timing";
import type { AskKind, Coming, DateItem, Deck, Item, Person, Point, Rating } from "./types";

export interface RememberState {
  /** Everything was read once. */
  ready: boolean;
  /** Something that is kept can't be read: it is left as it is, and nothing is changed. */
  locked: boolean;
  decks: readonly Deck[];
  /** The quiz gives answers to choose from, where there are enough of them. */
  choices: boolean;
  /** What is on the calendar, or null while PM hasn't told. */
  coming: readonly Coming[] | null;
  /** Why it isn't known. */
  comingWhy: string | null;
  /** A document the person picked, and the set it is for. */
  paper: (Paper & { deck: string | null }) | null;
  notice: string | null;
}

export type DeckDraft = Pick<Deck, "title" | "when" | "link" | "keep">;
export type NewPoint = Pick<Point, "front" | "back">;
export type NewDate = Pick<DateItem, "what" | "on" | "yearly" | "link">;

export interface StoreEnv {
  now(): number;
  newId(): string;
}

export type RememberStore = ReturnType<typeof createStore>;

const EMPTY: RememberState = {
  ready: false,
  locked: false,
  decks: [],
  choices: false,
  coming: null,
  comingWhy: null,
  paper: null,
  notice: null,
};

const unplaced = ({ deck, ...person }: Placed): Person => {
  void deck;
  return person;
};

/** The people of a set come before its points, in the order they were added. */
const joined = (decks: readonly Shelved[], people: readonly Placed[]): Deck[] =>
  decks.map((deck) => ({
    ...deck,
    items: [...people.filter((person) => person.deck === deck.id).map(unplaced), ...deck.items],
  }));

const withoutPeople = (decks: readonly Deck[]): Shelved[] =>
  decks.map((deck) => ({
    ...deck,
    items: deck.items.filter((item) => item.kind !== "person"),
  }));

const peopleOf = (decks: readonly Deck[]): Placed[] =>
  decks.flatMap((deck) =>
    deck.items
      .filter((item) => item.kind === "person")
      .map((person) => ({ ...person, deck: deck.id })),
  );

export function createStore(env: StoreEnv) {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  const set = (next: Partial<RememberState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  let last: Promise<unknown> = Promise.resolve();
  const queue: Queue = (job) => {
    const done = last.then(job).catch(() => null);
    last = done;
    return done;
  };

  let kept: readonly Shelved[] | null = [];
  let people: readonly Placed[] | null = [];
  const show = (problem: string | null) =>
    set({
      locked: kept === null || people === null,
      decks: joined(kept ?? [], people ?? []),
      ...(problem === null ? {} : { notice: problem }),
    });

  const decksShelf = shelf<readonly Shelved[]>({
    key: "sets",
    empty: [],
    read: readDecks,
    write: writeDecks,
    show: (value, problem) => {
      kept = value;
      show(problem);
    },
    queue,
  });
  const peopleShelf = shelf<readonly Placed[]>({
    key: "private-people",
    empty: [],
    read: readPeople,
    write: writePeople,
    show: (value, problem) => {
      people = value;
      show(problem);
    },
    queue,
  });

  // Nothing is lost with it, so one that can't be read locks nothing: the quiz then goes without choices.
  const settingsShelf = shelf<Settings>({
    key: "settings",
    empty: { choices: false },
    read: readSettings,
    write: writeSettings,
    show: (value, problem) =>
      set({
        choices: value?.choices ?? false,
        ...(problem === null ? {} : { notice: problem }),
      }),
    queue,
  });

  let sent = "";
  let sending = false;
  /** PM gets the lines again when they are other ones. */
  const tellFocus = () => {
    if (sending || !state.ready || state.locked) return;
    sending = true;
    void queue(async () => {
      sending = false;
      const lines = focusLines(state.decks, env.now());
      const words = JSON.stringify(lines);
      if (words === sent) return;
      try {
        await setFocus(lines);
        sent = words;
      } catch (error) {
        set({ notice: reasonOf(error) });
      }
    });
  };

  let listed = "";
  let listing = false;
  /** PM's assistant gets the list again when it is another one, or when PM asks. What comes back is what the person
   *  said yes to there: it is made here, and the list after it tells PM that it is done. */
  const tellAssistant = (asked = false) => {
    if (asked) listed = "";
    if (listing || !state.ready || state.locked) return;
    listing = true;
    void queue(async () => {
      listing = false;
      const things = thingsOf(state.decks, env.now());
      const words = JSON.stringify(things);
      if (words === listed) return;
      try {
        const orders = await listThings(things);
        listed = words;
        if (orders.length > 0) make(carryOut(orders, env.now()));
      } catch (error) {
        set({ notice: reasonOf(error) });
      }
    });
  };

  /** Make a change. It is made on each key by itself, beside what the other one held before it, so a write that lost
   *  to another window's is made again there. */
  const make = (to: Change) => {
    if (!state.ready || state.locked) return;
    const before = state.decks;
    const after = to(before);
    const [sets, had] = [withoutPeople(before), people ?? []];
    if (JSON.stringify(sets) !== JSON.stringify(withoutPeople(after))) {
      decksShelf.change((decks) => withoutPeople(to(joined(decks, had))));
    }
    if (JSON.stringify(peopleOf(before)) !== JSON.stringify(peopleOf(after))) {
      peopleShelf.change((all) => peopleOf(to(joined(sets, all))));
    }
    tellFocus();
    tellAssistant();
  };

  async function readComing(): Promise<void> {
    try {
      const coming = await getComing();
      set({ coming, comingWhy: null });
      const followed = change.followCalendar(state.decks, coming);
      if (followed !== state.decks) make((decks) => [...change.followCalendar(decks, coming)]);
    } catch (error) {
      set({ coming: null, comingWhy: reasonOf(error) });
    }
  }

  const ask = (job: () => Promise<void>) =>
    void job().catch((error: unknown) => set({ notice: reasonOf(error) }));

  const base = () => ({ id: env.newId(), by: "person" as const, stopped: false, asks: {} });
  const addDeck = (draft: DeckDraft): string | null => {
    if (!state.ready || state.locked) return null;
    if (state.decks.length >= DECKS_MOST) {
      set({ notice: say("Remember holds up to {most} sets.", { most: DECKS_MOST }) });
      return null;
    }
    const id = env.newId();
    make(change.addDeck({ id, ...draft, items: [] }));
    return id;
  };
  /** The set for what belongs to none (null): the first without a day, or one that is made now. */
  const general = (): string | null =>
    state.decks.find(({ when }) => when === null)?.id ??
    addDeck({ title: say("In general"), when: null, link: null, keep: false });
  const room = (deckId: string, more: number): boolean => {
    const deck = state.decks.find((one) => one.id === deckId);
    if (deck !== undefined && deck.items.length + more <= ITEMS_MOST) return true;
    set({ notice: say("A set holds up to {most} things.", { most: ITEMS_MOST }) });
    return false;
  };
  const add = (wanted: string | null, items: readonly Item[]) => {
    const deckId = items.length === 0 ? null : (wanted ?? general());
    if (deckId !== null && room(deckId, items.length)) {
      make(change.addItems(deckId, items, env.now(), ITEMS_MOST));
    }
  };

  /** The set that waits for what is picked in PM's own list, and the people told of so far. */
  let wantedBy: { deck: string | null } | null = null;
  let picked: PickedPerson[] = [];

  return {
    get: (): RememberState => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async start(): Promise<void> {
      await decksShelf.open();
      await peopleShelf.open();
      await settingsShelf.open();
      set({ ready: true });
      tellFocus();
      tellAssistant();
      await readComing();
    },
    /** What is being stored has got to PM. */
    idle: async (): Promise<void> => {
      let waited: unknown;
      do {
        waited = last;
        await last;
      } while (waited !== last);
    },
    calendarChanged: () => void readComing(),
    tellFocus,

    /** A new set, and its id; null when there is no room for one. */
    addDeck,
    editDeck: (id: string, draft: Partial<DeckDraft>) => make(change.editDeck(id, draft)),
    removeDeck: (id: string) => make(change.removeDeck(id)),

    // The set may be null here and below: it then goes to what belongs to none.
    addPoints: (deckId: string | null, points: readonly NewPoint[]) =>
      add(
        deckId,
        points.map((point) => ({ kind: "point", ...base(), ...point })),
      ),
    addDate: (deckId: string | null, date: NewDate) =>
      add(deckId, [{ kind: "date", ...base(), seen: null, ...date }]),
    editPoint: (id: string, point: NewPoint) =>
      make(change.editItem(id, (i) => (i.kind === "point" ? { ...i, ...point } : i), env.now())),
    editDate: (id: string, date: NewDate) =>
      make(
        change.editItem(
          id,
          (i) => (i.kind === "date" ? { ...i, ...date, seen: null } : i),
          env.now(),
        ),
      ),
    editNote: (id: string, note: string) =>
      make(change.editItem(id, (i) => (i.kind === "person" ? { ...i, note } : i), env.now())),
    removeItem: (id: string) => make(change.removeItem(id)),

    answer: (id: string, kind: AskKind, rating: Rating) =>
      make(change.answer(id, kind, rating, env.now())),
    /** One question tomorrow instead. */
    later: (id: string, kind: AskKind) => make(change.moveOne(id, kind, morningIn(env.now(), 1))),
    setChoices: (choices: boolean) => settingsShelf.change(() => ({ choices })),
    saw: (id: string, day: string) => make(change.saw(id, day)),
    stop: (id: string, stopped: boolean) => make(change.stop(id, stopped)),

    pickPeople(deckId: string | null): void {
      wantedBy = { deck: deckId };
      picked = [];
      const link = state.decks.find((deck) => deck.id === deckId)?.link ?? null;
      ask(() => askForPeople(link));
    },
    pickDocument(deckId: string | null): void {
      wantedBy = { deck: deckId };
      ask(askForDocument);
    },
    /** PM told the page something. */
    heard(name: string, payload: unknown): void {
      if (name === "assistant.asked") tellAssistant(true);
      if (wantedBy === null) return;
      if (name === PEOPLE_PICKED_EVENT) {
        try {
          const some = readPeoplePicked(payload);
          picked.push(...some.people);
          if (!some.last) return;
        } catch {
          set({ notice: say("PM sent people that Remember couldn't read.") });
          picked = [];
          return;
        }
        const all = picked;
        picked = [];
        add(
          wantedBy.deck,
          all.map(({ key, name, facts }) => ({
            kind: "person",
            ...base(),
            key,
            name,
            facts,
            note: "",
            seen: null,
          })),
        );
      }
      if (name === "document.text") {
        const paper = readPaper(payload);
        if (paper === null) {
          set({ notice: say("PM sent a document that Remember couldn't read.") });
        } else set({ paper: { ...paper, ...wantedBy } });
      }
    },
    paperDone: () => set({ paper: null }),
    dismissNotice: () => set({ notice: null }),
  };
}
