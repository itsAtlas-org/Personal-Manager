// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Days and hours as plain numbers: a day is the number of days since 1 January 1970, an hour is 13.5 for
// half past one. Both are the phone's own time. Everything the calendar draws is counted in them.

export const DAYN = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");
export const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

const DAY = 864e5;
const utc = (n) => new Date(n * DAY);
export const dayOf = (date) =>
  Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY);
export const hourOf = (date) => date.getHours() + date.getMinutes() / 60;

export let TODAY = dayOf(new Date());
export let NOW = hourOf(new Date());
/** Look at the clock. True when another day has begun. */
export function tick(date = new Date()) {
  const was = TODAY;
  TODAY = dayOf(date);
  NOW = hourOf(date);
  return was !== TODAY;
}

export const mondayOf = (n) => n - ((((n + 3) % 7) + 7) % 7);
export const wd = (n) => DAYN[n - mondayOf(n)];
export const label = (n) => utc(n).getUTCDate();
export const monthNo = (n) => utc(n).getUTCMonth();
export const month = (n) => MONTHS[monthNo(n)];
export const year = (n) => utc(n).getUTCFullYear();
/** The first day of the month `n` is in, and of the one `by` months on. */
export const firstOf = (n, by = 0) => Date.UTC(year(n), monthNo(n) + by, 1) / DAY;
export const dayFrom = (y, m, d) => Date.UTC(y, m, d) / DAY;
export const week = (n) => {
  const thursday = mondayOf(n) + 3;
  return Math.floor((thursday - dayFrom(year(thursday), 0, 1)) / 7) + 1;
};
export const long = (n) =>
  `${wd(n)} ${label(n)} ${month(n)}${year(n) === year(TODAY) ? "" : ` ${year(n)}`}`;
export const short = (n) => `${label(n)} ${month(n).slice(0, 3)}`;
export const SHORT = (n) => `${month(n).slice(0, 3)} ${year(n)}`;

const two = (x) => String(x).padStart(2, "0");
export const hm = (x) => {
  const m = Math.round((((x % 24) + 24) % 24) * 60) % 1440;
  return `${two(Math.floor(m / 60))}:${two(m % 60)}`;
};

/** `2027-01-14`, as the engine writes days. */
export const isoDay = (n) => utc(n).toISOString().slice(0, 10);
export const fromIso = (s) => Math.round(Date.parse(`${s.slice(0, 10)}T00:00:00Z`) / DAY);
/** The moment that is hour `h` of day `n` here. */
export const moment = (n, h = 0) => {
  const d = utc(n);
  const m = Math.round(h * 60);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, m);
};
/** Day and hour of an hour that may lie past midnight, on either side. */
export const settle = (n, h) => [n + Math.floor(h / 24), ((h % 24) + 24) % 24];

export const span = (x) => {
  const m = Math.round(x * 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};

/** When something came: the time today, the weekday this week, else the date. */
export function stamp(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const n = dayOf(at);
  if (n >= TODAY) return hm(hourOf(at));
  if (n > TODAY - 6) return wd(n).slice(0, 3);
  return year(n) === year(TODAY) ? short(n) : `${short(n)} ${String(year(n)).slice(2)}`;
}
export const wheel = (iso) => {
  const n = dayOf(new Date(iso));
  return n >= TODAY ? "Today" : n === TODAY - 1 ? "Yesterday" : n > TODAY - 7 ? wd(n) : "Earlier";
};
export const minutesNow = () => {
  const d = new Date();
  return dayOf(d) * 1440 + d.getHours() * 60 + d.getMinutes();
};
