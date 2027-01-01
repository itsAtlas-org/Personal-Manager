// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Presses, switches and what is typed. An element says in its data- attributes what it stands for.
import { stayLinked } from "./link.js";
import { S, app, keepNote, noteById, remember, remindAll, watchThem } from "./store.js";
import { DO } from "./parts.js";
import { keepDraft, lookPeople } from "./mail.js";
import { searchSoon } from "./settings.js";
import { findPeople } from "./contacts.js";
import { turnAssistant } from "./ai.js";
import { showPart, tickTask } from "./focus.js";
import { tickStone } from "./projects.js";
import { tickPile, turnRule } from "./tidy.js";
import { typedTime } from "./calendar.js";
import { read } from "./read.js";
import { phone, why } from "./engine.js";

const pair = (s) => {
  const at = s.lastIndexOf(":");
  return [s.slice(0, at), +s.slice(at + 1)];
};

/** A switch was moved. */
async function turned(key, on) {
  if (key.startsWith("cal:")) {
    if (on) delete S.hidden[key.slice(4)];
    else S.hidden[key.slice(4)] = 1;
    remember();
    app.events();
    remindAll();
    return;
  }
  if (key.startsWith("as.")) return turnAssistant(key.slice(3), on);
  if (key.startsWith("focus.")) return showPart(key.slice(6), on);
  if (/^(ev|te)\./.test(key)) {
    S[key.slice(0, 2)][key.slice(3)] = on;
    return app.draw();
  }
  S.on[key] = on;
  remember();
  app.draw();
  if (key === "always" || key === "saver") stayLinked();
  const mail = key === "al-mail" || key.startsWith("away-");
  let quiet = false;
  if (on && (mail || key === "al-ev" || key === "always")) {
    quiet = (await phone("notify").catch(() => null))?.notify === false;
    if (quiet) {
      S.sheet = ["Quiet", ""];
      app.draw();
    }
  }
  if (key === "al-ev" || key === "home-names") remindAll();
  if (mail) {
    await watchThem().catch((e) => app.say(why(e), { icon: "x" }));
  }
  // Without this Android ends the connection after a while in a pocket.
  if (["al-mail", "always"].includes(key) && on && !quiet && S.phone.unlimited === false)
    await phone("unlimited").catch(() => {});
  app.status();
}

/** Something was typed into the field that stands for `path`. */
function typed(path, value) {
  const at = path.indexOf(".");
  if (at < 0) {
    S[path] = value;
    if (path === "q") searchSoon();
    if (path === "pq") findPeople(value).catch((e) => app.say(why(e), { icon: "x" }));
    return app.draw();
  }
  const [what, key] = [path.slice(0, at), path.slice(at + 1)];
  if (what === "note") {
    const n = noteById(S.arg);
    if (!n) return;
    n[key] = value;
    return keepNote(n);
  }
  S[what][key] = value;
  if (what === "draft") return keepDraft();
  if (path === "who.q") lookPeople();
  if (path === "ev.txt" && S.ev.over) {
    // A day or a time that was picked by hand stands until the words name another one.
    const said = read(value).said ?? {};
    if (said.day) delete S.ev.over.day;
    if (said.s) {
      delete S.ev.over.s;
      delete S.ev.over.len;
    }
  }
  if (what !== "form" && what !== "code") app.draw();
}

export function typing(root, { press, grow }) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (b) press(b.dataset.go);
  });
  root.addEventListener("input", (e) => {
    const { in: path, item } = e.target.dataset;
    if (item) {
      const [id, i] = pair(item);
      const n = noteById(id);
      if (n?.items[i]) {
        n.items[i][0] = e.target.value;
        keepNote(n);
      }
    } else if (path) typed(path, e.target.value);
    if (e.target.dataset.grow !== undefined) grow(root);
  });
  root.addEventListener("click", (e) => {
    if (e.target.dataset?.project !== undefined) S.picking = 1;
  });
  root.addEventListener("cancel", () => (S.picking = 0), true);
  root.addEventListener("change", (e) => {
    const t = e.target;
    const { tg, bar, task, stone, tick, time, remat, project, pile, rule } = t.dataset;
    if (tg) turned(tg, t.checked ? 1 : 0);
    else if (bar) press(`!bartick:${bar}`);
    else if (task) tickTask(+task, t.checked);
    else if (stone) tickStone(+stone, t.checked);
    else if (pile) tickPile(+pile, t.checked);
    else if (rule) turnRule(+rule, t.checked);
    else if (tick) {
      const [id, i] = pair(tick);
      const n = noteById(id);
      if (!n?.items[i]) return;
      n.items[i][1] = t.checked ? 1 : 0;
      keepNote(n, true);
      setTimeout(app.draw, 260);
    } else if (project !== undefined) {
      S.picking = 0;
      t.files[0]?.text().then(DO.projectfile);
      t.value = "";
    } else if (time) {
      if (t.value) typedTime(time, t.value);
    } else if (remat !== undefined && t.value) press(`!noterem:${new Date(t.value).getTime()}`);
  });
  root.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.isComposing) return;
    if (e.key === "Enter" && t.dataset.enter) {
      e.preventDefault();
      press(`!${t.dataset.enter.replace(/^!/, "")}`);
    } else if (e.key === "Enter" && t.localName === "input" && t.type !== "checkbox") {
      e.preventDefault();
      if (t.enterKeyHint === "next") {
        const all = [
          ...root.querySelectorAll("#over input, #over textarea, #base input, #base textarea"),
        ];
        all[all.indexOf(t) + 1]?.focus();
      } else t.blur();
    } else if (e.key === "Backspace" && t.dataset.item && !t.value) {
      e.preventDefault();
      const [, i] = pair(t.dataset.item);
      press(`!noitem:${i}`);
      press(`!focus:${i ? `it${i - 1}` : "add"}`);
    }
  });
}
