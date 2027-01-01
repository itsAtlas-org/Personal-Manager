// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Health Connect: switched on here, and the last weeks of it at a glance. The engine reads it into PM's own
// store (src-tauri/src/phone/health.rs); this page only sees what PM keeps.
import { btn, d, esc, full, p, scr, sp } from "./look.js";
import { DO, M, V, h2, setRow, top } from "./parts.js";
import { DAYN, TODAY, fromIso, hm, isoDay, mondayOf, short, span, wd } from "./days.js";
import { S, app, remember } from "./store.js";
import { call, phone, why } from "./engine.js";

/** What PM may read, without the permission for older days. Null on a phone without Health Connect, and
 * undefined until Android has answered. */
const may = () => S.phone.health && S.phone.health.filter((k) => k !== "history");
const connected = () => !!(S.on.health && may()?.length);

const num = (x, digits = 0) =>
  x.toLocaleString("en-GB", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const seconds = (x) => span(x / 3600);
const named = (iso) => {
  const n = fromIso(iso);
  return n === TODAY ? "Today" : n === TODAY - 1 ? "Yesterday" : n > TODAY - 7 ? wd(n) : short(n);
};

export const healthWords = () =>
  may() === null
    ? "Needs Android 14 or later"
    : connected()
      ? "From Health Connect"
      : "Steps, sleep and workouts from Health Connect";

// --- reading -----------------------------------------------------------------------------------------

let read = 0;
let reading = false;
/** What PM was allowed when it last read. */
let allowed = "";
async function show() {
  S.health = await call("phone_health", { from: isoDay(TODAY - 30), to: isoDay(TODAY + 1) });
  if (S.scr === "Health") app.draw();
}
/** Look for what is new, not more than every ten minutes unless somebody is waiting for it. */
export async function readHealth(now = false) {
  if (!connected() || reading || (!now && Date.now() - read < 600000)) return;
  reading = true;
  const may = `${S.phone.health}`;
  if (S.scr === "Health") app.draw();
  try {
    await call("phone_health_read");
    read = Date.now();
    allowed = may;
    await show();
  } catch (e) {
    if (now) app.say(why(e), { icon: "x" });
    else console.warn(why(e));
  } finally {
    reading = false;
    if (S.scr === "Health") app.draw();
  }
}
/** Android has said what PM may read: something else than last time is looked at again at once. */
export function heardOfHealth() {
  if (read && `${S.phone.health}` !== allowed) read = 0;
  readHealth();
}
export function openHealth() {
  if (!S.on.health) return;
  show().catch((e) => app.say(why(e), { icon: "x" }));
}

Object.assign(DO, {
  async healthon() {
    const got = await phone("healthask");
    S.phone.health = got.health ?? null;
    if (!may()?.length) return app.press("HealthNone");
    S.on.health = 1;
    remember();
    app.draw();
    await readHealth(true);
  },
  healthset() {
    S.sheet = null;
    phone("settings", { health: true }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  async healthoff() {
    S.sheet = null;
    S.on.health = 0;
    S.health = null;
    read = 0;
    remember();
    await call("phone_health_forget");
    app.say("Taken out of PM. Health Connect keeps its own", { icon: "trash" });
  },
  healthnow: () => readHealth(true),
});

// --- the screen ------------------------------------------------------------------------------------------

const card = (L, inner) =>
  d(
    `${L.fill}; padding: 13px 15px; margin-bottom: 10px; ${L.b === "daybook" ? "border-radius: 18px" : ""}`,
    inner,
  );
const big = (a, b = "") =>
  d(
    "display: flex; align-items: baseline; gap: 7px; font-variant-numeric: tabular-nums",
    sp("font-size: 30px; font-weight: 700; line-height: 1.15", a) + sp("font-size: 15px", b),
  );

const SPORT = {
  hiit: "Interval training",
  other: "Workout",
  indoor_biking: "Indoor cycling",
  biking: "Cycling",
  treadmill: "Treadmill",
};
const sport = (w) => {
  const plain = SPORT[w.activity] ?? w.activity.replaceAll("_", " ");
  return esc(w.title ?? plain[0].toUpperCase() + plain.slice(1));
};

/** The steps of two weeks, a bar for each day. */
function bars(L, days) {
  const two = Array.from({ length: 14 }, (_, i) => TODAY - 13 + i);
  const of = (n) => days.get(n)?.steps ?? 0;
  const most = Math.max(...two.map(of), 1);
  return `<div role="img" aria-label="Steps of the last 14 days, at most ${num(most)} a day" style="display: flex; align-items: flex-end; gap: 4px; height: 74px; margin-top: 12px">${two
    .map((n) =>
      d(
        "flex: 1; min-width: 0; text-align: center",
        d(
          `height: ${Math.max(2, Math.round((of(n) / most) * 54))}px; border-radius: 4px 4px 0 0; background: ${n === TODAY ? L.fc.accent : "currentColor"}; opacity: ${n === TODAY ? 1 : 0.3}`,
        ) + d(`font-size: 11px; line-height: 16px; color: ${L.fc.ink3}`, DAYN[n - mondayOf(n)][0]),
      ),
    )
    .join("")}</div>`;
}

function filled(L) {
  const { held, days: list, sessions } = S.health;
  const c = L.fc;
  const small = (s) => p(`font-size: 13px; color: ${c.ink3}`, s);
  const days = new Map(list.map((x) => [fromIso(x.day), x.figures]));
  const last = (k) => list.findLast((x) => x.figures[k] !== undefined);
  const now = days.get(TODAY) ?? {};
  const night = sessions.find((s) => s.kind === "sleep" && !s.nap);
  const walks = sessions.filter((s) => s.kind === "workout").slice(0, 12);
  const weight = last("weight");
  const pulse = last("resting_heart_rate");
  if (!list.length && !sessions.length)
    return card(
      L,
      p(
        "font-size: 15px",
        "Health Connect has nothing for PM yet. In the app of your watch, or in Google Fit, choose to share with Health Connect.",
      ),
    );
  return (
    (last("steps")
      ? card(
          L,
          small("Steps today") +
            big(num(now.steps ?? 0), now.distance ? `${num(now.distance / 1000, 1)} km` : "") +
            bars(L, days),
        )
      : "") +
    (night
      ? card(
          L,
          small(fromIso(night.day) === TODAY ? "Sleep last night" : `Sleep, ${named(night.day)}`) +
            big(seconds(night.asleep ? night.asleep * 60 : night.end - night.start)) +
            small(
              [
                `${hm(clock(night, night.start))} to ${hm(clock(night, night.end))}`,
                night.deep && `${span(night.deep / 60)} deep`,
                night.rem && `${span(night.rem / 60)} dreaming`,
              ]
                .filter(Boolean)
                .join(", "),
            ),
        )
      : "") +
    (weight || pulse
      ? d(
          "display: flex; gap: 10px",
          [
            pulse && [
              "Resting pulse",
              num(pulse.figures.resting_heart_rate),
              "a minute",
              pulse.day,
            ],
            weight && ["Weight", num(weight.figures.weight, 1), "kg", weight.day],
          ]
            .filter(Boolean)
            .map(([name, x, unit, day]) =>
              d("flex: 1; min-width: 0", card(L, small(name) + big(x, unit) + small(named(day)))),
            )
            .join(""),
        )
      : "") +
    (walks.length
      ? h2(L, "Workouts", "margin: 12px 0 2px") +
        walks
          .map((w) =>
            setRow(
              L,
              "pulse",
              sport(w),
              [
                named(w.day),
                seconds(w.moving ?? w.end - w.start),
                w.distance && `${num(w.distance / 1000, 1)} km`,
              ]
                .filter(Boolean)
                .join(", "),
            ),
          )
          .join("")
      : "") +
    p(
      `margin-top: 14px; font-size: 13px; color: ${L.t.ink3}`,
      held
        ? `PM has ${num(held.days)} days, ${num(held.sleeps)} nights and ${num(held.workouts)} workouts from Health Connect.`
        : "",
    )
  );
}
/** The hour on the person's clock back then. */
const clock = (s, at) => (at + s.offset * 60) / 3600;

V.Health = (L, S) => {
  const t = L.t;
  const words = (s) => p("margin: 0 0 12px", s);
  const inner =
    may() === null
      ? words(
          "This phone has no Health Connect of Android’s own. That is there from Android 14 on.",
        )
      : !connected()
        ? words(
            "PM can read your steps, sleep, workouts, weight and resting pulse from Health Connect, where a watch and apps like Google Fit put them.",
          ) +
          words(
            "It only reads. What it read is kept in PM’s encrypted store on this phone, and PM’s assistant and other AI don’t see it.",
          ) +
          d(
            "margin-top: 4px; display: flex; flex-direction: column; gap: 8px",
            btn(L, "!healthon", "Choose what PM may read", { h: 52 }) +
              (S.on.health
                ? btn(L, "HealthOff", "Stop, and take it out of PM", { k: "quiet", h: 46 })
                : ""),
          )
        : (S.health ? filled(L) : words("Reading Health Connect")) +
          d(
            "margin-top: 12px; display: flex; flex-direction: column; gap: 8px",
            btn(L, "!healthnow", reading ? "Looking for new data" : "Look for new data now", {
              k: "quiet",
              h: 46,
            }) +
              btn(L, "!healthset", "Change what PM may read", { k: "quiet", h: 46 }) +
              btn(L, "HealthOff", "Stop, and take it out of PM", { k: "quiet", h: 46 }),
          );
  return full(L, top(L, "Health") + scr(`padding: 6px 16px 24px; color: ${t.ink}`, inner));
};
M.HealthOff = (L) => [
  "Take health data out of PM?",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
    p(
      "",
      "PM forgets what it read from Health Connect. Health Connect and your other apps keep theirs.",
    ) +
      btn(L, "!healthoff", "Take it out", { h: 50 }) +
      btn(L, "back", "Keep it", { k: "quiet", h: 44 }),
  ),
];
M.HealthNone = (L) => [
  "PM may read nothing yet",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
    p(
      "",
      "Nothing was allowed. After two times no, Android doesn’t ask again, but you can allow it in Health Connect.",
    ) +
      btn(L, "!healthset", "Open Health Connect", { h: 50 }) +
      btn(L, "back", "Not now", { k: "quiet", h: 44 }),
  ),
];
