// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Projects, as the desktop has them: what each one's status is, its milestones, its tasks and its meetings.
// And the whole of a task, with its project and its dates. The engine works out every status and date.

import { esc, d, sp, p, ELL, ic, act, ib, btn, scr, seg, sw, full } from "./look.js";
import { V, M, DO, tabbed, head, h1, h2, tools, top, setRow, field, END, FADE } from "./parts.js";
import { TODAY, dayOf, fromIso, hourOf, isoDay, long, short, hm } from "./days.js";
import { call, why } from "./engine.js";
import { S, app, loadTasks, loadProjects, said } from "./store.js";
import { taskRow } from "./focus.js";

const STATUS = {
  due_soon: ["Due soon", "st_due", '<circle cx="8" cy="8" r="7" fill="currentColor"/>'],
  quick_win: ["Quick win", "st_quick", '<path d="M8 1 15 8 8 15 1 8Z" fill="currentColor"/>'],
  blocked: ["Blocked", "st_blocked", '<path d="M2 2h12v12H2zM3 13 13 3"/>'],
  take_a_look: [
    "Take a look",
    "st_look",
    '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2" fill="currentColor"/>',
  ],
  on_track: ["On track", "st_track", '<circle cx="8" cy="8" r="6"/>'],
};
/** The mark of a status: its shape says which one it is, as in every look of the desktop. */
const mark = (L, x, z = 13) =>
  `<svg viewBox="0 0 16 16" width="${z}" height="${z}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" style="flex: none; color: ${L.t[STATUS[x.status][1]]}">${STATUS[x.status][2]}</svg>`;
/** PM's own word for a milestone that was given no name, which is how it is stored. */
const UNNAMED = "deadline";
const nameOf = (m) => (m.label === UNNAMED ? "Deadline" : m.label);
/** A project's name can hold anything; in a button's words a colon parts them. */
export const to = (name) => encodeURIComponent(name);
const projectOf = (arg) => S.projects?.find((x) => x.name === decodeURIComponent(arg));

/** What a project has to say for itself, in one line. */
function about(x) {
  const g = x.governing_milestone;
  if (x.status === "blocked" && x.blocked_by) return `Waits for ${x.blocked_by}`;
  const all = [];
  if (g) all.push(`${nameOf(g)} ${said(g.due_date)}`);
  else if (x.calendar_event)
    all.push(`${x.calendar_event.summary} ${said(x.calendar_event.start)}`);
  if (x.standing_still) all.push(`nothing for ${x.standing_still} days`);
  return all.join(", ");
}
const RANK = { high: 3, medium: 2, low: 1 };
const weight = (x) => RANK[x.importance ?? x.auto_importance] ?? 0;
const due = (x) =>
  (x.governing_milestone?.due_date ?? x.calendar_event?.start ?? "9999").slice(0, 10);
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The most pressing first, by the desktop's own rule (src/lib/focusSort.ts, "smart"). */
export function pressing(a, b) {
  const soon = (x) => x.status === "due_soon";
  return (
    soon(b) - soon(a) ||
    (soon(a) ? order(due(a), due(b)) : 0) ||
    weight(b) - weight(a) ||
    order(b.last_activity ?? "", a.last_activity ?? "") ||
    order(a.name, b.name)
  );
}
export const openTasks = (name) => S.tasks.filter((t) => t.project === name);

/** One project in a list. */
export const projectRow = (L, x) => {
  const t = L.t;
  const line = about(x);
  const n = openTasks(x.name).length;
  return act(
    L,
    `Project:${to(x.name)}`,
    "width: 100%; min-height: 56px; display: flex; align-items: center; gap: 12px; text-align: left",
    mark(L, x, 15) +
      d(
        "flex: 1; min-width: 0; line-height: 1.3",
        d(`font-size: 16px; font-weight: 600; ${ELL}`, esc(x.name)) +
          d(
            `font-size: 13px; color: ${t.ink3}; ${ELL}`,
            sp(`color: ${t[STATUS[x.status][1]]}; font-weight: 600`, STATUS[x.status][0]) +
              (line ? `, ${esc(line)}` : ""),
          ),
      ) +
      (n
        ? sp(`flex: none; font-size: 13px; color: ${t.ink3}`, `${n} task${n === 1 ? "" : "s"}`)
        : ""),
    "",
    `data-key="p${esc(to(x.name))}"`,
  );
};

