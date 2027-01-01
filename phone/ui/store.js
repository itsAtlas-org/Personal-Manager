// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is on the screens, and where it comes from: PM's engine has the accounts, the events, the mails and
// the tasks, and the page keeps a copy of what it shows. How the page is set up, and the quick notes, are
// the phone's own (src-tauri/src/phone/kept.rs).

import { call, on, phone, why, zone } from "./engine.js";
import { folderEnd } from "./folders.js";
import { differ, noteOf, own, says, take } from "./cards.js";
import {
  TODAY,
  dayOf,
  firstOf,
  fromIso,
  hm,
  hourOf,
  isoDay,
  long,
  moment,
  month,
  short,
  monthNo,
  stamp,
  wheel,
  year,
} from "./days.js";

/** Draw again soon. `app.js` puts the real one here. */
export const app = {};
for (const what of ["draw", "say", "events", "press", "put"]) app[what] = () => {};

/** What the person chose, kept in PM's store. */
const KEPT = {
  look: "daybook",
  scheme: {},
  mode: "Phone",
  size: "Default",
  on: { lock: 0, code: "", "al-mail": 0, "al-ev": 1, high: 0 },
  sw: { r: "file", l: "archive" },
  bar: ["Focus", "Calendar", "Mail", "Pinboard", "Menu"],
  view: "ThreeDays",
  hh: 44,
  zone: "",
  /** Reminders set by hand for events PM can't change, by the event. */
  rem: {},
  /** What an account is called here, and its colour. */
  names: {},
  /** Calendars that are hidden on this phone. */
  hidden: {},
  /** Folders whose inside is shown, by account and name. */
  folds: {},
  /** Folders mail was put in lately, by account. */
  lately: {},
  /** The calendar new events went to last. */
  into: "",
  /** PM asks who is there after so many minutes away. */
  again: 1,
  ready: 0,
  hint: 0,
};

export const S = {
  ...structuredClone(KEPT),
  scr: "",
  arg: "",
  stack: [],
  sheet: null,
  toast: null,
  day: TODAY,
  box: "all",
  accounts: [],
  calendars: [],
  tasks: [],
  notes: [],
  drafts: [],
  lists: { you: 0, others: 0, newsletters: 0 },
  draft: null,
  ev: null,
  speak: null,
  q: "",
  qf: "All",
  found: { q: "", mail: [], events: [], people: [] },
  find: "",
  who: { q: "", list: [] },
  /** Everybody, once they were asked for, and the words looked for among them. */
  people: null,
  pq: "",
  pfound: null,
  task: { t: "", day: "Today" },
  phone: {},
  code: null,
  /** Every project with its status and milestones, once they were asked for. */
  projects: null,
  /** Tasks that were set aside. */
  aside: [],
  pnew: "",
  signing: null,
  form: { id: "", secret: "", apple: "", pass: "", ai: "" },
  /** PM's assistant: what was asked and answered, what waits for a yes, and its settings (talk.js, ai.js). */
  as: {
    sw: null,
    ai: null,
    keys: {},
    talk: { exchanges: [], running: null },
    busy: "",
    words: "",
    note: "",
    txt: "",
    pend: null,
    plan: null,
    waits: [],
    log: null,
  },
  help: { txt: "", busy: 0, said: "" },
  /** "Only my voice": how it stands, the sentence that is read now (voice.js), and words that may be another's. */
  voice: null,
  lesson: null,
  left: null,
  /** The mailbox of an account, or nothing when it has no mail. */
  mailOf: (k) => ACC[k].mail,
  fresh: 1,
};

// --- what the phone keeps -------------------------------------------------------------------------

let saving;
/** Write the person's choices down, a moment after the last of them. */
export function remember() {
  clearTimeout(saving);
  saving = setTimeout(() => {
    const ui = Object.fromEntries(Object.keys(KEPT).map((k) => [k, S[k]]));
    call("phone_keep", { key: "ui", value: JSON.stringify(ui) }).catch((e) => app.say(why(e)));
  }, 300);
}

