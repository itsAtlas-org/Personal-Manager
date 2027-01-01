// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a flight log's table, and the trips its flights add up to. Every flight is invented.

import { describe, expect, it } from "vitest";
import { asDraft, at, flight, trip } from "../testing";
import { cells } from "../../../../src/kit/lib/csv";
import { flightLog } from "./flightLog";
import { tripsOfLog } from "./logTrips";

const OPENFLIGHTS =
  "\uFEFFDate,From,To,Flight_Number,Airline,Distance,Duration,Seat,Seat_Type,Class,Reason,Plane,Registration,Trip,Note,From_OID,To_OID,Airline_OID,Plane_OID\r\n";
const FR24 =
  "Date,Flight number,From,To,Dep time,Arr time,Duration,Airline,Aircraft,Registration,Seat number,Seat type,Flight class,Flight reason,Note,Dep_id,Arr_id,Airline_id,Aircraft_id\n";

describe("a table", () => {
  it("has its cells, with what quotes hold", () => {
    expect(cells('a,"b, ""c""",\r\n"d\ne",f', ",")).toEqual([
      ["a", 'b, "c"', ""],
      ["d\ne", "f"],
    ]);
  });

  it("loses one line, and not the rest, to a quote that never ends", () => {
    expect(cells('a,"b\nc,d', ",")).toEqual([
      ["a", '"b'],
      ["c", "d"],
    ]);
  });

  it("ends, whatever is in it", () => {
    for (const text of ["", "\n\n", '"', '""', ",", '"a"b,c', '","\n",']) {
      expect(cells(text, ",").every((row) => row.length > 0)).toBe(true);
    }
  });
});

describe("OpenFlights", () => {
  it("has a flight on each line, though a name with a comma moves the columns behind it", () => {
    const log = flightLog(
      `${OPENFLIGHTS}2026-03-10 18:20:00,OPO,LGW,U28322,Easy, and more,830,02:25,,,Y,L,,,,"",1,2,3,4\r\n` +
        `2026-03-03,LHR,LIS,TP1361,TAP Portugal,972,02:45,12A,W,Y,L,Airbus A320,,1,"Late, again",1,2,3,4\r\n`,
    );
    expect(log).toMatchObject({ undated: 0, unplaced: 0 });
    expect(log?.flights).toEqual([
      expect.objectContaining({
        day: "2026-03-10",
        time: "18:20",
        number: "U28322",
        from: at("OPO"),
      }),
      expect.objectContaining({ day: "2026-03-03", time: "", number: "TP1361", to: at("LIS") }),
    ]);
  });
});

describe("myFlightradar24", () => {
  const line = (date: string, from: string, to: string, time = "07:45:00") =>
    `"${date}","TP1361","${from}","${to}","${time}","00:00:00","02:45:00","TAP (TP/TAP)"," ()","","","0","1","1","","1","2","3","4"\n`;
  const LONDON = "London / Heathrow (LHR/EGLL)";
  const LISBON = "Lisbon / Humberto Delgado (LIS/LPPT)";

  it("names its airports in words, and a time nobody filled in is midnight", () => {
    const log = flightLog(
      FR24 + line("2026-03-03", LONDON, LISBON) + line("2026-03-04", LISBON, LONDON, "00:00:00"),
    );
    expect(log?.flights).toMatchObject([
      { day: "2026-03-03", time: "07:45", from: at("LHR"), to: at("LIS"), number: "TP1361" },
      { day: "2026-03-04", time: "" },
    ]);
  });

  it("can have a year alone, and an airport nobody knows: those are counted and left out", () => {
    const log = flightLog(
      FR24 +
        line("2019", LONDON, LISBON) +
        line("2019-05", LONDON, LISBON) +
        line("2026-03-03", LONDON, "Nowhere / Field (QQQ/QQQQ)"),
    );
    expect(log).toMatchObject({ flights: [], undated: 2, unplaced: 1 });
    expect([...(log?.unknown ?? [])]).toEqual(["Nowhere / Field (QQQ/QQQQ)"]);
  });

  it("knows an airport that closed, and a known town of one that isn't known", () => {
    const log = flightLog(
      FR24 + line("2015-03-03", "Berlin / Tegel (TXL/EDDT)", "Lisbon / Old Field (/)"),
    );
    expect(log?.flights[0]).toMatchObject({
      from: { airport: "TXL", town: "Berlin", country: "DE" },
      to: { airport: null, town: "Lisbon", country: "PT" },
    });
  });
});

it("reads somebody's own table, and nothing that isn't one", () => {
  expect(flightLog("from;to;date\nlhr;lis;03.03.2026\n")?.flights).toMatchObject([
    { day: "2026-03-03", from: at("LHR"), to: at("LIS"), number: "" },
  ]);
  // The third of April, or the fourth of March.
  expect(flightLog("From,To,Date\nLHR,LIS,03/04/2026")).toMatchObject({ flights: [], undated: 1 });
  for (const text of ["", "Title,Note,URL\nA,b,c", '{"a":1}']) expect(flightLog(text)).toBeNull();
});

describe("the trips of a log", () => {
  const f = (day: string, from: string, to: string, number = "", time = "") =>
    asDraft(flight({ day, from: at(from), to: at(to), number, time }));
  const days = (found: ReturnType<typeof tripsOfLog>) =>
    found.trips.map(({ from, to, journeys }) => [from, to, journeys.length]);

  it("go on until they are back where they began", () => {
    const found = tripsOfLog(
      [
        // The newest first, as both logs write it.
        f("2026-06-10", "LHR", "ATH"),
        f("2026-03-15", "LGW", "EDI"),
        f("2026-03-14", "OPO", "LTN"),
        f("2026-03-08", "LIS", "OPO"),
        f("2026-03-03", "LHR", "LIS"),
      ],
      [],
    );
    // Home from another airport of the same town, and away again the next day.
    expect(days(found)).toEqual([
      ["2026-06-10", "2026-06-10", 1],
      ["2026-03-15", "2026-03-15", 1],
      ["2026-03-03", "2026-03-14", 3],
    ]);
    expect(found.flights).toEqual([]);
  });

  it("have the way back from another town, though the way there was by train", () => {
    const log = [f("2026-03-03", "LHR", "LIS"), f("2026-03-14", "OPO", "LHR")];
    expect(days(tripsOfLog(log, []))).toEqual([["2026-03-03", "2026-03-14", 2]]);
  });

  it("keep the flights of a day in their order, with a time or by the line they are on", () => {
    const log = [
      f("2026-03-03", "JFK", "SFO"),
      f("2026-03-03", "LHR", "JFK"),
      f("2026-03-01", "EDI", "LHR"),
    ];
    const [{ journeys }] = tripsOfLog(log, []).trips;
    expect(journeys.map((j) => j.to.airport)).toEqual(["LHR", "JFK", "SFO"]);
  });

  it("leave out what Travel has, and what is there twice", () => {
    const have = trip({ journeys: [flight({ number: "TP 1361" })] });
    const log = [
      f("2026-03-03", "LHR", "LIS", "TP1361"),
      f("2026-03-10", "LIS", "LHR"),
      f("2026-03-10", "LIS", "LHR", "TP1362"),
      f("2026-08-01", "LHR", "ATH"),
    ];
    const found = tripsOfLog(log, [have]);
    expect(found.known).toBe(2);
    // The way back goes in the trip that is there.
    expect(found.flights).toMatchObject([{ day: "2026-03-10" }]);
    expect(days(found)).toEqual([["2026-08-01", "2026-08-01", 1]]);
  });
});
