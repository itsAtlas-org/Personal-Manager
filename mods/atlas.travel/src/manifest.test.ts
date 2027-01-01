// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page and the manifest agree. The manifest is what the person is shown and what PM enforces: a call
// whose permission it lacks is refused at run time, in the person's vault, long after every test here
// went green, and a key it does not declare is `content` whatever the page meant. So this reads the
// committed manifest and the Rust dispatch table (as text) and holds the page to both.
//
// Two lists have to be the same one: the calls the source names, and the calls the real page makes when
// a person goes through it. A call added to the source with no way to reach it fails here.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import tableRs from "../../../src-tauri/src/mods/api/table.rs?raw";
import manifest from "../manifest.json";
import { boot } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { memoryPm, stay, trip, type MemoryPm } from "./testing";

// ---- what Rust says -------------------------------------------------------------------------------

/** The dispatch table's rows (the part of the file before its tests), name to permission, for calls and
 *  events apart; null is an event any session hears. */
const tableBody = tableRs.slice(0, tableRs.indexOf("#[cfg(test)]"));
const callRows = new Map<string, string>(
  Array.from(
    tableBody.matchAll(/\b(?:call|family_call|experimental_call)\(\s*"([\w.]+)",\s*"([\w.]+)"/g),
  ).map((m) => [m[1], m[2]]),
);
const eventRows = new Map<string, string | null>(
  Array.from(
    tableBody.matchAll(/\b(?:experimental_)?event\(\s*"([\w.]+)",\s*(?:Some\("([\w.]+)"\)|None)/g),
  ).map((m) => [m[1], m[2] ?? null]),
);

// ---- what the page's source names -----------------------------------------------------------------

const RAW = import.meta.glob("./**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Only tests import these. */
const STAND_INS = ["./testing.ts"];

/** The page's own sources without their comment lines: prose that names a call is not a use of it. */
const CODE = Object.entries(RAW)
  .filter(([path]) => !/\.test\.tsx?$/.test(path) && !STAND_INS.includes(path))
  .map(([, text]) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n"),
  )
  .join("\n");

const named = (names: Iterable<string>): string[] =>
  [...names].filter((name) => CODE.includes(`"${name}"`)).sort();
const namedCalls = named(callRows.keys());
const namedEvents = named(eventRows.keys());

// ---- what the page does ---------------------------------------------------------------------------

/** Every call of a run through the page: it opens on a trip, and the person says where they live, changes the
 *  trip, asks for PM's lists of tickets and of documents, opens one, asks a model for ideas, and saves
 *  the trips and the picture of the year. */
let run: MemoryPm;
const pass = { key: "0f".repeat(16), title: "Boarding pass" };

beforeAll(async () => {
  HTMLCanvasElement.prototype.getContext = () => null;
  HTMLCanvasElement.prototype.toDataURL = () => "data:image/png;base64,AAAA";
  document.body.innerHTML = '<div id="root"></div>';
  run = await memoryPm({
    seed: {
      trips: { v: 1, items: [trip({ stays: [stay()], papers: [pass] })] },
      "private-homes": {
        v: 1,
        homes: [{ town: "Leeds", country: "GB", from: "", to: "" }],
      },
      "private-seen": { v: 1, years: [2026] },
      "private-seen-2026": { v: 1, days: { "2026-01-04": [["Leeds", "GB", 1]] } },
    },
    answers: { "theme.get": { vars: {}, mode: "dark" } },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => run.host });
    await run.quiet();
  });
  const press = (name: string) => void fireEvent.click(screen.getByRole("button", { name }));
  act(() => press("Map"));
  await act(async () => {
    const home = screen.getByLabelText("Where you live, which isn't counted");
    fireEvent.change(home, { target: { value: "NL" } });
  });
  act(() => press("Passport"));
  act(() => press("Add a wish"));
  act(() => press("A whole country"));
  act(
    () =>
      void fireEvent.change(screen.getByLabelText("Country"), {
        target: { value: "NZ" },
      }),
  );
  await act(async () => press("Add"));
  act(() => press("Trips"));
  act(() => press("Lisbon"));
  act(() => press("Edit the trip Lisbon"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Bring in trips" }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Look there" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a document to Lisbon" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Boarding pass" }));
    fireEvent.click(screen.getByRole("button", { name: "Save all trips to a file" }));
  });
  act(() => press("Ask for ideas"));
  await act(async () => press("Ask the model"));
  act(() => press("Map"));
  await act(async () => press("Tell PM your places"));
  act(() => press("Make a picture"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save the picture" }));
    await run.quiet();
  });
  act(() => void window.dispatchEvent(new Event("pagehide")));
  connectPm(null);
});

