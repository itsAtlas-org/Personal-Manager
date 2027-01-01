// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar: its views around the hours (hours.js), one event, and making, moving and deleting one.
import {
  mix,
  rgba,
  inkOn,
  esc,
  d,
  sp,
  p,
  ELL,
  ic,
  act,
  ib,
  av,
  dot,
  btn,
  scr,
  full,
  sw,
  seg,
} from "./look.js";
import { view } from "./view.js";
import {
  V,
  M,
  DO,
  tabbed,
  ROW,
  MG,
  FADE,
  END,
  head,
  h1,
  h2,
  tools,
  HID,
  accTag,
  bottom,
  mic,
  field,
} from "./parts.js";
import {
  DAYN,
  TODAY,
  NOW,
  mondayOf,
  wd,
  label,
  monthNo,
  month,
  year,
  firstOf,
  long,
  SHORT,
  hm,
  span,
  isoDay,
  settle,
} from "./days.js";
import { call, phone, why, zone } from "./engine.js";
import { FIRST, LAST, hours } from "./hours.js";
import { marginLine, draftFor } from "./mail.js";
import { read } from "./read.js";
import {
  S,
  ACC,
  app,
  E1,
  eventsOn,
  calendarOf,
  intoCalendars,
  autoMeet,
  editable,
  minutesFor,
  usual,
  pretend,
  reloadEvents,
  wantDays,
  remindAll,
  remember,
  initials,
  faceOf,
} from "./store.js";

/* ── how an event looks ── */
const evStyle = (L, e) => {
  const c = e.c,
    t = L.t,
    dk = L.mode === "dark";
  const base = L.b === "sky" ? L.pp.bg : t.bg;
  const i = S.accounts.indexOf(e.a),
    blk = e.ppl.length ? t.block0 : [t.block2, t.block3, t.block4][Math.max(0, i) % 3];
  return {
    daybook: `background: ${mix(base, c, dk ? 0.3 : 0.17)}; border-left: 3px solid ${c}; border-radius: 6px; color: ${t.ink}`,
    front: `background: ${t.bg}; border-top: 2px solid ${c}; border-bottom: 1px solid ${t.border2}; color: ${t.ink}`,
    strip: `background: ${L.pp.bg}; box-shadow: inset 5px 0 0 ${c}, 0 1px 0 rgba(0,0,0,0.3); padding-left: 9px; border-radius: 3px; color: ${L.pp.ink}`,
    sky: `background: ${rgba(mix(L.pp.bg, c, dk ? 0.28 : 0.14), dk ? 0.92 : 0.88)}; border-left: 3px solid ${c}; border-radius: 6px; color: ${L.pp.ink}`,
    plain: `background: ${t.surface}; border-left: 3px solid ${c}; color: ${t.ink}`,
    poster: `background: ${blk}; border-radius: 6px; color: ${inkOn(blk, blk === t.block0 ? t.block0_ink : t.ink, t.bg)}; box-shadow: inset 3px 0 0 ${c}`,
    margin: `background: ${mix(t.bg, c, 0.12)}; border: 1.5px solid ${c}; border-radius: 7px 4px 6px 3px/4px 6px 3px 7px; color: ${t.ink}`,
  }[L.b];
};

/* ── the days ── */
const VIEWS = { Day: "day", ThreeDays: "three", Week: "cal", Month: "grid", Agenda: "list" };
export const VIEWN = Object.keys(VIEWS);
export const daysIn = (v) =>
  v === "Week" ? 7 : v === "ThreeDays" ? (view.wide ? 5 : view.w < 330 ? 2 : 3) : 1;
const nowAt = (S) => (S.scr === "Month" ? (S.at ?? S.day) : S.day); // the month the top line names
const calTop = (L, S) =>
  head(
    L,
    act(
      L,
      "Dates",
      "min-width: 0; display: flex; align-items: center; gap: 5px; min-height: 46px",
      h1(L, SHORT(nowAt(S))) + ic("down", 19, 2.2),
      month(nowAt(S)) + ", pick a date",
    ),
    (S.day !== TODAY || S.scr === "Month"
      ? act(
          L,
          "!day:now",
          `min-height: 44px; padding: 0 8px; font-size: 14px; font-weight: 600; color: ${L.t.accent_text}`,
          "Today",
        )
      : "") +
      ib(L, "Views", VIEWS[S.scr] ?? "day", "Views and calendars", { z: 22, s: "width: 40px" }) +
      tools(L, S, ["NewEvent", "plus", "New event"]),
  );
const strip = (L, S) =>
  d(
    `flex: none; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; padding: 0 ${L.b === "margin" ? `8px 4px ${MG - 6}px` : "8px 4px"}`,
    [0, 1, 2, 3, 4, 5, 6]
      .map((i) => {
        const n = mondayOf(S.day) + i,
          ds = [...new Set(eventsOn(n).map((e) => e.c))].slice(0, 3),
          s = n === S.day,
          t = L.t;
        const st = s
          ? {
              daybook: `background: ${t.accent}; color: ${t.accent_ink}; border-radius: 12px`,
              front: `box-shadow: inset 0 -3px 0 ${t.hot}; font-weight: 600`,
              strip: `background: ${L.pp.bg}; color: ${L.pp.ink}; box-shadow: inset 0 4px 0 ${t.accent}; border-radius: 3px`,
              sky: `background: ${L.mode === "dark" ? mix(L.pp.bg, "#ffffff", 0.16) : L.pp.bg}; color: ${L.pp.ink}; border-radius: 20px; box-shadow: 0 4px 14px -4px rgba(28,48,96,0.35)`,
              plain: `box-shadow: inset 0 -2px 0 ${t.ink}`,
              poster: `background: ${t.block1}; color: ${t.block1_ink}; border-radius: 6px`,
              margin: "",
            }[L.b]
          : "";
        const ring =
          s && L.b === "margin"
            ? `<svg width="42" height="48" viewBox="0 0 50 62" preserveAspectRatio="none" fill="none" stroke="${t.hot}" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" style="position: absolute; left: 50%; top: -1px; margin-left: -21px"><path d="M31 5C16 2 4 14 4 31s10 28 23 26 20-16 18-30S34 5 22 8"/></svg>`
            : "";
        return act(
          L,
          "!day:" + n,
          `position: relative; height: 46px; display: flex; flex-direction: column; align-items: center; justify-content: center; ${st}`,
          ring +
            sp(
              `font-size: 11px; line-height: 13px; ${s ? "" : `color: ${n === TODAY ? t.accent_text : t.ink3}`}`,
              DAYN[i][0],
            ) +
            sp(
              `font-size: 17px; font-weight: ${s || n === TODAY ? 700 : 500}; line-height: 20px; font-family: ${L.b === "front" ? t.head : t.num}${n === TODAY && !s ? `; color: ${t.accent_text}` : ""}`,
              label(n),
            ) +
            d(
              "height: 5px; display: flex; gap: 2px; margin-top: 1px",
              ds
                .map((c) =>
                  dot(
                    s && L.b === "daybook" ? t.accent_ink : s && L.b === "poster" ? "#ffffff" : c,
                    4,
                  ),
                )
                .join(""),
            ),
          long(n),
          s ? 'aria-current="date"' : "",
        );
      })
      .join(""),
  );
// Skylight's bar floats: the hours end above it (`under` in hours.js) and only then fade.
const FLOATS =
  "; -webkit-mask-image: linear-gradient(#000 calc(100% - 76px), transparent calc(100% - 44px)); mask-image: linear-gradient(#000 calc(100% - 76px), transparent calc(100% - 44px))";
