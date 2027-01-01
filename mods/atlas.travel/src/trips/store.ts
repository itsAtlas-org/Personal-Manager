// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's one source of truth: what is kept, with what the person just did to it, and the dates that
// puts on PM's Calendar, and what World Map may draw of it and Health may read of it. Each gets the whole of it each
// time, after what it is made of is stored.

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
import { readHanded, type HandedDocument } from "../../../../src/kit/lib/documentTables";
import { writeOwn } from "../exports/ownFile";
import { HOMES_KEY, homesOn, livedIn, readHomes, writeHomes, type Home } from "../exports/homes";
import { fold } from "../places/airports";
import {
  askForBookings,
  askForDocuments,
  askForDocumentText,
  FILE_MOST,
  getStored,
  NOT_THERE,
  openDocument,
  PERMISSION_OFF,
  PmError,
  saveFile,
  setCalendar,
  setMapLayer,
  setStored,
  setTrips,
} from "../lib/pm";
import { reasonOf, shelf, type Queue, type Shelf } from "../lib/shelf";
import { haveOf } from "../tickets/have";
import type { Picked } from "../tickets/picked";
import { calendarEntries } from "./calendar";
import { daysAway } from "./daysAway";
import { tidyLines } from "./line";
import { mapLayer } from "./mapLayer";
import { wantedFor, withPapers } from "./papers";
import { shelves } from "./shelves";
import { joinTrips, splitTrip } from "./whole";
import {
  COSTS_MOST,
  COVER_MOST,
  coverKey,
  DAY_MOST,
  DIARY_MOST,
  diaryLength,
  NO_SETTINGS,
  PAPERS_MOST,
  PARTS_MOST,
  readBudget,
  readCost,
  readCover,
  readJourney,
  readSettings,
  readStay,
  readToDo,
  readTripDraft,
  readWish,
  readWishes,
  TODOS_MOST,
  TRIPS_MOST,
  WISHES_MOST,
  writeCover,
  writeSettings,
  writeWishes,
  type Settings,
} from "./stored";
import { bareTrip, isExact, staysInOrder, tripOf, tripOfStay, widened } from "./trip";
import type { Day, Ticket, TravelState, TravelStore, Trip, Wish } from "./types";
import { formatNumber } from "../../../../src/kit/lib/format";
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
const NOT_IN_HEALTH = say("The trips that Health may show couldn't be brought up to date.");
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
const COSTS_FULL = say("A trip has room for {costsmost} costs. Take one out to add another.", {
  costsmost: COSTS_MOST,
});
const DIARY_FULL = say(
  "The diary of a trip has room for {diarymost} letters. Write a little less, or delete some of another day.",
  { diarymost: formatNumber(DIARY_MOST) },
);
const TODOS_FULL = say("A checklist has room for {todosmost} things. Delete one to add another.", {
  todosmost: TODOS_MOST,
});
const WISHES_FULL = say(
  "You have {wishesmost} wishes, which is as many as Travel keeps. Delete one to add another.",
  { wishesmost: WISHES_MOST },
);
const PICTURE_LARGE = say("That picture is too large to keep. Choose a smaller one.");
const PAPER_GONE = say(
  "That document isn't in PM any more, or it has another place there. Remove it from the trip, and add it again if you still have it.",
);

/** The days of a place where somebody was all the time, which nobody knows where the trip has only a month. */
const daysIn = (trip: Pick<Trip, "from" | "to" | "known">): Pick<Trip, "from" | "to"> =>
  isExact(trip) ? { from: trip.from, to: trip.to } : { from: "", to: "" };

