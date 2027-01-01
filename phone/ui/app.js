// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Runs the page: which screen is open, what a press does, what comes from outside, and the lock. The
// screens are in mail.js, calendar.js, focus.js, notes.js and settings.js; fingers are in touch.js.
import { SCHEMES, act, css, d, esc, ic, look, mix, sheet } from "./look.js";
import { view } from "./view.js";
import { DO, M, V } from "./parts.js";
import { TODAY, tick } from "./days.js";
import { call, on, phone, sentAway, why } from "./engine.js";
import { morph } from "./morph.js";
import { draftFor, fillMails, fillPaper, freshMail, lookPeople, openMail } from "./mail.js";
import {
  VIEWN,
  daysIn,
  evNow,
  fillHours,
  fillMonth,
  hoursApi,
  jumpTo,
  newEvent,
  unasked,
} from "./calendar.js";
import { deaf, enough, leaveNote, listen, newNote, outOfSight } from "./notes.js";
import { loadLeft, signOpen } from "./settings.js";
import { askCode, byPhone, guarded, heardOfCode, patterns, typeCode } from "./lock.js";
import { wave } from "./wave.js";
import { heardOfHealth, openHealth } from "./health.js";
import { openContacts, openPerson, startContacts, startEdit } from "./contacts.js";
import { rest, scans, startLink } from "./link.js";
import { tellHome } from "./home.js";
import { openPile, openRules, openTidy, tidyAgain } from "./tidy.js";
import { openProject, startStone, startTask } from "./projects.js";
import { startAi } from "./ai.js";
import { openChanged, startHelp, startTalk } from "./talk.js";
import { endLesson, loadVoice } from "./voice.js";
import "./focus.js";
import "./fonts.js";
import {
  E1,
  S,
  app,
  eventsOn,
  loadAccounts,
  loadTasks,
  lookAgain,
  lookAtCalendar,
  mailSeen,
  ACC,
  proven,
  remember,
  remindAll,
  start,
  wantDays,
  watchThem,
} from "./store.js";
import { typing } from "./typing.js";
import { cards, pulls, touch } from "./touch.js";

const $ = (s) => document.querySelector(s);
const [root, base, over, toast] = ["#phone", "#base", "#over", "#toast"].map($);
const ZOOM = { Small: 0.92, Default: 1, Large: 1.1, XL: 1.2 };
const TABS = [
  "Focus",
  "Main",
  "Day",
  "ThreeDays",
  "Week",
  "Month",
  "Agenda",
  "Notes",
  "Health",
  "Contacts",
  "Projects",
];
const HOURS = ["Day", "ThreeDays", "Week"];
/** Sheets that leave the bar in sight. */
const ABOVE = ["Menu", "BarPick"];

// --- the look -------------------------------------------------------------------------------------

