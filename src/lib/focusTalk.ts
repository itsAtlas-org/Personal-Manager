// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Focus box shows under it (#1446): the last answer, the ones before it, and the one being
// written. Kept outside the component, because the Focus tab leaves the page when another tab opens and an
// answer must go on being written. Each window has its own copy and reads it again when PM says that
// something changed, so the Focus tab and the small briefing window show the same.

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  askInFocus,
  clearFocusTalk,
  focusTalk,
  lookUp,
  onFocusTalk,
  onLookedUp,
  putFocusAnswerAway,
  retryLookup,
  stopFocusAnswer,
  stopLookup,
} from "./ipc";
import { formatDateOnly, writeTimes } from "./format";
import type { AnswerPiece, FocusExchange, FocusTalk, Tone } from "./types";

/** From which letter of an answer on it is said how. */
export interface ToneAt {
  at: number;
  tone: Tone;
}

export interface TalkState extends FocusTalk {
  /** The words so far, when this window asked, and how they are said in a talk. */
  words: string;
  tones: ToneAt[];
}

const NOTHING: TalkState = { exchanges: [], running: null, lookups: [], words: "", tones: [] };

let state = NOTHING;
const readers = new Set<() => void>();
/** Counts the reads, so that a slow one can't put back what a later one replaced. */
let asked = 0;

function set(next: Partial<TalkState>) {
  state = { ...state, ...next };
  readers.forEach((r) => r());
}

function take(talk: FocusTalk) {
  asked += 1;
  set(talk.running === null ? { ...talk, words: "", tones: [] } : talk);
}

async function load() {
  const mine = ++asked;
  try {
    const talk = await focusTalk();
    if (mine === asked) take(talk);
  } catch {
    // A locked vault has nothing to show, and what was read before it was locked has to go.
    if (mine === asked) set(NOTHING);
  }
}

const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => void readers.delete(reader);
};

/** The same for who isn't on the page (`talk/controller.ts`), while a box is there and keeps it current. */
export const answers = { now: () => state, subscribe };

/** The state, read again when a box comes on the page and at each change in any window. */
export function useFocusTalk(): TalkState {
  useEffect(() => {
    void load();
    const listening = onFocusTalk(() => void load());
    return () => {
      void listening.then((stop) => stop()).catch(() => {});
    };
  }, []);
  return useSyncExternalStore(subscribe, () => state);
}

function add(piece: AnswerPiece) {
  const { words, tones } = state;
  set(
    piece.kind === "words"
      ? { words: words + piece.text }
      : { tones: [...tones, { at: words.length, tone: piece.tone }] },
  );
}

/** Ask, and show the words as they come. False when it was stopped. `aloud`: the answer is read to them.
 *  `send` is how the line is asked, when it isn't the assistant's to answer from what PM holds. */
export async function ask(
  text: string,
  aloud = false,
  send: (onPiece: (piece: AnswerPiece) => void) => Promise<FocusExchange | null> = (onPiece) =>
    askInFocus(text, onPiece, aloud),
): Promise<boolean> {
  set({ running: text, words: "", tones: [] });
  try {
    const exchange = await send(add);
    if (exchange) {
      const others = state.exchanges.filter((e) => e.id !== exchange.id);
      take({ ...state, exchanges: [exchange, ...others], running: null });
    }
    return exchange !== null;
  } finally {
    // Whatever happened, what PM says is on is what is on: another window may be asking.
    set({ running: null, words: "", tones: [] });
    void load();
  }
}

export const stop = () => stopFocusAnswer();
export const putAway = async () => take(await putFocusAnswerAway());
export const clearAll = async () => take(await clearFocusTalk());

/** Have a chat look the line up on the web. The box is free again at once. */
export const startLookup = async (text: string, words: string | null, pressed: boolean) =>
  take(await lookUp(text, words, pressed));
export const endLookup = async (id: number) => take(await stopLookup(id));
export const lookUpAgain = async (id: number) => take(await retryLookup(id));

/** Whether a lookup came back while the person was elsewhere in PM. `here`: they are looking at the box. */
export function useLookedUpElsewhere(here: boolean): boolean {
  const [waiting, setWaiting] = useState(false);
  // Seen, as soon as they come to it.
  if (here && waiting) setWaiting(false);
  useEffect(() => {
    if (here) return;
    const listening = onLookedUp(() => setWaiting(true));
    return () => {
      void listening.then((stop) => stop()).catch(() => {});
    };
  }, [here]);
  return waiting && !here;
}

/** The words of an answer that is still being written, without the ids PM turns into links at the end, and
 *  without the start of one. */
export function soFar(words: string): string {
  const id = "[A-Z]\\d{1,5}";
  return words
    .replace(new RegExp(`[ \\t]*\\[${id}(?:\\s*[,;]\\s*${id})*\\]`, "gi"), "")
    .replace(/[ \t]*\[[A-Z]?[\d,;\sA-Z]*$/i, "");
}

/** An answer with its days as PM writes them everywhere (DD-MM, with the year when it isn't this one), and its
 *  times on the clock in use. The model is given both the other way, and writes them so. An address keeps its
 *  own. */
export function withOurDates(markdown: string): string {
  return markdown
    .split(/(\]\([^)]*\))/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : writeTimes(part.replace(/\b\d{4}-\d{2}-\d{2}\b(?!T)/g, (d) => formatDateOnly(d))),
    )
    .join("");
}