export function createTravelStore(env: StoreEnv): TravelStore {
  const listeners = new Set<() => void>();
  let state: TravelState = {
    ready: false,
    trips: [],
    home: env.likelyHome(),
    homeGuessed: true,
    rates: null,
    lines: "airports",
    seen: NOWHERE,
    homes: null,
    wishes: [],
    locked: false,
    picked: null,
    notice: null,
  };
  let closed = false;
  let sending = false;
  let leaving = false;
  let telling = false;
  /** What came of PM's list, until the last of it is here. */
  let coming: readonly Picked[] = [];
  /** The trip that PM's list of documents was opened for. */
  let papersFor: string | null = null;
  /** Where the text of the document they pick next goes. */
  let listFor: ((document: HandedDocument) => void) | null = null;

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
        await setMapLayer(mapLayer(state.trips, state.seen, env.today(), state.lines));
      } catch (error) {
        if (error instanceof PmError && error.code === PERMISSION_OFF) return;
        set({ notice: `${NOT_ON_MAP} ${reasonOf(error)}` });
      }
    });
  }

  /** And for Health, whose right to it is as much the person's. */
  function sendTrips() {
    if (telling) return;
    telling = true;
    void queue(async () => {
      telling = false;
      if (state.locked) return;
      try {
        const homes = livedIn(state.homes, state.seen, state.home);
        await setTrips(daysAway(state.trips, state.seen, homes, env.today()));
      } catch (error) {
        if (error instanceof PmError && error.code === PERMISSION_OFF) return;
        set({ notice: `${NOT_IN_HEALTH} ${reasonOf(error)}` });
      }
    });
  }
  /** What another mod may show of it. */
  function sendOthers() {
    sendMap();
    sendTrips();
  }

  /** Where they live by the days they brought in, or else by their language. */
  const guessed = (
    seen: Seen,
    homes: readonly Home[] | null = state.homes,
  ): Pick<TravelState, "home" | "homeGuessed"> => {
    const last = [...seen.keys()].reduce((a, b) => (a > b ? a : b), "");
    const lived = last === "" ? [] : homesOn(livedIn(homes, seen, null), last);
    // Of two at once, the one that was there last.
    const home = lived.length === 0 ? null : lived[lived.length - 1].country;
    return { home: home ?? env.likelyHome(), homeGuessed: true };
  };

  const kept = shelves({
    show: (trips, problem) => {
      set({ trips: trips ?? [], locked: trips === null, ...unsaved(problem) });
      // What wasn't kept is not on the page any more, so it goes from the Calendar too.
      if (problem !== null) {
        sendDates();
        sendOthers();
      }
    },
    onLate: () => changed(),
    queue,
  });

  const settings = shelf<Settings | null>({
    key: "settings",
    empty: null,
    read: readSettings,
    write: (value) => writeSettings(value ?? NO_SETTINGS),
    show: (value, problem) =>
      set({
        ...(value?.home === undefined
          ? guessed(state.seen)
          : { home: value.home, homeGuessed: false }),
        rates: value?.rates ?? null,
        lines: value?.lines ?? "airports",
        ...unsaved(problem),
      }),
    queue,
  });

  const wishes = shelf<readonly Wish[]>({
    key: "wishes",
    empty: [],
    read: readWishes,
    write: writeWishes,
    show: (list, problem) => set({ wishes: list ?? [], ...unsaved(problem) }),
    queue,
  });

  const homes = shelf<readonly Home[] | null>({
    key: HOMES_KEY,
    empty: null,
    read: readHomes,
    write: writeHomes,
    show: (list, problem) =>
      set({
        homes: list,
        ...(state.homeGuessed ? guessed(state.seen, list) : {}),
        ...unsaved(problem),
      }),
    queue,
  });

  /** The pictures that were read already, by what they are kept under. */
  const covers = new Map<string, Promise<string | null>>();
  const coverUnder = (cover: string): Promise<string | null> => {
    const have = covers.get(cover);
    if (have) return have;
    const read = getStored(coverKey(cover)).then(readCover, () => null);
    covers.set(cover, read);
    return read;
  };
  /** Keep a picture, or ("") let go of it. */
  const keepCover = (cover: string, jpeg: string): Promise<boolean | null> =>
    queue(async () => {
      try {
        await getStored(coverKey(cover));
        await setStored(coverKey(cover), writeCover(jpeg));
        return true;
      } catch (error) {
        set(unsaved(reasonOf(error)));
        return false;
      }
    });

  /** One value for each year of days, and a list of which there are. The list is written first, so that
   *  no year is ever there that it doesn't name. */
  const days = new Map<number, { shelf: Shelf<Seen>; seen: Seen | null }>();
  const showDays = (problem: string | null) => {
    const seen = new Map([...days.values()].flatMap(({ seen }) => [...(seen ?? [])]));
    set({ seen, ...(state.homeGuessed ? guessed(seen) : {}), ...unsaved(problem) });
    if (state.ready) sendOthers();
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

  function changed() {
    sendDates();
    sendOthers();
  }
  function add(trips: readonly Trip[]) {
    kept.add(trips);
    changed();
  }
  const each = (id: string, make: (trip: Trip) => Trip) => {
    kept.change(id, (trip) => widened(make(trip)));
    changed();
  };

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
      await wishes.open();
      await homes.open();
      await years.open();
      for (const year of [...yearList]) await openYear(year);
      showDays(null);
      set({ ready: true });
      if (closed || state.locked) return;
      sendDates();
      sendOthers();
    },
    addTrip(draft, place, journeys) {
      const good = checked(readTripDraft(draft));
      if (!good || !hasRoom()) return;
      const stay = checked(readStay({ ...place, ...daysIn(good), where: "", reference: "" }));
      const ways = journeys.map((one) => checked(readJourney(one)));
      if (!stay || ways.some((way) => way === null)) return;
      const trip = {
        ...bareTrip(good.from, good.to),
        ...good,
        id: env.newId(),
        stays: [{ id: env.newId(), ...stay }],
        journeys: ways.flatMap((way) => (way === null ? [] : [{ id: env.newId(), ...way }])),
      };
      add([widened(trip)]);
    },
    changeTrip(id, draft) {
      const good = checked(readTripDraft(draft));
      if (!good) return;
      each(id, (trip) => {
        // The one place of a trip that was there all the time still is.
        const [only, ...others] = trip.stays;
        const all = daysIn(trip);
        const whole =
          only !== undefined && others.length === 0 && only.from === all.from && only.to === all.to;
        const stays = whole ? [{ ...only, ...daysIn(good) }] : trip.stays;
        return { ...trip, ...good, stays };
      });
    },
    splitTrip(id, stays) {
      const whole = state.trips.find((t) => t.id === id);
      if (!whole) return;
      let left = whole;
      const fresh: Trip[] = [];
      // From the last place on, so that each part is cut off what is left.
      const places = staysInOrder(whole.stays).filter((stay) => stays.includes(stay.id));
      for (const { id: stay } of places.reverse()) {
        const cut = splitTrip(left, stay, () => env.newId());
        if (cut === null) continue;
        left = cut[0];
        fresh.push(cut[1]);
      }
      if (fresh.length === 0) return;
      if (state.trips.length + fresh.length > TRIPS_MOST) {
        set({ notice: FULL });
        return;
      }
      // The new ones first: if PM stops in between, a part is there twice, and not gone.
      add(fresh);
      kept.change(id, () => left);
      changed();
    },
    joinTrips(id, other) {
      const [one, two] = [id, other].map((t) => state.trips.find((trip) => trip.id === t));
      if (!one || !two || one === two) return null;
      const both = joinTrips(one, two);
      if (typeof both === "string") {
        set({ notice: both });
        return null;
      }
      const gone = both.id === one.id ? two : one;
      kept.change(both.id, () => both);
      kept.change(gone.id, () => null);
      if (gone.cover !== "" && gone.cover !== both.cover) void keepCover(gone.cover, "");
      changed();
      return both.id;
    },
    removeTrip(id) {
      const cover = state.trips.find((t) => t.id === id)?.cover ?? "";
      kept.change(id, () => null);
      if (cover !== "") void keepCover(cover, "");
      changed();
    },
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
      add([{ ...bareTrip(day, day), id: env.newId(), journeys: [journey] }]);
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
    addCost(id, draft) {
      const good = checked(readCost(draft));
      if (!good) return;
      if ((state.trips.find((t) => t.id === id)?.costs.length ?? 0) >= COSTS_MOST) {
        set({ notice: COSTS_FULL });
        return;
      }
      const cost = { id: env.newId(), ...good };
      each(id, (trip) => ({ ...trip, costs: [...trip.costs, cost] }));
    },
    changeCost(id, cost, draft) {
      const good = checked(readCost(draft));
      if (!good) return;
      each(id, (trip) => ({
        ...trip,
        costs: trip.costs.map((c) => (c.id === cost ? { id: c.id, ...good } : c)),
      }));
    },
    removeCost: (id, cost) =>
      each(id, (trip) => ({ ...trip, costs: trip.costs.filter((c) => c.id !== cost) })),
    setBudget(id, budget) {
      const good = budget === null ? null : checked(readBudget(budget));
      if (budget !== null && good === null) return;
      each(id, (trip) => ({ ...trip, budget: good }));
    },
    writeDay(id, day, text) {
      const trip = state.trips.find((t) => t.id === id);
      if (!trip) return;
      const written = tidyLines(text, DAY_MOST);
      const others = trip.diary.filter((one) => one.day !== day);
      if (diaryLength(others) + written.length > DIARY_MOST) {
        set({ notice: DIARY_FULL });
        return;
      }
      each(id, (t) => {
        const rest = t.diary.filter((one) => one.day !== day);
        const diary = written === "" ? rest : [...rest, { day, text: written }];
        return { ...t, diary: diary.sort((a, b) => (a.day < b.day ? -1 : 1)) };
      });
    },
    addToDo(id, text) {
      const good = readToDo({ text, done: false });
      if (!good) return;
      if ((state.trips.find((t) => t.id === id)?.todos.length ?? 0) >= TODOS_MOST) {
        set({ notice: TODOS_FULL });
        return;
      }
      const todo = { id: env.newId(), ...good };
      each(id, (trip) => ({ ...trip, todos: [...trip.todos, todo] }));
    },
    tickToDo: (id, todo, done) =>
      each(id, (trip) => ({
        ...trip,
        todos: trip.todos.map((one) => (one.id === todo ? { ...one, done } : one)),
      })),
    removeToDo: (id, todo) =>
      each(id, (trip) => ({ ...trip, todos: trip.todos.filter((one) => one.id !== todo) })),
    setCover(id, jpeg) {
      const old = state.trips.find((t) => t.id === id)?.cover ?? "";
      const letGo = () => {
        if (old !== "") void keepCover(old, "");
      };
      if (jpeg === null) {
        each(id, (trip) => ({ ...trip, cover: "" }));
        letGo();
        return;
      }
      if (jpeg.length > COVER_MOST) {
        set({ notice: PICTURE_LARGE });
        return;
      }
      const cover = env.newId();
      covers.set(cover, Promise.resolve(jpeg));
      // The picture first, so that no trip names one that isn't there.
      void keepCover(cover, jpeg).then((isKept) => {
        if (isKept !== true) return;
        each(id, (trip) => ({ ...trip, cover }));
        letGo();
      });
    },
    async cover(id) {
      const cover = state.trips.find((t) => t.id === id)?.cover ?? "";
      return cover === "" ? null : coverUnder(cover);
    },
    addWish(draft) {
      const good = checked(readWish(draft));
      if (!good) return;
      const isSame = (one: Wish) =>
        one.country === good.country && fold(one.town) === fold(good.town);
      if (state.wishes.some(isSame)) return;
      if (state.wishes.length >= WISHES_MOST) {
        set({ notice: WISHES_FULL });
        return;
      }
      const wish = { id: env.newId(), ...good };
      wishes.change((have) => [...have, wish]);
    },
    removeWish: (id) => wishes.change((have) => have.filter((one) => one.id !== id)),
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
          ...bareTrip(from, to),
          id: env.newId(),
          stays: stays.map((stay) => ({ id: env.newId(), ...stay })),
          journeys: journeys.map((journey) => ({ id: env.newId(), ...journey })),
        }));
      if (fresh.length > 0) add(fresh);
      // The earliest first, so that a flight back finds the trip that the flight out began.
      for (const flight of [...flights].sort((a, b) => (a.day < b.day ? -1 : 1))) {
        this.addJourney(null, flight);
      }
    },
    addFromFile(trips) {
      const room = Math.max(0, TRIPS_MOST - state.trips.length);
      if (trips.length > room) set({ notice: FULL });
      const taken = new Set(state.trips.map((trip) => trip.id));
      const numbered = <T extends { id: string }>(parts: readonly T[]) =>
        parts.map((part) => ({ ...part, id: env.newId() }));
      const fresh = trips.slice(0, room).map((trip): Trip => {
        const id = trip.id === null || taken.has(trip.id) ? env.newId() : trip.id;
        taken.add(id);
        return {
          ...trip,
          id,
          cover: "",
          todos: numbered(trip.todos),
          stays: numbered(trip.stays),
          journeys: numbered(trip.journeys),
          costs: numbered(trip.costs),
        };
      });
      if (fresh.length > 0) add(fresh);
    },
    async saveToFile() {
      const files = writeOwn(state.trips, FILE_MOST);
      set({ notice: null });
      try {
        for (const [n, json] of files.entries()) {
          const values = { day: env.today(), n: n + 1, of: files.length };
          const name =
            files.length === 1
              ? say("Trips from Travel {day}", values)
              : say("Trips from Travel {day}, {n} of {of}", values);
          if (!(await saveFile(name, json))) return;
        }
      } catch (error) {
        if (!closed) set({ notice: reasonOf(error) });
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
    askForList(onText) {
      listFor = onText;
      return askForDocumentText();
    },
    takeList(payload) {
      const document = readHanded(payload);
      if (document === null) return;
      listFor?.(document);
      listFor = null;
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
    setHomes(list) {
      homes.change(() => list);
      sendTrips();
    },
    forgetSpots: () =>
      changeDays(
        () => [...days.keys()],
        (seen) => townsOnly(seen),
      ),
    forgetSeen() {
      homes.change(() => null);
      changeDays(
        () => [...days.keys()],
        () => NOWHERE,
      );
    },
    setHome(home) {
      settings.change((have) => ({ ...(have ?? NO_SETTINGS), home }));
      sendTrips();
    },
    setRates: (rates) => settings.change((have) => ({ ...(have ?? NO_SETTINGS), rates })),
    setLines(lines) {
      settings.change((have) => ({ ...(have ?? NO_SETTINGS), lines }));
      sendMap();
    },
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
