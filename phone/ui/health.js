// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Health tab: one day, each of its figures beside what is usual for the person, and a figure along its days.
// It says inside, above or below, never which is better. Health Connect is switched on here; the engine reads it
// into PM's own store (src-tauri/src/phone/health.rs), and this page only sees what PM keeps.
import { act, btn, d, esc, full, ib, ic, p, scr, seg, sp } from "./look.js";
import { DO, FADE, M, V, h1, h2, head, setRow, tabbed, tools, top } from "./parts.js";
import { DAYN, TODAY, fromIso, hm, isoDay, long, mondayOf, short, wd } from "./days.js";
import {
  BODY,
  FIGURES,
  MOVEMENT,
  SPANS,
  STAGES,
  bedIn,
  changesOf,
  clock,
  counted,
  dayToShow,
  mean,
  napsOn,
  nightsOf,
  placesOf,
  rowsOf,
  seriesOf,
  time,
  usualBed,
  usualStage,
  valueIn,
  workoutsIn,
} from "./figures.js";
import { usualOn } from "../../mods/atlas.health/src/health/usual.ts";
import { bar, chart, colour, hours, mark, night, ring, small, wash } from "./charts.js";
import { S, app, remember } from "./store.js";
import { call, phone, why } from "./engine.js";

/** What PM may read, without the permission for older days. Null on a phone without Health Connect, and
 * undefined until Android has answered. */
const may = () => S.phone.health && S.phone.health.filter((k) => k !== "history");
const connected = () => !!(S.on.health && may()?.length);

const num = (x, digits = 0) => x.toLocaleString("en-GB", { maximumFractionDigits: digits });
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
  // A year for the longest chart, and the days that the usual and the changes of its first ones need.
  const from = Math.min(TODAY, shown() ?? TODAY) - 500;
  const got = await call("phone_health", { from: isoDay(from), to: isoDay(TODAY + 1) });
  S.health = { ...got, from };
  redraw();
}
const redraw = () => ["Health", "HealthOf"].includes(S.scr) && app.draw();
/** Look for what is new, not more than every ten minutes unless somebody is waiting for it. */
export async function readHealth(now = false) {
  if (!connected() || reading || (!now && Date.now() - read < 600000)) return;
  reading = true;
  const had = `${S.phone.health}`;
  redraw();
  try {
    await call("phone_health_read");
    read = Date.now();
    allowed = had;
    await show();
  } catch (e) {
    if (now) app.say(why(e), { icon: "x" });
    else console.warn(why(e));
  } finally {
    reading = false;
    redraw();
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
    const had = may()?.length;
    const got = await phone("healthask");
    S.phone.health = got.health ?? null;
    // Android doesn't ask again after two times no.
    if (S.on.health && had && may()?.length === had) return DO.healthset();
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
  healthnow() {
    S.sheet = null;
    return readHealth(true);
  },
  /** A day further back or on, and 0 for the newest. */
  hday(by) {
    S.hday = +by ? Math.min(TODAY, shown() + +by) : null;
    if (S.health && shown() < S.health.from + 480) openHealth();
    app.draw();
  },
  hspan(k) {
    S.hspan = k;
    S.hpick = null;
    app.draw();
  },
  /** Another figure in this one's place, so that the way back leads to the day. */
  hswap(k) {
    S.arg = k;
    S.hpick = null;
    app.draw();
  },
  hpick(i) {
    S.hpick = S.hpick === +i ? null : +i;
    app.draw();
  },
});

// --- one day ---------------------------------------------------------------------------------------------