const shell = (L, S, one) =>
  tabbed(
    L,
    S,
    "Calendar",
    calTop(L, S) +
      (one ? strip(L, S) : "") +
      `<div data-slot="hours" style="position: relative; flex: 1; min-height: 0${L.b === "sky" && !view.wide ? FLOATS : ""}"></div>`,
  );
V.Day = (L, S) => shell(L, S, 1);
V.ThreeDays = V.Week = (L, S) => shell(L, S, 0);

let grid = null;
export function fillHours(slot, L, z) {
  grid ??= hours({
    day() {
      app.draw();
    },
    open(id) {
      app.press("Event:" + id);
    },
    make(day, s, e) {
      if (!intoCalendars().length)
        return app.say(
          S.accounts.length
            ? "No calendar here can be changed. Sign in again to allow it"
            : "Add an account first",
          { icon: "cal" },
        );
      quick(day, s, e);
    },
    shift(e, day, s) {
      move(e, day, s);
    },
    free: (e) =>
      e.raw.can_retime === false || e.raw.edit_block || !editable(calendarOf(e.cal))
        ? "This event can’t be changed here"
        : e.e - e.s >= 24
          ? "Change it in its own screen"
          : true,
    stuck(why) {
      app.say(why, { icon: "lock" });
    },
    high() {
      S.hh = grid.chosen();
      remember();
    },
  });
  if (slot.firstChild !== grid.root) {
    slot.replaceChildren(grid.root);
    grid.back();
  }
  grid.set(
    L,
    daysIn(S.scr),
    z,
    (e) =>
      evStyle(L, e) +
      ((e.e <= NOW && e.day === TODAY) || e.day < TODAY ? "; opacity: 0.8" : "") +
      (e.mine === "no answer yet" ? "; border-style: dashed" : ""),
  );
  grid.ghost(S.make);
}
export const hoursApi = () => grid;

/* ── a month, and the list ── */
const agRow = (L, e) =>
  act(
    L,
    "Event:" + e.id,
    `width: 100%; min-height: 46px; padding: 5px 0; display: flex; align-items: center; gap: 11px`,
    sp(
      `flex: none; width: 46px; white-space: nowrap; font-size: ${e.all ? 14 : 15}px; color: ${L.t.ink2}; font-weight: 500; font-family: ${L.t.num}`,
      e.all ? "all day" : hm(e.s),
    ) +
      sp(`flex: none; width: 5px; align-self: stretch; border-radius: 9px; background: ${e.c}`) +
      d(
        "flex: 1; min-width: 0",
        d(`font-weight: 600; ${ELL}`, esc(e.n)) +
          (e.w
            ? d(`font-size: 14px; color: ${L.t.ink3}; ${ELL}`, esc(e.w))
            : e.all
              ? ""
              : d(`font-size: 14px; color: ${L.t.ink3}`, `to ${hm(e.e)}`)),
      ) +
      (e.call || e.w ? sp(`color: ${L.t.ink3}`, ic(e.call ? "video" : "route", 22)) : ""),
  );
V.Agenda = (L, S) => {
  const t = L.t,
    mg = L.b === "margin";
  const D = [...Array(45)]
    .map((_, i) => S.day + i)
    .map((n) => [
      n,
      eventsOn(n).filter(
        (e) =>
          ((!e.all && !e.from) || (e.day === n && !e.from) || n === S.day) &&
          (n !== TODAY || e.all || e.e > NOW),
      ),
    ])
    .filter((x) => x[1].length);
  return tabbed(
    L,
    S,
    "Calendar",
    marginLine(L) +
      calTop(L, S) +
      strip(L, S) +
      scr(
        `padding: 0 16px ${END(L)}px ${mg ? MG : 16}px${FADE(L)}`,
        D.map(
          ([n, ev]) =>
            d(
              "display: flex; align-items: baseline; gap: 8px; padding: 10px 0 1px",
              h2(
                L,
                n === TODAY
                  ? L.mark("Today")
                  : n === TODAY + 1
                    ? "Tomorrow"
                    : `${wd(n)} ${label(n)}${month(n) === month(S.day) ? "" : " " + month(n)}`,
                "font-size: 17px",
              ) +
                (n <= TODAY + 1 && n >= TODAY
                  ? sp(`color: ${t.ink3}`, `${wd(n)} ${label(n)}`)
                  : ""),
            ) + ev.map((e) => agRow(L, e)).join(""),
        ).join("") ||
          p(`padding-top: 30px; color: ${t.ink3}`, "Nothing planned in the next weeks."),
      ),
  );
};
const WEEKS = (LAST - FIRST + 1) / 7;
// every week in one long scroll; the chosen day stands below it
const cellH = () =>
  Math.max(
    46,
    Math.min(view.wide ? 120 : 104, Math.floor((view.h - (view.short ? 200 : 400)) / 5)),
  );
