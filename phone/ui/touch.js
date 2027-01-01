// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fingers: a mail swiped sideways, a sheet pulled down, a button of the bar held and carried. The
// calendar's own are in hours.js.
import { esc, ic, inkOn } from "./look.js";
import { view } from "./view.js";
import { M1, S, byPlace, keepNote, noteById, putBetween, remember } from "./store.js";
import { SWIPE } from "./settings.js";
import { readHealth } from "./health.js";
import { freshContacts } from "./contacts.js";
import { buzz } from "./hours.js";

/** What pulling a list down asks for, where it isn't mail. */
const PULLED = { Health: () => readHealth(true), Contacts: () => freshContacts() };

const TINT = {
  file: ["accent", "accent_ink"],
  archive: ["hot", "hot_ink"],
  bin: ["st_due"],
  reply: ["st_quick"],
  unread: ["ink2"],
  none: ["ink3"],
};
/** How far a mail has to go before letting go of it counts, the list of them down, and a message away. */
const FAR = 90;
const DOWN = 72;
const AWAY = 56;

let pinned = null; // the note that a finger carries
const stops = new WeakSet();
/** While a note is carried its board stands still. Only a board waits for this, no other list. */
export function cards(base) {
  const board = base.querySelector("[data-card]")?.closest(".scr");
  if (!board || stops.has(board)) return;
  stops.add(board);
  board.addEventListener("touchmove", (e) => pinned && e.preventDefault(), { passive: false });
}

const lists = new WeakSet();
/** A list that stands at its top and is pulled down belongs to the finger, not to Android's own scrolling. */
export function pulls(base) {
  const list = base.querySelector("[data-pull]");
  if (!list || lists.has(list)) return;
  lists.add(list);
  let from = null;
  list.addEventListener(
    "touchstart",
    (e) => {
      const [f] = e.touches;
      from = e.touches.length === 1 && list.scrollTop <= 0 ? [f.clientX, f.clientY] : null;
    },
    { passive: true },
  );
  list.addEventListener(
    "touchmove",
    (e) => {
      if (!from || !e.cancelable) return;
      const [x, y] = [e.touches[0].clientX - from[0], e.touches[0].clientY - from[1]];
      if (y > Math.abs(x)) e.preventDefault();
      else if (y < 0) from = null;
    },
    { passive: false },
  );
}

