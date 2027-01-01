// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts), and its theme
// (frame/theme.ts). What PM answers is read defensively; what PM refuses comes out as a `PmError` whose
// text is PM's own sentence, ready to be shown.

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

/** Another window wrote the key first (pm.test.ts pins it to the Rust code). */
export const STALE_REVISION = "MOD-4001";

let current: ModHost | null = null;
/** The revision the key was last read or written at: a write names it, and PM refuses one made over a
 *  value that changed since. */
let revision: number | null = null;

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revision = null;
}

async function call(method: string, args: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("Daily quote isn't connected to PM."));
  try {
    return await current.call(method, args);
  } catch (error) {
    if (error instanceof ModCallError) throw new PmError(error.message, error.code);
    throw new PmError(error instanceof Error ? error.message : say("PM didn't answer."));
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Note the revision in PM's answer to a storage call, and give the answer back. */
function revised(reply: unknown): Record<string, unknown> {
  if (!isRecord(reply) || !Number.isSafeInteger(reply.revision)) {
    throw new PmError(say("PM's answer wasn't what Daily quote expected."));
  }
  revision = reply.revision as number;
  return reply;
}

/** What is kept, or null for nothing yet. */
export async function getStored(): Promise<unknown> {
  return revised(await call("storage.get", { key: "quotes" })).value ?? null;
}

/** Keep `value` over what was read. `PmError.code` is `STALE_REVISION` when that changed since. */
export async function setStored(value: unknown): Promise<void> {
  if (revision === null) throw new PmError(say("That was never read, so it won't be saved over."));
  revised(await call("storage.set", { key: "quotes", value, expectedRevision: revision }));
}

export interface FocusLine {
  id: string;
  text: string;
  /** The small words beside it. */
  detail?: string;
}

/** Give PM the whole list for the line of the day, in place of the one before. */
export async function showOnFocus(items: readonly FocusLine[]): Promise<void> {
  await call("focus.panel.set", { items });
}

/** Ask the person, in PM's own list, for one of their documents. It comes as `document.text`; nothing comes when
 *  they close the list. */
export async function askForDocument(): Promise<void> {
  await call("ui.pickDocumentText", { sure: [], words: [] });
}