const night = matchMedia("(prefers-color-scheme: dark)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
function modeNow() {
  const h = new Date().getHours();
  const dark = { Dark: true, Phone: night.matches, Daytime: h < 7 || h >= 19 }[S.mode];
  return dark ? "dark" : "light";
}
const scheme = () => {
  const own = S.scheme[S.look];
  return SCHEMES[S.look].some(([id]) => id === own) ? own : SCHEMES[S.look][0][0];
};
const lookNow = () => look(S.look, modeNow(), scheme(), !!S.on.high);

const paint = new CSSStyleSheet();
document.adoptedStyleSheets = [paint];
let painted = null;
function dress(l) {
  if (painted === l) return;
  painted = l;
  tellHome();
  const lines = (x, where) =>
    css(x)
      .replace(/\}(?=[^\n])/g, "}\n")
      .split("\n")
      .map((rule) => {
        const [names, rest] = rule.split(/(?=\{)/);
        return `${names.split(",").map((n) => `${where} ${n}`)}${rest}`;
      })
      .join("\n");
  paint.replaceSync(`${lines(l, "#base")}\n${lines(l.P, "#over")}`);
  const s = document.documentElement.style;
  s.setProperty("--accent", l.t.accent);
  s.setProperty("--ui", l.t.ui);
  s.backgroundColor = l.t.bg;
  s.colorScheme = l.mode;
}

const light = (c) =>
  Number.parseInt(c.slice(1, 3), 16) * 0.3 +
    Number.parseInt(c.slice(3, 5), 16) * 0.59 +
    Number.parseInt(c.slice(5, 7), 16) * 0.11 >
  140;
let bars = "";
/** What lies behind the clock and behind the home bar takes the colour of the screen beside it. */
function edges(l, opts) {
  const t = l.t;
  const tab = !!base.querySelector("nav") && !view.wide;
  const speak = S.scr === "Speak";
  let color = speak
    ? t.hot
    : l.b === "sky"
      ? t.sky0
      : l.b === "daybook" && view.wide
        ? t.panel
        : t.bg;
  let below = speak
    ? t.hot
    : l.b === "sky"
      ? t.sky2
      : tab && ["daybook", "strip"].includes(l.b)
        ? t.panel
        : t.bg;
  if (opts && !opts.clear && !opts.drop && opts.pop == null) {
    color = mix(color, "#10121e", 0.45);
    if (!opts.above) below = view.wide ? mix(below, "#10121e", 0.45) : l.P.t.bg;
  }
  // With a lock, Android's list of open apps shows no picture of PM.
  const cover = guarded();
  const now = color + below + cover;
  if (now === bars) return;
  bars = now;
  phone("bars", { color, light: light(color), below, lightBelow: light(below), cover }).catch(
    () => {},
  );
}

// --- drawing --------------------------------------------------------------------------------------

const places = new Map();
let shown = "";
let above = "";
let queued = false;
let held = 0;

function measure() {
  const z = ZOOM[S.size];
  view.w = root.clientWidth / z;
  view.h = root.clientHeight / z;
  view.wide = view.w >= 600;
  view.short = view.h < 600;
}
const play = (el, name) => {
  if (calm.matches || S.on.saver) return;
  el.classList.remove("push", "pop", "up", "fade");
  void el.offsetWidth;
  el.classList.add(name);
};
const scrollers = () => [...base.querySelectorAll(".scr:not([data-slot=month])")];

/** A field with several lines is as high as its words, also where the WebView can't do that by itself. */
const grows = CSS.supports("field-sizing", "content");
export function grow(host) {
  if (grows) return;
  for (const e of host.querySelectorAll("[data-grow]")) {
    e.style.height = "auto";
    e.style.height = `${e.scrollHeight}px`;
  }
}

function draw(move = "") {
  if (!S.scr) return;
  if (held) {
    queued = true;
    return;
  }
  measure();
  const l = lookNow();
  dress(l);
  root.classList.toggle("still", !!S.on.saver);
  if (S.sheet?.[0] === "Quick" && S.ev) {
    const r = evNow(S);
    S.make = { day: r.day, s: r.s, e: Math.min(24, r.s + r.len) };
  } else S.make = null;

  const key = [S.scr, S.arg, S.scr === "Main" ? S.box : ""].join("|");
  const same = key === shown;
  const z = ZOOM[S.size];
  for (const e of [base, over, toast]) e.style.zoom = z;
  const html = V[S.scr](l, S, S.arg);
  if (same) morph(base, html);
  else {
    if (shown) scrollers().forEach((e, i) => places.set(shown + i, e.scrollTop));
    base.innerHTML = html;
    shown = key;
  }
  for (const slot of base.querySelectorAll("[data-slot]")) {
    const what = slot.dataset.slot;
    if (what === "hours") {
      fillHours(slot, l, z);
      const [at, n] = [hoursApi().at(), daysIn(S.scr)];
      if (!same && (S.day < at || S.day >= at + n)) hoursApi().show(S.day, "instant");
    } else if (what === "month") fillMonth(slot, l);
    else if (what === "mails") fillMails(slot, l);
    else if (what === "paper") fillPaper(slot);
    else if (what === "wave" && !same) wave(slot, slot.dataset.ink, slot.dataset.round);
  }
  scans(base);
  grow(base);
  cards(base);
  pulls(base);
  if (!same) {
    scrollers().forEach((e, i) => {
      e.scrollTop = move === "push" ? 0 : (places.get(key + i) ?? 0);
    });
    if (move && move !== "sheet") play(base, move);
  }

  const nav = base.querySelector("nav");
  const keepsBar = !!nav && ABOVE.includes(S.sheet?.[0]);
  view.bar = nav && !view.wide ? base.clientHeight - nav.offsetTop : 0;
  over.style.clipPath = !keepsBar
    ? ""
    : view.wide
      ? `inset(0 0 0 ${nav.offsetWidth}px)`
      : `inset(0 0 ${view.bar}px 0)`;
  base.classList.toggle("edit", !!nav && editing());

  const made = S.sheet && M[S.sheet[0]]?.(l.P, S, S.sheet[1]);
  const name = made ? S.sheet.join("|") : "";
  if (made) {
    const inner = sheet(l.P, ...made);
    if (name === above) morph(over, inner);
    else {
      const was = over.innerHTML;
      over.innerHTML = inner;
      if (!was) play(over, "up");
      const dates = over.querySelector("[data-dates]");
      if (dates) {
        const at = [...dates.querySelectorAll("[data-month]")];
        const month = at.findLast((x) => +x.dataset.month <= +dates.dataset.dates) ?? at[0];
        dates.scrollTop = month.offsetTop;
      }
      if (name.startsWith("Quick"))
        hoursApi()?.clear(over.querySelector(".sheet").getBoundingClientRect().top);
    }
    grow(over);
  } else if (above) {
    over.replaceChildren();
    over.classList.remove("up");
  }
  above = name;
  base.inert = !!made && !keepsBar;
  const main = base.querySelector("main");
  if (main) main.inert = keepsBar;
  edges(l, made && (made[2] ?? {}));
}

let frame = 0;
function soon() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => draw());
}
export const editing = () => S.sheet?.[0] === "BarPick" || (!S.sheet && S.scr === "Bar");
/** While a finger moves something on the page, nothing is drawn. */
export function hold(on) {
  held = on ? 1 : 0;
  if (!on && queued) {
    queued = false;
    draw();
  }
}

