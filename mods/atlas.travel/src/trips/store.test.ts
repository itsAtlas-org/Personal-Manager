// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store over a fake PM that keeps storage by PM's own revision rule: what is kept, what is sent to
// the Calendar, and what happens when either can't be done.

import { afterEach, describe, expect, it } from "vitest";
import type { MapLayer } from "../../../../src/kit/mapData";
import type { TripsLeft } from "../../../../src/kit/tripData";
import { connectPm } from "../lib/pm";
import { notThere, readOwn } from "../exports/ownFile";
import { asDraft, at, cost, flight, memoryPm, refuse, stay, trip, type MemoryPm } from "../testing";
import type { Picked } from "../tickets/picked";
import type { Entry } from "./calendar";
import { readPicked, wantedFor } from "./papers";
import { createTravelStore } from "./store";
import type { Paper, TravelStore, TripDraft } from "./types";

let store: TravelStore;

afterEach(() => {
  store.close();
  connectPm(null);
});

async function open(seed: Record<string, unknown> = {}, answers = {}): Promise<MemoryPm> {
  const pm = await memoryPm({ seed, answers });
  let ids = 0;
  store = createTravelStore({
    today: () => "2026-02-01",
    newId: () => `new${(ids += 1)}`,
    likelyHome: () => "GB",
  });
  void store.start();
  await settled(pm);
  return pm;
}
const settled = async (pm: MemoryPm) => {
  await pm.quiet();
  await store.idle();
};
const kept = (pm: MemoryPm) => pm.storage.get("trips")?.value as { items: unknown[] } | undefined;
const labels = (pm: MemoryPm) => {
  const sets = pm.of("calendar.overlay.set");
  return (sets[sets.length - 1].args as { entries: Entry[] }).entries.map((e) => e.label);
};

const draft: TripDraft = {
  ...{ name: "", from: "2026-03-03", to: "2026-03-10", known: "day" },
  ...{ kind: "", people: null, note: "", details: [] },
};
const lisbon = { town: "Lisbon", country: "PT" };

