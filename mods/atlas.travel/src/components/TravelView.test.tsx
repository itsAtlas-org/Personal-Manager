// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page as a person goes through it.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AMERICAN, BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { connectPm } from "../lib/pm";
import { at, cost, flight, memoryPm, refuse, stay, trip } from "../testing";
import { createTravelStore } from "../trips/store";
import type { TravelStore, Trip } from "../trips/types";
import { TravelView } from "./TravelView";

let store: TravelStore;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 20, 12) });
  setRegionLocale(BRITISH);
});
afterEach(() => {
  store.close();
  cleanup();
  connectPm(null);
  setRegionLocale(null);
  vi.useRealTimers();
});

async function show(items: readonly Trip[] = []) {
  const pm = await memoryPm({ seed: items.length > 0 ? { trips: { v: 1, items } } : {} });
  let ids = 0;
  store = createTravelStore({
    today: () => "2026-12-20",
    newId: () => `new${(ids += 1)}`,
    likelyHome: () => "GB",
  });
  render(<TravelView store={store} />);
  await act(async () => {
    void store.start();
    await pm.quiet();
  });
  return pm;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
/** The trip's page, or a part of the page. */
const open = press;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const day = (label: string, value: string) => {
  type(label, value);
  fireEvent.blur(screen.getByLabelText(label));
};
const number = (name: string) => screen.getByText(name).nextElementSibling?.textContent;

const past = trip({
  stays: [stay()],
  journeys: [
    flight({ number: "XY 1", reference: "ABC123" }),
    flight({ id: "f2", day: "2026-03-10", from: at("LIS"), to: at("LHR") }),
  ],
});

describe("adding", () => {
  it("takes a trip to a town that is picked from the list", async () => {
    await show();
    press("Add a trip");
    type("Where to", "lisb");
    fireEvent.click(screen.getByRole("option", { name: "Lisbon, Portugal" }));
    day("First day", "03-01-2027");
    day("Last day", "10-01-2027");
    press("Add");
    expect(screen.getByRole("heading", { name: "Lisbon" })).toBeTruthy();
    expect(screen.getByText(/in 14 days/)).toBeTruthy();
    press("All trips");
    expect(screen.getByRole("button", { name: "Lisbon" })).toBeTruthy();
    expect(store.get().trips[0]).toMatchObject({
      from: "2027-01-03",
      stays: [{ town: "Lisbon", country: "PT" }],
    });
  });

  it("asks for the country of a place it doesn't know, and says what is missing", async () => {
    await show();
    press("Add a trip");
    press("Add");
    expect(screen.getByText("Say where.")).toBeTruthy();
    expect(screen.getAllByText("Type a date, such as 14-02-2027.")).toHaveLength(2);
    type("Where to", "Little Example");
    fireEvent.blur(screen.getByLabelText("Where to"));
    expect(screen.getByText("Choose the country.")).toBeTruthy();
    type("Country of Little Example", "FR");
    day("First day", "03-01-2027");
    day("Last day", "04-01-2027");
    press("Add");
    expect(store.get().trips[0].stays[0]).toMatchObject({ town: "Little Example", country: "FR" });
  });

  it("takes a flight by the airports' letters and the keyboard, and begins a trip with it", async () => {
    await show();
    press("Add a trip");
    type("How do you get there? (optional)", "flight");
    type("Where from", "LHR");
    fireEvent.blur(screen.getByLabelText("Where from"));
    type("Where to", "new york");
    fireEvent.keyDown(screen.getByLabelText("Where to"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByLabelText("Where to"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByLabelText("Where to"), { key: "Enter" });
    day("First day", "05-01-2027");
    type("Leaves at (optional)", "25:00");
    press("Add");
    expect(screen.getByText("Type a time, such as 09:40.")).toBeTruthy();
    type("Leaves at (optional)", "9:40");
    press("Add");
    const [added] = store.get().trips;
    expect(added).toMatchObject({ stays: [], to: "2027-01-05" });
    expect(added.journeys).toHaveLength(1);
    expect(added.journeys[0]).toMatchObject({ time: "09:40", from: at("LHR") });
    expect(added.journeys[0].to).toMatchObject({ town: "New York", country: "US" });
    expect(screen.getByText("Flight to New York")).toBeTruthy();
  });

  it("takes the flights there and back with the stay between them", async () => {
    await show();
    press("Add a trip");
    type("How do you get there? (optional)", "flight");
    type("Where from", "LHR");
    fireEvent.blur(screen.getByLabelText("Where from"));
    type("Where to", "LIS");
    fireEvent.blur(screen.getByLabelText("Where to"));
    day("First day", "05-01-2027");
    day("Last day", "09-01-2027");
    type("Flight number (optional)", "XY 1");
    press("Add");
    expect(store.get().trips).toMatchObject([
      {
        ...{ from: "2027-01-05", to: "2027-01-09", stays: [{ town: "Lisbon" }] },
        journeys: [
          { day: "2027-01-05", number: "XY 1", from: at("LHR"), to: at("LIS") },
          { day: "2027-01-09", number: "", from: at("LIS"), to: at("LHR") },
        ],
      },
    ]);
  });

  it("puts a flight alone in the trip it belongs to", async () => {
    await show([
      trip({
        from: "2027-01-03",
        to: "2027-01-10",
        stays: [stay({ from: "2027-01-03", to: "2027-01-10" })],
      }),
    ]);
    press("Add a trip");
    type("How do you get there? (optional)", "flight");
    type("Where from", "LIS");
    fireEvent.blur(screen.getByLabelText("Where from"));
    type("Where to", "LHR");
    fireEvent.blur(screen.getByLabelText("Where to"));
    day("First day", "10-01-2027");
    press("Add");
    expect(store.get().trips).toMatchObject([{ id: "t1", journeys: [{ to: at("LHR") }] }]);
  });

  it("takes one from long ago with only its month, and all there is to say about it", async () => {
    await show();
    press("Add a trip");
    type("Where to", "bergen");
    fireEvent.click(screen.getByRole("option", { name: /^Bergen, Norway/ }));
    type("When", "month");
    press("Add");
    expect(screen.getByText("Choose a month.")).toBeTruthy();
    expect(screen.getByText("Type a year, such as 2009.")).toBeTruthy();
    type("Month", "5");
    type("Year", "2009");
    press("Name, kind of trip, note and details");
    type("Kind of trip (optional)", "cruise");
    type("How many went (optional)", "two");
    press("Add a detail");
    type("Name of detail 1", "Ship");
    type("Value of detail 1", "Example Star");
    press("Add");
    expect(screen.getByText("Type a number, such as 2.")).toBeTruthy();
    type("How many went (optional)", "2");
    press("Add");
    expect(store.get().trips[0]).toMatchObject({
      ...{ known: "month", from: "2009-05-01", to: "2009-05-31", kind: "cruise", people: 2 },
      ...{ details: [{ name: "Ship", value: "Example Star" }], stays: [{ town: "Bergen" }] },
    });
    const page = screen.getByRole("main").textContent;
    for (const shown of ["May 2009", "Cruise", "2 people", "ShipExample Star"]) {
      expect(page).toContain(shown);
    }
  });

  it("takes a kind of the person's own, and a trip nobody knows the year of", async () => {
    await show();
    press("Add a trip");
    type("Where to", "lisb");
    fireEvent.click(screen.getByRole("option", { name: "Lisbon, Portugal" }));
    type("When", "none");
    press("Name, kind of trip, note and details");
    type("Kind of trip (optional)", "own");
    type("What kind it was", "Pilgrimage");
    press("Add");
    expect(store.get().trips[0]).toMatchObject({ known: "none", from: "", kind: "Pilgrimage" });
    press("All trips");
    const undated = screen.getByRole("region", { name: "No date" });
    expect(undated.textContent).toContain("Pilgrimage");
  });

  it("Escape closes the list and not the form", async () => {
    await show();
    press("Add a trip");
    type("Where to", "lisb");
    fireEvent.keyDown(screen.getByLabelText("Where to"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("the map", () => {
  it("counts all years, and a press on a country shows its trips", async () => {
    await show([past]);
    expect(screen.getByText("Nothing planned at the moment.")).toBeTruthy();
    open("Map");
    expect(number("Countries")).toBe("1");
    expect(number("Nights away")).toBe("7");
    expect(number("Flights")).toBe("2");
    expect(number("Flown")).toMatch(/^3,1\d\d km$/);
    expect(screen.getByText("Europe, 1 of 44").nextElementSibling?.textContent).toBe("Portugal");
    press("Portugal");
    const card = within(screen.getByRole("region", { name: "Portugal" }));
    expect(card.getByText("1 trip")).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: /^Lisbon/ }));
    expect(screen.getByText("ABC123")).toBeTruthy();
    press("Back to the map");
    expect(screen.getByRole("region", { name: "Portugal" })).toBeTruthy();
    press("Close");
    expect(screen.queryByRole("region", { name: "Portugal" })).toBeNull();
  });

  it("says how long that was in the air, with which airlines and from which airports", async () => {
    const codes = ["LHR", "LIS", "OPO", "JFK", "HND", "SIN", "ATH"];
    const journeys = codes
      .slice(1)
      .map((code, i) =>
        flight({ id: `f${i}`, number: i === 0 ? "" : `BA${i}`, from: at("LHR"), to: at(code) }),
      );
    await show([trip({ journeys })]);
    open("Map");
    expect(number("In the air")).toMatch(/^about \d\d hours$/);
    const airports = screen.getByRole("list", { name: "7 airports" });
    expect(within(airports).getAllByRole("listitem")).toHaveLength(5);
    expect(airports.firstElementChild?.textContent).toBe("London Heathrow (LHR)6 flights");
    press("Show all 7");
    expect(within(airports).getAllByRole("listitem")).toHaveLength(7);
    press("Show fewer");
    expect(within(airports).getAllByRole("listitem")).toHaveLength(5);
    const airlines = screen.getByRole("list", { name: "1 airline" });
    expect(airlines.textContent).toBe("British Airways5 flights");
    expect(screen.getByText("1 flight without a flight number.")).toBeTruthy();
  });

  it("shows no airports or airlines for a year without a flight", async () => {
    await show([trip({ stays: [stay()] })]);
    open("Map");
    expect(number("In the air")).toBe("0 hours");
    expect(screen.queryByText(/\d airport|airline/i)).toBeNull();
  });

  it("goes to another year, or to all of them", async () => {
    const older = trip({
      id: "t2",
      from: "2024-05-01",
      to: "2024-05-04",
      stays: [stay({ town: "Singapore", country: "SG", from: "2024-05-01", to: "2024-05-04" })],
    });
    await show([past, older]);
    open("Map");
    expect(number("Countries")).toBe("2");
    type("Year", "2024");
    expect(number("Nights away")).toBe("3");
    expect(number("Countries")).toBe("1");
  });

  it("lets the person say where the lines of flights end", async () => {
    await show([past]);
    open("Map");
    type("Where the lines of flights end", "towns");
    expect(store.get().lines).toBe("towns");
  });

  it("counts the home country when it isn't home, and flies in miles in America", async () => {
    await show([trip({ stays: [stay({ town: "York", country: "GB" })], journeys: [flight()] })]);
    open("Map");
    expect(number("Countries")).toBe("0");
    type("Where you live, which isn't counted", "NL");
    expect(number("Countries")).toBe("1");
    act(() => setRegionLocale(AMERICAN));
    type("Where you live, which isn't counted", "");
    expect(number("Flown")).toMatch(/miles$/);
  });
});

describe("changing", () => {
  it("edits a journey and takes it out", async () => {
    await show([past]);
    open("Lisbon");
    fireEvent.click(screen.getByRole("button", { name: "Edit Flight to Lisbon" }));
    type("Flight number (optional)", "XY 2");
    press("Save");
    expect(store.get().trips[0].journeys[0]).toMatchObject({ number: "XY 2", to: at("LIS") });
    fireEvent.click(screen.getByRole("button", { name: "Edit Flight to Lisbon" }));
    press("Take it out");
    expect(store.get().trips[0].journeys).toHaveLength(1);
  });

  it("adds a place, and deletes the trip only after a yes", async () => {
    await show([past]);
    open("Lisbon");
    press("Add a place to Lisbon");
    type("Where", "Porto");
    fireEvent.blur(screen.getByLabelText("Where"));
    press("Add");
    expect(screen.getByRole("heading", { name: "Lisbon and Porto" })).toBeTruthy();
    press("Edit the trip Lisbon and Porto");
    press("Take it out");
    expect(store.get().trips).toHaveLength(1);
    press("Delete");
    expect(store.get().trips).toHaveLength(0);
    expect(screen.getByText("No trips yet")).toBeTruthy();
  });
});

describe("what a trip cost", () => {
  const paid = trip({
    stays: [stay()],
    costs: [
      cost({ amount: 12950, what: "Example Inn" }),
      cost({ id: "c2", category: "food", amount: 4000, currency: "USD", what: "" }),
    ],
  });
  const costs = () => screen.getByRole("list", { name: "Costs of Lisbon" });

  it("is added as lines, and counted for the trip and the year, each currency by itself", async () => {
    await show([past]);
    open("Lisbon");
    press("Add a cost to Lisbon");
    press("Add");
    expect(screen.getByText("Type an amount, such as 129.50.")).toBeTruthy();
    type("Amount", "129.50");
    type("Paid in", "EUR");
    type("What it was (optional)", "Example Inn");
    press("Add");
    press("Add a cost to Lisbon");
    // The next one begins with the currency of the last.
    expect(screen.getByLabelText<HTMLSelectElement>("Paid in").value).toBe("EUR");
    type("Amount", "40");
    type("Paid in", "USD");
    type("For", "food");
    press("Add");
    expect(costs().textContent).toContain("Example Inn€129.50 · Accommodation");
    expect(costs().textContent).toContain("FoodUS$40.00");
    expect(screen.getAllByText("€129.50 and US$40.00")).toHaveLength(2);
    open("Costs");
    type("Year", "2026");
    const year = screen.getByRole("region", { name: "What the trips that began in 2026 cost" });
    expect(year.textContent).toContain("€129.50 and US$40.00");
    expect(year.textContent).toContain("Accommodation€129.50");
    press("Lisbon03-03-2026 to 10-03-2026, 7 nights €129.50 and US$40.00");
    expect(costs()).toBeTruthy();
    // The way back leads to where they came from.
    press("Back to the costs");
    expect(screen.getByRole("region", { name: "Trip by trip" })).toBeTruthy();
  });

  it("is in one currency once the person gave a rate, and not before", async () => {
    await show([paid]);
    open("Lisbon");
    press("Show in one currency");
    type("Show costs in", "EUR");
    type("1 USD in EUR (optional)", "much");
    press("Save");
    expect(screen.getByText("Type a rate, such as 0.86.")).toBeTruthy();
    type("1 USD in EUR (optional)", "0.5");
    press("Save");
    expect(screen.getAllByText("about €149.50")).toHaveLength(2);
    // What was paid stays as it was paid.
    expect(costs().textContent).toContain("US$40.00");
    press("Change the rates");
    type("Show costs in", "");
    press("Save");
    expect(store.get().rates).toBeNull();
  });

  it("can be changed and taken out", async () => {
    await show([paid]);
    open("Lisbon");
    press("Edit Example Inn");
    type("Amount", "130");
    press("Save");
    expect(store.get().trips[0].costs[0]).toMatchObject({ id: "c1", amount: 13000 });
    press("Edit Example Inn");
    press("Take it out");
    expect(store.get().trips[0].costs.map((c) => c.id)).toEqual(["c2"]);
  });

  it("is held against a budget, and what has no rate is said", async () => {
    await show([paid]);
    open("Lisbon");
    press("Set a budget");
    type("What the trip may cost", "100");
    type("Currency", "EUR");
    press("Save");
    expect(store.get().trips[0].budget).toEqual({ amount: 10000, currency: "EUR" });
    expect(screen.getByText("€29.50 over the budget of €100.00")).toBeTruthy();
    expect(screen.getByText("Not counted in it: US$40.00, which has no rate.")).toBeTruthy();
    press("Change the budget");
    type("What the trip may cost", "200");
    press("Save");
    expect(screen.getByText("€70.50 left of €200.00")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("65");
    press("Change the budget");
    press("Take it out");
    expect(store.get().trips[0].budget).toBeNull();
  });
});

describe("a trip's page", () => {
  it("has the days with what was written about them", async () => {
    await show([past]);
    open("Lisbon");
    press("Write about a day");
    // The first day that nothing is written about.
    expect(screen.getByLabelText<HTMLInputElement>("Day").value).toBe("03-03-2026");
    type("What you did", "Walked up to the castle.\nRain.");
    day("Day", "04-03-2026");
    press("Save");
    expect(store.get().trips[0].diary).toEqual([
      { day: "2026-03-04", text: "Walked up to the castle.\nRain." },
    ]);
    expect(screen.getByText("Day 2")).toBeTruthy();
    press("Edit what you wrote about 04-03-2026");
    expect(screen.getByLabelText<HTMLTextAreaElement>("What you did").value).toContain("castle");
    press("Take it out");
    expect(store.get().trips[0].diary).toEqual([]);
  });

  it("has a checklist while the trip is ahead, and none after it", async () => {
    await show([past, trip({ id: "t2", name: "Winter", from: "2027-01-03", to: "2027-01-10" })]);
    open("Winter");
    type("Something to do or to pack", "Plug adapter");
    press("Add");
    type("Something to do or to pack", "Book the tram");
    press("Add");
    fireEvent.click(screen.getByRole("checkbox", { name: "Plug adapter" }));
    expect(screen.getByText("1 of 2 done")).toBeTruthy();
    press("Remove Book the tram from the checklist");
    expect(store.get().trips[1].todos).toMatchObject([{ text: "Plug adapter", done: true }]);
    press("All trips");
    expect(screen.getByText("Checklist: 1 of 1 done")).toBeTruthy();
    open("Lisbon");
    expect(screen.queryByRole("region", { name: "Checklist" })).toBeNull();
  });
});

describe("a trip that is two", () => {
  const two = trip({
    ...{ name: "Spring", to: "2026-03-14" },
    stays: [
      stay({ to: "2026-03-10" }),
      stay({ id: "s2", town: "Paris", country: "FR", from: "2026-03-10", to: "2026-03-14" }),
    ],
  });

  it("is split on its page, and joined again from there", async () => {
    await show([two]);
    open("Spring");
    press("Split or join");
    press("Split before Paris");
    await act(() => store.idle());
    expect(store.get().trips.map(({ from, to }) => [from, to])).toEqual([
      ["2026-03-03", "2026-03-10"],
      ["2026-03-10", "2026-03-14"],
    ]);
    press("Split or join");
    expect(screen.getByText(/^A trip can be split when/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Join with Paris/ }));
    await act(() => store.idle());
    expect(store.get().trips).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Spring" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays two when they can't be one, and that is said", async () => {
    const budget = { amount: 100, currency: "EUR" };
    const later = { id: "t2", name: "Easter", from: "2026-04-01", to: "2026-04-04" };
    await show([
      { ...two, budget },
      trip({ id: "t3", name: "Summer", from: "2026-07-01", to: "2026-07-04" }),
      trip({ ...later, budget: { ...budget, currency: "USD" } }),
    ]);
    open("Easter");
    press("Split or join");
    // One that is months away is no part of it.
    expect(screen.getAllByRole("button", { name: /^Join with/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^Join with Spring/ }));
    await act(() => store.idle());
    expect(store.get().trips).toHaveLength(3);
    expect(store.get().notice).toMatch(/two currencies/);
    expect(screen.getByRole("heading", { name: "Easter" })).toBeTruthy();
  });
});

describe("the passport", () => {
  const japan = trip({
    ...{ id: "t2", from: "2025-10-02", to: "2025-10-09" },
    stays: [stay({ town: "Kyoto", country: "JP", from: "2025-10-02", to: "2025-10-09" })],
  });

  it("has a stamp for each country, which shows it on the map", async () => {
    await show([past, japan]);
    open("Passport");
    const stamps = within(screen.getByRole("list", { name: "Stamps" })).getAllByRole("button");
    expect(stamps.map((one) => one.textContent)).toEqual([
      "JapanKyoto02-10-2025",
      "PortugalLisbon03-03-2026",
    ]);
    const regions = screen.getByRole("list", { name: "Regions of Japan you've been to" });
    expect(regions.textContent).toBe("Kyoto");
    fireEvent.click(stamps[0]);
    expect(screen.getByRole("region", { name: "Japan" })).toBeTruthy();
  });

  it("counts towards the challenges, and has the groups nobody began on request", async () => {
    await show([past]);
    open("Passport");
    const goals = screen.getByRole("list", { name: "Challenges" });
    expect(goals.textContent).toContain("Countries1 of 5");
    expect(goals.textContent).toContain("The European Union1 of 27");
    expect(goals.textContent).not.toContain("Benelux");
    fireEvent.click(screen.getByRole("button", { name: /more to begin$/ }));
    expect(goals.textContent).toContain("Benelux0 of 3");
  });

  it("keeps the wishes, and ticks the ones that came true", async () => {
    await show([past, japan]);
    open("Passport");
    press("Add a wish");
    type("Where", "kyoto");
    fireEvent.click(screen.getByRole("option", { name: "Kyoto, Japan" }));
    press("Add");
    press("Add a wish");
    press("A whole country");
    press("Add");
    expect(screen.getByText("Choose the country.")).toBeTruthy();
    type("Country", "NZ");
    press("Add");
    const list = within(screen.getByRole("list", { name: "Wish list" }));
    expect(list.getAllByRole("listitem").map((one) => one.textContent)).toEqual([
      "New ZealandRemove",
      "Kyoto, Japan · You've been there.Remove",
    ]);
    fireEvent.click(list.getByRole("button", { name: "New Zealand" }));
    expect(screen.getByText("On your wish list.")).toBeTruthy();
    press("Passport");
    press("Remove New Zealand from the wish list");
    expect(store.get().wishes).toMatchObject([{ town: "Kyoto" }]);
  });
});

it("finds a past trip by its words and its kind", async () => {
  const towns = ["Lisbon", "Porto", "Oslo", "Athens", "Rome", "Vienna"];
  const many = towns.map((name, n) =>
    trip({ id: `t${n}`, name, kind: n < 2 ? "city" : "", note: n === 4 ? "With the school" : "" }),
  );
  await show(many);
  const shown = () => screen.queryAllByRole("article").map((one) => one.textContent);
  expect(shown()).toHaveLength(6);
  type("Search your trips", "school");
  expect(shown()).toEqual([expect.stringContaining("Rome")]);
  type("Search your trips", "nowhere");
  expect(screen.getByText("No trip like that.")).toBeTruthy();
  type("Search your trips", "");
  type("Kind of trip", "city");
  expect(shown()).toHaveLength(2);
});

it("shows the beginning of a long note until the rest is asked for", async () => {
  await show([trip({ stays: [stay()], note: "A long day. ".repeat(60) })]);
  open("Lisbon");
  const more = screen.getByRole("button", { name: "Show the whole note" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(more);
  expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
});

it("changes a trip's days into only their month", async () => {
  await show([past]);
  open("Lisbon");
  press("Edit the trip Lisbon");
  type("When", "month");
  // The month it was in is there already.
  press("Save");
  expect(store.get().trips[0]).toMatchObject({
    known: "month",
    from: "2026-03-01",
    to: "2026-03-31",
  });
});

it("saves all trips to a file where the person says", async () => {
  const pm = await show([past]);
  await act(async () => press("Save all trips to a file"));
  const [{ args }] = pm.of("ui.saveFile");
  expect(args).toMatchObject({ name: "Trips from Travel 2026-12-20" });
  expect((args as { json: string }).json).toContain('"reference": "ABC123"');
});

it("puts a document with a trip, opens it and takes it off again", async () => {
  const pm = await show([trip({ from: "2027-01-03", to: "2027-01-10", stays: [stay()] })]);
  open("Lisbon");
  await act(async () => {
    press("Add a document to Lisbon");
    await pm.quiet();
  });
  act(() => store.takePapers([{ key: "0f".repeat(16), title: "Boarding pass" }]));
  const list = within(screen.getByRole("list", { name: "Documents of Lisbon" }));
  await act(async () => {
    fireEvent.click(list.getByRole("button", { name: "Open Boarding pass" }));
    await pm.quiet();
  });
  expect(pm.of("ui.openPickedDocument").map((c) => c.args)).toEqual([{ key: "0f".repeat(16) }]);
  press("Remove Boarding pass from the trip");
  expect(screen.queryByRole("list", { name: "Documents of Lisbon" })).toBeNull();
});

describe("the share of the world and the picture of the year", () => {
  const { getContext, toDataURL } = HTMLCanvasElement.prototype;
  const drawn: string[] = [];

  beforeEach(() => {
    drawn.length = 0;
    vi.stubGlobal(
      "Path2D",
      class {
        moveTo() {}
        lineTo() {}
        closePath() {}
      },
    );
    const pen = new Proxy({} as Record<string, unknown>, {
      get: (on, name: string) => {
        if (name === "measureText") return (text: string) => ({ width: text.length * 10 });
        if (name === "fillText") return (text: string) => void drawn.push(text);
        return on[name] ?? (() => undefined);
      },
    });
    HTMLCanvasElement.prototype.getContext = (() => pen) as never;
    HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.assign(HTMLCanvasElement.prototype, { getContext, toDataURL });
  });

  it("says how much of the world it was, and the countries by continent", async () => {
    await show([past]);
    open("Map");
    expect(number("Of the world")).toBe("1%");
    expect(number("Europe, 1 of 44")).toBe("Portugal");
  });

  it("draws the chosen year and saves it where the person says", async () => {
    const pm = await show([past]);
    open("Map");
    type("Year", "2026");
    press("Make a picture");
    const picture = screen.getByRole("img", { name: /^Where I've been in 2026: / });
    expect(picture.getAttribute("aria-label")).toContain("Countries 1");
    expect(drawn).toEqual(
      expect.arrayContaining(["Where I've been in 2026", "Of the world", "1%", "Portugal"]),
    );
    await act(async () => press("Save the picture"));
    expect(pm.of("ui.savePicture").map((c) => c.args)).toEqual([
      { name: "Where I've been in 2026", png: "AAAA" },
    ]);
    expect(screen.getByRole("status").textContent).toBe("The picture is saved.");
  });

  it("says nothing was saved when the person closed the window, and why when it couldn't be", async () => {
    const pm = await show([past]);
    open("Map");
    press("Make a picture");
    expect(screen.getByRole("img", { name: /^Where I've been: / })).toBeTruthy();
    pm.answer("ui.savePicture", { saved: false });
    await act(async () => press("Save the picture"));
    expect(screen.queryByRole("status")).toBeNull();
    pm.answer("ui.savePicture", refuse("MOD-9001", "PM couldn't write the file there."));
    await act(async () => press("Save the picture"));
    expect(screen.getByText("PM couldn't write the file there.")).toBeTruthy();
  });
});
