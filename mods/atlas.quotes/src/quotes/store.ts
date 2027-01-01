// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: the person's list, kept in PM's storage and given to PM for the line of
// the day whenever it changes. Which one is shown, and when, is PM's to say.
//
// A change is held as a change ("take this one out"), so when PM says that another window wrote first, it
// is made again on top of what is there now. A list that can't be read is left alone.

import {
  PmError,
  STALE_REVISION,
  askForDocument,
  getStored,
  setStored,
  showOnFocus,
} from "../lib/pm";
import {
  QUOTES_MOST,
  lineOf,
  problemOf,
  readPasted,
  readQuotes,
  tidy,
  writeQuotes,
  type Pasted,
  type Quote,
} from "./read";
import { readHanded, type HandedDocument } from "../../../../src/kit/lib/documentTables";
import { say, sayCount } from "../../../../src/kit/lib/words";

export interface Notice {
  text: string;
  /** Puts back what was just taken out. */
  undo?: () => void;
}

export interface QuotesState {
  ready: boolean;
  /** What is kept can't be read, so nothing can be changed. */
  locked: boolean;
  /** In the order they were added, which is the order PM shows them in. */
  quotes: readonly Quote[];
  notice: Notice | null;
  /** The document they picked, until it is dealt with. */
  paper: HandedDocument | null;
}

export interface QuotesStore {
  get(): QuotesState;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  /** Add what was typed or pasted. Gives back what couldn't be taken in, to stay in the box. */
  add(raw: string): string;
  /** The same with quotes that are read already. */
  addRead(read: Pasted): string;
  /** Ask the person for a document, in PM's own list. */
  pickDocument(): void;
  /** PM's word of the one they picked. */
  takeDocument(payload: unknown): void;
  /** Done with it. */
  closeDocument(): void;
  /** Change one. Gives back what is wrong with it, or null when it was taken. */
  edit(id: string, text: string, author: string): string | null;
  remove(id: string): void;
  dismissNotice(): void;
  /** Resolves when nothing is being stored. */
  idle(): Promise<void>;
}

type Change = (quotes: readonly Quote[]) => readonly Quote[];

/** How often a change is made again because another window wrote first. */
const STALE_TRIES = 3;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const sameWords = (a: Pick<Quote, "text" | "author">, b: Pick<Quote, "text" | "author">) =>
  a.text === b.text && a.author === b.author;

export function createQuotesStore(): QuotesStore {
  const listeners = new Set<() => void>();
  let state: QuotesState = { ready: false, locked: false, quotes: [], notice: null, paper: null };
  /** What PM holds, and the changes that are not in it yet. */
  let stored: readonly Quote[] = [];
  let changes: Change[] = [];
  /** Every write, one after the other. */
  let writes: Promise<unknown> = Promise.resolve();

  function set(patch: Partial<QuotesState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  const made = (list: readonly Change[]) => list.reduce((quotes, change) => change(quotes), stored);

  async function load(): Promise<void> {
    const quotes = readQuotes(await getStored());
    if (quotes === null)
      throw new PmError(say("Your quotes can't be read, so they can't be changed."));
    stored = quotes;
  }

  async function flush(): Promise<void> {
    if (changes.length === 0) return;
    const mine = changes;
    changes = [];
    for (let tries = 0; ; tries += 1) {
      const quotes = made(mine);
      try {
        await setStored(writeQuotes(quotes));
        stored = quotes;
        break;
      } catch (error) {
        const stale = error instanceof PmError && error.code === STALE_REVISION;
        if (!stale || tries >= STALE_TRIES) throw error;
        await load();
      }
    }
    // Only now, so that PM never shows one that wasn't kept.
    await tell();
  }

  const tell = () =>
    showOnFocus(
      stored.map(({ id, text, author }) => ({ id, text, ...(author && { detail: author }) })),
    );

  /** Say what PM said, and show what it holds. */
  const failed = (error: unknown) =>
    set({
      quotes: made(changes),
      notice: { text: error instanceof Error ? error.message : say("Something went wrong.") },
    });

  function change(next: Change, notice: Notice | null = null) {
    changes.push(next);
    set({ quotes: next(state.quotes), notice });
    writes = writes.then(flush).catch(failed);
  }

  function addRead({ quotes: read, left }: Pasted): string {
    const fresh: Quote[] = [];
    for (const quote of read) {
      if (![...state.quotes, ...fresh].some((q) => sameWords(q, quote))) {
        fresh.push({ id: newId(), ...quote });
      }
    }
    const room = Math.max(0, QUOTES_MOST - state.quotes.length);
    const over = fresh.splice(room).map(lineOf);
    const said: string[] = [];
    if (over.length > 0)
      said.push(say("The list holds {quotesmost} quotes at most.", { quotesmost: QUOTES_MOST }));
    if (left.length > 0) {
      const why = left.length === 1 ? problemOf({ text: left[0], author: "" }) : null;
      said.push(
        why ??
          say("{n} didn't fit: 200 characters at most, and 80 for the author.", {
            n: sayCount(left.length, "{n} line", "{n} lines"),
          }),
      );
    }
    const same = read.length - fresh.length - over.length;
    if (same > 0)
      said.push(
        sayCount(same, "{same} was there already.", "{same} were there already.", {
          same: sayCount(same, "{n} quote", "{n} quotes"),
        }),
      );
    const notice = said.length > 0 ? { text: said.join(" ") } : null;
    if (fresh.length > 0) {
      change((quotes) => [...quotes, ...fresh].slice(0, QUOTES_MOST), notice);
    } else set({ notice });
    return [...left, ...over].join("\n");
  }

  return {
    get: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async start() {
      try {
        await load();
      } catch (error) {
        failed(error);
        return set({ ready: true, locked: true });
      }
      set({ ready: true, quotes: stored });
      // PM keeps the list, but not over a restore of a backup without it, or a version that sent another.
      writes = writes.then(tell).catch(failed);
    },

    add: (raw) => addRead(readPasted(raw)),
    addRead,

    pickDocument() {
      set({ notice: null });
      askForDocument().catch((error: unknown) =>
        set({
          notice: { text: error instanceof Error ? error.message : say("Something went wrong.") },
        }),
      );
    },

    takeDocument(payload) {
      const paper = readHanded(payload);
      if (paper !== null && !state.locked) set({ paper, notice: null });
    },

    closeDocument: () => set({ paper: null }),

    edit(id, rawText, rawAuthor) {
      const words = { text: tidy(rawText), author: tidy(rawAuthor) };
      const problem = problemOf(words);
      if (problem === null) {
        change((quotes) => quotes.map((q) => (q.id === id ? { ...q, ...words } : q)));
      }
      return problem;
    },

    remove(id) {
      const at = state.quotes.findIndex((q) => q.id === id);
      if (at < 0) return;
      const gone = state.quotes[at];
      change((quotes) => quotes.filter((q) => q.id !== id), {
        text: say("Quote removed."),
        undo: () =>
          change((quotes) =>
            quotes.some((q) => q.id === id)
              ? quotes
              : [...quotes.slice(0, at), gone, ...quotes.slice(at)],
          ),
      });
    },

    dismissNotice() {
      if (state.notice !== null) set({ notice: null });
    },

    async idle() {
      // What is being stored can be followed by more of it.
      let seen: Promise<unknown>;
      do {
        seen = writes;
        await seen;
      } while (seen !== writes);
    },
  };
}