const pad = (L) => (L.b === "margin" ? 14 : 16);
V.Projects = (L, S) => {
  const t = L.t;
  const all = S.projects;
  const live = (all ?? []).filter((x) => !x.archived).sort(pressing);
  const old = (all ?? []).filter((x) => x.archived).sort((a, b) => order(a.name, b.name));
  return tabbed(
    L,
    S,
    "Projects",
    head(L, h1(L, "Projects"), tools(L, S, ["NewProject", "plus", "Add a project"])) +
      scr(
        `padding: 2px ${pad(L)}px ${END(L) + 10}px${FADE(L)}`,
        !all
          ? ""
          : (live.length
              ? live.map((x) => projectRow(L, x)).join("")
              : p(
                  `padding: 30px 0 16px; text-align: center; color: ${t.ink3}`,
                  "No projects yet. Once your computer is linked, its projects are here too.",
                ) + btn(L, "NewProject", "Add a project", { k: "sec", h: 48, i: "plus" })) +
              (old.length
                ? act(
                    L,
                    "!oldprojects",
                    `width: 100%; min-height: 48px; margin-top: 10px; display: flex; align-items: center; gap: 12px; font-weight: 600; color: ${t.ink2}`,
                    ic("archive", 20) +
                      sp("flex: 1; text-align: left", `Archive (${old.length})`) +
                      ic(S.oldProjects ? "up" : "down", 18, 2),
                    "",
                    `aria-expanded="${!!S.oldProjects}"`,
                  ) + (S.oldProjects ? old.map((x) => projectRow(L, x)).join("") : "")
                : ""),
      ),
  );
};

const PRIORITY = [
  ["auto", "Auto"],
  ["high", "High"],
  ["medium", "Medium"],
  ["low", "Low"],
];
const section = (L, name, go, label) =>
  d(
    "display: flex; align-items: center; justify-content: space-between; min-height: 44px; margin-top: 10px",
    h2(L, name) +
      act(
        L,
        go,
        `min-height: 44px; padding: 0 2px 0 12px; display: flex; align-items: center; gap: 4px; font-size: 14px; font-weight: 600; color: ${L.t.accent_text}`,
        ic("plus", 17, 2.2) + label,
        `Add a ${label.toLowerCase()}`,
      ),
  );
const STEPS = [
  ["not_started", "Not yet"],
  ["in_progress", "Begun"],
  ["almost_done", "Nearly"],
  ["done", "Done"],
];
const met = (m) => m.state === "met";
const stoneRow = (L, m) => {
  const t = L.t;
  const step = !met(m) && STEPS.find(([k]) => k === m.status && k !== "not_started")?.[1];
  const late = !met(m) && m.due_date && fromIso(m.due_date) < TODAY;
  return d(
    "min-height: 48px; display: flex; align-items: center; gap: 2px",
    `<label style="flex: none; width: 36px; min-height: 48px; display: flex; align-items: center; cursor: pointer"><input class="ck" type="checkbox" data-stone="${m.id}" aria-label="${esc(nameOf(m))}"${met(m) ? " checked" : ""}></label>` +
      act(
        L,
        `Stone:${m.id}`,
        "flex: 1; min-width: 0; min-height: 48px; display: flex; align-items: center; gap: 10px; text-align: left",
        d(
          `flex: 1; min-width: 0; line-height: 1.3${met(m) ? "; opacity: 0.72" : ""}`,
          d(
            `font-size: 16px; font-weight: 500; overflow-wrap: anywhere${met(m) ? "; text-decoration: line-through" : ""}`,
            esc(nameOf(m)),
          ) + (step ? d(`font-size: 13px; color: ${t.ink3}`, step) : ""),
        ) +
          sp(
            `flex: none; display: flex; align-items: center; gap: 5px; font-size: 13px; color: ${late ? t.st_due : t.ink3}`,
            (m.calendar_linked ? ic("cal", 15) : "") +
              (m.due_date ? (met(m) ? short(fromIso(m.due_date)) : said(m.due_date)) : "no date"),
          ),
      ),
    `data-key="m${m.id}"`,
  );
};

