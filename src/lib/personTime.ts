// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What time it is where a person is, and how far that is from here. Rust sends a hint (a zone from
// an address's pin, or a country with the town and region as written; `people/zone_hint.rs`) and
// this turns it into a zone and then into a difference, worked out afresh every time it is drawn, so
// clock changes and travel need nothing stored and nothing is looked up online.
//
// The rule throughout: a place that could be on two different clocks right now gets no answer. PM
// never picks one of them.

import { formatClock } from "./format";
import type { ZoneHint } from "./types";
import { wallTimeOf } from "./wallTime";
import { cityOf } from "./zoneLabel";
import { ZONE_COUNTRY } from "./zoneCountry";
import { say, sayCount } from "../kit/lib/words";

const MINUTE = 60_000;

/** A zone's offset from UTC in minutes, by zone, for the minute last asked about: a long list asks
 *  for the same few zones once per row. */
const offsets = new Map<string, { minute: number; offset: number | null }>();

/** How far `zone` is ahead of UTC at `at`, in minutes, or null for a zone this webview doesn't
 *  know. */
function offsetOf(zone: string, at: Date): number | null {
  const minute = Math.floor(at.getTime() / MINUTE);
  const known = offsets.get(zone);
  if (known?.minute === minute) return known.offset;
  let offset: number | null;
  try {
    const { date, time } = wallTimeOf(new Date(minute * MINUTE), zone);
    offset = Date.parse(`${date}T${time}Z`) / MINUTE - minute;
  } catch {
    offset = null;
  }
  offsets.set(zone, { minute, offset });
  return offset;
}

/** The first of `zones`, if every one of them this webview knows is on the same clock at `at`. */
function agreed(zones: readonly string[], at: Date): string | null {
  let first: { zone: string; offset: number } | null = null;
  for (const zone of zones) {
    const offset = offsetOf(zone, at);
    if (offset === null) continue;
    if (first === null) first = { zone, offset };
    else if (first.offset !== offset) return null;
  }
  return first?.zone ?? null;
}

let byCountry: Map<string, string[]> | null = null;

/** The zones of a country. ZONE_COUNTRY is zone to country; this turns it round, once. */
function zonesOfCountry(code: string): readonly string[] {
  if (byCountry === null) {
    byCountry = new Map();
    for (const [zone, country] of Object.entries(ZONE_COUNTRY)) {
      const list = byCountry.get(country);
      if (list) list.push(zone);
      else byCountry.set(country, [zone]);
    }
  }
  return byCountry.get(code) ?? [];
}

/** The zone nearly everyone in a country keeps, where the others are far-off islands or one region:
 *  used only when the town and region say nothing more. Kosovo has no zone of its own in
 *  ZONE_COUNTRY and keeps Belgrade's. */
const MAIN_ZONE: Readonly<Record<string, string>> = {
  CN: "Asia/Shanghai",
  ES: "Europe/Madrid",
  NZ: "Pacific/Auckland",
  PT: "Europe/Lisbon",
  XK: "Europe/Belgrade",
};

const on = (zone: string, names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, zone]));

/** Places that keep another clock than the state or country around them would suggest. Without
 *  these, the country's main zone would give their people a wrong time. */
const APART: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  AU: { "broken hill": "Australia/Broken_Hill" },
  ES: on("Atlantic/Canary", [
    "canarias",
    "canary islands",
    "fuerteventura",
    "gran canaria",
    "lanzarote",
    "las palmas",
    "las palmas de gran canaria",
    "santa cruz de tenerife",
    "tenerife",
  ]),
  NZ: on("Pacific/Chatham", ["chatham islands", "chatham island"]),
  PT: on("Atlantic/Azores", ["acores", "angra do heroismo", "azores", "ponta delgada"]),
};

/** A state or province: the ways it is written, then the zones found in it. One zone where all but
 *  about one person in a hundred keep it; more where it is really split. */
type State = readonly [names: string, ...zones: string[]];