export async function recall() {
  for (const [key, value] of await call("phone_kept")) {
    try {
      const it = JSON.parse(value);
      if (key !== "ui") continue;
      for (const k of Object.keys(KEPT)) {
        if (it[k] === undefined) continue;
        const plain = KEPT[k] && typeof KEPT[k] === "object" && !Array.isArray(KEPT[k]);
        S[k] = plain ? { ...KEPT[k], ...it[k] } : it[k];
      }
    } catch {
      // A row that can't be read is left alone, never overwritten.
    }
  }
  await loadBoard();
}

/** The Pinboard as the engine has it, with what was changed here a moment ago. */
export async function loadBoard() {
  const cards = await tell(() => call("phone_board"));
  const here = new Map(S.notes.map((n) => [n.id, n]));
  const notes = cards.map((c) => {
    const n = here.get(c.id);
    here.delete(c.id);
    return n ? take(n, c) : noteOf(c);
  });
  // One that was made here while the engine was asked. Any other was deleted on the other device.
  for (const n of here.values()) if (!n.said || n.was) notes.push(n);
  S.notes = notes.sort(byPlace);
  if (!notes.some((n) => n.k === "dates" && n.project)) return;
  const all = await call("list_all_milestones").catch(() => []);
  for (const n of notes)
    if (n.k === "dates" && n.project)
      n.dates = all
        .filter((m) => m.project_name === n.project)
        .map((m) => [m.due_date, m.label])
        .sort(([a], [b]) => ((a ?? "9") < (b ?? "9") ? -1 : 1));
}

/** Where a note stands: where it was put by hand, else by when it was changed last, the newest first. */
const place = (n) => n.pos ?? n.at;
export const byPlace = (a, b) => place(b) - place(a) || (a.spot ?? 0) - (b.spot ?? 0);
/** Put `n` between two others of the board, `over` and `below`; either may be missing at an end. */
export function putBetween(n, over, below) {
  n.pos =
    over && below
      ? (place(over) + place(below)) / 2
      : over
        ? place(over) - 1000
        : below
          ? Math.max(Date.now(), place(below) + 1000)
          : n.pos;
  S.notes.sort(byPlace);
}

const noteTimers = new Map();
/** What the engine is told of the board goes one after the other, in the order it was done. */
let told = Promise.resolve();
const tell = (what) => (told = told.then(what, what));
/** Keep a note. While somebody types, that is once in half a second. `same`: its words didn't change. */
export function keepNote(n, now = false, same = false) {
  if (!same) {
    n.at = Date.now();
    delete n.then;
  }
  clearTimeout(noteTimers.get(n.id));
  const write = () => {
    noteTimers.delete(n.id);
    if (S.notes.includes(n)) tell(() => tellNote(n)).catch((e) => app.say(why(e), { icon: "x" }));
  };
  if (now) write();
  else noteTimers.set(n.id, setTimeout(write, 500));
}
/** Only what changed since the last time, so that what changed on the other device isn't overwritten. */
async function tellNote(n) {
  const said = says(n),
    mine = JSON.stringify(own(n));
  if (n.was) {
    await call("phone_card_back", { id: n.id, was: n.was });
    delete n.was;
  }
  let card = differ(said, n.said);
  if (!n.said) card = { ...card, kind: n.k === "folder" ? "folder" : "note" };
  if (!card && mine === n.mine) return;
  // The recording its words are from, for the engine to judge the voice in it. Once.
  const { take } = n;
  delete n.take;
  await call("phone_card", {
    id: n.id,
    card,
    own: mine === n.mine ? null : JSON.parse(mine),
    ...(take ? { take } : {}),
  });
  Object.assign(n, { said, mine });
}
/**
 * The person has unlocked PM. What PM knows to be in their voice waits no longer, and nor does `spoke`, the note
 * right before that, unless it was clearly another voice.
 */
export async function proven(spoke = null) {
  if (!S.notes.some((n) => n.wait)) return;
  await tell(() => call("phone_voice_mine", { spoke }));
  await loadBoard();
  app.draw();
}
export const noteById = (id) => S.notes.find((n) => n.id === id);
export const dropNote = (n) => {
  clearTimeout(noteTimers.get(n.id));
  noteTimers.delete(n.id);
  return tell(async () => {
    // For "Undo": the whole card, also what this page has no name for.
    n.was = (await call("phone_card_gone", { id: n.id })) ?? undefined;
    delete n.mine;
    if (!n.was) delete n.said;
  });
};