// --- the line at the bottom that says what happened -------------------------------------------------

let hushing;
function hush() {
  clearTimeout(hushing);
  S.toast = null;
  toast.replaceChildren();
}
function say(text, o = {}) {
  if (!text) return;
  hush();
  S.toast = o;
  const l = lookNow();
  const t = l.t;
  // Under a talk stand its questions, which it must not cover.
  const high = S.sheet || S.scr === "Talk";
  toast.style.bottom = high ? "auto" : TABS.includes(S.scr) && view.wide ? "24px" : "80px";
  toast.style.top = high ? "12px" : "";
  toast.innerHTML = d(
    `min-height: 48px; box-sizing: border-box; padding: 3px 5px 3px 16px; display: flex; align-items: center; gap: 10px; background: ${t.ink}; color: ${t.bg}; border-radius: ${l.rCard}; font-family: ${t.ui}; font-size: 15px; font-weight: 500; line-height: 1.35; box-shadow: 0 10px 26px -6px rgba(20,20,40,0.45)`,
    `${ic(o.icon ?? "check", 20, 2.2)}<span style="flex: 1; padding: 8px 10px 8px 0; overflow-wrap: anywhere">${esc(text)}</span>${
      o.act
        ? act(
            l,
            "!undo",
            "min-height: 44px; padding: 0 14px; font-weight: 700; text-decoration: underline; text-underline-offset: 4px",
            esc(o.act),
          )
        : ""
    }`,
  );
  play(toast, "fade");
  hushing = setTimeout(hush, o.time || (o.act ? 10000 : Math.max(3600, text.length * 75)));
}

// --- moving about -----------------------------------------------------------------------------------

