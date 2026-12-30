// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's calls to PM, over the real bridge to a fake PM: what is sent, that an answer of another
// shape is refused, and that what PM refuses comes out as PM's own sentence.

import { afterEach, describe, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import { memoryPm, refuse } from "../testing";
import {
  connectPm,
  getStored,
  PmAnswerError,
  PmError,
  setCalendar,
  setStored,
  STALE_REVISION,
} from "./pm";

afterEach(() => connectPm(null));

const failure = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

it("knows a stale write by the Rust code of that name", () => {
  expect(/Self::StaleRevision => "(MOD-\d{4})"/.exec(errorRs)?.[1]).toBe(STALE_REVISION);
});

describe("storage", () => {
  it("writes over the revision it read, and never a key it hasn't read", async () => {
    const pm = await memoryPm({ seed: { subscriptions: { v: 1 } } });
    expect(await failure(setStored("subscriptions", {}))).toBeInstanceOf(PmError);
    expect(await getStored("subscriptions")).toEqual({ v: 1 });
    await setStored("subscriptions", { v: 2 });
    await setStored("subscriptions", { v: 3 });
    expect(pm.of("storage.set").map((c) => c.args)).toEqual([
      { key: "subscriptions", value: { v: 2 }, expectedRevision: 1 },
      { key: "subscriptions", value: { v: 3 }, expectedRevision: 2 },
    ]);
  });

  it("refuses an answer that isn't the documented shape", async () => {
    const pm = await memoryPm({ answers: { "storage.get": { value: 1 } } });
    expect(await failure(getStored("subscriptions"))).toBeInstanceOf(PmAnswerError);
    pm.answer("storage.get", { revision: 1 });
    expect(await failure(getStored("subscriptions"))).toBeInstanceOf(PmAnswerError);
  });
});

it("the Calendar gets the entries as they are, and a refusal is PM's own sentence", async () => {
  const pm = await memoryPm();
  const entries = [{ id: "a", date: "2026-12-01", label: "A" }];
  await setCalendar(entries);
  expect(pm.of("calendar.overlay.set")[0].args).toEqual({ entries });
  pm.answer("calendar.overlay.set", refuse("MOD-1003", "Not that label."));
  const error = await failure(setCalendar(entries));
  expect([(error as PmError).message, (error as PmError).code]).toEqual([
    "Not that label.",
    "MOD-1003",
  ]);
  pm.answer("calendar.overlay.set", {});
  expect(await failure(setCalendar(entries))).toBeInstanceOf(PmAnswerError);
});

it("without PM, every call says so", async () => {
  expect(((await failure(getStored("subscriptions"))) as Error).message).toBe(
    "Finances isn't connected to PM.",
  );
});
