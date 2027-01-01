// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Asking a model through PM, for what has no rule: a list somebody wrote for themselves, or a good name for a trip.
// What a model says is only ever a suggestion. It is read like any file from outside, and a person says yes to it.

import { askModel, PmError, TOO_FAST, type ChatMessage } from "../lib/pm";
import { say } from "../../../../src/kit/lib/words";

export const isFields = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** Where the thing in braces that begins here ends, or -1 when it was cut off. */
function endOfThing(text: string, at: number): number {
  let [depth, quoted] = [0, false];
  for (let n = at; n < text.length; n += 1) {
    const c = text[n];
    if (quoted) {
      if (c === "\\") n += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth += 1;
    else if (c === "}" || c === "]") {
      depth -= 1;
      if (depth === 0) return n;
    }
  }
  return -1;
}

/** The things of a list in a model's answer. Words round the JSON don't matter, and of an answer that was cut off
 *  the whole ones count. Null when there is no such list. */
export function listIn(answer: string, name: string): Record<string, unknown>[] | null {
  const key = new RegExp(`"${name}"\\s*:\\s*\\[`).exec(answer);
  if (key === null) return null;
  const found: Record<string, unknown>[] = [];
  let at = key.index + key[0].length;
  for (;;) {
    while (at < answer.length && /[\s,]/.test(answer[at])) at += 1;
    if (answer[at] !== "{") return found;
    const end = endOfThing(answer, at);
    if (end < 0) return found;
    const one = parsed(answer.slice(at, end + 1));
    if (isFields(one)) found.push(one);
    at = end + 1;
  }
}

export const textIn = (raw: Record<string, unknown>, name: string): string => {
  const value = raw[name];
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
};

export interface Asking {
  /** A model on the internet may see it too, because the person said so. */
  online: boolean;
  onProgress: (done: number, all: number) => void;
  signal: AbortSignal;
}

/** PM lets a mod ask so many times a minute. */
const PAUSE_MS = 4000;
const PAUSES_MOST = 8;

const NO_ANSWER = say("The model's answer couldn't be read.");
const STOPPED = say("You stopped before this was read.");

/** What a promise gives, or a refusal as soon as somebody stops it. PM can't take a question back, so its answer
 *  is then left lying. */
function unlessStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((done, failed) => {
    const stop = () => failed(new PmError(STOPPED));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(done, failed).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Ask for one part, and `read` the answer. Null from it is an answer that makes no sense: then once more. */
async function askOne<T>(
  messages: readonly ChatMessage[],
  read: (answer: string) => T | null,
  { online, signal }: Asking,
): Promise<T> {
  let [tries, pauses] = [0, 0];
  for (;;) {
    try {
      const got = read(await unlessStopped(signal, askModel(messages, !online)));
      if (got !== null) return got;
      tries += 1;
      if (tries > 1) throw new PmError(NO_ANSWER);
    } catch (error) {
      const isFast = error instanceof PmError && error.code === TOO_FAST;
      if (!isFast || pauses === PAUSES_MOST) throw error;
      pauses += 1;
      await unlessStopped(signal, new Promise<void>((done) => void setTimeout(done, PAUSE_MS)));
    }
  }
}

/** What became of each part: what was read, or why it couldn't be. */
export type Answered<T> = { got: T } | { why: string };

/** So many in a row without an answer, and the rest aren't asked for. */
const FAILED_MOST = 2;

/** Ask for each part, one after the other. When PM refuses the very first, it would refuse them all, so that is
 *  thrown. What was read before somebody stopped it, or before the model gave up, is never lost. */
export async function askEach<P, T>(
  parts: readonly P[],
  messages: (part: P) => readonly ChatMessage[],
  read: (answer: string, part: P) => T | null,
  asking: Asking,
): Promise<Answered<T>[]> {
  const all: Answered<T>[] = [];
  let failed = 0;
  let why = "";
  for (const part of parts) {
    if (asking.signal.aborted) {
      all.push({ why: STOPPED });
      continue;
    }
    if (failed === FAILED_MOST) {
      all.push({ why });
      continue;
    }
    asking.onProgress(all.length, parts.length);
    try {
      all.push({ got: await askOne(messages(part), (answer) => read(answer, part), asking) });
      failed = 0;
    } catch (error) {
      if (!(error instanceof PmError) || (all.length === 0 && error.code !== null)) throw error;
      failed += 1;
      why = error.message;
      all.push({ why });
    }
  }
  return all;
}
