// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page works with.

/** A day, as `YYYY-MM-DD`. */
export type Day = string;

export type Unit = "week" | "month" | "year";

/** What a person fills in. */
export interface SubscriptionDraft {
  name: string;
  /** In the currency's smallest unit (pence, cents, whole yen), so sums are exact. */
  amount: number;
  /** An ISO 4217 code. */
  currency: string;
  /** "Every 3 months" is 3 and `month`. */
  every: number;
  unit: Unit;
  /** A day it is charged. Every later charge is counted from it, never from the one before: from the
   *  31st, February's is the 28th and March's the 31st again. */
  from: Day;
  /** How many days before a charge is the last day to cancel, or null when that doesn't matter. */
  cancelDays: number | null;
  note: string;
}

export interface Subscription extends SubscriptionDraft {
  id: string;
  /** The day the person said they had stopped it, or null while it goes on. */
  stopped: Day | null;
  /** The calendar's own id of the event it was brought in from, or null for one that was typed. */
  source: string | null;
}

/** A repeating event brought in from a calendar, until the person has said what it costs. */
export interface Waiting {
  id: string;
  source: string | null;
  name: string;
  next: Day;
  /** Null when PM couldn't tell how often it repeats. */
  repeat: { every: number; unit: Unit } | null;
}

export interface MoneyState {
  /** What is kept has been read. */
  ready: boolean;
  subscriptions: readonly Subscription[];
  /** Brought in from a calendar, with something still to fill in. */
  waiting: readonly Waiting[];
  /** What is kept can't be read, so it is left alone and nothing can be changed. */
  locked: boolean;
  /** What went wrong, in words, until it is dismissed. */
  notice: string | null;
}

export interface MoneyStore {
  get(): MoneyState;
  subscribe(listener: () => void): () => void;
  /** Read what is kept and put the dates on the Calendar. */
  start(): Promise<void>;
  add(draft: SubscriptionDraft): void;
  /** Change one. One that was stopped goes on again. */
  change(id: string, draft: SubscriptionDraft): void;
  stop(id: string): void;
  remove(id: string): void;
  /** Ask PM for its list of a calendar's repeating events. What is ticked there comes to `bringIn`. */
  pick(): void;
  bringIn(picked: readonly Omit<Waiting, "id">[]): void;
  /** One that waited is a subscription now. */
  finish(id: string, draft: SubscriptionDraft): void;
  /** One that waited isn't a subscription. */
  leaveOut(id: string): void;
  dismissNotice(): void;
  /** Resolves when nothing is on its way to PM any more. */
  idle(): Promise<void>;
  /** The page is going. */
  close(): void;
}
