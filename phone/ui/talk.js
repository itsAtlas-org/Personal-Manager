// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Talking with PM's assistant: the same engine as the Focus box on the desktop (src/components/FocusBox.tsx).
// A line is placed first. Then it is answered from what PM holds, or what it asks for is shown, and nothing
// is changed before the person says yes. The assistant itself never looks on the web.
import { ELL, act, btn, d, esc, full, ib, ic, p, scr, sp } from "./look.js";
import { view } from "./view.js";
import { DO, HID, M, ROW, V, bottom, h2, mic, top } from "./parts.js";
import { TODAY, fromIso, hm, moment, short, stamp, wd } from "./days.js";
import { call, on, phone, channel, why, zone } from "./engine.js";
import { E1, S, app, editable, calendarOf, loadProjects, wantDays } from "./store.js";
import { move } from "./calendar.js";
import { draftFor, keepDraft } from "./mail.js";
import { to } from "./projects.js";
import { from, who } from "./ai.js";
import { GUIDE } from "./guide.js";

const SHOWN = 20;

// --- what stands there -----------------------------------------------------------------------------

async function loadTalk() {
  S.as.talk = await call("focus_talk");
  if (S.as.talk.running === null) S.as.words = "";
}
export async function loadPlan() {
  S.as.plan = S.as.sw?.on ? await call("assistant_plan") : null;
  S.as.waits = S.as.sw?.on ? await call("assistant_waiting") : [];
}
export async function startTalk() {
  const again = (load) => () =>
    load().then(
      () => app.draw(),
      (e) => console.warn(why(e)),
    );
  await on("assistant://talk", again(loadTalk));
  await on("assistant://changed", again(loadPlan));
  await on("briefing://updated", again(loadPlan));
  await Promise.all([loadTalk(), loadPlan()]);
}

// --- words -----------------------------------------------------------------------------------------

/** Where one of PM's own links leads here, or "" for what the phone hasn't got. */
export function leadsTo(href) {
  const [kind, first = "", second = ""] = href.replace("#pm-open/", "").split("/");
  const plain = decodeURIComponent(first);
  if (kind === "task" && S.tasks.concat(S.aside).some((t) => t.id === +first))
    return `TaskEdit:${first}`;
  if (kind === "milestone") return `Project:${to(decodeURIComponent(second))}`;
  if (kind === "project") return `Project:${to(plain)}`;
  if (kind === "event") return `!toevent:${plain}`;
  if (kind === "person") return `!toperson:${plain}`;
  if (kind === "mail") return `Read:${first}`;
  if (kind === "place" && (V[second] || M[second])) return second;
  if (kind === "mails") return `!box:${plain === "new" ? "all" : plain}`;
  return "";
}
/** Days as PM says them. The model is given them as `2027-01-14`, and writes them so. */
export const days = (s) =>
  s.replace(/\b\d{4}-\d{2}-\d{2}\b(?!T)/g, (x) => {
    const n = fromIso(x);
    return Number.isNaN(n) ? x : n === TODAY ? "today" : n === TODAY + 1 ? "tomorrow" : short(n);
  });