/** What is left behind when a screen goes. */
function depart(next, arg) {
  if (S.scr === "Speak") deaf();
  if (S.scr === "Lesson") endLesson();
  // Speaking into an empty note must not take it away.
  if (S.scr === "Note" && !(next === "Speak" && arg === S.arg)) leaveNote(S.arg);
}
function leave(name, arg = "") {
  if (S.locked && name !== "Speak") return toLock();
  arg = `${arg}`;
  const tab = TABS.includes(name);
  if (S.scr !== name || S.arg !== arg) depart(name, arg);
  if (tab) S.stack = [];
  else if ((S.scr !== name || S.arg !== arg) && S.scr && S.scr !== "Speak")
    S.stack.push([S.scr, S.arg]);
  S.more = 0;
  S.scr = name;
  S.arg = arg;
  mailSeen();
  if (VIEWN.includes(name)) {
    S.view = name;
    jumpTo();
    wantDays(S.day - 20, S.day + 50);
    remember();
  }
  return tab ? "fade" : "push";
}
function go(name, arg = "") {
  if (!name) {
    S.sheet = null;
    return "";
  }
  if (S.locked && name !== "Speak") return "";
  if (M[name]) {
    if (name === "Menu" && S.sheet?.[0] === "Menu") return go("");
    if (S.sheet?.[0] === "Ask" && name !== "Ask") unasked();
    S.find = "";
    if (name === "People") {
      S.who = { q: "", list: [] };
      lookPeople();
    }
    if (name === "AccountMore") S.acname = S.names[arg]?.n ?? "";
    if (name === "Notifs") app.status();
    if (name === "Task") DO.focus("ttxt");
    if (name === "NewProject") DO.focus("pname");
    if (name === "Help") startHelp();
    if (name === "AiKey") S.form.ai = S.as.said = "";
    S.sheet = [name, arg];
    return "sheet";
  }
  const quick = S.sheet?.[0] === "Quick";
  S.sheet = null;
  if (name === "Write") return void draftFor("new");
  if (name === "NewEvent") return newEvent();
  if (name === "Speak") {
    if (enough()) return "";
    const move = leave(name, arg || "board");
    listen(arg || "board", quick);
    return move;
  }
  if (name === "Read") {
    openMail(arg);
    if (view.wide && S.scr === "Main") {
      S.pane = +arg;
      S.more = 0;
      return "";
    }
  }
  if (name === "Day" && !arg) name = S.view;
  if (name === "Code") askCode(arg);
  if (["Notifs", "Settings", "Security", "Accounts", "Health"].includes(name)) app.status();
  if (["Security", "Voice"].includes(name)) loadVoice();
  if (name === "Health") openHealth();
  if (name === "Contacts") openContacts();
  if (name === "Person") openPerson(arg);
  if (name === "PersonEdit") startEdit(arg);
  if (name === "Project") openProject(arg);
  if (name === "Tidy") openTidy();
  if (name === "Pile") openPile(arg);
  if (name === "Rules") openRules();
  if (name === "Stone") startStone(arg);
  if (name === "TaskEdit") startTask(arg);
  if (name === "Changed") openChanged();
  if (name === "Talk" && arg) {
    DO.focus("astxt");
    arg = "";
  }
  if (name === "HealthOf") S.hpick = null;
  if (HOURS.includes(name) && !S.hint) {
    S.hint = 1;
    setTimeout(() => {
      if (HOURS.includes(S.scr) && !S.toast && !S.sheet)
        say("Two fingers squeeze the hours. Hold and drag adds an event.", { icon: "cal" });
    }, 700);
  }
  return leave(name, arg);
}
function back() {
  if (S.sheet) {
    const [name] = S.sheet;
    S.sheet = null;
    if (name === "Ask") unasked();
    if (name === "Signing") DO.signstop();
    if (name === "Left") return DO.wasnt();
    if (S.ev && S.scr !== "NewEvent" && ["EvCal"].includes(name)) S.sheet = ["Quick", ""];
    return "";
  }
  if (S.locked && S.scr === "Unlock") return "";
  const to = S.stack.pop() ?? ["Focus", ""];
  depart(...to);
  S.more = 0;
  [S.scr, S.arg] = to;
  if (S.scr === "Read") openMail(S.arg);
  if (S.scr === "Person") openPerson(S.arg);
  return "pop";
}