/** The day that is looked at: the one chosen, else the newest there is something of. */
function shown() {
  if (S.hday != null) return S.hday;
  const all = S.health ? [...S.health.days, ...S.health.sessions].map((x) => x.day) : [];
  return fromIso(dayToShow(all, isoDay(TODAY)));
}
const card = (L, inner, to = "", label = "") => {
  const style = `${L.fill}; display: block; width: 100%; box-sizing: border-box; padding: 14px 15px; margin-bottom: 10px; ${L.b === "daybook" ? "border-radius: 18px" : ""}`;
  return to ? act(L, to, style, inner, label) : d(style, inner);
};
const quiet = (L, s, x = "") =>
  p(`font-size: 13px; line-height: 1.4; color: ${L.fc.ink3}${x ? "; " + x : ""}`, s);
const title = (L, area, icon, s, more = true) =>
  d(
    "display: flex; align-items: center; gap: 9px; margin-bottom: 8px",
    sp(
      `flex: none; width: 30px; height: 30px; border-radius: 99px; display: flex; align-items: center; justify-content: center; background: ${wash(L, area)}; color: ${colour(L, area)}`,
      ic(icon, 18, 2),
    ) +
      `<h2 style="margin: 0; flex: 1; min-width: 0; ${L.h2}; color: ${L.fc.ink}">${s}</h2>` +
      (more ? sp(`color: ${L.fc.ink3}`, ic("right", 18, 2)) : ""),
  );
const PLACE = {
  above: "Above your usual range",
  below: "Below your usual range",
  inside: "In your usual range",
};
const figures = "font-variant-numeric: tabular-nums";

/** The day in one line: what lies outside the usual, and that the rest doesn't. */
function glance(L, rows) {
  const known = rows.filter((x) => x.place && !x.measured);
  const out = known.filter((x) => x.place !== "inside");
  const say = (s) => p(`margin: 2px 2px 12px; font-size: 14px; color: ${L.t.ink2}`, s);
  if (!rows.length) return say("PM knows nothing of this day.");
  if (!known.length) return say("PM says what is usual for you once it knows 7 days of a figure.");
  if (!out.length) return say("Everything PM knows of this day is in your usual range.");
  return d(
    "margin: 2px 0 12px",
    p(`margin: 0 2px 7px; font-size: 14px; color: ${L.t.ink2}`, "Outside your usual range") +
      d(
        "display: flex; flex-wrap: wrap; gap: 7px",
        out
          .map(({ key, value, place }) =>
            act(
              L,
              `HealthOf:${key}`,
              `${L.fill}; min-height: 36px; padding: 0 12px; display: flex; align-items: center; gap: 7px; font-size: 14px; border-radius: ${L.r99}`,
              mark(L, FIGURES[key].area, place) +
                sp("", FIGURES[key].name) +
                sp(`font-weight: 700; ${figures}`, FIGURES[key].text(value)),
              `${FIGURES[key].name}, ${FIGURES[key].text(value)}. ${PLACE[place]}`,
            ),
          )
          .join(""),
      ) +
      (known.length > out.length
        ? p(
            `margin: 8px 2px 0; font-size: 13px; color: ${L.t.ink3}`,
            `In your usual range: ${known.length - out.length} of ${known.length}`,
          )
        : ""),
  );
}