// --- accounts -------------------------------------------------------------------------------------

const COLOURS = ["#b87420", "#8a63d2", "#2f9468", "#2a6bb0", "#c52a45", "#5f7a1f", "#a34d8f"];
export const ACCOUNT_COLOURS = COLOURS;
const known = {};
/** An account by its address: `n` its name, `c` its colour, `mail` its mailbox, `cal` its calendars'. */
export const ACC = new Proxy(known, {
  get: (all, k) => all[k] ?? { k, n: "Calendar", c: "#5f6470", address: "" },
});
const POSTS = /^(gmail|googlemail|icloud|me|mac|outlook|hotmail|live|gmx|web|yahoo|proton)\./;

let mailboxes = [];
let overview = null;
export const mailbox = (sourceId) => mailboxes.find((m) => m.source_id === sourceId);
export const calendarOf = (id) => S.calendars.find((c) => c.id === id);
export const editable = (c) =>
  !!c &&
  overview?.editing[c.source_id] === "on" &&
  ["owner", "writer"].includes(c.access_role ?? "owner");
/** The calendars an event can go in, the account's own first. */
export const intoCalendars = () =>
  S.calendars
    .filter((c) => c.selected && editable(c))
    .sort(
      (a, b) => S.accounts.indexOf(a.a) - S.accounts.indexOf(b.a) || b.is_primary - a.is_primary,
    );
export const autoMeet = (c) => !!overview?.auto_meet?.[c?.source_id];

function name(address, all) {
  const [who, host = ""] = address.split("@");
  if (POSTS.test(host)) return who;
  const short = host.split(".")[0];
  const kin = all.filter((a) => a.split("@")[1] === host).length;
  return kin > 1 || !short ? who : short[0].toUpperCase() + short.slice(1);
}

export async function loadAccounts() {
  const [mail, cal] = await Promise.all([call("mail_overview"), call("calendar_overview")]);
  mailboxes = mail;
  overview = cal;
  S.google = cal.google_client_configured;
  const at = new Map();
  const add = (address, what) => at.set(address, { ...at.get(address), ...what });
  for (const m of mail) add(m.address.toLowerCase(), { address: m.address, mail: m });
  for (const c of cal.accounts) {
    const address = c.email ?? c.label;
    add(address.toLowerCase(), { address, cal: c });
  }
  const keys = [...at.keys()];
  for (const k of Object.keys(known)) delete known[k];
  keys.forEach((k, i) => {
    const own = S.names[k] ?? {};
    known[k] = {
      k,
      ...at.get(k),
      n: own.n || name(k, keys),
      c: own.c || COLOURS[i % COLOURS.length],
    };
  });
  S.accounts = keys;
  const byCal = Object.fromEntries(keys.map((k) => [known[k].cal?.id, k]));
  S.calendars = cal.calendars.map((c) => ({ ...c, a: byCal[c.source_id] ?? "" }));
  if (S.accounts.includes(S.box) === false && S.box.includes("@")) S.box = "all";
}

/** Why an account doesn't work at the moment, in words; "" when it does. */
export function trouble(k) {
  const a = ACC[k];
  if (a.mail?.needs_reconnect) return "Needs a new sign-in";
  if (a.mail?.live.error) return a.mail.live.error;
  if (a.cal?.state === "error") return "The calendar couldn’t be read";
  if (a.mail?.live.offline || a.cal?.state === "unreachable") return "Offline";
  return "";
}
/** How far the first copy of the mail is, in words. */
export function copying() {
  const now = mailboxes.flatMap((m) => (m.live.reading && m.live.copying ? [m.live.copying] : []));
  const of = now.reduce((n, c) => n + c.of, 0);
  const have = now.reduce((n, c) => n + c.have, 0);
  return of > have ? `${have.toLocaleString("en-GB")} of ${of.toLocaleString("en-GB")} mails` : "";
}

// --- the calendar ---------------------------------------------------------------------------------

