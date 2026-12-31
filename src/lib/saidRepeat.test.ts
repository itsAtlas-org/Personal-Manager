// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import de from "../locales/de/app.json";
import hi from "../locales/hi/app.json";
import zh from "../locales/zh-Hans/app.json";
import kitDe from "../kit/locales/de.json";
import { setWords } from "../kit/lib/plainWords";
import { setRegionLocale } from "../kit/lib/region";
import spec from "../../src-tauri/src/calendar_recur/spec.rs?raw";
import { saidRepeat } from "./saidRepeat";

/** What the Rust tests say `describe` and `day_phrase` write, so that a new way of wording fails here. */
const rust = spec.split("mod tests")[1] ?? "";
const written = [
  ...new Set(
    [
      ...rust.matchAll(
        /"((?:Daily|Weekly|Monthly|Annually|Every|every|on (?:the|day)) ?[^"\\]*)"/g,
      ),
    ].map((m) => m[1] ?? ""),
  ),
].filter((text) => !/[{}]/.test(text));

afterEach(() => setWords("en", {}));

describe("saidRepeat", () => {
  it("reads everything Rust is tested to write", () => {
    setRegionLocale("en-GB");
    setWords("de", { ...kitDe, ...de });
    expect(written.length).toBeGreaterThan(20);
    expect(written.filter((text) => saidRepeat(text) === undefined)).toEqual([]);
  });

  it.each([
    ["Weekly on Monday and Wednesday", "Jede Woche am Montag und Mittwoch"],
    ["every Sunday", "jede Woche am Sonntag"],
    ["Every 2 weeks on Monday, until 31-12-2091", "Alle 2 Wochen am Montag, bis 31-12-2091"],
    ["Monthly on the last Friday, 10 times", "Jeden Monat am letzten Freitag, 10-mal"],
    ["on day 15 of each month", "jeden Monat am 15."],
    ["every 13 October", "jedes Jahr am 13. Oktober"],
    ["Annually on the second Tuesday of October", "Jedes Jahr am zweiten Dienstag im Oktober"],
    [
      "on the second Tuesday of October every 3 years",
      "alle 3 Jahre am zweiten Dienstag im Oktober",
    ],
  ])("says %s in German", (english, german) => {
    setRegionLocale("en-GB");
    setWords("de", de);
    expect(saidRepeat(english)).toBe(german);
  });

  it("says it in Hindi and Chinese", () => {
    setRegionLocale("en-GB");
    setWords("hi", hi);
    expect(saidRepeat("Weekly on Monday")).toBe("हर हफ़्ते सोमवार को");
    setWords("zh-Hans", zh);
    expect(saidRepeat("Monthly on the second Tuesday")).toBe("每月第二个星期二");
    expect(saidRepeat("Weekly on Monday and Wednesday, 10 times")).toBe(
      "每周的星期一和星期三，共 10 次",
    );
  });

  it("leaves any other text alone", () => {
    setWords("de", de);
    expect(saidRepeat("every man for himself")).toBeUndefined();
    expect(saidRepeat("Weekly notes")).toBeUndefined();
  });
});
