// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The subscriptions as PM keeps them in the person's Google Calendar, and what comes back when somebody
// changes one there. Finances never writes to a calendar: it leaves this list with PM, PM asks the person
// before it writes anything, and a change made in Google is only ever offered here.

import { formatDateOnly } from "../../../../src/kit/lib/format";
import { amountText, isCurrency, moneyText, readAmount } from "../../../../src/kit/lib/money";
import { tidyLine } from "./line";
import { EVERY_MOST, isDay } from "./recur";
import { CANCEL_MOST, NAME_MOST, NOTE_MOST, type Read } from "./stored";
import type {
  Day,
  GoogleChange,
  GoogleState,
  Subscription,
  SubscriptionDraft,
  Unit,
} from "./types";
import { say, sayCount } from "../../../../src/kit/lib/words";

/** An item of `calendar.sync.set`. */
export interface SyncItem {
  key: string;
  title: string;
  start: Day;
  repeat: { every: number; unit: Unit };
  lines: string[];
  uid: string | null;
}

/** What PM puts around its own part of a description, which no line may hold. */
const MARKS = [", kept up to date by PM]", "[end of the part PM writes]"];

/** What an event says under its title, a line each: for a person to read, and for `readLines`. */
function lines(sub: SubscriptionDraft, amounts: boolean): string[] {
  const { amount, currency, cancelDays, note } = sub;
  const out: string[] = [];
  if (amounts)
    out.push(
      say("Amount: {amount} {currency}", { amount: amountText(amount, currency), currency }),
    );
  if (cancelDays !== null)
    out.push(say("Cancel by: {cancelDays} before a charge", { cancelDays: daysText(cancelDays) }));
  if (note !== "" && !MARKS.some((mark) => note.includes(mark)))
    out.push(say("Note: {note}", { note }));
  return out;
}

const daysText = (days: number) => sayCount(days, "{n} day", "{n} days");

/** The ones that go on, as PM takes them. */
export const syncItems = (subs: readonly Subscription[], amounts: boolean): SyncItem[] =>
  subs
    .filter((sub) => sub.stopped === null)
    .map((sub) => ({
      key: sub.id,
      title: sub.name,
      start: sub.from,
      repeat: { every: sub.every, unit: sub.unit },
      lines: lines(sub, amounts),
      uid: sub.source,
    }));

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function readRepeat(raw: unknown): GoogleChange["repeat"] {
  if (raw === "ends" || raw === "other") return raw;
  if (raw === null || raw === undefined) return null;
  if (!isFields(raw)) return "other";
  const { every, unit } = raw;
  if (typeof every !== "number" || !Number.isInteger(every) || every < 1 || every > EVERY_MOST) {
    return "other";
  }
  return unit === "week" || unit === "month" || unit === "year" ? { every, unit } : "other";
}

function readChange(raw: unknown): GoogleChange[] {
  if (!isFields(raw) || typeof raw.key !== "string") return [];
  const { key, gone, title, start } = raw;
  const said = Array.isArray(raw.lines) ? raw.lines.filter((l) => typeof l === "string") : null;
  return [
    {
      key,
      gone: gone === true,
      title: typeof title === "string" ? title : null,
      start: isDay(start) ? start : null,
      repeat: readRepeat(raw.repeat),
      lines: said,
    },
  ];
}

/** What `calendar.sync.get` answers, or null when it isn't that. */
export function readGoogle(raw: unknown): GoogleState | null {
  if (!isFields(raw) || typeof raw.on !== "boolean" || !Array.isArray(raw.changes)) return null;
  return { on: raw.on, problem: raw.problem === true, changes: raw.changes.flatMap(readChange) };
}

/** What the lines of an event say, as far as they can be read. A line that isn't there says nothing, but
 *  for the note and the days to cancel, which somebody may have taken out. */
function readLines(said: readonly string[], sub: SubscriptionDraft): Partial<SubscriptionDraft> {
  const of = (name: string): string | null => {
    const line = said.find((l) => l.toLowerCase().startsWith(`${name}:`));
    return line === undefined ? null : line.slice(name.length + 1).trim();
  };
  const out: Partial<SubscriptionDraft> = {};
  const money = of("amount");
  if (money !== null) {
    const code = /\b[A-Z]{3}\b/.exec(money)?.[0] ?? sub.currency;
    const amount = readAmount(money.replace(/[^\d.,]/g, ""), code);
    if (amount !== null && isCurrency(code)) Object.assign(out, { amount, currency: code });
  }
  const cancel = of("cancel by");
  const days = cancel === null ? null : Number(/^\d{1,3}/.exec(cancel)?.[0] ?? NaN);
  if (days === null || (Number.isInteger(days) && days <= CANCEL_MOST)) out.cancelDays = days;
  out.note = tidyLine(of("note") ?? "", NOTE_MOST);
  return out;
}

