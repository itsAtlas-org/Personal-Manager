// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Pinboard: quick notes, typed or spoken, in folders if one likes. It is the computer's board
// (src-tauri/src/phone/board.rs), which a link keeps the same on both.
import { mix, rgba, esc, d, sp, p, ELL, ic, act, ib, btn, scr, full } from "./look.js";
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
  top,
  bottom,
  mic,
  field,
} from "./parts.js";
import {
  TODAY,
  dayOf,
  fromIso,
  hm,
  hourOf,
  label,
  moment,
  mondayOf,
  short as dayMonth,
  stamp,
  wd,
  year,
} from "./days.js";
import { call, phone, why } from "./engine.js";
import { marginLine, keepDraft } from "./mail.js";
import { newEvent } from "./calendar.js";
import { addTask, taskRow } from "./focus.js";
import { lines } from "./cards.js";
import { listener, sentence } from "./words.js";
import { guess } from "./read.js";
import { tellIt } from "./talk.js";
import { S, app, byPlace, keepNote, dropNote, noteName, proven, remindAll } from "./store.js";
import { WAVE, heardLevel } from "./wave.js";

const N1 = (id) => S.notes.find((n) => n.id === id);
const fresh = () => S.notes.filter((n) => n.fresh);
/**
 * Spoken while PM was locked, by whoever held the phone, or in a voice that PM doesn't know: no other device hears
 * of it until it is confirmed.
 */
const confirmed = (n) => {
  delete n.wait;
  delete n.whose;
  keepNote(n, true, true);
};
/** Why it waits. */
const doubt = (n) =>
  ({
    other: "This doesn’t sound like you",
    mixed: "Somebody else may be heard in this",
    short: "Too short to tell whose voice it is",
    unsure: "PM isn’t sure whose voice this is",
  })[n.whose] ?? "Spoken while PM was locked";
const inside = (id) => S.notes.filter((n) => n.in === id);
/** A card that is a look at something else: a project's tasks or dates. Its words aren't written here. */
const shows = (n) => n.k === "dates" || n.k === "tasks" || n.k === "other";
const tasksOf = (n) => S.tasks.filter((x) => !n.project || x.project === n.project);
const dated = ([iso, what]) => {
  const n = iso ? fromIso(iso) : TODAY;
  return [iso ? dayMonth(n) + (year(n) === year(TODAY) ? "" : ` ${year(n)}`) : "", what];
};
/** Five of them for a card, from the next one on. */
const soon = (dates) => {
  const next = dates.findIndex(([iso]) => iso && fromIso(iso) >= TODAY);
  return dates.slice(Math.max(0, Math.min(next < 0 ? 1e9 : next, dates.length - 5)));
};
const words = (n) =>
  n.k === "list"
    ? n.items.map((x) => x[0]).join(", ")
    : n.k === "dates"
      ? n.dates.map((x) => dated(x).filter(Boolean).join(" ")).join("\n")
      : (n.txt ?? "");
export const noteWords = (n) => [n.h, words(n)].filter(Boolean).join("\n");
const mid = (i) =>
  d(
    "flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 0 28px 24px; gap: 12px",
    i,
  );
const when = (ms) => {
  const at = new Date(ms),
    n = dayOf(at);
  return `${n === TODAY ? "today" : n === TODAY + 1 ? "tomorrow" : `${wd(n)} ${label(n)}`} at ${hm(hourOf(at))}`;
};

/* ── the board ── */
const box = (L, on, s) =>
  d(
    "display: flex; gap: 8px; align-items: flex-start",
    sp(
      `flex: none; margin-top: 3px; width: 16px; height: 16px; box-sizing: border-box; border: 1.5px solid currentColor; border-radius: ${["front", "strip", "plain"].includes(L.b) ? "0" : "5px"}; display: flex; align-items: center; justify-content: center`,
      on ? ic("check", 12, 3.2) : "",
    ) +
      sp(
        `min-width: 0; overflow-wrap: anywhere${on ? "; opacity: 0.72; text-decoration: line-through" : ""}`,
        s,
      ),
  );
const PIN = {
  sage: "#1e7c4e",
  coral: "#c52a45",
  amber: "#8e5f16",
  stone: "#5f6470",
  teal: "#2a6bb0",
  none: null,
};
const short = (s) => (s.length > 260 ? s.slice(0, 250).trimEnd() + "…" : s);
const noteText = (L, n) =>
  n.k === "list"
    ? [...n.items]
        .sort((a, b) => a[1] - b[1])
        .slice(0, 5)
        .map(([s, o]) => box(L, o, esc(s)))
        .join("") +
      (n.items.length > 5 ? d("font-size: 13px; opacity: 0.8", `${n.items.length - 5} more`) : "")
    : n.k === "tasks"
      ? more(
          tasksOf(n).map((x) => box(L, x.done, esc(x.t))),
          "No tasks",
        )
      : n.k === "dates"
        ? more(
            soon(n.dates).map((x) => {
              const [day, what] = dated(x);
              return d(
                "display: flex; gap: 8px",
                sp(`flex: none; font-family: ${L.t.num}; opacity: 0.8`, day) +
                  sp("min-width: 0; overflow-wrap: anywhere", esc(what)),
              );
            }),
            "No dates",
          )
        : lines(short(n.txt ?? ""))
            .map(([sign, s]) =>
              sign === "box" || sign === "done"
                ? box(L, sign === "done", esc(s))
                : d(`min-height: 1.38em${sign === "head" ? "; font-weight: 700" : ""}`, esc(s)),
            )
            .join("");
