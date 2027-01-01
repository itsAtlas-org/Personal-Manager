// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hours of one, three or seven days, over three years. Swiping is Android's own scrolling with a stop
// at every day, so the page has nothing to do while a finger moves it. Two fingers squeeze the hours.
// Holding draws an event, or picks one up. A day's events are drawn when it comes near.

import { DAYN, NOW, TODAY, hm, label, long, mondayOf, moment, wd } from "./days.js";
import { phone } from "./engine.js";
import { esc, ic, mix } from "./look.js";
import { S, eventsOn, lastingIn, wantDays } from "./store.js";
import { view } from "./view.js";

export const FIRST = mondayOf(TODAY - 400);
export const LAST = FIRST + 7 * 170 - 1;
const HOLD = 320;
const LANE = 25;
/** Days drawn on each side of the ones in sight. */
const NEAR = 12;

const el = (html) => {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content.firstElementChild;
};
/** A short tremble of the phone, unless the battery is to be spared. */
export const buzz = () => S.on.saver || phone("buzz").catch(() => {});

/** `then` hears what the finger did: `day` (another day came to the front), `open`, `make`, `shift`. */
export function hours(then) {
  const root = el(`<div class="cal"><div class="days"><div class="lasting"></div><div class="cols">
    <div class="gutter"><button type="button" class="corner"></button><div class="hours"></div></div></div></div></div>`);
  const [cal, days] = [root, root.firstElementChild];
  const [strip, cols] = days.children;
  const gutter = cols.firstElementChild;
  const [corner, scale] = gutter.children;
  const boxes = [];
  let L = null;
  let many = 0;
  let look = "";
  let paint = () => "";
  let open = false;
  let zoom = 1;
  let first = -1;
  let drawn = new Set();

  for (let n = FIRST; n <= LAST; n++) {
    const day = el(
      `<div class="day"><div class="top"><button type="button" class="name" data-go="!goday:${n}" aria-label="${long(n)}"></button></div><div class="hours"></div></div>`,
    );
    const box = day.lastElementChild;
    box.day = n;
    boxes.push(box);
    cols.append(day);
  }
  const line = el('<div class="now"></div>');

  const wide = () => dayWide;
  const at = () => Math.round(cal.scrollLeft / wide());
  let dayWide = 120;
  let gutterWide = 42;
  let top = 0;
  let high = S.hh;
  /** What Skylight's bar, which floats over the page, takes of the lower edge. */
  let under = 0;

  // --- what a day looks like ----------------------------------------------------------------------

  /** Events that overlap stand side by side. */
  function columns(list) {
    const out = [];
    let group = [];
    let end = -1;
    const close = () => {
      const free = [];
      const placed = group.map((e) => {
        let c = free.findIndex((x) => x <= e.s);
        if (c < 0) c = free.push(0) - 1;
        free[c] = e.e;
        return [e, c];
      });
      for (const [e, c] of placed) out.push([e, c, free.length]);
      group = [];
    };
    for (const e of list) {
      if (group.length && e.s >= end) {
        close();
        end = -1;
      }
      group.push(e);
      // A very short one still takes the room of its name.
      end = Math.max(end, e.e, e.s + 0.25);
    }
    if (group.length) close();
    return out;
  }

  const one = ([e, c, n]) => {
    const long = Math.min(e.e, 24) - e.s;
    const time = many === 1 ? `${hm(e.s)} to ${hm(e.e)}${e.w ? `, ${esc(e.w)}` : ""}` : hm(e.s);
    const asks = e.mine === "no answer yet" ? " asks" : "";
    return `<button type="button" class="ev${asks}" data-ev="${esc(e.id)}" aria-label="${esc(e.n)}, ${hm(e.s)} to ${hm(e.e)}" style="--at:${e.s};--long:${long};left:calc(${(c / n) * 100}% + 1px);width:calc(${100 / n}% - 3px);${paint(e)}"><b>${esc(e.n)}</b>${long >= 0.75 ? `<small>${time}</small>` : ""}</button>`;
  };

  function fill(i) {
    const box = boxes[i];
    if (!box || drawn.has(i)) return;
    drawn.add(i);
    box.innerHTML = columns(eventsOn(box.day).filter((e) => !e.all))
      .map(one)
      .join("");
    if (box.day === TODAY) box.append(line);
    if (ghost && S.make?.day === box.day) box.append(ghost);
  }
  function near() {
    const i = at();
    for (let k = i; k < i + many; k++) fill(k);
    for (let k = 1; k <= NEAR; k++) {
      fill(i - k);
      fill(i + many - 1 + k);
    }
  }

  /** The bars of what lasts days. Each keeps its row while it is swiped past. */
  let lanes = [];
  function bars() {
    const free = [];
    lanes = lastingIn(FIRST, LAST).map((e) => {
      let row = free.findIndex((x) => x < e.day);
      if (row < 0) row = free.push(0) - 1;
      free[row] = e.to;
      return [e, row];
    });
    strip.innerHTML = lanes
      .map(([e, row]) => {
        const from = Math.max(FIRST, e.day);
        const to = Math.min(LAST, e.to);
        return `<button type="button" class="bar" data-go="Event:${esc(e.id)}" aria-label="${esc(e.n)}" style="top:${row * LANE + 1}px;left:calc(var(--gutter) + ${from - FIRST} * var(--day) + 1px);width:calc(${to - from + 1} * var(--day) - 3px);${paint(e)}"><span>${esc(e.n)}</span></button>`;
      })
      .join("");
  }
  function room() {
    const a = FIRST + at();
    const rows = lanes.filter(([e]) => e.day <= a + many - 1 && e.to >= a).map(([, row]) => row);
    const all = rows.length ? Math.max(...rows) + 1 : 0;
    const most = view.short ? 1 : 2;
    const shown = open ? all : Math.min(all, most);
    const rest = rows.filter((r) => r >= shown).length;
    corner.innerHTML =
      all > most ? `<span>${rest ? `+${rest}` : ""}${ic(rest ? "down" : "up", 16, 2)}</span>` : "";
    corner.setAttribute("aria-label", rest ? `Show ${rest} more` : "Show fewer");
    corner.disabled = all <= most;
    strip.style.height = `${shown * LANE + (shown ? 3 : 0)}px`;
    cal.style.setProperty("--strip", strip.style.height);
    const next = head() + shown * LANE + (shown ? 3 : 0);
    if (next !== top) {
      // The hours stay where they are, only the part above them grows. A whole day stays whole.
      const all = whole();
      const by = next - top;
      top = next;
      const was = cal.scrollTop;
      cal.style.setProperty("--top", `${top}px`);
      if (all && cal.clientHeight) setHigh(1);
      if (was > 0) cal.scrollTop = was + by;
    }
  }
  const head = () => (many === 1 ? 0 : many > 5 && !view.wide ? 42 : 34);
  corner.onclick = () => {
    open = !open;
    room();
  };

  let named = "";
  function heads() {
    // There are more than a thousand days: they are only written anew when their names change.
    const now = [TODAY, many === 7, many > 5 && !view.wide].join();
    if (now === named) return;
    named = now;
    for (const box of boxes) {
      const n = box.day;
      const node = box.parentNode;
      node.classList.toggle("today", n === TODAY);
      node.style.scrollSnapAlign = many === 7 && n !== mondayOf(n) ? "none" : "";
      box.previousSibling.firstChild.innerHTML = `${wd(n).slice(0, many > 5 && !view.wide ? 1 : 3)}<b>${label(n)}</b>`;
    }
  }

  function clockNow() {
    line.style.setProperty("--at", NOW);
    const step = high >= (S.zone ? 30 : 22) ? 1 : high >= 13 ? 2 : 3;
    const other = S.zone ? apart(S.zone) : 0;
    let out = "";
    for (let k = 1; k < 24; k++) {
      if (k % step || Math.abs(k - NOW) * high < 13) continue;
      out += `<span style="--at:${k}">${hm(k)}${S.zone ? `<i>${hm(k + other)}</i>` : ""}</span>`;
    }
    scale.innerHTML = `${out}<span class="is" style="--at:${NOW}">${hm(NOW)}</span>`;
  }
  /** How many hours another time zone is ahead of this one. */
  function apart(name) {
    const d = moment(FIRST + Math.max(0, first), 12);
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: name,
        hourCycle: "h23",
        ...{
          year: "numeric",
          month: "numeric",
          day: "numeric",
          hour: "numeric",
          minute: "numeric",
        },
      })
        .formatToParts(d)
        .map((x) => [x.type, +x.value]),
    );
    const there = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const here = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
    return (there - here) / 36e5;
  }

  // --- sizes --------------------------------------------------------------------------------------

  // Whole points only: with a third of the width in fractions, the stop at each day lies a hair beside
  // where Android can stand, and scrolling up or down slips to the next day.
  function setWide() {
    const room = cal.clientWidth;
    const least = L.b === "margin" ? 60 : 42;
    dayWide = Math.floor((room - least) / many);
    gutterWide = room - many * dayWide;
    cal.style.setProperty("--day", `${dayWide}px`);
    cal.style.setProperty("--gutter", `${gutterWide}px`);
  }
  function setHigh(h) {
    const least = api.least();
    high = Math.min(140, Math.max(least, h));
    cal.style.setProperty("--h", `${high}px`);
  }

  /** Whether the whole day is in sight, and no more. */
  const whole = () => high <= api.least() + 0.5;

  let settled;
  let was = [0, 0];
  function moved() {
    if (!cal.isConnected) return;
    was = [cal.scrollLeft, cal.scrollTop];
    const i = at();
    if (i !== first) {
      first = i;
      for (let k = i - 1; k <= i + many; k++) fill(k);
      // A whole week in sight has the same weekday chosen as the one before it.
      S.day = FIRST + i + (many === 7 ? S.day - mondayOf(S.day) : 0);
      then.day(S.day);
    }
    clearTimeout(settled);
    settled = setTimeout(rest, 140);
  }
  function rest() {
    if (finger || !cal.isConnected) return;
    room();
    near();
    wantDays(FIRST + first - 20, FIRST + first + many + 40);
  }
  cal.addEventListener("scroll", moved, { passive: true });

  // --- fingers ------------------------------------------------------------------------------------

  let finger = false;
  let pinch = null;
  let hold = null; // a finger that is down and hasn't moved
  let drag = null; // what is being drawn or moved
  let ghost = null;

  const rect = () => cal.getBoundingClientRect();
  const spot = (x, y) => {
    const r = rect();
    const box = boxes[Math.floor((cal.scrollLeft + (x - r.left) / zoom - gutterWide) / dayWide)];
    const hour = (cal.scrollTop + (y - r.top) / zoom - top) / high;
    return { box, hour: Math.min(24, Math.max(0, hour)) };
  };
  const quarter = (h) => Math.round(h * 4) / 4;

  function shape(node, box, s, e) {
    if (node.parentNode !== box) box.append(node);
    node.style.setProperty("--at", s);
    node.style.setProperty("--long", e - s);
    node.firstChild.textContent = `${hm(s)} to ${hm(e)}`;
  }
  const newGhost = () => el('<div class="ghost"><b></b></div>');

  function begin() {
    const { x, y, target } = hold;
    hold = null;
    const from = spot(x, y);
    const node = target.closest?.(".ev");
    const e = node && eventsOn(node.parentNode.day).find((v) => v.id === node.dataset.ev);
    if (!from.box) return;
    buzz();
    if (e) {
      const free = then.free(e);
      if (free !== true) return then.stuck(free);
      node.classList.add("lifted");
      drag = { node: newGhost(), e, was: node, grip: from.hour - e.s, x, y, box: from.box, s: e.s };
    } else {
      const a = Math.floor(from.hour * 4) / 4;
      drag = {
        node: newGhost(),
        from: a,
        free: true,
        x,
        y,
        y0: y,
        box: from.box,
        s: a,
        end: a + 1,
      };
    }
    requestAnimationFrame(follow);
  }

  /** While something is held: put it under the finger, and scroll when the finger is near an edge. */
  function follow() {
    if (!drag) return;
    const r = rect();
    const reach = (d) => (d < 48 ? (48 - d) / 5 : 0);
    cal.scrollTop += reach(r.bottom - drag.y) - reach(drag.y - r.top - top * zoom);
    const { box, hour } = spot(drag.x, drag.y);
    if (drag.e) {
      const long = drag.e.e - drag.e.s;
      drag.s = Math.min(24 - Math.min(long, 24), Math.max(0, quarter(hour - drag.grip)));
      drag.box = box ?? drag.box;
      shape(drag.node, drag.box, drag.s, drag.s + long);
    } else {
      // Held and let go makes an hour. Moved makes exactly what was drawn.
      if (Math.abs(drag.y - drag.y0) > 8) drag.free = false;
      if (!drag.free) {
        drag.s = Math.min(drag.from, Math.floor(hour * 4) / 4);
        drag.end = Math.max(drag.from + 0.25, Math.ceil(hour * 4 - 1e-6) / 4);
      }
      shape(drag.node, drag.box, drag.s, Math.min(24, drag.end));
    }
    requestAnimationFrame(follow);
  }

  function letGo(kept) {
    const { node, e, was, box, s, end } = drag;
    drag = null;
    node.remove();
    was?.classList.remove("lifted");
    if (!kept) return;
    if (e) {
      const by = box.day - e.day;
      if (by || s !== e.s) then.shift(e.ev ?? e, box.day, s);
    } else then.make(box.day, s, Math.min(24, end));
  }

  // Android looks for a day to stop at after scrolling up or down too, and picks a neighbour. So there
  // are stops only while a finger moves sideways.
  let start = null;
  cal.addEventListener(
    "touchstart",
    (ev) => {
      finger = true;
      start = ev.touches.length === 1 ? ev.touches[0] : null;
      clearTimeout(hold?.timer);
      hold = null;
      if (ev.touches.length === 2 && !drag) {
        const [a, b] = ev.touches;
        const middle = ((a.clientY + b.clientY) / 2 - rect().top) / zoom - top;
        pinch = {
          apart: Math.max(24, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
          high,
          middle,
          hour: (cal.scrollTop + middle) / high,
        };
      } else if (ev.touches.length === 1) {
        const { clientX: x, clientY: y } = ev.touches[0];
        const r = rect();
        if (y < r.top + top * zoom || x < r.left + gutterWide * zoom) return;
        hold = { x, y, target: ev.target, timer: setTimeout(begin, HOLD) };
      }
    },
    { passive: true },
  );
  cal.addEventListener(
    "touchmove",
    (ev) => {
      const t = ev.touches[0];
      if (start) {
        const [dx, dy] = [Math.abs(t.clientX - start.clientX), Math.abs(t.clientY - start.clientY)];
        if (dx + dy > 6) {
          cal.classList.toggle("upright", dy > dx * 2);
          start = null;
        }
      }
      if (pinch && ev.touches.length === 2) {
        if (ev.cancelable) ev.preventDefault();
        const [a, b] = ev.touches;
        const apart = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        setHigh((pinch.high * apart) / pinch.apart);
        cal.scrollTop = pinch.hour * high - pinch.middle;
      } else if (drag) {
        if (ev.cancelable) ev.preventDefault();
        drag.x = t.clientX;
        drag.y = t.clientY;
      } else if (hold && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > 9) {
        clearTimeout(hold.timer);
        hold = null;
      }
    },
    { passive: false },
  );
  let quiet = 0;
  const end = (ev) => {
    finger = ev.touches.length > 0;
    clearTimeout(hold?.timer);
    hold = null;
    if (pinch && ev.touches.length < 2) {
      pinch = null;
      quiet = performance.now() + 120;
      then.high(high);
      clockNow();
    }
    if (drag) {
      quiet = performance.now() + 120;
      letGo(ev.type === "touchend");
    }
    if (!finger) moved();
  };
  cal.addEventListener("touchend", end);
  cal.addEventListener("touchcancel", end);
  cal.addEventListener("contextmenu", (ev) => ev.preventDefault());
  cal.addEventListener("click", (ev) => {
    if (performance.now() < quiet) return ev.stopPropagation();
    const e = ev.target.closest(".ev");
    if (e) return then.open(e.dataset.ev);
    const box = ev.target.closest(".day > .hours");
    if (!box) return;
    const h = Math.min(23, Math.floor(spot(ev.clientX, ev.clientY).hour * 2) / 2);
    then.make(box.day, h, h + 1);
  });

  // --- what the page asks of it ---------------------------------------------------------------------

  const api = {
    root,
    /** Bring it up to date with the look, the view and the size of the screen. */
    set(l, days, z, style) {
      const key = [l.key, l.mode, S.scheme[S.look], S.on.high, days, z, view.w, view.wide].join();
      const [i, hour] = [first < 0 ? null : first, (cal.scrollTop + 1) / high];
      L = l;
      zoom = z;
      if (key === look && cal.clientHeight === api.tall) {
        // The height of an hour was chosen while another view was on the screen.
        if (S.hh === api.asked) return;
        api.asked = S.hh;
        setHigh(S.hh);
        cal.scrollTop = hour * high;
        return clockNow();
      }
      api.asked = S.hh;
      const same = many === days;
      const anew = key !== look;
      look = key;
      many = days;
      paint = style;
      api.tall = cal.clientHeight;
      const t = l.t;
      const bg = l.b === "sky" ? t.sky1 : t.bg;
      const line = l.b === "margin" ? t.ruled : l.b === "sky" ? mix(t.sky1, t.ink, 0.14) : t.border;
      const at = {
        bg,
        line,
        ink: t.ink,
        ink3: t.ink3,
        accent: t.accent,
        due: t.st_due,
        num: t.num,
      };
      for (const [k, v] of Object.entries(at)) cal.style.setProperty(`--${k}`, v);
      cal.style.setProperty("--chip", l.primC[0]);
      cal.style.setProperty("--chipink", l.primC[1]);
      cal.style.setProperty("--tint", mix(bg, t.accent, 0.07));
      cal.style.setProperty("--round", l.r14 === "0" ? "0" : "8px");
      cal.style.setProperty("--head", `${head()}px`);
      under = l.b === "sky" && !view.wide ? 78 : 0;
      cal.style.setProperty("--under", `${under}px`);
      cal.style.setProperty("--fs", days === 1 ? "14px" : days > 5 ? "11.5px" : "13px");
      cal.classList.toggle("one", days === 1);
      cal.classList.toggle("week", days > 5);
      setWide();
      heads();
      if (anew) {
        drawn = new Set();
        bars();
      }
      if (first < 0) top = head();
      // Said also where room() finds nothing to change: without it no height in the styles counts.
      cal.style.setProperty("--top", `${top}px`);
      setHigh(S.hh);
      if (i === null || !same) api.show(S.day, "instant");
      else cal.scrollLeft = i * dayWide;
      room();
      if (i === null) cal.scrollTop = Math.max(0, (Math.min(NOW, 18) - 2) * high);
      else cal.scrollTop = hour * high;
      near();
      clockNow();
    },
    /** Bring day `n` to the front. */
    show(n, how = "smooth") {
      const i = Math.max(
        0,
        Math.min(LAST - FIRST + 1 - many, (many === 7 ? mondayOf(n) : n) - FIRST),
      );
      cal.classList.remove("upright");
      if (Math.abs(i - first) > 14) how = "instant";
      for (let k = i; k < i + many; k++) fill(k);
      cal.scrollTo({ left: i * dayWide, behavior: how });
      moved();
    },
    /** The events changed. */
    events() {
      drawn = new Set();
      bars();
      if (first >= 0 && cal.isConnected) {
        room();
        near();
      }
    },
    /** It was away from the page, which forgets where it stood. */
    back() {
      if (first >= 0) [cal.scrollLeft, cal.scrollTop] = was;
    },
    /** The day in front. */
    at: () => FIRST + first,
    clock() {
      clockNow();
    },
    today() {
      heads();
      api.events();
    },
    high(h) {
      const hour = (cal.scrollTop + cal.clientHeight / 2 - top) / high;
      setHigh(h || 1);
      cal.scrollTop = hour * high + top - cal.clientHeight / 2;
      clockNow();
      return (api.asked = api.chosen());
    },
    /** The height to remember: 1 for the whole day, whatever the screen is like then. */
    chosen: () => (whole() ? 1 : high),
    /** How low an hour is when the whole day is in sight. */
    least: () => (cal.clientHeight - top - under) / 24,
    /** Where a new event would go, while its sheet is open. */
    ghost(m) {
      if (!m) {
        ghost?.remove();
        ghost = null;
        days.style.marginBottom = "";
        return;
      }
      ghost ??= newGhost();
      const box = boxes[m.day - FIRST];
      if (box) shape(ghost, box, m.s, m.e);
    },
    /** Scroll the new event out from behind its sheet, whose upper edge is at `low`. */
    clear(low) {
      if (!ghost) return;
      const [r, a] = [ghost.getBoundingClientRect(), rect().top + top * zoom + 8];
      if (r.bottom > low - 10) {
        const by = Math.min(r.bottom - low + 10, Math.max(0, r.top - a)) / zoom;
        const left = cal.scrollHeight - cal.clientHeight - cal.scrollTop;
        if (by > left) days.style.marginBottom = `${by - left}px`;
        cal.scrollTop += by;
      } else if (r.top < a) cal.scrollTop -= (a - r.top) / zoom;
    },
  };
  return api;
}
export const LETTERS = DAYN.map((d) => d[0]);
