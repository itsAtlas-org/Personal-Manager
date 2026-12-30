// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: what is kept, with what the person just did to it, and the dates that
// puts on PM's Calendar. The Calendar gets the whole set each time, after what it is made of is stored.

import { askForEvents, setCalendar } from "../lib/pm";
import { reasonOf, shelf, type Change, type Queue } from "../lib/shelf";
import { calendarEntries } from "./calendar";
import { readDraft, readSubscriptions, SUBSCRIPTIONS_MOST, writeSubscriptions } from "./stored";
import type {
  Day,
  MoneyState,
  MoneyStore,
  Subscription,
  SubscriptionDraft,
  Waiting,
} from "./types";
import { newOnes, readWaiting, WAITING_MOST, writeWaiting } from "./waiting";

export interface StoreEnv {
  today(): Day;
  newId(): string;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** How often an open page looks whether a new day has begun. */
const LOOK_EVERY = 5 * 60_000;

const NOT_SAVED = "Your change wasn't saved.";
const NOT_ON_CALENDAR = "The dates on PM's Calendar couldn't be brought up to date.";
const NOT_VALID = "That subscription can't be kept as it is.";
const FULL = `You have ${SUBSCRIPTIONS_MOST} subscriptions, which is as many as Finances keeps. Delete one to add another.`;
const NOT_BROUGHT =
  "What you brought in couldn't be kept. Open this tab again, or update Finances, to try again.";
const WAITING_FULL = `Finances keeps ${WAITING_MOST} events waiting at most, so not all of them came in. Finish some first.`;

export function createMoneyStore(env: StoreEnv): MoneyStore {
  const listeners = new Set<() => void>();
  let state: MoneyState = {
    ready: false,
    subscriptions: [],
    waiting: [],
    locked: false,
    notice: null,
  };
  let closed = false;
  let timer: unknown = null;
  /** The day the Calendar's dates were last worked out for. */
  let sentOn: Day | null = null;
  let sending = false;

  /** Every write, one after the other. */
  let writes: Promise<unknown> = Promise.resolve();
  const queue: Queue = (job) => {
    const done = writes.then(job).catch(() => null);
    writes = done;
    return done;
  };

  function set(patch: Partial<MoneyState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  /** Once more after everything queued: several changes in a row send one set. */
  function sendDates() {
    if (sending) return;
    sending = true;
    void queue(async () => {
      sending = false;
      if (state.locked) return;
      const today = env.today();
      try {
        await setCalendar(calendarEntries(state.subscriptions, today));
        sentOn = today;
      } catch (error) {
        set({ notice: `${NOT_ON_CALENDAR} ${reasonOf(error)}` });
      }
    });
  }

  const kept = shelf<readonly Subscription[]>({
    key: "subscriptions",
    empty: [],
    read: readSubscriptions,
    write: writeSubscriptions,
    show: (subscriptions, problem) => {
      set({
        subscriptions: subscriptions ?? [],
        locked: subscriptions === null,
        ...(problem === null ? {} : { notice: `${NOT_SAVED} ${problem}` }),
      });
      // What wasn't kept is not on the page any more, so it goes from the Calendar too.
      if (problem !== null) sendDates();
    },
    queue,
  });

  let waitsUnread = false;
  const waits = shelf<readonly Waiting[]>({
    key: "waiting",
    empty: [],
    read: readWaiting,
    write: writeWaiting,
    show: (waiting, problem) => {
      waitsUnread = waiting === null;
      set({
        waiting: waiting ?? [],
        ...(problem === null ? {} : { notice: `${NOT_SAVED} ${problem}` }),
      });
    },
    queue,
  });

  const dropWaiting = (id: string) => waits.change((all) => all.filter((w) => w.id !== id));

  function change(make: Change<readonly Subscription[]>) {
    kept.change(make);
    sendDates();
  }

  const each = (id: string, make: (sub: Subscription) => Subscription) =>
    change((subs) => subs.map((sub) => (sub.id === id ? make(sub) : sub)));

  /** The draft as it is kept, or null, said to the person. */
  const checked = (draft: SubscriptionDraft): SubscriptionDraft | null => {
    const good = readDraft(draft);
    if (!good) set({ notice: NOT_VALID });
    return good;
  };

  /** Whether it was added. */
  const addOne = (draft: SubscriptionDraft, source: string | null): boolean => {
    const good = checked(draft);
    if (!good) return false;
    if (state.subscriptions.length >= SUBSCRIPTIONS_MOST) {
      set({ notice: FULL });
      return false;
    }
    const id = env.newId();
    change((subs) => [...subs, { id, ...good, stopped: null, source }]);
    return true;
  };

  const look = () => {
    if (closed) return;
    if (sentOn !== env.today()) sendDates();
    timer = env.setTimer(look, LOOK_EVERY);
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async start() {
      await kept.open();
      await waits.open();
      set({ ready: true });
      if (closed || state.locked) return;
      look();
    },
    add: (draft) => void addOne(draft, null),
    change(id, draft) {
      const good = checked(draft);
      if (good) each(id, ({ source }) => ({ id, ...good, stopped: null, source }));
    },
    stop(id) {
      const stopped = env.today();
      each(id, (sub) => ({ ...sub, stopped }));
    },
    remove(id) {
      change((subs) => subs.filter((sub) => sub.id !== id));
    },
    pick() {
      askForEvents().catch((error: unknown) => set({ notice: reasonOf(error) }));
    },
    bringIn(picked) {
      if (state.locked || waitsUnread) return set({ notice: NOT_BROUGHT });
      const fresh = newOnes(picked, state.subscriptions, state.waiting);
      const here = picked.length - fresh.length;
      const room = Math.max(0, WAITING_MOST - state.waiting.length);
      const coming = fresh.slice(0, room).map((w) => ({ id: env.newId(), ...w }));
      if (coming.length > 0) waits.change((all) => [...all, ...coming]);
      if (coming.length < fresh.length) set({ notice: WAITING_FULL });
      else if (here > 0) {
        set({
          notice: here === 1 ? "One of them was here already." : `${here} were here already.`,
        });
      }
    },
    finish(id, draft) {
      const one = state.waiting.find((w) => w.id === id);
      if (one && addOne(draft, one.source)) dropWaiting(id);
    },
    leaveOut: dropWaiting,
    dismissNotice: () => set({ notice: null }),
    async idle() {
      let last: unknown;
      do {
        last = writes;
        await last;
      } while (last !== writes);
    },
    close() {
      closed = true;
      if (timer !== null) env.clearTimer(timer);
    },
  };
}
