// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Health tab works out of the engine's answer, and that the laptop works out the same.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isoDay } from "../ui/days.js";
import {
  FIGURES,
  bedIn,
  changesOf,
  clock,
  mean,
  napsOn,
  nightsOf,
  placesOf,
  rowsOf,
  scaleOf,
  seriesOf,
  time,
  valueIn,
} from "../ui/figures.js";
import { colour } from "../ui/charts.js";

const TODAY = 20_000;
const today = isoDay(TODAY);
const night = (n, from, hours, more) => ({
  kind: "sleep",
  day: isoDay(n),
  start: (n * 24 + from) * 3600,
  end: (n * 24 + from + hours) * 3600,
  offset: 0,
  nap: false,
  ...more,
});
const walks = (from, to, steps) =>
  Array.from({ length: to - from }, (_, i) => ({
    day: isoDay(from + i),
    figures: { steps: steps + (i % 2 ? 200 : -200) },
  }));

test("a night that was broken off is one night, and a nap is none", () => {
  const health = {
    days: [],
    sessions: [
      night(TODAY, 3, 3, { asleep: 170, deep: 50, light: 100, rem: 20, awake: 10 }),
      night(TODAY, -1.5, 3.5, { asleep: 200, deep: 60, light: 100, rem: 40, awake: 10 }),
      night(TODAY, 13, 1, { nap: true }),
    ],
  };
  const one = nightsOf(health).get(today);
  assert.deepEqual(one, {
    asleep: 370,
    awake: 20,
    stages: { deep: 110, light: 200, rem: 60 },
    from: -90,
    to: 360,
  });
  assert.equal(`${clock(one.from)} ${clock(one.to)}`, "22:30 06:00");
  assert.equal(napsOn(health, today), 60);
});

test("a night is read on the clock the person had then", () => {
  const health = { days: [], sessions: [{ ...night(TODAY, -4, 8), offset: 330 }] };
  const { from, to } = nightsOf(health).get(today);
  assert.equal(`${clock(from)} ${clock(to)}`, "01:30 09:30");
});

test("a running day is not compared with whole ones", () => {
  const health = {
    days: [...walks(TODAY - 40, TODAY, 8000), ...walks(TODAY, TODAY + 1, 300)],
    sessions: [],
  };
  assert.deepEqual(rowsOf(health, today, today), []);
  const [row] = rowsOf(health, isoDay(TODAY - 1), today);
  assert.equal(row.place, "inside");
  assert.equal(Math.round(row.usual.average), 8000);
  const place = placesOf("days", TODAY);
  assert.equal(valueIn(health, "steps", place.at(-1), today), 100, "but it is shown");
  assert.equal(mean(seriesOf(health, "steps", today).map((x) => x.value)), 8000);
});

test("weight stands until it is measured again, for thirty days", () => {
  const at = (n) => ({
    days: [{ day: isoDay(n), figures: { weight: 70, blood_oxygen: 97 } }],
    sessions: [],
  });
  const [row, more] = rowsOf(at(TODAY - 12), today, today);
  assert.deepEqual([row.key, row.measured, more], ["weight", isoDay(TODAY - 12), undefined]);
  assert.deepEqual(rowsOf(at(TODAY - 31), today, today), []);
});

test("what changed is said only when there is enough to say it", () => {
  const more = [...walks(TODAY - 112, TODAY - 28, 6000), ...walks(TODAY - 28, TODAY, 9000)];
  const last = isoDay(TODAY - 1);
  const [one] = changesOf({ days: more, sessions: [] }, last, today);
  assert.deepEqual([one.key, one.lately, one.earlier], ["steps", 9000, 6000]);
  assert.deepEqual(
    changesOf({ days: walks(TODAY - 112, TODAY, 6000), sessions: [] }, last, today),
    [],
  );
  assert.equal(
    changesOf({ days: walks(TODAY - 20, TODAY, 6000), sessions: [] }, last, today),
    null,
  );
});

test("the places of a chart lie side by side and end with the day", () => {
  for (const [span, many] of [
    ["days", 14],
    ["weeks", 13],
    ["months", 12],
  ]) {
    const all = placesOf(span, TODAY);
    assert.equal(all.length, many);
    all.slice(1).forEach((x, i) => assert.equal(x.from, all[i].to));
    assert.ok(all.at(-1).from <= TODAY && all.at(-1).to > TODAY, span);
  }
  const nights = nightsOf({ sessions: [night(TODAY, -1, 7), night(TODAY - 1, -2, 7)] });
  const bed = bedIn(nights, { from: TODAY - 5, to: TODAY + 1 });
  assert.equal(`${clock(bed.from)} ${clock(bed.to)}`, "22:30 05:30");
  assert.deepEqual(scaleOf([7600, 9300], true), [0, 2500, 5000, 7500, 10000]);
  assert.equal(time(432), "7 h 12 min");
});

// The laptop's page draws the same things in the same colours, under the same names.
test("names and colours are the laptop's", () => {
  const read = (x) =>
    readFileSync(new URL(`../../mods/atlas.health/src/health/${x}`, import.meta.url), "utf8");
  const words = read("words.ts");
  for (const [key, { name }] of Object.entries(FIGURES))
    if (key !== "sleep") assert.ok(words.includes(`${key}: say("${name}")`), name);
  const [light, dark] = read("palette.ts").split("  dark: {");
  for (const k of ["sleep", "movement", "body", "deep", "light", "rem"]) {
    assert.ok(light.includes(`${k}: "${colour({ mode: "light" }, k)}"`), k);
    assert.ok(dark.includes(`${k}: "${colour({ mode: "dark" }, k)}"`), k);
  }
});
