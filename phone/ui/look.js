// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How PM's looks are drawn on a phone: colours, icons and the small parts every screen is made of. All of
// them give back HTML. Words from outside (a mail, an event, a name) go through `esc` before they get here.

import { view } from "./view.js";
import { T, HIGH, SCHEMES } from "./tokens.js";
export { SCHEMES };
const h2r = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** What a project's status is drawn in. */
const STATUS_INKS = ["st_due", "st_quick", "st_blocked", "st_look", "st_track"];
export const mix = (a, b, t) => {
  const A = h2r(a),
    B = h2r(b);
  return (
    "#" +
    A.map((x, i) =>
      Math.round(x + (B[i] - x) * t)
        .toString(16)
        .padStart(2, "0"),
    ).join("")
  );
};
const lumi = (h) => {
  const f = h2r(h).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
};
export const contrast = (a, b) => {
  const x = lumi(a),
    y = lumi(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
// the first of these inks that reads on the ground, else the one that reads best
export const inkOn = (bg, ...inks) =>
  inks.find((i) => contrast(i, bg) >= 4.6) ??
  [...inks, "#ffffff", "#111418"].sort((a, b) => contrast(b, bg) - contrast(a, bg))[0];
// pull a quiet colour toward the ink until it reads on every ground it is used on
const firm = (c, ink, grounds) => {
  for (let k = 0; k <= 1; k += 0.05) {
    const x = mix(c, ink, k);
    if (grounds.every((g) => contrast(x, g) >= 4.7)) return x;
  }
  return ink;
};
export const rgba = (h, a) => `rgba(${h2r(h).join(",")},${a})`;
export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export const d = (s, i = "", x = "") => `<div style="${s}"${x ? " " + x : ""}>${i}</div>`;
export const sp = (s, i = "") => `<span style="${s}">${i}</span>`;
export const p = (s, i = "") => `<p style="margin: 0; ${s}">${i}</p>`;
export const ELL = "white-space: nowrap; overflow: hidden; text-overflow: ellipsis";
const P = {
  grip: '<path d="M5 9h14M5 15h14"/>',
  up: '<path d="m6 14.500 6-6 6 6"/>',
  shield:
    '<path d="M12 3l7.500 2.800v5.700c0 4.700-3.200 7.900-7.500 9.500-4.300-1.600-7.500-4.800-7.500-9.500V5.800z"/><path d="m8.800 12 2.300 2.300 4.200-4.600"/>',
  bar: '<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><path d="M3.500 14.500h17M9 17h.01M12 17h.01M15 17h.01"/>',
  textsize: '<path d="M3 18 7.500 7 12 18M4.500 14.500h6M14 18l3-7.500 3 7.500M15 15.500h4"/>',
  minus: '<path d="M5 12h14"/>',
  back: '<path d="M20 5H9l-6 7 6 7h11zM12 9l5 6M17 9l-5 6"/>',
  focus: '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3"/>',
  chat: '<path d="M4 5h16v11.500h-8.500L7 20.500v-4H4z"/>',
  map: '<path d="m3.500 6 5.700-2 5.600 2 5.700-2v14l-5.700 2-5.600-2-5.700 2zM9.200 4v14M14.800 6v14"/>',
  meet: '<circle cx="8" cy="8.500" r="3"/><circle cx="16.500" cy="8.500" r="3"/><path d="M2.800 19a5.200 5.200 0 0 1 10.400 0M14 14.600A5.200 5.200 0 0 1 21.500 19"/>',
  mods: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6M14 17h6"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 2.8V7M16 2.8V7"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.6 7 8.4 6.2L20.4 7"/>',
  board: '<path d="M9 3.500h6l-.8 6 3.300 3.500h-11l3.300-3.500zM12 13v7.500"/>',
  note: '<path d="M5 3.5h14v11l-6 6H5z"/><path d="M19 14.5h-6v6M8.5 8h7M8.5 11.5h4"/>',
  mic: '<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5V22"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  set: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="8.5" cy="17" r="2.3"/>',
  down: '<path d="m6 9.5 6 6 6-6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  pen: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="m14.5 6.5 3 3"/>',
  folder:
    '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  archive:
    '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V9M12 12v4.5m-2.2-2 2.2 2.2 2.2-2.2"/>',
  reply: '<path d="M9.5 6 4 11.5 9.5 17M4 11.5h10a6 6 0 0 1 6 6v1"/>',
  replyall: '<path d="M8 6 2.5 11.5 8 17M13 6l-5.5 5.5L13 17M7.5 11.5H15a6 6 0 0 1 6 6v1"/>',
  fwd: '<path d="M14.5 6 20 11.5 14.5 17M20 11.5H10a6 6 0 0 0-6 6v1"/>',
  unread:
    '<path d="M20.5 11v6a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2H14"/><path d="m3.6 7 8.4 6.2 4-3"/><circle cx="19" cy="5.5" r="2.4" fill="currentColor"/>',
  clip: '<path d="m20 11.5-8.3 8.3a5 5 0 0 1-7-7L13 4.4a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.6 1.6 0 0 1-2.3-2.3l7.6-7.6"/>',
  send: '<path d="M20.5 3.5 10 14M20.5 3.5 14 20.5 10 14 3.5 10z"/>',
  pin: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  route:
    '<path d="M12 2.8 21.2 12 12 21.2 2.8 12z"/><path d="M9 14.5v-2a1.5 1.5 0 0 1 1.5-1.5H15m-2-2.2 2.2 2.2L13 13.2"/>',
  video:
    '<rect x="2.8" y="6" width="12.5" height="12" rx="2.5"/><path d="m15.3 11 5.9-3.5v9L15.3 13"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5a2.2 2.2 0 0 0 4 0"/>',
  warn: '<path d="M12 4 21 19.500H3zM12 10v4.500M12 17v.2"/>',
  people:
    '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.8 19.5a6.2 6.2 0 0 1 12.4 0M16 5.4a3.5 3.5 0 0 1 0 6.2M17.6 14.2a6.2 6.2 0 0 1 3.6 5.3"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.8"/><path d="M2.5 19h19"/>',
  phone: '<rect x="7" y="2.8" width="10" height="18.4" rx="2.4"/><path d="M11 18h2"/>',
  list: '<path d="M9.5 6h11M9.5 12h11M9.5 18h11"/><path d="m3 6 1.3 1.3L6.8 4.8M3 18l1.3 1.3 2.5-2.5M3.3 12h2.6"/>',
  bullets:
    '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor"/>',
  menu: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>',
  more: '<circle cx="5.5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="18.5" cy="12" r="1.5" fill="currentColor"/>',
  keys: '<rect x="2.8" y="6" width="18.4" height="12" rx="2.2"/><path d="M6.5 10h.1M10 10h.1M13.8 10h.1M17.4 10h.1M8 14.2h8"/>',
  spark: '<path d="M12 3.5 13.8 10 20.5 12l-6.7 2L12 20.5 10.2 14 3.5 12l6.7-2z"/>',
  share:
    '<circle cx="6" cy="12" r="2.6"/><circle cx="17.5" cy="5.8" r="2.6"/><circle cx="17.5" cy="18.2" r="2.6"/><path d="m8.4 10.8 6.8-3.7M8.4 13.2l6.8 3.7"/>',
  key: '<circle cx="8" cy="15.5" r="4.2"/><path d="M11 12.5 19.5 4M16 7.5l2.8 2.8"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  finger:
    '<path d="M5 9.5a7.5 7.5 0 0 1 14 1M4.5 14c.4-1.4.3-2.300.3-2.300M8 19.500c1.500-2.600 1.300-5.300 1.300-7.500a2.800 2.800 0 0 1 5.600 0c0 3-.1 5.600-1.300 8.500M12 12c0 3.400-.2 6-1.500 8.800M18.800 13.500c0 2.300-.2 4.200-.8 6M6 17.500c.500-1.300.6-2.800.6-5.500"/>',
  paint:
    '<path d="M12 3.200a8.800 8.800 0 1 0 0 17.600c1.500 0 2-.9 1.700-1.900-.5-1.700.4-2.800 2-2.800h2.200c1.800 0 2.900-1.300 2.900-3.200C20.800 7.500 16.900 3.200 12 3.200z"/><circle cx="8" cy="10" r="1.100" fill="currentColor"/><circle cx="12" cy="7.500" r="1.100" fill="currentColor"/><circle cx="16" cy="10" r="1.100" fill="currentColor"/>',
  flag: '<path d="M6 21V4m0 1h11.500l-2.500 4 2.500 4H6"/>',
  tag: '<path d="M3.500 4.500v7l9 9 8-8-9-9h-7z"/><circle cx="8" cy="9" r="1.300"/>',
  clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5.300l3.500 2"/>',
  news: '<rect x="3.500" y="5" width="17" height="14" rx="2"/><path d="M7 9h6M7 12h6M7 15h10M16 9h1"/>',
  doc: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  trash: '<path d="M5 7h14M9.500 7V4.500h5V7M7 7l.8 13h8.400L17 7"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-1.500 5.500M20 4.500V11h-6.500"/>',
  battery:
    '<rect x="2.500" y="7.500" width="16.500" height="9" rx="2.500"/><path d="M21.800 10.500v3M12 9.200l-2.300 3h2.600l-2.300 2.800"/>',
  moon: '<path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z"/>',
  steps:
    '<path d="M6.500 12.500c-2-1-2.500-3.500-2.300-5.500C4.400 4.800 5.500 3.500 7 3.500s2.500 1.600 2.400 3.800c0 1.700-.6 3-.6 4.700zM6.300 15l2.600-.3c.3 1.800-.2 3-1.200 3s-1.500-1.200-1.400-2.700zM17.500 15.500c2-1 2.500-3.500 2.300-5.500-.2-2.200-1.300-3.500-2.800-3.500s-2.500 1.600-2.400 3.800c0 1.700.6 3 .6 4.700zM17.700 18l-2.600-.3c-.3 1.800.2 3 1.200 3s1.500-1.200 1.400-2.700z"/>',
  trend: '<path d="M3.500 17 9.500 11l4 4L20.500 7.500M15.500 7.500h5v5"/>',
  star: '<path d="M12 3.500l2.600 5.500 6 .8-4.400 4.200 1.100 6-5.300-2.900-5.300 2.900 1.100-6L3.400 9.800l6-.8z"/>',
  starred:
    '<path d="M12 3.500l2.600 5.500 6 .8-4.400 4.200 1.100 6-5.300-2.900-5.300 2.900 1.100-6L3.400 9.800l6-.8z" fill="currentColor"/>',
  call: '<path d="M6.500 3.500h3l1.500 4-2 1.500a11 11 0 0 0 6 6l1.500-2 4 1.500v3a2 2 0 0 1-2.200 2A16.500 16.500 0 0 1 4.500 5.700a2 2 0 0 1 2-2.200z"/>',
  globe:
    '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c2.500 2.300 3.600 5.200 3.600 8.500s-1.100 6.200-3.600 8.500c-2.500-2.300-3.600-5.200-3.600-8.500s1.100-6.200 3.600-8.500z"/>',
  heart:
    '<path d="M12 20C5.500 15.500 3.500 12.300 3.500 9a4.400 4.400 0 0 1 8.500-1.700A4.400 4.400 0 0 1 20.500 9c0 3.300-2 6.500-8.500 11z"/>',
  pulse: '<path d="M3 12.500h4l2.500-7 4.500 13 2.500-6H21"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300 7 7M17 17l1.700 1.700M5.300 18.700 7 17M17 7l1.700-1.700"/>',
  grid: '<path d="M4 4h6.500v6.500H4zM13.500 4H20v6.500h-6.500zM4 13.500h6.500V20H4zM13.500 13.500H20V20h-6.500z"/>',
  day: '<path d="M4 5h16M4 19h16"/><rect x="4" y="8" width="16" height="8" rx="1.500"/>',
  three:
    '<rect x="3.500" y="5" width="4.500" height="14" rx="1"/><rect x="9.750" y="5" width="4.500" height="14" rx="1"/><rect x="16" y="5" width="4.500" height="14" rx="1"/>',
  text: '<path d="M5 6.500V5h14v1.500M12 5v14M9.500 19h5"/>',
  flash: '<path d="M13 2.800 5 13.500h6L10.500 21 19 10.500h-6z"/>',
  stop: '<rect x="6.500" y="6.500" width="11" height="11" rx="2" fill="currentColor"/>',
  undo: '<path d="M8.500 5 4 9.500 8.500 14M4 9.500h10a5 5 0 0 1 0 10H9"/>',
  qr: '<path d="M4 4h5v5H4zM15 4h5v5h-5zM4 15h5v5H4zM15 15h2v2h-2zM18.500 18.500H20V20h-1.500zM13 4v3M13 11h3M20 12v2M12 13v7"/>',
};
export const ic = (n, s = 22, w = 1.8, x = "") => {
  if (!P[n]) throw new Error(n);
  return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex: none; display: block${x ? "; " + x : ""}">${P[n]}</svg>`;
};

export const NAMES = {
  daybook: "Daybook",
  front: "Front Page",
  strip: "Strip Bay",
  sky: "Skylight",
  plain: "Plain",
  poster: "Poster",
  margin: "Margin",
};
const lum = (h) => {
  const [r, g, b] = h2r(h);
  return (r * 0.3 + g * 0.59 + b * 0.11) / 255;
};
/** What a list of mail is set in. Unread stands out twice, by weight and ink and by the ground it lies on, as
 * not every look has a real bold; what was read steps back, and every word of it still reads. */
function letters(L) {
  const { b, t } = L,
    c = L.paper,
    dark = lum(c.ink) > 0.5,
    white = "#ffffff";
  const page =
    b === "sky"
      ? dark
        ? mix("#04050c", c.bg, 0.4)
        : mix(white, c.bg, 0.3)
      : b === "strip" || b === "poster"
        ? c.bg
        : t.bg;
  const unread = dark ? mix(page, c.ink, 0.09) : mix(page, white, 0.7);
  const read =
    b === "poster" ? mix(page, t.bg, dark ? 0.45 : 0.55) : dark ? page : mix(page, c.ink, 0.04);
  const on = (ground, far, least) => {
    for (let k = far; k > 0; k -= 0.02) {
      const x = mix(c.ink, ground, k);
      if (contrast(x, ground) >= least) return x;
    }
    return c.ink;
  };
  return {
    page,
    unread: {
      bg: unread,
      ink: mix(c.ink, dark ? white : "#000000", 0.6),
      text: on(unread, 0.3, 5.5),
      weight: 700,
      stroke: "0.02em",
    },
    read: { bg: read, ink: on(read, 0.34, 5.2), text: on(read, 0.42, 4.6), weight: 400, stroke: 0 },
  };
}
const made = new Map();
export const look = (b, mode, scheme, high = false) => {
  const key = [b, mode, scheme, high].join();
  if (!made.has(key)) {
    const id = `${b}-${mode}-${scheme}`;
    made.set(key, make(b, mode, { ...T[id], ...(high ? HIGH[id] : {}) }));
  }
  return made.get(key);
};
function make(b, mode, t, paper = false) {
  const hex = (x) => /^#[0-9a-f]{6}$/i.test(x ?? "");
  const gr = [
    t.bg,
    t.surface,
    t.panel,
    ...(b === "sky" && !paper ? [t.sky0, t.sky1, t.sky2] : []),
  ].filter(hex);
  for (const k of ["ink2", "ink3", "accent_text", ...STATUS_INKS])
    if (hex(t[k]) && hex(t.ink)) t[k] = firm(t[k], t.ink, gr);
  if (hex(t.pp_bg) && hex(t.pp_ink))
    for (const k of ["pp_ink2", "pp_ink3"])
      if (hex(t[k]))
        t[k] = firm(
          t[k],
          t.pp_ink,
          [t.pp_bg, ...(b === "poster" && hex(t.block4) ? [t.block4] : [])].filter(
            (g) => contrast(t.pp_ink, g) > 5,
          ),
        );
  const L = { b, mode, t, key: b, isPaper: paper };
  L.pp = {};
  for (const k2 of Object.keys(t)) if (k2.startsWith("pp_")) L.pp[k2.slice(3)] = t[k2];
  L.paper = ["strip", "sky", "poster"].includes(L.b) ? L.pp : t; // what a card's words are set in
  L.mail = letters(L);
  const dk = L.mode === "dark";
  L.glass = dk
    ? `background: linear-gradient(140deg, rgba(255,255,255,0.09), transparent 34%, transparent 72%, rgba(255,255,255,0.04)), ${rgba(mix(L.pp.bg, "#04060c", 0.3), 0.82)}; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.10), inset 1.5px 1.5px 0 -1px rgba(255,255,255,0.4), 0 12px 32px -6px rgba(4,6,22,0.36)`
    : `background: linear-gradient(140deg, rgba(255,255,255,0.35), transparent 34%, transparent 72%, rgba(255,255,255,0.16)), ${rgba(mix(L.pp.bg, "#ffffff", 0.35), 0.84)}; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.45), inset 1.5px 1.5px 0 -1px rgba(255,255,255,0.9), 0 1px 2px rgba(28,48,96,0.08), 0 12px 32px -6px rgba(28,48,96,0.18)`;
  L.ground = {
    daybook: `background-color: ${t.bg}; background-image: radial-gradient(${t.border} 1px, transparent 1.200px); background-size: 22px 22px`,
    front: `background: ${t.bg}`,
    strip: `background: ${t.bg}`,
    plain: `background: ${t.bg}`,
    poster: `background: ${t.bg}`,
    sky: `background: radial-gradient(420px 300px at 88% -4%, ${rgba(t.sky2, 0.72)}, transparent 72%), radial-gradient(380px 420px at 4% 74%, ${rgba(t.accent, 0.13)}, transparent 72%), linear-gradient(180deg, ${t.sky0}, ${t.sky1} 55%, ${t.sky2})`,
    margin: `background-color: ${t.bg}; background-image: linear-gradient(to top, ${t.ruled} 1px, transparent 1px); background-size: 100% 26px`,
  }[L.b];
  L.h1 =
    {
      daybook: "font-size: 23px; font-weight: 700; letter-spacing: -0.01em",
      front: "font-size: 30px; font-weight: 500; letter-spacing: -0.03em",
      strip: "font-size: 21px; font-weight: 600",
      sky: "font-size: 23px; font-weight: 700; letter-spacing: -0.01em",
      plain: "font-size: 22px; font-weight: 500; letter-spacing: -0.015em",
      poster: "font-size: 26px; font-weight: 800; letter-spacing: -0.02em",
      margin: "font-size: 27px; font-weight: 700",
    }[L.b] + `; font-family: ${t.head}; line-height: 1.1; color: ${t.ink}`;
  L.h2 =
    {
      daybook: "font-size: 17px; font-weight: 600",
      front: "font-size: 19px; font-weight: 600",
      strip: "font-size: 17px; font-weight: 600",
      sky: "font-size: 18px; font-weight: 600",
      plain: "font-size: 17px; font-weight: 500",
      poster: "font-size: 18px; font-weight: 700",
      margin: "font-size: 18px; font-weight: 700",
    }[L.b] + `; font-family: ${t.head}; line-height: 1.25`;
  L.rBtn = {
    daybook: "12px",
    front: "0",
    strip: "2px",
    sky: "99px",
    plain: "0",
    poster: "6px",
    margin: "18px 225px 18px 255px/255px 18px 225px 18px",
  }[L.b];
  L.rCard = {
    daybook: "16px",
    front: "0",
    strip: "3px",
    sky: "24px",
    plain: "0",
    poster: "6px",
    margin: "14px 5px 12px 4px/5px 12px 4px 14px",
  }[L.b];
  const card = {
    daybook: `background: ${t.surface}; border-radius: 16px`,
    front: `border-top: 1px solid ${t.ink}`,
    strip: `background: ${L.pp.bg}; border-radius: 3px; box-shadow: 0 1px 0 rgba(0,0,0,0.25)`,
    sky: `${L.glass}; border-radius: 24px`,
    plain: `border-top: 1px solid ${t.border2}`,
    poster: `background: ${L.pp.bg}; border-radius: 6px`,
    margin: `background: ${t.bg}; border: 1.5px solid ${t.ink4}; border-radius: 14px 5px 12px 4px/5px 12px 4px 14px`,
  };
  L.card = card[L.b];
  const prim =
    L.b === "front" || L.b === "plain"
      ? [t.ink, t.bg]
      : L.b === "poster"
        ? [t.block1, t.block1_ink]
        : [t.accent, t.accent_ink];
  L.prim = `background: ${prim[0]}; color: ${prim[1]}; border-radius: ${L.rBtn}`;
  L.primC = prim;
  L.r14 = {
    daybook: "14px",
    front: "0",
    strip: "3px",
    sky: "20px",
    plain: "0",
    poster: "6px",
    margin: L.rCard,
  }[L.b];
  L.r99 = ["front", "plain", "strip"].includes(L.b)
    ? L.rBtn
    : L.b === "poster"
      ? "6px"
      : L.b === "margin"
        ? L.rBtn
        : "99px";
  // a filled block that lies on the ground (or on a sheet), with the words that belong on it
  const c = L.paper;
  L.fill = paper
    ? `background: ${t.surface}; color: ${t.ink}; border-radius: ${L.r14}`
    : {
        daybook: `background: ${t.surface}; color: ${t.ink}; border-radius: 14px`,
        front: `background: ${t.surface}; color: ${t.ink}`,
        strip: `background: ${c.bg}; color: ${c.ink}; border-radius: 3px; box-shadow: 0 1px 0 rgba(0,0,0,0.25)`,
        sky: `${L.glass}; color: ${c.ink}; border-radius: 20px`,
        plain: `background: ${t.surface}; color: ${t.ink}`,
        poster: `background: ${c.bg}; color: ${c.ink}; border-radius: 6px`,
        margin: `background: ${t.bg}; color: ${t.ink}; border: 1.5px solid ${t.ink4}; border-radius: ${L.rCard}`,
      }[L.b];
  L.fc = paper ? t : ["strip", "sky", "poster"].includes(L.b) ? c : t;
  L.inset = mix(
    L.fc.surface.startsWith("#") && !paper && L.b !== "daybook" ? L.fc.bg : L.fc.surface,
    L.fc.ink,
    0.08,
  );
  L.foot = {
    daybook: `background: ${t.panel}; border-radius: 24px 24px 0 0`,
    front: `background: ${t.bg}; border-top: 3px double ${t.ink}`,
    strip: `background: ${t.panel}; border-top: 1px solid ${t.border2}`,
    sky: `background: ${rgba(c.bg, 0.86)}; color: ${c.ink}; border-radius: 28px 28px 0 0; box-shadow: 0 -8px 30px -10px rgba(28,48,96,0.25)`,
    plain: `background: ${t.bg}; border-top: 1px solid ${t.border2}`,
    poster: `background: ${t.block4}; color: ${t.block4_ink}`,
    margin: `background: ${t.bg}; border-top: 1.5px solid ${t.ink4}`,
  }[L.b];
  L.ftc = L.b === "sky" ? c : t;
  L.mark = (x, p = 6) =>
    ["front", "plain"].includes(L.b)
      ? x
      : L.b === "margin"
        ? `<span style="box-shadow: 0 2.5px 0 ${t.hot}">${x}</span>`
        : `<span style="background: linear-gradient(transparent 8%, ${t.hot} 8%, ${t.hot} 94%, transparent 94%); color: ${t.hot_ink}; padding: 0 ${p}px; margin-left: -${p}px; border-radius: 4px">${x}</span>`;
  L.line = L.b === "sky" ? rgba(mode === "dark" ? "#ffffff" : "#1c3060", 0.16) : t.border;
  if (!paper) {
    const pt = { ...t };
    for (const k in L.pp) pt[k] = L.pp[k];
    L.P = make(b, lum(L.pp.bg) < 0.5 ? "dark" : "light", pt, true);
    for (const k in L.pp) L.P.t["pp_" + k] = L.pp[k];
  } else L.P = L;
  return L;
}
export const BR =
  "border: 0; background: none; padding: 0; margin: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; text-decoration: none; box-sizing: border-box";
// a press: data-go names a screen ("Read:3") or something to do ("!file:3"), and phone.js answers it
export const act = (L, to, style, inner, label = "", x = "") =>
  `<button type="button"${to ? ` data-go="${to}"` : ""}${label ? ` aria-label="${label}"` : ""}${x ? " " + x : ""} style="${BR}; ${style}">${inner}</button>`;
export const ib = (L, to, icon, label, o = {}) =>
  act(
    L,
    to,
    `width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; border-radius: ${L.b === "sky" ? "99px" : L.rBtn === "0" ? "0" : "12px"}; color: ${o.c ?? L.t.ink2}${o.s ? "; " + o.s : ""}`,
    ic(icon, o.z ?? 23),
    label,
    o.x ?? "",
  );
export const av = (L, ini, col, z = 42) => {
  const c = L.b === "poster" ? { bg: col, ink: L.t.ink } : {};
  const base = L.mode === "dark" ? mix(col, L.t.bg, 0.45) : mix(col, "#ffffff", 0.55);
  const bg = ["front", "plain"].includes(L.b) ? "transparent" : base;
  const sq = ["front", "strip", "plain", "poster"].includes(L.b);
  return sp(
    `flex: none; width: ${z}px; height: ${z}px; border-radius: ${L.b === "poster" ? "6px" : sq ? "0" : L.b === "margin" ? "52% 48% 55% 45%/50% 54% 46% 50%" : "99px"}; ${["front", "plain", "margin"].includes(L.b) ? `border: 1.5px solid ${L.t.ink4}; box-sizing: border-box; ` : ""}background: ${bg}; color: ${bg === "transparent" ? L.t.ink : inkOn(bg, L.mode === "dark" ? L.t.ink : "#1b2230", "#1b2230", "#ffffff")}; display: flex; align-items: center; justify-content: center; font-size: ${Math.round(z * 0.35)}px; font-weight: 600`,
    ini,
  );
};
export const dot = (c, z = 9) =>
  sp(`flex: none; width: ${z}px; height: ${z}px; border-radius: 99px; background: ${c}`);
export const btn = (L, to, label, o = {}) =>
  act(
    L,
    to,
    `min-height: ${o.h ?? 48}px; padding: 0 ${o.px ?? 20}px; display: flex; align-items: center; justify-content: center; gap: 9px; font-size: ${o.fs ?? 16}px; font-weight: 600; white-space: nowrap; ${o.k === "sec" ? `border: 1.5px solid ${L.t.ink4}; color: ${L.t.ink}; border-radius: ${L.rBtn === "0" ? "0" : L.rBtn}` : o.k === "quiet" ? `color: ${L.t.ink2}; border-radius: ${L.rBtn}` : o.k === "tint" ? `background: ${L.t.accent_soft}; color: ${L.t.accent_text}; border-radius: ${L.rBtn}` : L.prim}${o.s ? "; " + o.s : ""}`,
    (o.i ? ic(o.i, o.iz ?? 20, 2) : "") + label,
    o.label ?? "",
  );
export const chip = (L, label, sel, o = {}) => {
  const t = L.t;
  const st = {
    daybook: sel
      ? `background: ${t.ink}; color: ${t.bg}`
      : `background: ${t.surface}; color: ${t.ink}`,
    front: sel
      ? `color: ${t.ink}; font-weight: 600; box-shadow: inset 0 -2px 0 ${t.hot}`
      : `color: ${t.ink2}`,
    strip: sel
      ? `background: ${L.pp.bg}; color: ${L.pp.ink}; box-shadow: inset 5px 0 0 ${t.accent}`
      : `border: 1px solid ${t.ink4}; color: ${t.ink}`,
    sky: sel
      ? `background: ${L.pp.bg}; color: ${L.pp.ink}; box-shadow: 0 2px 8px -1px rgba(28,48,96,0.200)`
      : `background: ${rgba(L.pp.bg, 0.42)}; color: ${t.ink}`,
    plain: sel
      ? `color: ${t.ink}; font-weight: 600; box-shadow: inset 0 -2px 0 ${t.ink}`
      : `color: ${t.ink2}`,
    poster: sel
      ? `background: ${t.block1}; color: ${t.block1_ink}`
      : `background: ${t.block4}; color: ${t.block4_ink}`,
    margin: sel
      ? `color: ${t.ink}; font-weight: 700; box-shadow: inset 0 -3px 0 ${t.hot}`
      : `color: ${t.ink2}`,
  }[L.b];
  const flat = ["front", "plain", "margin"].includes(L.b);
  return act(
    L,
    o.to,
    `flex: none; min-height: ${o.h ?? 40}px; padding: 0 ${flat ? 6 : (o.px ?? 14)}px; display: flex; align-items: center; gap: 7px; font-size: 15px; font-weight: 500; white-space: nowrap; border-radius: ${flat ? "0" : L.b === "daybook" ? "99px" : L.rBtn}; ${st}`,
    (o.dot ? dot(o.dot) : "") +
      (o.i ? ic(o.i, 18, 2) : "") +
      label +
      (o.n != null ? sp(`font-weight: 600; opacity: 0.85`, o.n) : ""),
    "",
    `aria-pressed="${!!sel}"`,
  );
};
// the bar: three to five buttons the person chose, each {k,label,icon,to}; on a wide screen it stands at the left
export function nav(L, on, items, rail = false) {
  const t = L.t,
    b = L.b;
  const hotS = {
    daybook: `background: ${t.hot}; color: ${t.hot_ink}; border-radius: 99px`,
    front: `background: ${t.hot}; color: ${t.hot_ink}`,
    strip: `background: ${t.hot}; color: ${t.hot_ink}; border-radius: 3px`,
    sky: `background: ${t.hot}; color: ${t.hot_ink}; border-radius: 99px`,
    plain: `background: ${t.hot}; color: ${t.hot_ink}; border-radius: 99px`,
    poster: `background: ${t.block0}; color: ${t.block0_ink}; border-radius: 99px`,
    margin: `background: ${t.hot}; color: ${t.hot_ink}; border-radius: 52% 48% 55% 45%/50% 54% 46% 50%`,
  }[b];
  const five = items.length > 4;
  const tab = ({ k, label, icon, to }) => {
    const s = k === on;
    const size = rail ? "width: 100%; height: 60px" : "flex: 1 1 0; min-width: 0; height: 50px";
    if (k === "Speak" || k === "Add")
      return act(
        L,
        to,
        `${size}; display: flex; align-items: center; justify-content: center`,
        sp(
          `width: 46px; height: 46px; display: flex; align-items: center; justify-content: center; ${k === "Speak" ? hotS : `${L.prim}; border-radius: ${{ daybook: "15px", sky: "99px" }[b] ?? L.rBtn}`}`,
          ic(icon, 24, 2),
        ),
        k === "Speak" ? "Speak a note" : "Add something",
        `data-k="${k}"`,
      );
    const st = {
      daybook: s
        ? `background: ${t.bg}; color: ${t.ink}; font-weight: 600; border-radius: ${rail ? "0 16px 16px 0" : "0 0 14px 14px"}`
        : `color: ${t.ink2}`,
      front: s
        ? `color: ${t.ink}; font-style: italic; font-weight: 500; text-decoration: underline; text-decoration-color: ${t.hot}; text-decoration-thickness: 2px; text-underline-offset: 5px`
        : `color: ${t.ink2}`,
      strip: s
        ? `background: ${L.pp.bg}; color: ${L.pp.ink}; font-weight: 600; box-shadow: inset 0 4px 0 ${t.accent}`
        : `color: ${t.ink}`,
      sky: s
        ? `background: ${L.mode === "dark" ? mix(L.pp.bg, "#ffffff", 0.18) : L.pp.bg}; color: ${L.pp.ink}; font-weight: 600; border-radius: ${rail ? "22px" : "99px"}; box-shadow: 0 2px 8px -1px rgba(28,48,96,0.250)`
        : `color: ${L.pp.ink2}`,
      plain: s ? `color: ${t.ink}; font-weight: 600` : `color: ${t.ink3}`,
      poster: s
        ? `background: ${t.block1}; color: ${t.block1_ink}; font-weight: 600; border-radius: 6px`
        : `color: ${t.ink}`,
      margin: s ? `color: ${t.ink}; font-weight: 700` : `color: ${t.ink2}`,
    }[b];
    const wordy = b === "front" || b === "plain";
    const fs = wordy ? (five ? 15.5 : 17) : 12;
    const mark =
      b === "margin" && s
        ? `<svg width="78" height="50" viewBox="0 0 100 54" preserveAspectRatio="none" fill="none" stroke="${t.hot}" stroke-width="2.4" stroke-linecap="round" aria-hidden="true" style="position: absolute; left: 50%; top: 50%; margin: -25px 0 0 -39px"><path d="M60 5C30 1 6 11 5 27s24 24 50 22 42-14 39-28S70 4 42 7"/></svg>`
        : "";
    return `<button type="button" data-go="${to}" data-k="${k}"${s ? ' aria-current="page"' : ""} style="${BR}; position: relative; ${size}; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; font-size: ${fs}px; line-height: 1.25; white-space: nowrap; ${b === "front" ? `font-family: ${t.head}; ` : ""}${st}">${mark}${wordy ? "" : ic(icon, 22, s ? 2.1 : 1.8)}${label}</button>`;
  };
  const tabs = items.map(tab).join("");
  if (rail)
    return `<nav aria-label="Tabs" data-hold="BarPick" style="flex: none; width: 82px; order: -1; box-sizing: border-box; display: flex; flex-direction: column; justify-content: center; gap: 8px; padding: 8px ${b === "daybook" ? "8px 24px 0" : "8px 24px 8px"}; ${b === "sky" ? "" : `background: ${["daybook", "strip"].includes(b) ? t.panel : t.bg}; border-right: ${b === "front" ? `3px double ${t.ink}` : b === "daybook" ? "0" : `1px solid ${t.border2}`}`}">${tabs}</nav>`;
  const bar = {
    daybook: `background: ${t.panel}; padding: 0 10px 6px`,
    front: `background: ${t.bg}; border-top: 3px double ${t.ink}; padding: 2px 8px 6px`,
    strip: `background: ${t.panel}; border-top: 1px solid ${t.border2}; padding: 3px 6px 6px`,
    plain: `background: ${t.bg}; border-top: 1px solid ${t.border2}; padding: 2px 8px 6px`,
    poster: `background: ${t.bg}; padding: 4px 8px 6px; border-top: 1px solid ${t.border}`,
    margin: `background-color: ${t.bg}; border-top: 1.5px solid ${t.ink4}; padding: 3px 6px 6px`,
  }[b];
  if (b === "sky")
    return `<nav aria-label="Tabs" data-hold="BarPick" style="position: absolute; left: 12px; right: 12px; bottom: 8px; display: flex; gap: 2px; padding: 4px; border-radius: 99px; ${L.glass.replace(/0?\.62\)/, "0.92)")}">${tabs}</nav>`;
  return `<nav aria-label="Tabs" data-hold="BarPick" style="flex: none; display: flex; align-items: center; gap: 2px; ${bar}">${tabs}</nav>`;
}
export const scr = (s, i, x = "") =>
  d(
    `flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; overscroll-behavior: contain; ${s}`,
    i,
    `class="scr" ${x}`,
  );
// a tab's screen
export const page = (L, on, inner, items, extra = "") => {
  const rail = view.wide;
  return d(
    `position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; flex-direction: ${rail ? "row" : "column"}; ${L.b === "daybook" ? `background: ${L.t.panel}` : L.b === "sky" ? L.ground : `background: ${L.t.bg}`}; color: ${L.t.ink}; font-family: ${L.t.ui}; font-size: 15px; line-height: 1.35`,
    `<main style="position: relative; isolation: isolate; flex: 1; min-height: 0; min-width: 0; overflow: hidden; display: flex; flex-direction: column; padding-top: ${L.b === "margin" ? 0 : 4}px; box-sizing: border-box; ${L.b === "sky" ? "" : L.ground}${L.b === "daybook" ? `; border-radius: ${rail ? "24px 0 0 24px" : "0 0 22px 22px"}` : ""}">${inner}</main>${items ? nav(L, on, items, rail) : ""}${extra}`,
  );
};
// a screen of its own, no tabs
export const full = (L, inner, extra = "") =>
  d(
    `position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; flex-direction: column; box-sizing: border-box; padding: 4px ${view.wide ? "max(0px, calc(50% - 330px))" : "0"} 0; ${L.b === "margin" ? `background: ${L.t.bg}` : L.ground}; color: ${L.t.ink}; font-family: ${L.t.ui}; font-size: 15px; line-height: 1.35`,
    inner + extra,
  );
// a sheet: L is the paper look here
const popover = (L, title, inner, at) => {
  const w = 212,
    x =
      at === "top"
        ? null
        : view.wide
          ? 92
          : Math.max(10, Math.min(view.w - w - 10, at * view.w - w / 2));
  return `<button type="button" class="scrim" data-go="back" aria-label="Close" style="${BR}; position: absolute; inset: 0; background: rgba(16,18,30,0.28)"></button><section class="pop2" role="dialog" aria-label="${title}" style="position: absolute; ${at === "top" ? "right: 10px; top: 50px; transform-origin: 85% 0" : view.wide ? `left: ${x}px; top: calc(50% - 130px); transform-origin: 0 50%` : `left: ${x}px; bottom: ${L.key === "sky" ? 74 : 64}px; transform-origin: ${at * view.w - x}px 100%`}; width: ${w}px; padding: 6px 0; background: ${L.t.bg}; color: ${L.t.ink}; font-family: ${L.t.ui}; border-radius: ${L.rCard}; box-shadow: 0 0 0 1px ${L.t.border2}, 0 16px 40px -8px rgba(16,18,30,0.45)">${inner}</section>`;
};
// what drops down from the month's name: only the days
const dropdown = (L, title, inner) => {
  const y = L.key === "margin" ? 52 : 50,
    x = view.wide ? 92 : 8;
  return `<button type="button" class="scrim" data-go="back" aria-label="Close" style="${BR}; position: absolute; inset: 0; background: linear-gradient(transparent ${y - 6}px, rgba(16,18,30,0.34) ${y - 6}px)"></button><section class="drop" role="dialog" aria-label="${title}" style="position: absolute; left: ${x}px; ${view.wide ? "width: 380px" : `right: ${x}px`}; top: ${y}px; height: ${Math.min(396, view.h - y - 70)}px; box-sizing: border-box; display: flex; flex-direction: column; padding: 8px 8px 0; overflow: hidden; background: ${L.t.bg}; color: ${L.t.ink}; font-family: ${L.t.ui}; border-radius: ${L.rCard}; box-shadow: 0 0 0 1px ${L.t.border2}, 0 18px 40px -8px rgba(16,18,30,0.45)">${inner}</section>`;
};
// "above" keeps the bottom bar in sight and in use: the sheet comes up from behind it
export const sheet = (L, title, inner, o = {}) =>
  o.drop
    ? dropdown(L, title, inner)
    : o.pop != null
      ? popover(L, title, inner, o.pop)
      : `<button type="button" class="scrim" data-go="back" aria-label="Close" style="${BR}; position: absolute; inset: 0; background: ${o.clear ? "transparent" : "rgba(16,18,30,0.45)"}"></button>` +
        `<section class="sheet" role="dialog" aria-label="${title}" style="position: absolute; left: ${view.wide ? "calc(50% - 250px)" : "0"}; right: ${view.wide ? "calc(50% - 250px)" : "0"}; bottom: ${view.wide ? "24px" : o.above ? view.bar + "px" : "0"}; ${o.tall ? "height: 92%; " : ""}max-height: ${o.above && !view.wide ? `calc(92% - ${view.bar}px)` : "92%"}; box-sizing: border-box; display: flex; flex-direction: column; background: ${L.t.bg}; color: ${L.t.ink}; font-family: ${L.t.ui}; font-size: 16px; line-height: 1.4; border-radius: ${{ daybook: "28px 28px 0 0", sky: "32px 32px 0 0", margin: "18px 12px 0 0" }[L.b] ?? (L.rCard === "0" ? "0" : "10px 10px 0 0")}; ${L.b === "front" ? `border-top: 3px double ${L.t.ink}; ` : ""}box-shadow: 0 -12px 40px rgba(20,16,10,0.25); padding: 8px 0 ${o.above ? 14 : 16}px${view.wide ? `; border-radius: ${L.rCard}` : ""}">${d(`flex: none; align-self: center; width: 40px; height: 5px; border-radius: 9px; background: ${L.t.faint}`)}${d("flex: none; display: flex; align-items: center; justify-content: space-between; padding: 2px 10px 2px 20px", `<h1 style="margin: 0; ${L.h1}; font-size: 20px">${title}</h1>` + ib(L, "back", "x", "Close"))}${inner}</section>`;
export const sw = (L, on, label, key) =>
  `<input class="sw" type="checkbox" role="switch" data-tg="${key}" aria-label="${label}"${on ? " checked" : ""}>`;
// one of a few
export const seg = (L, items) => {
  const t = L.t,
    b = L.b;
  const bg = {
    daybook: `background: ${t.surface}; border-radius: 16px`,
    front: `border: 1px solid ${t.ink}`,
    strip: `background: ${rgba(t.ink, 0.1)}; border-radius: 4px`,
    sky: `background: ${L.isPaper ? t.surface : rgba(L.pp.bg, 0.42)}; border-radius: 99px`,
    plain: `border: 1px solid ${t.border2}`,
    poster: `background: ${rgba(t.ink, 0.08)}; border-radius: 8px`,
    margin: `border: 1.5px solid ${t.ink4}; border-radius: ${L.rBtn}`,
  }[b];
  const pad = ["front", "plain"].includes(b) ? 0 : 4;
  const on = {
    daybook: `background: ${L.mode === "dark" ? mix(t.bg, "#ffffff", 0.14) : t.bg}; color: ${t.ink}; box-shadow: 0 1px 4px rgba(40,30,20,0.25); border-radius: 12px`,
    front: `background: ${t.ink}; color: ${t.bg}`,
    strip: `background: ${L.pp.bg}; color: ${L.pp.ink}; border-radius: 3px; box-shadow: inset 0 4px 0 ${t.accent}`,
    sky: `background: ${L.mode === "dark" ? mix(L.pp.bg, "#ffffff", 0.18) : L.isPaper ? "#ffffff" : L.pp.bg}; color: ${L.pp.ink}; border-radius: 99px; box-shadow: 0 2px 8px -1px rgba(28,48,96,0.25)`,
    plain: `background: ${t.ink}; color: ${t.bg}`,
    poster: `background: ${t.block1}; color: ${t.block1_ink}; border-radius: 6px`,
    margin: `background: ${t.ink}; color: ${t.bg}; border-radius: ${L.rBtn}`,
  }[b];
  return d(
    `display: flex; gap: ${pad}px; padding: ${pad}px; ${bg}`,
    items
      .map(
        ([label, go, sel, dt]) =>
          `<button type="button" data-go="${go}" aria-pressed="${!!sel}" style="${BR}; flex: 1; min-width: 0; min-height: 42px; display: flex; align-items: center; justify-content: center; gap: 7px; font-size: 14px; font-weight: 600; ${sel ? on : `color: ${t.ink2}`}">${dt ? `<span style="flex: none; width: 11px; height: 11px; border-radius: 99px; background: ${dt}"></span>` : ""}${label}</button>`,
      )
      .join(""),
  );
};
export const css = (L) => {
  const t = L.t;
  return `.sw{appearance:none;flex:none;width:52px;height:30px;margin:0;border-radius:99px;background:${t.ink4};position:relative;cursor:pointer;transition:background .15s}
.sw::after{content:"";position:absolute;left:3px;top:3px;width:24px;height:24px;border-radius:99px;background:${t.bg};transition:left .15s}
.sw:checked{background:${t.accent}}.sw:checked::after{left:25px}
.ck{appearance:none;flex:none;width:24px;height:24px;margin:0;border:2px solid ${t.ink3};border-radius:${["front", "strip", "plain"].includes(L.b) ? 0 : 7}px;cursor:pointer;position:relative}
.ck:checked{background:${t.accent};border-color:${t.accent}}.ck:checked::after{content:"";position:absolute;left:6px;top:1px;width:5px;height:11px;border:solid ${t.accent_ink};border-width:0 2.5px 2.5px 0;transform:rotate(45deg)}
input::placeholder,textarea::placeholder{color:${t.ink3};opacity:1}`;
};