const STAGE = { deep: "Deep", light: "Light", rem: "REM", awake: "Awake" };
function nightCard(L, nights, day, row) {
  if (!nights.size) return "";
  const has = nights.get(day);
  const naps = napsOn(S.health, day);
  const nap = naps ? quiet(L, `Naps: ${time(naps)}`, "margin-top: 10px") : "";
  if (!has)
    return card(
      L,
      title(L, "sleep", "moon", "The night", false) +
        p(
          "font-size: 15px",
          "PM knows nothing of this night. A watch hands its figures on late sometimes.",
        ) +
        nap,
    );
  const usual = usualBed(nights, day);
  const stages = [
    ...(has.stages ? STAGES.map((k) => [k, has.stages[k], usualStage(nights, k, day)]) : []),
    ...(has.awake === null ? [] : [["awake", has.awake, null]]),
  ];
  const most = Math.max(...stages.flatMap(([, m, u]) => [m, u ?? 0]), 1);
  return card(
    L,
    title(L, "sleep", "moon", "The night") +
      p(`font-size: 34px; font-weight: 700; line-height: 1.1; ${figures}`, time(has.asleep)) +
      p(
        `margin-top: 4px; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 7px; font-size: 14px; color: ${L.fc.ink2}`,
        "Asleep" +
          (row?.place
            ? sp(
                "display: inline-flex; align-items: center; gap: 6px; margin-left: 4px",
                mark(L, "sleep", row.place) + PLACE[row.place],
              )
            : ""),
      ) +
      (row?.usual ? quiet(L, `Usually ${time(row.usual.from)} to ${time(row.usual.to)}`) : "") +
      d(
        `margin: 14px 0 6px; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 12px; ${figures}`,
        sp("font-weight: 700", `${clock(has.from)} to ${clock(has.to)}`) +
          (usual
            ? sp(
                `font-size: 13px; color: ${L.fc.ink3}; display: inline-flex; align-items: center; gap: 6px`,
                sp(
                  `width: 15px; height: 10px; border-radius: 3px; background: ${wash(L, "sleep", 0.24)}`,
                ) + `usually ${clock(usual.from)} to ${clock(usual.to)}`,
              )
            : ""),
      ) +
      night(L, has, usual, clock) +
      d(
        `margin-top: 12px; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 9px 12px; ${figures}`,
        stages
          .map(
            ([k, m, u]) =>
              sp(`font-size: 14px; color: ${L.fc.ink2}`, STAGE[k]) +
              bar(
                L,
                k === "awake" ? L.fc.ink3 : colour(L, k),
                "transparent",
                m / most,
                u && u / most,
              ) +
              sp("font-size: 14px; font-weight: 700; text-align: right", time(m)),
          )
          .join(""),
      ) +
      (stages.some(([, , u]) => u !== null)
        ? quiet(L, "The line across a bar is your average.", "margin-top: 8px")
        : "") +
      nap,
    "HealthOf:sleep",
  );
}

/** What was done: of a day that goes on beside a whole one, and never compared with it. */
function dayCard(L, rows, day) {
  const did = rows.filter((x) => counted(x.key));
  const now = day === isoDay(TODAY);
  // What is still counted isn't in the series, so today's comes from the day itself.
  const today = S.health.days.find((x) => x.day === day)?.figures ?? {};
  const all = MOVEMENT.flatMap((key) => {
    if (today[key] === undefined) return [];
    const usual = usualOn(seriesOf(S.health, key, isoDay(TODAY)), day);
    return [{ key, value: today[key], usual, place: did.find((x) => x.key === key)?.place }];
  });
  const sports = workoutsIn(S.health, day, isoDay(fromIso(day) + 1));
  if (!all.length && !sports.length) return "";
  const steps = all.find((x) => x.key === "steps");
  const rest = all.filter((x) => x !== steps);
  const c = colour(L, "movement");
  const one = ({ key, value, usual }) =>
    act(
      L,
      `HealthOf:${key}`,
      "display: block; width: 100%; padding: 5px 0",
      d(
        "display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 14px; margin-bottom: 5px",
        sp(`color: ${L.fc.ink2}`, FIGURES[key].name) +
          sp(`font-weight: 700; ${figures}`, FIGURES[key].text(value)),
      ) +
        (usual
          ? bar(L, c, wash(L, "movement", 0.22), value / usual.average) +
            quiet(
              L,
              `usually ${FIGURES[key].text(usual.average)}`,
              "margin-top: 3px; font-size: 12px",
            )
          : ""),
    );
  return card(
    L,
    title(L, "movement", "steps", now ? "The day so far" : "The day", false) +
      d(
        "display: flex; flex-wrap: wrap; align-items: center; gap: 12px 18px",
        (steps
          ? act(
              L,
              "HealthOf:steps",
              "flex: none; text-align: center; width: 132px; display: flex; flex-direction: column; align-items: center",
              ring(
                L,
                "movement",
                steps.usual ? steps.value / steps.usual.average : 0,
                sp(
                  `font-size: 23px; font-weight: 700; line-height: 1.15; ${figures}`,
                  num(steps.value),
                ) + sp(`font-size: 13px; color: ${L.fc.ink2}`, "Steps"),
              ) +
                (steps.usual
                  ? quiet(
                      L,
                      `usually ${num(steps.usual.average)} in a whole day`,
                      "margin-top: 6px; font-size: 12px; text-align: center",
                    )
                  : ""),
            )
          : "") + (rest.length ? d("flex: 1; min-width: 140px", rest.map(one).join("")) : ""),
      ) +
      sports
        .map((w) =>
          d(
            `display: flex; align-items: center; gap: 10px; margin-top: 10px; padding-top: 10px; border-top: 1px solid ${L.line}; font-size: 15px`,
            sp(`color: ${c}`, ic("pulse", 20, 2)) +
              sp("min-width: 0; overflow-wrap: anywhere", `${sport(w)}, ${lasted(w)}`),
          ),
        )
        .join(""),
  );
}