/** One argument of every call of `method`, each value once. */
const given = (method: string, name: string): string[] =>
  [...new Set(run.of(method).map((c) => (c.args as Record<string, string>)[name]))].sort();

// ---- the tests ------------------------------------------------------------------------------------

describe("what the page does is covered by what the manifest asks for", () => {
  const declared = manifest.permissions.map((p) => p.id);

  it("the calls the source names are the calls a run makes, and these thirteen", () => {
    expect(namedCalls).toEqual([
      ...[
        "ai.complete",
        "calendar.overlay.set",
        "map.layer.set",
        "places.offer",
        "storage.get",
        "storage.set",
        "theme.get",
      ],
      ...["trips.set", "ui.openPickedDocument", "ui.pickBookings", "ui.pickDocuments"],
      ...["ui.saveFile", "ui.savePicture"],
    ]);
    expect(run.methods().sort()).toEqual(namedCalls);
  });

  it("the events the source names are what was ticked, PM's word before it goes, and a new theme", () => {
    expect(namedEvents).toEqual([
      ...["bookings.picked", "documents.picked", "lifecycle.suspend", "theme.changed"],
    ]);
    // PM waits for the last save only when the manifest says that the page answers.
    expect(manifest.answersSuspend).toBe(true);
  });

  it("every permission they need is declared, and none that nothing uses", () => {
    const needed = new Set<string | null>([
      "ui.tab", // the tab itself, not a call
      ...namedCalls.map((name) => callRows.get(name) ?? null),
      ...namedEvents.map((name) => eventRows.get(name) ?? null),
    ]);
    needed.delete(null);
    expect([...declared].sort()).toEqual([...needed].sort());
  });

  it("adds a tab, dates on the Calendar and help to PM, and nothing else", () => {
    expect(Object.keys(manifest.contributions).sort()).toEqual([
      "calendar.overlay",
      "help",
      "nav.tab",
    ]);
  });
});

it("the storage keys are the ones the page reads and writes, and are kept", () => {
  const keys = manifest.data.keys;
  expect(keys).toEqual([
    { key: "trips", class: "content" },
    { key: "settings", class: "content" },
    { key: "wishes", class: "content" },
    // Many trips go on in `trips-2` and so on, which PM keeps and backs up in the same way.
    // Which years of days there are. Each year has a key of its own after it, `private-seen-2026`, which no
    // manifest can list; PM keeps and backs up a key it isn't told about.
    // A trip's own picture has one too, `private-cover-` and the picture's id.
    { key: "private-seen", class: "content" },
    { key: "private-homes", class: "content" },
  ]);
  expect(given("storage.get", "key")).toEqual(
    [...keys.map((k) => k.key), "trips-2", "private-seen-2026"].sort(),
  );
  expect(given("storage.set", "key")).toEqual(["settings", "trips", "wishes"]);
});

it("there is a help entry for every part of the page that points at one, and no other", () => {
  const anchors = Array.from(CODE.matchAll(/(?:data-help|help)="([^"]*)"/g)).map((m) => m[1]);
  expect(manifest.contributions.help.map((h) => h.id).sort()).toEqual([...new Set(anchors)].sort());
});
