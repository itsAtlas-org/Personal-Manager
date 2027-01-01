// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM on the phone's home screen (Home.kt): what it may show, in the look that PM has. It is written down only
// while it is there, as it lies outside PM's own store.

import { btn, d, full, p, scr, sw } from "./look.js";
import { DO, V, setRow, top } from "./parts.js";
import { phone, why } from "./engine.js";
import { TODAY, hm, moment } from "./days.js";
import { S, app, comingEvents } from "./store.js";

/** As many as somebody scrolls through there. */
const MOST = 60;
const AHEAD = 14;
const hex = (x, or) => (/^#[0-9a-f]{6}$/i.test(x ?? "") ? x : or);
const ink = (L) => ({
  bg: hex(L.t.bg, ""),
  ink: hex(L.t.ink, ""),
  ink2: hex(L.t.ink2, ""),
  accent: hex(L.t.accent_text, hex(L.t.accent, "")),
});

/** What is on the home screen from now on. With names kept to PM, only that there is something. */
function list() {
  const names = S.on["home-names"] !== 0;
  return comingEvents(AHEAD)
    .slice(0, MOST)
    .map((e) => ({
      id: e.id,
      from: moment(e.day, e.s).getTime(),
      to: moment(e.to, e.all ? 24 : e.e - 24 * (e.to - e.day)).getTime(),
      color: hex(e.c, "#8A8F9C"),
      title: names ? e.n : "Busy",
      text: (e.all ? "All day" : `${hm(e.s)} to ${hm(e.e)}`) + (names && e.w ? `, ${e.w}` : ""),
    }));
}
let told = "";
/** Tell the home screen, if PM is on it. `looks`: by day and by night. */
export function tellHome() {
  const on = S.phone.home;
  if (!S.ready || (!on?.today && !on?.quick)) return;
  const [light, dark] = app.looks().map(ink);
  const what = { light, dark, list: on.today ? list() : [] };
  const now = JSON.stringify([what, TODAY]);
  if (now === told) return;
  told = now;
  phone("home", what).catch((e) => console.warn(why(e)));
}

V.Home = (L, S) =>
  full(
    L,
    top(L, "Home screen") +
      scr(
        "padding: 0 16px 24px",
        setRow(
          L,
          "cal",
          "What is coming",
          S.phone.home?.today ? "It is on your home screen" : "Your events from now on",
          null,
          btn(L, "!pin:today", "Add", { k: "sec", h: 44, px: 16 }),
        ) +
          setRow(
            L,
            "bar",
            "Quick buttons",
            S.phone.home?.quick ? "They are on your home screen" : "Speak, note, task, mail",
            null,
            btn(L, "!pin:quick", "Add", { k: "sec", h: 44, px: 16 }),
          ) +
          (S.phone.home?.tile
            ? setRow(
                L,
                "mic",
                "Speak a note",
                "In the quick settings, from any app",
                null,
                btn(L, "!pin:tile", "Add", { k: "sec", h: 44, px: 16 }),
              )
            : "") +
          setRow(
            L,
            "people",
            "Show names of events",
            "Else the home screen only says “Busy”",
            null,
            sw(L, S.on["home-names"] !== 0, "Show names of events", "home-names"),
          ) +
          d(
            "margin-top: 12px",
            p(
              `font-size: 14px; color: ${L.t.ink3}`,
              "Whoever can use your phone can see its home screen, also while PM is locked. Hold PM’s icon for the same buttons.",
            ),
          ),
      ),
  );

Object.assign(DO, {
  async pin(what) {
    const { asked } = await phone("pin", { what });
    if (!asked)
      app.say("Your home screen takes it only from its own list of widgets", { icon: "x" });
  },
});