/** The first five of them, and how many more there are. */
const more = (all, none) =>
  all.slice(0, 5).join("") +
    (all.length > 5 ? d("font-size: 13px; opacity: 0.8", `${all.length - 5} more`) : "") ||
  sp("opacity: 0.7", none);
const noteCard = (L, n) => {
  const t = L.t,
    dk = L.mode === "dark",
    ink = dk ? "#ececec" : "#161616",
    base = dk ? "#161616" : "#f5f5f5",
    col = PIN[n.c],
    bg = col ? mix(base, col, dk ? 0.17 : 0.14) : base,
    edge = col ? (dk ? mix(col, "#ffffff", 0.35) : col) : ink,
    b = L.b;
  const tape = (c) =>
    sp(
      `position: absolute; top: -4px; left: 50%; width: 52px; height: 9px; margin-left: -26px; background: ${c}`,
    );
  const st = {
    daybook: `background: ${bg}; border-radius: 13px; padding: 12px 12px 9px`,
    front: `background: ${bg}; border: 1px solid ${t.ink}; border-top: 4px solid ${edge}; padding: 8px 10px`,
    strip: `background: ${bg}; border-radius: 3px; box-shadow: inset 8px 0 0 ${edge}, 0 1px 0 rgba(0,0,0,0.3); padding: 9px 10px 8px 17px`,
    sky: `background: ${rgba(bg, 0.9)}; border-radius: 17px; padding: 11px 12px 9px; box-shadow: inset 0 0 0 1px rgba(255,255,255,${dk ? 0.14 : 0.6}), 0 10px 24px -8px rgba(28,48,96,0.3)`,
    plain: `background: ${bg}; border-top: 3px solid ${edge}; padding: 8px 10px`,
    poster: `background: ${bg}; border-radius: 6px; padding: 10px 11px 9px`,
    margin: `background: ${bg}; border-radius: 2px; padding: 12px 11px 8px; box-shadow: 0 8px 14px rgba(20,20,40,0.16)`,
  }[b];
  const f = n.k === "folder",
    c = f ? inside(n.id).length : 0;
  return act(
    L,
    "Note:" + n.id,
    `position: relative; display: block; width: 100%; overflow-wrap: anywhere; color: ${ink}; ${st}${S.lift === n.id ? "; opacity: 0.25" : ""}`,
    (b === "daybook" ? tape(t.hot) : b === "margin" ? tape(rgba("#8a8f9c", 0.55)) : "") +
      d(
        "display: flex; flex-direction: column; gap: 6px",
        (n.h || f || shows(n)
          ? d(
              `display: flex; align-items: center; gap: 8px; font-family: ${t.head}; font-weight: ${b === "front" || b === "plain" ? 500 : b === "poster" ? 800 : 700}; font-size: ${b === "front" ? 19 : 16.5}px; line-height: 1.2`,
              (f ? ic("folder", 22) : "") + esc(f ? n.h || "A folder" : n.h || noteName(n)),
            )
          : "") +
          (f
            ? ""
            : d(
                `display: flex; flex-direction: column; gap: 5px; font-size: ${n.h ? 14.5 : 15}px; line-height: 1.38`,
                (n.k === "text" && !n.txt ? "" : noteText(L, n)) ||
                  (n.h ? "" : sp("opacity: 0.7", "Empty")),
              )) +
          d(
            `display: flex; align-items: center; justify-content: space-between; margin-top: 1px; font-size: 12px; opacity: 0.86; font-family: ${t.num}`,
            (f ? `${c} note${c === 1 ? "" : "s"}` : shows(n) ? "" : stamp(n.at)) +
              sp(
                "display: flex; gap: 5px",
                (n.rem > Date.now() ? ic("bell", 15, 2) : "") +
                  (n.wait ? ic("lock", 15, 2) : "") +
                  (n.mic ? ic("mic", 15, 2) : ""),
              ),
          ),
      ),
    esc(noteName(n)),
    `data-key="${n.id}" data-card`,
  );
};
const board = (L, ns) => {
  const flat = ["front", "plain"].includes(L.b);
  const N = view.wide ? 3 : 2,
    col = [...Array(N)].map(() => []),
    h = Array(N).fill(0);
  for (const n of ns) {
    const i = h.indexOf(Math.min(...h));
    col[i].push(n);
    h[i] +=
      70 +
      (n.k === "list"
        ? Math.min(5, n.items.length) * 26
        : shows(n)
          ? Math.min(5, (n.dates ?? tasksOf(n)).length || 1) * 26
          : n.k === "folder"
            ? 0
            : Math.ceil(short(n.txt ?? "").length / 22) * 23) +
      (n.h ? 20 : 0);
  }
  return d(
    `display: grid; grid-template-columns: repeat(${N}, minmax(0, 1fr)); gap: ${flat ? 14 : L.b === "margin" ? 12 : 8}px; align-items: start; padding-top: 4px`,
    col
      .map((c) =>
        d(
          `display: flex; flex-direction: column; gap: ${flat ? 4 : L.b === "margin" ? 14 : 8}px; min-width: 0`,
          c.map((n) => noteCard(L, n)).join(""),
        ),
      )
      .join(""),
  );
};
const pads = (L) => {
  const flat = ["front", "plain"].includes(L.b);
  return [flat ? 14 : 10, L.b === "margin" ? MG : flat ? 14 : 10];
};
V.Notes = (L, S) => {
  const t = L.t,
    c = L.paper,
    k = fresh().length,
    [r, l] = pads(L);
  const bar = {
    daybook: `background: ${t.accent_soft}; color: ${t.accent_text}; border-radius: 16px`,
    front: `border-top: 3px solid ${t.ink}; border-bottom: 1px solid ${t.ink}`,
    strip: `background: ${c.bg}; color: ${c.ink}; border-radius: 3px; box-shadow: inset 10px 0 0 ${t.hot}; padding-left: 22px`,
    sky: `${L.glass}; color: ${c.ink}; border-radius: 99px`,
    plain: `background: ${t.surface}`,
    poster: `background: ${t.block1}; color: ${t.block1_ink}; border-radius: 6px`,
    margin: `border: 1.5px solid ${t.ink4}; background: ${t.bg}; border-radius: 14px 5px 12px 4px/5px 12px 4px 14px`,
  }[L.b];
  return tabbed(
    L,
    S,
    "Pinboard",
    marginLine(L) +
      head(L, h1(L, "Pinboard"), tools(L, S, ["!newnote", "plus", "New note"])) +
      (k
        ? d(
            `flex: none; padding: 0 ${r}px 8px ${l}px`,
            act(
              L,
              "Sort",
              `width: 100%; min-height: 44px; padding: 0 14px; display: flex; align-items: center; gap: 12px; font-weight: 600; ${bar}`,
              ic("spark", 22) +
                sp("flex: 1", `Sort ${k} new note${k > 1 ? "s" : ""}`) +
                ic("right", 20, 2),
            ),
          )
        : "") +
      (S.notes.length
        ? scr(
            `padding: 0 ${r}px ${END(L)}px ${l}px${FADE(L)}`,
            board(
              L,
              S.notes.filter((n) => !n.in || !N1(n.in)),
            ),
          )
        : mid(
            d(`color: ${t.ink3}`, ic("board", 56, 1.4)) +
              h2(L, "Nothing pinned yet") +
              btn(L, "!newnote", "Write a note", { k: "tint", i: "plus" }),
          )),
  );
};

