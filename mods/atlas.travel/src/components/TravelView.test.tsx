// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page as a person goes through it.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AMERICAN, BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { connectPm } from "../lib/pm";
import { at, flight, memoryPm, refuse, stay, trip } from "../testing";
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
    expect(screen.getByText("in 14 days")).toBeTruthy();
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
    press("Add a flight or journey");
    type("From", "LHR");
    fireEvent.blur(screen.getByLabelText("From"));
    type("To", "new york");
    fireEvent.keyDown(screen.getByLabelText("To"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByLabelText("To"), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByLabelText("To"), { key: "Enter" });
    day("Day", "05-01-2027");
    type("Leaves at (optional)", "25:00");
    press("Add");
    expect(screen.getByText("Type a time, such as 09:40.")).toBeTruthy();
    type("Leaves at (optional)", "9:40");
    press("Add");
    const [added] = store.get().trips;
    expect(added.journeys[0]).toMatchObject({ time: "09:40", from: at("LHR") });
    expect(added.journeys[0].to).toMatchObject({ town: "New York", country: "US" });
    expect(screen.getByText("Flight to New York")).toBeTruthy();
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

describe("where you've been", () => {
  it("counts the newest year, with the past trip under it", async () => {
    await show([past]);
    expect(screen.getByText("Nothing planned at the moment.")).toBeTruthy();
    expect(number("Countries")).toBe("1");
    expect(number("Nights away")).toBe("7");
    expect(number("Flights")).toBe("2");
    expect(number("Flown")).toMatch(/^3,1\d\d km$/);
    expect(document.querySelectorAll("[data-seen]")).toHaveLength(1);
    const list = screen.getByRole("list", { name: "Past trips" });
    expect(within(list).getByText("ABC123")).toBeTruthy();
  });

  it("says how long that was in the air, with which airlines and from which airports", async () => {
    const codes = ["LHR", "LIS", "OPO", "JFK", "HND", "SIN", "ATH"];
    const journeys = codes
      .slice(1)
      .map((code, i) =>
        flight({ id: `f${i}`, number: i === 0 ? "" : `BA${i}`, from: at("LHR"), to: at(code) }),
      );
    await show([trip({ journeys })]);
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
    expect(number("In the air")).toBe("0 hours");
    expect(screen.queryByText(/airport|airline/i)).toBeNull();
  });

  it("goes to another year, or to all of them", async () => {
    const older = trip({
      id: "t2",
      from: "2024-05-01",
      to: "2024-05-04",
      stays: [stay({ town: "Singapore", country: "SG", from: "2024-05-01", to: "2024-05-04" })],
    });
    await show([past, older]);
    type("Year", "2024");
    expect(number("Nights away")).toBe("3");
    // Too small for a shape of its own, so it is a dot.
    expect(document.querySelector("circle[data-seen='SG']")).toBeTruthy();
    type("Year", "all");
    expect(number("Countries")).toBe("2");
  });

  it("counts the home country when it isn't home, and flies in miles in America", async () => {
    await show([trip({ stays: [stay({ town: "York", country: "GB" })], journeys: [flight()] })]);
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

it("puts a document with a trip, opens it and takes it off again", async () => {
  const pm = await show([trip({ from: "2027-01-03", to: "2027-01-10", stays: [stay()] })]);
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
    vi.stubGlobal("Path2D", class {});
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
    expect(number("Of the world")).toBe("1%");
    expect(number("Europe, 1 of 44")).toBe("Portugal");
  });

  it("draws the chosen year and saves it where the person says", async () => {
    const pm = await show([past]);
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
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "all" } });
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