/** What Android's back gesture does, and the page's own way out of a screen. */
function backwards() {
  if (S.sheet) return back();
  if (S.scr === "Write") return DO.closedraft();
  if (S.scr === "Speak") return DO.spoken("no");
  return back();
}

function press(what) {
  const put = (r) => {
    if (r?.then) return void r.then(put, (e) => say(why(e), { icon: "x" }));
    draw(typeof r === "string" ? r : "");
  };
  if (what === "back") return put(backwards());
  if (what[0] !== "!") {
    const at = `${what}:`.indexOf(":");
    const [name, arg] = [what.slice(0, at), what.slice(at + 1)];
    if (!V[name] && !M[name]) return console.error("no such screen", what);
    return put(go(name, arg));
  }
  let [name, ...args] = what.slice(1).split(":");
  if (!DO[name]) return console.error("nothing to do", what);
  // An event's id has colons of its own. It always comes first, so the first one takes what is too much.
  const many = Math.max(1, DO[name].length);
  if (args.length > many) {
    const last = args.splice(args.length - many + 1);
    args = [args.join(":"), ...last];
  }
  put(DO[name](...args));
}

/**
 * Android's Back: one thing at a time, and `false` once nothing is left to go back to, when Android puts PM
 * aside (MainActivity.kt). Not by way of the page's history: a WebView skips an entry that no finger made.
 */
function away() {
  if (!S.sheet && (!S.stack.length || S.scr === "Unlock")) return false;
  press("back");
  return true;
}

// --- the lock ---------------------------------------------------------------------------------------

const locks = () => S.ready && guarded();
function toLock() {
  S.sheet = null;
  S.stack = [];
  S.scr = "Unlock";
  S.arg = "";
  if (S.code?.to !== "") askCode();
  return "fade";
}
function lock() {
  if (S.locked) return "";
  hush();
  if (S.scr === "Lesson") back();
  if (S.scr === "Speak") {
    // Nobody is cut off while they speak. What lies under it is locked, and that is where it ends.
    const [scr, arg] = S.stack.pop() ?? ["Focus", ""];
    S.locked = { scr, arg, stack: S.stack, sheet: null };
    S.stack = [["Unlock", ""]];
    if (S.code?.to !== "") askCode();
    return "";
  }
  S.locked = { scr: S.scr, arg: S.arg, stack: S.stack, sheet: S.sheet };
  return toLock();
}
/** The question Android has on the screen now, 0 for none, and how many there were. */
let proving = 0;
let asks = 0;
/** PM has asked by itself since it came to the front. */
let greeted = false;
/** Somebody has unlocked PM since it started. */
let proved = false;
async function unlock() {
  const mine = (proving = ++asks);
  try {
    await phone("prove");
  } catch {
    // Another question may have taken this one's place.
    if (proving !== mine) return "";
    proving = 0;
    if (S.after?.what === "speak") {
      S.after = null;
      speakNow();
    } else if (S.locked && S.scr === "Unlock") typeCode();
    return "";
  }
  proving = 0;
  return opened();
}
/**
 * Ask by itself who is there, once each time that PM comes to the front. Whoever puts the question away sees
 * the locked screen, where a note can be spoken and the button asks again.
 */
async function greet() {
  const may = () => S.locked && S.scr === "Unlock" && !document.hidden && !proving && byPhone();
  if (greeted || !may()) return;
  greeted = true;
  const at = Date.now();
  let how = await unlock();
  // Android takes no question while PM is still coming up. Nobody puts one away that quickly.
  if (!how && Date.now() - at < 400) {
    await new Promise((r) => setTimeout(r, 600));
    if (may()) how = await unlock();
  }
  if (how) draw(how);
}
/** Whoever it is may see PM. */
function opened() {
  proved = true;
  S.code = null;
  if (!S.locked) return "";
  Object.assign(S, S.locked);
  S.locked = null;
  if (S.scr === "Code") askCode(S.arg);
  proven().catch((e) => console.warn(why(e)));
  const next = S.after;
  S.after = null;
  if (next) setTimeout(() => comes(next));
  return "fade";
}

// --- what comes from outside --------------------------------------------------------------------------

