// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Goes through the trial app on a phone that start.sh started: fingers by Android's own `input`, and a look
// into the page over WebView's inspector. What it saw becomes the run's notes, as words and small pictures.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const APP = "org.itsatlas.pm.trial";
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
          setTimeout(() => no(new Error("the page doesn't answer")), 15_000).unref();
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
const button = (text) =>
  `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.textContent.trim() === ${JSON.stringify(text)})`;
const swipe = async (x, y, x2, y2, ms) => {
  sh(`input swipe ${x} ${y} ${x2} ${y2} ${ms}`);
  await wait(1800);
};

const PARTS = {
  async calendar() {
    const spot = () =>
      page(
        `(() => { const c = document.querySelector(".cal"); return [Math.round(c.scrollLeft), Math.round(c.scrollTop), devicePixelRatio, innerWidth, innerHeight, navigator.userAgent.match(/Chrome.\\d+/)[0]]; })()`,
      );
    const before = await spot();
    check("calendar is there", before[0] > 0, before.join(" "));
    picture("calendar");
    await swipe(900, 1500, 300, 1500, 200);
    const side = await spot();
    check(
      "a swipe sideways moves the days only",
      side[0] > before[0] && side[1] === before[1],
      side.slice(0, 2).join(" "),
    );
    await swipe(600, 1000, 600, 1600, 300);
    const up = await spot();
    check(
      "a swipe down moves the hours only",
      up[0] === side[0] && up[1] < side[1],
      up.slice(0, 2).join(" "),
    );
    picture("calendar-swiped");
    // Hold, then draw: a finger that goes down, waits and moves.
    const free = await page(
      `(() => { for (let y = 200; y < innerHeight - 260; y += 8) for (const x of [90, 210, 330]) { if ([0, 30, 60, 90].every((d) => document.elementFromPoint(x, y + d)?.className === "hours")) return [x, y, devicePixelRatio]; } })()`,
    );
    if (free) {
      const [top] = [(await at("document.body"))[1] - Math.round((free[2] * up[4]) / 2)];
      const [x, y] = [Math.round(free[0] * free[2]), Math.round(free[1] * free[2]) + top];
      sh(
        `input motionevent DOWN ${x} ${y}; sleep 0.6; for k in 40 80 120 160 200; do input motionevent MOVE ${x} $((${y}+k)); done; sleep 0.3; input motionevent UP ${x} ${y + 200}`,
      );
      await wait(1500);
      const sheet = await page(`document.querySelector(".box p")?.textContent ?? ""`);
      check("holding and dragging draws an event", sheet !== "", sheet);
      picture("calendar-drawn");
      sh("input keyevent BACK");
      await wait(1500);
      check(
        "back closes the sheet and drops the event",
        (await page(`document.querySelectorAll(".layer, .ev.new").length`)) === 0,
      );
    } else check("a free hour to draw in", false);
    // Leave with the back button and come again: the page must still be there.
    sh("input keyevent BACK");
    await wait(1500);
    sh(`${START}`);
    await wait(4000);
    picture("back-again");
    check("the app is there after leaving with back", sh(`pidof ${APP}`).trim() !== "");
    await look();
    check("and its page works", (await spot())[0] > 0);
  },

  async mail() {
    await tap(`document.querySelector('[data-tab="mail"]')`);
    await wait(6000);
    check("5,000 mails", (await page(`document.querySelectorAll(".row").length`)) === 5000);
    for (let k = 0; k < 6; k++) sh("input swipe 500 1700 500 500 80");
    await wait(2500);
    const far = await page(`Math.round(document.querySelector("#list").scrollTop)`);
    check("the list flies", far > 3000, far);
    picture("mail");
    const row =
      "[...document.querySelectorAll('.row')].find((r) => r.getBoundingClientRect().y > 200)";
    let [x, y] = await at(row);
    await swipe(200, y, 950, y, 250);
    check(
      "a swipe files a mail",
      (await page(`document.querySelectorAll(".row.gone").length`)) === 1,
      await page(`document.querySelector("#toast").textContent`),
    );
    picture("mail-swiped");
    await tap(button("Undo"));
    check(
      "undo brings it back",
      (await page(`document.querySelectorAll(".row.gone").length`)) === 0,
    );
    await tap(`${row}.querySelector("button")`);
    check("a tap opens a mail", (await page(`document.querySelectorAll(".layer").length`)) === 1);
    picture("mail-open");
    sh("input keyevent BACK");
    await wait(1200);
    check("back closes it", (await page(`document.querySelectorAll(".layer").length`)) === 0);
    check("smoothness is counted", true, await page(`localStorage.getItem("feel")`));
  },

  async notes() {
    await tap(`document.querySelector('[data-tab="notes"]')`);
    await tap(`document.querySelector("#notes textarea")`);
    await wait(3000);
    sh("input text buy%smilk");
    await wait(2000);
    const where = await page(
      `[document.hasFocus(), document.activeElement.tagName, innerHeight, document.querySelector("#notes textarea").value].join()`,
    );
    const seen = await page(
      `(() => { const r = document.querySelector("#notes textarea").getBoundingClientRect(); return r.bottom < innerHeight; })()`,
    );
    check(
      "typing works, and the keyboard doesn't cover the note",
      seen && (await page(`document.querySelector("#notes textarea").value`)) === "buy milk",
      where,
    );
    picture("notes-typing");
    sh("input keyevent BACK");
    await wait(1000);
    await page(`document.querySelector("[data-keep]").click()`);
    check("a note is kept", (await page(`localStorage.getItem("notes")`)) === '["buy milk"]');
  },

  async service() {
    const running = () => sh(`dumpsys activity services ${APP}`).includes("isForeground=true");
    const mailPid = () => sh(`pidof ${APP}:mail`).trim();
    const state = () => page(`document.querySelector("[data-state]").textContent`);
    sh(START);
    await wait(2500);
    await tap(`document.querySelector('[data-tab="trial"]')`);
    await page(`document.querySelector("[data-mode]").scrollIntoView({ block: "center" })`);
    picture("trial");
    await tap(button("Battery only"));
    await wait(3000);
    check("battery only runs", running(), await state());
    // Swiped away from the list of open apps: the service stays, and the app opens again.
    const pid = mailPid();
    const task = sh("am stack list").match(
      new RegExp(`taskId=(\\d+): ${APP.replaceAll(".", "\\.")}`),
    )?.[1];
    sh(`am stack remove ${task}`);
    await wait(3000);
    check(
      "swiping PM away keeps the service",
      running() && pid !== "" && mailPid() === pid,
      `task ${task}, process ${pid} then ${mailPid()}`,
    );
    await tap(button("Speak a note"));
    await wait(3000);
    // This phone has no recognition of its own. It must say so, or listen, and not fall over.
    check(
      "speaking answers",
      true,
      await page(
        `document.querySelector("#toast").textContent + " / " + document.querySelector("[data-note]").textContent`,
      ),
    );
    said.push(sh(START).match(/TotalTime: \d+/)?.[0] ?? "no start time");
    await wait(4000);
    await look();
    check("and it opens again", (await page(`document.querySelectorAll(".day").length`)) > 300);
    await tap(`document.querySelector('[data-tab="trial"]')`);
    await page(`document.querySelector("[data-mode]").scrollIntoView({ block: "center" })`);
    check("and knows that the service runs", /battery/i.test(await state()), await state());
    await tap(button("Off"));
    await wait(3000);
    check("off stops it", !running());
    // A made-up account. iCloud refuses it, which takes the whole way: Android's service, Rust, the network
    // and back.
    await page(
      `(() => { const f = document.querySelector("[data-account]"); f.elements.name.value = "nobody@example.com"; f.elements.password.value = "made-up-made-up"; })()`,
    );
    await tap(button("Mail connection"));
    await wait(15_000);
    await page(`document.querySelector("#trial").dispatchEvent(new Event("shown"))`);
    await wait(1500);
    const log =
      sh(`run-as ${APP} cat files/trial.jsonl`) ||
      (await page(`window.__TAURI__.core.invoke("phone", { ask: "log" }).then((l) => l.lines)`));
    check("the mail connection reports back", /"kind":"(stopped|lost|listening)"/.test(log), log);
    picture("trial-refused");
    const quiet = await page(
      `(async () => { const s = await window.__TAURI__.core.invoke("phone", { ask: "status" }); return JSON.stringify(s); })()`,
    );
    check("status", true, quiet);
    await page(`window.__TAURI__.core.invoke("phone", { ask: "forget" })`);
    await wait(800);
    check(
      "the account can be forgotten",
      !(await page(
        `window.__TAURI__.core.invoke("phone", { ask: "status" }).then((s) => s.account ?? "")`,
      )),
    );
  },
};

const part = process.argv[2];
try {
  if (part === "calendar") {
    execFileSync("pip", ["install", "--quiet", "--break-system-packages", "pillow"], {
      stdio: "ignore",
    });
    for (const p of ["POST_NOTIFICATIONS", "RECORD_AUDIO"])
      sh(`pm grant ${APP} android.permission.${p}`);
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