function bodyCards(L, rows, day, nights) {
  const all = rows.filter((x) => BODY.includes(x.key));
  if (!all.length) return "";
  const places = placesOf("days", fromIso(day));
  return (
    h2(L, "Body", "margin: 14px 2px 8px") +
    d(
      "display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin-bottom: 10px",
      all
        .map(({ key, value, measured, usual, place }) =>
          act(
            L,
            `HealthOf:${key}`,
            `${L.fill}; min-width: 0; padding: 11px 12px; display: block`,
            quiet(L, FIGURES[key].name) +
              p(
                `font-size: 20px; font-weight: 700; line-height: 1.25; ${figures}`,
                FIGURES[key].text(value),
              ) +
              small(
                L,
                "body",
                places.map((x) => valueIn(S.health, key, x, isoDay(TODAY), nights)),
                usual,
              ) +
              p(
                `display: flex; align-items: center; gap: 6px; font-size: 12px; line-height: 1.35; color: ${L.fc.ink2}`,
                (place ? mark(L, "body", place) : "") +
                  (measured
                    ? `Measured ${short(fromIso(measured))}`
                    : place
                      ? PLACE[place]
                          .replace(" your usual range", " usual")
                          .replace("In usual", "As usual")
                      : "No usual range yet"),
              ),
          ),
        )
        .join(""),
    )
  );
}

function changedCard(L, day, nights) {
  const today = isoDay(TODAY);
  const last = day === today ? isoDay(TODAY - 1) : day;
  const all = changesOf(S.health, last, today, nights);
  if (!all) return "";
  return card(
    L,
    title(L, "body", "trend", "What changed", false) +
      quiet(L, "The last 4 weeks beside the 12 weeks before.") +
      (all.length
        ? all
            .map(({ key, lately, earlier }) => {
              const { name, text, area } = FIGURES[key];
              return act(
                L,
                `HealthOf:${key}`,
                "display: flex; width: 100%; align-items: baseline; gap: 10px; padding: 8px 0 2px",
                mark(L, area, lately > earlier ? "above" : "below") +
                  d(
                    "flex: 1; min-width: 0; line-height: 1.35",
                    d("font-weight: 600", `${name} went ${lately > earlier ? "up" : "down"}`) +
                      d(
                        `font-size: 14px; color: ${L.fc.ink2}; ${figures}`,
                        `${text(lately)} on average, ${text(earlier)} before`,
                      ),
                  ),
              );
            })
            .join("")
        : p(
            "margin-top: 6px; font-size: 15px",
            "Nothing differs by more than your days do anyway.",
          )),
  );
}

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
const lasted = (w) =>
  [
    time((w.moving ?? w.end - w.start) / 60),
    w.distance && FIGURES.distance.text(w.distance),
    w.energy && FIGURES.energy.text(w.energy),
  ]
    .filter(Boolean)
    .join(", ");