/** What the home screen, the quick settings and PM's icon begin. */
const BEGIN = {
  speak: () => speakNow(),
  note: () => draw(newNote()),
  task: () => press("Task"),
  mail: () => press("Write"),
  event: () => press("NewEvent"),
  day: () => press("Day"),
};
/** Listen, in front of PM's lock too, as the button there does. Nobody is asked for a finger first. */
async function speakNow() {
  greeted = true;
  // PM is still coming to the front, and Android lets nobody listen from behind.
  if (document.hidden)
    await new Promise((r) => document.addEventListener("visibilitychange", r, { once: true }));
  if (S.scr !== "Speak") press("Speak");
}

async function comes(x) {
  if (x.kind === "came") {
    const box = ACC[`${x.account}`.toLowerCase()].mail;
    if (box) call("sync_mailbox", { sourceId: box.source_id }).catch((e) => console.warn(why(e)));
    return;
  }
  if (!S.ready) return;
  if (x.kind === "do" && x.what === "speak" && !proving) return speakNow();
  if (S.locked) {
    S.after = x;
    return;
  }
  S.sheet = null;
  if (x.kind === "share") {
    S.shared = { text: x.text ?? "", title: x.title ?? "" };
    S.share = "";
    return press("Share");
  }
  if (x.kind === "do") return BEGIN[x.what]?.();
  if (x.kind === "health") return press("Health");
  if (x.kind === "event") {
    const id = `${x.id}`;
    if (id.startsWith("note.")) return draw(leave("Note", id.slice(5)));
    await wantDays(TODAY - 1, TODAY + 1);
    if (E1(id)) draw(leave("Event", id));
    return;
  }
  if (x.kind === "mail") {
    const k = `${x.account}`.toLowerCase();
    const find = () => call("phone_mail", { account: k, id: `${x.id ?? ""}` });
    S.box = "all";
    draw(leave("Main"));
    let id = x.id ? await find() : null;
    const box = ACC[k].mail;
    if (!id && box) {
      say("Fetching it", { icon: "down", time: 20000 });
      await call("sync_mailbox", { sourceId: box.source_id }).catch(() => {});
      hush();
      id = x.id ? await find() : null;
    }
    if (id && S.scr === "Main") press(`Read:${id}`);
  }
}

// --- the page's own part of the store, and what a press does here ----------------------------------------

Object.assign(app, {
  draw: soon,
  put: (move) => draw(typeof move === "string" ? move : ""),
  say,
  hush,
  press,
  go,
  leave,
  back,
  newEvent,
  newNote,
  events() {
    hoursApi()?.events();
    soon();
  },
  clock: () => hoursApi()?.clock(),
  home: tellHome,
  /** The look by day and the one by night, as far as the phone's own switch decides. */
  looks: () =>
    ["light", "dark"].map((mode) =>
      look(S.look, S.mode === "Phone" ? mode : modeNow(), scheme(), !!S.on.high),
    ),
  locked: () => !!S.locked,
  opened,
  /** Ask who is there, and do `then` if it is the person. Whoever puts the question away stays outside. */
  async prove(then) {
    if (!S.locked || S.scr !== "Unlock" || document.hidden || proving || !byPhone()) return;
    const how = await unlock();
    if (S.locked) return;
    then();
    draw(how);
  },
  show: (at, name) => phone("show", { at, name }).catch((e) => say(why(e), { icon: "x" })),
  async accounts() {
    await loadAccounts();
    hoursApi()?.events();
    draw();
  },
  async status() {
    S.phone = await phone("status").catch(() => S.phone);
    heardOfCode();
    heardOfHealth();
    tellHome();
    soon();
  },
});

Object.assign(DO, {
  undo() {
    const then = S.toast?.then;
    hush();
    return then?.();
  },
  focus(id) {
    setTimeout(() => document.getElementById(id)?.focus());
  },
  lock() {
    S.sheet = null;
    if (guarded()) return lock();
    say("Choose first what PM asks for", { icon: "lock" });
    return go("Security");
  },
  unlock,
});

// --- keeping up --------------------------------------------------------------------------------------------

