// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What every screen has: the bar, the top line, and the lists of screens, sheets and presses. `V` holds full
// screens, `M` the sheets that rise over them, `DO` what a press can do. app.js runs them.
import { d, sp, ELL, ic, act, ib, dot, page } from "./look.js";
import { view } from "./view.js";
import { ACC } from "./store.js";
export const V = {},
  M = {},
  DO = {};
export const TAB = {
  Focus: ["Focus", "focus", "Focus"],
  Calendar: ["Calendar", "cal", "Day"],
  Mail: ["Mail", "mail", "Main"],
  Pinboard: ["Pinboard", "board", "Notes"],
  Projects: ["Projects", "flag", "Projects"],
  Contacts: ["Contacts", "people", "Contacts"],
  Health: ["Health", "heart", "Health"],
  Menu: ["Menu", "menu", "Menu"],
  Add: ["Add", "plus", "Add"],
  Speak: ["Speak", "mic", "Speak:board"],
};
export const CAN = Object.keys(TAB); // what the bottom bar can hold
export const NOWTABS = ["Focus", "Calendar", "Mail", "Pinboard", "Projects", "Contacts", "Health"];
export const barOf = (S) =>
  S.bar.map((k) => ({ k, label: TAB[k][0], icon: TAB[k][1], to: TAB[k][2] }));
export const tabbed = (L, S, on, inner) => page(L, on, inner, barOf(S));
export const ROW =
  "width: 100%; min-height: 48px; padding: 0 20px; display: flex; align-items: center; gap: 14px; font-weight: 500";
export const MG = 66; // where Margin's words start, right of its red line
export const FADE = (L) =>
  L.b === "sky" && !view.wide
    ? "; -webkit-mask-image: linear-gradient(#000 calc(100% - 100px), transparent calc(100% - 50px)); mask-image: linear-gradient(#000 calc(100% - 100px), transparent calc(100% - 50px))"
    : "";
export const END = (L) => (L.b === "sky" && !view.wide ? 92 : 14);
export const head = (L, l, r) =>
  d(
    `flex: none; min-height: ${L.b === "margin" ? 52 : 46}px; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 0 6px 0 ${L.b === "margin" ? MG : 16}px`,
    d("flex: 1; min-width: 0; display: flex; align-items: center", l) +
      d("flex: none; display: flex; align-items: center", r),
  );
export const h1 = (L, s) => `<h1 style="margin: 0; ${ELL}; ${L.h1}">${s}</h1>`;
export const h2 = (L, s, x = "") => `<h2 style="margin: 0; ${L.h2}${x ? "; " + x : ""}">${s}</h2>`;
// the top right: search, what this screen adds, and the menu when it isn't in the bar
export const tools = (L, S, add) =>
  ib(L, "Search", "search", "Search", { z: 22, s: "width: 40px" }) +
  (add ? ib(L, add[0], add[1], add[2], { z: 24, c: L.t.accent_text, s: "width: 44px" }) : "") +
  (S.bar.includes("Menu")
    ? ""
    : ib(L, "Menu", "menu", "Everything in PM", { z: 22, s: "width: 40px" }));
export const HID = "position: absolute; width: 1px; height: 1px; overflow: hidden";
export const top = (L, ttl, r = "", go = "back", i = "left") =>
  d(
    "flex: none; display: flex; align-items: center; padding: 0 12px 0 4px; min-height: 46px",
    ib(L, go, i, "Back", { z: 24 }) + d("flex: 1; min-width: 0; padding-left: 2px", h1(L, ttl)) + r,
  );
export const accTag = (k) =>
  d(
    "display: flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 600",
    dot(ACC[k].c, 10) + ACC[k].n,
  );
export const bottom = (L, s, i) =>
  d(
    `flex: none; padding: 6px 12px 10px; display: flex; align-items: center; gap: 4px; ${L.foot}${s ? "; " + s : ""}`,
    i,
  );
export const mic = (L, to, label, z = 46) =>
  ib(L, to, "mic", label, {
    s: `flex: none; width: ${z}px; height: ${z}px; background: ${L.t.hot}; border-radius: ${["front", "strip"].includes(L.b) ? L.rBtn : "99px"}`,
    c: L.t.hot_ink,
    z: 25,
  });
// a line in the settings and in the setup
export const setRow = (L, i, a, b, to, r, h = 54) => {
  const w = d(
    "flex: 1; min-width: 0; padding: 7px 0",
    d("font-weight: 600; font-size: 16px; line-height: 1.3", a) +
      (b ? d(`font-size: 13px; line-height: 1.35; color: ${L.t.ink3}`, b) : ""),
  );
  return d(
    `min-height: ${h}px; display: flex; align-items: center; gap: 13px; border-bottom: 1px solid ${L.line}`,
    sp(`color: ${L.t.ink2}`, ic(i, 22)) +
      (to
        ? act(
            L,
            to,
            "flex: 1; min-width: 0; min-height: 54px; display: flex; align-items: center; gap: 8px",
            w + sp(`color: ${L.t.ink3}`, ic("right", 20, 2)),
          )
        : w) +
      (r ?? ""),
  );
};
// a field in a sheet, with its name for a screen reader
export const field = (L, id, at, name, o = {}) =>
  `<label style="display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 0 13px; border: ${o.main ? `2px solid ${L.t.accent}` : `1.5px solid ${L.t.ink4}`}; border-radius: ${L.r14}; color: ${L.t.ink3}${o.s ? "; " + o.s : ""}">${o.i ? ic(o.i, 20) : ""}<span style="${HID}">${name}</span><input id="${id}" data-in="${at}"${o.enter ? ` data-enter="${o.enter}"` : ""} type="${o.type ?? "text"}" autocomplete="off" autocapitalize="${o.caps ?? "sentences"}" enterkeyhint="${o.key ?? "done"}" placeholder="${o.hint ?? name}" value="${o.value ?? ""}" style="flex: 1; min-width: 0; border: 0; background: none; outline: none; font: inherit; font-size: 17px; font-weight: ${o.w ?? 500}; color: ${L.t.ink}">${o.r ?? ""}</label>`;
