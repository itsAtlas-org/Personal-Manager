// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Words to an event: "Dinner with Mira Friday 19:30 at Nonna's". English only. Everything it finds is
// marked in the text, so the person sees what was understood, and can be changed below it.

import { DAYN, MONTHS, TODAY, dayFrom, mondayOf, year } from "./days.js";

const NUMBERS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const MON = MONTHS.map(
  (m) => `${m.slice(0, 3).toLowerCase()}(?:${m.slice(3).toLowerCase()})?`,
).join("|");
const DAYS = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
// "15:30", "3.30 pm", "3pm", "three", and a bare "3" where a word before it says that it is a time.
const CLOCK = "(\\d{1,2})(?:[:.]([0-5]\\d))?\\s?(am|pm)?";
const SPOKEN = `(${NUMBERS.join("|")}|noon|midday|midnight)(?: (thirty|fifteen))?\\s?(am|pm)?`;

/** An hour as people say it: "at three" is in the afternoon, "at nine" in the morning. */
function hour(h, m = 0, half, sure = false) {
  let x = h;
  if (half === "pm" && x < 12) x += 12;
  else if (half === "am" && x === 12) x = 0;
  else if (!half && !sure && x > 0 && x < 8) x += 12;
  return x + m / 60;
}
function spoken(m, i) {
  const word = m[i].toLowerCase();
  const more = { thirty: 30, fifteen: 15 }[m[i + 1]?.toLowerCase()] ?? 0;
  if (word === "midnight") return 0;
  if (word === "noon" || word === "midday") return 12 + more / 60;
  return hour(NUMBERS.indexOf(word) + 1, more, m[i + 2]?.toLowerCase());
}
const digits = (m, i, sure) =>
  +m[i] < 25 && !(m[i + 2] && +m[i] > 12)
    ? hour(+m[i], +(m[i + 1] ?? 0), m[i + 2]?.toLowerCase(), sure || m[i].length > 1)
    : null;

