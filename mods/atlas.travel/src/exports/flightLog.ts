// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The flights in a file from a flight log: OpenFlights and myFlightradar24 both give a table (.csv) with a line
// for each flight.
//
// - OpenFlights (`php/flights.php` of its source): Date, From, To, Flight_Number, Airline and more. The date can
//   have the time after it, and From is the airport's three letters. Text isn't always in quotes, so the
//   columns behind the first few can be shifted: only the first four are read.
// - myFlightradar24: Date, Flight number, From, To, Dep time, and more. From is "London / Heathrow (LHR/EGLL)", and
//   a time nobody filled in is 00:00:00. The date can be a year or a month alone.
//
// The columns are found by their names, so a table somebody made themselves works as well.

import { airport, endOf, findTowns, fold } from "../places/airports";
import { isDay, isTime } from "../trips/days";
import type { End, JourneyDraft } from "../trips/types";

export interface FlightLog {
  flights: JourneyDraft[];
  /** Lines without a whole date. */
  undated: number;
  /** Lines with an airport the mod doesn't know, and which ones those are. */
  unplaced: number;
  unknown: ReadonlySet<string>;
}

/** The cells of a table, line by line. A cell in quotes can hold the separator, a line break, and a quote as
 *  two. A quote that never ends takes only its own line with it. */
export function cells(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    let cell = "";
    let end = at;
    if (text[at] === '"') {
      let close = at + 1;
      for (;;) {
        close = text.indexOf('"', close);
        if (close < 0 || text[close + 1] !== '"') break;
        close += 2;
      }
      if (close >= 0) {
        cell = text.slice(at + 1, close).replace(/""/g, '"');
        end = close + 1;
      }
    }
    // What follows the quotes, or all of a cell without them.
    let stop = end;
    while (stop < text.length && text[stop] !== separator && text[stop] !== "\n") stop += 1;
    row.push((cell + text.slice(end, stop)).trim());
    at = stop + 1;
    if (stop >= text.length || text[stop] === "\n") {
      rows.push(row);
      row = [];
    }
  }
  if (row.length > 0) rows.push([...row, ""]);
  return rows.filter((r) => r.some((c) => c !== ""));
}

/** Which column is which, by the first line, or null when it isn't a table of flights. */
function columns(header: readonly string[]) {
  const names = header.map(fold);
  const find = (...of: string[]) => names.findIndex((name) => of.includes(name));
  const found = {
    date: find("date"),
    from: find("from"),
    to: find("to"),
    number: find("flight number", "flight"),
    time: find("dep time", "departure time", "time"),
  };
  return found.date < 0 || found.from < 0 || found.to < 0 ? null : found;
}

/** "2026-03-01 07:45:00" or "01.03.2026". Months and days in another order can't be told apart, so a date with
 *  strokes isn't read. */
function dateOf(cell: string): { day: string; time: string } | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2})?)?$/.exec(cell) ??
    /^(\d{2})\.(\d{2})\.(\d{4})(?: (\d{2}:\d{2})(?::\d{2})?)?$/.exec(cell);
  if (m === null) return null;
  const day = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
  return isDay(day) ? { day, time: m[4] ?? "" } : null;
}

const timeOf = (cell: string): string => {
  const time = /^(\d{1,2}:\d{2})(?::\d{2})?$/.exec(cell)?.[1].padStart(5, "0") ?? "";
  return isTime(time) ? time : "";
};

/** "LHR", or "London / Heathrow (LHR/EGLL)". An airport that isn't known can still be in a known town. */
function endFrom(cell: string): End | null {
  const inside = /\(([A-Z0-9]{3})?\/[A-Z0-9]{0,4}\)$/i.exec(cell);
  const code = inside === null ? (/^[A-Z0-9]{3}$/i.exec(cell)?.[0] ?? null) : (inside[1] ?? null);
  const known = airport(code?.toUpperCase() ?? null);
  if (known !== null) return endOf(known);
  const [town] = cell.split(/[/(]/);
  // More than one town of that name, and nobody can say which it was.
  const towns = findTowns(town, 20).filter((t) => fold(t.town) === fold(town));
  return towns.length === 1 ? { airport: null, ...towns[0] } : null;
}

/** The flights of the table, or null when the text is none. */
export function flightLog(text: string): FlightLog | null {
  const plain = text.replace(/^\uFEFF/, "");
  const [first] = plain.split("\n", 1);
  const separator = [",", ";", "\t"].find((s) => columns(first.split(s).map(unquoted)) !== null);
  if (separator === undefined) return null;
  const [header, ...rows] = cells(plain, separator);
  const at = columns(header);
  if (at === null) return null;
  const log = {
    flights: [] as JourneyDraft[],
    undated: 0,
    unplaced: 0,
    unknown: new Set<string>(),
  };
  for (const row of rows) {
    const cell = (n: number): string => row[n] ?? "";
    const date = dateOf(cell(at.date));
    if (date === null) {
      log.undated += 1;
      continue;
    }
    const [from, to] = [endFrom(cell(at.from)), endFrom(cell(at.to))];
    if (from === null || to === null) {
      log.unplaced += 1;
      if (from === null) log.unknown.add(cell(at.from));
      if (to === null) log.unknown.add(cell(at.to));
      continue;
    }
    const left = date.time === "" ? timeOf(cell(at.time)) : date.time;
    log.flights.push({
      by: "flight",
      day: date.day,
      // Midnight is what both write for a time that nobody filled in.
      time: left === "00:00" ? "" : left,
      from,
      to,
      number: cell(at.number).toUpperCase(),
      reference: "",
    });
  }
  return log;
}

const unquoted = (cell: string): string => cell.trim().replace(/^"|"$/g, "");
