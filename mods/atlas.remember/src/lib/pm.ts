// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Remember's door to PM: the calls it makes, each over the bridge (src/kit/host.ts). The frame has no network and no
// `localStorage` of its own; this file and the page's start-up (frame/) are the only places that know that.
//
// What PM answers is read defensively: a reply that is not the shape the call documents says so (`PmAnswerError`)
// instead of being used. What PM refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { ModCallError, type ModHost } from "../../../../src/kit/host";
import { PICK_PEOPLE_CALL } from "../../../../src/kit/peoplePick";
import { isoToDate } from "../../../../src/kit/lib/dateField";
import { say } from "../../../../src/kit/lib/words";
import type { FocusLine } from "../recall/focus";
import type { Order, Thing } from "../recall/things";
import type { Coming, EventLink } from "../recall/types";

/** PM refused or failed a call. Its text is PM's own sentence, never the call's arguments. */
export class PmError extends Error {
  /** PM's stable code, or null when the call never reached PM. */
  readonly code: string | null;

  constructor(message: string, code: string | null = null) {
    super(message);
    this.name = "PmError";
    this.code = code;
  }
}

/** PM answered, but not in the shape the call documents. */
export class PmAnswerError extends PmError {
  constructor(call: string) {
    super(say("PM's answer to {call} wasn't what Remember expected.", { call }));
    this.name = "PmAnswerError";
  }
}

/** The codes the page acts on (pm.test.ts pins them to the Rust ones). Every other refusal is only shown, in PM's
 *  words. */
export const STALE_REVISION = "MOD-4001";
export const TOO_FAST = "MOD-3001";
export const NO_MODEL = "MOD-5004";

let current: ModHost | null = null;

/** The revision each key was last read or written at: a write names it, and PM refuses one made over a value that
 *  changed since. A key never read has none, and is never written. */
const revisions = new Map<string, number>();

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revisions.clear();
}

