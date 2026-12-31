// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The week's questions and their answers so far.

import { $, el, keep, kept, phone, toast } from "./kit.js";
import { feel, forgetFeel } from "./feel.js";
import { read, sums } from "./sums.js";

const ASKS = [
  ["calendar", "Swiping the calendar, next to Notion Calendar"],
  ["mail", "Scrolling the mail, next to Gmail"],
  ["swipe", "Swiping a mail away, next to Gmail"],
];
const ANSWERS = ["Worse", "Same", "Better"];

const seconds = (s) => (s === null ? "none yet" : s < 90 ? `${s} s` : `${Math.round(s / 60)} min`);
const hours = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`);
const use = (r) =>
  r.hours < 1
    ? "needs an hour"
    : `${r.perHour.toFixed(1)}% an hour${r.milliamps === null ? "" : ` (${Math.round(r.milliamps)} mA)`}`;

const facts = (rows) => {
  const list = el('<dl class="facts"></dl>');
  for (const [name, value] of rows)
    list.append(
      Object.assign(document.createElement("dt"), { textContent: name }),
      Object.assign(document.createElement("dd"), { textContent: value }),
    );
  return list;
};

function results(s) {
  return [
    ["Mails told", String(s.mails.count)],
    ["Usual delay", seconds(s.mails.middle)],
    ["Longest delay", seconds(s.mails.longest)],
    ["Usual delay, screen off", seconds(s.asleep.middle)],
    ["Longest delay, screen off", seconds(s.asleep.longest)],
    ["Connected", hours(s.connected)],
    ["Without a connection", `${hours(s.away)}, lost ${s.lost} times`],
    ["Battery, screen off, connected", use(s.open)],
    ["Battery, screen off, without PM's connection", use(s.plain)],
  ];
}

function smooth() {
  const names = {
    calendar: "Calendar",
    pinch: "Pinching",
    drawing: "Drawing an event",
    mail: "Mail",
    swipe: "Swiping a mail",
  };
  return Object.entries(feel()).map(([k, f]) => [
    names[k] ?? k,
    `${((100 * f.late) / f.frames).toFixed(1)}% late of ${f.frames}, ${f.hz} a second`,
  ]);
}

export function trial(tab) {
  tab.innerHTML = `<header class="head"><h1>Trial</h1></header><div class="scroll"><div class="pad">
    <section><h2>How does it feel?</h2><p class="dim">Change an answer whenever you change your mind.</p><div data-asks></div></section>
    <section><h2>New mail within seconds</h2>
      <p class="dim" data-state></p>
      <form data-account><input class="field" name="name" type="email" autocomplete="off" placeholder="iCloud address" aria-label="iCloud address" />
        <input class="field" name="password" type="password" autocomplete="off" placeholder="App-specific password" aria-label="App-specific password" />
        <p class="dim" style="margin-top:8px">Make one at account.apple.com, under Sign-In and Security. It stays on this phone, encrypted. PM only reads your inbox.</p></form>
      <div data-battery hidden><button class="press">Let PM run in the background</button></div>
      <div class="choice" role="group" aria-label="What runs in the background" data-mode>
        <button data-is="mail">Mail connection</button><button data-is="battery">Battery only</button><button data-is="off">Off</button></div>
      <p class="dim" style="margin-top:8px">For the battery, leave one night on Mail connection and one on Battery only, both without the cable.</p>
      <button class="press" data-forget hidden>Forget this account</button></section>
    <section><h2>Results so far</h2><div data-results></div>
      <div class="pair"><button class="press main" data-share>Send the results</button><button class="press" data-clear>Start over</button></div>
      <p class="dim" style="margin-top:8px">Only numbers. No names, subjects or notes.</p></section></div></div>`;

  const answers = kept("answers", {});
  for (const [id, words] of ASKS) {
    const ask = el('<div class="ask"><p></p><div class="choice" role="group"></div></div>');
    $("p", ask).textContent = words;
    const group = $(".choice", ask);
    group.setAttribute("aria-label", words);
    for (const a of ANSWERS) {
      const b = Object.assign(document.createElement("button"), { textContent: a });
      b.setAttribute("aria-pressed", String(answers[id] === a));
      b.onclick = () => {
        answers[id] = a;
        keep("answers", answers);
        for (const o of group.children) o.setAttribute("aria-pressed", String(o === b));
      };
      group.append(b);
    }
    $("[data-asks]", tab).append(ask);
  }

  let now = null;
  let log = [];
  async function look() {
    try {
      now = await phone("status");
      log = read((await phone("log")).lines);
    } catch (e) {
      $("[data-state]", tab).textContent = String(e);
      return;
    }
    const known = Boolean(now.account);
    $("[data-state]", tab).textContent = known
      ? `${now.account}: ${now.state}`
      : now.mode === "battery"
        ? "No account yet. Battery only is running."
        : now.state === "off"
          ? "No account yet."
          : `No account yet. ${now.state}`;
    $("[data-account]", tab).hidden = known;
    $("[data-forget]", tab).hidden = !known;
    $("[data-battery]", tab).hidden = now.unlimited;
    for (const b of $("[data-mode]", tab).children)
      b.setAttribute("aria-pressed", String(b.dataset.is === now.mode));
    $("[data-results]", tab).replaceChildren(facts([...results(sums(log)), ...smooth()]));
  }

  $("[data-mode]", tab).onclick = async (ev) => {
    const mode = ev.target.dataset.is;
    if (!mode) return;
    const form = $("[data-account]", tab);
    const args = { mode };
    const name = form.elements.name.value.trim();
    // Apple shows it in four groups. It works with or without the dashes, but not with spaces.
    const password = form.elements.password.value.replace(/\s/g, "");
    if (mode === "mail" && !now?.account && name && password)
      Object.assign(args, { name, password });
    try {
      await phone("watch", args);
      form.reset();
    } catch (e) {
      toast(String(e));
    }
    look();
    setTimeout(look, 2500);
  };
  $("[data-account]", tab).onsubmit = (ev) => {
    ev.preventDefault();
    $('[data-is="mail"]', tab).click();
  };
  $("[data-battery] button", tab).onclick = () => phone("unlimited").catch((e) => toast(String(e)));
  $("[data-forget]", tab).onclick = async () => {
    await phone("forget").catch((e) => toast(String(e)));
    look();
  };
  $("[data-clear]", tab).onclick = () => {
    const button = $("[data-clear]", tab);
    if (button.dataset.sure) {
      phone("clear").catch(() => {});
      forgetFeel();
      keep("speech", []);
      look();
    }
    button.textContent = button.dataset.sure ? "Start over" : "Delete all results?";
    if (button.dataset.sure) delete button.dataset.sure;
    else button.dataset.sure = "yes";
  };
  $("[data-share]", tab).onclick = () => {
    const speech = kept("speech", []).map(
      (s) =>
        `sentence ${s.sentence}: wrong words of ${s.words}, PM ${s.pm}, keyboard ${s.keyboard}, first words ${s.first ?? "?"} ms`,
    );
    const text = [
      `PM trial, ${now?.phone ?? "no phone"}`,
      ...ASKS.map(([id, words]) => `${words}: ${answers[id] ?? "no answer"}`),
      ...[...results(sums(log)), ...smooth()].map(([a, b]) => `${a}: ${b}`),
      ...speech,
    ].join("\n");
    phone("share", { text }).catch((e) => toast(String(e)));
  };
  document.addEventListener("visibilitychange", () => document.hidden || look());
  tab.addEventListener("shown", look);
  setInterval(() => tab.hidden || document.hidden || look(), 15_000);
}
