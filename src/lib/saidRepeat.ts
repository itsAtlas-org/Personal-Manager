// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How an event repeats, in PM's language. Rust words it in English (`describe` and `day_phrase` in
// calendar_recur/spec.rs), and the names of the days and months in it can't be looked up one by one: each
// language puts them together its own way. So the English is read back into what it says, and that is said.

import { formatDateOnly } from "../kit/lib/format";
import { namesLocale } from "../kit/lib/region";
import { say, sayCount, sayList } from "../kit/lib/words";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = [
  ...["January", "February", "March", "April", "May", "June"],
  ...["July", "August", "September", "October", "November", "December"],
];

/** 5 January 2026 was a Monday. */
const dayName = (day: string) =>
  new Intl.DateTimeFormat(namesLocale(), { weekday: "long" }).format(
    new Date(2026, 0, 5 + DAYS.indexOf(day)),
  );
const monthName = (month: string) =>
  new Intl.DateTimeFormat(namesLocale(), { month: "long" }).format(
    new Date(2026, MONTHS.indexOf(month), 1),
  );
/** 2024 had a 29 February. */
const dayOfYear = (day: string, month: string) =>
  new Intl.DateTimeFormat(namesLocale(), { day: "numeric", month: "long" }).format(
    new Date(2024, MONTHS.indexOf(month), Number(day)),
  );

/** "the second Tuesday", as it stands after "on". */
function nthDay(nth: string, day: string): string | undefined {
  const weekday = dayName(day);
  switch (nth) {
    case "first":
      return say("the first {weekday}", { weekday });
    case "second":
      return say("the second {weekday}", { weekday });
    case "third":
      return say("the third {weekday}", { weekday });
    case "fourth":
      return say("the fourth {weekday}", { weekday });
    case "last":
      return say("the last {weekday}", { weekday });
    default:
      return undefined;
  }
}

const day = `(${DAYS.join("|")})`;
const month = `(${MONTHS.join("|")})`;
const LIST = `((?:${DAYS.join("|")}|, | and )+)`;
const NTH = "(first|second|third|fourth|last)";

/** Each way of repeating, by both ways Rust writes it, and what says it for every one and every `n`. */
const WAYS: readonly [RegExp, (n: number, found: string[]) => string | undefined][] = [
  [
    /^(?:Daily|Every (\d+) days)$/,
    (n) => (n === 1 ? say("every day") : say("every {n} days", { n })),
  ],
  [/^every weekday \(Monday to Friday\)$/i, () => say("every weekday (Monday to Friday)")],
  [
    new RegExp(`^(?:Weekly on|every(?: (\\d+) weeks on)?) ${LIST}$`, "i"),
    (n, [list = ""]) => {
      const days = sayList(list.split(/, | and /).map(dayName));
      return n === 1
        ? say("every week on {days}", { days })
        : say("every {n} weeks on {days}", { n, days });
    },
  ],
  [
    /^(?:Monthly|Every (\d+) months) on day (\d+)$/,
    (n, [date = ""]) =>
      n === 1
        ? say("every month on day {date}", { date })
        : say("every {n} months on day {date}", { n, date }),
  ],
  [
    new RegExp(`^(?:Monthly|Every (\\d+) months) on the ${NTH} ${day}$`),
    (n, [nth = "", weekday = ""]) => {
      const which = nthDay(nth, weekday);
      return which === undefined
        ? undefined
        : n === 1
          ? say("every month on {which}", { which })
          : say("every {n} months on {which}", { n, which });
    },
  ],
  [
    new RegExp(`^(?:Annually on|every(?: (\\d+) years on)?) (\\d+) ${month}$`, "i"),
    (n, [date = "", of = ""]) => {
      const on = dayOfYear(date, of);
      return n === 1
        ? say("every year on {on}", { on })
        : say("every {n} years on {on}", { n, on });
    },
  ],
  [
    new RegExp(`^(?:Annually|Every (\\d+) years) on the ${NTH} ${day} of ${month}$`),
    (n, [nth = "", weekday = "", of = ""]) => {
      const which = nthDay(nth, weekday);
      const values = { which, month: monthName(of) };
      return which === undefined
        ? undefined
        : n === 1
          ? say("every year on {which} of {month}", values)
          : say("every {n} years on {which} of {month}", { n, ...values });
    },
  ],
];

/** The phrase of a question ("repeats on day 15 of each month"), as the summary beside it is written. */
const asSummary = (text: string) =>
  text
    .replace(/^(on .+) of each month$/, "Monthly $1")
    .replace(/^(on .+) of every (\d+) months$/, "Every $2 months $1")
    .replace(/^(on .+) each year$/, "Annually $1")
    .replace(/^(on .+) every (\d+) years$/, "Every $2 years $1");

const ENDS = /^(.*?)(?:, (once)|, (\d+) times|, until (\d\d)-(\d\d)-(\d{4}))?$/;

/** What Rust wrote about how an event repeats, in PM's language, or undefined for any other text. */
export function saidRepeat(text: string): string | undefined {
  const [, rule = "", once, times, date, of, year] = ENDS.exec(text) ?? [];
  for (const [fits, words] of WAYS) {
    const m = fits.exec(asSummary(rule));
    if (!m) continue;
    // The number stands first in each; the weekday rule has none.
    const how = words(Number(m[1] ?? 1), m.slice(2));
    if (how === undefined) return undefined;
    const summary = /^[A-Z]/.test(text) ? how.charAt(0).toLocaleUpperCase() + how.slice(1) : how;
    if (once) return say("{summary}, once", { summary });
    if (times)
      return sayCount(Number(times), "{summary}, {n} time", "{summary}, {n} times", { summary });
    if (date)
      return say("{summary}, until {day}", {
        summary,
        day: formatDateOnly(`${year}-${of}-${date}`),
      });
    return summary;
  }
  return undefined;
}