/** What a change would make of a subscription. */
export interface Offer {
  sub: Subscription;
  /** What is different, in words. */
  said: string[];
  /** The subscription with the change, or null when there is nothing Finances could take over. */
  draft: SubscriptionDraft | null;
  /** It is over in Google: deleted there, or given a last day. */
  over: "gone" | "ends" | null;
}

export function offerOf(sub: Subscription, change: GoogleChange): Offer {
  if (change.gone) return { sub, said: [], draft: null, over: "gone" };
  const said: string[] = [];
  const draft: SubscriptionDraft = {
    name: sub.name,
    amount: sub.amount,
    currency: sub.currency,
    every: sub.every,
    unit: sub.unit,
    from: sub.from,
    cancelDays: sub.cancelDays,
    note: sub.note,
  };
  let takes = false;
  const take = (part: Partial<SubscriptionDraft>, words: string) => {
    Object.assign(draft, part);
    said.push(words);
    takes = true;
  };
  const name = change.title === null ? "" : tidyLine(change.title, NAME_MOST);
  if (name !== "" && name !== sub.name) take({ name }, say("It is called {name}", { name }));
  if (change.start !== null && change.start !== sub.from) {
    take(
      { from: change.start },
      say("It counts from {start}", { start: formatDateOnly(change.start) }),
    );
  }
  const { repeat } = change;
  if (repeat === "other") said.push(say("It repeats in a way Finances can't keep"));
  else if (repeat !== null && repeat !== "ends") {
    const { every, unit } = repeat;
    if (every !== sub.every || unit !== sub.unit) {
      take({ every, unit }, comesEvery(every, unit));
    }
  }
  if (change.lines !== null) {
    const now = readLines(change.lines, sub);
    const { amount = sub.amount, currency = sub.currency } = now;
    if (amount !== sub.amount || currency !== sub.currency) {
      take({ amount, currency }, say("It costs {amount}", { amount: moneyText(amount, currency) }));
    }
    if (now.cancelDays !== undefined && now.cancelDays !== sub.cancelDays) {
      take(
        { cancelDays: now.cancelDays },
        now.cancelDays === null
          ? say("There is no last day to cancel")
          : say("It has to be cancelled {cancelDays} ahead", {
              cancelDays: daysText(now.cancelDays),
            }),
      );
    }
    if (now.note !== undefined && now.note !== sub.note) {
      take(
        { note: now.note },
        now.note === ""
          ? say("The note is gone")
          : say("The note says: {note}", { note: now.note }),
      );
    }
  }
  if (said.length === 0 && repeat !== "ends") {
    said.push(say("The words PM wrote in its description are changed or gone"));
  }
  return { sub, said, draft: takes ? draft : null, over: repeat === "ends" ? "ends" : null };
}

/** The offers there are, for subscriptions that are still here. */
export const offersOf = (
  subs: readonly Subscription[],
  changes: readonly GoogleChange[],
): Offer[] =>
  changes.flatMap((change) => {
    const sub = subs.find((s) => s.id === change.key && s.stopped === null);
    return sub ? [offerOf(sub, change)] : [];
  });

// ---- the one setting ----

export interface Settings {
  /** The amounts go to Google Calendar too. */
  amounts: boolean;
}

export const NO_SETTINGS: Settings = { amounts: true };

export function readSettings(raw: unknown): Read<Settings> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1 || typeof raw.amounts !== "boolean") {
    return { kind: "unreadable" };
  }
  return { kind: "ok", value: { amounts: raw.amounts } };
}

function comesEvery(every: number, unit: Unit): string {
  if (unit === "week") return sayCount(every, "It comes every week", "It comes every {n} weeks");
  if (unit === "month") return sayCount(every, "It comes every month", "It comes every {n} months");
  return sayCount(every, "It comes every year", "It comes every {n} years");
}

export const writeSettings = ({ amounts }: Settings): unknown => ({ v: 1, amounts });