export function touch(page) {
  const { root, base, over, toast, press, draw, hold, hush, fresh, editing, look, zoom } = page;
  let g = null;
  let quiet = 0;
  // A press that ends a swipe or a hold is not a press.
  root.addEventListener(
    "click",
    (e) => {
      const inBar = editing() && e.target.closest("nav");
      if (performance.now() < quiet || inBar) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  root.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("input,textarea,[data-slot=paper]")) e.preventDefault();
  });

  // --- a mail, sideways ---------------------------------------------------------------------------

  function under(q) {
    const m = M1(q.row.dataset.mail);
    const l = look();
    const what = (k) => {
      const [bg, ink] = TINT[k].map((c) => l.t[c]);
      const [name, icon] = SWIPE[k];
      const text =
        k === "file"
          ? (m.to?.name.split("/").at(-1) ?? "Choose")
          : k === "unread"
            ? m.u
              ? "Read"
              : "Unread"
            : name;
      return [text, icon, bg, ink ?? inkOn(bg, l.t.bg, "#ffffff")];
    };
    const side = ([text, icon, bg, ink], c) =>
      `<div class="${c}" style="background:${bg};color:${ink}"><b>${ic(icon, 30, 2)}${esc(text)}</b></div>`;
    const u = document.createElement("div");
    u.className = "under";
    // Before the row is measured: where it stands is counted from the nearest parent with a position.
    q.row.parentNode.style.position = "relative";
    const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = q.row;
    u.style.cssText = `top:${offsetTop}px;left:${offsetLeft}px;width:${offsetWidth}px;height:${offsetHeight}px`;
    u.innerHTML = side(what(S.sw.r), "r") + side(what(S.sw.l), "l");
    q.row.before(u);
    q.under = u;
    const bg = l.b === "sky" ? l.pp.bg : l.b === "strip" || l.b === "poster" ? "" : l.t.bg;
    if (bg) q.row.style.backgroundColor = bg;
    q.row.style.position = "relative";
    q.row.style.zIndex = 1;
  }
  /** The row stands where it stood, as if nothing had happened. */
  function settle(q) {
    q.under.remove();
    for (const k of ["transform", "transition", "zIndex", "backgroundColor", "position"])
      q.row.style[k] = q.was[k];
  }
  function swiped(q, off) {
    const k = S.sw[q.dx > 0 ? "r" : "l"];
    const go = !off && Math.abs(q.dx) > FAR && k !== "none";
    const id = q.row.dataset.mail;
    const slide = (to, then) => {
      q.row.style.transition = "transform .16s";
      q.row.style.transform = `translateX(${to})`;
      setTimeout(() => {
        then();
        hold(false);
      }, 170);
    };
    if (go && (k === "archive" || k === "bin" || (k === "file" && M1(id).to)))
      return slide(q.dx > 0 ? "110%" : "-110%", () => {
        settle(q);
        press(`!${k}:${id}`);
      });
    slide("0", () => {
      settle(q);
      if (go) press({ file: `MoveTo:${id}`, reply: `!reply:${id}`, unread: `!swap:${id}` }[k]);
    });
  }

  // --- a button of the bar, or its row in the list, carried to another place ----------------------------

  function lift(q, el) {
    const nav = el.closest("nav");
    q.on = "lift";
    q.el = el;
    q.all = [...(nav ?? over).querySelectorAll(nav ? "[data-k]" : "[data-row]")];
    q.upright = !nav || view.wide;
    q.at = q.all.map((x) => x.getBoundingClientRect());
    q.from = q.to = q.all.indexOf(el);
    root.setPointerCapture(q.id);
    hold(true);
    for (const x of q.all) x.style.transition = x === el ? "" : "transform .16s";
    el.style.zIndex = 4;
    el.style.position = "relative";
  }
  function carry(q) {
    const [a, size] = q.upright ? ["y", "height"] : ["x", "width"];
    const by = q.upright ? q.cy - q.y : q.cx - q.x;
    const middle = (r) => r[a] + r[size] / 2;
    const m = middle(q.at[q.from]) + by;
    const away = (i) => Math.abs(middle(q.at[i]) - m);
    q.to = q.at.reduce((best, _, i) => (away(i) < away(best) ? i : best), q.from);
    const move = (v) => `translate${a.toUpperCase()}(${v / zoom()}px)`;
    q.el.style.transform = move(by);
    q.all.forEach((x, i) => {
      if (i === q.from) return;
      const to =
        q.from < q.to && i > q.from && i <= q.to
          ? i - 1
          : q.from > q.to && i >= q.to && i < q.from
            ? i + 1
            : i;
      x.style.transform = to === i ? "" : move(q.at[to][a] - q.at[i][a]);
    });
  }
  function drop(q, off) {
    if (!off && q.to !== q.from) {
      // The parts of Focus say so, and everything else is the bar.
      const what = q.el.closest("[data-order]")?.dataset.order ?? "bar";
      const list = what === "bar" ? [...S.bar] : q.all.map((x) => x.dataset.row);
      list.splice(q.to, 0, ...list.splice(q.from, 1));
      S[what] = list;
      remember();
    }
    for (const x of q.all)
      for (const k of ["transition", "transform", "zIndex", "position"]) x.style[k] = "";
    hold(false);
    draw();
  }

  // --- a note of the board, held and carried: to another place, or into the bin -------------------------

  function pin(q, card) {
    const z = zoom();
    const r = card.getBoundingClientRect();
    const l = look();
    q.on = "card";
    // Its place may be drawn anew in another column. The finger's own events still go to where it went down.
    q.t.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
    q.id2 = card.dataset.key;
    const n = noteById(q.id2);
    q.was = n.pos;
    pinned = q;
    root.setPointerCapture(q.id);
    const copy = card.cloneNode(true);
    copy.removeAttribute("data-key");
    copy.removeAttribute("data-card");
    copy.setAttribute("aria-hidden", "true");
    copy.style.cssText += `;position:fixed;z-index:60;zoom:${z};left:${r.left / z}px;top:${r.top / z}px;width:${r.width / z}px;pointer-events:none;box-shadow:0 18px 34px -10px rgba(16,18,30,0.5);font-family:${l.t.ui};font-size:15px;line-height:1.35`;
    const bin = document.createElement("div");
    bin.className = "throw";
    bin.style.cssText = `zoom:${z};--due:${l.t.st_due};--paper:${l.t.bg};font-family:${l.t.ui}`;
    bin.innerHTML = `${ic("trash", 22, 2)}Delete`;
    root.append(bin, copy);
    Object.assign(q, { copy, bin, held: performance.now() });
    S.lift = q.id2;
    draw();
    follow(q);
    requestAnimationFrame(() => rollOn(q));
  }
  function follow(q) {
    const z = zoom();
    q.copy.style.transform = `translate(${(q.cx - q.x) / z}px,${(q.cy - q.y) / z}px) rotate(1.5deg)`;
    const b = q.bin.getBoundingClientRect();
    const far = q.cy > b.top - 12 && q.cx > b.left - 24 && q.cx < b.right + 24;
    if (far !== !!q.far) buzz();
    q.far = far;
    q.bin.classList.toggle("far", far);
    q.copy.style.opacity = far ? 0.45 : 1;
    if (!far) place(q);
  }
  /** Make room where the finger is. */
  function place(q) {
    if (performance.now() - q.held < 110) return;
    const all = [...base.querySelectorAll("[data-card]")];
    const at = all.map((x) => [x, x.getBoundingClientRect()]);
    const off = ([, r]) =>
      Math.hypot(
        Math.max(r.left - q.cx, 0, q.cx - r.right),
        Math.max(r.top - q.cy, 0, q.cy - r.bottom),
      );
    const [near, r] = at.reduce((a, b) => (off(b) < off(a) ? b : a));
    // Over its own place nothing moves, so that two notes don't swap to and fro under a still finger.
    if (near.dataset.key === q.id2) return;
    const after = q.cy > r.top + r.height / 2;
    const n = noteById(q.id2);
    const other = noteById(near.dataset.key);
    const list = S.notes.filter((x) => x !== n && all.some((a) => a.dataset.key === x.id));
    const i = list.indexOf(other) + (after ? 1 : 0);
    const before = S.notes.filter((x) => x === n || list.includes(x)).indexOf(n);
    if (i === before) return;
    putBetween(n, list[i - 1], list[i]);
    q.held = performance.now();
    q.moved = 1;
    buzz();
    draw();
  }
  /** Near an edge the board rolls on by itself. */
  function rollOn(q) {
    if (pinned !== q) return;
    const board = base.querySelector("[data-card]")?.closest(".scr");
    if (board && !q.far) {
      const r = board.getBoundingClientRect();
      const by = Math.max(0, q.cy - r.bottom + 90) - Math.max(0, r.top + 70 - q.cy);
      if (by) {
        board.scrollTop += Math.max(-12, Math.min(12, by / 6));
        place(q);
      }
    }
    requestAnimationFrame(() => rollOn(q));
  }
  function unpin(q, off) {
    pinned = null;
    q.copy.remove();
    q.bin.remove();
    S.lift = "";
    const n = noteById(q.id2);
    if (n && (off || q.far)) {
      n.pos = q.was;
      S.notes.sort(byPlace);
    }
    if (n && !off && q.far) return press(`!notedel:${q.id2}`);
    if (n && !off && q.moved) keepNote(n, true, true);
    draw();
  }

  // --- the list of mail, pulled down ----------------------------------------------------------------------

  let looking = false;
  function pullDown(q) {
    const z = zoom();
    if (!q.badge) {
      const r = q.list.getBoundingClientRect();
      const l = look();
      q.badge = document.createElement("div");
      q.badge.className = "pulled";
      q.badge.style.cssText = `zoom:${z};left:${(r.left + r.width / 2) / z}px;top:${r.top / z - 46}px;--paper:${l.pp.bg};--ink:${l.pp.ink}`;
      q.badge.innerHTML = ic("refresh", 22, 2.2);
      root.append(q.badge);
    }
    // The further down, the heavier.
    const by = 110 * (1 - Math.exp(-Math.max(0, q.dy) / 110));
    const far = q.dy > DOWN;
    if (far !== !!q.far) buzz();
    q.far = far;
    q.badge.classList.toggle("far", far);
    q.badge.style.transform = `translateY(${by}px)`;
    const turned = `${by * 2.4}deg`;
    q.badge.firstChild.style.rotate = turned;
    q.badge.style.setProperty("--at", turned);
    q.badge.style.opacity = far ? 1 : Math.min(0.7, by / 80);
  }
  async function letGo(q, off) {
    if (off || !q.far) return q.badge?.remove();
    looking = true;
    q.badge.style.transform = "translateY(62px)";
    q.badge.classList.add("busy");
    await Promise.allSettled([(PULLED[S.scr] ?? fresh)(), new Promise((r) => setTimeout(r, 600))]);
    looking = false;
    q.badge.remove();
  }

  // --- PM's message, pushed away -----------------------------------------------------------------------------

  /** Sideways, or towards the edge that it stands at. */
  function push(q) {
    const up = toast.style.top !== "";
    q.side = q.side ?? Math.abs(q.dx) > Math.abs(q.dy);
    const y = up ? Math.min(0, q.dy) : Math.max(0, q.dy);
    [q.px, q.py] = q.side ? [q.dx, 0] : [0, y];
    q.by = Math.abs(q.px + q.py);
    toast.style.transform = `translate(${q.px}px, ${q.py}px)`;
    toast.style.opacity = Math.max(0.25, 1 - q.by / 220);
  }
  function pushed(q, off) {
    const go = !off && q.by > AWAY;
    const said = toast.firstChild;
    toast.style.transition = "transform .15s, opacity .15s";
    toast.style.transform = go
      ? `translate(${Math.sign(q.px) * 460}px, ${Math.sign(q.py) * 160}px)`
      : "";
    toast.style.opacity = go ? 0 : "";
    setTimeout(() => {
      for (const k of ["transform", "opacity", "transition"]) toast.style[k] = "";
      if (go && said === toast.firstChild) hush();
    }, 160);
  }

  // --- one finger ---------------------------------------------------------------------------------------

  root.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button || g) return;
    const t = e.target;
    if (t.closest("input:not(.ck),textarea,[data-pad]")) return;
    const pulled = t.closest(".sheet");
    g = {
      x: e.clientX,
      y: e.clientY,
      cx: e.clientX,
      cy: e.clientY,
      dx: 0,
      dy: 0,
      id: e.pointerId,
      t,
      on: "",
    };
    g.row = !pulled && t.closest("[data-mail]");
    g.sheet = pulled && !t.closest(".scr") ? pulled : null;
    g.toast = !!t.closest("#toast");
    if (g.toast) return;
    const list = !looking && t.closest("[data-pull]");
    g.list = list && list.scrollTop <= 0 ? list : null;
    const button = editing() && t.closest("#base nav [data-k]");
    const line = t.closest("[data-row]");
    if (button || t.closest("[data-grip]")) return lift(g, button || line);
    const q = g;
    if (line) {
      q.timer = setTimeout(() => {
        if (g !== q || q.on) return;
        buzz();
        lift(q, line);
      }, 320);
      return;
    }
    const card = t.closest("[data-card]");
    if (card) {
      q.timer = setTimeout(() => {
        if (g !== q || q.on) return;
        buzz();
        pin(q, card);
      }, 380);
      return;
    }
    const held = t.closest("[data-hold]");
    if (!held) return;
    const k = t.closest("[data-k]")?.dataset.k;
    q.timer = setTimeout(() => {
      if (g !== q || q.on) return;
      buzz();
      q.on = "held";
      press(held.dataset.hold);
      // The same finger can carry the button on at once.
      const b = k && editing() && base.querySelector(`nav [data-k="${k}"]`);
      if (b) {
        [q.x, q.y] = [q.cx, q.cy];
        lift(q, b);
      }
    }, 520);
  });

  root.addEventListener("pointermove", (e) => {
    if (!g || e.pointerId !== g.id) return;
    [g.cx, g.cy] = [e.clientX, e.clientY];
    if (g.on === "lift") return carry(g);
    if (g.on === "card") return follow(g);
    const [dx, dy] = [(e.clientX - g.x) / zoom(), (e.clientY - g.y) / zoom()];
    if (!g.on) {
      if (Math.hypot(dx, dy) < 9) return;
      clearTimeout(g.timer);
      const side = Math.abs(dx) > Math.abs(dy) * 1.3;
      if (side && g.row) {
        g.on = S.sw[dx > 0 ? "r" : "l"] === "none" ? "still" : "row";
        if (g.on === "row") {
          const { transform, transition, zIndex, backgroundColor, position } = g.row.style;
          g.was = { transform, transition, zIndex, backgroundColor, position };
          hold(true);
          under(g);
        }
      } else if (g.sheet && dy > Math.abs(dx)) {
        g.on = "sheet";
        hold(true);
      } else if (g.toast) g.on = "toast";
      else if (g.list && dy > Math.abs(dx)) {
        g.on = "pull";
      } else {
        g = null;
        return;
      }
      root.setPointerCapture(e.pointerId);
    }
    [g.dx, g.dy] = [dx, dy];
    if (g.on === "row") {
      // Back over the middle to a side that does nothing: it stops there.
      const x = S.sw[dx > 0 ? "r" : "l"] === "none" ? 0 : dx;
      g.row.style.transform = `translateX(${x}px)`;
      g.under.dataset.s = x > 0 ? "r" : "l";
      const far = Math.abs(x) > FAR;
      if (far !== !!g.far) buzz();
      g.far = far;
      g.under.classList.toggle("far", far);
    }
    if (g.on === "pull") pullDown(g);
    if (g.on === "toast") push(g);
    if (g.on === "sheet") g.sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  });

  const up = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const q = g;
    const off = e.type === "pointercancel";
    g = null;
    clearTimeout(q.timer);
    if (!q.on) return;
    quiet = performance.now() + 80;
    if (q.on === "lift") drop(q, off);
    if (q.on === "card") unpin(q, off);
    if (q.on === "row") swiped(q, off);
    if (q.on === "pull") letGo(q, off);
    if (q.on === "toast") pushed(q, off);
    if (q.on === "sheet") {
      q.sheet.style.transform = "";
      hold(false);
      if (!off && q.dy > 90) press("back");
    }
  };
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
}
