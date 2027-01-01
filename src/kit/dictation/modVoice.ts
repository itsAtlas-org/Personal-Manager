// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Spoken words for the text boxes in a mod's page (#1268, mod API 1.9): the kit's dictation, asking PM over
// the bridge. PM has the microphone and does the listening; what reaches the page is text, and how loud it
// is. First-party only for now, and outside the mod API's stability promise: a mod asks for `voice.words`.
//
// PM's words come as events, the answer that gives their number as the call's. Which is first isn't said, so
// events nobody knows the number of yet wait for it.

import type { DictationBegun, DictationEvent } from "../../lib/types";
import type { HostEvent, ModHost } from "../host";
import type { Voice } from "./controller";
import { say } from "../lib/plainWords";

export const VOICE_PERMISSION = "voice.words";
export const VOICE_CALL = {
  /** `{on, others?}`: whether the Voice mod runs, which is the person's switch, and whether `start` takes
   *  `others`. */
  status: "voice.status",
  /** `{again?, others?}`, answered `{id, company, live, checked}`. PM refuses it unless the person has just
   *  pressed something. `others`: this page shows what sounded like somebody else. */
  start: "voice.start",
  /** `{id, drop?, tidy?}`. The last words still come, unless they are dropped. `tidy`, after `tidying` and
   *  once the page shows who reads them for that: go on and tidy them up. PM doesn't without it. */
  stop: "voice.stop",
} as const;
export const VOICE_EVENT = {
  /** `{id, event}`, the event one of `DictationEvent`. */
  heard: "voice.heard",
  /** Ask `voice.status` again. */
  changed: "voice.changed",
} as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const orNull = <T>(is: (v: unknown) => v is T, v: unknown): v is T | null => v === null || is(v);

/** The event as PM sent it, or null for one this page doesn't know: a later PM may tell more. */
function readDictationEvent(v: unknown): DictationEvent | null {
  if (!isRecord(v)) return null;
  const { kind, level, hint, done, text, sent_to, why, again } = v;
  switch (kind) {
    case "open":
      return { kind };
    case "level":
      return isNumber(level) ? { kind, level } : null;
    case "nothing":
      return isText(hint) ? { kind, hint } : null;
    case "words":
      return Array.isArray(done) && done.every(isText) && isText(text)
        ? { kind, done, text }
        : null;
    case "saying":
    case "another":
      return isText(text) ? { kind, text } : null;
    case "tidying":
      return orNull(isText, sent_to) ? { kind, sent_to } : null;
    case "tidied":
      return isText(text) ? { kind, text } : null;
    case "over":
      return orNull(isText, why) && orNull(isNumber, again) ? { kind, why, again } : null;
    default:
      return null;
  }
}

function readBegun(v: unknown): DictationBegun {
  if (
    !isRecord(v) ||
    !isNumber(v.id) ||
    !orNull(isText, v.company) ||
    typeof v.live !== "boolean"
  ) {
    throw new Error(say("PM's answer wasn't what this page expected."));
  }
  // An older PM writes down everybody.
  return { id: v.id, company: v.company, live: v.live, checked: v.checked === true };
}

type Hear = (event: DictationEvent) => void;

/** PM's voice, for a page's text boxes. Listens to `host` for as long as the page lives. */
export function modVoice(host: ModHost): Voice {
  const hearing = new Map<number, Hear>();
  /** Calls PM hasn't answered with a number, and what came for a number nobody knows meanwhile. */
  let asking = 0;
  let early: { id: number; event: DictationEvent }[] = [];

  const tell = (id: number, event: DictationEvent) => {
    const hear = hearing.get(id);
    if (event.kind === "over") hearing.delete(id);
    hear?.(event);
  };
  const lost = () => {
    // Words may be among what this page was too slow for, or the end: better none than some.
    for (const id of [...hearing.keys()]) {
      void host.call(VOICE_CALL.stop, { id, drop: true }).catch(() => {});
      const why = say("This page was too busy to keep up, so PM stopped listening.");
      tell(id, { kind: "over", why, again: null });
    }
  };
  host.onEvent(({ name, payload, missed }: HostEvent) => {
    if (missed) lost();
    if (name !== VOICE_EVENT.heard || !isRecord(payload) || !isNumber(payload.id)) return;
    const { id } = payload;
    const event = readDictationEvent(payload.event);
    if (!event) return;
    if (hearing.has(id)) tell(id, event);
    else if (asking > 0) early.push({ id, event });
  });

  // An older PM refuses what it doesn't know.
  let knows: Promise<boolean> | null = null;
  const knowsOthers = () =>
    (knows ??= host.call(VOICE_CALL.status).then(
      (v) => isRecord(v) && v.others === true,
      () => false,
    ));

  const begin = async (args: object, hear: Hear): Promise<DictationBegun> => {
    asking += 1;
    try {
      const others = (await knowsOthers()) ? { others: true } : {};
      const begun = readBegun(await host.call(VOICE_CALL.start, { ...args, ...others }));
      hearing.set(begun.id, hear);
      const mine = early.filter(({ id }) => id === begun.id);
      for (const { id, event } of mine) tell(id, event);
      return begun;
    } catch (e) {
      // PM's own sentence, without the error's name before it.
      throw e instanceof Error ? e.message : String(e);
    } finally {
      asking -= 1;
      if (asking === 0) early = [];
    }
  };

  return {
    start: (hear) => begin({}, hear),
    retry: (again, hear) => begin({ again }, hear),
    stop: (id) => host.call(VOICE_CALL.stop, { id }),
    drop: (id) => host.call(VOICE_CALL.stop, { id, drop: true }),
    tidy: (id) => host.call(VOICE_CALL.stop, { id, tidy: true }),
  };
}

/** Follow whether the person has voice input on: `tell` hears it now and whenever it changes. A PM that
 *  doesn't know the call, or refuses it, has none. Returns the way to stop. */
export function followVoice(host: ModHost, tell: (on: boolean) => void): () => void {
  let asked = 0;
  let gone = false;
  const ask = () => {
    const mine = ++asked;
    const answer = (on: boolean) => {
      if (!gone && mine === asked) tell(on);
    };
    void host
      .call(VOICE_CALL.status)
      .then((v) => isRecord(v) && v.on === true)
      .then(answer, () => answer(false));
  };
  const stop = host.onEvent(({ name }) => {
    // The person may have taken the permission back, or given it.
    if (name === VOICE_EVENT.changed || name === "grants.changed") ask();
    // PM listens for nobody it has said goodbye to.
    if (name === "mod.paused" || name === "session.closed") {
      asked += 1;
      tell(false);
    }
  });
  ask();
  return () => {
    gone = true;
    stop();
  };
}
