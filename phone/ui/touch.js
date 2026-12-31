// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fingers: a mail swiped sideways, a sheet pulled down, a button of the bar held and carried. The
// calendar's own are in hours.js.
import { esc, ic, inkOn } from "./look.js";
import { view } from "./view.js";
import { M1, S, remember } from "./store.js";
import { SWIPE } from "./settings.js";
import { buzz } from "./hours.js";

const TINT = {
  file: ["accent", "accent_ink"],
  archive: ["hot", "hot_ink"],
  bin: ["st_due"],
  reply: ["st_quick"],
  unread: ["ink2"],
  none: ["ink3"],
};
/** How far a mail has to go before letting go of it counts. */
const FAR = 90;

export function touch({ root, base, over, press, draw, hold, editing, look, zoom }) {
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
    const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = q.row;
    u.style.cssText = `top:${offsetTop}px;left:${offsetLeft}px;width:${offsetWidth}px;height:${offsetHeight}px`;
    u.innerHTML = side(what(S.sw.r), "r") + side(what(S.sw.l), "l");
    q.row.parentNode.style.position = "relative";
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
      const bar = [...S.bar];
      bar.splice(q.to, 0, ...bar.splice(q.from, 1));
      S.bar = bar;
      remember();
    }
    for (const x of q.all)
      for (const k of ["transition", "transform", "zIndex", "position"]) x.style[k] = "";
    hold(false);
    draw();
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
      on: "",
    };
    g.row = !pulled && t.closest("[data-mail]");
    g.sheet = pulled && !t.closest(".scr") ? pulled : null;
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
    if (q.on === "row") swiped(q, off);
    if (q.on === "sheet") {
      q.sheet.style.transform = "";
      hold(false);
      if (!off && q.dy > 90) press("back");
    }
  };
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
}
