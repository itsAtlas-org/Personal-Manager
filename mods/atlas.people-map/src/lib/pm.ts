// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts), and its theme
// (frame/theme.ts). What PM answers is read defensively (src/kit/relationData.ts for the people); what PM
// refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { HostError, ModCallError, type ModHost } from "../../../../src/kit/host";
import { say } from "../../../../src/kit/lib/words";
import {
  RelationAnswerError,
  readRelationsPage,
  type RelatedPerson,
  type RelationsPage,
} from "../../../../src/kit/relationData";

/** PM refused or failed a call. Its text is PM's own sentence, never the call's arguments. */
export class PmError extends Error {
  /** PM's stable code, or null when the call never reached PM or its answer made no sense. */
  readonly code: string | null;
  /** The connection to PM has ended, so no later call will do better. */
  readonly gone: boolean;

  constructor(message: string, code: string | null = null, gone = false) {
    super(message);
    this.name = "PmError";
    this.code = code;
    this.gone = gone;
  }
}

/** The codes the page acts on (store.test.ts pins them to PM's list). Every other refusal is treated alike. */
export const CODE = { permissionOff: "MOD-2001", tooFast: "MOD-3001" } as const;

let current: ModHost | null = null;
/** The revision the settings were last read or written at: a write names it, and PM refuses one made over
 *  a value that changed since. */
let revision: number | null = null;

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revision = null;
}

const odd = () => new PmError(say("PM's answer wasn't what People Map expected."));

async function call(method: string, args: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("People Map isn't connected to PM."), null, true);
  try {
    return await current.call(method, args);
  } catch (error) {
    if (error instanceof ModCallError) throw new PmError(error.message, error.code);
    const gone = error instanceof HostError && error.kind !== "queue-full";
    throw new PmError(
      error instanceof Error ? error.message : say("PM didn't answer."),
      null,
      gone,
    );
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Note the revision in PM's answer to a storage call, and give the answer back. */
function revised(reply: unknown): Record<string, unknown> {
  if (!isRecord(reply) || !Number.isSafeInteger(reply.revision)) throw odd();
  revision = reply.revision as number;
  return reply;
}

/** What is kept, or null for nothing yet. */
export async function getStored(): Promise<unknown> {
  return revised(await call("storage.get", { key: "settings" })).value ?? null;
}

/** Keep `value` over what was read. */
export async function setStored(value: unknown): Promise<void> {
  if (revision === null) throw new PmError(say("That was never read, so it won't be saved over."));
  revised(await call("storage.set", { key: "settings", value, expectedRevision: revision }));
}

/** Open PM's People tab, on that person. */
export async function openContact(person: string): Promise<void> {
  const reply = await call("ui.openContact", { person });
  if (!isRecord(reply) || reply.opened !== true) throw odd();
}

async function relationsPage(cursor: string | null): Promise<RelationsPage> {
  const reply = await call("people.relations", cursor === null ? {} : { cursor });
  try {
    return readRelationsPage(reply);
  } catch (error) {
    throw error instanceof RelationAnswerError ? odd() : error;
  }
}

/** How often a page is asked for again because PM said "too fast", and how long the page waits first. */
const MOST_PAUSES = 5;
const PAUSE_MS = 1000;

export interface Everybody {
  people: RelatedPerson[];
  others: number;
}

/** Everybody who has a relation or is one, page by page, each once. */
export async function readEverybody(
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<Everybody> {
  const found = new Map<string, RelatedPerson>();
  let cursor: string | null = null;
  let pauses = 0;
  for (;;) {
    try {
      const { people, next, others } = await relationsPage(cursor);
      for (const person of people) found.set(person.person, person);
      if (next === null) return { people: [...found.values()], others };
      // A list that leads back to where it is would never end.
      if (next === cursor) throw odd();
      cursor = next;
    } catch (error) {
      const tooFast = error instanceof PmError && error.code === CODE.tooFast;
      if (!tooFast || pauses === MOST_PAUSES) throw error;
      pauses += 1;
      await wait(PAUSE_MS);
    }
  }
}