/** Every event that was read, by PM's id. */
const events = new Map();
/** The pieces of them on each day: `{id, s, e, …}`, and the ones that last days. */
let days = new Map();
export let lasting = [];
const had = new Set();
const PEOPLE = { accepted: "going", declined: "can’t come", tentative: "maybe" };

function shape(raw) {
  const cal = calendarOf(raw.calendar_id);
  const start = raw.all_day ? null : new Date(raw.start);
  const end = raw.all_day ? null : new Date(raw.end ?? raw.start);
  const first = raw.all_day ? fromIso(raw.start) : dayOf(start);
  // The day an all-day event ends on is the one after its last.
  const last = raw.all_day ? Math.max(first, fromIso(raw.end ?? raw.start) - 1) : dayOf(end);
  const people = raw.attendees ?? [];
  const mine = people.find((p) => p.self);
  return {
    id: raw.id,
    raw,
    n: raw.summary || "(No title)",
    a: cal?.a ?? "",
    c: cal?.color ?? ACC[cal?.a ?? ""].c,
    cal: raw.calendar_id,
    w: raw.location ?? "",
    call: raw.conference_url ?? "",
    note: raw.description ?? "",
    all: raw.all_day || (end - start) / 36e5 >= 24 ? 1 : 0,
    day: first,
    to: last,
    s: raw.all_day ? 0 : hourOf(start),
    e: raw.all_day ? 24 : hourOf(start) + Math.max(0, (end - start) / 36e5),
    ppl: people.map((p) => ({
      n: p.self ? "You" : p.name || p.email || "Someone",
      m: p.email ?? "",
      s: p.organizer && !p.response ? "asked you" : (PEOPLE[p.response] ?? "no answer yet"),
      self: p.self,
    })),
    mine: mine ? (PEOPLE[mine.response] ?? "") : null,
    no: mine?.response === "declined",
    off: raw.status === "cancelled",
  };
}

function index() {
  days = new Map();
  lasting = [];
  const put = (n, e) => (days.has(n) ? days.get(n).push(e) : days.set(n, [e]));
  for (const e of events.values()) {
    if (e.off) continue;
    if (e.all) lasting.push(e);
    else {
      put(e.day, { ...e, ev: e });
      // What goes on after midnight stands on the next day too.
      if (e.e > 24) put(e.day + 1, { ...e, ev: e, day: e.day + 1, s: 0, e: e.e - 24, from: 1 });
    }
  }
  lasting.sort((a, b) => a.day - b.day || b.to - a.to || (a.n < b.n ? -1 : 1));
  for (const list of days.values()) list.sort((a, b) => a.s - b.s || b.e - a.e);
}

const visible = (e) => !e.no && calendarOf(e.cal)?.selected && !S.hidden[e.cal];
/** What is on a day and not hidden, the ones that last all day first. */
export const eventsOn = (n) => [
  ...lasting.filter((e) => e.day <= n && e.to >= n && visible(e)),
  ...(days.get(n) ?? []).filter(visible),
];
export const lastingIn = (a, z) => lasting.filter((e) => e.day <= z && e.to >= a && visible(e));
export const E1 = (id) => events.get(id);

const monthKey = (n) => year(n) * 12 + monthNo(n);
/** An answer that comes in changes nothing but this: what was read of these months. */
async function readMonths(a, z) {
  const [from, to] = [firstOf(a), firstOf(z, 1)];
  const found = await call("list_all_calendar_events", {
    from: `${isoDay(from - 1)}T00:00:00Z`,
    to: `${isoDay(to + 1)}T00:00:00Z`,
    uid: null,
  });
  for (const [id, e] of events) if (e.to >= from && e.day < to) events.delete(id);
  for (const raw of found) events.set(raw.id, shape(raw));
  index();
}
const fetched = new Set();
/** Have the events from day `a` to day `z`, and draw them once they are there. */
export async function wantDays(a, z) {
  const missing = [];
  for (let n = firstOf(a); n <= z; n = firstOf(n, 1)) if (!had.has(monthKey(n))) missing.push(n);
  if (!missing.length || !overview) return;
  for (const n of missing) had.add(monthKey(n));
  try {
    await readMonths(missing[0], missing.at(-1));
    app.events();
    // PM keeps the months around today up to date by itself. Others are fetched when they are looked at.
    const [first, last] = [fromIso(overview.mirror_start), fromIso(overview.mirror_end)];
    const far = missing.filter((n) => (n < first || firstOf(n, 1) > last) && !fetched.has(n));
    if (!far.length || !S.calendars.length) return;
    for (const n of far) fetched.add(n);
    await call("load_calendar_months", {
      from: `${isoDay(far[0])}T00:00:00Z`,
      to: `${isoDay(firstOf(far.at(-1), 1))}T00:00:00Z`,
    });
    await readMonths(far[0], far.at(-1));
    app.events();
  } catch (e) {
    for (const n of missing) if (!fetched.has(n)) had.delete(monthKey(n));
    console.warn(why(e));
  }
}
let again;
let eventsRead = 0;
/** The calendars changed: read all months again that were read before. A first sync tells of each calendar
 *  by itself, so `seldom` lets a moment pass between two times. */
