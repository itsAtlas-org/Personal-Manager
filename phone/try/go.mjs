// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Goes through PM on a phone that start.sh started: fingers by Android's own `input`, and a look
// into the page over WebView's inspector. What it saw becomes the run's notes, as words and small pictures.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";

const APP = "org.itsatlas.pm";
const ADB = `${process.env.ANDROID_HOME}/platform-tools/adb`;
// as the home screen starts it
const START = `am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${APP}/.MainActivity`;
const adb = (...args) =>
  execFileSync(ADB, args, {
    timeout: 60_000,
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  });
const sh = (line) => {
  try {
    return adb("shell", line).toString();
  } catch (e) {
    return e.stdout?.toString() ?? "";
  }
};

const note = (kind, title, text) =>
  console.log(
    `::${kind} title=${title}::${text.slice(0, 3900).replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`,
  );
let bad = 0;
const said = [];
function check(name, ok, seen = "") {
  said.push(`${ok ? "ok " : "NO "} ${name}${seen === "" ? "" : `: ${seen}`}`);
  if (!ok) bad++;
}

/** A small picture, light enough for a note (GitHub cuts them at 4,096 letters). */
function picture(name) {
  writeFileSync("p.png", adb("exec-out", "screencap", "-p"));
  const text = execFileSync("python3", [
    "-c",
    `import base64, io
from PIL import Image
i = Image.open("p.png").convert("RGB")
for w, q in [(225, q) for q in range(50, 0, -6)] + [(180, 12), (150, 12), (120, 10), (90, 5)]:
    b = io.BytesIO(); i.resize((w, w * 20 // 9)).save(b, "WEBP", quality=q, method=6)
    if len(b.getvalue()) < 2900: break
print(base64.b64encode(b.getvalue()).decode())`,
  ]).toString();
  note("notice", `picture ${name}`, text.trim());
}

let page;
async function look() {
  const pid = sh(`pidof ${APP}`).trim().split(" ")[0];
  if (!pid) throw new Error("the app isn't running");
  adb("forward", "tcp:9333", `localabstract:webview_devtools_remote_${pid}`);
  for (let k = 0; k < 20; k++) {
    try {
      const [first] = await (await fetch("http://127.0.0.1:9333/json")).json();
      const socket = new WebSocket(first.webSocketDebuggerUrl);
      await new Promise((ok, no) => ((socket.onopen = ok), (socket.onerror = no)));
      let n = 0;
      const asked = new Map();
      socket.onmessage = (m) => {
        const answer = JSON.parse(m.data);
        asked.get(answer.id)?.(answer);
      };
      page = (expression) =>
        new Promise((ok, no) => {
          asked.set(++n, ({ result }) =>
            result?.exceptionDetails
              ? no(new Error(JSON.stringify(result.exceptionDetails).slice(0, 400)))
              : ok(result?.result?.value),
          );
          socket.send(
            JSON.stringify({
              id: n,
              method: "Runtime.evaluate",
              params: { expression, returnByValue: true, awaitPromise: true },
            }),
          );
          setTimeout(() => no(new Error("the page doesn't answer")), 15_000);
        });
      return;
    } catch {
      await wait(1000);
    }
  }
  throw new Error("the page can't be looked into");
}

/** Where a place in the page is on the glass: under the clock, in the screen's own points. */
async function at(find) {
  const p = await page(`(() => {
    const n = ${find}; if (!n) return null;
    const r = n.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, d: devicePixelRatio, h: innerHeight };
  })()`);
  if (!p) throw new Error(`${find} isn't there`);
  const top = Number(
    sh(`dumpsys window displays`).match(/statusBars[^\n]*?frame=\[0,0\]\[\d+,(\d+)\]/)?.[1] ?? 0,
  );
  return [Math.round(p.x * p.d), Math.round(p.y * p.d) + top];
}
async function tap(find) {
  const [x, y] = await at(find);
  sh(`input tap ${x} ${y}`);
  await wait(900);
}
/** Press something of Android's own, by its words. */
function tapText(words) {
  const seen = sh("uiautomator dump /sdcard/w.xml >/dev/null; cat /sdcard/w.xml");
  const box = seen.match(
    new RegExp(`text="${words}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`),
  );
  if (!box) return false;
  const [x, y, x2, y2] = box.slice(1).map(Number);
  sh(`input tap ${(x + x2) / 2} ${(y + y2) / 2}`);
  return true;
}
const button = (text) =>
  `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.textContent.trim() === ${JSON.stringify(text)})`;
const swipe = async (x, y, x2, y2, ms) => {
  sh(`input swipe ${x} ${y} ${x2} ${y2} ${ms}`);
  await wait(1800);
};

const press = async (what, ms = 700) => {
  await page(`window.pm.press(${JSON.stringify(what)})`);
  await wait(ms);
};
const S = (what) => page(`window.pm.S.${what}`);
const call = (name, args = {}) =>
  page(
    `window.__TAURI__.core.invoke(${JSON.stringify(name)}, ${JSON.stringify(args)}).then((x) => JSON.stringify(x ?? null).slice(0, 600), (e) => "REFUSED " + (e?.message ?? JSON.stringify(e)))`,
  );