/* ── one note ── */
V.Note = (L, S) => {
  const t = L.t,
    n = N1(S.arg),
    z = "width: 46px; height: 46px",
    f = L.ftc;
  if (!n) return full(L, d("flex: none; padding: 0 8px", ib(L, "back", "left", "Back", { z: 26 })));
  const ck = ([s, on], i) =>
    d(
      "min-height: 44px; display: flex; align-items: center; gap: 13px; font-size: 17px",
      `<input class="ck" type="checkbox" data-tick="${n.id}:${i}" aria-label="${esc(s)}"${on ? " checked" : ""}><textarea id="it${i}" rows="1" data-grow data-item="${n.id}:${i}" data-enter="!additem" aria-label="Line ${i + 1}" autocapitalize="sentences" style="flex: 1; min-width: 0; border: 0; background: none; outline: none; resize: none; overflow: hidden; padding: 0; font: inherit; line-height: 1.35; color: inherit${on ? "; opacity: 0.72; text-decoration: line-through" : ""}">${esc(s)}</textarea>` +
        ib(L, `!noitem:${i}`, "x", "Take this line out", { z: 17, c: t.ink3, s: "width: 34px" }),
      `data-key="i${i}"`,
    );
  const it = (n.items ?? []).map((x, i) => [x, i]);
  const done = it.filter(([x]) => x[1]);
  const T = `<label><span style="${HID}">Title</span><input id="nh" data-in="note.h" autocapitalize="sentences" placeholder="${shows(n) ? esc(noteName({ ...n, h: "" })) : "Title"}" value="${esc(n.h ?? "")}" style="width: 100%; border: 0; background: none; outline: none; padding: 0; margin: 0 0 6px; ${L.h1}; font-size: 26px"></label>`;
  const say =
    n.rem > Date.now()
      ? d(
          `margin-top: 18px; font-size: 14px; color: ${t.ink3}; display: flex; align-items: center; gap: 8px`,
          ic("bell", 18) + `Reminds you ${when(n.rem)}`,
        )
      : "";
  const topbar = d(
    "flex: none; display: flex; align-items: center; padding: 0 10px 0 8px",
    ib(L, "back", "left", "Back to the Pinboard", { z: 26 }) +
      d("flex: 1") +
      (n.k === "folder" || shows(n) ? "" : ib(L, "!sharenote", "share", "Share")) +
      ib(L, "NoteMore", "more", "More"),
  );
  if (n.k === "folder")
    return full(
      L,
      topbar +
        scr("padding: 2px 10px 14px", d("padding: 0 6px", T) + board(L, inside(n.id))) +
        bottom(
          L,
          "justify-content: flex-end",
          btn(L, "!newnote:" + n.id, "New note here", { i: "plus", h: 48 }),
        ),
    );
  if (shows(n))
    return full(
      L,
      topbar +
        scr(
          "padding: 2px 16px 14px",
          T +
            (n.k === "tasks"
              ? tasksOf(n)
                  .map((x) => taskRow(L, x))
                  .join("") || p(`color: ${t.ink3}`, "No tasks are left here.")
              : n.dates
                ? n.dates
                    .map((x) => {
                      const [day, what] = dated(x);
                      return d(
                        "min-height: 44px; display: flex; align-items: center; gap: 14px; font-size: 16px",
                        sp(
                          `flex: none; min-width: 64px; font-family: ${t.num}; color: ${t.ink3}`,
                          day,
                        ) + sp("flex: 1; min-width: 0; overflow-wrap: anywhere", esc(what)),
                      );
                    })
                    .join("") || p(`color: ${t.ink3}`, "No dates are here yet.")
                : "") +
            (n.k === "tasks"
              ? ""
              : p(
                  `margin-top: 18px; font-size: 14px; color: ${t.ink3}`,
                  n.k === "dates"
                    ? "PM on your computer changes these dates."
                    : "PM on your computer shows this card.",
                )),
        ),
    );
  return full(
    L,
    topbar +
      scr(
        "padding: 2px 16px 14px",
        (n.wait
          ? d(
              `margin-bottom: 14px; padding: 12px 14px; ${L.fill}; border-radius: ${L.r14}`,
              p(
                "font-size: 15px; line-height: 1.4",
                `${doubt(n)}. It stays on this phone alone until you say that it is yours.`,
              ) +
                d(
                  "margin-top: 10px; display: flex; gap: 8px",
                  btn(L, "!mine", "It’s mine", { i: "check", h: 44 }) +
                    btn(L, "!notmine", "Throw it away", { k: "quiet", h: 44 }),
                ),
            )
          : "") +
          (n.h != null || n.k === "list" ? T : "") +
          (n.k === "list"
            ? it
                .filter(([x]) => !x[1])
                .map(([x, i]) => ck(x, i))
                .join("") +
              `<label data-key="add" style="min-height: 44px; display: flex; align-items: center; gap: 13px; font-size: 17px; color: ${t.ink3}">${ic("plus", 24, 2)}<span style="${HID}">Add</span><input id="add" data-enter="additem" type="text" autocapitalize="sentences" enterkeyhint="done" autocomplete="off" placeholder="Add" style="flex: 1; min-width: 0; border: 0; background: none; outline: none; font: inherit; color: ${t.ink}"></label>` +
              (done.length
                ? d(
                    `margin-top: 10px; padding-top: 10px; border-top: 1px solid ${L.line}`,
                    sp(`font-size: 14px; font-weight: 600; color: ${t.ink3}`, "Done") +
                      done.map(([x, i]) => ck(x, i)).join(""),
                  )
                : "")
            : `<label><span style="${HID}">The note</span><textarea id="ntxt" data-in="note.txt" data-grow rows="4" autocapitalize="sentences" placeholder="A thought" style="display: block; width: 100%; box-sizing: border-box; border: 0; outline: none; resize: none; overflow: hidden; background: none; padding: 0; font: inherit; font-size: 18px; line-height: 1.5; color: ${t.ink}">${esc(n.txt ?? "")}</textarea></label>`) +
          say,
      ) +
      bottom(
        L,
        "padding: 5px 10px 8px; gap: 2px",
        ib(L, "!aslist", "list", "Checkboxes", {
          s: z + (n.k === "list" ? `; background: ${f.accent_soft}` : ""),
          c: n.k === "list" ? f.accent_text : f.ink2,
        }) +
          ib(L, "!bullets", "bullets", "Bullets", { s: z, c: f.ink2 }) +
          ib(L, "!title", "text", "Title", { s: z, c: f.ink2 }) +
          ib(L, "NoteRemind", "bell", "Remind me", {
            s: z + (n.rem > Date.now() ? `; background: ${f.accent_soft}` : ""),
            c: n.rem > Date.now() ? f.accent_text : f.ink2,
          }) +
          d("flex: 1") +
          mic(L, "Speak:" + n.id, "Speak into this note"),
      ),
  );
};
M.NoteMore = (L, S) => {
  const n = N1(S.arg),
    dk = L.mode === "dark",
    folder = n?.k === "folder";
  if (!n) return ["This note", ""];
  const r = (i, s, go) => act(L, go, ROW, ic(i, 23) + s);
  return [
    folder ? "This folder" : "This note",
    (folder
      ? ""
      : d(
          "display: flex; gap: 10px; padding: 8px 20px 12px",
          Object.entries(PIN)
            .map(([k, c]) =>
              act(
                L,
                "!tint:" + k,
                `width: 46px; height: 46px; border-radius: ${L.r14}; background: ${c ? mix(dk ? "#161616" : "#f5f5f5", c, 0.4) : dk ? "#161616" : "#f5f5f5"}; box-shadow: 0 0 0 ${n.c === k ? 3 : 1}px ${n.c === k ? L.t.accent : L.t.border2}`,
                "",
                k === "none" ? "No colour" : k,
              ),
            )
            .join(""),
        ) +
        (n.k === "tasks"
          ? ""
          : n.in && N1(n.in)
            ? r("folder", "Take it out of " + esc(N1(n.in).h || "its folder"), "!infolder:")
            : r("folder", "Put it in a folder", "Folders")) +
        (shows(n)
          ? ""
          : r("cal", "Make it an event", "!noteev") + r("check", "Make it a task", "!notetask"))) +
      r("trash", folder ? "Delete the folder, keep its notes" : "Delete", "!notedel"),
  ];
};
M.Folders = (L, S) => [
  "Put it in a folder",
  field(L, "find", "find", "A new folder", {
    i: "plus",
    enter: "mkfolder",
    value: esc(S.find),
    s: "flex: none; margin: 6px 16px 10px",
  }) +
    scr(
      "",
      S.notes
        .filter((n) => n.k === "folder")
        .map((n) => act(L, "!infolder:" + n.id, ROW, ic("folder", 22) + esc(n.h || "A folder")))
        .join("") +
        (S.find.trim()
          ? act(
              L,
              "!mkfolder",
              `${ROW}; color: ${L.t.accent_text}; font-weight: 600`,
              ic("plus", 22, 2) + `New folder “${esc(S.find.trim())}”`,
            )
          : ""),
    ),
];
M.NoteRemind = (L, S) => {
  const n = N1(S.arg),
    now = new Date(),
    h = hourOf(now),
    opts = [
      ...(h < 21 ? [["In three hours", Date.now() + 3 * 36e5]] : []),
      ...(h < 17 ? [["This evening, 18:00", moment(TODAY, 18).getTime()]] : []),
      ["Tomorrow, 09:00", moment(TODAY + 1, 9).getTime()],
      ["Next Monday, 09:00", moment(mondayOf(TODAY) + 7, 9).getTime()],
    ];
  const r = (s, at) => act(L, "!noterem:" + at, ROW, ic(at ? "bell" : "x", 22) + s);
  return [
    "Remind me",
    opts.map(([s, at]) => r(s, at)).join("") +
      `<label style="position: relative; ${ROW}; box-sizing: border-box">${ic("clock", 22)}Another time<input type="datetime-local" data-remat aria-label="Another time" style="position: absolute; inset: 0; width: 100%; box-sizing: border-box; opacity: 0"></label>` +
      (n?.rem ? r("No reminder", 0) : ""),
  ];
};
let made = 0;
const addNote = (o) => {
  const n = {
    id: Date.now().toString(36) + (made++).toString(36),
    k: "text",
    c: "none",
    fresh: 1,
    txt: "",
    ...o,
  };
  S.notes.unshift(n);
  keepNote(n, true);
  return n;
};
export const newNote = (o) => {
  const n = addNote({ fresh: 0, ...o });
  return app.leave("Note", n.id);
};
const focusOn = (id) =>
  setTimeout(() => {
    const e = document.getElementById(id);
    e?.focus({ preventScroll: true });
    e?.setSelectionRange?.(e.value.length, e.value.length);
  }, 60);