/** The words of an answer that is still coming, without the marks PM turns into links at its end. */
export const soFar = (s) =>
  s
    .replace(/[ \t]*\[[A-Z]\d{1,5}(?:\s*[,;]\s*[A-Z]\d{1,5})*\]/gi, "")
    .replace(/[ \t]*\[[A-Z]?[\d,;\sA-Z]*$/i, "");

const inline = (L, s) => {
  const held = [];
  const keep = (html) => `\u0001${held.push(html) - 1}\u0002`;
  const out = esc(
    s
      .replace(/`([^`]+)`/g, (_, x) =>
        keep(`<code style="font-family: ${L.t.num}">${esc(x)}</code>`),
      )
      .replace(/\[([^\]]*)\]\(([^()\s]+)(?:\s+"[^"]*")?\)/g, (_, words, href) => {
        const go = href.startsWith("#pm-open/") ? leadsTo(href) : "";
        // A link to anywhere else isn't the assistant's to give: its words stay, without the way there.
        return go
          ? keep(
              act(
                L,
                esc(go),
                `display: inline; font-weight: 600; text-align: left; color: ${L.t.accent_text}; text-decoration: underline; text-underline-offset: 3px`,
                esc(days(words)),
              ),
            )
          : days(words);
      }),
  )
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=[\s).,;:!?]|$)/g, "$1<i>$2</i>");
  return days(out).replace(/\u0001(\d+)\u0002/g, (_, i) => held[+i]);
};
/** An answer, with the little Markdown a model writes. Nothing in it becomes a tag or an address. */
export function answer(L, text) {
  let html = "",
    list = "";
  const shut = () => {
    if (list) html += `</${list}>`;
    list = "";
  };
  for (const raw of text.replaceAll("\u0001", "").split("\n")) {
    const s = raw.trim();
    const item = /^(?:([-*•])|(\d{1,3})[.)])\s+(.*)$/.exec(s);
    if (item) {
      const kind = item[1] ? "ul" : "ol";
      if (list !== kind) {
        shut();
        html += `<${kind}${item[2] > 1 ? ` start="${item[2]}"` : ""} style="margin: 6px 0; padding-left: 22px">`;
        list = kind;
      }
      html += `<li style="margin: 3px 0">${inline(L, item[3])}</li>`;
      continue;
    }
    shut();
    if (!s) continue;
    const title = /^#{1,6}\s+(.*)$/.exec(s);
    html += p(`margin: 6px 0${title ? "; font-weight: 700" : ""}`, inline(L, title ? title[1] : s));
  }
  shut();
  return html;
}

// --- a change ---------------------------------------------------------------------------------------

const VERB = {
  add_task: ["Add the task", "Added the task"],
  delete_task: ["Delete the task", "Deleted the task"],
  add_milestone: ["Add the milestone", "Added the milestone"],
  milestone_label: ["Change the milestone", "Changed the milestone"],
  milestone_status: ["Change the milestone", "Changed the milestone"],
  milestone_date: ["Change the milestone", "Changed the milestone"],
  quiet_milestone: ["Put off the reminder about", "Put off the reminder about"],
  quiet_flag: ["Put off the reminder about", "Put off the reminder about"],
  resolve_flag: ["Mark as done", "Marked as done"],
  move_event: ["Move the event", "Moved the event"],
  add_event: ["Add the event", "Added the event"],
};
function verb(x) {
  const c = x.change;
  const both =
    c.kind === "edit_task"
      ? x.fields.every((f) => f.name.startsWith("do_") || f.name === "parked")
        ? ["Move", "Moved"]
        : ["Change", "Changed"]
      : c.kind === "task_status"
        ? ({ done: ["Tick off", "Ticked off"], doing: ["Start", "Started"] }[c.status] ?? [
            "Open again",
            "Opened again",
          ])
        : (VERB[c.kind] ?? ["Change", "Changed"]);
  return both[["applied", "undone"].includes(x.state) ? 1 : 0];
}
const LABEL = {
  title: "Title",
  label: "Name",
  status: "Progress",
  project: "Project",
  do_start: "Do on",
  do_end: "Until",
  due_date: "Date",
  deadline: "Deadline",
  parked: "Set aside",
  quiet_until: "Quiet until",
  why: "Why",
};
const STATUS = {
  todo: "to do",
  doing: "started",
  done: "done",
  not_started: "not started",
  in_progress: "under way",
};
const value = (name, x) =>
  x === null
    ? "none"
    : name === "parked"
      ? x === "true"
        ? "yes"
        : "no"
      : name === "status"
        ? (STATUS[x] ?? x)
        : days(x);
/** What is different in something, a line for each. `whole`: it is new or goes as a whole. */
const facts = (fields, whole) =>
  fields
    .filter((f) => LABEL[f.name] && !(whole && ["title", "label"].includes(f.name)))
    .map((f) =>
      whole
        ? `${LABEL[f.name]}: ${value(f.name, f.to ?? f.from)}`
        : `${LABEL[f.name]}: ${f.from === null ? "" : `${value(f.name, f.from)}, now `}${value(f.name, f.to)}`,
    );
/** What a change does, and what is different then. */
export function changeText(L, x) {
  const whole = ["add_task", "add_milestone", "delete_task"].includes(x.change.kind);
  const all = facts(x.fields, whole);
  return (
    d(
      `overflow-wrap: anywhere${x.state === "undone" ? "; opacity: 0.72" : ""}`,
      `${verb(x)} <b${x.state === "undone" ? ' style="text-decoration: line-through"' : ""}>${esc(x.about)}</b>`,
    ) +
    (all.length
      ? d(
          `margin-top: 2px; font-size: 14px; color: ${L.t.ink2}; overflow-wrap: anywhere`,
          all.map(esc).join("<br>"),
        )
      : "") +
    (x.state === "proposed" && x.reason
      ? d(`margin-top: 3px; font-size: 13px; color: ${L.t.ink3}`, esc(days(x.reason)))
      : "")
  );
}
const put = (o) => {
  Object.assign(S.as, o);
  app.draw();
};
/** Yes, no or undo for these. Gives back what didn't go through, by the change's number. */
export async function decide(entries, what, anyway = false) {
  const ids = entries.map((x) => x.id);
  const all =
    what === "undo"
      ? await call("undo_assistant_changes", { ids, anyway })
      : await call("decide_assistant_changes", { ids, yes: what === "yes", anyway });
  const state = { yes: "applied", no: "rejected", undo: "undone" }[what];
  const held = {};
  for (const o of all)
    if (o.result === "done") entries.find((x) => x.id === o.id).state = state;
    else held[o.id] = o;
  return held;
}

// --- a line goes off ----------------------------------------------------------------------------------

/** The line goes back into the field, with what went wrong under the talk. */
const sorry = (line, note) => put({ busy: "", note, txt: S.as.txt || line });

async function ask(line, name, more) {
  put({ busy: "", words: "", talk: { ...S.as.talk, running: line } });
  const hear = channel((words) => put({ words: S.as.words + words }));
  try {
    const x =
      name === "pm"
        ? await call("ask_about_pm", { text: line, guide: GUIDE, idea: more })
        : await call("ask_in_focus", { text: line, aloud: false, onWords: hear });
    if (!x) sorry(line, "Stopped.");
  } catch (e) {
    sorry(line, why(e));
  }
  await loadTalk().catch((e) => console.warn(why(e)));
  app.draw();
}

/** A time at another place, as it is here. */
function here(day, h, where) {
  if (!where || where === zone()) return [day, h];
  const at = moment(day, h);
  const there = (x) => {
    const f = new Intl.DateTimeFormat("en-GB", {
      timeZone: where,
      dateStyle: "short",
      timeStyle: "medium",
    });
    const [, D, Mo, Y, H, Mi] = /(\d+)\/(\d+)\/(\d+), (\d+):(\d+)/.exec(f.format(x)).map(Number);
    return new Date(Y, Mo - 1, D, H, Mi).getTime();
  };
  const own = new Date(at.getTime() * 2 - there(at));
  const iso = own.toLocaleDateString("sv");
  return [fromIso(iso), own.getHours() + own.getMinutes() / 60];
}
const clock = (s) => +s.slice(0, 2) + +s.slice(3, 5) / 60;
/** When an event is to be, from what the line says and, for one that moves, from when it is. */
function when(at, e) {
  let day = at.day ? fromIso(at.day) : (e?.day ?? TODAY);
  let s = at.start ? clock(at.start) : e ? e.s : 0;
  const len =
    at.start && at.end ? (clock(at.end) - clock(at.start) + 24) % 24 || 1 : e ? e.e - e.s : 1;
  if (at.start) [day, s] = here(day, s, at.zone);
  return { day, s, len, all: !at.start && (!e || e.all) ? 1 : 0 };
}
const says = (w) => `${wd(w.day)} ${short(w.day)}${w.all ? "" : `, ${hm(w.s)}`}`;
/** What came of a line that asks for a change. */
async function ordered(line, r) {
  if (r.result === "nothing") return sorry(line, r.why);
  if (r.result === "proposed") {
    const { entries, offer, dropped } = r.proposed;
    return put({
      busy: "",
      note: dropped ? "PM left something out: it isn’t possible, or it is like that already." : "",
      pend: { kind: "changes", said: line, entries, offer, held: {} },
    });
  }
  if (r.result === "which")
    return put({ busy: "", pend: { kind: "which", said: line, options: r.options } });
  if (r.result === "new_event")
    return put({
      busy: "",
      pend: { kind: "add", said: line, title: r.title, at: when(r.at), lost: r.at.zone_unread },
    });
  const found = [];
  for (const raw of r.events) {
    const n = fromIso(raw.all_day ? raw.start : new Date(raw.start).toLocaleDateString("sv"));
    await wantDays(n, n);
    const e = E1(raw.id);
    if (e) found.push({ id: e.id, name: e.n, was: says(e), at: when(r.at, e) });
  }
  if (!found.length) return sorry(line, "PM can’t find that event any more.");
  put({ busy: "", pend: { kind: "move", said: line, found, lost: r.at.zone_unread } });
}

/** Say something to the assistant. */
export async function tellIt(words) {
  const line = words.trim();
  if (!line || S.as.busy || S.as.talk.running !== null) return;
  put({ txt: "", note: "", pend: null, busy: line });
  try {
    const r = await call("route_focus_input", { text: line });
    switch (r.kind) {
      case "change":
      case "resolve":
        return await ordered(
          line,
          await call("change_from_focus", { text: line, flag: r.flag ?? r.flag_id ?? null }),
        );
      case "about_pm":
        return await ask(line, "pm", r.idea);
      case "mail":
        return await mailFor(line);
      case "prefer":
        return put({ busy: "", pend: { kind: "prefer", said: line, draft: r.draft } });
      case "choose":
      case "look_up":
      case "both":
        return put({ busy: "", pend: { kind: "where", said: line } });
      case "edit":
        if (!r.project) return sorry(line, "Name the project, or open it under Projects.");
        await loadProjects();
        put({ busy: "" });
        return app.press(`Project:${to(r.project)}`);
      case "unclear":
        return put({ busy: "", pend: { kind: "where", said: line, unsure: 1 } });
      default:
        return await ask(line);
    }
  } catch (e) {
    sorry(line, why(e));
  }
}

// --- a mail -------------------------------------------------------------------------------------------

async function mailFor(line) {
  const r = await call("mail_for_words", { words: line });
  put({ busy: "" });
  if (r.about || r.to.length) return startMail(line, r);
  put({ pend: { kind: "whom", said: line, people: r.pick } });
}
async function startMail(line, { about, to: list }) {
  put({ pend: null });
  await draftFor(about ? "reply" : "new", { about, with: list.length ? { to: list } : undefined });
  if (S.scr !== "Write") return;
  S.help = { txt: line, busy: 0, said: "", of: S.draft.id };
  if (boxOfDraft()?.assistant) return DO.helpwrite();
  app.press("Help");
}
const boxOfDraft = () =>
  S.accounts.map((k) => S.mailOf(k)).find((m) => m?.source_id === S.draft?.source_id);

M.Help = (L, S) => {
  const H = S.help,
    box = boxOfDraft(),
    t = L.t;
  return [
    "Help with this mail",
    d(
      "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 12px",
      box?.assistant
        ? `<label><span style="${HID}">What it should say</span><textarea id="helpwords" data-in="help.txt" data-grow rows="2" autocapitalize="sentences" placeholder="What should it say, or what should change?" style="display: block; width: 100%; box-sizing: border-box; resize: none; overflow: hidden; padding: 12px 13px; border: 2px solid ${t.accent}; border-radius: ${L.r14}; background: none; outline: none; font: inherit; font-size: 17px; color: ${t.ink}">${esc(H.txt)}</textarea></label>` +
            (H.said ? p(`font-size: 14px; color: ${t.st_due}`, esc(H.said)) : "") +
            btn(L, H.busy ? "!helpstop" : "!helpwrite", H.busy ? "Stop" : "Write it", {
              i: H.busy ? "stop" : "spark",
              h: 48,
            })
        : p(
            `font-size: 15px; color: ${t.ink2}`,
            `To write for you, the assistant reads this mail and the ones before it, and gives them to ${esc(who())}. That is allowed for each account by itself.`,
          ) + btn(L, "!helpallow", "Allow it for this account", { h: 48 }),
    ),
  ];
};
export function startHelp() {
  if (S.help.of !== S.draft.id) S.help = { txt: "", busy: 0, said: "", of: S.draft.id };
  S.help.said = "";
  if (boxOfDraft()?.assistant) DO.focus("helpwords");
}

// --- the screen ------------------------------------------------------------------------------------------

const bubble = (L, x) =>
  d(
    `align-self: flex-end; max-width: 86%; margin-top: 16px; padding: 9px 14px; ${L.fill}; border-radius: ${L.r14}; font-weight: 500; overflow-wrap: anywhere`,
    `<span style="${HID}">You: </span>${esc(x)}`,
  );
const said = (L, html, extra = "") =>
  d(
    "align-self: stretch; margin-top: 8px; padding: 0 4px; font-size: 16px; line-height: 1.5; overflow-wrap: anywhere",
    html,
    extra,
  );
const row = (x) => d("margin-top: 10px; display: flex; flex-wrap: wrap; gap: 8px", x);
const yes = (L, go, words) => btn(L, go, words, { h: 44, px: 18 });
const no = (L, go, words) => btn(L, go, words, { k: "sec", h: 44, px: 18 });
const long2 = (L, go, words) =>
  btn(L, go, sp("white-space: normal; text-align: left; overflow-wrap: anywhere", words), {
    k: "sec",
    h: 44,
    px: 14,
    fs: 15,
    s: "max-width: 100%; padding-top: 6px; padding-bottom: 6px",
  });

/** What PM asks about the last line. */
function asks(L, P) {
  const q = (words, buttons) => said(L, words + row(buttons));
  if (P.kind === "changes") {
    const waits = P.entries.filter((x) => x.state === "proposed"),
      made = P.entries.filter((x) => x.state === "applied");
    return said(
      L,
      P.entries
        .map(
          (x) => d("margin-top: 6px", changeText(L, x)) + stopped(L, x, P.held[x.id], "!aschange"),
        )
        .join("") +
        row(
          waits.length
            ? yes(L, "!aschange:yes", waits.length > 1 ? "Yes, all" : "Yes") +
                no(L, "!aschange:no", "No")
            : made.length
              ? no(L, "!aschange:undo", "Undo")
              : "",
        ) +
        (P.offer && made.length
          ? d(
              "margin-top: 14px",
              p(`font-size: 14px; color: ${L.t.ink2}`, "For small things like this, from now on:") +
                row(no(L, "!assmall:1", "Don’t ask again") + no(L, "!assmall:0", "Ask every time")),
            )
          : ""),
    );
  }
  if (P.kind === "which")
    return q(
      "Which one do you mean?",
      P.options.map((o, i) => long2(L, `!aswhich:${i}`, esc(days(o.label)))).join("") +
        no(L, "!asno", "None of these"),
    );
  if (P.kind === "whom")
    return q(
      "Who is it for?",
      P.people
        .map((x, i) =>
          long2(L, `!aswhom:${i}`, esc(x.name ? `${x.name}, ${x.address}` : x.address)),
        )
        .join("") + no(L, "!asno", "Nobody of these"),
    );
  const lost = P.lost
    ? "<br>PM can’t tell which time zone you mean, so this is your own clock."
    : "";
  if (P.kind === "add")
    return q(
      `New event <b>${esc(P.title)}</b>, ${says(P.at)}. You look at it before it is saved.${lost}`,
      yes(L, "!asadd", "Open it") + no(L, "!asno", "No"),
    );
  if (P.kind === "move" && P.found.length > 1)
    return q(
      "Which event do you mean?",
      P.found.map((e, i) => long2(L, `!aspick:${i}`, `${esc(e.name)}, ${e.was}`)).join("") +
        no(L, "!asno", "None of these"),
    );
  if (P.kind === "move") {
    const [e] = P.found;
    return q(
      `Move <b>${esc(e.name)}</b> from ${e.was} to ${says(e.at)}?${lost}`,
      yes(L, "!asmove", "Move it") + no(L, "!asno", "No"),
    );
  }
  if (P.kind === "prefer") {
    const x = P.draft;
    return q(
      `Remember: <b>“${esc(x.value)}”</b>${[x.project_name && `, for ${x.project_name}`, x.condition && `, when ${x.condition}`, x.ends_on && `, until ${days(x.ends_on)}`].filter(Boolean).map(esc).join("")}`,
      yes(L, "!askeep", "Save") + no(L, "!asno", "No"),
    );
  }
  return q(
    P.unsure
      ? "PM isn’t sure what to do with that. Should it look in your own things, or do you want to search the web?"
      : "Where should PM look? A web search gets exactly this line.",
    yes(L, "!asown", "In PM") + no(L, "!asweb", "Search the web"),
  );
}
/** Why a change didn't go through. */
export const stopped = (L, x, o, go) =>
  !o
    ? ""
    : o.result === "changed"
      ? d(
          `margin-top: 6px; color: ${L.t.st_due}`,
          "It has changed since, so nothing was done." +
            facts(o.since)
              .map((f) => `<br>${esc(f)}`)
              .join("") +
            row(no(L, `${go}:${x.state === "applied" ? "undo" : "yes"}:1`, "Do it anyway")),
        )
      : d(
          `margin-top: 6px; color: ${L.t.st_due}`,
          o.result === "refused" ? esc(o.why) : "This one is taken back in the calendar.",
        );

V.Talk = (L, S) => {
  const A = S.as,
    t = L.t,
    busy = A.busy || A.talk.running !== null;
  const past = A.talk.exchanges.slice(0, A.allTalk ? 60 : SHOWN).reverse();
  const none = !past.length && !busy && !A.pend && !A.note;
  const body = none
    ? d(
        "margin: auto 0; padding: 0 8px; text-align: center",
        sp("display: inline-block", ic("spark", 34)) +
          p(
            `margin-top: 10px; font-family: ${t.head}; font-size: 24px; line-height: 1.2; font-weight: 600`,
            "Ask about your own things, or say what to do",
          ) +
          d(
            "margin-top: 16px; display: flex; flex-direction: column; gap: 8px; align-items: center",
            [
              "What should I do first today?",
              "Move my next meeting to tomorrow",
              "Who waits for a reply?",
            ]
              .map((x) => long2(L, `!astry:${x}`, x))
              .join(""),
          ),
      )
    : past
        .map((x, i) => {
          const gap = i ? Date.parse(x.asked_at) - Date.parse(past[i - 1].asked_at) : Infinity;
          return d(
            "display: flex; flex-direction: column",
            (gap > 36e5
              ? p(
                  `margin-top: 18px; text-align: center; font-size: 13px; color: ${t.ink3}`,
                  stamp(x.asked_at),
                )
              : "") +
              bubble(L, x.question) +
              said(L, answer(L, x.answer)) +
              (x.model
                ? p(
                    `margin: 4px 0 0 4px; font-size: 12px; color: ${t.ink3}; overflow-wrap: anywhere`,
                    esc(from(x)),
                  )
                : ""),
            `data-key="x${x.id}"`,
          );
        })
        .join("") +
      (busy
        ? bubble(L, A.busy || A.talk.running) +
          said(
            L,
            A.words ? answer(L, soFar(A.words)) : sp(`color: ${t.ink3}`, "Looking in PM"),
            'aria-busy="true"',
          )
        : A.pend
          ? bubble(L, A.pend.said) + asks(L, A.pend)
          : "") +
      (A.note ? said(L, sp(`color: ${t.st_due}`, esc(A.note)), 'role="status"') : "");
  return full(
    L,
    top(L, "PM’s assistant", ib(L, "TalkMore", "more", "More", { z: 24 })) +
      // The newest stays in sight, unless somebody reads further up.
      scr(
        "display: flex; flex-direction: column-reverse; padding: 0 16px 14px",
        d(
          `flex: none; display: flex; flex-direction: column${none ? "; min-height: 100%" : ""}`,
          body,
          'role="log" aria-label="What you asked"',
        ),
      ) +
      (usable()
        ? bottom(
            L,
            "padding: 7px 10px 10px; gap: 8px; align-items: flex-end",
            `<label style="flex: 1; min-width: 0"><span style="${HID}">Ask, or say what to do</span><textarea id="astxt" data-in="as.txt" data-grow data-enter="assend" rows="1" autocapitalize="sentences" enterkeyhint="send" placeholder="Ask, or say what to do" style="display: block; width: 100%; max-height: 150px; box-sizing: border-box; resize: none; padding: 12px 14px; border: 1.5px solid ${L.t.ink4}; border-radius: ${L.r14}; background: ${t.bg}; outline: none; font: inherit; font-size: 16px; line-height: 1.35; color: ${t.ink}">${esc(A.txt)}</textarea></label>` +
              (busy
                ? btn(L, "!asstop", "", { i: "stop", h: 46, px: 13, k: "sec", label: "Stop" })
                : A.txt.trim()
                  ? btn(L, "!assend", "", { i: "send", h: 46, px: 13, label: "Send" })
                  : mic(L, "Speak:ask", "Speak instead")),
          )
        : d(
            "flex: none; padding: 8px 16px 14px",
            btn(
              L,
              A.sw?.on ? "Ai" : "Assistant",
              A.sw?.on ? "Choose where it gets its AI" : "Turn the assistant on",
              { h: 48, s: "width: 100%" },
            ),
          )),
  );
};
const usable = () => S.as.sw?.on && S.as.ai;
M.TalkMore = (L) => [
  "PM’s assistant",
  act(L, "!asfresh", ROW, ic("plus", 23) + "Start with something new") +
    act(L, "Changed", ROW, ic("undo", 23) + "What it changed") +
    act(L, "Assistant", ROW, ic("set", 23) + "Its settings") +
    act(L, "!asclear", ROW, ic("trash", 23) + "Clear all questions and answers"),
];

/** The way to it on Focus: a field that isn't one yet, and the microphone. */
export const askRow = (L) =>
  !S.as.sw?.on
    ? ""
    : d(
        "margin: 10px 0 2px; display: flex; gap: 8px",
        act(
          L,
          "Talk:type",
          `flex: 1; min-width: 0; min-height: 46px; padding: 0 14px; display: flex; align-items: center; gap: 10px; border: 1.5px solid ${L.t.ink4}; border-radius: ${L.r14}; color: ${L.t.ink2}; font-size: 16px`,
          ic("spark", 20) +
            sp(
              ELL,
              S.as.busy || S.as.talk.running !== null ? "Looking in PM" : "Ask, or say what to do",
            ),
        ) + (usable() ? mic(L, "Speak:ask", "Ask by speaking") : ""),
      );

// --- the day's plan, on Focus ---------------------------------------------------------------------------

const FINDING = {
  clash: "Clash",
  quiet: "Gone quiet",
  gap: "Gap",
  overload: "Too much",
  resolved: "Settled",
};
export function planRows(L, sec) {
  const A = S.as,
    plan = A.plan?.plan;
  if (!A.sw?.on || !usable()) return "";
  const waits = A.waits?.length
    ? act(
        L,
        "Changed",
        `min-height: 44px; font-size: 15px; font-weight: 600; color: ${L.t.accent_text}`,
        `${A.waits.length} suggested change${A.waits.length > 1 ? "s" : ""}`,
      )
    : "";
  if (!plan?.current)
    return A.planning
      ? sec("Your plan") + p(`color: ${L.t.ink3}`, "PM is planning your day")
      : waits;
  const all = [...plan.focus, ...plan.findings, ...plan.questions];
  const some = A.allPlan ? all : all.slice(0, 4);
  return (
    sec("Your plan", "Plan", `${stamp(plan.made_at)}${ic("right", 15, 2.2)}`) +
    some
      .map((x, i) => {
        const go = x.about.map((a) => leadsTo(a.href)).find(Boolean);
        const inner =
          sp(
            `flex: none; min-width: 20px; font-weight: 700; font-family: ${L.t.num}; color: ${L.t.accent_text}`,
            i < plan.focus.length ? String(i + 1) : ic("spark", 16),
          ) +
          d(
            `flex: 1; min-width: 0; text-align: left; line-height: 1.35; overflow-wrap: anywhere${x.over ? "; opacity: 0.72; text-decoration: line-through" : ""}`,
            d(
              "font-weight: 600",
              (x.finding ? `${FINDING[x.finding]}: ` : "") + esc(days(x.text)),
            ) + (x.why ? d(`font-size: 14px; color: ${L.t.ink3}`, esc(days(x.why))) : ""),
          );
        const s =
          "width: 100%; min-height: 46px; padding: 5px 0; display: flex; align-items: baseline; gap: 10px";
        return go ? act(L, esc(go), s, inner) : d(s, inner);
      })
      .join("") +
    (all.length > some.length
      ? act(
          L,
          "!allplan",
          `min-height: 40px; font-size: 14px; font-weight: 600; color: ${L.t.accent_text}`,
          `Show ${all.length - some.length} more`,
        )
      : "") +
    waits
  );
}

V.Changed = (L, S) => {
  const log = S.as.log,
    waits = S.as.waits ?? [];
  const one = (x, i, from) =>
    d(
      `padding: 10px 0; border-bottom: 1px solid ${L.line}; display: flex; align-items: center; gap: 10px`,
      d(
        "flex: 1; min-width: 0",
        changeText(L, x) +
          d(
            `margin-top: 2px; font-size: 13px; color: ${L.t.ink3}; overflow-wrap: anywhere`,
            `${stamp(x.at)}${x.said ? `, “${esc(x.said)}”` : ""}`,
          ) +
          stopped(L, x, S.as.held?.[x.id], `!logged:${from}:${i}`),
      ) +
        (x.state === "proposed"
          ? d(
              "flex: none; display: flex; flex-direction: column; gap: 6px",
              btn(L, `!logged:${from}:${i}:yes:0`, "Yes", { h: 44, px: 16 }) +
                btn(L, `!logged:${from}:${i}:no:0`, "No", { k: "sec", h: 44, px: 16 }),
            )
          : x.state === "applied" && !["move_event", "add_event"].includes(x.change.kind)
            ? btn(L, `!logged:${from}:${i}:undo:0`, "Undo", { k: "sec", h: 44, px: 14 })
            : ""),
      `data-key="c${x.id}"`,
    );
  return full(
    L,
    top(L, "What it changed") +
      scr(
        "padding: 0 16px 24px",
        (waits.length
          ? d("padding: 8px 0 2px", h2(L, "Waits for your yes")) +
            waits.map((x, i) => one(x, i, "waits")).join("")
          : "") +
          (log
            ? log.entries.length
              ? (waits.length ? d("padding: 16px 0 2px", h2(L, "Done")) : "") +
                log.entries.map((x, i) => one(x, i, "log")).join("")
              : waits.length
                ? ""
                : p(
                    `padding: 14px 0; color: ${L.t.ink3}`,
                    "Nothing yet. What it changes for you stands here, and each can be undone.",
                  )
            : ""),
      ),
  );
};
export async function openChanged() {
  S.as.held = {};
  const [log] = await Promise.all([call("assistant_log", { skip: 0, most: 50 }), loadPlan()]);
  S.as.log = { ...log, entries: log.entries.filter((x) => x.state !== "proposed") };
  app.draw();
}

M.Plan = (L, S) => {
  const A = S.as.plan,
    t = L.t;
  if (!A) return ["Plan of the day", p("padding: 4px 20px 0", "One moment")];
  const cost = A.estimate;
  const usd = (x) => (x < 0.01 ? "less than 1 cent" : `$${x.toFixed(2)}`);
  return [
    "Plan of the day",
    scr(
      "padding: 4px 20px 0; display: flex; flex-direction: column; gap: 14px",
      p(
        "",
        `PM gives ${esc(who())} your calendar, tasks and projects, and it says what matters today, what clashes and what has gone quiet. After the first time it does so each morning by itself, when PM is running.`,
      ) +
        (cost && S.as.paid
          ? p(
              `font-size: 14px; color: ${t.ink3}`,
              `${cost.usd === null ? "PM knows no price for this model." : `About ${usd(cost.usd)} each time.`} This month so far: ${usd(A.spent_usd)}.`,
            )
          : "") +
        (A.error ? p(`color: ${t.st_due}`, esc(why(A.error))) : "") +
        d(
          "display: flex; align-items: center; justify-content: space-between; gap: 10px",
          sp("font-weight: 600", `From ${hm(A.hour)}`) +
            d(
              "display: flex; gap: 8px",
              ib(L, `!planhour:${A.hour - 1}`, "minus", "An hour earlier", { z: 22 }) +
                ib(L, `!planhour:${A.hour + 1}`, "plus", "An hour later", { z: 22 }),
            ),
        ) +
        btn(
          L,
          "!plan",
          S.as.planning ? "PM is planning" : A.plan?.current ? "Plan it again" : "Plan my day",
          { i: "spark", h: 50 },
        ),
    ),
  ];
};

Object.assign(DO, {
  assend: () => void tellIt(S.as.txt),
  astry: (x) => void tellIt(x),
  asno() {
    S.as.pend = null;
  },
  asstop: () => call("stop_focus_answer"),
  async aschange(what, anyway) {
    const P = S.as.pend;
    const mine = P.entries.filter((x) =>
      anyway ? P.held[x.id] : x.state === (what === "undo" ? "applied" : "proposed"),
    );
    P.held = await decide(mine, what, !!+(anyway ?? 0));
    if (what === "no") S.as.pend = null;
  },
  async assmall(atOnce) {
    S.as.sw = await call("set_assistant_small", { atOnce: !!+atOnce });
    S.as.pend.offer = false;
  },
  async aswhich(i) {
    const { said, options } = S.as.pend;
    put({ pend: null, busy: said });
    try {
      await ordered(
        said,
        await call("pick_focus_change", { text: said, draft: options[+i].draft }),
      );
    } catch (e) {
      sorry(said, why(e));
    }
  },
  aswhom(i) {
    const { said, people } = S.as.pend;
    return startMail(said, { about: null, to: [people[+i]] });
  },
  asadd() {
    const { title, at } = S.as.pend;
    S.as.pend = null;
    const { day, s, len, all } = at;
    return app.newEvent({
      txt: title,
      day,
      s,
      len,
      all,
      over: { day, ...(all ? {} : { s, len }) },
    });
  },
  aspick(i) {
    const P = S.as.pend;
    P.found = [P.found[+i]];
  },
  async asmove() {
    const [{ id, at }] = S.as.pend.found;
    S.as.pend = null;
    const e = E1(id);
    if (!e) return app.say("It isn’t in the calendar any more", { icon: "x" });
    // A whole day, and an event of somebody else's, is changed where all of it can be seen.
    if (e.all || at.all || e.raw.edit_block || !editable(calendarOf(e.cal)))
      return app.leave("Event", id);
    await move(e, at.day, at.s, at.len);
  },
  async askeep() {
    const { scope, entity_id, condition, value, ends_on } = S.as.pend.draft;
    await call("add_preference", { scope, entityId: entity_id, condition, value, endsOn: ends_on });
    S.as.pend = null;
    app.say("PM keeps that in mind");
  },
  asown() {
    const { said } = S.as.pend;
    S.as.pend = null;
    return void ask(said);
  },
  asweb() {
    const { said } = S.as.pend;
    S.as.pend = null;
    return phone("open", { url: `https://duckduckgo.com/?q=${encodeURIComponent(said)}` });
  },
  async asfresh() {
    S.sheet = null;
    S.as.note = "";
    S.as.pend = null;
    S.as.talk = await call("put_focus_answer_away");
    app.say("Your next question starts with something new");
  },
  async asclear() {
    S.sheet = null;
    S.as.note = "";
    S.as.pend = null;
    S.as.talk = await call("clear_focus_talk");
  },
  async toevent(id) {
    if (!E1(id)) await wantDays(TODAY - 60, TODAY + 120);
    if (E1(id)) return app.leave("Event", id);
    app.say("That event isn’t on this phone", { icon: "x" });
  },
  async toperson(uid) {
    const all =
      S.people ?? (await call("list_people", { filter: "All", query: null, sort: "First" }));
    const x = all.find((y) => y.uid === uid);
    return x ? app.go("Person", x.id) : app.say("That contact isn’t here any more", { icon: "x" });
  },
  allplan() {
    S.as.allPlan = 1;
  },
  async planhour(h) {
    const A = S.as.plan;
    S.as.plan = await call("set_assistant_plan", {
      hour: (+h + 24) % 24,
      limitUsd: A.limit_usd,
      mail: A.mail,
    });
  },
  async plan() {
    if (S.as.planning) return;
    put({ planning: 1 });
    S.sheet = null;
    app.say("PM is planning your day", { icon: "spark" });
    try {
      S.as.plan = await call("plan_the_day");
      if (S.as.plan.error) app.say(why(S.as.plan.error), { icon: "x" });
    } finally {
      put({ planning: 0 });
    }
    await loadPlan();
  },
  async logged(from, i, what, anyway) {
    const x = from === "waits" ? S.as.waits[+i] : S.as.log.entries[+i];
    const held = await decide([x], what, !!+anyway);
    S.as.held = { ...S.as.held, ...held };
    if (x.state !== "proposed") await openChanged();
    S.as.held = held;
  },
  async helpallow() {
    await call("let_assistant_read_mail", { sourceId: S.draft.source_id, reads: true });
    boxOfDraft().assistant = true;
    if (S.help.txt) return DO.helpwrite();
    DO.focus("helpwords");
  },
  helpstop: () => call("stop_mail_writing"),
  async helpwrite() {
    const H = S.help,
      D = S.draft,
      words = H.txt.trim();
    if (!words) return app.say("Say what it should say first", { icon: "text" });
    H.busy = 1;
    H.said = "";
    S.sheet = ["Help", ""];
    app.draw();
    try {
      await keepDraft(true);
      const r = await call("help_write_mail", { id: D.id, words });
      H.busy = 0;
      if (!r || S.draft !== D) return;
      const was = { text: D.text, subject: D.subject };
      D.text = r.text;
      if (r.subject && !D.subject) D.subject = r.subject;
      S.sheet = null;
      await keepDraft(true);
      const check = [r.missing, r.unsaid.length && `Check ${r.unsaid.join(", ")}`].filter(Boolean);
      app.say(check.join(". ") || "Written. Read it before you send it", {
        icon: "spark",
        act: "Undo",
        then() {
          Object.assign(D, was);
          keepDraft(true);
          app.draw();
        },
      });
    } catch (e) {
      H.busy = 0;
      H.said = why(e);
    }
  },
});