V.Project = (L, S) => {
  const t = L.t;
  const x = projectOf(S.arg);
  const name = decodeURIComponent(S.arg);
  if (!x)
    return full(
      L,
      top(L, esc(name)) +
        scr(
          "padding: 16px",
          S.projects ? p(`color: ${t.ink3}`, "This project isn’t here any more.") : "",
        ),
    );
  const stones = [...x.milestones].sort(
    (a, b) => met(a) - met(b) || order(a.due_date ?? "9", b.due_date ?? "9") || a.id - b.id,
  );
  const old = stones.filter(met);
  const shown = S.metStones ? stones : stones.filter((m) => !met(m));
  const tasks = openTasks(x.name);
  const meets = S.meets?.of === x.name ? S.meets.list : [];
  const line = about(x);
  return full(
    L,
    top(L, esc(x.name), ib(L, `ProjectMore:${S.arg}`, "more", "More")) +
      scr(
        "padding: 2px 16px 24px",
        d(
          "display: flex; align-items: center; gap: 9px; margin-bottom: 12px; line-height: 1.35",
          mark(L, x, 15) +
            d(
              "flex: 1; min-width: 0; overflow-wrap: anywhere",
              sp(
                `color: ${t[STATUS[x.status][1]]}; font-weight: 700`,
                x.archived ? "Archived" : STATUS[x.status][0],
              ) + (line ? `, ${esc(line)}` : ""),
            ),
        ) +
          d(
            "",
            seg(
              L,
              PRIORITY.map(([k, label]) => [
                label,
                `!priority:${k}`,
                (x.importance ?? "auto") === k,
              ]),
            ),
            'role="group" aria-label="Priority"',
          ) +
          (x.importance
            ? ""
            : p(
                `margin: 6px 2px 0; font-size: 13px; color: ${t.ink3}`,
                x.auto_importance
                  ? `PM takes it for ${x.auto_importance} priority.`
                  : "PM works the priority out by itself.",
              )) +
          section(L, "Milestones", "Stone:new", "Milestone") +
          (shown.map((m) => stoneRow(L, m)).join("") ||
            p(`color: ${t.ink3}`, old.length ? "All of them are done." : "No milestones yet.")) +
          (old.length
            ? act(
                L,
                "!metstones",
                `min-height: 44px; font-size: 14px; font-weight: 600; color: ${t.accent_text}`,
                S.metStones ? "Hide what is done" : `Show ${old.length} done`,
              )
            : "") +
          section(L, "Tasks", "TaskEdit:new", "Task") +
          (tasks.map((y) => taskRow(L, y)).join("") || p(`color: ${t.ink3}`, "No open tasks.")) +
          (meets.length
            ? h2(L, "Meetings", "margin: 18px 0 4px") +
              meets
                .map((e) =>
                  setRow(
                    L,
                    "cal",
                    esc(e.title),
                    `${long(e.day)}${e.at === null ? "" : `, ${hm(e.at)}`}${e.repeats ? ", repeats" : ""}`,
                    `!showday:${e.day}`,
                  ),
                )
                .join("")
            : ""),
      ),
  );
};
M.ProjectMore = (L, S, arg) => {
  const x = projectOf(arg);
  if (!x) return null;
  return [
    esc(x.name),
    d(
      "padding: 0 20px",
      setRow(
        L,
        "archive",
        x.archived ? "Take it out of the archive" : "Put it in the archive",
        x.archived
          ? "It stands among the others again"
          : "It leaves Focus and the list. Nothing is deleted",
        `!archiveproject:${arg}`,
      ),
    ),
  ];
};
M.NewProject = (L, S) => [
  "New project",
  d(
    "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
    field(L, "pname", "pnew", "Its name", {
      main: 1,
      enter: "saveproject",
      hint: "What is it called?",
      value: esc(S.pnew),
      w: 600,
    }) + btn(L, "!saveproject", "Add", { i: "check", h: 46 }),
  ),
];

