// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page works with.

import type { HandedDocument } from "../../../../src/kit/lib/documentTables";
import type { Home } from "../exports/homes";
import type { Seen } from "../exports/seen";
import type { Picked } from "../tickets/picked";

/** A day, as `YYYY-MM-DD`. */
export type Day = string;

/** A town, or whatever the person calls the place, and the country it is in. */
export interface Place {
  town: string;
  /** An ISO 3166 code of two letters. */
  country: string;
}

/** Where a journey begins or ends. */
export interface End extends Place {
  /** An airport's three letters, or null for a place that isn't one. */
  airport: string | null;
}

export type Means = "flight" | "train" | "coach" | "ferry" | "car";

/** What a person fills in about one journey. */
export interface JourneyDraft {
  by: Means;
  /** "" when nobody knows any more, which is so only in a trip without exact days. */
  day: Day | "";
  /** The local time it leaves, as `HH:MM`, or "" when nobody said. */
  time: string;
  from: End;
  to: End;
  /** "XY 123". */
  number: string;
  /** The booking's reference. */
  reference: string;
}

export interface Journey extends JourneyDraft {
  id: string;
}

/** Some days in one place. Both are "" when nobody knows them any more. */
export interface StayDraft extends Place {
  from: Day | "";
  to: Day | "";
  /** The hotel, or whose sofa it is. */
  where: string;
  reference: string;
}

export interface Stay extends StayDraft {
  id: string;
}

/** How well a trip's days are known. */
export type Known = "day" | "month" | "year" | "none";

export interface TripDraft {
  /** "" for a trip that is called by its places. */
  name: string;
  /** Its first and last day. Of a trip that only a month or a year is known of, the first and the last of that;
   *  and "" when nothing is. */
  from: Day | "";
  to: Day | "";
  known: Known;
  /** One of `kinds.ts`, the person's own word for another, or "". */
  kind: string;
  /** How many went, or null when nobody said. */
  people: number | null;
  /** It can have several lines. */
  note: string;
  details: readonly Detail[];
}

/** Something else worth keeping, by the person's own name for it: the ship, or the kilometres skied. */
export interface Detail {
  name: string;
  value: string;
}

export type CostFor = "accommodation" | "transport" | "fees" | "food" | "other";

/** One thing that was paid for. */
export interface CostDraft {
  category: CostFor;
  /** In the currency's smallest unit, so that sums are exact. */
  amount: number;
  /** Three letters, as it was paid. */
  currency: string;
  what: string;
}

export interface Cost extends CostDraft {
  id: string;
}

/** What a trip may cost, in the currency the person thinks in. */
export type Budget = Pick<CostDraft, "amount" | "currency">;

/** What the person wrote about one day. */
export interface DiaryDay {
  day: Day;
  /** It can have several lines. */
  text: string;
}

/** Something to do or to pack before they go. */
export interface ToDo {
  id: string;
  text: string;
  done: boolean;
}

/** A town they want to see, or a whole country, which has the town "". */
export interface WishDraft extends Place {
  /** Why, or what to do there. */
  note: string;
}
export interface Wish extends WishDraft {
  id: string;
}

/** A document of the person's that goes with a trip. */
export interface Paper {
  /** What PM opens it by. */
  key: string;
  /** What it was called when it was ticked. */
  title: string;
}

export interface Trip extends TripDraft {
  id: string;
  stays: readonly Stay[];
  journeys: readonly Journey[];
  papers: readonly Paper[];
  costs: readonly Cost[];
  budget: Budget | null;
  /** In the order of their days, each once. */
  diary: readonly DiaryDay[];
  todos: readonly ToDo[];
  /** What the person's own picture on it is kept under, beside the trips, or "" for none. */
  cover: string;
}

/** A trip with everything it holds but its picture, as a file has it. Its id is null when the file gives it none. */
export type TripInFile = Omit<Trip, "id" | "cover"> & { id: string | null };

/** The currency everything is shown in, and what one of each other one is worth in it. */
export interface Rates {
  into: string;
  /** Only what the person gave. */
  worth: Readonly<Record<string, number>>;
}

/** Where the lines of flights end on the maps. */
export type LineEnds = "airports" | "towns";

/** A trip somebody's photos say they made. */
export interface FoundTrip {
  from: Day;
  to: Day;
  stays: readonly StayDraft[];
  journeys: readonly JourneyDraft[];
}

/** A booking that goes in a trip. */
export type Ticket = { journey: JourneyDraft } | { stay: StayDraft };

