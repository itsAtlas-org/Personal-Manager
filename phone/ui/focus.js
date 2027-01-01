// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Focus: the next thing, for when there's no time to look. Below it, today's tasks and who is waiting.
import { esc, d, sp, p, ELL, ic, act, btn, ib, scr, seg } from "./look.js";
import { view } from "./view.js";
import { V, M, DO, tabbed, MG, FADE, END, head, h1, h2, tools, field } from "./parts.js";
import { TODAY, NOW, wd, label, hm, isoDay, stamp } from "./days.js";
import { call, why } from "./engine.js";
import { marginLine } from "./mail.js";
import { until } from "./calendar.js";
import { pressing, projectRow } from "./projects.js";
import { askRow, planRows } from "./talk.js";
import { S, app, eventsOn, loadLists, loadTasks, remember } from "./store.js";

/** A task with its box. Its words open the whole of it. */
export const taskRow = (L, x) =>
  d(
    "min-height: 44px; display: flex; align-items: center",
    `<label style="flex: none; width: 36px; min-height: 44px; display: flex; align-items: center; cursor: pointer"><input class="ck" type="checkbox" data-task="${esc(x.id)}" aria-label="${esc(x.t)}"${x.done ? " checked" : ""}></label>` +
      act(
        L,
        `TaskEdit:${x.id}`,
        "flex: 1; min-width: 0; min-height: 44px; display: flex; align-items: center; gap: 12px; text-align: left",
        sp(
          `flex: 1; min-width: 0; font-size: 16px; font-weight: 500; overflow-wrap: anywhere${x.done ? "; opacity: 0.72; text-decoration: line-through" : ""}`,
          esc(x.t),
        ) +
          sp(
            `flex: none; font-size: 13px; color: ${/late$/.test(x.due) ? L.t.st_due : L.t.ink3}`,
            esc(x.due),
          ),
      ),
    `data-key="t${esc(x.id)}"`,
  );

/** What can stand on Focus: its name, and what it is. */
const PARTS = {
  next: ["Next event", "With the way there and a call to join"],
  ask: ["Ask PM", "The assistant’s box, once it is on"],
  plan: ["Your plan", "The assistant’s plan for the day"],
  after: ["After that", "The event after the next, and tomorrow’s first"],
  tasks: ["Tasks", "Today’s, and what is set aside"],
  projects: ["Projects due soon", "The three that press most"],
  mail: ["Mail", "How much is new"],
  waiting: ["Waiting mail", "Who waits for your answer, and whom you wait for"],
};
/** On a wide screen these stand on the left. */
const LEFT = ["next", "ask", "plan", "after"];
/** All of them as the person ordered them. One that a later PM brings comes at the end. */
export const focusOrder = () => [
  ...new Set([...S.focus.filter((k) => PARTS[k]), ...Object.keys(PARTS)]),
];
/** What holding a part of Focus opens, as holding the bar does. */
M.FocusPick = (L, S, held) => {
  const t = L.t;
  return [
    "On Focus",
    scr(
      "padding: 0 20px",
      (held && !S.unfocus[held]
        ? d(
            "margin-bottom: 10px",
            btn(L, `!focushide:${held}`, `Hide “${PARTS[held][0]}”`, { k: "sec", h: 46 }),
          )
        : "") +
        p(
          `font-size: 14px; color: ${t.ink3}; margin-bottom: 4px`,
          "Tick what you want to see. Drag to change the order.",
        ) +
        focusOrder()
          .map((k) =>
            d(
              `min-height: 54px; display: flex; align-items: center; background: ${t.bg}; border-bottom: 1px solid ${L.line}`,
              `<label style="flex: 1; min-width: 0; min-height: 54px; display: flex; align-items: center; gap: 13px; cursor: pointer"><input class="ck" type="checkbox" data-tg="focus.${k}"${S.unfocus[k] ? "" : " checked"}>` +
                d(
                  "flex: 1; min-width: 0; line-height: 1.3",
                  d("font-weight: 600", PARTS[k][0]) +
                    d(`font-size: 13px; color: ${t.ink3}; ${ELL}`, PARTS[k][1]),
                ) +
                `</label><span data-grip aria-hidden="true" style="flex: none; width: 48px; height: 54px; display: flex; align-items: center; justify-content: center; color: ${t.ink3}; touch-action: none">${ic("grip", 22, 2)}</span>`,
              `data-key="${k}" data-row="${k}"`,
            ),
          )
          .join(""),
      'data-order="focus"',
    ),
  ];
};
export const focusWords = () => {
  const off = focusOrder().filter((k) => S.unfocus[k]);
  return off.length ? `Without ${off.map((k) => PARTS[k][0]).join(", ")}` : "What stands there";
};
export function showPart(k, on) {
  S.unfocus[k] = on ? 0 : 1;
  remember();
  app.draw();
}
Object.assign(DO, {
  focushide(k) {
    S.sheet = null;
    showPart(k, false);
    app.say(`${PARTS[k][0]} is hidden. Settings, Focus brings it back`, {
      icon: "check",
      act: "Undo",
      then: () => showPart(k, true),
    });
  },
});