let gone = 0;
let ours = false;
let looked = 0;
function minute() {
  if (document.hidden) return;
  if (tick()) {
    hoursApi()?.today();
    loadTasks().catch(() => {});
    remindAll();
  }
  app.clock();
  if (["Focus", "Main"].includes(S.scr) && !S.sheet) soon();
}
/** With the battery saver nothing is looked up more than once a minute, by itself. */
const sooner = (at) => S.on.saver && Date.now() - at < 59000;
function look2() {
  if (document.hidden || !S.ready || sooner(looked)) return;
  looked = Date.now();
  lookAgain();
}
setInterval(minute, 20000);
setInterval(look2, 30000);
// The engine lets ten seconds pass between two looks, so a little more here, or every other one is lost.
setInterval(() => {
  if (document.hidden || !S.ready || S.locked || !VIEWN.includes(S.scr) || sooner(looked)) return;
  if (S.on.saver) looked = Date.now();
  lookAtCalendar();
}, 10400);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    gone = Date.now();
    ours = sentAway();
    scans(base);
    // Android lets nobody listen from behind.
    if (S.scr === "Lesson") press("back");
    outOfSight(true);
    rest(true);
    // Android takes its question away with PM. The next time PM comes up it asks anew.
    proving = 0;
    greeted = false;
    return;
  }
  // Somebody who signs in, or picks a file, was sent away by PM itself. Android's own questions and other
  // apps that PM opened get a minute, else "at once" would ask again right after the phone's PIN.
  const free = Math.max(S.again, ours ? 1 : 0) * 60000;
  if (locks() && Date.now() - gone >= free && !S.signing && !S.picking) draw(lock());
  greet();
  rest(false);
  outOfSight(false);
  if (S.scr === "Scan") soon();
  minute();
  app.status();
  if (Date.now() - looked > 5000) look2();
});
night.addEventListener("change", soon);
addEventListener("resize", () => soon());
addEventListener("unhandledrejection", (e) => {
  console.error(e.reason);
  say(why(e.reason), { icon: "x" });
});

patterns(root);
typing(root, { press, grow, soon });
touch({
  toast,
  hush,
  fresh: freshMail,
  root,
  base,
  over,
  press,
  draw,
  hold,
  editing,
  look: lookNow,
  zoom: () => ZOOM[S.size],
});

async function begin() {
  let ok = true;
  await on("signin://open", signOpen);
  await on("signin://closed", () => {
    if (S.signing) S.signing.url = "";
    soon();
  });
  await startContacts();
  greeted = (await phone("why").catch(() => null))?.what === "speak";
  await on("mail://changed", tidyAgain);
  await start(() => {
    // The look and the notes are there, the accounts not yet: something to see at once.
    S.scr = S.ready ? "Focus" : "Hello";
    if (locks()) lock();
    draw();
    greet();
  }).catch((e) => {
    ok = false;
    console.error(e);
    if (!S.scr) base.textContent = `PM couldn’t open what it keeps on this phone. ${why(e)}`;
    else say(why(e), { icon: "x", time: 20000 });
  });
  await app.status();
  if (S.locked && !locks()) draw(opened());
  else if (!S.locked && !proved && locks()) draw(lock());
  greet();
  await phone("hear", {}, comes).catch((e) => console.warn(why(e)));
  if (!ok) return;
  loadLeft();
  remindAll();
  startLink().catch((e) => console.warn(why(e)));
  startAi()
    .then(startTalk)
    .then(soon, (e) => console.warn(why(e)));
  if (!S.ready) return;
  watchThem().catch((e) => console.warn(why(e)));
  if (S.on["al-mail"] && S.phone.notify === false)
    say("Android doesn’t let PM show new mail", {
      icon: "bell",
      act: "Allow",
      then: DO.allownotify,
    });
}
begin();

// Android asks for `back`, and the tests in try/ for the rest.
window.pm = {
  back: away,
  S,
  press,
  draw,
  V,
  M,
  DO,
  find: (name, day = 0) => eventsOn(TODAY + day).find((e) => e.n === name)?.id,
};
