// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Health tab works out of the engine's answer: a day's figures, its night, and averages. What is usual
// for the person, and what changed, comes from the laptop's own file, so that both say the same. Nothing here
// says what is good or bad.
import { usualOn, placeOf, changeOf, dayToShow } from "../../mods/atlas.health/src/health/usual.ts";
import { DAYN, firstOf, fromIso, isoDay, label, mondayOf, month, short } from "./days.js";

export { dayToShow };

const num = (x, digits = 0) => x.toLocaleString("en-GB", { maximumFractionDigits: digits });
/** "7 h 12 min", "45 min". */
export const time = (minutes) => {
  const m = Math.round(minutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};
/** A time of day from its minutes after midnight, or before for less than 0. */
export const clock = (minutes) => {
  const m = (((Math.round(minutes) % 1440) + 1440) % 1440) | 0;
  return `${`${Math.floor(m / 60)}`.padStart(2, "0")}:${`${m % 60}`.padStart(2, "0")}`;
};

/** Every figure: its name, its area, how it reads, and the last digit that is shown of it (1 if not said). */
export const FIGURES = {
  sleep: { name: "Time asleep", area: "sleep", text: time },
  steps: { name: "Steps", area: "movement", text: (x) => num(x) },
  active_minutes: { name: "Active time", area: "movement", text: time },
  distance: {
    name: "Distance",
    area: "movement",
    text: (x) => `${num(x / 1000, 1)} km`,
    step: 100,
    per: 1000,
  },
  energy: { name: "Energy", area: "movement", text: (x) => `${num(x)} kcal` },
  resting_heart_rate: { name: "Resting heart rate", area: "body", text: (x) => `${num(x)} bpm` },
  heart_rate_variability: {
    name: "Heart rate variability",
    area: "body",
    text: (x) => `${num(x)} ms`,
  },
  weight: { name: "Weight", area: "body", text: (x) => `${num(x, 1)} kg`, step: 0.1, lasts: 1 },
  breathing_rate: {
    name: "Breathing rate",
    area: "body",
    text: (x) => `${num(x, 1)} a minute`,
    step: 0.1,
  },
  blood_oxygen: { name: "Blood oxygen", area: "body", text: (x) => `${num(x)}%` },
  skin_temperature: {
    name: "Skin temperature",
    area: "body",
    text: (x) => `${num(x, 1)} °C`,
    step: 0.1,
  },
  body_fat: { name: "Body fat", area: "body", text: (x) => `${num(x, 1)}%`, step: 0.1, lasts: 1 },
  vo2_max: { name: "VO2 max", area: "body", text: (x) => num(x, 1), step: 0.1, lasts: 1 },
};
const of = (area) => Object.keys(FIGURES).filter((k) => FIGURES[k].area === area);
export const MOVEMENT = of("movement");
export const BODY = of("body");
const stepOf = (key) => FIGURES[key].step ?? 1;
/** What goes on being counted while the day lasts. */
export const counted = (key) => MOVEMENT.includes(key);

export const mean = (all) => (all.length ? all.reduce((a, b) => a + b, 0) / all.length : null);

// --- nights --------------------------------------------------------------------------------------------

export const STAGES = ["deep", "light", "rem"];
const sleeps = (s) => s.kind === "sleep";
/** What the source says, else its stages, else the time in bed less what it lay awake. */
const asleep = (s) =>
  s.asleep ??
  (STAGES.reduce((all, k) => all + (s[k] ?? 0), 0) ||
    Math.max(0, (s.end - s.start) / 60 - (s.awake ?? 0)));

/** The nights by the day they ended on, naps left out. One that was broken off and went on is added up. */
export function nightsOf(health) {
  const by = new Map();
  for (const s of health.sessions)
    if (sleeps(s) && !s.nap) by.set(s.day, [...(by.get(s.day) ?? []), s]);
  const nights = new Map();
  for (const [day, all] of by) {
    const sum = (k) => all.reduce((a, s) => a + (s[k] ?? 0), 0);
    const first = all.reduce((a, b) => (a.start < b.start ? a : b));
    const last = all.reduce((a, b) => (a.end > b.end ? a : b));
    const at = (seconds) => Math.floor(seconds / 60) + last.offset - fromIso(day) * 1440;
    nights.set(day, {
      asleep: all.reduce((a, s) => a + asleep(s), 0),
      awake: all.some((s) => s.awake !== undefined) ? sum("awake") : null,
      stages: all.every((s) => STAGES.some((k) => s[k] !== undefined))
        ? { deep: sum("deep"), light: sum("light"), rem: sum("rem") }
        : null,
      // Minutes from the midnight the day begins with: an evening is less than 0.
      from: at(first.start),
      to: at(last.end),
    });
  }
  return nights;
}
export const napsOn = (health, day) =>
  health.sessions
    .filter((s) => sleeps(s) && s.nap && s.day === day)
    .reduce((a, s) => a + asleep(s), 0);
export const workoutsIn = (health, from, to) =>
  health.sessions.filter((s) => s.kind === "workout" && s.day >= from && s.day < to);

// --- a figure along its days ------------------------------------------------------------------------------

/** One figure, day by day, for usual.ts. Today's is left out of what is still being counted. */
export function seriesOf(health, key, today, nights = nightsOf(health)) {
  if (key === "sleep") return [...nights].map(([day, n]) => ({ day, value: n.asleep }));
  return health.days.flatMap(({ day, figures }) =>
    figures[key] === undefined || (counted(key) && day === today)
      ? []
      : [{ day, value: figures[key] }],
  );
}

/** Each figure of a day beside what is usual for the person: `{key, value, measured, usual, place}`. What isn't
 * measured every day stands until there is another, for thirty days; `measured` is then its day. */
export function rowsOf(health, day, today, nights = nightsOf(health)) {
  const rows = [];
  for (const key of Object.keys(FIGURES)) {
    const all = seriesOf(health, key, today, nights);
    const earliest = FIGURES[key].lasts ? isoDay(fromIso(day) - 30) : day;
    const has = all
      .filter((x) => x.day >= earliest && x.day <= day)
      .reduce((a, b) => (a && a.day > b.day ? a : b), null);
    if (!has) continue;
    const usual = usualOn(all, has.day);
    rows.push({
      key,
      value: has.value,
      measured: has.day === day ? null : has.day,
      usual,
      place: usual && placeOf(has.value, usual, stepOf(key)),
    });
  }
  return rows;
}

/** What differs in the 28 days up to `last` from the 84 before. Null while there is too little of everything. */
export function changesOf(health, last, today, nights = nightsOf(health)) {
  const known = Object.keys(FIGURES).flatMap((key) => {
    const has = changeOf(seriesOf(health, key, today, nights), last, stepOf(key));
    return has ? [{ key, ...has }] : [];
  });
  return known.length ? known.filter((x) => x.changed) : null;
}

/** The average of a stage in the thirty nights before. */
export const usualStage = (nights, stage, day) =>
  usualOn(
    [...nights].flatMap(([d, n]) => (n.stages ? [{ day: d, value: n.stages[stage] }] : [])),
    day,
  )?.average ?? null;
/** When the person usually goes to bed and gets up, before `day`. */
export function usualBed(nights, day) {
  const at = (k) =>
    usualOn(
      [...nights].map(([d, n]) => ({ day: d, value: n[k] })),
      day,
    );
  const [from, to] = [at("from"), at("to")];
  return from && to ? { from: from.average, to: to.average } : null;
}

// --- charts ------------------------------------------------------------------------------------------------

export const SPANS = { days: "2 weeks", weeks: "3 months", months: "A year" };
/** The places of a chart that ends with `day`: `{from, to, short, name}`, days as numbers, `to` not in it. */
export function placesOf(span, day) {
  if (span === "days")
    return Array.from({ length: 14 }, (_, i) => {
      const n = day - 13 + i;
      return {
        from: n,
        to: n + 1,
        short: `${label(n)}`,
        name: `${DAYN[n - mondayOf(n)].slice(0, 3)} ${short(n)}`,
      };
    });
  if (span === "weeks")
    return Array.from({ length: 13 }, (_, i) => {
      const from = mondayOf(day) - 7 * (12 - i);
      return {
        from,
        to: from + 7,
        short: i % 3 ? "" : short(from),
        name: `Week of ${short(from)}`,
      };
    });
  return Array.from({ length: 12 }, (_, i) => {
    const from = firstOf(day, i - 11);
    return { from, to: firstOf(day, i - 10), short: month(from)[0], name: month(from) };
  });
}
/** What a figure was in a place: of one day its own, else the average of its days that have one. */
export function valueIn(health, key, place, today, nights = nightsOf(health)) {
  const [from, to] = [isoDay(place.from), isoDay(place.to)];
  const inside = (x) => x.day >= from && x.day < to;
  const own = mean(
    seriesOf(health, key, today, nights)
      .filter(inside)
      .map((x) => x.value),
  );
  // Today by itself is shown unfinished; a week or a month that only has today has nothing yet.
  if (own !== null || !counted(key) || place.to - place.from > 1) return own;
  return health.days.find((x) => inside(x))?.figures[key] ?? null;
}
/** To bed and up in a place, on average of its nights. */
export function bedIn(nights, place) {
  const [from, to] = [isoDay(place.from), isoDay(place.to)];
  const all = [...nights].filter(([day]) => day >= from && day < to).map(([, n]) => n);
  return all.length
    ? { from: mean(all.map((n) => n.from)), to: mean(all.map((n) => n.to)), nights: all.length }
    : null;
}
/** The lines across a chart: round steps, three to five of them. From 0 for bars, whose length has to mean
 * something; a line may begin anywhere. */
export function scaleOf(values, zero, rounds = [1, 2, 2.5, 5, 10]) {
  const high = zero ? Math.max(...values, 0) : Math.max(...values);
  const low = zero ? 0 : Math.min(...values);
  const wide = zero ? high || 1 : Math.max(high - low, Math.abs(high) * 0.02, 1);
  const power = 10 ** Math.floor(Math.log10(wide / 3));
  const step = (rounds.find((r) => wide / (r * power) <= 4) ?? 10) * power;
  const from = zero ? 0 : Math.floor(low / step) * step;
  const lines = [from];
  while (lines.at(-1) < high || lines.length < 2)
    lines.push(Number((from + lines.length * step).toFixed(6)));
  return lines;
}