const ny = "America/New_York";
const chi = "America/Chicago";
const den = "America/Denver";
const la = "America/Los_Angeles";

const STATES: Readonly<Record<string, readonly State[]>> = {
  US: [
    ["AL|Alabama", chi],
    ["AK|Alaska", "America/Anchorage"],
    ["AZ|Arizona", "America/Phoenix"],
    ["AR|Arkansas", chi],
    ["CA|California", la],
    ["CO|Colorado", den],
    ["CT|Connecticut", ny],
    ["DE|Delaware", ny],
    ["DC|District of Columbia|Washington DC", ny],
    ["FL|Florida", ny, chi],
    ["GA|Georgia", ny],
    ["HI|Hawaii", "Pacific/Honolulu"],
    ["ID|Idaho", "America/Boise", la],
    ["IL|Illinois", chi],
    ["IN|Indiana", "America/Indiana/Indianapolis", chi],
    ["IA|Iowa", chi],
    ["KS|Kansas", chi],
    ["KY|Kentucky", "America/Kentucky/Louisville", chi],
    ["LA|Louisiana", chi],
    ["ME|Maine", ny],
    ["MD|Maryland", ny],
    ["MA|Massachusetts", ny],
    ["MI|Michigan", "America/Detroit"],
    ["MN|Minnesota", chi],
    ["MS|Mississippi", chi],
    ["MO|Missouri", chi],
    ["MT|Montana", den],
    ["NE|Nebraska", chi, den],
    ["NV|Nevada", la],
    ["NH|New Hampshire", ny],
    ["NJ|New Jersey", ny],
    ["NM|New Mexico", den],
    ["NY|New York", ny],
    ["NC|North Carolina", ny],
    ["ND|North Dakota", chi, den],
    ["OH|Ohio", ny],
    ["OK|Oklahoma", chi],
    ["OR|Oregon", la],
    ["PA|Pennsylvania", ny],
    ["RI|Rhode Island", ny],
    ["SC|South Carolina", ny],
    ["SD|South Dakota", chi, den],
    ["TN|Tennessee", ny, chi],
    ["TX|Texas", chi, den],
    ["UT|Utah", den],
    ["VT|Vermont", ny],
    ["VA|Virginia", ny],
    ["WA|Washington", la],
    ["WV|West Virginia", ny],
    ["WI|Wisconsin", chi],
    ["WY|Wyoming", den],
  ],
  CA: [
    ["AB|Alberta", "America/Edmonton"],
    ["BC|British Columbia", "America/Vancouver", "America/Edmonton"],
    ["MB|Manitoba", "America/Winnipeg"],
    ["NB|New Brunswick", "America/Moncton"],
    ["NL|Newfoundland|Labrador|Newfoundland and Labrador", "America/St_Johns", "America/Goose_Bay"],
    ["NS|Nova Scotia", "America/Halifax"],
    ["NT|Northwest Territories", "America/Edmonton"],
    ["NU|Nunavut", "America/Iqaluit", "America/Rankin_Inlet", "America/Cambridge_Bay"],
    ["ON|Ontario", "America/Toronto"],
    ["PE|PEI|Prince Edward Island", "America/Halifax"],
    ["QC|PQ|Quebec", "America/Toronto"],
    ["SK|Saskatchewan", "America/Regina"],
    ["YT|Yukon", "America/Whitehorse"],
  ],
  AU: [
    ["ACT|Australian Capital Territory", "Australia/Sydney"],
    ["NSW|New South Wales", "Australia/Sydney"],
    ["NT|Northern Territory", "Australia/Darwin"],
    ["QLD|Queensland", "Australia/Brisbane"],
    ["SA|South Australia", "Australia/Adelaide"],
    ["TAS|Tasmania", "Australia/Hobart"],
    ["VIC|Victoria", "Australia/Melbourne"],
    ["WA|Western Australia", "Australia/Perth"],
  ],
};