V.Month = (L, S) => {
  const t = L.t,
    ch = cellH(),
    e = eventsOn(S.day);
  return tabbed(
    L,
    S,
    "Calendar",
    calTop(L, S) +
      d(
        `flex: none; padding: 0 4px 2px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); text-align: center; font-size: 12px; color: ${t.ink3}`,
        [..."MTWTFSS"].map((x) => sp("", x)).join(""),
      ) +
      `<div class="scr" data-slot="month" style="flex: none; height: ${ch * 5}px; padding: 0 4px; overflow-y: auto; overscroll-behavior: contain; border-bottom: 1px solid ${L.line}"></div>` +
      scr(
        `padding: 4px 16px ${END(L)}px${FADE(L)}`,
        act(
          L,
          "!goday:" + S.day,
          "display: flex; align-items: center; gap: 6px; min-height: 36px",
          h2(L, `${wd(S.day)} ${label(S.day)} ${month(S.day)}`) + ic("right", 18, 2),
          "Open " + long(S.day),
        ) +
          (e.length
            ? e.map((x) => agRow(L, x)).join("")
            : p(`color: ${t.ink3}`, "Nothing planned.")),
      ),
  );
};
const cell = (L, n, ch) => {
  const t = L.t,
    s = n === S.day,
    ev = eventsOn(n),
    one = label(n) === 1,
    fit = Math.max(1, Math.floor((ch - 28) / 17)),
    bg = [
      s ? `linear-gradient(${rgba(t.accent, 0.13)} 0 0)` : "",
      monthNo(n) % 2 ? "" : `linear-gradient(${rgba(t.ink, 0.035)} 0 0)`,
    ]
      .filter(Boolean)
      .join(", ");
  return act(
    L,
    "!pick:" + n,
    `height: ${ch}px; min-width: 0; overflow: hidden; padding: 2px 1px 0; display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 1px; border-top: 1px solid ${L.line}; ${bg ? `background: ${bg}` : ""}`,
    sp(
      `align-self: center; min-width: 24px; height: 22px; padding: 0 ${one ? 5 : 0}px; display: flex; align-items: center; justify-content: center; white-space: nowrap; border-radius: ${L.r14 === "0" ? "0" : "8px"}; font-size: 14px; font-weight: ${n === TODAY || one ? 700 : 500}; ${n === TODAY ? `background: ${L.primC[0]}; color: ${L.primC[1]}` : `color: ${t.ink}`}`,
      one ? `1 ${month(n).slice(0, 3)}` : label(n),
    ) +
      ev
        .slice(0, ev.length > fit ? fit - 1 : fit)
        .map((e) =>
          sp(
            `flex: none; height: 16px; line-height: 16px; padding: 0 3px; font-size: 11px; font-weight: 600; border-radius: ${L.r14 === "0" ? 0 : 4}px; background: ${mix(L.fc.bg, e.c, 0.24)}; color: ${L.fc.ink}; white-space: nowrap; overflow: hidden`,
            esc(e.n),
          ),
        )
        .join("") +
      (ev.length > fit
        ? sp(
            `font-size: 11px; line-height: 14px; text-align: center; color: ${t.ink2}`,
            `+${ev.length - fit + 1}`,
          )
        : ""),
    long(n) + (ev.length ? `, ${ev.length} event${ev.length > 1 ? "s" : ""}` : ""),
  );
};
let jump = 0; // the next drawing brings the chosen day into view
export const jumpTo = () => {
  jump = 1;
};
/** The weeks of the month view. Only the ones near the screen are drawn. */
export function fillMonth(slot, L) {
  const ch = cellH();
  if (!slot.weeks) {
    slot.weeks = [];
    const all = document.createElement("div");
    all.style.position = "relative";
    slot.replaceChildren(all);
    slot.all = all;
    jump = 1;
    slot.addEventListener(
      "scroll",
      () => {
        near(slot);
        const n =
          FIRST +
          Math.max(
            0,
            Math.min(WEEKS - 1, Math.floor((slot.scrollTop + slot.clientHeight / 2) / slot.ch)),
          ) *
            7 +
          3;
        const was = S.at === undefined ? -1 : monthNo(S.at);
        S.at = n;
        if (monthNo(n) !== was) {
          wantDays(n - 60, n + 60);
          app.draw();
        }
      },
      { passive: true },
    );
  }
  slot.L = L;
  if (slot.ch !== ch) {
    slot.ch = ch;
    slot.all.style.height = WEEKS * ch + "px";
    for (const w of slot.weeks) w?.remove();
    slot.weeks = [];
    jump = 1;
  }
  if (jump) {
    jump = 0;
    const row = (n) => (mondayOf(n) - FIRST) / 7,
      seen = Math.floor(slot.clientHeight / ch);
    const r = Math.max(row(firstOf(S.day)), row(S.day) - seen + 1);
    S.at = S.day;
    wantDays(S.day - 60, S.day + 60);
    slot.scrollTo({
      top: r * ch,
      behavior: slot.shown && Math.abs(slot.scrollTop - r * ch) < ch * 12 ? "smooth" : "instant",
    });
    slot.shown = 1;
  }
  near(slot);
}
function near(slot) {
  const { ch, L } = slot,
    a = Math.max(0, Math.floor(slot.scrollTop / ch) - 4),
    z = Math.min(WEEKS - 1, Math.ceil((slot.scrollTop + slot.clientHeight) / ch) + 4);
  slot.weeks.forEach((w, i) => {
    if (i < a - 8 || i > z + 8) {
      w.remove();
      delete slot.weeks[i];
    }
  });
  for (let i = a; i <= z; i++) {
    let w = slot.weeks[i];
    if (!w) {
      w = slot.weeks[i] = document.createElement("div");
      w.style.cssText = `position: absolute; left: 0; right: 0; top: ${i * ch}px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); column-gap: 2px`;
      slot.all.append(w);
    }
    const h = [0, 1, 2, 3, 4, 5, 6].map((k) => cell(L, FIRST + i * 7 + k, ch)).join("");
    if (w.html !== h) {
      w.html = h;
      w.innerHTML = h;
    }
  }
}
// only the days, month under month, to get to a date fast
M.Dates = (L, S, what) => {
  const t = L.t,
    sel = what === "event" ? evNow(S).day : what === "pick" ? S.picked.n : S.day;
  const go = { event: "!evday:", pick: "!pickedday:" }[what] ?? "!jump:";
  let h = "";
  for (let a = firstOf(FIRST, 1); a <= LAST; a = firstOf(a, 1)) {
    const z = firstOf(a, 1) - 1;
    h +=
      `<section data-month="${a}" style="content-visibility: auto; contain-intrinsic-size: auto 260px"><h2 style="margin: 0; padding: 7px 10px 5px; background: ${t.bg}; ${L.h2}; font-size: 16px">${month(a)} ${year(a)}</h2>` +
      d(
        "display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); padding-bottom: 6px",
        [...Array(z - a + 1)]
          .map((_, i) => {
            const n = a + i,
              s = n === sel,
              td = n === TODAY;
            return act(
              L,
              go + n,
              `${i ? "" : `grid-column-start: ${a - mondayOf(a) + 1}; `}height: 44px; display: flex; align-items: center; justify-content: center`,
              sp(
                `width: 38px; height: 38px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; font-size: 16px; font-family: ${t.num}; font-weight: ${s || td ? 700 : 500}; border-radius: ${L.r14 === "0" ? 0 : "12px"}; ${td ? `background: ${L.primC[0]}; color: ${L.primC[1]}` : ""}${s ? `; box-shadow: ${td ? `0 0 0 2px ${t.bg}, ` : ""}0 0 0 ${td ? 4 : 2}px ${t.accent}` : ""}`,
                label(n),
              ),
              long(n),
            );
          })
          .join(""),
      ) +
      "</section>";
  }
  return [
    "Pick a date",
    d(
      `flex: none; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); text-align: center; font-size: 12px; line-height: 18px; color: ${t.ink3}; border-bottom: 1px solid ${t.border}; padding-bottom: 4px`,
      [..."MTWTFSS"].map((x) => sp("", x)).join(""),
    ) + scr("position: relative; padding-bottom: 8px", h, `data-dates="${sel}"`),
    what ? { tall: 1 } : { drop: 1 },
  ];
};
const zoneName = (z) => z.split("/").at(-1).replace(/_/g, " ");
const zoneTime = (z) =>
  new Date().toLocaleTimeString("en-GB", { timeZone: z, hour: "2-digit", minute: "2-digit" });
M.Views = (L, S) => {
  const t = L.t;
  const v = (i, s, to) =>
    act(
      L,
      "!view:" + to,
      `height: 62px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; font-size: 13px; font-weight: 600; ${S.scr === to ? L.prim + `; border-radius: ${L.r14}` : `background: ${t.surface}; border-radius: ${L.r14}`}`,
      ic(i, 26) + s,
    );
  const cals = S.accounts
    .map((k) => [k, S.calendars.filter((c) => c.a === k && c.selected)])
    .filter((x) => x[1].length);
  const least = hoursApi()?.least() ?? 12;
  return [
    "View",
    scr(
      "padding: 6px 20px 0",
      d(
        "display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px",
        v("day", "Day", "Day") +
          v("three", view.wide ? "5 days" : "3 days", "ThreeDays") +
          v("cal", "Week", "Week") +
          v("grid", "Month", "Month") +
          v("list", "List", "Agenda"),
      ) +
        h2(L, "Hours", "margin: 12px 0 6px") +
        seg(L, [
          ["Whole day", "!hours:0", S.hh <= least + 1],
          ["Normal", "!hours:44", S.hh > least + 1 && S.hh < 56],
          ["Large", "!hours:64", S.hh >= 56],
        ]) +
        cals
          .map(
            ([k, cs]) =>
              d("margin: 12px 0 0", accTag(k)) +
              cs
                .map((c) =>
                  d(
                    "min-height: 44px; display: flex; align-items: center; gap: 12px",
                    dot(c.color ?? ACC[k].c, 13) +
                      sp(
                        `flex: 1; min-width: 0; font-weight: 500; ${ELL}`,
                        esc(c.name ?? c.summary),
                      ) +
                      sw(L, !S.hidden[c.id], esc(c.name ?? c.summary), "cal:" + esc(c.id)),
                  ),
                )
                .join(""),
          )
          .join("") +
        act(
          L,
          "Zones",
          `width: 100%; border-top: 1px solid ${t.border}; margin: 6px 0 0; padding: 6px 0 0; display: flex; align-items: center; gap: 12px; min-height: 44px`,
          ic("clock", 22) +
            sp("flex: 1", "Second time zone") +
            sp(
              `display: flex; align-items: center; gap: 6px; color: ${t.ink3}`,
              (S.zone ? `${esc(zoneName(S.zone))}, ${zoneTime(S.zone)}` : "None") +
                ic("right", 18, 2),
            ),
        ),
    ),
  ];
};
let zones;
M.Zones = (L, S) => {
  zones ??= Intl.supportedValuesOf("timeZone");
  const q = S.find.trim().toLowerCase().replace(/ /g, "_");
  const some = q
    ? zones.filter((z) => z.toLowerCase().includes(q)).slice(0, 40)
    : [
        "Europe/London",
        "America/New_York",
        "America/Los_Angeles",
        "Asia/Dubai",
        "Asia/Kolkata",
        "Asia/Shanghai",
        "Asia/Tokyo",
        "Australia/Sydney",
      ];
  return [
    "Second time zone",
    field(L, "find", "find", "Find a city", {
      i: "search",
      value: esc(S.find),
      s: "flex: none; margin: 6px 16px 8px",
    }) +
      scr(
        "",
        (q
          ? ""
          : act(L, "!zone:", ROW, sp("flex: 1", "None") + (S.zone ? "" : ic("check", 22, 2.4)))) +
          some
            .map((z) =>
              act(
                L,
                "!zone:" + z,
                ROW,
                sp("flex: 1", esc(zoneName(z))) +
                  sp(`color: ${L.t.ink3}; font-weight: 400`, zoneTime(z)) +
                  (S.zone === z ? ic("check", 22, 2.4) : ""),
              ),
            )
            .join(""),
      ),
    { tall: 1 },
  ];
};

