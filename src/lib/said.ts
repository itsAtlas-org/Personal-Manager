// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's engine (Rust) says, in PM's language. Rust writes its messages in English and has already filled
// their holes when they get here, so a message is looked up whole, then held against the texts with holes, and
// at last taken sentence by sentence. One nobody translated stays English.
//
// `src/locales/<language>/errors.json` has the texts, apart from the page's own: the same English word can need
// another one there. `just words` holds it to the Rust code. A command's error passes here on its way to the
// page (`send` in ipc.ts); a message in an answer or an event does so where it is shown: `said(status.lastError)`.

import type { Catalogue } from "../kit/lib/plainWords";
import { appLanguage } from "../kit/lib/plainWords";
import { namesLocale } from "../kit/lib/region";
import { saidRepeat } from "./saidRepeat";

interface Template {
  /** The longest piece of the English text between its holes, which a message must have in it. */
  mark: string;
  fits: RegExp;
  holes: string[];
  text: string;
}

let texts: Catalogue = {};
let templates: Template[] | null = null;

/** What Atlas's own mods say of themselves in their manifests. */
let modTexts: Catalogue = {};

/** Only a window's first lines call this, with the language's words; and tests. */
export function setSaid(words: Catalogue, ofMods: Catalogue = {}): void {
  texts = words;
  modTexts = ofMods;
  templates = null;
  was.clear();
  known.clear();
}

const HOLE = /\{(\w+)\}/g;
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The texts with holes, those that say the most of their own first: "PM couldn't read {0}" before "{0} ({1})". */
function withHoles(): Template[] {
  if (templates) return templates;
  const made: (Template & { own: number })[] = [];
  for (const [english, text] of Object.entries(texts)) {
    const pieces = english.split(/\{\w+\}/);
    if (pieces.length < 2) continue;
    made.push({
      own: pieces.join("").length,
      mark: pieces.reduce((a, b) => (b.length > a.length ? b : a)),
      fits: new RegExp(`^${pieces.map(escaped).join("([\\s\\S]*?)")}$`),
      holes: [...english.matchAll(HOLE)].map((m) => m[1] ?? ""),
      text,
    });
  }
  templates = made.sort((a, b) => b.own - a.own);
  return templates;
}

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
const DAY = new RegExp(
  `^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)(day) )?(\\d{1,2}) (${MONTHS.join("|")}) (\\d{4})(?: at (\\d{1,2}):(\\d{2}))?$`,
);

/** A day as Rust writes one, "Thursday 31 December 2026 at 15:30", as the person's region and language do. */
function day(text: string): string | undefined {
  const m = DAY.exec(text);
  if (!m) return undefined;
  const [, weekday, date, month, year, hour, minute] = m;
  const at = new Date(
    Number(year),
    MONTHS.indexOf(month ?? ""),
    Number(date),
    Number(hour ?? 0),
    Number(minute ?? 0),
  );
  return new Intl.DateTimeFormat(namesLocale(), {
    ...(weekday ? { weekday: "long" as const } : {}),
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(hour ? { hour: "numeric" as const, minute: "2-digit" as const } : {}),
  }).format(at);
}

