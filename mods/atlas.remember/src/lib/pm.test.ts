// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's calls to PM, over the real bridge to a fake PM: what is sent, that an answer of another
// shape is refused, and that what PM refuses comes out as PM's own sentence.

import { afterEach, describe, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import { memoryPm, refuse } from "../testing";
import {
  askWhere,
  connectPm,
  getComing,
  getStored,
  listThings,
  PmAnswerError,
  PmError,
  setFocus,
  setStored,
  STALE_REVISION,
  NO_MODEL,
  TOO_FAST,
} from "./pm";

afterEach(() => connectPm(null));

const failure = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

it.each([
  ["StaleRevision", STALE_REVISION],
  ["RateLimited", TOO_FAST],
  ["NoModel", NO_MODEL],
])("knows %s by the Rust code of that name", (name, code) => {
  expect(new RegExp(`Self::${name} => "(MOD-\\d{4})"`).exec(errorRs)?.[1]).toBe(code);
});

describe("storage", () => {
  it("writes over the revision it read, and never a key it hasn't read", async () => {
    const pm = await memoryPm({ seed: { sets: { v: 1 } } });
    expect(await failure(setStored("sets", {}))).toBeInstanceOf(PmError);
    expect(await getStored("sets")).toEqual({ v: 1 });
    await setStored("sets", { v: 2 });
    await setStored("sets", { v: 3 });
    expect(pm.of("storage.set").map((c) => c.args)).toEqual([
      { key: "sets", value: { v: 2 }, expectedRevision: 1 },
      { key: "sets", value: { v: 3 }, expectedRevision: 2 },
    ]);
  });

  it("refuses an answer that isn't the documented shape", async () => {
    const pm = await memoryPm({ answers: { "storage.get": { value: 1 } } });
    expect(await failure(getStored("sets"))).toBeInstanceOf(PmAnswerError);
    pm.answer("storage.get", { revision: 1 });
    expect(await failure(getStored("sets"))).toBeInstanceOf(PmAnswerError);
  });
});

it("PM's own sentence is what a refusal says", async () => {
  const pm = await memoryPm({ answers: { "focus.panel.set": { count: 1 } } });
  await setFocus([{ id: "a", text: "A" }]);
  expect(pm.of("focus.panel.set")[0].args).toEqual({ items: [{ id: "a", text: "A" }] });
  pm.answer("focus.panel.set", refuse("MOD-1003", "Not that line."));
  const error = await failure(setFocus([]));
  expect([(error as PmError).message, (error as PmError).code]).toEqual([
    "Not that line.",
    "MOD-1003",
  ]);
  pm.answer("focus.panel.set", {});
  expect(await failure(setFocus([]))).toBeInstanceOf(PmAnswerError);
});

it("takes from PM's assistant only orders it can read", async () => {
  const orders = [
    { id: "a", next: "2027-03-09" },
    { id: "b", on: "2027-03-09", paused: true },
  ];
  const pm = await memoryPm({ answers: { "assistant.things.set": { orders } } });
  const things = [{ id: "a", title: "A", next: "2027-03-02" }];
  expect(await listThings(things)).toEqual(orders);
  expect(pm.of("assistant.things.set")[0].args).toEqual({ things });
  for (const bad of [{}, { orders: [{}] }, { orders: [{ id: "a", next: "soon" }] }]) {
    pm.answer("assistant.things.set", bad);
    expect(await failure(listThings([]))).toBeInstanceOf(PmAnswerError);
  }
});

it("knows the tab from the panel on Focus", async () => {
  const pm = await memoryPm({ answers: { "ui.where": { on: "tab", line: null } } });
  expect(await askWhere()).toBe(null);
  pm.answer("ui.where", { on: "focus", line: "a" });
  expect(await askWhere()).toEqual({ line: "a" });
  pm.answer("ui.where", { on: "focus", line: null });
  expect(await failure(askWhere())).toBeInstanceOf(PmAnswerError);
});

it("takes of the calendar what it needs, and refuses an event that is none", async () => {
  const event = { uid: null, title: "A", start: "2027-03-02", allDay: true, recurring: false };
  const pm = await memoryPm({
    answers: { "calendar.agenda": { events: [{ ...event, end: "x", location: "y" }] } },
  });
  expect(await getComing()).toEqual([event]);
  pm.answer("calendar.agenda", { events: [{ ...event, title: 3 }] });
  expect(await failure(getComing())).toBeInstanceOf(PmAnswerError);
});
