// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Travel's own file: every trip with everything it holds. It is written for people and other programs to read and
// to write as well, and TRIPS-FILE.md says how. So reading one is forgiving about how a thing is said (a country by
// its name or its letters, an airport by its letters alone) and strict about what is said: a trip with anything in
// it that Travel would have to drop isn't read, and why is said, so that nothing is lost without a word.

import { amountText, decimalsOf, isCurrency, AMOUNT_MOST } from "../../../../src/kit/lib/money";
import { say } from "../../../../src/kit/lib/words";
import { airport, endOf, fold } from "../places/airports";
import { countryNamed } from "../places/countryNames";
import { isCountry } from "../places/world";
import { isCategory } from "../trips/costs";
import { earlier, isDay, later, readTime, wholeOf } from "../trips/days";
import {
  COSTS_MOST,
  DAY_MOST,
  DETAIL_NAME_MOST,
  DETAIL_VALUE_MOST,
  DETAILS_MOST,
  DIARY_MOST,
  diaryLength,
  isPeople,
  KIND_MOST,
  NAME_MOST,
  NOTE_MOST,
  NUMBER_MOST,
  PAPERS_MOST,
  PARTS_MOST,
  readOne,
  readPaper,
  REFERENCE_MOST,
  TODO_MOST,
  TODOS_MOST,
  WHAT_MOST,
} from "../trips/stored";
import { inOrder, isExact, staysInOrder, towns, widened } from "../trips/trip";
import type {
  Budget,
  Cost,
  Day,
  Detail,
  DiaryDay,
  End,
  Journey,
  Known,
  Paper,
  Place,
  Stay,
  ToDo,
  Trip,
  TripInFile,
} from "../trips/types";

export const FORMAT = "pm-travel-trips";
const VERSION = 1;

/** A trip of a file that wasn't read, and why. */
export interface Fault {
  /** Its number in the file, from 1. */
  number: number;
  /** What the file calls it, or "". */
  name: string;
  why: readonly string[];
}

export interface OwnFile {
  trips: readonly TripInFile[];
  faults: readonly Fault[];
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isOwnFile = (raw: unknown): raw is Fields => isFields(raw) && raw.format === FORMAT;

// ---- writing -----------------------------------------------------------------------------------------

const some = (text: string): string | undefined => (text === "" ? undefined : text);
const list = <T>(of: readonly T[]): readonly T[] | undefined => (of.length === 0 ? undefined : of);

/** "2019-05-03", or as much of it as is known. */
const written = (day: Day | "", known: Known): string | undefined =>
  some(known === "none" ? "" : day.slice(0, { day: 10, month: 7, year: 4 }[known]));

const endInFile = ({ town, country, airport: code }: End) => ({
  town,
  country,
  airport: code ?? undefined,
});

// What is left out holds nothing: `JSON.stringify` drops a field without a value.
const inFile = (trip: Trip) => ({
  id: trip.id,
  name: some(trip.name),
  kind: some(trip.kind),
  people: trip.people ?? undefined,
  from: written(trip.from, trip.known),
  to: written(trip.to, trip.known),
  note: some(trip.note),
  details: list(trip.details),
  places: list(
    staysInOrder(trip.stays).map(({ town, country, from, to, where, reference }) => ({
      ...{ town, country, from: some(from), to: some(to) },
      ...{ hotel: some(where), reference: some(reference) },
    })),
  ),
  journeys: list(
    inOrder(trip.journeys).map(({ by, day, time, from, to, number, reference }) => ({
      ...{ by, day: some(day), time: some(time), from: endInFile(from), to: endInFile(to) },
      ...{ number: some(number), reference: some(reference) },
    })),
  ),
  costs: list(
    trip.costs.map(({ category, amount, currency, what }) => ({
      ...{ category, amount: Number(amountText(amount, currency)), currency, what: some(what) },
    })),
  ),
  budget: trip.budget
    ? {
        amount: Number(amountText(trip.budget.amount, trip.budget.currency)),
        currency: trip.budget.currency,
      }
    : undefined,
  diary: list(trip.diary),
  checklist: list(trip.todos.map(({ text, done }) => ({ text, done: done || undefined }))),
  documents: list(trip.papers),
});

/** The trips as one file, or as several when they are more than `most` bytes: a call to PM takes no more. */
export function writeOwn(trips: readonly Trip[], most: number): string[] {
  const text = (of: readonly Trip[]) =>
    `${JSON.stringify({ format: FORMAT, version: VERSION, trips: of.map(inFile) }, null, 2)}\n`;
  const whole = text(trips);
  // As it goes in a call: a string within one, where every quote takes two.
  const bytes = new TextEncoder().encode(JSON.stringify(whole)).length;
  if (bytes <= most || trips.length < 2) return [whole];
  const half = Math.ceil(trips.length / 2);
  return [...writeOwn(trips.slice(0, half), most), ...writeOwn(trips.slice(half), most)];
}

// ---- reading -----------------------------------------------------------------------------------------

const SHOWN_MOST = 40;
const shown = (value: unknown): string => {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  const letters = Array.from(text);
  return letters.length > SHOWN_MOST ? `${letters.slice(0, SHOWN_MOST).join("")}…` : text;
};

/** Reads the fields of one thing in the file, and says what is wrong with them. */
class Reader {
  constructor(
    private readonly raw: Fields,
    /** Where it is in its trip, such as "costs 2", or "". */
    private readonly at: string,
    readonly why: string[],
  ) {}