/** The project's meetings, which are on their calendars and are asked for when it is opened. */
export async function openProject(arg) {
  S.metStones = 0;
  const name = decodeURIComponent(arg);
  loadProjects().then(app.draw, (e) => app.say(why(e), { icon: "x" }));
  const all = await call("project_meetings", { project: name }).catch(() => ({ upcoming: [] }));
  const list = all.upcoming.map((e) => {
    const at = e.all_day ? null : new Date(e.start);
    return {
      title: e.summary || "(No title)",
      repeats: e.repeats,
      day: at ? dayOf(at) : fromIso(e.start),
      at: at && hourOf(at),
    };
  });
  S.meets = { of: name, list: list.slice(0, 5) };
  app.draw();
}

// --- a date that is picked -----------------------------------------------------------------------------------

/** A line that holds a date: a press picks another one, and the cross takes it away. */
const dateRow = (L, icon, name, iso, what, none) =>
  setRow(
    L,
    icon,
    iso ? long(fromIso(iso)) : none,
    name,
    `!pickday:${what}`,
    iso ? ib(L, `!noday:${what}`, "x", `${name}: no date`, { z: 19 }) : "",
  );

// --- one milestone ---------------------------------------------------------------------------------------------

export function startStone(arg) {
  const x = projectOf(S.arg);
  const m = x?.milestones.find((m) => m.id === +arg);
  S.ms = {
    of: m ?? null,
    project: x?.name ?? "",
    label: m ? (m.label === UNNAMED ? "" : m.label) : "",
    on: m?.due_date?.slice(0, 10) ?? null,
    status: m ? (met(m) ? "done" : (m.status ?? "not_started")) : "not_started",
  };
}
V.Stone = (L, S) => {
  const f = S.ms;
  if (!f) return full(L, top(L, "") + scr("", ""));
  const t = L.t;
  const own = f.of?.calendar_linked;
  return full(
    L,
    top(
      L,
      f.of ? "Milestone" : "New milestone",
      btn(L, "!savestone", S.saving ? "Saving" : "Save", { h: 40 }),
      "back",
      "x",
    ) +
      scr(
        "padding: 6px 16px 24px",
        field(L, "mslabel", "ms.label", "What it is", {
          main: 1,
          hint: "For example, hand in the draft",
          value: esc(f.label),
          w: 600,
          s: "margin-bottom: 8px",
        }) +
          (own
            ? setRow(
                L,
                "cal",
                f.on ? long(fromIso(f.on)) : "No date",
                f.of.event_missing
                  ? "Its event isn’t in your calendars now"
                  : "The date comes from your calendar",
              )
            : dateRow(L, "cal", "When it is due", f.on, "ms", "No date")) +
          (f.of
            ? h2(L, "How far it is", "margin: 18px 0 8px") +
              seg(
                L,
                STEPS.map(([k, label]) => [label, `!stonestep:${k}`, f.status === k]),
              ) +
              btn(L, "!dropstone", "Delete it", {
                k: "quiet",
                i: "trash",
                h: 48,
                px: 0,
                s: `margin-top: 18px; color: ${t.st_due}`,
              })
            : ""),
      ),
  );
};

// --- one task ----------------------------------------------------------------------------------------------------

export function startTask(arg) {
  const r = [...S.tasks, ...S.aside].find((x) => x.id === +arg)?.raw;
  // "more" comes from the small sheet, with what was typed and picked there.
  const quick = arg === "more" ? S.task : null;
  const on = { Today: isoDay(TODAY), Tomorrow: isoDay(TODAY + 1) }[quick?.day] ?? null;
  const day = (s) => s?.slice(0, 10) ?? null;
  const own = S.scr === "Project" ? decodeURIComponent(S.arg) : null;
  S.te = {
    of: r ?? null,
    t: r?.title ?? quick?.t ?? "",
    why: r?.why ?? quick?.why ?? "",
    project: r ? r.project_name : own,
    stone: r?.milestone_id ?? null,
    from: r?.deadline_from ?? "date",
    by: day(r?.deadline),
    kind: r?.deadline_kind ?? "soft",
    start: r ? day(r.do_start) : on,
    end: r ? day(r.do_end) : on,
    parked: !!r?.parked,
  };
}
/** The milestones a task can hang on: what isn't done yet in its project, and the one it has. */
const stonesOf = (f) =>
  (S.projects?.find((x) => x.name === f.project)?.milestones ?? []).filter(
    (m) => !met(m) || m.id === f.stone,
  );