/** The hour on the person's clock back then. */
const hourThen = (w) => hm(((((w.start + w.offset * 60) % 86400) + 86400) % 86400) / 3600);
function workouts(L, day) {
  const n = fromIso(day);
  const all = workoutsIn(S.health, isoDay(n - 6), isoDay(n + 1));
  if (!all.length) return "";
  return (
    h2(L, `Workouts of ${n === TODAY ? "the last" : "these"} 7 days`, "margin: 14px 2px 2px") +
    all
      .map((w) => setRow(L, "pulse", sport(w), `${named(w.day)}, ${hourThen(w)}<br>${lasted(w)}`))
      .join("")
  );
}

/** What PM could read since an update, and hasn't been let. Android 14 knows no skin temperature. */
const MORE = {
  energy: "energy",
  variability: "heart rate variability",
  breathing: "breathing rate",
  oxygen: "blood oxygen",
  fat: "body fat",
  vo2: "VO2 max",
};
const unread = () =>
  Object.entries(MORE).flatMap(([k, name]) => (S.phone.health.includes(k) ? [] : [name]));

function oneDay(L) {
  const { held, days, sessions } = S.health;
  if (!days.length && !sessions.length)
    return card(
      L,
      p(
        "font-size: 15px",
        "Health Connect has nothing for PM yet. In the app of your watch, or in Google Fit, choose to share with Health Connect.",
      ),
    );
  const nights = nightsOf(S.health);
  const day = isoDay(shown());
  const rows = rowsOf(S.health, day, isoDay(TODAY), nights);
  const more = unread();
  return (
    glance(L, rows) +
    nightCard(
      L,
      nights,
      day,
      rows.find((x) => x.key === "sleep"),
    ) +
    dayCard(L, rows, day) +
    bodyCards(L, rows, day, nights) +
    changedCard(L, day, nights) +
    workouts(L, day) +
    (more.length
      ? d(
          "margin-top: 12px",
          setRow(
            L,
            "heart",
            "Let PM read more",
            `From Health Connect: ${more.join(", ")}`,
            "!healthon",
          ),
        )
      : "") +
    p(
      `margin: 14px 2px 0; font-size: 13px; color: ${L.t.ink3}`,
      `${held ? `From Health Connect: ${num(held.days)} days, ${num(held.sleeps)} nights and ${num(held.workouts)} workouts. ` : ""}These are the figures of your watch and apps, and no medical advice.`,
    )
  );
}