  private field(name: string): string {
    return this.at === "" ? name : `${this.at}, ${name}`;
  }
  wrong(name: string, value: unknown = this.raw[name]): void {
    this.why.push(
      say("“{field}” can't be “{value}”.", { field: this.field(name), value: shown(value) }),
    );
  }
  missing(name: string): void {
    this.why.push(say("“{field}” is missing.", { field: this.field(name) }));
  }
  /** Whether the file says anything there. */
  has(name: string): boolean {
    const value = this.raw[name];
    return value !== undefined && value !== null && value !== "";
  }
  get(name: string): unknown {
    return this.raw[name];
  }
  /** Say which of its fields aren't any of these. */
  only(names: readonly string[]): void {
    for (const name of Object.keys(this.raw)) {
      if (!names.includes(name)) {
        this.why.push(say("Travel doesn't know “{field}”.", { field: this.field(name) }));
      }
    }
  }
  /** Some words, or "" when there are none. A number is fine too. */
  text(name: string, most: number): string {
    if (!this.has(name)) return "";
    const value = this.raw[name];
    if (typeof value !== "string" && typeof value !== "number") {
      this.wrong(name);
      return "";
    }
    const text = String(value).trim();
    if (Array.from(text).length > most) this.long(name, most);
    return text;
  }
  private long(name: string, most: number): void {
    this.why.push(
      say("“{field}” is longer than {most}, which is as much as Travel keeps there.", {
        field: this.field(name),
        most,
      }),
    );
  }
  /** Each thing of a list, with a reader of its own. */
  each<T>(name: string, most: number, read: (one: Reader) => T | null): T[] {
    if (!this.has(name)) return [];
    const value = this.raw[name];
    if (!Array.isArray(value)) {
      this.wrong(name);
      return [];
    }
    if (value.length > most) {
      this.long(name, most);
      return [];
    }
    return value.flatMap((item: unknown, n) => {
      const at = this.field(`${name} ${n + 1}`);
      if (!isFields(item)) {
        this.why.push(say("“{field}” can't be “{value}”.", { field: at, value: shown(item) }));
        return [];
      }
      const one = read(new Reader(item, at, this.why));
      return one === null ? [] : [one];
    });
  }
  inside(name: string): Reader | null {
    const value = this.raw[name];
    return isFields(value) ? new Reader(value, this.field(name), this.why) : null;
  }
}

/** A day, or only its month or its year. */
function dateOf(value: unknown): { day: Day; known: Exclude<Known, "none"> } | null {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") return null;
  const m = /^\d{4}(-\d{2})?(-\d{2})?$/.exec(text.trim());
  if (m === null) return null;
  const known = m[2] !== undefined ? "day" : m[1] !== undefined ? "month" : "year";
  const day = `${m[0]}${{ day: "", month: "-01", year: "-01-01" }[known]}`;
  return isDay(day) ? { day, known } : null;
}

function whenOf(of: Reader): Pick<Trip, "from" | "to" | "known"> | null {
  if (!of.has("from") && !of.has("to")) return { from: "", to: "", known: "none" };
  if (!of.has("from")) {
    of.missing("from");
    return null;
  }
  const from = dateOf(of.get("from"));
  const to = of.has("to") ? dateOf(of.get("to")) : from;
  if (from === null) of.wrong("from");
  if (to === null && of.has("to")) of.wrong("to");
  if (from === null || to === null) return null;
  // Of two that aren't as exact as each other, only what both say is known.
  const known = (["year", "month", "day"] as const).find((k) => k === from.known || k === to.known);
  if (known === undefined) return null;
  const [first, last] =
    known === "day"
      ? [from.day, to.day]
      : [wholeOf(from.day, known).from, wholeOf(to.day, known).to];
  if (last < first) {
    of.wrong("to");
    return null;
  }
  return { from: first, to: last, known };
}

function placeOf(of: Reader): Place | null {
  const town = of.text("town", NAME_MOST);
  if (town === "") of.missing("town");
  if (!of.has("country")) {
    of.missing("country");
    return null;
  }
  const said = of.text("country", NAME_MOST);
  const code = said.toUpperCase();
  const country = isCountry(code) ? code : countryNamed(fold(said));
  if (country === null) of.wrong("country");
  return town === "" || country === null ? null : { town, country };
}

/** An end of a journey: its place, or an airport's letters, which are enough where Travel knows it. */
function endIn(of: Reader, name: "from" | "to"): End | null {
  if (!of.has(name)) {
    of.missing(name);
    return null;
  }
  const said = of.get(name);
  if (typeof said === "string") {
    const known = airport(said.trim().toUpperCase());
    if (known === null) of.wrong(name);
    return known && endOf(known);
  }
  const one = of.inside(name);
  if (one === null) {
    of.wrong(name);
    return null;
  }
  one.only(["town", "country", "airport"]);
  const code = one.text("airport", NAME_MOST).toUpperCase();
  const known = code === "" ? null : airport(code);
  if (code !== "" && !/^[A-Z0-9]{3}$/.test(code)) one.wrong("airport");
  if (known !== null && !one.has("town") && !one.has("country")) return endOf(known);
  const place = placeOf(one);
  return place && { ...place, airport: code === "" ? null : code };
}

/** More days than any trip has, in a diary. */
const DAYS_MOST = 5000;

const MEANS = ["flight", "train", "coach", "ferry", "car"] as const;

/** One of its fields that is a whole day, or "" when it says none. */
function dayIn(of: Reader, name: string): Day | "" {
  if (!of.has(name)) return "";
  const value = of.get(name);
  if (isDay(value)) return value;
  of.wrong(name);
  return "";
}

function stayIn(of: Reader, trip: Pick<Trip, "from" | "to" | "known">): Omit<Stay, "id"> | null {
  of.only(["town", "country", "from", "to", "hotel", "reference"]);
  const place = placeOf(of);
  const [from, to] = [dayIn(of, "from"), dayIn(of, "to")];
  const [where, reference] = [of.text("hotel", NAME_MOST), of.text("reference", REFERENCE_MOST)];
  if (place === null) return null;
  const rest = { ...place, where, reference };
  if (from !== "" && to !== "") {
    if (to < from) of.wrong("to");
    return { ...rest, from, to };
  }
  // Where it doesn't say, somebody was there from the first day, or until the last.
  if (isExact(trip)) {
    const first = from === "" ? trip.from : from;
    const last = to === "" ? trip.to : to;
    return { ...rest, from: earlier(first, last), to: later(first, last) };
  }
  const one = from === "" ? to : from;
  return { ...rest, from: one, to: one };
}

function journeyIn(of: Reader, trip: Pick<Trip, "known">): Omit<Journey, "id"> | null {
  of.only(["by", "day", "time", "from", "to", "number", "reference"]);
  const by = MEANS.find((means) => means === of.get("by"));
  if (!of.has("by")) of.missing("by");
  else if (by === undefined) of.wrong("by");
  const day = dayIn(of, "day");
  if (!of.has("day") && isExact(trip)) of.missing("day");
  const time = readTime(of.text("time", NUMBER_MOST));
  if (time === null) of.wrong("time");
  const [from, to] = [endIn(of, "from"), endIn(of, "to")];
  const [number, reference] = [
    of.text("number", NUMBER_MOST),
    of.text("reference", REFERENCE_MOST),
  ];
  if (by === undefined || time === null || from === null || to === null) return null;
  return { by, day, time, from, to, number, reference };
}

/** An amount and its currency. */
function moneyIn(of: Reader): Budget | null {
  const currency = of.text("currency", NUMBER_MOST).toUpperCase();
  if (currency === "") of.missing("currency");
  else if (!isCurrency(currency)) of.wrong("currency");
  if (!of.has("amount")) of.missing("amount");
  if (!isCurrency(currency) || !of.has("amount")) return null;
  const said = of.get("amount");
  const exact = typeof said === "number" ? said * 10 ** decimalsOf(currency) : NaN;
  const amount = Math.round(exact);
  // A number with more digits than the currency has isn't a price.
  if (!(Math.abs(exact - amount) < 1e-4) || amount < 0 || amount > AMOUNT_MOST) {
    of.wrong("amount");
    return null;
  }
  return { amount, currency };
}

function costIn(of: Reader): Omit<Cost, "id"> | null {
  of.only(["category", "amount", "currency", "what"]);
  const what = of.text("what", WHAT_MOST);
  const category = of.has("category") ? of.get("category") : "other";
  if (!isCategory(category)) of.wrong("category");
  const money = moneyIn(of);
  return isCategory(category) && money !== null ? { category, ...money, what } : null;
}

function budgetIn(of: Reader): Budget | null {
  if (!of.has("budget")) return null;
  const one = of.inside("budget");
  if (one === null) {
    of.wrong("budget");
    return null;
  }
  one.only(["amount", "currency"]);
  const budget = moneyIn(one);
  if (budget?.amount === 0) one.wrong("amount");
  return budget;
}

function diaryIn(of: Reader): DiaryDay | null {
  of.only(["day", "text"]);
  const [day, text] = [dayIn(of, "day"), of.text("text", DAY_MOST)];
  if (!of.has("day")) of.missing("day");
  if (text === "") of.missing("text");
  return day === "" || text === "" ? null : { day, text };
}

function toDoIn(of: Reader): Omit<ToDo, "id"> | null {
  of.only(["text", "done"]);
  const text = of.text("text", TODO_MOST);
  const done = of.get("done") ?? false;
  if (text === "") of.missing("text");
  if (typeof done !== "boolean") of.wrong("done");
  return text === "" || typeof done !== "boolean" ? null : { text, done };
}

function detailIn(of: Reader): Detail | null {
  of.only(["name", "value"]);
  const name = of.text("name", DETAIL_NAME_MOST);
  const value = of.text("value", DETAIL_VALUE_MOST);
  if (name === "" && value === "") {
    of.missing("name");
    return null;
  }
  return { name, value };
}

function paperIn(of: Reader): Paper | null {
  of.only(["key", "title"]);
  const paper = readPaper({ key: of.get("key"), title: of.text("title", DETAIL_VALUE_MOST) });
  if (paper === null) of.wrong("key");
  return paper;
}

const TRIP_FIELDS = [
  ...["id", "name", "kind", "people", "from", "to", "note"],
  ...["details", "places", "journeys", "costs", "budget", "diary", "checklist", "documents"],
];

function tripIn(raw: unknown, number: number): TripInFile | Fault {
  const why: string[] = [];
  if (!isFields(raw)) {
    const field = `trips ${number}`;
    why.push(say("“{field}” can't be “{value}”.", { field, value: shown(raw) }));
    return { number, name: "", why };
  }
  const of = new Reader(raw, "", why);
  of.only(TRIP_FIELDS);
  const name = of.text("name", NAME_MOST);
  const when = whenOf(of);
  const known = when ?? { from: "", to: "", known: "none" as const };
  const people = of.has("people") ? of.get("people") : null;
  if (people !== null && !isPeople(people)) of.wrong("people");
  const id = of.has("id") ? of.get("id") : null;
  const diary = of.each("diary", DAYS_MOST, diaryIn);
  const written = new Set(diary.map(({ day }) => day));
  if (written.size < diary.length || diaryLength(diary) > DIARY_MOST) of.wrong("diary");
  const numbered = <T>(parts: readonly T[]) => parts.map((part, n) => ({ ...part, id: `p${n}` }));
  const trip = readOne({
    name,
    ...known,
    kind: of.text("kind", KIND_MOST),
    people,
    note: of.text("note", NOTE_MOST),
    details: of.each("details", DETAILS_MOST, detailIn),
    stays: numbered(of.each("places", PARTS_MOST, (one) => stayIn(one, known))),
    journeys: numbered(of.each("journeys", PARTS_MOST, (one) => journeyIn(one, known))),
    costs: numbered(of.each("costs", COSTS_MOST, costIn)),
    papers: of.each("documents", PAPERS_MOST, paperIn),
    budget: budgetIn(of),
    diary,
    todos: numbered(of.each("checklist", TODOS_MOST, toDoIn)),
  });
  if (trip === null && why.length === 0) of.wrong("documents");
  if (trip === null || why.length > 0) return { number, name, why };
  const { cover, ...whole } = widened({ ...trip, id: "" });
  void cover;
  // Travel's own ids are kept, so that a trip that is there is known again whatever became of its name.
  return { ...whole, id: typeof id === "string" && /^[a-z0-9-]{1,64}$/.test(id) ? id : null };
}

/** What is in a file of Travel's own, or null when a newer Travel wrote it or it holds no list of trips. */
export function readOwn(raw: Fields): OwnFile | null {
  if (raw.version !== VERSION || !Array.isArray(raw.trips)) return null;
  const all = raw.trips.map((one: unknown, n) => tripIn(one, n + 1));
  return {
    trips: all.flatMap((one) => ("why" in one ? [] : [one])),
    faults: all.flatMap((one) => ("why" in one ? [one] : [])),
  };
}

/** The same trip: with the same id, or on the same days with the same name or the same places. Where only a month or
 *  a year is known, or nothing, both have to be the same, since there may have been two. */
function isSame(a: TripInFile, b: Trip): boolean {
  if (a.id === b.id) return true;
  if (a.from !== b.from || a.to !== b.to || a.known !== b.known) return false;
  const places = (trip: TripInFile): string =>
    towns({ ...trip, id: "", cover: "" })
      .map(({ town, country }) => `${country}:${fold(town)}`)
      .sort()
      .join(" ");
  const sameName = fold(a.name) === fold(b.name);
  const samePlaces = places(a) === places(b);
  if (sameName && samePlaces) return true;
  return isExact(a) && ((sameName && a.name !== "") || (samePlaces && places(a) !== ""));
}

/** The trips of a file that aren't in Travel yet, and how many are. Each trip here stands for one there only, so two
 *  alike in a file both come in the first time, and neither the second. */
export function notThere(
  trips: readonly TripInFile[],
  have: readonly Trip[],
): { fresh: TripInFile[]; there: number } {
  const left = [...have];
  const fresh = trips.filter((trip) => {
    const byId = left.findIndex((one) => one.id === trip.id);
    const at = byId >= 0 ? byId : left.findIndex((one) => isSame(trip, one));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  return { fresh, there: trips.length - fresh.length };
}