/** What an event's words say. `base` holds what is already known: `day`, `s`, `len`, `w`. */
export function read(txt, base = {}) {
  const r = {
    day: base.day ?? TODAY,
    s: base.s ?? 15,
    len: base.len ?? 1,
    w: base.w ?? "",
    marks: [],
    said: {},
  };
  let free = txt;
  /** What was understood isn't read a second time. */
  const mark = (m, kind, from = m.index, long = m[0].length) => {
    r.marks.push([from, from + txt.slice(from, from + long).trimEnd().length, kind]);
    free = free.slice(0, from) + "\u0000".repeat(long) + free.slice(from + long);
  };
  const find = (source) => new RegExp(source, "i").exec(free);
  let m;

  // The day.
  if ((m = find(`\\b(?:on |this )?(next )?(today|tonight|tomorrow|${DAYS})\\b`))) {
    const w = m[2].toLowerCase();
    if (w === "today" || w === "tonight") r.day = TODAY;
    else if (w === "tomorrow") r.day = TODAY + 1;
    else {
      const at = DAYN.findIndex((x) => x.toLowerCase() === w);
      r.day = mondayOf(TODAY) + at + (m[1] || mondayOf(TODAY) + at <= TODAY ? 7 : 0);
    }
    if (w === "tonight" && base.s === undefined) r.s = 19;
    r.said.day = true;
    mark(m, "t");
  }
  const date = (d, mon, y) => {
    const no = MONTHS.findIndex(
      (x) => x.slice(0, 3).toLowerCase() === mon.slice(0, 3).toLowerCase(),
    );
    let n = dayFrom(y ? +y : year(TODAY), no, +d);
    if (!y && n < TODAY) n = dayFrom(year(TODAY) + 1, no, +d);
    r.day = n;
    r.said.day = true;
  };
  if (
    (m = find(
      `\\b(?:on )?(?:the )?([12]\\d|3[01]|[1-9])(?:st|nd|rd|th)?(?: of)? (${MON})\\b(?:,? (20\\d\\d))?`,
    ))
  ) {
    date(m[1], m[2], m[3]);
    mark(m, "t");
  } else if (
    (m = find(`\\b(?:on )?(${MON}) ([12]\\d|3[01]|[1-9])(?:st|nd|rd|th)?\\b(?:,? (20\\d\\d))?`))
  ) {
    date(m[2], m[1], m[3]);
    mark(m, "t");
  }

  // The time, and until when.
  const until = (s, e) => {
    if (s === null || e === null) return;
    r.s = s;
    r.len = e > s ? e - s : e + 12 > s && e + 12 <= 24 ? e + 12 - s : e + 24 - s;
    r.said.s = true;
    r.said.len = true;
  };
  if (
    (m = find(`\\b(?:from |at )?${CLOCK}\\s?(?:-|–|to|until|till)\\s?${CLOCK}\\b`)) &&
    (m[2] || m[3] || m[5] || m[6] || /^from/i.test(m[0])) &&
    digits(m, 1) !== null &&
    digits(m, 4) !== null
  ) {
    const half = m[3] ?? (+m[1] <= +m[4] ? m[6] : undefined);
    const parts = [m[0], m[1], m[2], half];
    until(digits(parts, 1), digits(m, 4));
    mark(m, "t");
  } else if ((m = find(`\\bfrom ${SPOKEN} (?:to|until|till) ${SPOKEN}\\b`))) {
    until(spoken(m, 1), spoken(m, 4));
    mark(m, "t");
  } else {
    const one =
      ((m = find("\\b(?:at )?([01]?\\d|2[0-3])[:.]([0-5]\\d)\\s?(am|pm)?\\b")) && [
        digits(m, 1, !m[3]),
      ]) ||
      ((m = find("\\b(?:at )?(\\d{1,2})()\\s?(am|pm)\\b")) && [digits(m, 1)]) ||
      ((m = find("\\bat (\\d{1,2})()()\\b(?! (?:the|st)\\b)")) && [digits(m, 1)]) ||
      ((m = find(`\\bat ${SPOKEN}\\b`)) && [spoken(m, 1)]) ||
      ((m = find("\\b(noon|midday)()()\\b")) && [spoken(m, 1)]);
    if (one && one[0] !== null) {
      r.s = one[0];
      r.said.s = true;
      mark(m, "t");
    }
  }
  if (
    (m = find(
      "\\bfor (?:(\\d+(?:[.]5)?|an|one|two|three|four|half an) ?(hours?|h|minutes?|min))\\b",
    ))
  ) {
    const n =
      { an: 1, one: 1, two: 2, three: 3, four: 4, "half an": 0.5 }[m[1].toLowerCase()] ?? +m[1];
    r.len = Math.min(24, Math.max(0.25, /^m/i.test(m[2]) ? n / 60 : n));
    r.said.len = true;
    mark(m, "t");
  } else if (
    !r.said.len &&
    base.len === undefined &&
    /\b(dinner|film|party|concert)\b/i.test(txt)
  ) {
    r.len = 1.5;
  }

  // The place.
  const place = /(?:^|[\s\0])(?:at|in) (?=([A-ZÀ-Þ][^,.;\0]*))/.exec(free);
  if (place) {
    const w = place[1].replace(/\s+(?:on|with|at|for|and)?\s*$/, "").split(/ (?:with|on|for) /)[0];
    const from = place.index + place[0].length;
    r.w = w.trim();
    r.said.w = true;
    r.marks.push([from, from + r.w.length, "w"]);
    // "at" goes with it.
    const cut = place.index;
    free =
      free.slice(0, cut) + "\u0000".repeat(from + r.w.length - cut) + free.slice(from + r.w.length);
  }
  r.with = /\bwith ([A-ZÀ-Þ][\p{L}’'-]+)/u.exec(txt)?.[1] ?? "";
  r.n = free
    .replace(/\0+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([,.])/g, "$1")
    .replace(/(?:\s*\b(?:on|at|from|for)|[,.\s])+$/i, "")
    .replace(/^[,.\s]+/, "");
  r.marks.sort((a, b) => a[0] - b[0]);
  return r;
}

/** Where a note could go: `cal`, `task` or `keep`. */
export function guess(text) {
  const r = read(text);
  if (r.said.day && r.said.s) return ["cal", r];
  if (
    /^(call|ask|buy|book|send|bring|fix|pay|write|order|check|remind|remember to|get|return|email)\b/i.test(
      text.trim(),
    )
  )
    return ["task", r];
  return ["keep", r];
}
