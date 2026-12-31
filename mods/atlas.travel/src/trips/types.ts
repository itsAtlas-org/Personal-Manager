// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page works with.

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
  day: Day;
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

/** Some days in one place. */
export interface StayDraft extends Place {
  from: Day;
  to: Day;
  /** The hotel, or whose sofa it is. */
  where: string;
  reference: string;
}

export interface Stay extends StayDraft {
  id: string;
}

export interface TripDraft {
  /** "" for a trip that is called by its places. */
  name: string;
  from: Day;
  to: Day;
  note: string;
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
}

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
  /** Where they were day by day, from what they brought in. */
  seen: Seen;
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
  /** A new trip, with the place it goes to. */
  addTrip(draft: TripDraft, place: Place): void;
  changeTrip(id: string, draft: TripDraft): void;
  removeTrip(id: string): void;
  /** A new journey, for one trip, or (null) for the trip it belongs to by its day and its places. */
  addJourney(trip: string | null, draft: JourneyDraft): void;
  changeJourney(trip: string, id: string, draft: JourneyDraft): void;
  removeJourney(trip: string, id: string): void;
  addStay(trip: string, draft: StayDraft): void;
  changeStay(trip: string, id: string, draft: StayDraft): void;
  removeStay(trip: string, id: string): void;
  /** Keep the days that were read from an export, beside the ones that are there. */
  addSeen(seen: Seen): void;
  /** The trips and the flights that the person ticked. */
  addFound(trips: readonly FoundTrip[], flights: readonly JourneyDraft[]): void;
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
  /** Take one off the trip. The document itself stays in PM. */
  removePaper(trip: string, key: string): void;
  /** Show one in PM's own reader. */
  openPaper(key: string): void;
  /** Keep the towns of the days, and no exact spot any more. */
  forgetSpots(): void;
  /** Delete all the days. The trips stay. */
  forgetSeen(): void;
  setHome(country: string | null): void;
  dismissNotice(): void;
  /** Resolves when nothing is on its way to PM any more. */
  idle(): Promise<void>;
  /** The page is going. */
  close(): void;
}