V.Focus = (L, S) => {
  const t = L.t,
    b = L.b;
  const day = eventsOn(TODAY),
    al = day.filter((e) => e.all),
    left = day.filter((e) => !e.all && e.e > NOW),
    e = left[0],
    then = left[1];
  const c =
    {
      daybook: { bg: t.hot, ink: t.hot_ink },
      poster: { bg: t.block1, ink: t.block1_ink },
      strip: L.pp,
      sky: L.pp,
      plain: { bg: t.surface, ink: t.ink },
    }[b] ?? t;
  const st = {
    daybook: `background: ${t.hot}; border-radius: 24px; padding: 16px 16px 14px 18px`,
    front: `border-top: 3px double ${t.ink}; border-bottom: 1px solid ${t.ink}; padding: 14px 0 16px`,
    strip: `background: ${c.bg}; border-radius: 3px; padding: 14px 14px 14px 26px; box-shadow: inset 12px 0 0 ${e?.c ?? t.accent}, 0 1px 0 rgba(0,0,0,0.25)`,
    sky: `${L.glass}; border-radius: 28px; padding: 18px 18px 16px 20px`,
    plain: `background: ${t.surface}; border-top: 3px solid ${t.ink}; padding: 14px 16px 16px`,
    poster: `background: ${t.block1}; border-radius: 8px; padding: 16px 16px 14px 18px`,
    margin: `border: 2px solid ${t.ink3}; border-radius: ${L.rCard}; padding: 13px 14px 14px 16px; background: ${t.bg}`,
  }[b];
  const pad = b === "margin" ? `${MG}px` : b === "front" || b === "plain" ? "16px" : "12px";
  const b2 = (go, s, i, k) =>
    act(
      L,
      go,
      `flex: 1; min-width: 0; min-height: 48px; padding: 0 8px; display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 15px; font-weight: 700; white-space: nowrap; border-radius: ${L.rBtn}; ${k ? `background: ${c.ink}; color: ${c.bg}` : `box-shadow: inset 0 0 0 1.5px ${c.ink}`}`,
      ic(i, 20, 2) + s,
    );
  const row = (e, lead) =>
    act(
      L,
      "Event:" + e.id,
      "width: 100%; min-height: 48px; display: flex; align-items: center; gap: 11px",
      sp(`flex: none; width: 48px; font-weight: 700; font-family: ${t.num}`, lead ?? hm(e.s)) +
        sp(`flex: none; width: 4px; height: 32px; border-radius: 9px; background: ${e.c}`) +
        d(
          "flex: 1; min-width: 0; line-height: 1.3",
          d(`font-size: 16px; font-weight: 600; ${ELL}`, esc(e.n)) +
            d(`font-size: 13px; color: ${t.ink3}; ${ELL}`, e.w ? esc(e.w) : `until ${hm(e.e)}`),
        ),
    );
  const now = e && e.s <= NOW,
    tom = eventsOn(TODAY + 1).find((x) => !x.all && !x.from),
    others = e?.ppl.some((x) => !x.self && x.m),
    size = (b === "front" ? 42 : b === "plain" ? 34 : 36) - (e?.n.length > 34 ? 8 : 0);
  const hero = e
    ? d(
        `color: ${c.ink}; ${st}`,
        act(
          L,
          "Event:" + e.id,
          "display: block; width: 100%",
          d(
            "display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 15px; font-weight: 600",
            sp("", now ? `Until ${hm(e.e)}` : `Next, ${until(e)}`) +
              sp(`font-family: ${t.num}`, `${hm(e.s)} to ${hm(e.e)}`),
          ) +
            d(
              `margin: 5px 0 7px; font-family: ${t.head}; font-size: ${size}px; line-height: 1.06; font-weight: ${b === "front" || b === "plain" ? 500 : 700}; letter-spacing: -0.02em; text-wrap: balance; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden`,
              esc(e.n),
            ) +
            (e.w
              ? d(
                  "display: flex; align-items: center; gap: 9px; font-size: 16px; font-weight: 500",
                  ic(e.call ? "video" : "pin", 18, 2) + sp(`min-width: 0; ${ELL}`, esc(e.w)),
                )
              : ""),
        ) +
          (e.w || e.call || others
            ? d(
                "margin-top: 13px; display: flex; gap: 8px",
                (e.call
                  ? b2("!joinit:" + e.id, "Join", "video", 1)
                  : e.w
                    ? b2("!directions:" + e.id, "Directions", "route", 1)
                    : "") + (others ? b2("!late:" + e.id, "Running late", "mail") : ""),
              )
            : ""),
      )
    : d(
        `color: ${c.ink}; ${st}`,
        d(
          `font-family: ${t.head}; font-size: 30px; line-height: 1.1; font-weight: 700`,
          S.accounts.length
            ? day.some((x) => !x.all)
              ? "Nothing more today"
              : "Nothing planned today"
            : "No calendar yet",
        ) +
          (S.accounts.length
            ? ""
            : d("margin-top: 12px; display: flex", b2("AddAccount", "Add an account", "plus", 1))) +
          (tom
            ? d(
                "margin-top: 6px; font-weight: 500",
                `Tomorrow starts at ${hm(tom.s)}, ${esc(tom.n)}`,
              )
            : ""),
      );
  const sec = (n, go, x) =>
    d(
      "display: flex; align-items: center; justify-content: space-between; min-height: 40px; margin-top: 6px",
      h2(L, n) +
        (go
          ? act(
              L,
              go,
              `min-height: 40px; padding: 0 2px 0 12px; display: flex; align-items: center; gap: 4px; font-size: 14px; font-weight: 600; color: ${t.accent_text}`,
              x,
            )
          : ""),
    );
  const mail = S.mail ?? { longest: [] },
    tasks = [...S.tasks].sort((a, b) =>
      (a.day ?? "9") < (b.day ?? "9") ? -1 : (a.day ?? "9") > (b.day ?? "9") ? 1 : 0,
    ),
    soon = (S.projects ?? [])
      .filter((x) => x.status === "due_soon" && !x.archived)
      .sort(pressing)
      .slice(0, 3),
    near = S.allTasks ? tasks : tasks.slice(0, 6);
  const pd = (x) => (b === "margin" || b === "front" || b === "plain" ? x : d("padding: 0 5px", x));
  const link = (go, words) =>
    act(
      L,
      go,
      `min-height: 44px; font-size: 15px; font-weight: 600; color: ${t.accent_text}`,
      words,
    );
  const inside = {
    next: () => hero,
    ask: () => askRow(L),
    plan: () => planRows(L, sec),
    after: () =>
      (then ? sec("After that", "Day", `Calendar${ic("right", 15, 2.2)}`) + row(then) : "") +
      (e && tom && view.h > 700 ? sec("Tomorrow starts with") + row(tom) : ""),
    tasks: () =>
      sec("Tasks", "Task", ic("plus", 17, 2.2) + "Task") +
      (tasks.length
        ? near.map((x) => taskRow(L, x)).join("") +
          (tasks.length > near.length
            ? act(
                L,
                "!alltasks",
                `min-height: 40px; font-size: 14px; font-weight: 600; color: ${t.accent_text}`,
                `Show ${tasks.length - near.length} more`,
              )
            : "")
        : p(`color: ${t.ink3}`, "No tasks")) +
      (S.aside.length
        ? act(
            L,
            "!aside",
            `min-height: 40px; font-size: 14px; font-weight: 600; color: ${t.accent_text}`,
            S.showAside ? "Hide what is set aside" : `${S.aside.length} set aside`,
            "",
            `aria-expanded="${!!S.showAside}"`,
          ) + (S.showAside ? S.aside.map((x) => taskRow(L, x)).join("") : "")
        : ""),
    projects: () =>
      soon.length
        ? sec("Projects due soon", "Projects", `All${ic("right", 15, 2.2)}`) +
          soon.map((x) => projectRow(L, x)).join("")
        : "",
    mail: () => (mail.new ? sec("Mail", "!box:all", `${mail.new} new${ic("right", 15, 2.2)}`) : ""),
    waiting: () =>
      mail.you || mail.others
        ? sec("Waiting mail") +
          d(
            "display: flex; flex-wrap: wrap; column-gap: 18px; margin-top: -6px",
            (mail.you ? link("!box:you", `${mail.you} waiting on you`) : "") +
              (mail.others ? link("!box:others", `${mail.others} waiting on others`) : ""),
          ) +
          // What has waited longest comes first: the newest is at the top of the Mail tab anyway.
          mail.longest
            .map((m) =>
              d(
                "display: flex; align-items: center; gap: 4px",
                act(
                  L,
                  "Read:" + m.id,
                  "flex: 1; min-width: 0; min-height: 50px; text-align: left; line-height: 1.3",
                  d(`font-weight: 600; ${ELL}`, esc(m.from.name || m.from.address)) +
                    d(
                      `font-size: 14px; color: ${t.ink3}; ${ELL}`,
                      `${esc(m.subject || "(No subject)")}, since ${stamp(m.since)}`,
                    ),
                ) +
                  ib(L, "!settled:" + m.id, "x", `Not waiting: ${esc(m.subject || "no subject")}`, {
                    z: 18,
                    s: "width: 44px; height: 48px",
                  }),
                `data-key="w${m.id}"`,
              ),
            )
            .join("")
        : "",
  };
  const shown = focusOrder().filter((k) => !S.unfocus[k]);
  const part = (k, i) => {
    const s = inside[k]();
    if (!s) return "";
    return d(
      k === "next" && i ? "margin-top: 12px" : "",
      k === "next" ? s : pd(s),
      `data-hold="FocusPick:${k}" data-key="f${k}"`,
    );
  };
  const put = (list) => list.map(part).join("");
  const none = shown.length
    ? ""
    : d("padding-top: 30px", btn(L, "FocusPick", "Choose what stands here", { k: "quiet", h: 46 }));
  return tabbed(
    L,
    S,
    "Focus",
    marginLine(L) +
      head(
        L,
        sp("flex: none", h1(L, `${wd(TODAY)} ${label(TODAY)}`)) +
          (al.length && view.w > 340
            ? sp(
                `min-width: 0; margin-left: 10px; font-size: 13px; color: ${t.ink3}; ${ELL}`,
                al.map((x) => esc(x.n)).join(", "),
              )
            : ""),
        tools(L, S, ["Add:top", "plus", "Add something"]),
      ) +
      scr(
        `padding: 2px ${b === "margin" ? "12px" : pad} ${END(L)}px ${pad}${FADE(L)}`,
        view.wide
          ? d(
              "display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 26px; align-items: start; padding: 0 8px",
              d("", put(shown.filter((k) => LEFT.includes(k)))) +
                d("margin-top: -6px", put(shown.filter((k) => !LEFT.includes(k)))),
            )
          : put(shown) + none,
      ),
  );
};
// what the add button opens: a few words right above it
M.Add = (L, S, a) => [
  "Add",
  [
    ["mail", "New mail", "Write"],
    ["cal", "New event", "NewEvent"],
    ["check", "New task", "Task"],
    ["note", "New note", "!newnote"],
    ["mic", "Speak a note", "Speak:board"],
  ]
    .map(([i, s, go]) =>
      act(
        L,
        go,
        "width: 100%; min-height: 48px; padding: 0 18px 0 16px; display: flex; align-items: center; gap: 14px; font-size: 16px; font-weight: 600; white-space: nowrap",
        ic(i, 22) + s,
      ),
    )
    .join(""),
  { pop: a === "top" ? "top" : (S.bar.indexOf("Add") + 0.5) / S.bar.length || 0.5 },
];
M.Task = (L, S) => [
  "New task",
  d(
    "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
    field(L, "ttxt", "task.t", "The task", {
      main: 1,
      enter: "savetask",
      hint: "What needs doing?",
      value: esc(S.task.t),
      w: 600,
    }) +
      seg(
        L,
        ["Today", "Tomorrow", "No date"].map((x) => [x, "!taskday:" + x, S.task.day === x]),
      ) +
      d(
        "display: flex; gap: 10px",
        btn(L, "!fulltask", "More", { k: "sec", h: 46, label: "Its project, dates and more" }) +
          btn(L, "!savetask", "Save", { i: "check", h: 46, s: "flex: 1" }),
      ),
  ),
];