V.TaskEdit = (L, S) => {
  const f = S.te;
  if (!f) return full(L, top(L, "") + scr("", ""));
  const t = L.t;
  const stones = stonesOf(f);
  const stone = stones.find((m) => m.id === f.stone);
  const event = f.from === "event" ? (f.of?.event_title ?? "its event") : null;
  const lent = (f.from === "milestone" && stone?.due_date) || (event && f.of.effective_deadline);
  return full(
    L,
    top(
      L,
      f.of ? "Task" : "New task",
      btn(L, "!savewhole", S.saving ? "Saving" : "Save", { h: 40 }),
      "back",
      "x",
    ) +
      scr(
        "padding: 6px 16px 24px",
        field(L, "tetxt", "te.t", "The task", {
          main: 1,
          hint: "What needs doing?",
          value: esc(f.t),
          w: 600,
          s: "margin-bottom: 8px",
        }) +
          setRow(
            L,
            "folder",
            f.project ? esc(f.project) : "No project",
            "Project",
            "TaskProject",
            f.project ? ib(L, "!teproject:", "x", "Project: none", { z: 19 }) : "",
          ) +
          (stones.length
            ? setRow(
                L,
                "flag",
                stone ? esc(nameOf(stone)) : f.stone ? esc(f.of?.milestone_label ?? "") : "None",
                "Milestone",
                "TaskStone",
                f.stone ? ib(L, "!testone:", "x", "Milestone: none", { z: 19 }) : "",
              )
            : "") +
          dateRow(L, "cal", "When you’ll do it", f.start, "do", "No day yet") +
          (lent
            ? setRow(
                L,
                "clock",
                long(fromIso(lent)),
                event ? `Due with ${esc(event)}` : "Due with its milestone",
                "!pickday:by",
              )
            : dateRow(L, "clock", "Deadline", f.by, "by", "No deadline")) +
          (lent || f.by
            ? d(
                "margin: 10px 0 4px",
                seg(L, [
                  ["Aim for it", "!tekind:soft", f.kind === "soft"],
                  ["It can’t move", "!tekind:hard", f.kind === "hard"],
                ]),
              )
            : "") +
          setRow(
            L,
            "archive",
            "Set aside",
            "Kept, but out of the way until you bring it back",
            null,
            sw(L, f.parked, "Set aside", "te.parked"),
          ) +
          h2(L, "Why", "margin: 16px 0 8px") +
          `<textarea data-in="te.why" aria-label="Why" placeholder="A note for later you" rows="3" style="display: block; width: 100%; box-sizing: border-box; padding: 11px 13px; border: 1.5px solid ${t.ink4}; border-radius: ${L.r14}; background: none; outline: none; resize: none; font: inherit; font-size: 16px; color: ${t.ink}">${esc(f.why)}</textarea>` +
          (f.of
            ? btn(L, "!droptask", "Delete it", {
                k: "quiet",
                i: "trash",
                h: 48,
                px: 0,
                s: `margin-top: 12px; color: ${t.st_due}`,
              })
            : ""),
      ),
  );
};
const choice = (L, go, label, on, icon) =>
  act(
    L,
    go,
    `width: 100%; min-height: 50px; display: flex; align-items: center; gap: 13px; text-align: left; font-size: 16px; font-weight: 600`,
    icon + sp(`flex: 1; min-width: 0; ${ELL}`, label) + (on ? ic("check", 20, 2.2) : ""),
    "",
    `aria-pressed="${!!on}"`,
  );
M.TaskProject = (L, S) => [
  "Its project",
  scr(
    "padding: 0 20px",
    (S.projects ?? [])
      .filter((x) => !x.archived || x.name === S.te.project)
      .sort(pressing)
      .map((x) =>
        choice(L, `!teproject:${to(x.name)}`, esc(x.name), x.name === S.te.project, mark(L, x, 15)),
      )
      .join("") || p(`padding: 8px 0 12px; color: ${L.t.ink3}`, "No projects yet."),
  ),
];
M.TaskStone = (L, S) => [
  "Its milestone",
  scr(
    "padding: 0 20px",
    stonesOf(S.te)
      .map((m) =>
        choice(
          L,
          `!testone:${m.id}`,
          esc(nameOf(m)) +
            sp(
              `margin-left: 8px; font-size: 13px; font-weight: 500; color: ${L.t.ink3}`,
              m.due_date ? said(m.due_date) : "no date",
            ),
          m.id === S.te.stone,
          ic("flag", 20),
        ),
      )
      .join(""),
  ),
];

