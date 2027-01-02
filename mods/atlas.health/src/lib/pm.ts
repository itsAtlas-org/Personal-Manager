// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts), and its theme
// (frame/theme.ts). What PM answers is read defensively (src/kit/healthData.ts for the figures, tripData.ts for
// the trips); what PM
// refuses comes out as a `PmError` whose text is PM's own sentence, ready to be shown.

import { HostError, ModCallError, type ModHost } from "../../../../src/kit/host";
import { say } from "../../../../src/kit/lib/words";
import {
  HEALTH_CALL,
  HealthAnswerError,
  readHealthAnswer,
  type HealthAnswer,
} from "../../../../src/kit/healthData";
import {
  readTripsAnswer,
  TRIP_CALL,
  TripsAnswerError,
  type TripsOfMod,
} from "../../../../src/kit/tripData";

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
export const CODE = { permissionOff: "MOD-2001" } as const;

let current: ModHost | null = null;
/** The revision the settings were last read or written at: a write names it, and PM refuses one made over
 *  a value that changed since. */
let revision: number | null = null;

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revision = null;
}

const odd = () => new PmError(say("PM's answer wasn't what Health expected."));

async function call(method: string, args: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("Health isn't connected to PM."), null, true);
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

/** The days from `from` to the one before `to`. */
export async function readHealth(from: string, to: string): Promise<HealthAnswer> {
  const reply = await call(HEALTH_CALL.read, { from, to });
  try {
    return readHealthAnswer(reply);
  } catch (error) {
    throw error instanceof HealthAnswerError ? odd() : error;
  }
}

/** The trips that the person's other mods left. Asked for only once they turned that on. */
export async function readTrips(): Promise<TripsOfMod[]> {
  const reply = await call(TRIP_CALL.read, {});
  try {
    return readTripsAnswer(reply);
  } catch (error) {
    throw error instanceof TripsAnswerError ? odd() : error;
  }
}
