// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Three days at a time, over a year. Swiping is Android's own scrolling with a stop at every day, so the
// page has nothing to do while a finger moves it. Two fingers squeeze the hours. Holding draws an event,
// or picks one up. All events are made up.

import { $, buzz, close, dice, el, keep, kept, open, toast } from "./kit.js";
import { moving } from "./feel.js";

const DAYS = 366;
const HOLD = 320;
const DAY = 86_400_000;
const NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

const today = new Date();
today.setHours(12, 0, 0, 0);
const HERE = 120;
const dayAt = (i) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() + i - HERE, 12);
const clock = (h) =>
  `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`;

const WORK = [
  "Stand-up",
  "Call with Juno",
  "Plan the spring fair",
  "Workshop notes",
  "Review with Mira",
  "Quiet hour",
  "Printer visit",
  "Budget check",
];
const LIFE = [
  "Lunch with Priya",
  "Swimming",
  "Dentist",
  "Choir",
  "Dinner at Sam's",
  "Market",
  "Library",
];

function invent(i) {
  const roll = dice(7919 * (i + 1));
  const weekend = [0, 6].includes(dayAt(i).getDay());
  const made = [];
  const many = weekend ? 1 + roll() * 2 : 4 + roll() * 3;
  let at = weekend ? 10 : 8.5 + Math.floor(roll() * 3) / 4;
  for (let n = 0; n < Math.floor(many); n++) {
    const long = [0.25, 0.5, 0.5, 1, 1, 1.5, 2][Math.floor(roll() * 7)];
    const own = weekend || at > 17 || roll() < 0.2;
    const from = own ? LIFE : WORK;
    made.push({
      at,
      long,
      what: from[Math.floor(roll() * from.length)],
      c: own ? 1 : roll() < 0.3 ? 2 : 0,
    });
    // Now and then two at once.
    if (roll() < 0.12 && long >= 0.5) {
      made.at(-1).side = 1;
      made.push({ at, long, what: WORK[Math.floor(roll() * WORK.length)], c: 3, side: 2 });
    }
    at += long + [0, 0.25, 0.5, 1, 2][Math.floor(roll() * 5)];
    if (at > 21) break;
  }
  return made;
}