// --- what the buttons do -------------------------------------------------------------------------------------------

const wrong = (e) => app.say(why(e), { icon: "x" });
const reload = () => Promise.all([loadTasks(), loadProjects()]).then(() => app.draw());
/** Save, once: the button is pressed again before the engine has answered. */
async function once(job) {
  if (S.saving) return;
  S.saving = 1;
  app.draw();
  try {
    await job();
  } catch (e) {
    wrong(e);
  } finally {
    S.saving = 0;
  }
  app.draw();
}
/** A milestone's box was ticked, or the tick taken away. */
export async function tickStone(id, on) {
  const m = S.projects?.flatMap((x) => x.milestones).find((m) => m.id === id);
  if (!m) return;
  const was = m.state;
  m.state = on ? "met" : "unmet";
  // It goes under "done" a moment later, so that the tick is seen.
  const show = S.metStones;
  if (on) S.metStones = 1;
  app.draw();
  try {
    await call("set_milestone_state", { id, met: on });
    if (on) {
      app.say("Done", { act: "Undo", then: () => tickStone(id, false) });
      setTimeout(() => {
        S.metStones = show;
        app.draw();
      }, 900);
    }
    await reload();
  } catch (e) {
    m.state = was;
    S.metStones = show;
    wrong(e);
    app.draw();
  }
}
// The whole of a task goes to the engine: what isn't shown here goes back as it was. Written out both times, so
// that try/engine.test.mjs can hold each against what the engine reads.
const addWhole = (f) =>
  call("add_task", {
    title: f.t.trim(),
    why: f.why.trim() || null,
    project: f.project || null,
    milestoneId: f.stone,
    eventUid: f.of?.event_uid ?? null,
    doStart: f.start,
    doEnd: f.start ? (f.end ?? f.start) : null,
    deadline: f.by,
    deadlineKind: f.kind,
    deadlineFrom: f.from,
    lane: f.of?.lane ?? "foreground",
    stackId: f.of?.stack_id ?? null,
    parked: !!f.parked,
  });
const changeWhole = (f) =>
  call("update_task", {
    id: f.of.id,
    title: f.t.trim(),
    why: f.why.trim() || null,
    project: f.project || null,
    milestoneId: f.stone,
    eventUid: f.of?.event_uid ?? null,
    doStart: f.start,
    doEnd: f.start ? (f.end ?? f.start) : null,
    deadline: f.by,
    deadlineKind: f.kind,
    deadlineFrom: f.from,
    lane: f.of?.lane ?? "foreground",
    stackId: f.of?.stack_id ?? null,
    parked: !!f.parked,
  });