/** Before it is switched on: what PM would read, and what becomes of it. */
function before(L) {
  const words = (s) => p("margin: 0 0 12px", s);
  if (may() === null)
    return words(
      "This phone has no Health Connect of Android’s own. That is there from Android 14 on.",
    );
  return (
    words(
      "PM can read your steps, sleep, workouts, weight, heart figures and more from Health Connect, where a watch and apps like Google Fit put them.",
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
  );
}

V.Health = (L, S) => {
  const on = connected();
  const some = on && (S.health?.days.length || S.health?.sessions.length);
  const n = shown();
  const turn = (by, icon, label, off) =>
    ib(L, `!hday:${by}`, icon, label, {
      z: 22,
      s: off ? "opacity: 0.3; pointer-events: none" : "",
      x: off ? "disabled" : "",
    });
  return tabbed(
    L,
    S,
    "Health",
    head(L, h1(L, "Health"), tools(L, S, on ? ["HealthMore", "more", "More about Health"] : null)) +
      (some
        ? d(
            "flex: none; display: flex; align-items: center; padding: 0 6px",
            turn(-1, "left", "The day before") +
              act(
                L,
                "!hday:0",
                "flex: 1; min-width: 0; min-height: 44px; text-align: center; font-weight: 600; font-size: 16px",
                n > TODAY - 2
                  ? `${named(isoDay(n))}, ${short(n)}`
                  : `${DAYN[n - mondayOf(n)]}, ${short(n)}`,
                `${long(n)}. To the newest day`,
              ) +
              turn(1, "right", "The day after", n >= TODAY),
          )
        : "") +
      scr(
        `padding: 6px ${L.b === "margin" ? 14 : 12}px 100px; color: ${L.t.ink}${FADE(L)}`,
        on
          ? S.health
            ? oneDay(L)
            : p("margin: 0 2px", "Reading Health Connect")
          : d("padding: 0 4px", before(L)),
        on ? "data-pull" : "",
      ),
  );
};

// --- one figure along its days ------------------------------------------------------------------------------

const AVERAGE = { sleep: "Average of a night" };

/** What stands over a chart: what is pressed, or the averages that its dotted lines show. */
const said = (L, all) =>
  d(
    "display: flex; flex-wrap: wrap; gap: 4px 22px",
    all
      .map(([name, value]) =>
        d(
          "min-width: 0",
          quiet(L, name) +
            p(`font-size: 20px; font-weight: 700; line-height: 1.25; ${figures}`, value),
        ),
      )
      .join(""),
  );

function alongDays(L, key, nights, places, picked) {
  const { text, area, per = 1 } = FIGURES[key];
  const today = isoDay(TODAY);
  const has = places.map((x) => ({
    ...x,
    value: valueIn(S.health, key, x, today, nights),
  }));
  if (!has.some((x) => x.value !== null))
    return card(L, p("font-size: 15px", "PM knows nothing of these days."));
  // Of the days, not of the weeks: a week of which one day is known would count as much as a whole one.
  const [from, to] = [isoDay(places[0].from), isoDay(places.at(-1).to)];
  const days = seriesOf(S.health, key, today, nights).filter((x) => x.day >= from && x.day < to);
  const average = days.length > 1 ? mean(days.map((x) => x.value)) : null;
  const usual =
    (S.hspan ?? "days") === "days"
      ? usualOn(seriesOf(S.health, key, today, nights), isoDay(shown()))
      : null;
  const one = picked === null ? null : has[picked];
  const own = one && one.to - one.from === 1;
  const plain = (v) =>
    key === "sleep" || key === "active_minutes"
      ? v % 60
        ? time(v)
        : `${v / 60} h`
      : num(v / per, 1);
  const line = area === "body";
  return card(
    L,
    said(
      L,
      one
        ? [
            [
              own ? one.name : `${one.name}, on average`,
              one.value === null ? "Nothing known" : text(one.value),
            ],
          ]
        : average === null
          ? [
              [
                has.findLast((x) => x.value !== null).name,
                text(has.findLast((x) => x.value !== null).value),
              ],
            ]
          : [[AVERAGE[key] ?? "Average of a day", text(average)]],
    ) +
      chart(L, {
        kind: line ? "line" : "bars",
        area,
        places: has.map((x) => ({ ...x, says: x.value === null ? null : text(x.value) })),
        usual,
        means: average === null ? [] : [{ value: average, text: short1(key, average) }],
        text: plain,
        scale:
          key === "sleep" || key === "active_minutes"
            ? inHours(Math.max(...has.map((x) => x.value ?? 0), usual?.to ?? 0))
            : null,
        picked,
        go: "!hpick",
      }) +
      (usual
        ? p(
            `margin-top: 10px; display: flex; align-items: center; gap: 7px; font-size: 13px; color: ${L.fc.ink2}`,
            sp(
              `flex: none; width: 15px; height: 10px; border-radius: 3px; background: ${wash(L, area)}`,
            ) + `Your usual range: ${text(usual.from)} to ${text(usual.to)}`,
          )
        : ""),
  );
}
/** Beside a dotted line there is room for little: no unit, and hours as 7:12. */
const short1 = (key, x) =>
  key === "sleep" || key === "active_minutes"
    ? `${Math.floor(Math.round(x) / 60)}:${`${Math.round(x) % 60}`.padStart(2, "0")}`
    : num(x / (FIGURES[key].per ?? 1), FIGURES[key].step ? 1 : 0);
const inHours = (most) => {
  const every = [15, 30, 60, 120, 240].find((m) => most / m <= 5) ?? 240;
  return Array.from({ length: Math.ceil(most / every) + 1 }, (_, i) => i * every);
};

function bedTimes(L, nights, places, picked) {
  const has = places.map((x) => ({ x, bed: bedIn(nights, x) }));
  const all = has.flatMap(({ bed }) => (bed ? [bed] : []));
  if (all.length < 2) return "";
  const whole = bedIn(nights, { from: places[0].from, to: places.at(-1).to });
  const one = picked === null ? null : has[picked];
  const text = (bed) => `${clock(bed.from)} to ${clock(bed.to)}`;
  return card(
    L,
    title(L, "sleep", "clock", "When you slept", false) +
      said(
        L,
        one
          ? [[one.x.name, one.bed ? text(one.bed) : "Nothing known"]]
          : [
              ["To bed, on average", clock(whole.from)],
              ["Up, on average", clock(whole.to)],
            ],
      ) +
      chart(L, {
        kind: "spans",
        area: "sleep",
        places: has.map(({ x, bed }) => ({
          ...x,
          value: bed?.to ?? null,
          from: bed?.from,
          says: bed && text(bed),
        })),
        usual: null,
        means: [whole.from, whole.to].map((value) => ({ value, text: clock(value) })),
        text: clock,
        scale: hours(Math.min(...all.map((b) => b.from)), Math.max(...all.map((b) => b.to))),
        picked,
        go: "!hpick",
      }),
  );
}

V.HealthOf = (L, S) => {
  const key = FIGURES[S.arg] ? S.arg : "steps";
  const span = S.hspan ?? "days";
  const picked = S.hpick ?? null;
  const nights = S.health ? nightsOf(S.health) : new Map();
  const places = placesOf(span, shown());
  const family = MOVEMENT.includes(key)
    ? MOVEMENT.filter((k) => S.health?.days.some((x) => x.figures[k] !== undefined))
    : [];
  return full(
    L,
    top(L, FIGURES[key].name) +
      scr(
        "padding: 6px 12px 24px",
        seg(
          L,
          Object.entries(SPANS).map(([k, name]) => [name, `!hspan:${k}`, k === span]),
        ) +
          d("height: 12px") +
          (S.health
            ? alongDays(L, key, nights, places, picked) +
              (key === "sleep" ? bedTimes(L, nights, places, picked) : "")
            : p("", "Reading Health Connect")) +
          (family.length > 1
            ? h2(L, "Also counted", "margin: 14px 2px 2px") +
              family
                .filter((k) => k !== key)
                .map((k) => setRow(L, "steps", FIGURES[k].name, "", `!hswap:${k}`))
                .join("")
            : "") +
          p(
            `margin: 14px 2px 0; font-size: 13px; color: ${L.t.ink3}`,
            `Press ${{ days: "a day", weeks: "a week", months: "a month" }[span]} to see its own figure. The dotted line is the average of the days shown${counted(key) ? ", without today, which isn’t over" : ""}.`,
          ),
      ),
  );
};

M.HealthMore = (L) => [
  "Health",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 10px",
    p(
      "font-size: 15px",
      "PM only reads Health Connect. What it read is kept in PM’s encrypted store on this phone, and PM’s assistant and other AI don’t see it.",
    ) +
      btn(L, "!healthnow", reading ? "Looking for new data" : "Look for new data now", { h: 50 }) +
      btn(L, "!healthset", "Change what PM may read", { k: "quiet", h: 46 }) +
      btn(L, "HealthOff", "Stop, and take it out of PM", { k: "quiet", h: 46 }),
  ),
];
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
