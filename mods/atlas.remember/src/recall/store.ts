// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page holds and every way to change it. The page sees whole sets; `keep.ts` knows in which keys of PM's storage
// they stand. `settings` beside them holds how the quiz is answered.
//
// Every answer is stored at once, because PM's panel on Focus can go at any time, and after every change PM gets the
// lines for Focus again, and its assistant the list of what it may suggest to move or to pause. Nothing is sent for
// what didn't change.

import {
  PEOPLE_PICKED_EVENT,
  readPeoplePicked,
  type PickedPerson,
} from "../../../../src/kit/peoplePick";
import { formatNumber } from "../../../../src/kit/lib/format";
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
import { picturesOf, withAsks } from "./cards";
import { keep } from "./keep";
import { dropLeft, dropPicture, keepHeld } from "./pictures";
import {
  ALL_MOST,
  DECKS_MOST,
  isKeepable,
  ITEMS_MOST,
  PER_DAY,
  readSettings,
  writeSettings,
  type Settings,
} from "./stored";
import { carryOut, thingsOf } from "./things";
import { morningIn } from "./timing";
import type {
  Ask,
  AskKind,
  Coming,
  DateItem,
  Deck,
  Gap,
  Hidden,
  Item,
  Point,
  Rating,
  Steps,
} from "./types";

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

export type DeckDraft = Pick<Deck, "title" | "when" | "link" | "keep"> &
  Partial<Pick<Deck, "perDay">>;
type Own<T extends Item> = Omit<T, "id" | "by" | "stopped" | "added" | "asks">;
/** What a card says, in whichever shape it has. */
export type Draft = Own<Point> | Own<Gap> | Own<Steps> | Own<Hidden>;
export type NewPoint = Pick<Point, "front" | "back"> & Partial<Own<Point>>;
/** A set that comes from somewhere else, with what was learnt there where that is known. What is in it goes into the set
 *  of that name, if there is one without a day. */
export interface Brought {
  title: string;
  cards: { draft: Draft; stopped: boolean; asks: Item["asks"] }[];
}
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

/** A question with its answer, and nothing beside it. */
export const pointOf = (point: NewPoint): Own<Point> => ({
  kind: "point",
  both: false,
  hook: "",
  place: "",
  frontPicture: null,
  backPicture: null,
  ...point,
});

const count = (decks: readonly Deck[]): number =>
  decks.reduce((sum, { items }) => sum + items.length, 0);

