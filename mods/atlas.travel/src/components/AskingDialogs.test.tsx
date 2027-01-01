// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A list and ideas, as a person goes through them. The model's answers are invented.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, stay, trip, type MemoryPm } from "../testing";
import { createTravelStore } from "../trips/store";
import type { TravelStore, Trip } from "../trips/types";
import { TravelView } from "./TravelView";

let pm: MemoryPm;
let store: TravelStore;

async function show(trips: readonly Trip[] = []) {
  pm = await memoryPm({ seed: trips.length > 0 ? { trips: { v: 1, items: trips } } : {} });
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
    await store.idle();
  });
}
beforeEach(() => show());
afterEach(() => {
  store.close();
  cleanup();
  connectPm(null);
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const ask = async (name: string) => {
  press(name);
  await act(async () => pm.quiet());
};
const answer = (given: object) =>
  pm.answer("ai.complete", { text: JSON.stringify(given), truncated: false });
const write = (text: string) =>
  fireEvent.change(screen.getByLabelText("Your list"), { target: { value: text } });
const openList = () => {
  press("Bring in trips");
  press("Bring in a list");
};

it("makes trips of a list, shows what is in none of them, and keeps the ones that are ticked", async () => {
  openList();
  expect(screen.getByRole("button", { name: "Read the list" })).toHaveProperty("disabled", true);
  write("Porto 2019\nBergen 2020\nbuy socks");
  answer({
    trips: [
      { lines: [1], name: "Porto", from: "2019" },
      { lines: [2], name: "Bergen", from: "2021" },
    ],
  });
  await ask("Read the list");
  expect(screen.getByText("“2021” isn't in its lines.")).toBeTruthy();
  const left = screen.getByRole("list", { name: "Lines in none of the trips" });
  expect(
    within(left)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["buy socks"]);

  answer({ trips: [{ lines: [3], name: "Socks" }] });
  await ask("Ask about these again");
  expect(screen.queryByRole("list", { name: "Lines in none of the trips" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^Bergen/ }));
  press("Keep them");
  expect(store.get().trips.map(({ name, note }) => [name, note])).toEqual([
    ["Porto", "Porto 2019"],
    ["Socks", "buy socks"],
  ]);
});

it("leaves the lines out of the note when that isn't wanted, and skips what is there", async () => {
  openList();
  write("Porto");
  answer({ trips: [{ lines: [1], name: "Porto" }] });
  await ask("Read the list");
  fireEvent.click(screen.getByRole("checkbox", { name: /^Put the lines/ }));
  press("Keep them");
  expect(store.get().trips.map(({ note }) => note)).toEqual([""]);
  openList();
  write("Porto");
  await ask("Read the list");
  expect(screen.getByText(/Travel has every trip in your list already/)).toBeTruthy();
});

it("says how to go on when this computer has no model, and then asks an online one", async () => {
  openList();
  write("Porto");
  pm.answer("ai.complete", refuse("MOD-5004", "No model on this computer can answer now."));
  await ask("Read the list");
  expect(screen.getByText("No model on this computer can answer now.")).toBeTruthy();
  expect(screen.getByText(/^Or tick that an online model/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /^An online model/ }));
  answer({ trips: [{ lines: [1], name: "Porto" }] });
  await ask("Read the list");
  expect(pm.of("ai.complete").map(({ args }) => "only" in (args as object))).toEqual([true, false]);
  expect(screen.getByRole("checkbox", { name: /^Porto/ })).toBeTruthy();
});

it("takes the text of files, and says so when it can't", async () => {
  openList();
  const choose = async (name: string, text: string) => {
    const files = [new File([text], name)];
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Files with your list"), { target: { files } });
      await pm.quiet();
    });
  };
  await choose("a.txt", "Porto");
  await choose("b.md", "# Bergen");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Your list").value).toBe("Porto\n\n# Bergen");
  await choose("c.xlsx", "PK");
  expect(screen.getByText(/Save the table as .csv/)).toBeTruthy();
});

it("can be stopped while the model is reading", async () => {
  openList();
  write("Porto");
  pm.answer("ai.complete", () => new Promise(() => {}));
  await ask("Read the list");
  expect(screen.getByText(/The model is reading/)).toBeTruthy();
  await ask("Stop");
  expect(screen.getByText("You stopped before this was read.")).toBeTruthy();
});

const inTown = (id: string, town: string, from: string, to: string) =>
  trip({ id, from, to, stays: [stay({ town, from, to })] });

it("has ideas that change only what is ticked", async () => {
  cleanup();
  store.close();
  await show([
    trip({
      ...{ id: "a", from: "2026-03-01", to: "2026-03-20" },
      stays: [
        stay({ id: "s1", from: "2026-03-01", to: "2026-03-08" }),
        stay({ id: "s2", town: "Oslo", country: "NO", from: "2026-03-08", to: "2026-03-20" }),
      ],
    }),
    inTown("b", "Porto", "2026-05-01", "2026-05-03"),
    inTown("c", "Braga", "2026-05-04", "2026-05-09"),
    inTown("d", "Bergen", "2026-08-04", "2026-08-09"),
    inTown("e", "Malmö", "2026-10-04", "2026-10-09"),
  ]);
  answer({
    names: [
      { trip: 4, name: "Summer in Bergen" },
      { trip: 5, name: "Not this one" },
    ],
    splits: [{ trip: 1, before: 2, why: "Another country." }],
    joins: [{ trip: 2, with: 3, why: "A day apart." }],
  });
  press("Ask for ideas");
  await ask("Ask the model");
  const button = screen.getByRole("button", { name: "Do what is ticked" });
  expect(button).toHaveProperty("disabled", true);
  for (const name of [/before Oslo/, /^Join Porto with Braga/, /Summer in Bergen/]) {
    fireEvent.click(screen.getByRole("checkbox", { name }));
  }
  fireEvent.click(button);
  const all = [...store.get().trips].sort((x, y) => (x.from < y.from ? -1 : 1));
  expect(all.map(({ name, from, to }) => [name, from, to])).toEqual([
    ["", "2026-03-01", "2026-03-08"],
    ["", "2026-03-08", "2026-03-20"],
    ["", "2026-05-01", "2026-05-09"],
    ["Summer in Bergen", "2026-08-04", "2026-08-09"],
    ["", "2026-10-04", "2026-10-09"],
  ]);
});

it("takes the list from a document that is in PM, with its tables as rows", async () => {
  openList();
  write("Oslo 2018");
  pm.answer("ui.pickDocumentText", { shown: true });
  await ask("From a document…");
  const hand = (payload: object) => act(() => store.takeList(payload));
  const text =
    "# Trips\n\n| Place | When |\n| --- | --- |\n| [Porto](./doc-1.md) | May 2019 |\n| Berg";
  hand({ key: "k", title: "Trips", text, cut: true });
  expect(screen.getByLabelText("Your list")).toHaveProperty(
    "value",
    "Oslo 2018\n\n# Trips\n\nPlace | When\nPorto | May 2019",
  );
  expect(screen.getByText(/longer than PM hands over at once/)).toBeTruthy();

  // Nobody asked for this one.
  hand({ key: "k", title: "Other", text: "Other", cut: false });
  expect(screen.getByLabelText("Your list")).not.toHaveProperty(
    "value",
    expect.stringContaining("Other"),
  );

  pm.answer("ui.pickDocumentText", refuse("MOD-5001", "PM can't show its list now."));
  await ask("From a document…");
  expect(screen.getByText("PM can't show its list now.")).toBeTruthy();
});