/** A name as the tables compare it: no accents, full stops, apostrophes or capitals. */
function plain(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f.'’]/g, "")
    .replace(/[-\s]+/g, " ")
    .trim()
    .toLowerCase();
}

/** STATES by plain name, built once per country: a long list asks for every row. */
const stateNames = new Map<string, Map<string, readonly string[]>>();

function statesOf(country: string): Map<string, readonly string[]> {
  let names = stateNames.get(country);
  if (!names) {
    names = new Map();
    for (const [written, ...zones] of STATES[country] ?? []) {
      for (const name of written.split("|")) names.set(plain(name), zones);
    }
    stateNames.set(country, names);
  }
  return names;
}

/** The state a line names: the whole line, or the short code it ends in ("Sydney NSW"). `town` is
 *  what is left of the line in that case. */
function stateIn(
  country: string,
  line: string,
): { zones: readonly string[]; town: string | null } | null {
  const states = statesOf(country);
  const whole = states.get(plain(line));
  if (whole) return { zones: whole, town: null };
  const words = line.split(/\s+/);
  const last = words[words.length - 1];
  // A code only as capitals, so the "la" or "in" that ends a town's name is not a state.
  if (words.length < 2 || !/^[A-Z]{2,3}$/.test(last)) return null;
  const zones = states.get(plain(last));
  return zones ? { zones, town: words.slice(0, -1).join(" ") } : null;
}

let byCity: Map<string, string[]> | null = null;

/** The zones named for a town. Built once, from ZONE_COUNTRY. */
function zonesOfCity(town: string): readonly string[] {
  if (byCity === null) {
    byCity = new Map();
    for (const zone of Object.keys(ZONE_COUNTRY)) {
      const city = plain(cityOf(zone));
      const list = byCity.get(city);
      if (list) list.push(zone);
      else byCity.set(city, [zone]);
    }
  }
  return byCity.get(plain(town)) ?? [];
}

/** Zone cities that are also a better-known place elsewhere, or an everyday word ("Córdoba",
 *  "San Juan", "Christmas"): with no country beside them they answer nothing. */
const NOT_ALONE: ReadonlySet<string> = new Set([
  "casey",
  "center",
  "christmas",
  "cordoba",
  "davis",
  "easter",
  "knox",
  "marengo",
  "merida",
  "monticello",
  "palmer",
  "petersburg",
  "san juan",
  "san luis",
  "santarem",
  "troll",
  "vincennes",
  "wake",
]);

/** The zones of `pool` named for one of `towns`, the first town that names any. */
function townZones(towns: readonly string[], pool: readonly string[]): string[] {
  for (const town of towns) {
    const found = zonesOfCity(town).filter((zone) => pool.includes(zone));
    if (found.length > 0) return found;
  }
  return [];
}

/** The zone a person's hint comes to at `at`, or null when PM can't say: the place is too wide,
 *  or not one it knows. */
export function theirZone(hint: ZoneHint, at: Date): string | null {
  if (hint.zone && offsetOf(hint.zone, at) !== null) return hint.zone;
  const { country, areas } = hint;
  if (country === "") {
    // With no country only a lone town can answer: "Paris, Texas" must not become France.
    if (areas.length !== 1 || NOT_ALONE.has(plain(areas[0]))) return null;
    return agreed(zonesOfCity(areas[0]), at);
  }
  const apart = APART[country];
  if (apart) {
    for (const area of areas) {
      const zone = apart[plain(area)];
      if (zone) return zone;
    }
  }
  const all = zonesOfCountry(country);
  const one = agreed(all, at);
  if (one) return one;
  // "Washington" by itself is the capital or the state, three hours apart.
  if (country === "US" && areas.length === 1 && plain(areas[0]) === "washington") return null;
  const towns = [...areas];
  let state: readonly string[] | null = null;
  // From the end: the region is written after the town, and "Washington, DC" is not Washington.
  for (let i = areas.length - 1; i >= 0 && state === null; i--) {
    const found = stateIn(country, areas[i]);
    if (!found) continue;
    state = found.zones;
    if (found.town) towns[i] = found.town;
  }
  return (
    (state && agreed(state, at)) ??
    agreed(townZones(towns, state ?? all), at) ??
    MAIN_ZONE[country] ??
    null
  );
}