const picturesIn = (decks: readonly Deck[]): Set<string> =>
  new Set(decks.flatMap(({ items }) => items.flatMap(picturesOf)));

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

  const kept = keep({
    queue,
    show: (decks, problem) =>
      set({
        locked: decks === null,
        decks: decks ?? [],
        ...(problem === null ? {} : { notice: problem }),
      }),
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

  /** The pictures of a card that were chosen just now go into PM's storage before the card does. */
  const keepPictures = (draft: Draft) => {
    for (const id of picturesOf(draft as Item)) {
      void queue(async () => {
        try {
          await keepHeld(id);
        } catch (error) {
          set({ notice: say("The picture couldn't be kept. {why}", { why: reasonOf(error) }) });
        }
      });
    }
  };

  /** Make a change: shown at once, and kept as what it made different. */
  const make = (to: Change) => {
    if (!state.ready || state.locked) return;
    const before = state.decks;
    const after = to(before);
    set({ decks: after });
    kept.change(before, after);
    const now = new Set(after);
    const left = picturesIn(before.filter((deck) => !now.has(deck)));
    if (left.size > 0) {
      const still = picturesIn(after);
      for (const id of left) if (!still.has(id)) void queue(() => dropPicture(id));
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

  const base = () => ({
    id: env.newId(),
    by: "person" as const,
    stopped: false,
    added: env.now(),
    asks: {},
  });
  const addDeck = (draft: DeckDraft): string | null => {
    if (!state.ready || state.locked) return null;
    if (state.decks.length >= DECKS_MOST) {
      set({ notice: say("Remember holds up to {most} sets.", { most: formatNumber(DECKS_MOST) }) });
      return null;
    }
    const id = env.newId();
    make(change.addDeck({ id, perDay: PER_DAY, ...draft, items: [] }));
    return id;
  };
  const namesake = (title: string): Deck | undefined =>
    state.decks.find((deck) => deck.title === title && deck.when === null);
  /** The set for what belongs to none (null): the first without a day, or one that is made now. */
  const general = (): string | null =>
    state.decks.find(({ when }) => when === null)?.id ??
    addDeck({ title: say("In general"), when: null, link: null, keep: false });
  const room = (deckId: string, more: number): boolean => {
    const deck = state.decks.find((one) => one.id === deckId);
    const isFull = deck === undefined || deck.items.length + more > ITEMS_MOST;
    if (!isFull && count(state.decks) + more <= ALL_MOST) return true;
    set({
      notice: isFull
        ? say("A set holds up to {most} things.", { most: formatNumber(ITEMS_MOST) })
        : say("Remember holds up to {most} things.", { most: formatNumber(ALL_MOST) }),
    });
    return false;
  };
  const add = (wanted: string | null, items: readonly Item[]): boolean => {
    const deckId = items.length === 0 ? null : (wanted ?? general());
    if (deckId === null || !room(deckId, items.length)) return false;
    make(change.addItems(deckId, items, env.now(), ITEMS_MOST));
    return true;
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
      await kept.open();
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
        points.map((point) => ({ ...base(), ...pointOf(point) })),
      ),
    /** A card of any shape. False when there was no room for it. */
    addCard(deckId: string | null, draft: Draft): boolean {
      keepPictures(draft);
      return add(deckId, [{ ...base(), ...draft } as Item]);
    },
    /** The same card with other words: what was learnt of each question that is still there stays. */
    editCard(id: string, draft: Draft): void {
      keepPictures(draft);
      make(change.rewrite(id, draft, env.now()));
    },
    /** Whether a card shows that picture. */
    isShown: (id: string): boolean => picturesIn(state.decks).has(id),
    /** What an import that was cut off left behind goes. */
    tidyPictures(): void {
      if (!state.ready || state.locked) return;
      void queue(async () => {
        const shown = picturesIn(state.decks);
        await dropLeft((id) => shown.has(id));
      });
    },
    /** Why these sets have no room, or null when they have. */
    noRoomFor(sets: readonly Brought[]): string | null {
      const all = sets.reduce((sum, { cards }) => sum + cards.length, 0);
      const isFull = sets.some(
        ({ title, cards }) => cards.length + (namesake(title)?.items.length ?? 0) > ITEMS_MOST,
      );
      return isFull ||
        state.decks.length + sets.length > DECKS_MOST ||
        count(state.decks) + all > ALL_MOST
        ? say(
            "Remember holds up to {sets} sets, {items} things in each, and {most} in all. Take fewer.",
            {
              sets: formatNumber(DECKS_MOST),
              items: formatNumber(ITEMS_MOST),
              most: formatNumber(ALL_MOST),
            },
          )
        : null;
    },
    /** Sets from another app. How many things were taken in: 0 when nothing could be. */
    bring(sets: readonly Brought[]): number {
      if (!state.ready || state.locked) return 0;
      const now = env.now();
      let taken = 0;
      const made = sets.map(({ title, cards }) => {
        const items = cards.flatMap(({ draft, stopped, asks }) => {
          const item = withAsks({ ...base(), ...draft, stopped, asks } as Item, now);
          // Read back before it is kept: one thing that can't be read would lock all the others in.
          return isKeepable(item) ? [item] : [];
        });
        taken += items.length;
        return { id: namesake(title)?.id ?? null, title, items };
      });
      make((decks) => [
        ...decks.map((deck) => {
          const more = made.filter(({ id }) => id === deck.id).flatMap(({ items }) => items);
          return more.length === 0 ? deck : { ...deck, items: [...deck.items, ...more] };
        }),
        ...made
          .filter(({ id, items }) => id === null && items.length > 0)
          .map(({ title, items }) => ({
            id: env.newId(),
            title,
            when: null,
            link: null,
            keep: false,
            perDay: PER_DAY,
            items,
          })),
      ]);
      return taken;
    },
    addDate: (deckId: string | null, date: NewDate) =>
      add(deckId, [{ kind: "date", ...base(), seen: null, ...date }]),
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
    /** As it was before an answer. */
    putBack: (id: string, kind: AskKind, ask: Ask) => make(change.putBack(id, kind, ask)),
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