/** Add a task to PM. */
export async function addTask(title, day = "Today", why_ = "") {
  const by = { Today: isoDay(TODAY), Tomorrow: isoDay(TODAY + 1) }[day] ?? null;
  const t = await call("add_task", {
    title,
    why: why_ || null,
    project: null,
    milestoneId: null,
    eventUid: null,
    doStart: by,
    doEnd: by,
    deadline: null,
    deadlineKind: "soft",
    deadlineFrom: "date",
    lane: "foreground",
    stackId: null,
    parked: false,
  });
  await loadTasks();
  app.draw();
  return t;
}
/** Nobody waits for an answer to this mail, until a newer one comes. Or somebody does after all. */
async function settle(id, waiting) {
  try {
    await call("put_mail_waiting", { id, waiting });
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  await loadLists().catch((e) => console.warn(why(e)));
  app.draw();
}
Object.assign(DO, {
  settled(id) {
    S.mail.longest = S.mail.longest.filter((m) => m.id !== +id);
    settle(+id, false);
    app.say("Off the list until a newer mail comes", {
      act: "Undo",
      then: () => settle(+id, true),
    });
  },
  // What was typed goes along (`startTask`).
  fulltask() {
    return app.press("TaskEdit:more");
  },
  aside() {
    S.showAside = S.showAside ? 0 : 1;
  },
  alltasks() {
    S.allTasks = 1;
  },
  taskday(x) {
    S.task.day = x;
  },
  async savetask() {
    const { t, day, why: w } = S.task,
      s = t.trim();
    if (!s) return app.say("Say what it is first", { icon: "text" });
    S.task = { t: "", day: "Today" };
    S.sheet = null;
    try {
      const id = await addTask(s, day, w);
      app.say("Added to your tasks", {
        act: "Undo",
        then() {
          call("delete_task", { id })
            .then(loadTasks)
            .then(
              () => app.draw(),
              (e) => app.say(why(e), { icon: "x" }),
            );
        },
      });
    } catch (e) {
      S.task = { t: s, day, why: w };
      app.say(why(e), { icon: "x" });
    }
  },
  joinit(id) {
    S.arg = id;
    DO.join();
  },
});
/** A task's box was ticked, or the tick taken away. */
export async function tickTask(id, on) {
  const x = [...S.tasks, ...S.aside].find((t) => t.id === id);
  if (!x) return;
  x.done = on ? 1 : 0;
  app.draw();
  try {
    await call("change_task_status", { id, status: on ? "done" : "todo" });
    if (on) {
      app.say("Done", { act: "Undo", then: () => tickTask(id, false) });
      setTimeout(() => {
        if (x.done) loadTasks().then(() => app.draw());
      }, 10500);
    }
  } catch (e) {
    x.done = on ? 0 : 1;
    app.say(why(e), { icon: "x" });
    app.draw();
  }
}
