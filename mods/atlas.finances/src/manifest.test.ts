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
import { memoryPm, sub, type MemoryPm } from "./testing";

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

/** Every call of a run through the page: it opens on a subscription whose event was deleted in Google
 *  Calendar. That is put back, the amounts are left out there, the subscription is stopped, and an event is
 *  brought in from a calendar, and a bank statement is added. */
let run: MemoryPm;

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  run = await memoryPm({
    seed: { subscriptions: { v: 1, items: [sub()] } },
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "ui.pickCalendarEvents": { opened: true },
      "ui.openCalendarSync": { opened: true },
      "calendar.sync.keep": { kept: true },
      "calendar.sync.get": {
        on: true,
        problem: false,
        changes: [{ key: "a1", gone: true, title: null, start: null, repeat: null, lines: null }],
      },
    },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => run.host });
    await run.quiet();
  });
  for (const name of ["Google Calendar", "Put Example Music back"]) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
      await run.quiet();
    });
  }
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: "Leave the amounts out there" }));
    await run.quiet();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Mark Example Music as stopped" }));
    await run.quiet();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Bring in from a calendar" }));
    run.emit("calendar.picked", {
      events: [{ uid: null, title: "Example Film", next: "2027-05-09", repeat: null }],
    });
    await run.quiet();
  });
  await act(async () => {
    const file = new File(["Date,What,Amount\n28/11/2026,Example Shop,-3.00\n"], "november.csv");
    fireEvent.change(screen.getByLabelText("A bank statement file"), { target: { files: [file] } });
    await new Promise((done) => setTimeout(done, 20));
  });
  fireEvent.change(screen.getByLabelText("Name of the account"), { target: { value: "Main" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add 1 payment" }));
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

  it("the calls the source names are the calls a run makes, and these nine", () => {
    expect(namedCalls).toEqual([
      "calendar.overlay.set",
      "calendar.sync.get",
      "calendar.sync.keep",
      "calendar.sync.set",
      "storage.get",
      "storage.set",
      "theme.get",
      "ui.openCalendarSync",
      "ui.pickCalendarEvents",
    ]);
    expect(run.methods().sort()).toEqual(namedCalls);
  });

  it("the events the source names are what was picked, a change in Google Calendar, PM's word before it takes the page down, and a new theme", () => {
    expect(namedEvents).toEqual([
      "calendar.picked",
      "calendar.syncChanged",
      "lifecycle.suspend",
      "theme.changed",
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
    { key: "subscriptions", class: "content" },
    { key: "waiting", class: "content" },
    { key: "settings", class: "content" },
    { key: "private-payments", class: "content" },
    { key: "private-statements", class: "content" },
  ]);
  expect(given("storage.get", "key")).toEqual(keys.map((k) => k.key).sort());
  expect(given("storage.set", "key")).toEqual(keys.map((k) => k.key).sort());
});

it("there is a help entry for every part of the page that points at one, and no other", () => {
  const anchors = Array.from(CODE.matchAll(/(?:data-help|help)="([^"]*)"/g)).map((m) => m[1]);
  expect(manifest.contributions.help.map((h) => h.id).sort()).toEqual([...new Set(anchors)].sort());
});