/* ── one event ── */
const li = (L, i, a, b, r = "") =>
  d(
    `min-height: 48px; display: flex; align-items: center; gap: 13px; border-bottom: 1px solid ${L.line}`,
    sp(`flex: none; color: ${L.t.ink3}`, ic(i, 23)) +
      d(
        "flex: 1; min-width: 0; padding: 5px 0; overflow-wrap: anywhere; user-select: text",
        d("font-weight: 500", a) + (b ? d(`font-size: 14px; color: ${L.t.ink3}`, b) : ""),
      ) +
      r,
  );
export const until = (e) => {
  const m = Math.round((e.s - NOW) * 60);
  return m < 60 ? `in ${m < 5 ? m : Math.round(m / 5) * 5} min` : `at ${hm(e.s)}`;
};
const plain = (h) =>
  /<[a-z]/i.test(h)
    ? new DOMParser()
        .parseFromString(h.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, "\n"), "text/html")
        .body.textContent.trim()
    : h;
const many = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
const remOne = (r) =>
  r <= 0
    ? r
      ? "No reminder"
      : "When it starts"
    : r % 60
      ? `${r} min before`
      : r % 1440
        ? `${many(r / 60, "hour")} before`
        : `${many(r / 1440, "day")} before`;
/** Several in words: "15 min before, 1 day before". */
const remSay = (list) => list.map(remOne).join(", ") || "No reminder";
/** Of an event that is being written. Nothing chosen: as it was, and a new one as its calendar has it. */
const newRem = (E) =>
  E.rem === undefined && E.edit
    ? minutesFor(E1(E.edit))
    : E.rem == null
      ? E.all
        ? []
        : usual(E.cal)
      : [E.rem].filter((r) => r >= 0);
/** Where an event's reminder comes from. */
const remFrom = (e) =>
  (S.rem[e.raw.uid ?? e.id] ?? S.rem[e.id]) !== undefined
    ? "Only on this phone"
    : e.raw.alarms
      ? "Set on the event"
      : usual(e.cal).length && !e.raw.all_day
        ? BYCAL[0]
        : BYCAL[1];
const BYCAL = ["As in the whole calendar", ""];
V.Event = (L, S) => {
  const t = L.t,
    e = E1(S.arg);
  if (!e)
    return full(
      L,
      d("flex: none; padding: 0 8px", ib(L, "back", "left", "Back", { z: 26 })) +
        p("padding: 20px", "This event isn’t there any more."),
    );
  const nx = e.day === TODAY && !e.all && e.s > NOW ? ", " + until(e) : "",
    cal = calendarOf(e.cal);
  const pr = (x) =>
    d(
      "min-height: 44px; display: flex; align-items: center; gap: 11px",
      av(L, esc(initials(x.n)), faceOf(x.m || x.n), 34) +
        sp(`flex: 1; min-width: 0; font-weight: 500; ${ELL}`, esc(x.n)) +
        sp(
          `flex: none; display: flex; align-items: center; gap: 6px; font-size: 14px; color: ${t.ink2}`,
          (x.s === "going" ? ic("check", 18, 2.4) : "") + x.s,
        ),
    );
  const others = e.ppl.filter((x) => !x.self && x.m),
    can = !e.raw.edit_block && editable(cal);
  return full(
    L,
    d(
      "flex: none; display: flex; align-items: center; padding: 0 10px 0 8px",
      ib(L, "back", "left", "Back", { z: 26 }) +
        d("flex: 1") +
        (can ? ib(L, "!edit:" + e.id, "pen", "Edit") : "") +
        ib(L, "EventMore", "more", "More"),
    ) +
      scr(
        "padding: 8px 16px 14px",
        `<h1 style="margin: 0; ${L.h1}; font-size: 27px; overflow-wrap: anywhere; user-select: text">${esc(e.n)}</h1>` +
          d(
            "margin-top: 6px; display: flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 600",
            dot(e.c, 10) + esc(cal?.name ?? cal?.summary ?? ACC[e.a].n),
          ) +
          (e.call || e.w || others.length
            ? d(
                "margin-top: 12px; display: flex; gap: 8px",
                (e.call
                  ? btn(L, "!join", "Join", { i: "video", s: "flex: 1", h: 48, px: 8 })
                  : e.w
                    ? btn(L, "!directions:" + e.id, "Directions", {
                        i: "route",
                        s: "flex: 1",
                        h: 48,
                        px: 8,
                      })
                    : "") +
                  (others.length
                    ? btn(L, "!late:" + e.id, "Running late", {
                        k: "tint",
                        i: "mail",
                        s: "flex: 1",
                        h: 48,
                        px: 8,
                      })
                    : ""),
              )
            : "") +
          d(
            `margin-top: 10px; padding-top: 2px; border-top: 1px solid ${L.line}`,
            li(
              L,
              "clock",
              e.all && e.to > e.day ? `${long(e.day)} to ${long(e.to)}` : long(e.day),
              e.all ? "All day" : `${hm(e.s)} to ${hm(e.e)}${nx}`,
            ) +
              (e.raw.recurring
                ? li(L, "refresh", esc(e.raw.recurrence_summary || "It repeats"))
                : "") +
              (e.w ? li(L, "pin", esc(e.w)) : "") +
              (e.raw.all_day && !minutesFor(e).length
                ? ""
                : li(
                    L,
                    "bell",
                    remSay(minutesFor(e)),
                    remFrom(e),
                    ib(L, "Remind:" + e.id, "right", "Change the reminder", { z: 20 }),
                  )) +
              (e.note ? li(L, "text", esc(plain(e.note)).replace(/\n/g, "<br>")) : ""),
          ) +
          (e.ppl.length ? h2(L, "People", "margin: 10px 0 2px") + e.ppl.map(pr).join("") : ""),
      ) +
      (e.mine !== null && e.raw.can_respond !== false
        ? bottom(
            L,
            "display: block; padding: 8px 12px 10px",
            seg(
              L.b === "sky" ? L.P : L,
              [
                ["Going", "yes", "going"],
                ["Maybe", "maybe", "maybe"],
                ["Can’t", "no", "can’t come"],
              ].map(([s, v, is]) => [
                (e.mine === is ? ic("check", 19, 2.4) : "") + s,
                `!rsvp:${e.id}:${v}`,
                e.mine === is,
              ]),
            ),
          )
        : ""),
  );
};
M.EventMore = (L, S) => {
  const e = E1(S.arg),
    r = (i, s, go) => act(L, go, ROW, ic(i, 23) + s);
  if (!e) return ["More", ""];
  const can = !e.raw.edit_block && editable(calendarOf(e.cal));
  return [
    "More",
    (can ? r("pen", "Edit", "!edit:" + e.id) : "") +
      (e.all ? "" : r("cal", "Same time next week", "!repeat:" + e.id)) +
      r("note", "Write a note about it", "!evnote:" + e.id) +
      (e.raw.can_delete
        ? r(
            "trash",
            e.raw.organizer_self === false ? "Take it off my calendar" : "Delete",
            "!evdel:" + e.id,
          )
        : ""),
  ];
};
const STEPS = [-1, 0, 5, 10, 15, 30, 60, 120, 1440];
M.Remind = (L, S, id) => {
  const E = id === "new" ? S.ev : null,
    e = E ? E.edit && E.rem === undefined && E1(E.edit) : E1(id),
    cal = E ? E.cal : e.cal,
    now = E ? newRem(E) : minutesFor(e),
    // Whether nothing was chosen for it: then it goes by its calendar.
    by = e ? BYCAL.includes(remFrom(e)) : E.rem == null;
  const r = (v, s, on) =>
    act(L, `!rem:${id}:${v}`, ROW, sp("flex: 1", s) + (on ? ic("check", 22, 2.4) : ""));
  const mine = usual(cal);
  return [
    "Reminder",
    scr(
      "",
      (mine.length ? r("cal", `As in the whole calendar: ${remSay(mine)}`, by) : "") +
        [...new Set([...STEPS, ...now])]
          .sort((a, b) => a - b)
          .map((v) =>
            r(v, remOne(v), !(by && mine.length) && (now.length ? now.includes(v) : v < 0)),
          )
          .join(""),
    ),
  ];
};

