// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The News page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts). The
// frame has no network and no `localStorage` of its own; this file and the page's start-up (frame/)
// are the only places that know that.
//
// What PM answers is read defensively: a reply that is not the shape the call documents is the page
// being handed something it cannot use, and says so (`PmAnswerError`) instead of drawing from it.
// What PM refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { ModCallError, type ModHost } from "../../../../src/kit/host";
import { say } from "../../../../src/kit/lib/words";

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
    super(say("PM's answer to {call} wasn't what News expected.", { call }));
    this.name = "PmAnswerError";
  }
}

/** The codes the page acts on (pm.test.ts pins them to the Rust codes of the same names). Every other
 *  refusal is only shown, in PM's words. */
export const CODE = {
  notGranted: "MOD-2001",
  needsPrompt: "MOD-2002",
  declined: "MOD-2004",
  staleRevision: "MOD-4001",
} as const;

/** PM's sentence for a "no" to its question about one call. `declined` is also its answer when the
 *  question had run out, and then the person may have said yes. */
export const SAID_NO = say("The person chose not to allow that.");

let current: ModHost | null = null;

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revisions.clear();
}

async function call(method: string, args: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("News isn't connected to PM."));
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

// --- storage --------------------------------------------------------------------------------------

/** The revision each key was last read or written at: a write names it, and PM refuses one made over
 *  a value that changed since. A key never read has none, and is never written. */
const revisions = new Map<string, number>();

/** What the key holds, or null for nothing stored. */
export async function getStored(key: string): Promise<unknown> {
  const reply = await call("storage.get", { key });
  if (!isRecord(reply) || !isWhole(reply.revision) || !("value" in reply)) {
    throw new PmAnswerError("storage.get");
  }
  revisions.set(key, reply.revision);
  return reply.value;
}

/** Store `value` over the revision the key was read at. A stale write is refused (`PmError.code` is
 *  `CODE.staleRevision`) and nothing is overwritten: read the key again first. */
export async function setStored(key: string, value: unknown): Promise<void> {
  const expectedRevision = revisions.get(key);
  if (expectedRevision === undefined) {
    throw new PmError(say("That was never read, so it won't be saved over."));
  }
  const reply = await call("storage.set", { key, value, expectedRevision });
  if (!isRecord(reply) || !isWhole(reply.revision)) throw new PmAnswerError("storage.set");
  revisions.set(key, reply.revision);
}

// --- the web --------------------------------------------------------------------------------------

/** Open an https address in the person's browser (PM refuses anything else, and says why). */
export async function openUrl(url: string): Promise<void> {
  await call("shell.openLink", { url });
}

/** What a website answered, whatever its status. */
export interface Fetched {
  status: number;
  /** The few headers PM passes on, their names in lower case. */
  headers: Record<string, string>;
  text: string;
}

/** PM sends a body as base64 when it isn't UTF-8 or would grow too large as JSON. Either way the page
 *  wants text: bytes that aren't UTF-8 become replacement characters. */
function decodeBase64(body: string): string {
  let raw: string;
  try {
    raw = atob(body);
  } catch {
    throw new PmAnswerError("net.fetch");
  }
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** GET `url` through PM. Resolves for every status the website gives; rejects only when PM refused to
 *  ask or couldn't reach it. */
export async function fetchText(url: string, headers: Record<string, string>): Promise<Fetched> {
  const reply = await call("net.fetch", { url, headers });
  if (!isRecord(reply) || !isWhole(reply.status) || !isRecord(reply.headers)) {
    throw new PmAnswerError("net.fetch");
  }
  const seen: Record<string, string> = {};
  for (const [name, value] of Object.entries(reply.headers)) {
    if (typeof value === "string") seen[name.toLowerCase()] = value;
  }
  let text: string;
  if (typeof reply.bodyText === "string") text = reply.bodyText;
  else if (typeof reply.bodyBase64 === "string") text = decodeBase64(reply.bodyBase64);
  else throw new PmAnswerError("net.fetch");
  return { status: reply.status, headers: seen, text };
}

// --- Focus ----------------------------------------------------------------------------------------

/** One line of News's panel on PM's Focus. */
export interface FocusLine {
  id: string;
  text: string;
  /** The small words beside it. */
  detail: string;
  /** What a press on it opens. */
  url: string;
}

/** Put these lines on Focus in place of the ones before. */
export async function showOnFocus(items: readonly FocusLine[]): Promise<void> {
  await call("focus.panel.set", { items });
}

// --- the AI model ---------------------------------------------------------------------------------

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface Completion {
  text: string;
  /** The model ran out of room, so the end is missing. */
  truncated: boolean;
  /** The model that answered, "" when PM doesn't say. */
  model: string;
}

function readCompletion(method: string, reply: unknown): Completion {
  if (!isRecord(reply) || typeof reply.text !== "string") throw new PmAnswerError(method);
  return {
    text: reply.text,
    truncated: reply.truncated === true,
    model: typeof reply.model === "string" ? reply.model : "",
  };
}

/** Ask the model the person chose in PM. It can cost them money, and PM asks them first the first
 *  time, so this can take as long as they do. With `keep`, a name for the answer, the model goes on
 *  when this page closes, and the next one gets it from `keptCompletion`. */
export async function complete(
  messages: readonly ChatMessage[],
  maxTokens: number,
  keep?: string,
): Promise<Completion> {
  const named = keep === undefined ? {} : { keep };
  const reply = await call("ai.complete", { messages, maxTokens, ...named });
  return readCompletion("ai.complete", reply);
}

/** The answer PM kept under this name: "running" while the model still writes it, null when PM holds
 *  none. Rejects as `complete` would have. */
export async function keptCompletion(keep: string): Promise<Completion | "running" | null> {
  const reply = await call("ai.kept", { keep });
  if (reply === null) return null;
  if (isRecord(reply) && reply.running === true) return "running";
  return readCompletion("ai.kept", reply);
}