/** Put a day, or none, where a picker was opened for it. */
export function putDay(what, n) {
  const iso = n === null ? null : isoDay(n);
  if (what === "ms") S.ms.on = iso;
  else if (what === "by") Object.assign(S.te, { by: iso, from: "date" });
  else {
    // What was planned over several days stays as long as it was.
    const f = S.te;
    const more = f.start && f.end ? fromIso(f.end) - fromIso(f.start) : 0;
    Object.assign(f, { start: iso, end: iso && isoDay(n + more) });
  }
}
Object.assign(DO, {
  oldprojects() {
    S.oldProjects = S.oldProjects ? 0 : 1;
  },
  metstones() {
    S.metStones = S.metStones ? 0 : 1;
  },
  async priority(k) {
    const x = projectOf(S.arg);
    const was = x.importance;
    x.importance = k === "auto" ? null : k;
    app.draw();
    try {
      await call("set_project_metadata", {
        name: x.name,
        deadline: null,
        size: x.size,
        blockedBy: x.blocked_by,
        importance: x.importance,
      });
      await reload();
    } catch (e) {
      x.importance = was;
      throw e;
    }
  },
  async archiveproject(arg) {
    const x = projectOf(arg);
    const on = !x.archived;
    S.sheet = null;
    const put = (archived) => call("set_project_archived", { name: x.name, archived }).then(reload);
    await put(on);
    app.say(on ? "In the archive" : "Out of the archive", {
      act: "Undo",
      then: () => put(!on).catch(wrong),
    });
  },
  async saveproject() {
    const name = S.pnew.trim();
    if (!name) return app.say("Give it a name first", { icon: "text" });
    const there = S.projects?.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!there) {
      await call("set_project_metadata", {
        name,
        deadline: null,
        size: null,
        blockedBy: null,
        importance: null,
      });
      await loadProjects();
    }
    S.pnew = "";
    S.sheet = null;
    app.press(`Project:${to(there?.name ?? name)}`);
  },
  stonestep(k) {
    S.ms.status = k;
  },
  savestone: () =>
    once(async () => {
      const f = S.ms;
      const label = f.label.trim() || UNNAMED;
      if (!f.of)
        await call("add_milestone", {
          project: f.project,
          label,
          dueDate: f.on,
          eventUid: null,
        });
      else {
        // A date that comes from the calendar isn't PM's to change.
        const dueDate = f.of.calendar_linked ? null : { on: f.on };
        await call("update_milestone", { id: f.of.id, label, dueDate });
        if (f.status !== (met(f.of) ? "done" : (f.of.status ?? "not_started")))
          await call("set_milestone_status", { id: f.of.id, status: f.status });
      }
      await reload();
      if (S.ms === f && S.scr === "Stone") app.press("back");
    }),
  async dropstone() {
    const { of: m, project } = S.ms;
    await call("delete_milestone", { id: m.id });
    await reload();
    app.press("back");
    app.say("Milestone deleted", {
      act: "Undo",
      then: async () => {
        try {
          const id = await call("add_milestone", {
            project,
            label: m.label,
            dueDate: m.due_date,
            eventUid: m.event_uid,
          });
          if (m.status) await call("set_milestone_status", { id, status: m.status });
          await reload();
        } catch (e) {
          wrong(e);
        }
      },
    });
  },
  teproject(arg) {
    const name = arg ? decodeURIComponent(arg) : null;
    S.sheet = null;
    if (name === S.te.project) return;
    // A milestone belongs to its project, and a date that came from it goes with it.
    Object.assign(S.te, { project: name, stone: null });
    if (S.te.from === "milestone") S.te.from = "date";
  },
  testone(id) {
    S.sheet = null;
    S.te.stone = id ? +id : null;
    const m = stonesOf(S.te).find((m) => m.id === S.te.stone);
    // Its date is the task's, until one is picked by hand.
    if (m?.due_date && !S.te.by) S.te.from = "milestone";
    else if (S.te.from === "milestone") S.te.from = "date";
  },
  tekind(k) {
    S.te.kind = k;
  },
  pickday(what) {
    const iso = what === "ms" ? S.ms.on : what === "by" ? S.te.by : S.te.start;
    S.picked = { what, n: iso ? fromIso(iso) : TODAY };
    return app.press("Dates:pick");
  },
  noday(what) {
    putDay(what, null);
  },
  pickedday(n) {
    putDay(S.picked.what, +n);
    S.sheet = null;
  },
  showday(n) {
    S.day = +n;
    return app.leave("Day");
  },
  savewhole: () =>
    once(async () => {
      const f = S.te;
      if (!f.t.trim()) return void app.say("Say what it is first", { icon: "text" });
      await (f.of ? changeWhole : addWhole)(f);
      await reload();
      if (S.te !== f || S.scr !== "TaskEdit") return;
      if (!f.of) S.task = { t: "", day: "Today" };
      app.press("back");
      app.say(f.parked ? "Set aside" : f.of ? "Saved" : "Added to your tasks");
    }),
  async droptask() {
    const f = S.te;
    await call("delete_task", { id: f.of.id });
    await reload();
    app.press("back");
    app.say("Task deleted", {
      act: "Undo",
      then: () => addWhole(startedFrom(f)).then(reload).catch(wrong),
    });
  },
});
/** The task as it was before anything was typed. */
function startedFrom(f) {
  const r = f.of;
  return {
    of: r,
    t: r.title,
    why: r.why ?? "",
    project: r.project_name,
    stone: r.milestone_id,
    from: r.deadline_from,
    by: r.deadline,
    kind: r.deadline_kind,
    start: r.do_start,
    end: r.do_end,
    parked: r.parked,
  };
}