/** Someone's clock against this one. */
export interface TimeThere {
  /** Minutes they are ahead of this computer (negative: behind). */
  minutes: number;
  /** Their time of day, 12- or 24-hour as this computer writes it. */
  clock: string;
  /** Their date against this one, in days: 0, or a day or two either way. */
  days: number;
}

/** Minutes `theirs` is ahead of `mine` at `at`, or null when either zone is unknown. All the list
 *  needs, and cheap enough for every row of a long one. */
export function minutesApart(theirs: string, mine: string, at: Date): number | null {
  const a = offsetOf(theirs, at);
  const b = offsetOf(mine, at);
  return a === null || b === null ? null : a - b;
}

/** The same for someone in the list, by their hint; null too when that names no one zone. */
export function minutesFrom(
  mine: string,
  hint: ZoneHint | null | undefined,
  at: Date,
): number | null {
  const theirs = hint ? theirZone(hint, at) : null;
  return theirs ? minutesApart(theirs, mine, at) : null;
}

/** The difference between `theirs` and `mine` at `at`, or null when either zone is unknown. */
export function timeThere(theirs: string, mine: string, at: Date): TimeThere | null {
  const minutes = minutesApart(theirs, mine, at);
  if (minutes === null) return null;
  const there = wallTimeOf(at, theirs);
  const here = wallTimeOf(at, mine);
  const [hh, mm] = there.time.split(":").map(Number);
  return {
    minutes,
    // A local Date carrying their wall time, so it is written as every other time here is. A
    // mid-January day, so it can't fall in a gap where this computer's own clocks jump.
    clock: formatClock(new Date(2000, 0, 15, hh, mm)),
    days: Math.round((Date.parse(there.date) - Date.parse(here.date)) / 86_400_000),
  };
}

/** "3 hours ahead", "4 hours 30 minutes behind", "Same time as you". */
export function differenceWords(minutes: number): string {
  if (minutes === 0) return say("Same time as you");
  const span = spanWords(minutes);
  return minutes > 0 ? say("{span} ahead", { span }) : say("{span} behind", { span });
}

/** The size of a difference, either way: "3 hours 30 minutes". */
export function spanWords(minutes: number): string {
  const size = Math.abs(minutes);
  const [h, m] = [Math.floor(size / 60), size % 60];
  return [
    h ? sayCount(h, "{n} hour", "{n} hours") : "",
    m ? sayCount(m, "{n} minute", "{n} minutes") : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The list's short form: "+3 h", "−4 h 30", "+45 min". The minus is a real one. */
export function shortDifference(minutes: number): string {
  const sign = minutes < 0 ? "−" : "+";
  const size = Math.abs(minutes);
  const [h, m] = [Math.floor(size / 60), size % 60];
  if (h === 0) return say("{sign}{m} min", { sign, m });
  return `${sign}${h} h${m ? ` ${m}` : ""}`;
}

/** Said after their time when their date is not this one. Two days happens only between the far
 *  edges of the date line. */
function dayWords(days: number): string {
  if (days === 0) return "";
  if (Math.abs(days) === 1) return ` ${days > 0 ? say("tomorrow") : say("yesterday")}`;
  return ` ${days > 0 ? say("the day after tomorrow") : say("the day before yesterday")}`;
}

/** "3 hours ahead · 18:40 there", with "tomorrow" or "yesterday" where their date differs. */
export function thereLine(t: TimeThere): string {
  return say("{minutes} · {clock} there{days}", {
    minutes: differenceWords(t.minutes),
    clock: t.clock,
    days: dayWords(t.days),
  });
}

export const SOURCE_WORDS: Readonly<Record<ZoneHint["source"], string>> = {
  now: say("from where they are now"),
  home: say("from their home address"),
  address: say("from their address"),
};