export function reloadEvents(seldom = false) {
  clearTimeout(again);
  const wait = !seldom ? 120 : Math.max(120, eventsRead + 2500 - Date.now());
  again = setTimeout(async () => {
    if (!had.size) return;
    eventsRead = Date.now();
    const all = [...had].sort((a, b) => a - b);
    const day = (k) =>
      firstOf(fromIso(`${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}-01`));
    try {
      await readMonths(day(all[0]), day(all.at(-1)));
      app.events();
      remindAll();
    } catch (e) {
      console.warn(why(e));
    }
  }, wait);
}
/** Show a change at once, before the calendar's owner has said yes to it. */
export function pretend(id, change) {
  const e = events.get(id);
  if (!e) return () => {};
  if (change) events.set(id, { ...e, ...change });
  else events.delete(id);
  index();
  app.events();
  return () => {
    events.set(id, e);
    index();
    app.events();
  };
}

/** The notifications a calendar gives each of its events that sets none of its own. */
export const usual = (cal) =>
  (calendarOf(cal)?.default_reminders ?? [])
    .filter((r) => r.method === "popup")
    .map((r) => r.minutes)
    .sort((a, b) => a - b);
/**
 * How many minutes before an event PM reminds of it: what was chosen for it on this phone, else what the
 * event says (src-tauri/src/calendar_alarms.rs), else its calendar. A calendar's own are for events with a
 * time; Google doesn't tell those it has for whole days.
 */
export function minutesFor(e) {
  const own = S.rem[e.raw.uid ?? e.id] ?? S.rem[e.id];
  if (own !== undefined) return own < 0 ? [] : [own];
  return e.raw.alarms ?? (e.raw.all_day ? [] : usual(e.cal));
}
/** The events that aren't over yet, for `days` days, in order. The same one in two calendars is one. */
export function comingEvents(days) {
  const had = new Set();
  const now = Date.now();
  return [...events.values()]
    .filter((e) => {
      const over = e.all ? e.to < TODAY : new Date(e.raw.end ?? e.raw.start) <= now;
      const same = `${e.raw.uid ?? e.id} ${e.day} ${e.s}`;
      if (e.off || over || e.day > TODAY + days || !visible(e) || had.has(same)) return false;
      had.add(same);
      return true;
    })
    .sort((a, b) => Math.max(a.day, TODAY) - Math.max(b.day, TODAY) || b.all - a.all || a.s - b.s);
}
/** Hand Android the reminders of the next weeks. */
export function remindAll() {
  app.home();
  if (!S.ready) return;
  const list = [];
  // The same event in two calendars rings once.
  const rung = new Set();
  if (S.on["al-ev"]) {
    for (const e of events.values()) {
      if (e.off || e.day < TODAY || e.day > TODAY + 28 || !visible(e)) continue;
      const from = e.all
        ? long(e.day)
        : `${e.day === TODAY ? "" : `${long(e.day)}, `}${hm(e.s)} to ${hm(e.e)}`;
      for (const before of minutesFor(e)) {
        const at = moment(e.day, e.s).getTime() - before * 6e4;
        const same = `${e.raw.uid ?? e.id} ${at}`;
        if (at < Date.now() || rung.has(same)) continue;
        rung.add(same);
        list.push({ id: e.id, at, title: e.n, text: from + (e.w ? `, ${e.w}` : "") });
      }
    }
    for (const n of S.notes) {
      if (!n.rem || n.rem < Date.now()) continue;
      list.push({ id: `note.${n.id}`, at: n.rem, title: noteName(n), text: "From your Pinboard" });
    }
  }
  phone("remind", { list: list.sort((a, b) => a.at - b.at).slice(0, 200) }).catch((e) =>
    console.warn(why(e)),
  );
}
export const noteName = (n) =>
  n.h ||
  (n.k === "tasks" ? n.project || "All tasks" : n.k === "dates" ? n.project || "Dates" : "") ||
  n.txt ||
  n.items?.[0]?.[0] ||
  "A note";

