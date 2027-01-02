// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Travel page's door to PM: the calls it makes, each over the bridge (src/kit/host.ts). The frame
// has no network and no `localStorage` of its own; this file and the page's start-up (frame/) are the
// only places that know that.
//
// What PM answers is read defensively: a reply that is not the shape the call documents says so
// (`PmAnswerError`) instead of being used. What PM refuses comes out as a `PmError` whose text is PM's
// own sentence, ready to be shown.

import { ModCallError, type ModHost } from "../../../../src/kit/host";
import type { MapLayer, PlaceOffered } from "../../../../src/kit/mapData";
import type { TripsLeft } from "../../../../src/kit/tripData";
import type { Had } from "../tickets/have";
import type { Entry } from "../trips/calendar";
import type { Wanted } from "../trips/papers";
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
    super(say("PM's answer to {call} wasn't what Travel expected.", { call }));
    this.name = "PmAnswerError";
  }
}

/** The codes the page acts on (pm.test.ts pins them to the Rust ones). Every other refusal is only shown, in
 *  PM's words. */
export const STALE_REVISION = "MOD-4001";
export const PERMISSION_OFF = "MOD-2001";
export const NOT_THERE = "MOD-4002";
export const TOO_FAST = "MOD-3001";
export const NO_MODEL = "MOD-5004";

let current: ModHost | null = null;

/** The revision each key was last read or written at: a write names it, and PM refuses one made over
 *  a value that changed since. A key never read has none, and is never written. */
const revisions = new Map<string, number>();

/** Connect the page to PM (the frame's start-up) or, with null, let go. */
export function connectPm(host: ModHost | null): void {
  current = host;
  revisions.clear();
}

async function call(method: string, args: unknown): Promise<unknown> {
  if (!current) throw new PmError(say("Travel isn't connected to PM."));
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

/** Store `value` over the revision the key was read at. A stale write is refused (`STALE_REVISION`) and
 *  nothing is overwritten: read the key again first. */
export async function setStored(key: string, value: unknown): Promise<void> {
  const expectedRevision = revisions.get(key);
  if (expectedRevision === undefined) {
    throw new PmError(say("That was never read, so it won't be saved over."));
  }
  const reply = await call("storage.set", { key, value, expectedRevision });
  if (!isRecord(reply) || !isWhole(reply.revision)) throw new PmAnswerError("storage.set");
  revisions.set(key, reply.revision);
}

/** Ask the person, in PM's own list, which flights, trains and stays of their calendars to bring in. What they
 *  pick comes as `bookings.picked`; nothing comes when they close it. What Travel has already isn't offered again. */
export async function askForBookings(have: readonly Had[]): Promise<void> {
  await call("ui.pickBookings", { have });
}

/** The same with their documents, those that have one of the wanted words first. They come as `documents.picked`. */
export async function askForDocuments(wanted: Wanted): Promise<void> {
  await call("ui.pickDocuments", wanted);
}

/** Open a document they picked in PM's own reader. PM refuses one that is gone (`NOT_THERE`). */
export async function openDocument(key: string): Promise<void> {
  await call("ui.openPickedDocument", { key });
}

/** Have the person say where this picture goes, in their system's own window. False when they closed it. */
export async function savePicture(name: string, png: string): Promise<boolean> {
  const reply = await call("ui.savePicture", { name, png });
  if (!isRecord(reply) || typeof reply.saved !== "boolean") {
    throw new PmAnswerError("ui.savePicture");
  }
  return reply.saved;
}

/** The most of a file in one call, written as JSON within JSON: PM takes 1 MiB, with its name around it. */
export const FILE_MOST = 1_000_000;

/** The same for a file of Travel's own data. */
export async function saveFile(name: string, json: string): Promise<boolean> {
  const reply = await call("ui.saveFile", { name, json });
  if (!isRecord(reply) || typeof reply.saved !== "boolean") throw new PmAnswerError("ui.saveFile");
  return reply.saved;
}

/** Put these dates on PM's Calendar, in place of the ones sent before. */
export async function setCalendar(entries: readonly Entry[]): Promise<void> {
  const reply = await call("calendar.overlay.set", { entries });
  if (!isRecord(reply) || !isWhole(reply.count)) throw new PmAnswerError("calendar.overlay.set");
}

/** Leave this for World Map, in place of what was left before. */
export async function setMapLayer(layer: MapLayer): Promise<void> {
  const reply = await call("map.layer.set", layer);
  if (!isRecord(reply) || !isWhole(reply.count)) throw new PmAnswerError("map.layer.set");
}

/** Leave the days and towns of the trips for Health, in place of what was left before. */
export async function setTrips(trips: TripsLeft): Promise<void> {
  const reply = await call("trips.set", trips);
  if (!isRecord(reply) || !isWhole(reply.count)) throw new PmAnswerError("trips.set");
}

/** Show these to the person in PM's own window, to tick the ones PM should know. What they tick isn't told. */
export async function offerPlaces(places: readonly PlaceOffered[]): Promise<void> {
  await call("places.offer", { places });
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

/** As long as an answer may be, in tokens. */
const ANSWER_MOST = 3000;

/** Ask the model the person chose for background work, and give back its words. PM asks them first the first time,
 *  so it can take as long as they do. With `onlyHere`, a model on this computer answers or none does. */
export async function askModel(
  messages: readonly ChatMessage[],
  onlyHere: boolean,
): Promise<string> {
  const where = onlyHere ? { only: "this-computer" } : {};
  const reply = await call("ai.complete", { messages, maxTokens: ANSWER_MOST, ...where });
  if (!isRecord(reply) || typeof reply.text !== "string") throw new PmAnswerError("ai.complete");
  return reply.text;
}