/* ── a new event, or a change of one ── */
const newEv = (o = {}) => ({
  txt: "",
  day: S.day,
  s: S.day === TODAY ? Math.min(23, Math.ceil(NOW)) : 10,
  len: 1,
  all: 0,
  cal: (intoCalendars().find((c) => c.id === S.into) ?? intoCalendars()[0])?.id ?? "",
  rem: undefined,
  ppl: [],
  w: "",
  note: "",
  vid: null,
  ...o,
});
export const evNow = (S) => {
  const E = S.ev,
    r = E.quiet
      ? { day: E.day, s: E.s, len: E.len, w: E.w, n: E.txt.trim(), marks: [], with: "", said: {} }
      : read(E.txt, E);
  return { ...r, ...E.over, w: E.w || r.w };
};
const meet = (E) => E.vid ?? (E.ppl.length && autoMeet(calendarOf(E.cal)) ? 1 : 0);
export const evText = (L, txt) => {
  const t = L.t,
    C = { t: t.hot, w: mix(t.bg, "#2a6bb0", 0.28) };
  let o = "",
    i = 0;
  for (const [a, b, k] of read(txt, S.ev).marks) {
    if (a < i) continue;
    o +=
      esc(txt.slice(i, a)) +
      `<span style="background: ${C[k]}; ${k === "t" ? `color: ${t.hot_ink}; ` : ""}border-radius: 5px; box-shadow: 0 0 0 3px ${C[k]}">${esc(txt.slice(a, b))}</span>`;
    i = b;
  }
  return o + esc(txt.slice(i)) + "\u200b";
};
const clash = (r, id) =>
  eventsOn(r.day).find((e) => e.id !== id && !e.all && e.s < r.s + r.len && e.e > r.s);
const timeBox = (L, go, v, what) =>
  d(
    `display: flex; align-items: center; background: ${L.t.surface}; border-radius: ${L.r14}`,
    ib(L, go + ":-1", "minus", what + " earlier", { z: 19, s: "width: 40px" }) +
      `<label style="position: relative; min-width: 44px; text-align: center; font-weight: 700; font-family: ${L.t.num}"><span>${hm(v)}</span><input type="time" data-time="${go.slice(1)}" value="${hm(v)}" aria-label="${what}" style="position: absolute; inset: -10px 0; width: 100%; opacity: 0"></label>` +
      ib(L, go + ":1", "plus", what + " later", { z: 19, s: "width: 40px" }),
  );