// --- mail -----------------------------------------------------------------------------------------

const mails = new Map();
/** What was read of each list: `ids`, and where the next page begins. */
export const boxes = new Map();
export const M1 = (id) => mails.get(+id);
const PAGE = 60;

export const folderOf = (m, role) => mailbox(m.a)?.folders.find((f) => f.role === role);
/** Where a mail goes to be out of the inbox: Gmail has no folder for that, only All mail. */
export const archiveOf = (m) => folderOf(m, mailbox(m.a)?.provider === "gmail" ? "all" : "archive");
export const placesFor = (sourceId) =>
  (mailbox(sourceId)?.folders ?? []).filter((f) => f.role === "other" || f.role === "archive");
export const folderById = (id) => {
  for (const m of mailboxes) for (const f of m.folders) if (f.id === +id) return { ...f, box: m };
  return null;
};
const inboxOf = (k) => ACC[k].mail?.folders.find((f) => f.role === "inbox");

const ROLES = { Sent: "sent", Archive: "archive", All: "all", Spam: "junk" };
const LISTS = {
  all: "All inboxes",
  you: "Waiting on you",
  others: "Waiting on others",
  news: "Newsletters",
  Flagged: "Starred",
  All: "All mail",
};
export const boxName = (b) =>
  LISTS[b] ??
  (b.includes("@") ? ACC[b].n : b.startsWith("f") ? folderById(b.slice(1))?.name : b) ??
  b;
function scopeOf(b) {
  if (b === "all") return { kind: "inboxes" };
  if (b === "you" || b === "others") return { kind: "waiting", list: b };
  if (b === "news") return { kind: "newsletters" };
  if (b === "Flagged") return { kind: "flagged" };
  if (ROLES[b]) return { kind: "role", role: ROLES[b] };
  return { kind: "folder", id: b.includes("@") ? (inboxOf(b)?.id ?? -1) : +b.slice(1) };
}

const FACES = [
  "#8aa0b8",
  "#d59a8c",
  "#a9a6cc",
  "#8fb7b3",
  "#a9b98a",
  "#c3a6c9",
  "#b5c49c",
  "#d0b07a",
];
export const faceOf = (s) => {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FACES[h % FACES.length];
};
export const initials = (s) => {
  const w = s
    .replace(/[^\p{L}\p{N}\s@.-]/gu, "")
    .split(/[\s@.-]+/)
    .filter(Boolean);
  return ((w[0]?.[0] ?? "?") + (w.length > 1 ? w[1][0] : "")).toUpperCase();
};
const ACCOUNT = (sourceId) => S.accounts.find((k) => ACC[k].mail?.source_id === sourceId) ?? "";

/** Keep a mail that came from somewhere else than a list. */
export function putMail(r) {
  const m = mailShape(r);
  mails.set(m.id, m);
  return m;
}
export function mailShape(r) {
  const mine = r.to.length > 0;
  const who = mine ? r.to[0] : r.from;
  const called = who.name || who.address || "Unknown sender";
  const all = [r, ...(r.rest ?? [])];
  const was = mails.get(r.id);
  return {
    id: r.id,
    a: r.source_id,
    k: ACCOUNT(r.source_id),
    ids: all.map((x) => x.id),
    ini: initials(called),
    c: faceOf(who.address || called),
    n: mine ? `To ${called}${r.to.length > 1 ? ` and ${r.to.length - 1} more` : ""}` : called,
    from: r.from,
    s: r.subject || "(no subject)",
    x: r.snippet,
    at: r.received_at,
    t: stamp(r.received_at),
    when: wheel(r.received_at),
    u: all.some((x) => x.unread) ? 1 : 0,
    star: r.flagged,
    many: all.length,
    files: r.files,
    folder: r.folder,
    to: was?.to ?? null,
    likely: was?.likely ?? [],
    full: was?.full,
  };
}