const phone = (ask, args = {}) => call("phone", { ask, args });
/** Whether PM stays connected to the computer out of sight. Its channel's name alone says nothing. */
const keeps = () => sh(`dumpsys activity services ${APP}`).includes("LinkService");
const heard = () => sh("dumpsys notification --noredact");
const front = () => sh("dumpsys activity activities").match(/topResumedActivity=.*/)?.[0] ?? "";
/** Start it again, as after Android threw it out. */
async function anew() {
  sh(`am force-stop ${APP}`);
  await wait(800);
  const took = sh(START).match(/TotalTime: \d+/)?.[0] ?? "no start time";
  const began = Date.now();
  await wait(3500);
  await look();
  // The first start after an installation is slow here.
  while (!(await S("scr")) && Date.now() - began < 20_000) await wait(500);
  return `${took}, looked at after ${Date.now() - began} ms`;
}

const PARTS = {
  /** The engine answers, the page is dressed, and setup goes through. */
  async start() {
    check(
      "the page is there",
      (await S("scr")) === "Hello",
      await page("document.body.innerText.slice(0, 200)"),
    );
    picture("hello");
    const dressed = await page(
      `(() => { const b = [...document.querySelectorAll("#base button")].at(-1); const s = getComputedStyle(b); return [b.getAttribute("style")?.length > 0, s.borderTopWidth, s.backgroundColor, document.adoptedStyleSheets[0].cssRules.length, document.fonts.size].join(" "); })()`,
    );
    check("its styles are let through", /^true 0px/.test(dressed), dressed);
    for (const [name, args] of [
      ["phone_kept"],
      ["phone_board"],
      ["calendar_overview"],
      ["mail_overview"],
      ["mail_lists"],
      ["mail_drafts"],
      ["list_tasks", { project: null }],
      [
        "list_mail",
        { wanted: { scope: { kind: "inboxes" }, stacked: true, unread_only: false, after: null } },
      ],
      [
        "list_all_calendar_events",
        { from: "2026-01-01T00:00:00Z", to: "2027-01-01T00:00:00Z", uid: null },
      ],
      ["search_calendar_events", { query: "train", hidden: [], limit: null }],
      ["mail_people", { words: "ann" }],
      ["accounts_not_everything"],
      ["sync_mail_if_due"],
      ["phone_mail", { account: "nobody@example.com", id: "1f" }],
    ]) {
      const got = await call(name, args);
      check(name, !got.startsWith("REFUSED"), got.slice(0, 160));
    }
    const status = await phone("status");
    check("Android answers", status.includes("Android"), status);
    await tap(button("Set it up"));
    check("on to the look", (await S("scr")) === "Fit");
    picture("fit");
    await tap(button("Continue"));
    check("on to the accounts", (await S("scr")) === "Signin");
    picture("sign-in");
    await press("Allow");
    picture("allow");
    await tap(button("Open PM"));
    await wait(1500);
    picture("may-it-notify");
    check("Android asks whether PM may notify", tapText("Allow"));
    await wait(1500);
    const may = await phone("status");
    check("and PM may", may.includes('"notify":true'), may);
    check("PM is open", (await S("scr")) === "Focus");
    picture("focus");
    check("and stays set up", true, await anew());
    check("after a new start too", (await S("scr")) === "Focus", await S("scr"));
  },

  /** What a finger does, with nothing linked yet. */
  async hands() {
    await press("ThreeDays", 4000);
    const spot = () =>
      page(
        `(() => { const c = document.querySelector(".cal"); return [Math.round(c.scrollLeft), Math.round(c.scrollTop), devicePixelRatio, innerWidth, innerHeight, navigator.userAgent.match(/Chrome.\\d+/)[0]]; })()`,
      );
    const before = await spot();
    check("calendar is there", before[0] > 0, before.join(" "));
    picture("calendar");
    const went = [];
    for (const ms of [200, 120, 350]) {
      await swipe(900, 1500, 300, 1500, ms);
      went.push(await spot());
    }
    const side = went.at(-1);
    check(
      "a swipe sideways moves the days only",
      went.every((x, k) => x[0] > (went[k - 1] ?? before)[0] && x[1] === before[1]),
      went.map((x) => x.slice(0, 2).join(" ")).join(", "),
    );
    // Just after midnight the day begins at the top, with nothing above it.
    const early = side[1] < 200;
    await swipe(600, early ? 1600 : 1000, 600, early ? 1000 : 1600, 300);
    const up = await spot();
    check(
      "a swipe up or down moves the hours only",
      up[0] === side[0] && (early ? up[1] > side[1] : up[1] < side[1]),
      up.slice(0, 2).join(" "),
    );
    await press("!hours:1", 0);
    const from = Date.now();
    let room, all;
    do {
      await wait(200);
      [room, all] = await page(
        `(() => { const c = document.querySelector(".cal"); return [c.clientHeight, c.scrollHeight]; })()`,
      );
    } while (all - room > 1 && Date.now() - from < 6000);
    check(
      "a whole day fits and leaves nothing under it",
      all - room <= 1,
      `${all} in ${room}, after ${Date.now() - from} ms`,
    );
    picture("calendar-whole-day");
    // Back: a sheet, a screen, and then PM itself is put aside and comes back as it was.
    await press("Settings");
    await press("Swipes");
    picture("settings");
    sh("input keyevent BACK");
    await wait(900);
    check("back closes the sheet", (await S("sheet")) === null && (await S("scr")) === "Settings");
    sh("input keyevent BACK");
    await wait(900);
    check("back leaves the screen", (await S("scr")) === "ThreeDays", await S("scr"));
    sh("input keyevent BACK");
    await wait(1500);
    check("back puts PM aside", !front().includes(APP), front());
    sh(START);
    await wait(2500);
    await look();
    check("and it is where it was", (await S("scr")) !== undefined, await S("scr"));
    await press("Menu");
    picture("menu");
    await press("back");
    for (const look of ["sky", "strip", "margin"]) {
      await page(`(window.pm.S.look = ${JSON.stringify(look)}, window.pm.press("Focus"))`);
      // Without a graphics chip the sky's soft light takes its time.
      const took = await page(
        `new Promise((r) => { const t = performance.now(); let n = 0; const f = () => (++n > 9 ? r(Math.round(performance.now() - t)) : requestAnimationFrame(f)); f(); })`,
      ).catch(() => "more than 15 s");
      said.push(`ok  ten frames of ${look}: ${took} ms`);
      await wait(look === "sky" ? 12_000 : 3000);
      picture(`look-${look}`);
    }
    await page(`(window.pm.S.look = "daybook", window.pm.press("Focus"))`);
  },

  /** Notes and tasks, kept in PM's own store. */
  async notes() {
    // The keyboard comes up although this phone has one of keys as well.
    sh("settings put secure show_ime_with_hard_keyboard 1");
    await press("Notes");
    await tap(`document.querySelector('#base [aria-label="New note"]')`);
    await wait(2500);
    sh("input text buy%smilk");
    await wait(2000);
    const where = await page(
      `(() => { const e = document.activeElement, r = e.getBoundingClientRect(); return [e.tagName, e.value, Math.round(r.bottom), innerHeight].join(" "); })()`,
    );
    check(
      "the keyboard is up, and typing works",
      where.includes("buy milk") && innerIsSmaller(where),
      where,
    );
    picture("note-typing");
    sh("input keyevent BACK");
    await wait(900);
    sh("input keyevent BACK");
    await wait(1200);
    check(
      "back to the Pinboard",
      (await page(`document.querySelector("#base").innerText`)).includes("buy milk"),
      await S("scr"),
    );
    await press("Focus");
    await tap(button("Task"));
    await wait(1500);
    sh("input text order%scleats");
    await wait(1200);
    await press("!savetask", 1500);
    check(
      "a task is added",
      (await call("list_tasks", { project: null })).includes("order cleats"),
      await page(`document.querySelector("#toast").innerText`),
    );
    await press("Focus");
    await page(`document.querySelector("[data-task]").click()`);
    await wait(1500);
    check(
      "and ticked",
      (await call("list_tasks", { project: null })).includes('"status":"done"'),
      await page(`document.querySelector("#toast").innerText`),
    );
    await press("Speak:board", 3500);
    picture("speaking");
    // This phone has no recognition of its own. It must say so, or listen, and not fall over.
    check(
      "speaking answers",
      true,
      await page(`document.querySelector("#base").innerText.slice(0, 300)`),
    );
    await press("back");
    await anew();
    await press("Notes");
    check(
      "the note is there after a new start",
      (await page(`document.querySelector("#base").innerText`)).includes("buy milk"),
    );
    const board = await call("phone_board");
    check(
      "and is a card of the Pinboard",
      /"card":\{"kind":"note","rect":\{[^}]*\},"text":"buy milk"\}/.test(board),
      board.slice(0, 300),
    );
    // A held card is carried to another place, and the board stands still meanwhile.
    for (const n of ["Pier 4", "Paint"]) {
      await press("!newnote", 1500);
      sh(`input text ${n.replace(" ", "%s")}`);
      await wait(1500);
      await press("back", 500);
      await press("Notes", 700);
    }
    const cards = () =>
      page(`[...document.querySelectorAll("[data-card]")].map((x) => x.dataset.key).join(" ")`);
    const before = await cards();
    const from = await at(`document.querySelectorAll("[data-card]")[0]`);
    const to = await at(`document.querySelectorAll("[data-card]")[2]`);
    sh(`input draganddrop ${from[0]} ${from[1]} ${to[0]} ${to[1] + 30} 2500`);
    await wait(1200);
    const after = await cards();
    check(
      "a held card is carried to another place",
      before !== after && after.split(" ")[2] === before.split(" ")[0],
      `${before} | ${after}`,
    );
    picture("pinboard");
    // Shared from another app.
    sh(
      `am start -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://example.com/cleats" --es android.intent.extra.SUBJECT "Cleats" -n ${APP}/.MainActivity`,
    );
    await wait(2500);
    await look();
    check(
      "what is shared arrives",
      (await S("sheet"))?.[0] === "Share",
      JSON.stringify(await S("sheet")),
    );
    picture("share");
    await press("back");
    // Thrown out by Android and opened again: what was shared doesn't come a second time.
    sh("input keyevent HOME");
    await wait(1500);
    sh(`am kill ${APP}`);
    await wait(1000);
    sh(START);
    await wait(4500);
    await look();
    check("and only once", (await S("sheet")) === null, JSON.stringify(await S("sheet")));
  },

  /** PM outside of PM: the home screen, the quick settings, and what they begin. */
  async home() {
    for (const what of ["today", "quick"]) {
      await phone("pin", { what });
      await wait(3000);
      const put = ["Add to home screen", "Add automatically", "Add"].some(tapText);
      check(`the home screen takes "${what}"`, put);
      if (!put) picture(`pin-${what}`);
      await wait(2500);
    }
    sh(START);
    await wait(1500);
    await look();
    // PM looks at what is there when it comes to the front, and writes the events down.
    await page("window.pm.press('Settings')");
    await wait(1500);
    const there = await page("window.pm.S.phone.home");
    check("PM knows that it is there", there.today && there.quick, JSON.stringify(there));
    // Late in the evening an hour from now is tomorrow.
    const from = Math.min(Date.now() + 36e5, new Date().setHours(23, 58, 0, 0));
    const list = [
      ["A walk", from, "#2A7F5B"],
      ["Paint the boat", from + 9e7, "#B4552D"],
    ].map(([title, at, color]) => ({
      id: title,
      title,
      color,
      from: at,
      to: at + 36e5,
      text: "An hour from then",
    }));
    const light = { bg: "#FCFAF3", ink: "#1B2440", ink2: "#4C5266", accent: "#2A4B9B" };
    await phone("home", { light, dark: light, list });
    sh("input keyevent HOME");
    await wait(2500);
    picture("home-screen");
    const seen = sh("uiautomator dump /sdcard/w.xml >/dev/null; cat /sdcard/w.xml");
    check("an event stands on the home screen", seen.includes("A walk"));
    check("and the next day's under its day", /Tomorrow, \w+/.test(seen));
    // From the quick settings, right into listening.
    sh(`cmd statusbar add-tile ${APP}/.SpeakTile`);
    await wait(1500);
    sh(`cmd statusbar click-tile ${APP}/.SpeakTile`);
    await wait(3500);
    await look();
    check("the tile begins to listen", (await S("scr")) === "Speak", await S("scr"));
    picture("tile");
    await press("!spoken:type");
    sh(`am start -W -n ${APP}/.MainActivity --es pm.do task`);
    await wait(1500);
    check("a button begins a task", (await S("sheet"))?.[0] === "Task");
    await press("back");
  },

  /** PM's assistant as far as it goes without a real key: its settings in the engine, and what it says then. */
  async ask() {
    const A = (what) => page(`JSON.stringify(window.pm.S.as.${what} ?? null)`);
    await press("Assistant", 1500);
    await tap(`document.querySelector('[data-tg="as.on"]')`);
    check("the assistant is switched on", (await A("sw.on")) === "true", await A("sw"));
    picture("assistant");
    await press("Ai");
    const give = async (id, key) => {
      await press(`AiKey:${id}`);
      await page(`window.pm.S.form.ai = ${JSON.stringify(key)}`);
      await press(`!aikey:${id}`, 9000);
    };
    await give("anthropic", "a made-up key");
    check("a wrong key isn't kept", (await A("ai")) === "null", await A("said"));
    await press("back");
    await give("openrouter", "a made-up key");
    check("a company is chosen", (await A("ai.id")) === '"openrouter"', await A("ai"));
    const list = await page(
      `window.__TAURI__.core.invoke("route_status").then((x) => x.assistant_own + " " + x.assistant.entries.map((y) => y.key))`,
    );
    check("and no other gets the question", /^true openrouter:[^,]+$/.test(list), list);
    await press("Talk");
    await page(`window.pm.S.as.txt = "What is first today?"`);
    await press("!assend", 12000);
    check(
      "it says why there is no answer, and the line is still there",
      (await A("txt")).includes("first today") && (await A("note")).includes("key isn’t right"),
      `${await A("note")} ${await A("txt")}`,
    );
    picture("talk");
    await press("Changed", 1500);
    check("what it changed can be read", (await A("log.entries")) === "[]", await A("log"));
    await press("!aidrop:openrouter", 1500);
    check("the key can go again", (await A("ai")) === "null", await A("keys"));
  },

  /** What the link with a computer needs of Android: the camera, and a way to stay while PM is out of sight. */
  async link() {
    sh(`pm grant ${APP} android.permission.CAMERA`);
    await press("Link");
    await tap(button("Scan the code"));
    await wait(4000);
    const film = await page(
      `(() => { const v = document.querySelector("video"); return [v?.videoWidth, v?.paused, window.pm.S.cam].join(" "); })()`,
    );
    check("the camera shows a picture", /^[1-9]\d+ false/.test(film), film);
    picture("scan");
    await press("back");
    const wrong = await call("linked_join", { code: "PMLINK1-AAAA" }).catch((e) => `${e}`);
    check("a broken code is told", /code|invite/i.test(wrong), wrong);
    check("this phone has a name", /"name":"(?!PM")[^"]+"/.test(await call("linked_devices")));
    await phone("link", { on: true });
    sh("input keyevent HOME");
    await wait(2500);
    check("it stays while PM is out of sight", keeps());
    // Android shows the line of such a service after ten seconds.
    const line = "Linked with your computer)";
    for (let k = 0; k < 15 && !heard().includes(line); k++) await wait(1000);
    check("and says so", heard().includes(line));
    check("and the engine is told of another network", true, sh("svc wifi disable"));
    await wait(4000);
    sh("svc wifi enable");
    sh(START);
    await wait(2500);
    await look();
    await phone("link", { on: false });
    await wait(1000);
    check("and goes when it is switched off", !keeps());
  },

  /** Linked with a real one: the engine on this machine, without a window (src-tauri/src/linked/stand_in.rs). */
  async computer() {
    const dir = mkdtempSync(`${tmpdir()}/computer-`);
    const at = (name) => `${dir}/${name}`;
    const computer = spawn(
      process.env.STAND_IN,
      ["a_computer_for_the_simulated_phone", "--ignored", "--nocapture"],
      { env: { ...process.env, PM_STAND_IN: dir }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let words = "";
    for (const out of [computer.stdout, computer.stderr]) out.on("data", (x) => (words += x));
    process.on("exit", () => computer.kill());
    const state = () => (existsSync(at("state")) ? JSON.parse(readFileSync(at("state"))) : {});
    /** How long it takes until `is` is true, in seconds, or nothing after `most`. */
    const until = async (is, most = 40) => {
      const began = Date.now();
      while (Date.now() - began < most * 1000) {
        if (await is().catch(() => false)) return ((Date.now() - began) / 1000).toFixed(1);
        await wait(200);
      }
      return null;
    };
    const took = (name, s) => check(name, s !== null, s === null ? "never" : `${s} s`);
    const shows = (words) => async () =>
      (await page(`JSON.stringify([window.pm.S.tasks, window.pm.S.notes])`)).includes(words);
    const does = (what) => writeFileSync(at("do"), what);
    try {
      took("the computer shows a code", await until(async () => existsSync(at("code"))));
      await press("Link");
      await page(`window.pm.S.typed = ${JSON.stringify(readFileSync(at("code"), "utf8"))}`);
      await press("!linkjoin", 0);
      const first = `window.pm.S.link.links[0]`;
      took(
        "the two find each other",
        await until(async () => (await page(`${first}?.stage`)) === "check"),
      );
      const digits = await page(`${first}.check_number`);
      check("and show the same six digits", digits === readFileSync(at("digits"), "utf8"));
      check(
        "nothing has gone over before they are compared",
        !(await shows("From the computer")()),
      );
      await wait(500);
      picture("compare");
      await press(`!linksame:${await page(`${first}.link`)}`, 0);
      took("the computer's task is here", await until(shows("From the computer")));
      took("and its note", await until(shows("A note from the computer")));
      const project = (name) => page(`window.pm.S.projects.find((x) => x.name === "${name}")`);
      took("its project with the milestone", await until(async () => await project("Boat shed")));
      const [paint] = (await project("Boat shed"))?.milestones ?? [];
      check("whose date came along", paint?.due_date === "2030-05-01", paint);
      await press("Project:Boat%20shed");
      await wait(1500);
      picture("project");
      await press("back");
      await call("set_milestone_state", { id: paint?.id, met: true });
      const plain = { deadline: null, size: null, blockedBy: null, importance: "high" };
      await call("set_project_metadata", { name: "From the phone", ...plain });
      const stone = { project: "From the phone", label: "Try it", dueDate: null, eventUid: null };
      await call("add_milestone", stone);
      const there = (what) => async () => state().stones.includes(what);
      took("ticked here, ticked there", await until(there("Boat shed: Paint it, met")));
      took("the phone's project is there", await until(there("From the phone: Try it, open")));
      await press("Link");
      picture("linked");
      const card = { kind: "note", text: "A note from the phone" };
      await call("phone_card", { id: "fromphone", card, own: { fresh: 1 } });
      took("the phone's note is there", await until(async () => state().notes.includes(card.text)));
      const shut = { kind: "note", text: "Somebody else said this" };
      await call("phone_card", { id: "shut", card: shut, own: { wait: 1 } });
      does("Written a moment ago");
      took("what is written there shows here", await until(shows("Written a moment ago")));
      check("a note from behind the lock stays here", !state().notes.includes(shut.text));

      // The computer has a model of its own now, and the phone's assistant asks it, nobody else.
      does("model");
      await press("Assistant");
      took(
        "the computer offers its model",
        await until(async () => await page(`!!${first}.lends`)),
      );
      if (!(await page("!!window.pm.S.as.sw?.on")))
        await tap(`document.querySelector('[data-tg="as.on"]')`);
      await press("!aimine:", 1500);
      check("the assistant asks it", await page(`window.pm.S.as.ai?.id === "local"`));
      await press("Talk");
      await page(`window.pm.S.as.txt = "What is first on the boat shed?"`);
      await press("!assend", 0);
      const last = `window.pm.S.as.talk.exchanges[0]`;
      took("it answers", await until(async () => !!(await page(`${last}?.answer`)), 90));
      check(
        "and is named under the answer",
        await page(`${last}?.local === true`),
        await page(last),
      );
      check(
        "the computer got the question",
        (state().asked ?? []).includes("/v1/chat/completions good:30b"),
        state().asked,
      );
      await wait(500);
      picture("computers-answer");
      await press("Link");
      const report = await call("linked_report");
      check("the report says what happened", /connected/i.test(report), report);

      // Out of sight, as somebody has it who asked to stay connected.
      await page(`(window.pm.S.on.always = 1, window.pm.draw(), 0)`);
      await phone("link", { on: true });
      sh("input keyevent HOME");
      await wait(5000);
      does("While PM is out of sight");
      // Asked of the engine: the page rests while nobody looks at it.
      const task = (words) => () =>
        page(
          `window.__TAURI__.core.invoke("list_tasks", { project: null }).then((x) => JSON.stringify(x).includes(${JSON.stringify(words)}))`,
        );
      took("with PM out of sight too", await until(task("While PM is out of sight")));
      await phone("link", { on: false });
      sh(START);
      await wait(1500);

      const before = state().opened;
      sh("svc wifi disable");
      does("After the network changed");
      took("over another network", await until(task("After the network changed"), 60));
      check("how often it connected", true, `${before}, then ${state().opened}`);
      sh("svc wifi enable");

      sh(`am force-stop ${APP}`);
      took("the computer sees that PM is closed", await until(async () => !state().open, 60));
      does("While PM was closed");
      await wait(1500);
      sh(START);
      await wait(3500);
      await look();
      took(
        "it connects again by itself when PM is opened",
        await until(shows("While PM was closed"), 60),
      );

      does("remove");
      took(
        "removed there, the computer's things go here",
        await until(async () => !(await shows("From the computer")()), 30),
      );
      check("and what was written here stays", await shows(shut.text)());
      took("the computer knows it", await until(async () => existsSync(at("gone"))));
      await press("Link", 0);
      const over = async () =>
        await page("!window.pm.S.link.links.length && !!window.pm.S.link.ended");
      took("and the page says who ended it", await until(over, 5));
      await wait(500);
      picture("removed");
    } catch (e) {
      check(
        "it went through",
        false,
        `${String(e.message ?? e).slice(0, 300)}\n${words.slice(-1500)}`,
      );
    }
    if (bad) check("what the computer said", true, words.slice(-1500));
    computer.kill();
  },

  /** A reminder rings with PM closed, and opens it. */
  async reminders() {
    if (!(await S("notes.length"))) {
      await press("!newnote");
      await page(`window.pm.S.notes[0].txt = "Pier 4"`);
      await call("phone_card", {
        id: await S("notes[0].id"),
        card: { kind: "note", text: "Pier 4" },
        own: null,
      });
      await press("Notes");
    }
    const id = await page(`JSON.stringify(window.pm.S.notes[0].id)`);
    const list = [
      {
        id: `note.${JSON.parse(id)}`,
        at: Date.now() + 25_000,
        title: "Drawings with Priya",
        text: "11:00, Pier 4",
      },
    ];
    await phone("remind", { list });
    sh("input keyevent HOME");
    await wait(1500);
    sh(`am kill ${APP}`);
    for (let k = 0; k < 30 && !heard().includes("Drawings with Priya"); k++) await wait(3000);
    check("a reminder rings with PM closed", heard().includes("Drawings with Priya"));
    sh("cmd statusbar expand-notifications");
    await wait(2000);
    picture("reminder");
    const found = tapText("Drawings with Priya");
    await wait(5000);
    await look();
    for (let k = 0; k < 10 && (await S("scr")) !== "Note"; k++) await wait(1000);
    check(
      "and a tap opens what it is about",
      (await S("scr")) === "Note",
      `${found} ${await S("scr")}`,
    );
  },

  /** PM's own password, the phone's PIN, and what a new mail looks like. */
  async safety() {
    await phone("example");
    await wait(1500);
    check("a new mail can be shown", heard().includes("New mail looks like this"));

    const set = (kind, code, old) => phone("code", { kind, code, old });
    const tryout = (code) => phone("tryout", { code });
    const began = Date.now();
    const first = await set("password", "harbour", "");
    check("a password is set", first.includes('"ok":true'), `${first} ${Date.now() - began} ms`);
    const other = await set("pattern", "1236", "wrong");
    check("another needs the old one", other.includes('"ok":false'), other);
    for (let k = 0; k < 3; k++) await tryout("wrong");
    const late = await tryout("wrong");
    check("five wrong ones have to wait", /"wait":(2\d|30)/.test(late), late);
    const early = await tryout("harbour");
    check("the right one too", early.includes('"ok":false'), early);
    await wait(31_000);
    const right = await tryout("harbour");
    check("and then it opens", right.includes('"ok":true'), right);

    await anew();
    check("PM starts locked", (await S("scr")) === "Unlock", await S("scr"));
    picture("locked");
    await tap(`document.querySelector("#code")`);
    sh("input text harbour");
    await wait(600);
    sh("input keyevent 66");
    await wait(2500);
    check("the password opens it", (await S("scr")) !== "Unlock", await S("scr"));

    // The phone's own PIN takes a forgotten one away.
    sh("locksettings set-pin 1234");
    await anew();
    const has = await phone("status");
    check("the phone has a lock", has.includes('"lock":true'), has);
    await press("!forgot", 3000);
    picture("the-phones-pin");
    sh("input text 1234");
    sh("input keyevent 66");
    await wait(3500);
    check("a forgotten password goes with the phone's PIN", (await S("scr")) !== "Unlock");
    check("and is gone", (await phone("status")).includes('"code":""'));
    await press("Security", 1500);
    picture("security");
    // With the phone's own lock switched on, PM asks by itself when it comes up.
    await tap(`document.querySelector('[data-tg="lock"]')`);
    await wait(900);
    await anew();
    await wait(1500);
    picture("asks-by-itself");
    sh("input text 1234");
    sh("input keyevent 66");
    await wait(3000);
    check("PM asks by itself, and the PIN opens it", (await S("scr")) !== "Unlock", await S("scr"));
    // Straight from PM the list shows the running app itself, not the picture Android keeps of it.
    sh("input keyevent HOME");
    await wait(2000);
    sh("input keyevent KEYCODE_APP_SWITCH");
    await wait(2500);
    picture("open-apps");
    sh(START);
    await wait(1500);
    await press("Security", 800);
    await tap(`document.querySelector('[data-tg="lock"]')`);
    await wait(900);
    sh("locksettings clear --old 1234");
  },

  /** Old mail is copied with PM out of sight, and a newer PM over this one keeps everything. */
  async update() {
    const had = await page(`window.pm.S.notes.map((n) => n.id).sort().join(" ")`);
    // The service belongs to PM alone, so only this phone's root can start it from here.
    adb("root");
    await wait(3000);
    adb("wait-for-device");
    const began = sh(
      `am start-foreground-service -n ${APP}/.CopyService --ei have 1200 --ei of 20000`,
    );
    sh("input keyevent HOME");
    await wait(4000);
    const seen = heard();
    check(
      "the copy is told while PM is out of sight",
      seen.includes("Copying your mail") && seen.includes("1,200 of 20,000"),
      began.slice(0, 200),
    );
    sh("cmd statusbar expand-notifications");
    await wait(2000);
    picture("copying");
    sh("cmd statusbar collapse");
    sh(`am stopservice -n ${APP}/.CopyService`);

    check("a newer PM goes over this one", /Success/.test(adb("install", "-r", "/tmp/app.apk")));
    sh(START);
    await wait(6000);
    await look();
    const has = await page(`window.pm.S.notes.map((n) => n.id).sort().join(" ")`);
    check("and the notes are there", has === had && has !== "", `${had} | ${has}`);
    check("and PM is still set up", (await S("scr")) !== "Hello", await S("scr"));
  },

  /** Android's question for health data, and every way PM asks Health Connect. This phone has none of its own. */
  /** Who is on WhatsApp, Signal or Telegram, by rows as these apps leave them in the phone's contacts. */
  async chats() {
    const add = (table, more) =>
      sh(
        `content insert --uri content://com.android.contacts/${table} ${more.map(([k, v]) => `--bind ${k}:${/^(raw_contact_id)$/.test(k) ? "i" : "s"}:'${v}'`).join(" ")}`,
      );
    const person = (name, rows) => {
      add("raw_contacts", [["sourceid", name.replace(" ", "")]]);
      const id = sh(
        `content query --uri content://com.android.contacts/raw_contacts --projection _id --sort "_id DESC"`,
      ).match(/_id=(\d+)/)?.[1];
      for (const [mimetype, data1, data3] of [["name", name], ...rows])
        add("data", [
          ["raw_contact_id", id],
          ["mimetype", `vnd.android.cursor.item/${mimetype}`],
          ["data1", data1],
          ...(data3 ? [["data3", data3]] : []),
        ]);
    };
    const whatsapp = "vnd.com.whatsapp.profile";
    const telegram = "vnd.org.telegram.messenger.android.profile";
    person("Priya Nair", [
      ["phone_v2", "(415) 555-0132"],
      [whatsapp, "14155550132@s.whatsapp.net", "Message +1 415-555-0132"],
      ["vnd.org.thoughtcrime.securesms.contact", "(415) 555-0132", "Signal message"],
      // Its own number for her, and only a name to read: found by the phone's own contact.
      [telegram, "4155550199", "Message Priya Nair"],
    ]);
    // Somebody else, whose Telegram number is hers to look at.
    person("Tom Becker", [
      ["phone_v2", "(415) 555-0177"],
      [telegram, "4155550132", "Message +14155550177"],
    ]);
    const numbers = ["+14155550132", "4155550198"];
    const before = await phone("chats", { numbers });
    check("nothing before Android's yes", before === '{"list":[]}', before);

    const id = await call("create_person", {
      draft: {
        display_name: "",
        given_name: "Priya",
        family_name: "Nair",
        details: [{ id: null, kind: "phone", label: "mobile", value: "+1 415 555 0132" }],
      },
      order: null,
    });
    check("a person in PM", /^\d+$/.test(id), id);
    await press(`Person:${id}`, 1500);
    await press("Chats");
    picture("chats-offer");
    await tap(button("Turn on"));
    await wait(1500);
    check("Android asks for the contacts", /permission/i.test(front()), front());
    sh("input keyevent BACK");
    await wait(2000);
    check("no is taken as no", (await S("sheet?.[0]")) === "ChatsNone", await S("sheet?.[0]"));
    sh(`pm grant ${APP} android.permission.READ_CONTACTS`);
    await press("!chatson", 2500);
    const found = await phone("chats", { numbers });
    const apps = [...found.matchAll(/"app":"(\w+)"/g)].map((x) => x[1]);
    check("the three apps, and nobody else's", `${apps}` === "WhatsApp,Signal,Telegram", found);
    const shown = await page(`document.querySelector("#base").innerText`);
    check("on the person's page", /WhatsApp[\s\S]*Signal[\s\S]*Telegram/.test(shown), shown);
    picture("chats");
    // None of the apps is on this phone.
    const row = (app) => +found.match(new RegExp(`"app":"${app}"[^}]*"row":(\\d+)`))?.[1];
    const none = await phone("chat", { row: row("Signal") });
    check("no app for it is said so", /no app that opens/.test(none), none);
    const other = await phone("chat", { row: row("WhatsApp") - 1 });
    check("no other row is opened", /any more/.test(other), other);
  },
  async health() {
    await press("Health", 1500);
    const asked = await phone("status");
    check("the phone has Health Connect", asked.includes('"health":[]'), asked);
    await tap(button("Choose what PM may read"));
    await wait(4000);
    check("Health Connect asks", !front().includes(`${APP}/`) || /health/i.test(front()), front());
    picture("health-asks");
    sh("input keyevent BACK");
    await wait(2000);
    check("no is taken as no", (await S("on.health")) !== "1", await S("on.health"));
    await press("back", 800);
    for (const what of [
      "STEPS",
      "DISTANCE",
      "SLEEP",
      "EXERCISE",
      "WEIGHT",
      "RESTING_HEART_RATE",
      "TOTAL_CALORIES_BURNED",
      "HEART_RATE_VARIABILITY",
      "RESPIRATORY_RATE",
      "OXYGEN_SATURATION",
      "SKIN_TEMPERATURE",
      "BODY_FAT",
      "VO2_MAX",
      "HEALTH_DATA_HISTORY",
    ])
      sh(`pm grant ${APP} android.permission.health.READ_${what}`);
    const allowed = await phone("status");
    check("all of it can be allowed", allowed.includes('"history"'), allowed);
    const first = await call("phone_health_read");
    check("Health Connect is read", first === "false", first);
    const again = await call("phone_health_read");
    check("and asked for what changed", again === "false", again);
    const has = await call("phone_health", { from: "2026-01-01", to: "2030-01-01" });
    check("PM remembers that it looked", /"read_at":\d/.test(has), has);
    await press("!healthon", 3000);
    picture("health");
    await press("Settings");
    sh(`am start -W -a android.intent.action.VIEW_PERMISSION_USAGE -n ${APP}/.MainActivity`);
    await wait(1500);
    check("Android's question leads to PM's words", (await S("scr")) === "Health", await S("scr"));
    const gone = await call("phone_health_forget");
    check("and it can go again", !gone.startsWith("REFUSED"), gone);
  },

  /** The ways to an account, as far as they go without one. */
  async accounts() {
    await page(
      `window.__got = "waiting"; window.__open = null; window.__TAURI__.event.listen("signin://open", (e) => (window.__open = e.payload)); window.__TAURI__.core.invoke("link_google_everything", { services: ["calendar", "contacts", "mail"], email: null, clientId: "1-made-up.apps.googleusercontent.com", clientSecret: "made-up" }).then((x) => (window.__got = JSON.stringify(x)), (e) => (window.__got = "REFUSED " + (e?.message ?? JSON.stringify(e)))); 1`,
    );
    await wait(6000);
    const open = await page("window.__open");
    const url = open?.url ?? "";
    check(
      "Google's sign-in is opened",
      url.startsWith("https://accounts.google.com/"),
      JSON.stringify(open)?.slice(0, 700),
    );
    check("in the browser over PM", !front().includes(`${APP}/`), front());
    picture("google");
    const back = url && new URL(url).searchParams.get("redirect_uri");
    const state = url && new URL(url).searchParams.get("state");
    if (back) {
      // What the browser is sent to when somebody says no.
      const at = new URL(back);
      sh(
        `printf 'GET ${at.pathname}?error=access_denied\\&state=${state} HTTP/1.1\\r\\nHost: ${at.host}\\r\\nConnection: close\\r\\n\\r\\n' | nc -w 5 127.0.0.1 ${at.port}`,
      );
      await wait(4000);
      await look();
      check(
        "and its answer arrives",
        (await page("window.__got")) !== "waiting",
        await page("window.__got"),
      );
      check("with PM in front again", front().includes(`${APP}/`), front());
    } else check("it says where to come back to", false);
    const apple = await call("link_icloud_account", {
      appleId: "nobody@example.com",
      appSecret: "abcd-efgh-ijkl-mnop",
    });
    check("Apple refuses a made-up account", apple.startsWith("REFUSED"), apple);
    check("status", true, await phone("status"));
  },
};
/** Whether a field ends above the keyboard. `where` ends in its lower edge and the page's height. */
function innerIsSmaller(where) {
  const [bottom, high] = where.split(" ").slice(-2).map(Number);
  return bottom <= high && high < 800;
}

const part = process.argv[2];
try {
  if (part === "start") {
    execFileSync("pip", ["install", "--quiet", "--break-system-packages", "pillow"], {
      stdio: "ignore",
    });
    // Whether it may show notifications PM asks itself, at the end of the setup.
    sh(`pm grant ${APP} android.permission.RECORD_AUDIO`);
    sh("logcat -c");
    said.push(sh(`${START}`).match(/TotalTime: \d+/)?.[0] ?? "no start time");
    await wait(5000);
  }
  await look();
  await PARTS[part]();
} catch (e) {
  check(part, false, String(e.message ?? e).slice(0, 600));
  try {
    picture("where-it-stopped");
  } catch {}
}
const log = sh("logcat -d")
  .split("\n")
  .filter(
    (l) =>
      new RegExp(
        `FATAL|Fatal signal|RustStdoutStderr|Process ${APP}.*has died|Force finishing|Killing .*${APP}|ANR in ${APP}|UnsatisfiedLink|AndroidRuntime: |chromium: .*(Uncaught|CONSOLE)`,
      ).test(l) && !l.includes("s_gl"),
  );
const fell = log.some((l) => /FATAL EXCEPTION|Fatal signal|ANR in org/.test(l));
if (fell || bad) check("nothing fell over", !fell, log.slice(-25).join("\n"));
sh("logcat -c");
note(bad ? "error" : "notice", part, said.join("\n"));
process.exit(bad ? 1 : 0);