/** An empty note isn't kept. */
export function leaveNote(id) {
  const n = N1(id);
  if (n && (n.k === "text" || n.k === "list") && !noteWords(n).trim()) {
    S.notes = S.notes.filter((x) => x !== n);
    dropNote(n).catch(() => {});
  }
}
const removed = (gone, change) => {
  S.notes = S.notes.filter((n) => !gone.includes(n));
  for (const n of gone) dropNote(n).catch((e) => app.say(why(e), { icon: "x" }));
  change?.();
  remindAll();
  return () => {
    S.notes = [...gone, ...S.notes].sort(byPlace);
    for (const n of gone) keepNote(n, true, true);
    app.draw();
  };
};
Object.assign(DO, {
  mine() {
    confirmed(N1(S.arg));
  },
  notmine(id) {
    const back = removed([N1(id || S.arg)]);
    app.say("Thrown away", { act: "Undo", then: back });
    if (!id) return app.back();
  },
  newnote(f) {
    S.sheet = null;
    const n = addNote(f ? { in: f, fresh: 0 } : {});
    const r = app.leave("Note", n.id);
    focusOn("ntxt");
    return r;
  },
  aslist() {
    const n = N1(S.arg);
    if (n.k === "list") {
      n.txt = n.items.map((x) => x[0]).join("\n");
      n.k = "text";
      delete n.items;
    } else {
      const [said, spoken] = heard.get(n.id) ?? [];
      if (said && said === n.txt) {
        n.h ||= spoken.title;
        n.items = spoken.items.map((x) => [x, 0]);
      } else
        n.items = (n.txt ?? "")
          .split(/\n|, /)
          .map((x) => x.replace(/^•\s*/, "").trim())
          .filter(Boolean)
          .map((x) => [x, 0]);
      n.k = "list";
      n.txt = "";
    }
    keepNote(n);
  },
  additem() {
    const n = N1(S.arg),
      e = document.getElementById("add"),
      v = e?.value.trim();
    if (v) {
      n.items.push([v, 0]);
      e.value = "";
      keepNote(n);
    }
    focusOn("add");
  },
  noitem(i) {
    const n = N1(S.arg);
    n.items.splice(+i, 1);
    keepNote(n);
  },
  bullets() {
    const n = N1(S.arg);
    if (n.k === "list") DO.aslist();
    n.txt = /^•/m.test(n.txt)
      ? n.txt.replace(/^•\s*/gm, "")
      : (n.txt || " ")
          .split("\n")
          .map((x) => "• " + x.trimStart())
          .join("\n");
    keepNote(n);
    focusOn("ntxt");
  },
  title() {
    const n = N1(S.arg);
    if (n.h == null) n.h = "";
    focusOn("nh");
  },
  noterem(at) {
    const n = N1(S.arg);
    S.sheet = null;
    n.rem = +at || 0;
    keepNote(n);
    S.on["al-ev"] = 1;
    remindAll();
    app.say(n.rem ? `Reminds you ${when(n.rem)}` : "No reminder", { icon: "bell" });
  },
  tint(c) {
    const n = N1(S.arg);
    n.c = c;
    keepNote(n);
  },
  infolder(f) {
    const n = N1(S.arg);
    S.sheet = null;
    if (f) {
      n.in = f;
      n.fresh = 0;
    } else delete n.in;
    keepNote(n);
    app.say(f ? `In ${N1(f).h}` : "Back on the Pinboard", { icon: "folder" });
  },
  mkfolder() {
    const h = S.find.trim();
    if (!h) return;
    S.find = "";
    const n = N1(S.arg),
      f = addNote({ k: "folder", h, fresh: 0 });
    n.in = f.id;
    n.fresh = 0;
    keepNote(n);
    S.sheet = null;
    app.say(`In ${h}`, { icon: "folder" });
  },
  sharenote() {
    phone("share", { text: noteWords(N1(S.arg)) }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  noteev() {
    const n = N1(S.arg);
    S.sheet = null;
    return newEvent({
      txt: noteName(n).split("\n")[0].replace(/[.]$/, ""),
      note: n.h ? words(n) : "",
    });
  },
  async notetask() {
    const n = N1(S.arg);
    S.sheet = null;
    try {
      await addTask(noteName(n).split("\n")[0].replace(/[.]$/, ""), "Today", n.h ? words(n) : "");
      app.say("In your tasks");
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
  },
  notedel(id = S.arg) {
    const n = N1(id);
    S.sheet = null;
    const mine = n.k === "folder" ? inside(n.id) : [];
    for (const x of mine) {
      delete x.in;
      keepNote(x, true, true);
    }
    const back = removed([n]);
    app.say(n.k === "folder" ? "Folder deleted" : "Note deleted", {
      icon: "trash",
      act: "Undo",
      then() {
        for (const x of mine) {
          x.in = n.id;
          keepNote(x, false, true);
        }
        back();
      },
    });
    if (S.scr === "Note" && S.arg === id) return app.back();
  },
});

/* ── sorting new notes ── */
const WHERE = {
  cal: ["cal", "Add to calendar"],
  task: ["check", "Make a task"],
  keep: ["board", "Keep on the Pinboard"],
};
const plan = (n) => {
  const [k, r] = guess(n.k === "text" ? noteWords(n) : "");
  return n.k === "text" ? [k, r] : ["keep", r];
};
V.Sort = (L, S) => {
  const t = L.t,
    c = L.fc,
    // What waits for a word of theirs is at the top.
    ns = fresh().sort((a, b) => !!b.wait - !!a.wait);
  const one = (n) => {
    const [k, r] = plan(n);
    const [i, what] = WHERE[k],
      det = k === "cal" ? `${wd(r.day)} ${label(r.day)}, ${hm(r.s)}` : k === "task" ? "Today" : "";
    return d(
      `padding: 12px 12px 11px 14px; ${L.fill}; ${L.b === "daybook" ? "border-radius: 20px" : ""}`,
      p(
        "font-size: 16px; line-height: 1.4; overflow-wrap: anywhere",
        esc(short(noteWords(n))).replace(/\n/g, "<br>"),
      ) +
        (n.wait
          ? p(
              "margin-top: 5px; display: flex; gap: 7px; font-size: 13px",
              ic("lock", 16) + doubt(n),
            )
          : n.voice
            ? d(
                "margin-top: 5px; display: flex; align-items: center; gap: 7px; font-size: 13px",
                ic("mic", 16) +
                  sp("flex: 1", "Spoken while PM was locked, in your voice") +
                  act(
                    L,
                    "!notmine:" + n.id,
                    "min-height: 44px; margin: -11px -4px -11px 0; padding: 0 8px; font-weight: 600; text-decoration: underline; text-underline-offset: 3px",
                    "Not me",
                  ),
              )
            : "") +
        d(
          "margin-top: 9px; display: flex; align-items: center; gap: 7px",
          act(
            L,
            `!sort:${n.id}:${k}`,
            `flex: 1; min-width: 0; min-height: 46px; padding: 0 13px; display: flex; align-items: center; gap: 11px; ${L.prim}; border-radius: ${L.r14}`,
            ic(i, 22, 2) +
              d(
                "flex: 1; min-width: 0; line-height: 1.25",
                d("font-weight: 700; font-size: 15px", what) +
                  (det ? d(`font-size: 13px; ${ELL}`, det) : ""),
              ),
          ) +
            ib(L, "SortTo:" + n.id, "more", "Put it somewhere else", {
              s: `width: 46px; height: 46px; border-radius: ${L.r14}; background: ${L.inset}`,
              c: c.ink,
            }),
        ),
      `data-key="${n.id}"`,
    );
  };
  return full(
    L,
    top(L, "Sort") +
      (ns.length
        ? scr(
            "padding: 6px 12px 14px",
            d("display: flex; flex-direction: column; gap: 8px", ns.map(one).join("")),
          )
        : d(
            "flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; padding: 0 40px 80px; text-align: center",
            ic("check", 60, 2) +
              h2(L, "All sorted", "font-size: 24px") +
              btn(L, "Notes", "Back to the Pinboard", { k: "tint" }),
          )),
  );
};
M.SortTo = (L, S, a) => [
  "Put it somewhere else",
  Object.entries(WHERE)
    .map(([k, [i, s]]) => act(L, `!sort:${a}:${k}`, ROW, ic(i, 23) + s))
    .join("") + act(L, `!sort:${a}:bin`, ROW, ic("trash", 23) + "Throw it away"),
];
DO.sort = async (id, k) => {
  const n = N1(id);
  S.sheet = null;
  if (!n) return;
  // Whoever keeps it has read it, in the open PM.
  if (k === "keep" || k === "cal") for (const x of ["wait", "whose", "voice"]) delete n[x];
  if (k === "keep") {
    n.fresh = 0;
    keepNote(n, true);
    return;
  }
  // The event is looked at before it is saved: the words may have been heard wrong.
  if (k === "cal") {
    n.fresh = 0;
    keepNote(n, true);
    return app.put(newEvent({ txt: noteWords(n).split("\n")[0].replace(/[.]$/, "") }));
  }
  try {
    if (k === "task") await addTask(noteWords(n).split("\n")[0].replace(/[.]$/, ""));
    const back = removed([n]);
    app.say(k === "bin" ? "Thrown away" : "In your tasks", { act: "Undo", then: back });
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  app.draw();
};

/* ── speaking ── */
// Android's own numbers (SpeechRecognizer.ERROR_…).
const ERR = {
  9: "PM may not use the microphone. Allow it in Android’s settings",
  12: "This phone can’t turn your language into words",
  13: "The words for your language aren’t on this phone yet",
};
/** Whoever finds the phone can't fill it. The engine says the same (src-tauri/src/phone/board.rs). */
export function enough() {
  if (!app.locked() || S.notes.filter((n) => n.wait).length < 30) return false;
  app.say("30 notes are waiting. Unlock PM and sort them first", { icon: "lock" });
  return true;
}
/**
 * Listen, for `to`: `board` makes a new note, a note's id adds to it, `write` and `event` fill those in. When PM is
 * to tell whose voice it is, the recording gets a number, `take` (src-tauri/src/phone/voice.rs).
 */
export function listen(to, quick) {
  const s = (S.speak = {
    to: to || "board",
    quick,
    t0: Date.now(),
    ear: listener(navigator.language),
    state: "",
    wrong: "",
  });
  const show = () => {
    if (S.speak !== s) return;
    const w = document.getElementById("sp-w");
    if (!w) return;
    const [sure, maybe] = s.ear.parts();
    const t = sure || maybe ? "" : s.wrong || s.state || "Say it";
    w.replaceChildren(t || sure + (sure && maybe ? " " : ""));
    if (maybe) {
      const g = document.createElement("span");
      g.style.opacity = 0.62;
      g.textContent = maybe;
      w.append(g);
    }
    w.scrollIntoView({ block: "end" });
    w.parentNode.scrollTop = 1e6;
  };
  s.show = show;
  s.done = new Promise((over) => {
    s.over = over;
  });
  const ask = { language: navigator.language || "en-GB", shut: app.locked() };
  phone("speak", ask, (e) => {
    if (S.speak !== s && !s.ending) return;
    if (e.kind === "level") {
      heardLevel((e.code / 10 + 2) / 10);
      return;
    }
    if (e.kind === "ready") {
      s.state = "";
      s.wrong = "";
    } else if (e.kind === "fetching") s.state = "Fetching the words for your language";
    else if (e.kind === "error")
      s.wrong = ERR[e.code] ?? "It can’t hear you right now. What you said so far is kept";
    else if (e.kind === "over") s.over();
    else s.ear.hear(e);
    show();
  }).then(
    (r) => {
      s.take = r?.take;
    },
    (e) => {
      s.wrong = why(e);
      s.over();
      show();
    },
  );
  const tick = () => {
    if (S.speak !== s) return;
    const t = document.getElementById("sp-t"),
      x = Math.floor((Date.now() - s.t0) / 1000);
    if (t) t.textContent = `${Math.floor(x / 60)}:${String(x % 60).padStart(2, "0")}`;
    setTimeout(tick, 250);
  };
  setTimeout(tick, 250);
}
/**
 * PM went out of sight, or is back. Android gives it only silence there, so a microphone of PM's own is closed. What
 * was said stays on the screen.
 */
export function outOfSight(hidden) {
  const s = S.speak;
  if (!s?.take || s.ending) return;
  if (!hidden) return s.closed && app.say(s.wrong, { icon: "x" });
  s.closed = 1;
  s.wrong = "PM stopped listening when you left it. What you said so far is here";
  phone("quiet").catch(() => {});
}
/** Leaving this screen stops the microphone, whatever way it is left. */
export function deaf() {
  if (!S.speak) return;
  S.speak.over();
  S.speak = null;
  phone("hush").catch(() => {});
}
V.Speak = (L, S) => {
  const t = L.t,
    ink = t.hot_ink,
    to = S.speak?.to;
  const R = { front: "0", strip: "3px", poster: "6px" }[L.b];
  const side = `width: 60px; height: 60px; border-radius: ${R ?? "99px"}; background: ${rgba(ink, 0.12)}`;
  return d(
    `position: relative; width: 100%; height: 100%; overflow: hidden; display: flex; flex-direction: column; box-sizing: border-box; padding: 8px 0 26px; background: ${t.hot}; color: ${ink}; font-family: ${t.ui}; font-size: 16px; line-height: 1.4`,
    d(
      "flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 0 26px",
      `<span id="sp-t" data-slot="time" style="font-size: 17px; font-weight: 600">0:00</span>` +
        ib(L, "!spoken:no", "x", "Throw it away", { c: ink }),
    ) +
      `<div class="scr" style="flex: 1; min-height: 0; overflow-y: auto; padding: 20px 28px 0"><h1 id="sp-w" data-slot="words" aria-live="polite" style="margin: 0; font-family: ${t.head}; font-size: 36px; line-height: 1.2; font-weight: 600; letter-spacing: -0.015em; text-wrap: pretty; overflow-wrap: anywhere">Say it</h1></div>` +
      `<div aria-hidden="true" style="flex: none; display: flex; justify-content: center"><canvas data-slot="wave" data-ink="${ink}" data-round="${R === "0" ? "" : 1}" style="width: ${WAVE.w}px; height: ${WAVE.h}px"></canvas></div>` +
      d(
        "flex: none; margin-top: 26px; display: flex; align-items: center; justify-content: center; gap: 34px",
        (to === "board" && !S.locked
          ? ib(L, "!spoken:type", "keys", "Type instead", { c: ink, z: 28, s: side })
          : "") +
          act(
            L,
            "!spoken:yes",
            `width: 104px; height: 104px; border-radius: ${R ?? "34px"}; background: ${ink}; color: ${t.hot}; display: flex; align-items: center; justify-content: center`,
            ic("check", 52, 2.4),
            "Done, keep it",
          ) +
          (to === "board"
            ? ib(L, "!spoken:list", "list", "Make it a list", { c: ink, z: 28, s: side })
            : ""),
      ) +
      p(
        "margin-top: 18px; text-align: center; font-size: 15px; font-weight: 500",
        "Words stay on this phone",
      ),
  );
};
DO.spoken = async (how) => {
  const s = S.speak;
  if (!s || s.ending) return;
  let said = "";
  let odd = "";
  if (how === "no") phone("hush").catch(() => {});
  else {
    s.ending = 1;
    await phone("quiet").catch(() => {});
    // With PM's own recording the recogniser hears that it is over, and takes a little longer for the last words.
    await Promise.race([s.done, new Promise((r) => setTimeout(r, s.take ? 2600 : 1200))]);
    said = sentence(s.ear.text());
    odd = said ? await another(s) : "";
  }
  S.speak = null;
  app.put(keepSaid(s, how, said, odd));
};
/**
 * In the open PM: "other" when that was clearly not the person's voice, "unsure" when PM couldn't tell, else
 * nothing. Behind the lock every note waits, and nothing is said about the voice in it.
 */
async function another(s) {
  if (!s.take || (s.to === "board" && app.locked())) return "";
  const other = await call("phone_voice_other", { take: s.take }).catch(() => null);
  return other === false ? "" : other ? "other" : "unsure";
}
const ODD = {
  other: "That didn’t sound like you",
  unsure: "PM couldn’t tell whose voice that was",
};
/** The pauses of a spoken note, for who makes it a list afterwards: its words alone don't have them. */
const heard = new Map();
function keepSaid(s, how, said, odd) {
  // Typing needs PM open. Behind the lock it would only leave an empty note.
  if (s.to === "board")
    return said || (how === "type" && !app.locked()) ? pin(s, how, said, odd) : app.back();
  const m = app.back();
  if (!odd) return fill(s, said) || m;
  S.left = { s, said, odd };
  // PM may have locked meanwhile: the sheet waits behind the lock.
  (S.locked ?? S).sheet = ["Left", ""];
  return m;
}
/** Put what was said where it was spoken for. The screen under this one is there again. */
function fill(s, said) {
  const bare = said.replace(/[.]$/, "");
  if (s.to === "event") {
    if (said) S.ev.txt = bare;
    if (s.quick) (S.locked ?? S).sheet = ["Quick", ""];
    else if (said) S.ev.over = null;
    return "";
  }
  if (!said) return "";
  if (s.to === "ask") {
    S.as.txt = said;
    tellIt(said);
    return S.scr === "Talk" ? "" : app.leave("Talk");
  }
  if (s.to === "write") {
    const D = S.draft;
    D.text = (D.text ? D.text.trimEnd() + "\n\n" : "") + said;
    keepDraft();
    return "";
  }
  const n = N1(s.to);
  if (!n) return "";
  if (n.k === "list") {
    const l = s.ear.list({ title: !n.h && !n.items.length });
    if (l.title) n.h = l.title;
    n.items.push(...l.items.map((x) => [x, 0]));
  } else n.txt = ((n.txt ?? "").trimEnd() + " " + said).trim();
  keepNote(n, true);
  return "";
}
/** What was said, and isn't put anywhere before somebody has said that it is theirs. */
M.Left = (L, S) =>
  S.left && [
    ODD[S.left.odd],
    p(
      "margin: 4px 24px 18px; max-height: 40vh; overflow-y: auto; font-size: 17px; overflow-wrap: anywhere",
      `“${esc(S.left.said)}”`,
    ) +
      d(
        "display: flex; gap: 10px; padding: 0 24px",
        btn(L, "!wasnt", "Leave it out", { k: "sec", h: 48, s: "flex: 1" }) +
          btn(L, "!wasme", "That was me", { h: 48, s: "flex: 1" }),
      ),
  ];
const leftNow = (said) => {
  const { s } = S.left;
  S.left = S.sheet = null;
  return fill(s, said);
};
DO.wasme = () => leftNow(S.left.said);
DO.wasnt = () => leftNow("");
/** A new note. */
function pin(s, how, said, odd) {
  const l = s.ear.list();
  // "Number one … number two …" is a list, whichever button is pressed.
  const list = how === "list" || (how === "yes" && l.sure);
  const shut = app.locked();
  const n = addNote({
    ...(list
      ? { k: "list", h: l.title, items: l.items.map((x) => [x, 0]) }
      : { txt: said, mic: said ? 1 : 0, c: "sage" }),
    ...(shut || odd ? { wait: 1, take: s.take } : {}),
    ...(odd ? { whose: odd } : {}),
  });
  if (!list) heard.set(n.id, [said, l]);
  const mine = {
    icon: "lock",
    act: "That was me",
    then() {
      confirmed(n);
      app.draw();
    },
  };
  if (shut) {
    app.say("Saved. It waits until you unlock PM", { icon: "board" });
    // Who proves now who they are has just spoken. Later it takes a press: somebody else may have been here.
    setTimeout(
      () =>
        app.prove(async () => {
          await proven(n.id);
          if (N1(n.id)?.wait) app.say("This doesn’t sound like you, so it still waits", mine);
        }),
      350,
    );
    return S.stack.length ? app.back() : app.leave("Notes");
  }
  if (how === "type" || how === "list") {
    S.scr = "Notes";
    S.arg = "";
    const r = app.leave("Note", n.id);
    if (how === "type") focusOn("ntxt");
    return r;
  }
  if (odd) app.say(`${ODD[odd]}, so the note waits`, mine);
  else app.say(list ? "Kept on the Pinboard as a list" : "Kept on the Pinboard", { icon: "board" });
  return app.leave("Notes");
}