let guessing = Promise.resolve();
/** Ask PM where these mails would go. It learned that from where mail like them went. */
function guess(list, then) {
  const ids = list.map((m) => m.id);
  guessing = guessing.then(async () => {
    try {
      const all = await call("expected_mail_folders", { ids });
      let some = false;
      for (const id of ids) {
        const [m, x] = [mails.get(id), all[id]];
        if (!m || !x) continue;
        const f = x.guess && folderById(x.guess.folder);
        const to = f
          ? { id: f.id, name: folderEnd(f.name), own: x.guess.own, like: x.guess.like }
          : null;
        some ||= to?.id !== m.to?.id;
        m.to = to;
        m.likely = x.likely;
      }
      if (some) then();
    } catch (e) {
      console.warn(why(e));
    }
  });
}
/** `Work/Clients` is `Clients` on a small screen. */
export { folderEnd };

const asking = new Map();
/** Read a list again from its start, as far as it was read before; or, with `more`, its next page. */
export async function loadBox(b, more = false) {
  if (asking.get(b)) return void (more || asking.set(b, "again"));
  const have = boxes.get(b);
  if (more && !have?.next) return;
  asking.set(b, "now");
  try {
    const rows = [];
    let after = more ? have.next : null;
    const goal = more ? 1 : Math.max(1, Math.min(have?.ids.length ?? 1, 600));
    do {
      const page = await call("list_mail", {
        wanted: { scope: scopeOf(b), stacked: true, unread_only: false, after },
      });
      rows.push(...page.rows);
      after = page.next;
    } while (after && rows.length < goal);
    const list = rows.map(mailShape);
    for (const m of list) mails.set(m.id, m);
    const ids = list.map((m) => m.id);
    boxes.set(b, { ids: more ? [...new Set([...have.ids, ...ids])] : ids, next: after });
    if (b === S.box) app.draw();
    const open = b === "all" || b.includes("@") || !["Sent", "Spam", "others"].includes(b);
    for (let i = 0; open && i < list.length; i += PAGE)
      guess(list.slice(i, i + PAGE), () => app.draw());
  } catch (e) {
    boxes.set(b, { ids: have?.ids ?? [], next: null, wrong: why(e) });
    app.draw();
  } finally {
    const once = asking.get(b) === "again";
    asking.delete(b);
    if (once) loadBox(b);
  }
}
export const mailsIn = (b) => (boxes.get(b)?.ids ?? []).map((id) => mails.get(id)).filter(Boolean);
export const unreadIn = (k) => inboxOf(k)?.unread ?? 0;

/** Take mails out of the lists on screen at once. Gives back how to put them there again. */
export function takeOut(m) {
  const was = [...boxes].map(([b, x]) => [b, { ...x, ids: [...x.ids] }]);
  for (const x of boxes.values()) x.ids = x.ids.filter((id) => id !== m.id);
  return () => {
    for (const [b, x] of was) boxes.set(b, x);
  };
}

export async function loadLists() {
  [S.lists, S.drafts, S.mail] = await Promise.all([
    call("mail_lists"),
    call("mail_drafts"),
    call("phone_mail_today"),
  ]);
}
export async function loadTasks() {
  const all = await call("list_tasks", { project: null });
  const open = all
    .filter((t) => t.status !== "done" && !t.project_archived)
    .map((t) => ({
      id: t.id,
      t: t.title,
      due: dueOf(t),
      day: t.effective_deadline ?? t.do_start,
      project: t.project_name ?? undefined,
      raw: t,
    }));
  S.tasks = open.filter((x) => !x.raw.parked);
  S.aside = open.filter((x) => x.raw.parked);
}
export async function loadProjects() {
  const all = await call("list_project_overviews");
  // What no project was named for isn't one.
  S.projects = all.filter((x) => x.name.toLowerCase() !== "unsorted");
}
/** A date as it is said beside something that is due: "2 days late", "tomorrow", "Friday", "3 Mar". */
export function said(day) {
  const n = fromIso(day);
  return n < TODAY
    ? `${TODAY - n} day${TODAY - n > 1 ? "s" : ""} late`
    : n === TODAY
      ? "today"
      : n === TODAY + 1
        ? "tomorrow"
        : n < TODAY + 7
          ? long(n).split(" ")[0]
          : short(n);
}
function dueOf(t) {
  const by = t.effective_deadline ?? t.deadline;
  const day = by ?? t.do_end ?? t.do_start;
  if (!day) return "";
  return by && fromIso(day) > TODAY + 1 ? `by ${said(day)}` : said(day);
}