describe("the store", () => {
  it("starts with what is kept, and writes nothing", async () => {
    const pm = await open({ trips: { v: 1, items: [trip({ stays: [stay()] })] } });
    expect(store.get()).toMatchObject({ ready: true, home: "GB", locked: false, notice: null });
    expect(store.get().trips).toEqual([trip({ stays: [stay()] })]);
    expect(labels(pm)).toEqual(["Lisbon: first day", "Lisbon: last day"]);
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("keeps a new trip with its place, and moves the place when the days move", async () => {
    const pm = await open();
    store.addTrip(draft, lisbon, []);
    store.changeTrip("new1", { ...draft, to: "2026-03-12" });
    await settled(pm);
    expect(kept(pm)?.items).toEqual([
      trip({ id: "new1", to: "2026-03-12", stays: [stay({ id: "new2", to: "2026-03-12" })] }),
    ]);
  });

  it("keeps a budget, a diary in the order of its days, and a checklist", async () => {
    const pm = await open({ trips: { v: 1, items: [trip({ stays: [stay()] })] } });
    store.setBudget("t1", { amount: 50000, currency: "EUR" });
    store.writeDay("t1", "2026-03-05", "  Rain.  ");
    store.writeDay("t1", "2026-03-04", "Sun.");
    store.writeDay("t1", "2026-03-05", "More rain.");
    store.addToDo("t1", "Plug adapter");
    store.addToDo("t1", "Tickets");
    store.tickToDo("t1", "new1", true);
    store.removeToDo("t1", "new2");
    await settled(pm);
    expect(kept(pm)?.items).toMatchObject([
      {
        budget: { amount: 50000, currency: "EUR" },
        diary: [
          { day: "2026-03-04", text: "Sun." },
          { day: "2026-03-05", text: "More rain." },
        ],
        todos: [{ id: "new1", text: "Plug adapter", done: true }],
      },
    ]);
    store.writeDay("t1", "2026-03-04", "");
    store.setBudget("t1", null);
    expect(store.get().trips[0]).toMatchObject({ budget: null, diary: [{ text: "More rain." }] });
  });

  it("keeps a picture beside the trips, where the assistant can't read it, and clears it after use", async () => {
    const pm = await open({ trips: { v: 1, items: [trip({ stays: [stay()] })] } });
    store.setCover("t1", "AAAA");
    await settled(pm);
    const { cover } = store.get().trips[0];
    expect(cover).not.toBe("");
    expect(pm.storage.get(`private-cover-${cover}`)?.value).toEqual({ v: 1, jpeg: "AAAA" });
    expect(await store.cover("t1")).toBe("AAAA");
    expect(JSON.stringify(kept(pm))).not.toContain("AAAA");
    store.setCover("t1", null);
    await settled(pm);
    expect(store.get().trips[0].cover).toBe("");
    expect(pm.storage.get(`private-cover-${cover}`)?.value).toEqual({ v: 1, jpeg: "" });
  });

  it("keeps the map on a trip whose picture couldn't be kept, and says so", async () => {
    const pm = await open({ trips: { v: 1, items: [trip({ stays: [stay()] })] } });
    pm.answer("storage.set", refuse("MOD-4002", "There is no room."));
    store.setCover("t1", "AAAA");
    await settled(pm);
    expect(store.get().trips[0].cover).toBe("");
    expect(store.get().notice).not.toBeNull();
  });

  it("keeps the wishes, each once", async () => {
    const pm = await open();
    store.addWish({ town: "Kyoto", country: "JP", note: "" });
    store.addWish({ town: "", country: "NZ", note: "In summer" });
    store.addWish({ town: "Kyoto", country: "JP", note: "" });
    await settled(pm);
    expect(pm.storage.get("wishes")?.value).toMatchObject({
      v: 1,
      items: [{ town: "Kyoto" }, { country: "NZ", note: "In summer" }],
    });
    store.removeWish(store.get().wishes[0].id);
    expect(store.get().wishes).toMatchObject([{ country: "NZ" }]);
  });

  it("begins a trip with a flight, and the flight back joins it", async () => {
    const pm = await open();
    store.addJourney(null, flight());
    store.addJourney(null, flight({ day: "2026-03-20", from: at("LIS"), to: at("LHR") }));
    await settled(pm);
    expect(store.get().trips).toHaveLength(1);
    expect(store.get().trips[0]).toMatchObject({ from: "2026-03-03", to: "2026-03-20" });
    expect(labels(pm)).toEqual(["Flight to Lisbon", "Flight to London"]);
  });

  it("changes and takes out the parts of a trip", async () => {
    const pm = await open({
      trips: { v: 1, items: [trip({ stays: [stay()], journeys: [flight()] })] },
    });
    store.changeJourney("t1", "f1", flight({ number: "XY 1" }));
    store.addStay("t1", stay({ town: "Porto", from: "2026-03-10", to: "2026-03-14" }));
    store.changeStay("t1", "s1", stay({ where: "Example Hotel" }));
    expect(store.get().trips[0]).toMatchObject({
      to: "2026-03-14",
      journeys: [{ id: "f1", number: "XY 1" }],
      stays: [{ id: "s1", where: "Example Hotel" }, { town: "Porto" }],
    });
    store.removeJourney("t1", "f1");
    store.removeStay("t1", "s1");
    expect(store.get().trips[0]).toMatchObject({ journeys: [], stays: [{ town: "Porto" }] });
    store.removeTrip("t1");
    await settled(pm);
    expect(kept(pm)?.items).toEqual([]);
    expect(labels(pm)).toEqual([]);
  });

  it("remembers where the person lives", async () => {
    const pm = await open();
    store.setHome("NL");
    await settled(pm);
    expect(pm.storage.get("settings")?.value).toEqual({ v: 2, home: "NL", rates: null });
    store.setHome(null);
    expect(store.get().home).toBeNull();
  });

  it("remembers where lines end, and World Map gets them so", async () => {
    const pm = await open({
      trips: {
        v: 1,
        items: [
          trip({
            from: "2026-01-03",
            to: "2026-01-10",
            stays: [],
            journeys: [flight({ day: "2026-01-03" })],
          }),
        ],
      },
    });
    store.setLines("towns");
    await settled(pm);
    expect(pm.storage.get("settings")?.value).toMatchObject({ lines: "towns" });
    const [last] = pm.of("map.layer.set").slice(-1);
    expect((last.args as MapLayer).places.map(({ name }) => name)).toEqual(["London", "Lisbon"]);
  });
});

describe("what is left for World Map", () => {
  const layers = (pm: MemoryPm) => pm.of("map.layer.set").map(({ args }) => args as MapLayer);
  const past = trip({
    from: "2026-01-03",
    to: "2026-01-10",
    journeys: [flight({ day: "2026-01-03" })],
  });

  it("is all of it at the start, and again after each change, once for several in a row", async () => {
    const pm = await open({ trips: { v: 1, items: [past] } });
    expect(layers(pm).map(({ routes }) => routes.length)).toEqual([1]);
    store.addSeen(
      new Map([["2025-05-01", [{ town: "Porto", country: "PT", count: 3, at: null }]]]),
    );
    await settled(pm);
    expect(layers(pm)[layers(pm).length - 1].spots.map(([, , , year]) => year)).toContain(2025);
    const before = layers(pm).length;
    store.removeTrip("t1");
    store.addTrip({ ...draft, from: "2026-01-20", to: "2026-01-21" }, lisbon, []);
    await settled(pm);
    expect(layers(pm)).toHaveLength(before + 1);
    expect(layers(pm)[before].routes).toEqual([]);
    store.forgetSeen();
    await settled(pm);
    expect(layers(pm)[layers(pm).length - 1].spots.map(([, , , year]) => year)).toEqual([2026]);
  });

  it("is nothing while the trips can't be read", async () => {
    expect(layers(await open({ trips: { v: 9 } }))).toEqual([]);
  });

  it("is the person's to forbid without a word about it, and any other trouble is said", async () => {
    await open({}, { "map.layer.set": refuse("MOD-2001") });
    expect(store.get().notice).toBeNull();
    store.close();
    await open({}, { "map.layer.set": refuse("MOD-9001", "PM failed.") });
    expect(store.get().notice).toBe("World Map couldn't be brought up to date. PM failed.");
  });
});

describe("what is left for Health", () => {
  const left = (pm: MemoryPm) => pm.of("trips.set").map(({ args }) => args as TripsLeft);
  const first = trip({ stays: [stay()] });

  it("is the trips at the start, and again after a change of them, of the days or of a home", async () => {
    const pm = await open({ trips: { v: 1, items: [first] } });
    expect(left(pm).map(({ trips }) => trips.map(({ name }) => name))).toEqual([["Lisbon"]]);
    store.addSeen(
      new Map([["2025-05-01", [{ town: "Porto", country: "PT", count: 3, at: null }]]]),
    );
    store.setHomes([{ town: "Leeds", country: "GB", from: "", to: "" }]);
    await settled(pm);
    expect(
      left(pm)
        .pop()
        ?.towns.map(({ town }) => town),
    ).toEqual(["Porto", "Lisbon"]);
    store.setHomes([{ town: "Porto", country: "PT", from: "", to: "" }]);
    await settled(pm);
    expect(
      left(pm)
        .pop()
        ?.towns.map(({ town }) => town),
    ).toEqual(["Lisbon"]);
    store.removeTrip("t1");
    await settled(pm);
    expect(left(pm).pop()).toEqual({ trips: [], towns: [] });
  });

  it("is the person's to forbid without a word about it, and any other trouble is said", async () => {
    await open({}, { "trips.set": refuse("MOD-2001") });
    expect(store.get().notice).toBeNull();
    store.close();
    await open({}, { "trips.set": refuse("MOD-9001", "PM failed.") });
    expect(store.get().notice).toMatch(
      /Health may show couldn't be brought up to date. PM failed./,
    );
  });
});

describe("when something is in the way", () => {
  it("leaves alone what it can't read, and sends the Calendar nothing", async () => {
    const pm = await open({ trips: { v: 9 } });
    expect(store.get()).toMatchObject({ locked: true, trips: [] });
    store.addTrip(draft, lisbon, []);
    await settled(pm);
    expect(pm.of("storage.set")).toEqual([]);
    expect(pm.of("calendar.overlay.set")).toEqual([]);
  });

  it("makes a change again when another window wrote first", async () => {
    const pm = await open();
    pm.storage.set("trips", { value: { v: 1, items: [trip()] }, revision: 5 });
    store.addTrip(draft, lisbon, []);
    await settled(pm);
    expect(kept(pm)?.items).toHaveLength(2);
    expect(store.get().trips).toHaveLength(2);
  });

  it("says that a change wasn't kept, and takes it off the page", async () => {
    const pm = await open();
    pm.answer("storage.set", refuse("MOD-4002", "There is no room."));
    store.addTrip(draft, lisbon, []);
    await settled(pm);
    expect(store.get()).toMatchObject({
      trips: [],
      notice: "Your change wasn't saved. There is no room.",
    });
    expect(labels(pm)).toEqual([]);
    store.dismissNotice();
    expect(store.get().notice).toBeNull();
  });

  it("refuses a draft that can't be kept", async () => {
    await open();
    store.addTrip({ ...draft, to: "2026-01-01" }, lisbon, []);
    expect(store.get()).toMatchObject({ trips: [], notice: "That can't be kept as it is." });
  });
});

describe("a trip from long ago", () => {
  const cruise: TripDraft = {
    ...{ ...draft, name: "Fjords", kind: "Cruise", people: 2 },
    ...{ from: "2009-05-14", to: "2009-05-14", known: "month" },
    ...{ note: "Rain.\n\nMore rain.", details: [{ name: "Ship", value: "Example Star" }] },
  };

  it("is kept with a month alone, and puts nothing on the Calendar", async () => {
    const pm = await open();
    store.addTrip(cruise, { town: "Bergen", country: "NO" }, [
      asDraft(flight({ day: "", to: at("BGO") })),
    ]);
    await settled(pm);
    expect(store.get().trips[0]).toMatchObject({
      ...{ kind: "cruise", people: 2, note: "Rain.\n\nMore rain." },
      ...{ known: "month", from: "2009-05-01", to: "2009-05-31" },
      ...{ stays: [{ town: "Bergen", from: "", to: "" }], journeys: [{ day: "" }] },
    });
    expect(labels(pm)).toEqual([]);
  });

  it("gets its days when somebody finds them", async () => {
    await open();
    store.addTrip(cruise, { town: "Bergen", country: "NO" }, []);
    store.changeTrip("new1", { ...cruise, from: "2009-05-10", to: "2009-05-17", known: "day" });
    expect(store.get().trips[0].stays[0]).toMatchObject({ from: "2009-05-10", to: "2009-05-17" });
    store.changeTrip("new1", { ...cruise, from: "", to: "", known: "none" });
    expect(store.get().trips[0]).toMatchObject({ known: "none", from: "", stays: [{ from: "" }] });
  });
});

describe("costs", () => {
  it("are added to a trip, changed and taken out", async () => {
    const pm = await open({ trips: { v: 1, items: [trip()] } });
    const hotel = {
      category: "accommodation",
      amount: 12950,
      currency: "EUR",
      what: "Inn",
    } as const;
    store.addCost("t1", hotel);
    store.changeCost("t1", "new1", { ...hotel, amount: 13000 });
    store.addCost("t1", { ...hotel, amount: -1 });
    await settled(pm);
    expect(store.get().notice).toBe("That can't be kept as it is.");
    expect(kept(pm)?.items).toEqual([trip({ costs: [{ id: "new1", ...hotel, amount: 13000 }] })]);
    store.removeCost("t1", "new1");
    expect(store.get().trips[0].costs).toEqual([]);
  });

  it("can be seen in one currency, which leaves the home as it was guessed", async () => {
    const pm = await open();
    store.setRates({ into: "EUR", worth: { USD: 0.9 } });
    await settled(pm);
    expect(store.get()).toMatchObject({ rates: { into: "EUR" }, home: "GB", homeGuessed: true });
    store.setHome("PT");
    await settled(pm);
    expect(pm.storage.get("settings")?.value).toEqual({
      ...{ v: 2, home: "PT", rates: { into: "EUR", worth: { USD: 0.9 } } },
    });
  });
});

describe("the file with all the trips", () => {
  it("goes to PM, comes back whole, and isn't kept twice", async () => {
    const all = trip({ id: "a", costs: [cost()], stays: [stay()], journeys: [flight()] });
    const pm = await open({ trips: { v: 1, items: [all] } });
    await store.saveToFile();
    const { name, json } = pm.of("ui.saveFile")[0].args as { name: string; json: string };
    expect(name).toBe("Trips from Travel 2026-02-01");
    const file = readOwn(JSON.parse(json) as Record<string, unknown>);
    expect(notThere(file?.trips ?? [], store.get().trips)).toEqual({ fresh: [], there: 1 });
    store.removeTrip("a");
    store.addFromFile(file?.trips ?? []);
    await settled(pm);
    expect(store.get().trips).toMatchObject([
      { ...all, costs: [asDraft(cost())], stays: [asDraft(stay())], journeys: [asDraft(flight())] },
    ]);
  });

  it("says why when it can't be saved", async () => {
    const pm = await open({ trips: { v: 1, items: [trip()] } });
    pm.answer("ui.saveFile", refuse("MOD-9001", "PM couldn't write the file there."));
    await store.saveToFile();
    expect(store.get().notice).toBe("PM couldn't write the file there.");
  });
});

describe("tickets from the calendar", () => {
  const out = asDraft(flight({ day: "2026-06-01", from: at("LHR"), to: at("ATH") }));
  const back = { ...out, day: "2026-06-10", from: at("ATH"), to: at("LHR") };
  const night = (from: string, to: string, town = "Athens") => ({
    ...{ town, country: "GR", from, to, where: "The Old Mill", reference: "" },
  });
  const inTrips = () =>
    store.get().trips.map((t) => [t.from, t.to, t.journeys.length, t.stays.map((s) => s.town)]);

  it("shows them once the last is here, and forgets them when they are looked through", async () => {
    const pm = await open();
    store.askForTickets();
    await settled(pm);
    expect(pm.of("ui.pickBookings").map((c) => c.args)).toEqual([{ have: [] }]);
    const one = { kind: "flight", title: "A", place: "", from: "2026-06-01", to: "2026-06-01" };
    const [a, b] = [one, { ...one, title: "B" }].map((p) => ({ ...p, time: "" }) as Picked);
    store.bringIn({ picked: [a], last: false });
    expect(store.get().picked).toBeNull();
    store.bringIn({ picked: [b], last: true });
    expect(store.get().picked).toEqual([a, b]);
    store.addTickets([]);
    expect(store.get()).toMatchObject({ picked: null, trips: [] });
    store.bringIn({ picked: [], last: true });
    expect(store.get().picked).toBeNull();
  });

  it("says why PM's list doesn't open", async () => {
    const pm = await open({}, { "ui.pickBookings": refuse("MOD-3001", "Something else is open.") });
    store.askForTickets();
    await settled(pm);
    expect(store.get().notice).toBe("Something else is open.");
  });

  it("makes one trip of the way there, the nights and the way back, in whichever order they come", async () => {
    await open();
    store.addTickets([
      { journey: back },
      { stay: night("2026-06-04", "2026-06-10", "Patras") },
      { stay: night("2026-06-01", "2026-06-04") },
      { journey: out },
    ]);
    expect(inTrips()).toEqual([["2026-06-01", "2026-06-10", 2, ["Athens", "Patras"]]]);
  });

  it("puts nights in a trip that is there, and begins one for others", async () => {
    await open();
    store.addTickets([{ journey: out }, { journey: back }]);
    store.addTickets([
      { stay: night("2026-06-02", "2026-06-05") },
      // The day they were home again.
      { stay: night("2026-06-10", "2026-06-12", "Patras") },
      { stay: night("2026-08-01", "2026-08-02") },
    ]);
    expect(inTrips()).toEqual([
      ["2026-06-01", "2026-06-10", 2, ["Athens"]],
      ["2026-06-10", "2026-06-12", 0, ["Patras"]],
      ["2026-08-01", "2026-08-02", 0, ["Athens"]],
    ]);
  });

  it("takes the night before a flight as part of its trip", async () => {
    await open();
    store.addTickets([{ journey: out }]);
    store.addTickets([{ stay: night("2026-05-31", "2026-06-01", "Patras") }]);
    expect(inTrips()).toEqual([["2026-05-31", "2026-06-01", 1, ["Patras"]]]);
  });
});

describe("the documents of a trip", () => {
  const paper = (n: number, title = `Ticket ${n}`): Paper => ({
    key: n.toString(16).padStart(32, "0"),
    title,
  });
  const spring = trip({
    name: "Spring",
    stays: [stay({ where: "Hotel Sol", reference: "HS-99812" }), stay({ id: "s2" })],
    journeys: [flight({ number: "XY 304", reference: "QX7RTZ" })],
  });
  const seed = { trips: { v: 1, items: [trip({ id: "t2" }), spring] } };
  const papers = () => store.get().trips.map((t) => t.papers.map((p) => p.title));

  it("asks PM for them by what is on a ticket, and keeps the ticked ones with that trip", async () => {
    const pm = await open(seed);
    // Not asked for.
    store.takePapers([paper(1)]);
    store.askForPapers("t1");
    await settled(pm);
    expect(pm.of("ui.pickDocuments").map((c) => c.args)).toEqual([
      { sure: ["QX7RTZ", "HS-99812", "XY 304"], words: ["Hotel Sol", "Lisbon", "Spring"] },
    ]);
    store.takePapers([paper(1), paper(2)]);
    store.takePapers([paper(2, "Ticket two"), paper(3)]);
    expect(papers()).toEqual([[], ["Ticket 1", "Ticket two", "Ticket 3"]]);
    store.removePaper("t1", paper(1).key);
    await settled(pm);
    expect(kept(pm)?.items[1]).toMatchObject({ papers: [paper(2, "Ticket two"), paper(3)] });
  });

  it("says when a trip is full of them", async () => {
    const pm = await open(seed);
    store.askForPapers("t1");
    await settled(pm);
    store.takePapers(Array.from({ length: 100 }, (_, n) => paper(n)));
    store.takePapers([paper(7)]);
    expect(store.get().notice).toBeNull();
    store.takePapers([paper(100)]);
    expect(store.get().notice).toMatch(/^A trip has room for 100 documents/);
    expect(papers()[1]).toHaveLength(100);
  });

  it("opens one in PM, and says when it is gone or PM can't", async () => {
    const pm = await open(seed);
    store.openPaper(paper(1).key);
    await settled(pm);
    expect(pm.of("ui.openPickedDocument").map((c) => c.args)).toEqual([{ key: paper(1).key }]);
    expect(store.get().notice).toBeNull();
    pm.answer("ui.openPickedDocument", refuse("MOD-4002", "There is no such document."));
    store.openPaper(paper(1).key);
    await settled(pm);
    expect(store.get().notice).toMatch(/^That document isn't in PM any more/);
    pm.answer("ui.pickDocuments", refuse("MOD-3001", "Something else is open."));
    store.askForPapers("t1");
    await settled(pm);
    expect(store.get().notice).toBe("Something else is open.");
  });

  it("reads PM's message, and leaves out what isn't a document", () => {
    const documents = [
      paper(1, " Boarding pass\n"),
      { key: "../x", title: "X" },
      null,
      paper(2, ""),
    ];
    expect(readPicked({ documents })).toEqual([paper(1, "Boarding pass"), paper(2, "Untitled")]);
    expect(readPicked(null)).toEqual([]);
  });

  it("asks for no more words than PM takes", () => {
    const journeys = Array.from({ length: 80 }, (_, n) =>
      flight({ id: `f${n}`, reference: `QX${n}` }),
    );
    const { sure } = wantedFor(trip({ journeys }));
    expect(sure).toHaveLength(60);
  });
});
