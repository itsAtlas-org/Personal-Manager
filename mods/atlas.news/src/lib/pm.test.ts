// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's calls to PM, over the real bridge to a fake PM: that each sends what PM's handlers accept,
// reads what PM answers defensively, and that what PM refuses comes out as PM's own sentence. Storage is
// held to PM's own revision rule, because what a person saved must never be overwritten blind.

import { afterEach, describe, expect, it } from "vitest";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import {
  CODE,
  SAID_NO,
  PmAnswerError,
  PmError,
  complete,
  keptCompletion,
  connectPm,
  fetchText,
  getStored,
  openUrl,
  setStored,
} from "./pm";
import { memoryPm, refuse } from "../testing";

afterEach(() => connectPm(null));

const failure = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

it("each code the page acts on is the Rust code of the same name", () => {
  for (const [name, code] of Object.entries(CODE)) {
    const rust = name.charAt(0).toUpperCase() + name.slice(1);
    expect(new RegExp(`Self::${rust} => "(MOD-\\d{4})"`).exec(errorRs)?.[1]).toBe(code);
  }
});

it("knows a person's no by the sentence PM gives it", () => {
  expect(errorRs).toContain(`Self::new(Code::Declined, "${SAID_NO}")`);
  // PM's page translates it before the mod hears it, and the mod compares it with its own translation.
  const pms = import.meta.glob<Record<string, string>>("../../../../src/locales/*/errors.json", {
    import: "default",
    eager: true,
  });
  const own = import.meta.glob<Record<string, string>>("../locales/*.json", {
    import: "default",
    eager: true,
  });
  expect(Object.keys(own)).toHaveLength(Object.keys(pms).length);
  for (const [file, words] of Object.entries(own)) {
    const language = /([^/]+)\.json$/.exec(file)?.[1];
    expect(words[SAID_NO]).toBe(pms[`../../../../src/locales/${language}/errors.json`][SAID_NO]);
  }
});

describe("storage", () => {
  it("reads nothing stored as null, and writes over the revision it read", async () => {
    const pm = await memoryPm({ seed: { saved: { v: 1 } } });
    expect(await getStored("saved")).toEqual({ v: 1 });
    expect(await getStored("settings")).toBeNull();
    await setStored("saved", { v: 2 });
    await setStored("saved", { v: 3 });
    await setStored("settings", { v: 4 });
    expect(pm.of("storage.set").map((c) => c.args)).toEqual([
      { key: "saved", value: { v: 2 }, expectedRevision: 1 },
      { key: "saved", value: { v: 3 }, expectedRevision: 2 },
      { key: "settings", value: { v: 4 }, expectedRevision: 0 },
    ]);
  });

  it("never writes a key it hasn't read", async () => {
    const pm = await memoryPm();
    expect(await failure(setStored("saved", {}))).toBeInstanceOf(PmError);
    expect(pm.calls).toEqual([]);
  });

  it("a stale write is refused with its code, and what PM holds is not touched", async () => {
    const pm = await memoryPm({ seed: { saved: { mine: false } } });
    await getStored("saved");
    pm.storage.set("saved", { value: { theirs: true }, revision: 2 });
    const error = await failure(setStored("saved", { mine: true }));
    expect((error as PmError).code).toBe(CODE.staleRevision);
    expect(pm.storage.get("saved")).toEqual({ value: { theirs: true }, revision: 2 });
  });

  it("refuses an answer that isn't the documented shape", async () => {
    const pm = await memoryPm({ answers: { "storage.get": { value: 1 } } });
    expect(await failure(getStored("saved"))).toBeInstanceOf(PmAnswerError);
    pm.answer("storage.get", { revision: 1 });
    expect(await failure(getStored("saved"))).toBeInstanceOf(PmAnswerError);
  });
});

