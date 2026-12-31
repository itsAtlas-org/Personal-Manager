// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// 5,000 made-up mails in one long list, drawn a hundred at a time as they come near. A swipe to the right
// files, a swipe to the left archives.

import { $, buzz, close, dice, el, icon, open, toast } from "./kit.js";
import { moving } from "./feel.js";

const MAILS = 5000;
const PIECE = 50;
const FIRST =
  "Mira Juno Sam Priya Noor Elio Tove Ines Marek Ayo Lena Theo Suri Pavel Hana Otis".split(" ");
const LAST = "Park Holt Vega Lind Okoro Marsh Costa Weil Brandt Sato Quill Reyes Adler Finch".split(
  " ",
);
const SHOPS = [
  "Harbour Books",
  "Tern Rail",
  "Fern & Co",
  "City Library",
  "Bright Energy",
  "Old Mill Choir",
];
const ABOUT = [
  "Notes from this morning",
  "Your order is on its way",
  "Could we move Thursday?",
  "Draft for the spring fair",
  "Photos from the weekend",
  "Invoice for December",
  "Rehearsal times",
  "Quick question about the printer",
  "Tickets for the 14th",
  "Minutes, and two things to decide",
  "Your book is ready to collect",
  "Re: Table for six",
];
const TEXT = [
  "Thanks for coming by. I wrote down what we agreed, have a look when you have a moment.",
  "It should arrive between nine and one. You can choose another day until this evening.",
  "Something came up on my side. Would the afternoon work for you, any time after three?",
  "I put the numbers in the second part. The first page still needs a picture.",
  "The light was lovely. I'll bring the prints next time we meet.",
  "Nothing to do for you here, this is only so that you know.",
];

function mail(i) {
  const roll = dice(31 * (i + 7));
  const pick = (from) => from[Math.floor(roll() * from.length)];
  const at = new Date(Date.now() - i * 47 * 60_000 - roll() * 1_800_000);
  return {
    i,
    who: roll() < 0.3 ? pick(SHOPS) : `${pick(FIRST)} ${pick(LAST)}`,
    what: pick(ABOUT),
    text: pick(TEXT),
    fresh: i < 6 || roll() < 0.08,
    at,
  };
}

function when(at) {
  const now = new Date();
  if (at.toDateString() === now.toDateString())
    return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const year = at.getFullYear() === now.getFullYear() ? {} : { year: "2-digit" };
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...year });
}

function row(m) {
  const node = el(`<div class="row"><div class="under" hidden></div>
    <button class="face"><span class="who"></span><span class="when"></span><span class="what"></span><span class="text"></span></button></div>`);
  if (m.fresh) node.classList.add("new");
  $(".who", node).textContent = m.who;
  $(".when", node).textContent = when(m.at);
  $(".what", node).textContent = m.what;
  $(".text", node).textContent = m.text;
  node.mail = m;
  return node;
}

function read(node) {
  const m = node.mail;
  node.classList.remove("new");
  const page =
    el(`<article class="read"><header class="head"><button class="icon" aria-label="Back">${icon("back")}</button></header>
    <div class="scroll"><div class="body"><h2></h2><p class="dim"></p><div></div></div></div></article>`);
  $("button", page).onclick = close;
  $("h2", page).textContent = m.what;
  $("p", page).textContent =
    `${m.who}, ${m.at.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`;
  const roll = dice(m.i + 99);
  const paragraphs = [
    m.text,
    ...Array.from(
      { length: 2 + Math.floor(roll() * 9) },
      () => TEXT[Math.floor(roll() * TEXT.length)],
    ),
  ];
  for (const t of paragraphs) {
    const p = Object.assign(document.createElement("p"), { textContent: t });
    p.style.marginTop = "14px";
    $(".body > div", page).append(p);
  }
  open(page);
}

export function inbox(tab) {
  tab.innerHTML = `<header class="head"><h1>All inboxes</h1><span class="dim">${MAILS.toLocaleString("en-GB")} invented mails</span></header>
    <div class="scroll" id="list"></div>`;
  const list = $("#list", tab);
  let made = 0;
  function more() {
    const piece = el('<div class="piece"></div>');
    for (let k = 0; k < PIECE && made < MAILS; k++) piece.append(row(mail(made++)));
    list.append(piece);
  }
  for (let k = 0; k < 4; k++) more();
  // The rest in the phone's free moments, so that the list opens at once.
  const idle = window.requestIdleCallback ?? ((f) => setTimeout(f, 16));
  const rest = () => {
    more();
    if (made < MAILS) idle(rest);
  };
  idle(rest);
  list.addEventListener("scroll", () => moving("mail"), { passive: true });

  let swipe = null;
  let quiet = 0;
  list.addEventListener("pointerdown", (ev) => {
    const node = ev.target.closest(".row");
    if (node && ev.isPrimary)
      swipe = {
        node,
        x: ev.clientX,
        y: ev.clientY,
        on: false,
        last: ev.clientX,
        t: ev.timeStamp,
        speed: 0,
      };
  });
  list.addEventListener("pointermove", (ev) => {
    if (!swipe) return;
    const dx = ev.clientX - swipe.x;
    const face = $(".face", swipe.node);
    const under = $(".under", swipe.node);
    if (!swipe.on) {
      if (Math.abs(ev.clientY - swipe.y) > 10) return void (swipe = null);
      if (Math.abs(dx) < 10) return;
      swipe.on = true;
      face.style.transition = "none";
      under.hidden = false;
      list.setPointerCapture(ev.pointerId);
    }
    moving("swipe");
    const left = dx < 0;
    if (swipe.left !== left) {
      swipe.left = left;
      under.classList.toggle("left", left);
      under.innerHTML = icon(left ? "archive" : "folder");
    }
    const past = Math.abs(dx) > innerWidth * 0.3;
    if (past !== swipe.past) {
      if (past) buzz(8);
      swipe.past = past;
    }
    if (ev.timeStamp > swipe.t) swipe.speed = (ev.clientX - swipe.last) / (ev.timeStamp - swipe.t);
    swipe.last = ev.clientX;
    swipe.t = ev.timeStamp;
    face.style.transform = `translateX(${dx}px)`;
  });
  function finish(ev) {
    if (!swipe?.on) return void (swipe = null);
    const { node, left, past, speed } = swipe;
    swipe = null;
    const face = $(".face", node);
    const flung = left ? speed < -0.6 : speed > 0.6;
    face.style.transition = "transform .18s ease-out";
    if (ev.type === "pointercancel" || !(past || flung)) {
      face.style.transform = "";
      return void setTimeout(() => ($(".under", node).hidden = true), 180);
    }
    face.style.transform = `translateX(${left ? -100 : 100}%)`;
    setTimeout(() => node.classList.add("gone"), 140);
    toast(
      left ? "Archived" : `Filed in ${["Travel", "Home", "Choir"][node.mail.i % 3]}`,
      "Undo",
      () => {
        node.classList.remove("gone");
        face.style.transform = "";
        setTimeout(() => ($(".under", node).hidden = true), 180);
      },
    );
    // The press that ends a swipe isn't a press on the mail.
    quiet = performance.now() + 60;
  }
  list.addEventListener("pointerup", finish);
  list.addEventListener("pointercancel", finish);
  list.addEventListener("click", (ev) => {
    const node = ev.target.closest(".row");
    if (performance.now() < quiet) return;
    if (node && !node.classList.contains("gone")) read(node);
  });
}