const calPick = (L, S) => {
  const cs = intoCalendars(),
    c = calendarOf(S.ev.cal);
  return act(
    L,
    cs.length > 1 ? "EvCal" : "",
    `width: 100%; min-height: 46px; padding: 0 13px; display: flex; align-items: center; gap: 11px; background: ${L.t.surface}; border-radius: ${L.r14}`,
    dot(c?.color ?? ACC[c?.a ?? ""].c, 13) +
      sp(
        `flex: 1; min-width: 0; font-weight: 600; ${ELL}`,
        c ? esc(c.name ?? c.summary) : "No calendar",
      ) +
      (c
        ? sp(
            `flex: none; max-width: 45%; font-size: 13px; color: ${L.t.ink3}; ${ELL}`,
            esc(ACC[c.a].n),
          )
        : "") +
      (cs.length > 1 ? ic("down", 18, 2) : ""),
    "Which calendar",
  );
};
M.EvCal = (L, S) => [
  "Calendar",
  scr(
    "",
    intoCalendars()
      .map((c) =>
        act(
          L,
          "!evcal:" + c.id,
          ROW,
          dot(c.color ?? ACC[c.a].c, 14) +
            d(
              "flex: 1; min-width: 0; line-height: 1.3",
              d(`font-weight: 600; ${ELL}`, esc(c.name ?? c.summary)) +
                d(`font-size: 13px; color: ${L.t.ink3}; ${ELL}`, esc(ACC[c.a].address)),
            ) +
            (c.id === S.ev.cal ? ic("check", 22, 2.4) : ""),
        ),
      )
      .join(""),
  ),
];
V.NewEvent = (L, S) => {
  const t = L.t,
    E = S.ev;
  if (!E) return full(L, "");
  const r = evNow(S);
  const hit = !E.all && clash(r, E.edit);
  const big =
    "font-size: 20px; line-height: 1.4; font-weight: 500; white-space: pre-wrap; overflow-wrap: break-word";
  const inp = (id, ph, v, name) =>
    `<input id="${id}" data-in="ev.${id}" autocapitalize="sentences" autocomplete="off" aria-label="${name}" placeholder="${ph}" value="${esc(v)}" style="width: 100%; border: 0; background: none; outline: none; padding: 0; font: inherit; color: ${t.ink}">`;
  return full(
    L,
    d(
      "flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 2px 4px",
      ib(L, "back", "x", "Close") +
        d(
          "flex: 1; min-width: 0; padding-left: 4px",
          h1(L, E.edit ? "Change event" : "New event"),
        ) +
        btn(L, "!saveev", S.saving ? "Saving" : "Save", { h: 46 }),
    ) +
      scr(
        "padding: 6px 16px 14px",
        d(
          `min-height: 84px; padding: 10px 6px 8px 14px; box-sizing: border-box; display: flex; gap: 8px; border: 2px solid ${t.accent}; border-radius: ${L.r14 === "0" ? "0" : L.b === "margin" ? L.rCard : "18px"}; background: ${L.fc.bg}`,
          `<label style="flex: 1; min-width: 0; position: relative; display: block; color: ${L.fc.ink}"><span style="${HID}">What, when and where</span><span aria-hidden="true" style="display: block; min-height: 56px; ${big}">${E.quiet ? esc(E.txt) + "\u200b" : evText(L.fc === t ? L : L.P, E.txt)}</span><textarea id="evtxt" data-in="ev.txt" autocapitalize="sentences" placeholder="${E.edit ? "What is it?" : "Dinner with Mira Friday 19:30 at Nonna’s"}" style="position: absolute; inset: 0; width: 100%; height: 100%; box-sizing: border-box; border: 0; outline: none; resize: none; padding: 0; overflow: hidden; background: none; font: inherit; ${big}; ${E.txt ? `color: transparent; caret-color: ${L.fc.ink}` : `color: ${L.fc.ink}`}">${esc(E.txt)}</textarea></label>` +
            mic(L, "Speak:event", "Speak it", 44),
        ) +
          d(
            "margin-top: 6px",
            li(
              L,
              "cal",
              long(r.day),
              E.all && E.last > r.day ? "to " + long(E.last) : "",
              ib(L, "Dates:event", "right", "Pick the date", { z: 20 }),
            ) +
              d(
                `min-height: 56px; display: flex; align-items: center; gap: 10px; border-bottom: 1px solid ${L.line}`,
                E.all
                  ? sp("flex: 1; font-weight: 500", "All day")
                  : d(
                      "flex: 1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap",
                      timeBox(L, "!evs", r.s, "Start") + timeBox(L, "!evend", r.s + r.len, "End"),
                    ),
              ) +
              li(L, "sun", "All day", "", sw(L, E.all, "All day", "ev.all")) +
              li(L, "pin", inp("w", "Add a place", E.w || r.w, "Place")) +
              li(
                L,
                "people",
                E.ppl.length
                  ? E.ppl.map((x) => esc(x.name || x.address)).join(", ")
                  : r.with
                    ? `Invite ${esc(r.with)}?`
                    : "Nobody else",
                "",
                ib(L, "People:event", "plus", "Add a person"),
              ) +
              (E.all
                ? ""
                : li(
                    L,
                    "bell",
                    remSay(newRem(E)),
                    "",
                    ib(L, "Remind:new", "right", "Change the reminder", { z: 20 }),
                  )) +
              li(L, "video", "Video call", "", sw(L, meet(E), "Video call", "ev.vid")) +
              li(L, "text", inp("note", "Add a note", E.note, "Note")),
          ) +
          h2(L, "Calendar", "margin: 10px 0 6px") +
          calPick(L, S) +
          (E.all
            ? ""
            : d(
                `margin-top: 10px; display: flex; align-items: center; gap: 8px; font-size: 14px; color: ${hit ? t.st_due : t.st_quick}; font-weight: 600`,
                ic(hit ? "clock" : "check", 20, 2.2) +
                  (hit
                    ? `Overlaps with ${esc(hit.n)}, ${hm(hit.s)} to ${hm(hit.e)}`
                    : "You’re free then"),
              )),
      ),
  );
};
// after a drag on the calendar: the time is already right, only the name is missing
M.Quick = (L, S) => {
  const t = L.t,
    E = S.ev,
    r = evNow(S);
  return [
    "New event",
    d(
      "padding: 2px 16px 0; display: flex; flex-direction: column; gap: 10px",
      field(L, "qtxt", "ev.txt", "What", {
        main: 1,
        enter: "saveev",
        hint: "What is it?",
        value: esc(E.txt),
        w: 600,
        s: "padding-right: 4px",
        r: ib(L, "Speak:event", "mic", "Speak it", { z: 21 }),
      }) +
        d(
          "display: flex; align-items: center; justify-content: space-between; gap: 6px",
          timeBox(L, "!evs", r.s, "Start") +
            sp(`font-size: 14px; color: ${t.ink3}`, "to") +
            timeBox(L, "!evend", r.s + r.len, "End"),
        ) +
        d(
          "display: flex; align-items: center; justify-content: space-between; font-size: 14px",
          sp(`color: ${t.ink2}`, `${wd(r.day)} ${label(r.day)} ${month(r.day)}`) +
            sp(`font-weight: 600; color: ${t.ink2}`, span(r.len)),
        ) +
        calPick(L, S) +
        d(
          "display: flex; gap: 8px",
          btn(L, "!evmore", "More", { k: "sec", h: 46, s: "flex: 1" }) +
            btn(L, "!saveev", "Save", { i: "check", h: 46, s: "flex: 1.6" }),
        ),
    ),
    { clear: 1 },
  ];
};
function quick(day, a, b) {
  S.ev = newEv({ day, s: a, len: b - a });
  S.sheet = ["Quick", ""];
  app.put("sheet");
}
/** Start a new event with these words. */
export const newEvent = (o = {}) => {
  if (!intoCalendars().length)
    return void app.say(
      S.accounts.length
        ? "No calendar here can be changed. Sign in again to allow it"
        : "Add an account first",
      { icon: "cal" },
    );
  S.ev = newEv(o);
  S.who = { q: "", list: [] };
  return app.leave("NewEvent");
};

/* ── asking on the way: this one or all of them, and who hears of it ── */
/** A question in a sheet. Closing it is an answer too: `null`. */
export const askOne = (title, text, options) =>
  new Promise((done) => {
    S.ask = { title, text, options, done };
    S.sheet = ["Ask", ""];
    app.put("sheet");
  });
M.Ask = (L, S) => {
  const A = S.ask;
  return [
    A.title,
    d(
      "padding: 4px 20px 0; display: flex; flex-direction: column; gap: 9px",
      (A.text ? p("margin-bottom: 6px", A.text) : "") +
        A.options
          .map(([s, , o], i) => btn(L, "!answer:" + i, s, { h: 48, k: i ? "sec" : "", ...o }))
          .join(""),
    ),
  ];
};
DO.answer = (i) => {
  const A = S.ask;
  S.ask = null;
  S.sheet = null;
  A.done(A.options[+i][1]);
};
/** Closing the sheet is a no. */
export const unasked = () => {
  const A = S.ask;
  S.ask = null;
  A?.done(null);
};
const people = (g) => {
  const n = g.people ?? 0;
  return !g.complete
    ? "Everybody invited can get an email about this."
    : n === 1
      ? "One person is invited."
      : `${n} people are invited.`;
};
const askGuests = (g) =>
  askOne("Tell the others?", people(g), [
    ["Send them an email", "all"],
    ["Don’t send anything", "none"],
  ]);
const SCOPES = [
  ["this", "Only this one"],
  ["following", "This and the ones after it"],
  ["all", "All of them"],
];
/** Run a change to the end. `ask` does it, given `{scope, choice, notify, asked}`; `request` is what the choices of a
 *  repeating event are asked with. Gives back the outcome, or null when the person changed their mind. */
