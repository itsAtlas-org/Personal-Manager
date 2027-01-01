// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: what is kept, with what the person just did to it, and the dates that
// puts on PM's Calendar, and what World Map may draw of it. Both get the whole of it each time, after what it is
// made of is stored.

import {
  byYear,
  merged,
  NOWHERE,
  readSeen,
  readYears,
  seenKey,
  townsOnly,
  writeSeen,
  writeYears,
  YEARS_KEY,
  type Seen,
} from "../exports/seen";
import { homes } from "../exports/suggest";
import {
  askForBookings,
  askForDocuments,
  NOT_THERE,
  openDocument,
  PERMISSION_OFF,
  PmError,
  setCalendar,
  setMapLayer,
} from "../lib/pm";
import { reasonOf, shelf, type Change, type Queue, type Shelf } from "../lib/shelf";
import { haveOf } from "../tickets/have";
import type { Picked } from "../tickets/picked";
import { calendarEntries } from "./calendar";
import { mapLayer } from "./mapLayer";
import { wantedFor, withPapers } from "./papers";
import {
  PAPERS_MOST,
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
import { tripOf, tripOfStay, widened } from "./trip";
import type { Day, Ticket, TravelState, TravelStore, Trip } from "./types";
import { say } from "../../../../src/kit/lib/words";

export interface StoreEnv {
  today(): Day;
  newId(): string;
  /** Where the person probably lives, until they say. */
  likelyHome(): string | null;
}

const NOT_SAVED = say("Your change wasn't saved.");
const NOT_ON_CALENDAR = say("The dates on PM's Calendar couldn't be brought up to date.");
const NOT_ON_MAP = say("World Map couldn't be brought up to date.");
const NOT_VALID = say("That can't be kept as it is.");
const FULL = say(
  "You have {tripsmost} trips, which is as many as Travel keeps. Delete one to add another.",
  { tripsmost: TRIPS_MOST },
);
const DAYS_LOCKED = say(
  "Travel couldn't read some of the days it keeps, so it has left those years as they are.",
);
const PARTS_FULL = say(
  "A trip has room for {partsmost} journeys and {partsmost} places. Add another trip for the rest.",
  { partsmost: PARTS_MOST },
);

const PAPERS_FULL = say(
  "A trip has room for {papersmost} documents. Take one off to add another.",
  { papersmost: PAPERS_MOST },
);
const PAPER_GONE = say(
  "That document isn't in PM any more, or it has another place there. Remove it from the trip, and add it again if you still have it.",
);

export function createTravelStore(env: StoreEnv): TravelStore {
  const listeners = new Set<() => void>();
  let state: TravelState = {
    ready: false,
    trips: [],
    home: env.likelyHome(),
    homeGuessed: true,
    seen: NOWHERE,
    locked: false,
    picked: null,
    notice: null,
  };
  let closed = false;
  let sending = false;
  let leaving = false;
  /** What came of PM's list, until the last of it is here. */
  let coming: readonly Picked[] = [];
  /** The trip that PM's list of documents was opened for. */
  let papersFor: string | null = null;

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

  /** The same for World Map. The person may have taken that right away: then it is as they want it. */
  function sendMap() {
    if (leaving) return;
    leaving = true;
    void queue(async () => {
      leaving = false;
      if (state.locked) return;
      try {
        await setMapLayer(mapLayer(state.trips, state.seen, env.today()));
      } catch (error) {
        if (error instanceof PmError && error.code === PERMISSION_OFF) return;
        set({ notice: `${NOT_ON_MAP} ${reasonOf(error)}` });
      }
    });
  }

  /** Where they live by the days they brought in, or else by their language. */
  const guessed = (seen: Seen): Pick<TravelState, "home" | "homeGuessed"> => {
    const last = [...seen.keys()].reduce((a, b) => (a > b ? a : b), "");
    const home = last === "" ? null : (homes(seen, null)(last)?.country ?? null);
    return { home: home ?? env.likelyHome(), homeGuessed: true };
  };

  const kept = shelf<readonly Trip[]>({
    key: "trips",
    empty: [],
    read: readTrips,
    write: writeTrips,
    show: (trips, problem) => {
      set({ trips: trips ?? [], locked: trips === null, ...unsaved(problem) });
      // What wasn't kept is not on the page any more, so it goes from the Calendar too.
      if (problem !== null) {
        sendDates();
        sendMap();
      }
    },
    queue,
  });

  const settings = shelf<Settings | null>({
    key: "settings",
    empty: null,
    read: readSettings,
    write: (value) => writeSettings(value ?? { home: null }),
    show: (value, problem) =>
      set({
        ...(value === null ? guessed(state.seen) : { home: value.home, homeGuessed: false }),
        ...unsaved(problem),
      }),
    queue,
  });

  /** One value for each year of days, and a list of which there are. The list is written first, so that
   *  no year is ever there that it doesn't name. */
  const days = new Map<number, { shelf: Shelf<Seen>; seen: Seen | null }>();
  const showDays = (problem: string | null) => {
    const seen = new Map([...days.values()].flatMap(({ seen }) => [...(seen ?? [])]));
    set({ seen, ...(state.homeGuessed ? guessed(seen) : {}), ...unsaved(problem) });
    if (state.ready) sendMap();
  };
  let yearList: readonly number[] = [];
  const years = shelf<readonly number[]>({
    key: YEARS_KEY,
    empty: [],
    read: readYears,
    write: writeYears,
    show: (list, problem) => {
      yearList = list ?? [];
      if (problem !== null) set(unsaved(problem));
    },
    queue,
  });
  async function openYear(year: number) {
    if (days.has(year)) return;
    const one = {
      seen: null as Seen | null,
      shelf: shelf<Seen>({
        key: seenKey(year),
        empty: NOWHERE,
        read: readSeen,
        write: writeSeen,
        show: (seen, problem) => {
          one.seen = seen;
          if (opened) showDays(problem);
        },
        queue,
      }),
    };
    let opened = false;
    days.set(year, one);
    await one.shelf.open();
    opened = true;
  }
  /** Change years of days, after the ones that were asked for before. */
  const changeDays = (which: () => readonly number[], make: (seen: Seen, year: number) => Seen) =>
    void queue(async () => {
      const wanted = which();
      for (const year of wanted) await openYear(year);
      if (wanted.some((year) => days.get(year)?.seen === null)) set({ notice: DAYS_LOCKED });
      years.change((have) => [...new Set([...have, ...wanted])].sort((a, b) => a - b));
      for (const year of wanted) days.get(year)?.shelf.change((seen) => make(seen, year));
    });

  function change(make: Change<readonly Trip[]>) {
    kept.change(make);
    sendDates();
    sendMap();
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
      await years.open();
      for (const year of [...yearList]) await openYear(year);
      showDays(null);
      set({ ready: true });
      if (closed || state.locked) return;
      sendDates();
      sendMap();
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
        papers: [],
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
      change((trips) => [...trips, { ...fresh, stays: [], journeys: [journey], papers: [] }]);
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
    addSeen(seen) {
      const fresh = byYear(seen);
      changeDays(
        () => [...fresh.keys()].sort((a, b) => a - b),
        (have, year) => merged(have, fresh.get(year) ?? NOWHERE),
      );
    },
    addFound(found, flights) {
      const room = TRIPS_MOST - state.trips.length;
      if (found.length > room) set({ notice: FULL });
      const fresh = found
        .slice(0, Math.max(0, room))
        .map(({ from, to, stays, journeys }): Trip => ({
          id: env.newId(),
          name: "",
          note: "",
          from,
          to,
          stays: stays.map((stay) => ({ id: env.newId(), ...stay })),
          journeys: journeys.map((journey) => ({ id: env.newId(), ...journey })),
          papers: [],
        }));
      if (fresh.length > 0) change((trips) => [...trips, ...fresh]);
      // The earliest first, so that a flight back finds the trip that the flight out began.
      for (const flight of [...flights].sort((a, b) => (a.day < b.day ? -1 : 1))) {
        this.addJourney(null, flight);
      }
    },
    askForTickets() {
      coming = [];
      set({ notice: null });
      void askForBookings(haveOf(state.trips)).catch((error: unknown) => {
        if (!closed) set({ notice: reasonOf(error) });
      });
    },
    bringIn({ picked, last }) {
      coming = [...coming, ...picked];
      if (!last) return;
      if (coming.length > 0) set({ picked: coming });
      coming = [];
    },
    addTickets(tickets) {
      set({ picked: null });
      const begins = (t: Ticket) => ("journey" in t ? t.journey.day : t.stay.from);
      const rank = (t: Ticket) => ("journey" in t ? 0 : 1);
      // As it went, the way there before the nights there: each finds the trip that the ones before it made.
      const asItWent = [...tickets].sort((a, b) =>
        begins(a) < begins(b) ? -1 : begins(a) > begins(b) ? 1 : rank(a) - rank(b),
      );
      for (const ticket of asItWent) {
        if ("journey" in ticket) this.addJourney(null, ticket.journey);
        else {
          const trip = tripOfStay(state.trips, ticket.stay);
          if (trip) this.addStay(trip.id, ticket.stay);
          else {
            const { from, to } = ticket.stay;
            this.addFound([{ from, to, stays: [ticket.stay], journeys: [] }], []);
          }
        }
      }
    },
    askForPapers(id) {
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) return;
      set({ notice: null });
      askForDocuments(wantedFor(trip)).then(
        // Not before the list is there: the one that is open may still be another trip's.
        () => void (papersFor = id),
        (error: unknown) => {
          if (!closed) set({ notice: reasonOf(error) });
        },
      );
    },
    takePapers(papers) {
      const trip = state.trips.find((t) => t.id === papersFor);
      if (!trip || papers.length === 0) return;
      if (withPapers(trip.papers, papers).length > PAPERS_MOST) {
        set({ notice: PAPERS_FULL });
        return;
      }
      each(trip.id, (t) => ({ ...t, papers: withPapers(t.papers, papers) }));
    },
    removePaper: (id, key) =>
      each(id, (trip) => ({ ...trip, papers: trip.papers.filter((p) => p.key !== key) })),
    openPaper(key) {
      set({ notice: null });
      void openDocument(key).catch((error: unknown) => {
        if (closed) return;
        const gone = error instanceof PmError && error.code === NOT_THERE;
        set({ notice: gone ? PAPER_GONE : reasonOf(error) });
      });
    },
    forgetSpots: () =>
      changeDays(
        () => [...days.keys()],
        (seen) => townsOnly(seen),
      ),
    forgetSeen: () =>
      changeDays(
        () => [...days.keys()],
        () => NOWHERE,
      ),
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