// --- keeping up -----------------------------------------------------------------------------------

/** Look for what is new, everywhere. */
/** While the calendar is on the screen: whether anything changed there. A few words for each calendar. */
export const lookAtCalendar = () =>
  S.accounts.some((k) => ACC[k].cal?.provider === "google") &&
  call("check_google_calendars").catch((e) => console.warn(why(e)));
export const lookAgain = () =>
  Promise.allSettled([
    call("sync_mail_if_due"),
    S.accounts.some((k) => ACC[k].cal?.provider === "google") && call("check_google_calendars"),
    S.accounts.some((k) => ACC[k].cal?.provider === "icloud") && call("check_icloud_calendars"),
  ]);

/** Which accounts Android stays connected to, so that new mail comes at once. */
export const watchThem = () =>
  phone("watch", {
    list: S.on["al-mail"]
      ? S.accounts
          .filter(
            (k) => S.on[`away-${k}`] !== 0 && ["gmail", "icloud"].includes(ACC[k].mail?.provider),
          )
          .map((k) => ({ kind: ACC[k].mail.provider, account: ACC[k].mail.address }))
      : [],
  });

let mailTimer;
let mailRead = 0;
let mailDue = 0;
/** While old mail is being copied the engine says so many times a minute, and each time all that is on
 *  screen is read anew. So not more often than somebody can follow, and seldom where no mail is seen. */
export function mailChanged() {
  const gap = ["Main", "Read", "Focus"].includes(S.scr) ? 3000 : 15000;
  const due = Math.max(Date.now() + 350, mailRead + gap);
  if (mailDue && mailDue <= due) return;
  clearTimeout(mailTimer);
  mailDue = due;
  mailTimer = setTimeout(async () => {
    mailDue = 0;
    mailRead = Date.now();
    try {
      await Promise.all([loadAccounts(), loadLists()]);
      await loadBox(S.box);
      if (S.box !== "you") await loadBox("you");
      app.draw();
    } catch (e) {
      console.warn(why(e));
    }
  }, due - Date.now());
}

/** Mail comes on screen: what waited is read now. */
export const mailSeen = () => mailDue && mailChanged();

export async function reloadAll() {
  await loadAccounts();
  had.clear();
  await Promise.allSettled([
    loadLists(),
    loadTasks(),
    loadProjects(),
    loadBox(S.box),
    loadBox("you"),
    wantDays(TODAY - 40, TODAY + 75),
  ]);
  app.draw();
  remindAll();
}

/** `first` is called as soon as there is something to show. */
export async function start(first) {
  await recall();
  first();
  await call("follow_time_zone", { device: zone() }).catch((e) => console.warn(why(e)));
  await on("mail://changed", mailChanged);
  await on("calendar://synced", async () => {
    await loadAccounts().catch(() => {});
    reloadEvents(true);
  });
  await on("calendar://write-outcome", () => reloadEvents());
  // The other device's changes, and nothing of what was done here.
  await on("phone://board", () => loadBoard().then(() => app.draw()));
  await on("tasks://changed", () => {
    // One that was just ticked here stays for a moment, and the list is read after that (`tickTask`).
    if (!S.tasks.some((x) => x.done)) loadTasks().then(() => app.draw());
    loadProjects().then(() => app.draw());
  });
  // The other device's change to a project or a milestone.
  await on("calendar://projects-changed", () => loadProjects().then(() => app.draw()));
  await reloadAll();
  lookAgain();
}