async function call(method: string, args?: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("Remember isn't connected to PM."));
  try {
    return await current.call(method, args);
  } catch (error) {
    if (error instanceof ModCallError) throw new PmError(error.message, error.code);
    throw new PmError(error instanceof Error ? error.message : say("PM didn't answer."));
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isWhole = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** What the key holds, or null for nothing stored. */
export async function getStored(key: string): Promise<unknown> {
  const reply = await call("storage.get", { key });
  if (!isRecord(reply) || !isWhole(reply.revision) || !("value" in reply)) {
    throw new PmAnswerError("storage.get");
  }
  revisions.set(key, reply.revision);
  return reply.value;
}

/** A key that nobody wrote yet, as far as is known. Is that wrong, then PM refuses the first write to it. */
export function assumeEmpty(key: string): void {
  revisions.set(key, 0);
}

/** PM takes only a few writes a second that need more room (`STORAGE_GROWTH_PER_SECOND` in limits.rs), and a big deck has
 *  more: they wait for their turn. */
const WAIT_MS = 400;
const WAITS = 30;

async function inTime(method: string, args: unknown): Promise<unknown> {
  for (let waited = 0; ; waited += 1) {
    try {
      return await call(method, args);
    } catch (error) {
      const isFast = error instanceof PmError && error.code === TOO_FAST;
      if (!isFast || waited === WAITS) throw error;
      await new Promise((go) => setTimeout(go, WAIT_MS));
    }
  }
}

/** Store `value` over the revision the key was read at. A stale write is refused (`STALE_REVISION`) and nothing is
 *  overwritten: read the key again first. */
export async function setStored(key: string, value: unknown): Promise<void> {
  const expectedRevision = revisions.get(key);
  if (expectedRevision === undefined) {
    throw new PmError(say("That was never read, so it won't be saved over."));
  }
  const reply = await inTime("storage.set", { key, value, expectedRevision });
  if (!isRecord(reply) || !isWhole(reply.revision)) throw new PmAnswerError("storage.set");
  revisions.set(key, reply.revision);
}

/** Where this page stands: in its tab, or in its panel on Focus, opened by the press on a line. */
export async function askWhere(): Promise<{ line: string } | null> {
  const reply = await call("ui.where");
  if (!isRecord(reply)) throw new PmAnswerError("ui.where");
  if (reply.on === "tab") return null;
  if (reply.on !== "focus" || typeof reply.line !== "string") throw new PmAnswerError("ui.where");
  return { line: reply.line };
}

/** How tall the page is: PM's box round it on Focus is as tall as this. */
export const sayHeight = (height: number): void => current?.resize(height);

/** As far ahead as PM looks, and as much as it gives. */
const AGENDA = { days: 60, limit: 250 };

const isComing = (v: unknown): v is Coming =>
  isRecord(v) &&
  (v.uid === null || typeof v.uid === "string") &&
  typeof v.title === "string" &&
  typeof v.start === "string" &&
  typeof v.allDay === "boolean" &&
  typeof v.recurring === "boolean";

/** What is coming up on PM's calendar, soonest first. */
export async function getComing(): Promise<Coming[]> {
  const reply = await call("calendar.agenda", AGENDA);
  if (!isRecord(reply) || !Array.isArray(reply.events) || !reply.events.every(isComing)) {
    throw new PmAnswerError("calendar.agenda");
  }
  return reply.events.map(({ uid, title, start, allDay, recurring }) => ({
    uid,
    title,
    start,
    allDay,
    recurring,
  }));
}

/** Put these lines on Remember's panel on Focus, in place of the ones sent before. */
export async function setFocus(items: readonly FocusLine[]): Promise<void> {
  const reply = await call("focus.panel.set", { items });
  if (!isRecord(reply) || !isWhole(reply.count)) throw new PmAnswerError("focus.panel.set");
}

const dayOrNone = (v: unknown): v is string | undefined =>
  v === undefined || (typeof v === "string" && isoToDate(v) !== null);

const isOrder = (v: unknown): v is Order =>
  isRecord(v) &&
  typeof v.id === "string" &&
  dayOrNone(v.on) &&
  dayOrNone(v.next) &&
  (v.paused === undefined || typeof v.paused === "boolean");

/** Tell PM's assistant what there is, in place of what it was told before, and get what the person said yes to since. */
export async function listThings(things: readonly Thing[]): Promise<Order[]> {
  const reply = await call("assistant.things.set", { things });
  if (!isRecord(reply) || !Array.isArray(reply.orders) || !reply.orders.every(isOrder)) {
    throw new PmAnswerError("assistant.things.set");
  }
  return reply.orders;
}

/** Ask the person, in PM's own list, whom they want to remember and what of them, with whoever is at the event first.
 *  What they tick comes as `people.picked`; nothing comes when they close it. */
export async function askForPeople(event: EventLink | null): Promise<void> {
  await call(PICK_PEOPLE_CALL, event === null ? {} : { event });
}

/** The same with one of their documents. It comes as `document.text`. */
export async function askForDocument(): Promise<void> {
  await call("ui.pickDocumentText", { sure: [], words: [] });
}

export interface Paper {
  title: string;
  text: string;
  /** There was more than PM hands over. */
  cut: boolean;
}

/** What `document.text` carries, or null for anything else. */
export function readPaper(raw: unknown): Paper | null {
  if (!isRecord(raw)) return null;
  const { title, text, cut } = raw;
  if (typeof title !== "string" || typeof text !== "string" || typeof cut !== "boolean")
    return null;
  return { title, text, cut };
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

/** As long as an answer may be, in tokens. */
const ANSWER_MOST = 3000;

/** Ask the model the person chose for background work, and give back its words. PM asks them first the first time, so
 *  it can take as long as they do. With `onlyHere`, a model on this computer answers or none does. */
export async function askModel(
  messages: readonly ChatMessage[],
  onlyHere: boolean,
): Promise<string> {
  const where = onlyHere ? { only: "this-computer" } : {};
  const reply = await call("ai.complete", { messages, maxTokens: ANSWER_MOST, ...where });
  if (!isRecord(reply) || typeof reply.text !== "string") throw new PmAnswerError("ai.complete");
  return reply.text;
}