describe("a refusal", () => {
  it("is PM's own sentence, with its code", async () => {
    await memoryPm({ answers: { "shell.openLink": refuse("MOD-1003", "Not that address.") } });
    const error = await failure(openUrl("http://example.org"));
    expect(error).toBeInstanceOf(PmError);
    expect(error).toMatchObject({ message: "Not that address.", code: "MOD-1003" });
  });

  it("is a PmError without a code when PM is gone or was never there", async () => {
    const pm = await memoryPm();
    pm.emit("session.closed", { reason: "locked" });
    await pm.settle();
    expect(await failure(getStored("saved"))).toMatchObject({ name: "PmError", code: null });
    connectPm(null);
    expect(await failure(getStored("saved"))).toMatchObject({ name: "PmError", code: null });
  });
});

describe("fetchText", () => {
  const url = "https://www.gov.uk/feed";

  it("sends the address and headers, and gives back the status, headers and text", async () => {
    const pm = await memoryPm({
      answers: { "net.fetch": { status: 404, headers: { ETag: '"a"', odd: 3 }, bodyText: "gone" } },
    });
    expect(await fetchText(url, { accept: "text/xml" })).toEqual({
      status: 404,
      headers: { etag: '"a"' },
      text: "gone",
    });
    expect(pm.calls).toEqual([
      { method: "net.fetch", args: { url, headers: { accept: "text/xml" } } },
    ]);
  });

  it("reads a base64 body as UTF-8, and doesn't fail on bytes that aren't", async () => {
    const base64 = (...bytes: number[]) => btoa(String.fromCharCode(...bytes));
    const pm = await memoryPm({
      answers: {
        "net.fetch": {
          status: 200,
          headers: {},
          // "a é न"
          bodyBase64: base64(0x61, 0x20, 0xc3, 0xa9, 0x20, 0xe0, 0xa4, 0xa8),
        },
      },
    });
    expect((await fetchText(url, {})).text).toBe("a é न");
    pm.answer("net.fetch", { status: 200, headers: {}, bodyBase64: base64(0x61, 0xe9, 0x62) });
    expect((await fetchText(url, {})).text).toBe("a\ufffdb");
  });

  it.each([
    ["no body", { status: 200, headers: {} }],
    ["no status", { headers: {}, bodyText: "x" }],
    ["no headers", { status: 200, bodyText: "x" }],
    ["a body that isn't base64", { status: 200, headers: {}, bodyBase64: "%%%" }],
    ["nothing at all", null],
  ])("refuses an answer with %s", async (_name, answer) => {
    await memoryPm({ answers: { "net.fetch": answer } });
    expect(await failure(fetchText(url, {}))).toBeInstanceOf(PmAnswerError);
  });
});

describe("complete", () => {
  const messages = [{ role: "user" as const, content: "Say something." }];

  it("sends the messages and the limit, and reads the answer", async () => {
    const pm = await memoryPm({
      answers: { "ai.complete": { text: "Something.", truncated: true, model: "a/model" } },
    });
    expect(await complete(messages, 50)).toEqual({
      text: "Something.",
      truncated: true,
      model: "a/model",
    });
    expect(pm.calls).toEqual([{ method: "ai.complete", args: { messages, maxTokens: 50 } }]);
    // PM leaves the model out when it can't vouch for the name.
    pm.answer("ai.complete", { text: "Something." });
    expect(await complete(messages, 50)).toEqual({
      text: "Something.",
      truncated: false,
      model: "",
    });
  });

  it("refuses an answer without text", async () => {
    await memoryPm({ answers: { "ai.complete": { truncated: false }, "ai.kept": {} } });
    expect(await failure(complete(messages, 50))).toBeInstanceOf(PmAnswerError);
    expect(await failure(keptCompletion("day.1"))).toBeInstanceOf(PmAnswerError);
  });

  it("names an answer PM is to keep, and gets it by that name", async () => {
    const text = { text: "Something.", truncated: false, model: "a/model" };
    const pm = await memoryPm({ answers: { "ai.complete": text, "ai.kept": { running: true } } });
    await complete(messages, 50, "day.1");
    expect(await keptCompletion("day.1")).toBe("running");
    expect(pm.calls.map((c) => c.args)).toEqual([
      { messages, maxTokens: 50, keep: "day.1" },
      { keep: "day.1" },
    ]);
    pm.answer("ai.kept", text);
    expect(await keptCompletion("day.1")).toEqual(text);
    pm.answer("ai.kept", null);
    expect(await keptCompletion("day.1")).toBeNull();
  });
});
