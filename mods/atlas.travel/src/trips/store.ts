// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: what is kept, with what the person just did to it, and the dates that
// puts on PM's Calendar. The Calendar gets the whole set each time, after what it is made of is stored.

import { setCalendar } from "../lib/pm";
import { reasonOf, shelf, type Change, type Queue } from "../lib/shelf";
import { calendarEntries } from "./calendar";
import {
  PARTS_MOST,
  readJourney,
  readSettings,
  readStay,
  readTripDraft,
  readTrips,
  TRIPS_MOST,
  writeSettings,
  writeTrips,
  type Settings,
} from "./stored";
import { tripOf, widened } from "./trip";
import type { Day, TravelState, TravelStore, Trip } from "./types";

export interface StoreEnv {
  today(): Day;
  newId(): string;
  /** Where the person probably lives, until they say. */
  likelyHome(): string | null;
}

const NOT_SAVED = "Your change wasn't saved.";
const NOT_ON_CALENDAR = "The dates on PM's Calendar couldn't be brought up to date.";
const NOT_VALID = "That can't be kept as it is.";
const FULL = `You have ${TRIPS_MOST} trips, which is as many as Travel keeps. Delete one to add another.`;
const PARTS_FULL = `A trip has room for ${PARTS_MOST} journeys and ${PARTS_MOST} places. Add another trip for the rest.`;

export function createTravelStore(env: StoreEnv): TravelStore {
  const listeners = new Set<() => void>();
  let state: TravelState = {
    ready: false,
    trips: [],
    home: env.likelyHome(),
    locked: false,
    notice: null,
  };
  let closed = false;
  let sending = false;

  /** Every write, one after the other. */
  let writes: Promise<unknown> = Promise.resolve();
  const queue: Queue = (job) => {
    const done = writes.then(job).catch(() => null);
    writes = done;
    return done;
  };

  function set(patch: Partial<TravelState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }
  const unsaved = (problem: string | null): Partial<TravelState> =>
    problem === null ? {} : { notice: `${NOT_SAVED} ${problem}` };

  /** Once more after everything queued: several changes in a row send one set. */
  function sendDates() {
    if (sending) return;
    sending = true;
    void queue(async () => {
      sending = false;
      if (state.locked) return;
      try {
        await setCalendar(calendarEntries(state.trips, env.today()));
      } catch (error) {
        set({ notice: `${NOT_ON_CALENDAR} ${reasonOf(error)}` });
      }
    });
  }

  const kept = shelf<readonly Trip[]>({
    key: "trips",
    empty: [],
    read: readTrips,
    write: writeTrips,
    show: (trips, problem) => {
      set({ trips: trips ?? [], locked: trips === null, ...unsaved(problem) });
      // What wasn't kept is not on the page any more, so it goes from the Calendar too.
      if (problem !== null) sendDates();
    },
    queue,
  });

  const settings = shelf<Settings | null>({
    key: "settings",
    empty: null,
    read: readSettings,
    write: (value) => writeSettings(value ?? { home: null }),
    show: (value, problem) =>
      set({ home: value === null ? env.likelyHome() : value.home, ...unsaved(problem) }),
    queue,
  });

  function change(make: Change<readonly Trip[]>) {
    kept.change(make);
    sendDates();
  }
  const each = (id: string, make: (trip: Trip) => Trip) =>
    change((trips) => trips.map((trip) => (trip.id === id ? widened(make(trip)) : trip)));

  /** What `read` keeps of a draft, or null, said to the person. */
  function checked<T>(value: T | null): T | null {
    if (value === null) set({ notice: NOT_VALID });
    return value;
  }

  const hasRoom = (): boolean => {
    if (state.trips.length < TRIPS_MOST) return true;
    set({ notice: FULL });
    return false;
  };
  const partsFit = (id: string, part: "stays" | "journeys"): boolean => {
    const trip = state.trips.find((t) => t.id === id);
    if (!trip || trip[part].length < PARTS_MOST) return true;
    set({ notice: PARTS_FULL });
    return false;
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async start() {
      await kept.open();
      await settings.open();
      set({ ready: true });
      if (!closed && !state.locked) sendDates();
    },
    addTrip(draft, place) {
      const good = checked(readTripDraft(draft));
      if (!good || !hasRoom()) return;
      const { from, to } = good;
      const stay = checked(readStay({ ...place, from, to, where: "", reference: "" }));
      if (!stay) return;
      const trip = {
        id: env.newId(),
        ...good,
        stays: [{ id: env.newId(), ...stay }],
        journeys: [],
      };
      change((trips) => [...trips, trip]);
    },
    changeTrip(id, draft) {
      const good = checked(readTripDraft(draft));
      if (!good) return;
      each(id, (trip) => {
        // The one place of a trip that was there all the time still is.
        const [only, ...others] = trip.stays;
        const whole =
          only !== undefined &&
          others.length === 0 &&
          only.from === trip.from &&
          only.to === trip.to;
        const stays = whole ? [{ ...only, from: good.from, to: good.to }] : trip.stays;
        return { ...trip, ...good, stays };
      });
    },
    removeTrip: (id) => change((trips) => trips.filter((trip) => trip.id !== id)),
    addJourney(id, draft) {
      const good = checked(readJourney(draft));
      if (!good) return;
      const journey = { id: env.newId(), ...good };
      const trip = id ?? tripOf(state.trips, good)?.id ?? null;
      if (trip !== null) {
        if (!partsFit(trip, "journeys")) return;
        return each(trip, (t) => ({ ...t, journeys: [...t.journeys, journey] }));
      }
      if (!hasRoom()) return;
      const { day } = good;
      const fresh = { id: env.newId(), name: "", from: day, to: day, note: "" };
      change((trips) => [...trips, { ...fresh, stays: [], journeys: [journey] }]);
    },
    changeJourney(id, journey, draft) {
      const good = checked(readJourney(draft));
      if (!good) return;
      each(id, (trip) => ({
        ...trip,
        journeys: trip.journeys.map((j) => (j.id === journey ? { id: j.id, ...good } : j)),
      }));
    },
    removeJourney: (id, journey) =>
      each(id, (trip) => ({ ...trip, journeys: trip.journeys.filter((j) => j.id !== journey) })),
    addStay(id, draft) {
      const good = checked(readStay(draft));
      if (!good || !partsFit(id, "stays")) return;
      const stay = { id: env.newId(), ...good };
      each(id, (trip) => ({ ...trip, stays: [...trip.stays, stay] }));
    },
    changeStay(id, stay, draft) {
      const good = checked(readStay(draft));
      if (!good) return;
      each(id, (trip) => ({
        ...trip,
        stays: trip.stays.map((s) => (s.id === stay ? { id: s.id, ...good } : s)),
      }));
    },
    removeStay: (id, stay) =>
      each(id, (trip) => ({ ...trip, stays: trip.stays.filter((s) => s.id !== stay) })),
    setHome: (home) => settings.change(() => ({ home })),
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
    },
  };
}