async function settleIt(ask, request) {
  const how = { scope: null, choice: null, notify: null, asked: null };
  for (let i = 0; i < 6; i++) {
    const r = await ask(how);
    if (r.outcome !== "needs_choice") return r;
    if (r.scope) {
      const c = await call("series_choices", { request });
      if (c.outcome === "refused") return c.result;
      if (c.outcome === "not_repeating") continue;
      const some = SCOPES.filter(([k]) => c[k].row === "offered");
      if (!some.length)
        return { outcome: "failed", message: c.this.message ?? "This can’t be changed here." };
      const k = await askOne(
        "It repeats",
        c.notice ? esc(c.notice) : "",
        some.map(([k, s]) => [s, k]),
      );
      if (!k) return null;
      how.scope = k;
      how.choice = c[k].token;
      const g = c[k].guests;
      how.notify = how.asked = null;
      if (g) {
        how.notify = await askGuests(g);
        if (!how.notify) return null;
        how.asked = g;
      }
    } else if (r.guests) {
      how.notify = await askGuests(r.guests);
      if (!how.notify) return null;
      how.asked = r.guests;
    } else return r;
  }
  return { outcome: "busy" };
}
const WHY = {
  conflict: "It was changed somewhere else meanwhile. Look at it again first",
  gone: "It isn’t in the calendar any more",
  read_only: "This calendar can’t be changed from here",
  busy: "PM is still saving another change. Try again in a moment",
  reauth: "This account needs a new sign-in",
  unconfirmed: "It may have been saved. Look again in a moment",
  ambiguous: "It may have been saved. Look again in a moment",
  partial_split: "Only a part of it was saved. Finish it on the laptop",
  ignored_by_google: "Google didn’t take this change",
  no_change: "",
};
const okay = (r) => ["saved", "no_change", "moved_earlier", "split_removed"].includes(r.outcome);
const told = (r) =>
  esc(r.message ?? WHY[r.outcome] ?? "That didn’t work") &&
  (r.message ?? WHY[r.outcome] ?? "That didn’t work");
/** One reminder as the calendar's owner keeps it. An email it sends by itself stays. */
const remDraft = (r, held) =>
  r === null
    ? { use_default: true, overrides: [] }
    : {
        use_default: false,
        overrides: [
          ...(held?.overrides ?? []).filter((x) => x.method === "email"),
          ...(r < 0 ? [] : [{ method: "popup", minutes: r }]),
        ],
      };