const own = (text: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(texts, text) ? texts[text] : undefined;

/** One text, whole. `deep` stops a text whose hole holds itself. A hole that has taken the end of one sentence
 *  and the beginning of the next is only right when nothing else is (`loose`). */
function whole(text: string, deep: number, loose = false): string | undefined {
  const exact = own(text) ?? day(text) ?? saidRepeat(text);
  if (exact !== undefined || deep > 3) return exact;
  for (const t of withHoles()) {
    if (!text.includes(t.mark)) continue;
    const m = t.fits.exec(text);
    if (!m || (!loose && m.slice(1).some((held) => /[.!?]\s/.test(held)))) continue;
    const values = new Map(t.holes.map((name, i) => [name, m[i + 1] ?? ""]));
    return t.text.replace(HOLE, (hole, name: string) => {
      const value = values.get(name);
      return value === undefined ? hole : (inEveryPart(value, deep + 1) ?? value);
    });
  }
  return undefined;
}

const SENTENCE = /[\s\S]+?(?:[.!?…]["”)]?(?=\s)|$)\s*/g;

/** A message of several sentences, if each of them is known: the longest run that is one text first. */
function inEveryPart(text: string, deep: number): string | undefined {
  const all = whole(text, deep);
  if (all !== undefined) return all;
  const parts = (text.match(SENTENCE) ?? []).map((part) => part.trim());
  if (parts.length < 2 || parts.length > 12) return whole(text, deep, true);
  const out: string[] = [];
  for (let from = 0; from < parts.length;) {
    let to = parts.length;
    let found: string | undefined;
    for (; to > from; to--) {
      found = whole(parts.slice(from, to).join(" "), deep);
      if (found !== undefined) break;
    }
    if (found === undefined) return whole(text, deep, true);
    out.push(found);
    from = to;
  }
  return out.join(appLanguage() === "zh-Hans" ? "" : " ");
}

/** The sentences about changing a calendar are written for Google Calendar, and Rust puts another service's name
 *  in before they get here (`service.rs`). */
const SERVICES = [
  { name: "Outlook", connector: "Outlook Calendar", trash: "Outlook's Deleted Items" },
  { name: "iCloud", connector: "Apple (iCloud)", trash: "Apple's Calendar" },
] as const;
const YOURS = /Your notifications(?:, categories)? and busy or free/g;
const CALENDAR_WORDS = / (?:Kalender|Calendar|कैलेंडर|日历)/;

/** `text` in PM's language, looked up as the sentence Google's name stands in. */
function ofAnotherService(text: string): string | undefined {
  for (const { name, connector, trash } of SERVICES) {
    if (!text.includes(name) && !text.includes(trash)) continue;
    const before = text
      .split(`Connectors › ${connector}`)
      .join("Connectors › Google Calendar")
      .split(trash)
      .join("Google Calendar's Trash")
      .replace(YOURS, "Your notifications, colour and busy or free");
    const pieces = before.split(name);
    if (pieces.length > 5) continue;
    // Each name was "Google Calendar" or "Google": what was written is the one somebody translated.
    for (let guess = 0; guess < 2 ** (pieces.length - 1); guess++) {
      const google = pieces.reduce(
        (all, piece, i) => all + (guess & (1 << (i - 1)) ? "Google" : "Google Calendar") + piece,
      );
      const found = inEveryPart(google, 0);
      if (found === undefined) continue;
      const calendar = new RegExp(`(› ?)?Google(${CALENDAR_WORDS.source})?`, "g");
      return found.replace(calendar, (_, path?: string, word?: string) => {
        if (!path) return name;
        return name === "iCloud" ? `${path}${connector}` : `${path}${name}${word ?? ""}`;
      });
    }
  }
  return undefined;
}

const KEPT = 500;
/** What was said lately: the English text by the one shown, for {@link inEnglish}, and the other way round. */
const was = new Map<string, string>();
const known = new Map<string, string>();

function keep(map: Map<string, string>, key: string, value: string) {
  if (map.size >= KEPT) map.delete(map.keys().next().value as string);
  map.set(key, value);
}

/** A message from Rust in PM's language, or as it is when nobody translated it. */
export function said(text: string): string;
export function said(text: string | null): string | null;
export function said(text: string | undefined): string | undefined;
export function said(text: string | null | undefined): string | null | undefined;
export function said(text: string | null | undefined): string | null | undefined {
  if (!text || appLanguage() === "en") return text;
  // A message from another program can be a whole page. None of PM's is that long.
  if (text.length > 4000) return text;
  const before = known.get(text);
  if (before !== undefined) return before;
  const now = inEveryPart(text, 0) ?? ofAnotherService(text) ?? text;
  keep(known, text, now);
  if (now !== text) keep(was, now, text);
  return now;
}

/** The English text of a message {@link said} has translated, for the few places that act on what it says. */
export const inEnglish = (text: string): string => was.get(text) ?? text;

/** The fields of an answer or an event that hold Rust's own words and nothing the person wrote. */
const RUSTS = new Set(
  (
    "blocked data_note detail error failed headline last_error message meta_warning notes notice off_because " +
    "problem reason reassurance recurrence_summary refused refusal repeats stopped suggestions trouble unavailable warning warnings why_not"
  ).split(" "),
);

/** The ones that hold the person's words somewhere (a task's `why`, a contact's `label`), by the commands and
 *  events in whose answers they are Rust's. */
const RUSTS_HERE: readonly [field: string, where: RegExp][] = [
  ["about", /^voice_status$/],
  // A pattern and not the command's name: only src/lib/ipc.ts may name one that is about changing a calendar.
  ["after", /^series_/],
  ["before", /^series_/],
  ["first_reason", /./],
  ["hint", /dictation/],
  ["label", /^(list_storage_components|recurrence_presets|language_options)$/],
  [
    "note",
    /briefing|^(direct_providers_state|view_document|list_storage_components|backup_status|switch_to_vault|assistant_bundle)$|^restore_/,
  ],
  ["said", /mail_draft|mail_file/],
  ["says", /_everything$/],
  ["summary", /^describe_recurrence$/],
  ["text", /^(list_mods|list_catalogue|mods_safety_status|resume_mod|repair_mod)$/],
  ["why", /meeting|map|place_list|focus|look|assistant|plan|dictation/],
];

/** What PM's own lists say of a model's licence, in a line: the licence itself stays as it is. */
const LICENCE: ReadonlySet<string> = new Set(["summary"]);

/** What a mod's maker writes in its manifest, by the names PM's page gets it under. */
const OF_MOD = new Set(
  "name description why title body navTab calendarOverlay focusPanel assistantThings".split(" "),
);

/** Only these are translated here: PM can't speak for a mod somebody else made, and a name of theirs that
 *  happens to be one of ours stays theirs. */
const isAtlasMod = (fields: Record<string, unknown>) =>
  typeof fields.id === "string" &&
  fields.id.startsWith("atlas.") &&
  (fields.tier === undefined || fields.tier === "first");

function sayOfMod(value: unknown) {
  if (Array.isArray(value)) value.forEach(sayOfMod);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  const fields = value as Record<string, unknown>;
  for (const [name, held] of Object.entries(fields)) {
    if (typeof held !== "string") sayOfMod(held);
    // An older or newer version of the mod may word it differently, and then it stays English.
    else if (OF_MOD.has(name)) fields[name] = modTexts[held] || held;
  }
}

/** What Rust says in the answer to `asked`, a command or an event, put into PM's language in place, before
 *  anything reads it. */
export function saidIn<T>(asked: string, answer: T): T {
  if (appLanguage() === "en") return answer;
  if (typeof answer === "string")
    return (/_series_summary$/.test(asked) ? said(answer) : answer) as T;
  walk(
    answer,
    new Set(RUSTS_HERE.filter(([, where]) => where.test(asked)).map(([field]) => field)),
  );
  return answer;
}

function walk(value: unknown, here: ReadonlySet<string>) {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return;
  if (Array.isArray(value)) {
    // A long list of plain values, such as a picture's bytes, holds none.
    if (typeof value[0] === "object") for (const one of value) walk(one, here);
    return;
  }
  const fields = value as Record<string, unknown>;
  if (isAtlasMod(fields)) sayOfMod(fields);
  for (const [name, held] of Object.entries(fields)) {
    if (name === "licence") walk(held, LICENCE);
    else if (!RUSTS.has(name) && !here.has(name)) walk(held, here);
    else if (typeof held === "string") {
      // `notes` as one text is what the person wrote about somebody; as a list it is PM's remarks.
      if (name !== "notes") fields[name] = said(held);
    } else if (Array.isArray(held) && held.every((one) => typeof one === "string"))
      fields[name] = held.map((one) => said(one));
    else walk(held, here);
  }
}