export function calendar(tab) {
  const own = kept("events", []);
  tab.innerHTML = `
    <header class="head"><h1></h1><button class="chip" data-today>Today</button></header>
    <div class="cal"><div class="days"><div class="gutter"><div class="corner"></div><div class="hours"></div></div></div></div>`;
  const cal = $(".cal", tab);
  const days = $(".days", tab);
  const title = $("h1", tab);
  for (let h = 1; h < 24; h++) {
    const label = el(`<span>${h}</span>`);
    label.style.top = `calc(${h} * var(--h))`;
    $(".gutter .hours", tab).append(label);
  }

  function paint(e, box) {
    const node = el('<div class="ev"></div>');
    node.style.setProperty("--at", e.at);
    node.style.setProperty("--long", e.long);
    node.style.setProperty("--c", `var(--c${e.c})`);
    if (e.side) node.classList.add(e.side === 1 ? "half" : "half2");
    node.append(e.what);
    if (e.long >= 0.75)
      node.append(Object.assign(document.createElement("small"), { textContent: clock(e.at) }));
    node.event = e;
    box.append(node);
    return node;
  }

  const boxes = [];
  for (let i = 0; i < DAYS; i++) {
    const d = dayAt(i);
    const day = el(
      `<div class="day"><h2>${NAMES[d.getDay()]} <b>${d.getDate()}</b></h2><div class="hours"></div></div>`,
    );
    const box = $(".hours", day);
    if (i === HERE) {
      day.classList.add("today");
      const line = el('<div class="now"></div>');
      const now = new Date();
      line.style.setProperty("--at", now.getHours() + now.getMinutes() / 60);
      box.append(line);
    }
    for (const e of invent(i)) paint(e, box);
    box.day = i;
    boxes.push(box);
    days.append(day);
  }
  const dated = (i) => dayAt(i).toDateString();
  for (const e of own) {
    const box = boxes.find((b) => dated(b.day) === e.date);
    if (box) paint(e, box);
  }

  const wide = () => boxes[1].parentNode.offsetLeft - boxes[0].parentNode.offsetLeft;
  const gutter = () => $(".gutter", tab).offsetWidth;
  const head = () => $(".corner", tab).offsetHeight;
  const show = (i, how = "instant") => cal.scrollTo({ left: i * wide(), behavior: how });

  let shown;
  cal.addEventListener(
    "scroll",
    () => {
      moving("calendar");
      const first = dayAt(Math.round(cal.scrollLeft / wide()));
      const name = `${MONTHS[first.getMonth()]} ${first.getFullYear()}`;
      if (name !== shown) title.textContent = shown = name;
    },
    { passive: true },
  );
  $("[data-today]", tab).onclick = () => show(HERE, "smooth");

  let high = kept("hour", 40);
  // Whole points only: with a third of the width in fractions, the stop at each day lies a hair beside
  // where Android can stand, and scrolling up or down slips to the next day.
  const setWide = () => {
    const many = cal.clientWidth >= 600 ? 5 : 3;
    const day = Math.floor((cal.clientWidth - 36) / many);
    cal.style.setProperty("--day", `${day}px`);
    cal.style.setProperty("--gutter", `${cal.clientWidth - many * day}px`);
  };
  const setHigh = (h) => {
    const least = (cal.clientHeight - head()) / 24;
    high = Math.min(140, Math.max(least, h));
    cal.style.setProperty("--h", `${high}px`);
  };

  // --- fingers ---------------------------------------------------------------------------------------
  let pinch = null;
  let hold = null; // a finger that is down and hasn't moved
  let drag = null; // what is being drawn or moved

  const spot = (x, y) => {
    const box = boxes[Math.floor((cal.scrollLeft + x - gutter()) / wide())];
    const hour = (cal.scrollTop + y - cal.getBoundingClientRect().top - head()) / high;
    return { box, hour: Math.min(23.99, Math.max(0, hour)) };
  };
  const quarter = (h) => Math.round(h * 4) / 4;

  function begin() {
    const { x, y, target } = hold;
    hold = null;
    buzz();
    const at = spot(x, y);
    const node = target.closest(".ev");
    if (node) {
      node.classList.add("moving");
      drag = {
        node,
        move: true,
        grip: at.hour - node.event.at,
        x,
        y,
        was: { ...node.event, box: node.parentNode },
      };
    } else if (at.box) {
      const from = Math.floor(at.hour * 4) / 4;
      const e = { at: from, long: 0.25, what: "New event", c: 0 };
      const fresh = paint(e, at.box);
      fresh.classList.add("new");
      drag = { node: fresh, from, x, y };
    }
    if (drag) requestAnimationFrame(follow);
  }

  function put(node, at, long) {
    node.event.at = at;
    node.event.long = long;
    node.style.setProperty("--at", at);
    node.style.setProperty("--long", long);
  }

  /** While something is held: put it under the finger, and scroll when the finger is near an edge. */
  function follow() {
    if (!drag) return;
    const r = cal.getBoundingClientRect();
    const near = (d) => (d < 48 ? (48 - d) / 5 : 0);
    cal.scrollTop += near(r.bottom - drag.y) - near(drag.y - r.top - head());
    moving("drawing");
    const { box, hour } = spot(drag.x, drag.y);
    if (drag.move) {
      const e = drag.node.event;
      const at = Math.min(24 - e.long, Math.max(0, quarter(hour - drag.grip)));
      if (box && box !== drag.node.parentNode) box.append(drag.node);
      put(drag.node, at, e.long);
    } else {
      const to = quarter(hour);
      const [a, b] =
        to >= drag.from ? [drag.from, Math.max(to, drag.from + 0.25)] : [to, drag.from + 0.25];
      put(drag.node, a, b - a);
    }
    requestAnimationFrame(follow);
  }

  function letGo() {
    const { node, move, was } = drag;
    drag = null;
    const e = node.event;
    if (move) {
      node.classList.remove("moving");
      if (e.at === was.at && node.parentNode === was.box) return;
      const small = $("small", node);
      if (small) small.textContent = clock(e.at);
      toast(`Moved to ${clock(e.at)}`, "Undo", () => {
        was.box.append(node);
        put(node, was.at, was.long);
        if (small) small.textContent = clock(was.at);
      });
    } else {
      name(node);
    }
  }

  function name(node) {
    const e = node.event;
    const box = el(`<form class="box"><h2>New event</h2><p class="dim"></p>
      <input class="field" aria-label="Name" placeholder="Name" autocomplete="off" />
      <button class="press main">Save</button></form>`);
    $("p", box).textContent =
      `${dated(node.parentNode.day)}, ${clock(e.at)} to ${clock(e.at + e.long)}`;
    let saved = false;
    box.onsubmit = (ev) => {
      ev.preventDefault();
      saved = true;
      e.what = $("input", box).value.trim() || "New event";
      const kin = paint(e, node.parentNode);
      node.remove();
      own.push({ ...e, date: dated(kin.parentNode.day) });
      keep("events", own);
      close();
    };
    open(box, "sheet");
    addEventListener("popstate", () => saved || node.remove(), { once: true });
  }

  // Android looks for a day to stop at after scrolling up or down too, and picks a neighbour. So there
  // are stops only while a finger moves sideways.
  let start = null;
  cal.addEventListener(
    "touchmove",
    (ev) => {
      const t = ev.touches[0];
      const [dx, dy] = [Math.abs(t.clientX - start?.clientX), Math.abs(t.clientY - start?.clientY)];
      if (start && dx + dy > 6) {
        cal.classList.toggle("upright", dy > dx * 2);
        start = null;
      }
    },
    { passive: true },
  );
  cal.addEventListener(
    "touchstart",
    (ev) => {
      start = ev.touches.length === 1 ? ev.touches[0] : null;
      clearTimeout(hold?.timer);
      hold = null;
      if (ev.touches.length === 2 && !drag) {
        const [a, b] = ev.touches;
        const middle = (a.clientY + b.clientY) / 2 - cal.getBoundingClientRect().top - head();
        pinch = {
          apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
          high,
          middle,
          hour: (cal.scrollTop + middle) / high,
        };
      } else if (ev.touches.length === 1) {
        const { clientX: x, clientY: y } = ev.touches[0];
        if (y < cal.getBoundingClientRect().top + head() || x < gutter()) return;
        hold = { x, y, target: ev.target, timer: setTimeout(begin, HOLD) };
      }
    },
    { passive: true },
  );
  cal.addEventListener(
    "touchmove",
    (ev) => {
      if (pinch && ev.touches.length === 2) {
        if (ev.cancelable) ev.preventDefault();
        const [a, b] = ev.touches;
        moving("pinch");
        setHigh(
          (pinch.high * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) / pinch.apart,
        );
        cal.scrollTop = pinch.hour * high - pinch.middle;
      } else if (drag) {
        if (ev.cancelable) ev.preventDefault();
        drag.x = ev.touches[0].clientX;
        drag.y = ev.touches[0].clientY;
      } else if (hold) {
        const t = ev.touches[0];
        const [dx, dy] = [Math.abs(t.clientX - hold.x), Math.abs(t.clientY - hold.y)];
        if (Math.hypot(dx, dy) > 9) {
          clearTimeout(hold.timer);
          hold = null;
        }
      }
    },
    { passive: false },
  );
  const end = (ev) => {
    clearTimeout(hold?.timer);
    hold = null;
    if (pinch && ev.touches.length < 2) {
      pinch = null;
      keep("hour", high);
    }
    if (drag) letGo();
  };
  cal.addEventListener("touchend", end);
  cal.addEventListener("touchcancel", end);
  cal.addEventListener("contextmenu", (ev) => ev.preventDefault());

  addEventListener("resize", () => {
    const i = Math.round(cal.scrollLeft / wide());
    setWide();
    setHigh(high);
    show(i);
  });
  setWide();
  setHigh(high);
  show(HERE);
  cal.scrollTop = 7.5 * high;
}