/** Remind of an event `r` minutes before (-1: never, null: as its calendar does), everywhere it is seen. */
async function setRem(e, r) {
  const key = e.raw.uid ?? e.id;
  const here = () => {
    for (const k of [key, e.id]) delete S.rem[k];
    if (r !== null) S.rem[key] = r;
    remember();
    remindAll();
  };
  // An event PM can't change keeps it on this phone.
  if (e.raw.edit_block || !editable(calendarOf(e.cal))) return here();
  try {
    const s = await call("get_calendar_event_for_edit", { eventId: e.id, deviceZone: zone() });
    if (s.outcome && s.outcome !== "ready") return here();
    const draft = { reminders: remDraft(r, s.event?.reminders) };
    const o = await settleIt(
      (how) => call("update_calendar_event", { session: s.session, draft, ...how }),
      { kind: "edit", session: s.session, draft },
    );
    if (!o) return;
    if (!okay(o)) return app.say(told(o), { icon: "x" });
    for (const k of [key, e.id]) delete S.rem[k];
    remember();
    reloadEvents();
    said("Reminder changed", o);
  } catch (x) {
    app.say(why(x), { icon: "x" });
  }
}
async function undone(token) {
  app.say("Putting it back", { icon: "undo" });
  try {
    const r = await call("undo_calendar_change", { undoToken: token });
    app.say(okay(r) ? "As it was before" : told(r), { icon: okay(r) ? "undo" : "x" });
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  reloadEvents();
}
const said = (words, r) =>
  app.say(words, {
    icon: "cal",
    ...(r.undo ? { act: "Undo", then: () => undone(r.undo.undo_token) } : {}),
  });
const at = (n, h) => {
  const [day, x] = settle(n, h);
  return [isoDay(day), hm(x)];
};
const times = (day, s, len) => {
  const [a, b] = at(day, s),
    [c, e] = at(day, s + len);
  return { start_date: a, start_time: b, end_date: c, end_time: e };
};
const seenOf = (e) => ({ start: e.raw.start, end: e.raw.end, all_day: e.raw.all_day });
/** Move an event, and ask for which of a row it holds and who hears of it, where that is open. */
export async function move(e, day, s, len = e.e - e.s) {
  const back = pretend(e.id, { day, s, e: s + len, to: day });
  const request = {
    event_id: e.id,
    seen: seenOf(e),
    to: { kind: "timed", ...times(day, s, len) },
    device_zone: zone(),
  };
  try {
    const r = await settleIt((how) => call("reschedule_calendar_event", { request, ...how }), {
      kind: "move",
      ...request,
    });
    if (!r) return back();
    if (!okay(r)) {
      back();
      return app.say(told(r), { icon: "x" });
    }
    said(`Moved to ${wd(day)}, ${hm(s)}`, r);
    reloadEvents();
  } catch (x) {
    back();
    app.say(why(x), { icon: "x" });
  }
}
const step = (n, a, b) => Math.max(a, Math.min(b, n));
const over = (o) => {
  S.ev.over = { ...S.ev.over, ...o };
};
Object.assign(DO, {
  day(n) {
    S.day = n === "now" ? TODAY : step(+n, FIRST, LAST);
    jumpTo();
    grid?.show(S.day);
  },
  jump(n) {
    S.sheet = null;
    DO.day(n);
  },
  goday(n) {
    S.day = step(+n, FIRST, LAST);
    return app.leave("Day");
  },
  pick(n) {
    if (S.day === +n) return DO.goday(n);
    S.day = +n;
  },
  view(v) {
    S.sheet = null;
    return app.leave(v);
  },
  hours(n) {
    // Only hours that are on the screen can be measured. Else they are when they come up: 1 is as low as
    // the whole day needs.
    const here = ["Day", "ThreeDays", "Week"].includes(S.scr);
    S.hh = here && grid ? grid.high(+n) : +n || 1;
    S.sheet = null;
    remember();
    if (!here) return app.leave("ThreeDays");
  },
  zone(z) {
    S.zone = z;
    S.sheet = null;
    remember();
    app.clock();
  },
  join() {
    const e = E1(S.arg);
    phone("open", { url: e.call, app: true }).catch((x) => app.say(why(x), { icon: "x" }));
  },
  directions(id) {
    phone("open", {
      url: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(E1(id).w)}`,
      app: true,
    }).catch((x) => app.say(why(x), { icon: "x" }));
  },
  rem(id, r) {
    S.sheet = null;
    if (id === "new") {
      S.ev.rem = r === "cal" ? null : +r;
      return;
    }
    return setRem(E1(id), r === "cal" ? null : +r);
  },
  async rsvp(id, v) {
    const e = E1(id),
      say = { yes: "going", maybe: "maybe", no: "can’t come" }[v];
    let scope = null;
    if (e.raw.recurring) {
      scope = await askOne("It repeats", "", [
        ["Answer for this one", "this"],
        ["Answer for all of them", "all"],
      ]);
      if (!scope) return;
    }
    const back = pretend(id, { mine: say, ppl: e.ppl.map((x) => (x.self ? { ...x, s: say } : x)) });
    try {
      const r = await call("respond_to_calendar_event", {
        eventId: id,
        response: v,
        comment: null,
        scope,
      });
      if (!okay(r)) {
        back();
        app.say(told(r), { icon: "x" });
      } else
        app.say(
          {
            yes: "They’ll see that you’re coming",
            maybe: "They’ll see a maybe",
            no: "They’ll see that you can’t come",
          }[v],
        );
    } catch (x) {
      back();
      app.say(why(x), { icon: "x" });
    }
  },
  late(id) {
    const e = E1(id);
    void draftFor("new", {
      from: ACC[e.a].mail ? e.a : undefined,
      with: {
        to: e.ppl
          .filter((x) => !x.self && x.m)
          .map((x) => ({ name: x.n === x.m ? "" : x.n, address: x.m })),
        subject: e.n,
        text: "Sorry, I’m running about ten minutes late. See you soon.",
      },
    });
  },
  repeat(id) {
    const e = E1(id);
    S.sheet = null;
    S.ev = newEv({
      quiet: 1,
      txt: e.n,
      day: e.day + 7,
      s: e.s,
      len: e.e - e.s,
      w: e.w,
      note: plain(e.note),
      ...(editable(calendarOf(e.cal)) ? { cal: e.cal } : {}),
    });
    return app.leave("NewEvent");
  },
  evnote(id) {
    S.sheet = null;
    return app.newNote({ h: E1(id).n });
  },
  async edit(id) {
    const e = E1(id);
    S.sheet = null;
    app.say("Opening it", { icon: "pen" });
    try {
      const r = await call("get_calendar_event_for_edit", { eventId: id, deviceZone: zone() });
      app.hush();
      if (r.outcome && r.outcome !== "ready") return app.say(told(r), { icon: "x" });
      S.ev = newEv({
        quiet: 1,
        edit: id,
        held: r.event?.reminders,
        session: r.session,
        txt: e.raw.summary,
        day: e.day,
        last: e.to,
        s: e.all ? 9 : e.s,
        len: e.all ? 1 : e.e - e.s,
        all: e.raw.all_day ? 1 : 0,
        cal: e.cal,
        ppl: e.ppl
          .filter((x) => x.m && !x.self)
          .map((x) => ({ name: x.n === x.m ? "" : x.n, address: x.m })),
        w: e.w,
        note: plain(e.note),
        vid: e.call ? 1 : 0,
      });
      S.ev.was = structuredClone(S.ev);
      app.put(app.leave("NewEvent"));
    } catch (x) {
      app.say(why(x), { icon: "x" });
    }
  },
  async evdel(id) {
    const e = E1(id);
    S.sheet = null;
    const mine = e.raw.organizer_self === false;
    const seen = {
      summary: e.raw.summary,
      start: e.raw.start,
      end: e.raw.end,
      all_day: e.raw.all_day,
      location: e.raw.location,
      removal:
        mine &&
        !["birthday", "focusTime", "outOfOffice", "workingLocation", "fromGmail"].includes(
          e.raw.event_type,
        ),
    };
    let held = null;
    try {
      const r = await settleIt(
        async (how) => {
          const x = await call("delete_calendar_event", { eventId: id, seen, ...how });
          if (x.outcome === "held") {
            held = x;
            return { outcome: "saved" };
          }
          return x.result;
        },
        { kind: "delete", event_id: id, seen },
      );
      if (!r) return;
      if (!okay(r)) return app.say(told(r), { icon: "x" });
      const back = [id, ...(held?.hidden ?? [])].map((i) => pretend(i, null));
      if (S.scr === "Event" && S.arg === id) app.put(app.back());
      app.say("Event deleted", {
        icon: "trash",
        time: (held?.undo_seconds ?? 5) * 1000,
        ...(held
          ? {
              act: "Undo",
              then() {
                call("cancel_calendar_delete", { undoToken: held.undo_token }).then((ok) => {
                  if (ok) {
                    for (const b of back) b();
                    app.say("It stays", { icon: "undo" });
                  } else {
                    app.say("It was already deleted", { icon: "x" });
                    reloadEvents();
                  }
                });
              },
            }
          : {}),
      });
    } catch (x) {
      app.say(why(x), { icon: "x" });
    }
  },
  evday(n) {
    const E = S.ev;
    if (E.last) E.last += +n - evNow(S).day;
    over({ day: +n });
    S.sheet = null;
  },
  evcal(id) {
    S.ev.cal = id;
    S.sheet = S.scr === "NewEvent" ? null : ["Quick", ""];
  },
  evs(n) {
    const r = evNow(S);
    over({ s: step(r.s + n / 4, 0, 23.75), len: r.len });
  },
  evend(n) {
    const r = evNow(S);
    over({ len: Math.max(0.25, r.len + n / 4) });
  },
  evmore() {
    S.sheet = null;
    return app.leave("NewEvent");
  },
  async saveev() {
    const E = S.ev,
      r = evNow(S),
      fast = S.sheet?.[0] === "Quick";
    if (!E || S.saving) return;
    const name = r.n || (fast ? "" : E.edit ? "" : "");
    if (!name && !fast && !E.edit) return app.say("Say what it is first", { icon: "text" });
    if (!E.cal) return app.say("Choose a calendar first", { icon: "cal" });
    const last = E.all ? Math.max(r.day, E.last ?? r.day) : r.day;
    const time = E.all
      ? { kind: "all_day", first_day: isoDay(r.day), last_day: isoDay(last) }
      : { kind: "timed", ...times(r.day, r.s, r.len), start_zone: zone(), end_zone: zone() };
    const vid = meet(E);
    S.saving = 1;
    app.draw();
    const over_ = () => {
      S.saving = 0;
      app.draw();
    };
    try {
      let o;
      if (E.edit) {
        const W = E.was,
          draft = {};
        if (name !== W.txt) draft.summary = name;
        if ((E.w || r.w) !== W.w) draft.location = E.w || r.w;
        if (E.note !== W.note) draft.description = E.note;
        if (
          E.all !== W.all ||
          r.day !== W.day ||
          (last !== (W.last ?? W.day) && E.all) ||
          (!E.all && (r.s !== W.s || r.len !== W.len))
        )
          draft.time = time;
        const has = (l, x) => l.some((y) => y.address.toLowerCase() === x.address.toLowerCase());
        const ops = [
          ...E.ppl.filter((x) => !has(W.ppl, x)).map((x) => ({ email: x.address, to: "required" })),
          ...W.ppl.filter((x) => !has(E.ppl, x)).map((x) => ({ email: x.address, to: "absent" })),
        ];
        if (ops.length) draft.guests = ops;
        if (!!vid !== !!W.vid) draft.meet = vid ? "add" : "remove";
        if (E.cal !== W.cal) draft.calendar = E.cal;
        if (E.rem !== undefined) draft.reminders = remDraft(E.rem, E.held);
        o = Object.keys(draft).length
          ? await settleIt(
              (how) => call("update_calendar_event", { session: E.session, draft, ...how }),
              { kind: "edit", session: E.session, draft },
            )
          : { outcome: "no_change" };
      } else {
        const draft = {
          summary: name,
          time,
          location: E.w || r.w,
          description: E.note,
          guests: E.ppl.map((x) => ({ email: x.address })),
          meet: !!vid,
          ...(E.rem == null ? {} : { reminders: remDraft(E.rem) }),
        };
        o = await settleIt(({ notify, asked }) =>
          call("create_calendar_event", {
            calendarId: E.cal,
            draft,
            retryToken: E.retry ?? null,
            notify,
            asked,
          }),
        );
        if (o?.retry_token) E.retry = o.retry_token;
      }
      S.saving = 0;
      if (!o) return app.draw();
      if (!okay(o)) return (app.say(told(o), { icon: "x" }), app.draw());
      if (!E.edit) {
        S.into = E.cal;
        remember();
      }
      S.ev = null;
      S.sheet = null;
      reloadEvents();
      const seen = r.day >= S.day && r.day < S.day + daysIn(S.view);
      if (!seen) {
        S.day = r.day;
        if (fast) grid?.show(r.day);
      }
      if (o.outcome !== "no_change")
        said(`${E.edit ? "Changed" : "Saved"}: ${long(r.day)}${E.all ? "" : ", " + hm(r.s)}`, o);
      if (fast) return app.draw();
      app.put(E.edit ? app.back() : app.leave(S.view));
    } catch (x) {
      over_();
      app.say(why(x), { icon: "x" });
    }
  },
});
export const typedTime = (what, v) => {
  const m = /^(\d\d):(\d\d)/.exec(v);
  if (!m) return;
  const h = +m[1] + m[2] / 60,
    r = evNow(S);
  if (what === "evs") over({ s: h, len: r.len });
  else over({ len: h > r.s ? h - r.s : h + 24 - r.s });
  app.draw();
};