export interface TravelState {
  /** What is kept has been read. */
  ready: boolean;
  trips: readonly Trip[];
  /** Where the person lives, or null while they haven't said. */
  home: string | null;
  /** They haven't said, so `home` is what Travel makes of it. */
  homeGuessed: boolean;
  /** What the person wants costs shown in, or null for each in its own currency. */
  rates: Rates | null;
  lines: LineEnds;
  /** Where they were day by day, from what they brought in. */
  seen: Seen;
  /** Where they lived and when, as they said it when they brought something in, or null before. */
  homes: readonly Home[] | null;
  wishes: readonly Wish[];
  /** What is kept can't be read, so it is left alone and nothing can be changed. */
  locked: boolean;
  /** What the person ticked in PM's list and hasn't looked through here yet, or null for none. It isn't kept:
   *  the list is there to be asked for again. */
  picked: readonly Picked[] | null;
  /** What went wrong, in words, until it is dismissed. */
  notice: string | null;
}

export interface TravelStore {
  get(): TravelState;
  subscribe(listener: () => void): () => void;
  /** Read what is kept and put the dates on the Calendar. */
  start(): Promise<void>;
  /** A new trip, with the place it goes to and the journeys that were given with it. */
  addTrip(draft: TripDraft, place: Place, journeys: readonly JourneyDraft[]): void;
  changeTrip(id: string, draft: TripDraft): void;
  /** Begin a trip of its own at each of these places. */
  splitTrip(id: string, stays: readonly string[]): void;
  /** Make one of two, and say which trip that is now. Null when they can't be one: the notice says why. */
  joinTrips(id: string, other: string): string | null;
  removeTrip(id: string): void;
  /** A new journey, for one trip, or (null) for the trip it belongs to by its day and its places. */
  addJourney(trip: string | null, draft: JourneyDraft): void;
  changeJourney(trip: string, id: string, draft: JourneyDraft): void;
  removeJourney(trip: string, id: string): void;
  addCost(trip: string, draft: CostDraft): void;
  changeCost(trip: string, id: string, draft: CostDraft): void;
  removeCost(trip: string, id: string): void;
  setBudget(trip: string, budget: Budget | null): void;
  /** What was written about a day. "" takes the day out. */
  writeDay(trip: string, day: Day, text: string): void;
  addToDo(trip: string, text: string): void;
  tickToDo(trip: string, id: string, done: boolean): void;
  removeToDo(trip: string, id: string): void;
  /** The picture on a trip, as the letters of a JPEG, or null for the map again. */
  setCover(trip: string, jpeg: string | null): void;
  /** That picture, or null when it has none or it can't be read. */
  cover(trip: string): Promise<string | null>;
  addWish(draft: WishDraft): void;
  removeWish(id: string): void;
  addStay(trip: string, draft: StayDraft): void;
  changeStay(trip: string, id: string, draft: StayDraft): void;
  removeStay(trip: string, id: string): void;
  /** Keep the days that were read from an export, beside the ones that are there. */
  addSeen(seen: Seen): void;
  /** The trips and the flights that the person ticked. */
  addFound(trips: readonly FoundTrip[], flights: readonly JourneyDraft[]): void;
  /** The trips the person ticked out of a file of Travel's own. */
  addFromFile(trips: readonly TripInFile[]): void;
  /** Have the person say where a file with all the trips goes. It can take more than one file. */
  saveToFile(): Promise<void>;
  /** Open PM's list of the flights, trains and stays in the person's calendars. */
  askForTickets(): void;
  /** Some of what they ticked there, and whether it was the last. */
  bringIn(some: { picked: readonly Picked[]; last: boolean }): void;
  /** They have looked through it: keep these, each in the trip it belongs to. */
  addTickets(tickets: readonly Ticket[]): void;
  /** Open PM's list of the person's documents, for this trip. */
  askForPapers(trip: string): void;
  /** What they ticked there. */
  takePapers(papers: readonly Paper[]): void;
  /** Open PM's list for one document whose text goes to `onText`. Fails when PM can't show it. */
  askForList(onText: (document: HandedDocument) => void): Promise<void>;
  /** PM's word of the one they picked. */
  takeList(payload: unknown): void;
  /** Take one off the trip. The document itself stays in PM. */
  removePaper(trip: string, key: string): void;
  /** Show one in PM's own reader. */
  openPaper(key: string): void;
  setHomes(homes: readonly Home[]): void;
  /** Keep the towns of the days, and no exact spot any more. */
  forgetSpots(): void;
  /** Delete all the days, and where they said they lived. The trips stay. */
  forgetSeen(): void;
  setHome(country: string | null): void;
  setRates(rates: Rates | null): void;
  setLines(lines: LineEnds): void;
  dismissNotice(): void;
  /** Resolves when nothing is on its way to PM any more. */
  idle(): Promise<void>;
  /** The page is going. */
  close(): void;
}
