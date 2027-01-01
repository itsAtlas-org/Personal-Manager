// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tidying a full inbox, and the mail rules, as the desktop has them (src/components/mail/MailTidy.tsx). Which
// mails belong together, and where they would go, is worked out in the engine. A pile moves when its Move is
// pressed and not before; the engine then goes on by itself, also while another screen is open.

import { esc, d, sp, p, ELL, ic, act, btn, chip, full } from "./look.js";
import { folderAbove } from "./folders.js";
import { V, M, DO, bottom, field, h2, top, setRow } from "./parts.js";
import { call, why } from "./engine.js";
import {
  S,
  ACC,
  app,
  archiveOf,
  folderById,
  folderEnd,
  loadAccounts,
  mailbox,
  placesFor,
} from "./store.js";

/** How old mail has to be to be tidied, in days. */
const AGES = [
  [14, "Over 2 weeks"],
  [90, "3 months"],
  [365, "A year"],
  [0, "All of it"],
];
/** The mails of an open pile that are read at once, as many as the engine gives. */
const PAGE = 100;
const SCR =
  "flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; overscroll-behavior: contain";
const many = (n, one) => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;
const month = (iso) =>
  new Date(iso).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
const nameOf = (x) =>
  x.kind === "newsletters"
    ? "Other newsletters"
    : x.kind === "old"
      ? "More than a year old"
      : x.name;
function about(x) {
  const [from, to] = [month(x.oldest), month(x.newest)];
  return [
    x.senders > 1 && many(x.senders, "sender"),
    x.unread > 0 && `${x.unread.toLocaleString("en-GB")} unread`,
    from === to ? from : `${from} to ${to}`,
  ]
    .filter(Boolean)
    .join(", ");
}
const files = () => S.accounts.filter((k) => ACC[k].mail?.can_file);
const folderName = (id) => {
  const f = folderById(id);
  return !f
    ? "its folder"
    : f.role === "all" || f.role === "archive"
      ? "Archive"
      : folderEnd(f.name);
};
/** Where a pile goes: what was chosen here, else what the engine suggests. A new folder is made on the way. */
function goal(x) {
  const to = S.tidy.to[x.who] ?? x.folder;
  if (to !== null && to !== undefined) return { id: to, name: folderName(to) };
  return x.new_folder ? { id: null, name: x.new_folder } : null;
}
const leftOut = (x) => S.tidy.off[x.who] ?? {};
const going = (x) => x.mails.filter((id) => !leftOut(x)[id]);
const pileOf = (who) => S.tidy?.look?.piles.find((x) => x.who === decodeURIComponent(who));

let asked = 0;
async function read() {
  const T = S.tidy;
  const n = ++asked;
  try {
    const [look, moves] = await Promise.all([
      call("mail_tidy_piles", { sourceId: T.a, days: T.days }),
      call("mail_tidy_moves"),
    ]);
    if (n !== asked || S.tidy !== T) return;
    Object.assign(T, { look, moves, wrong: "" });
  } catch (e) {
    if (n !== asked) return;
    T.wrong = why(e);
  }
  app.draw();
}
/** The mail changed: a pile may have moved on. While one moves this comes often. */
let soon = 0;
export function tidyAgain() {
  if (soon || !S.tidy?.a || !["Tidy", "Pile"].includes(S.scr)) return;
  soon = setTimeout(() => {
    soon = 0;
    read();
  }, 700);
}
export function openTidy() {
  const all = files();
  const was = S.tidy;
  const a = all.some((k) => ACC[k].mail.source_id === was?.a)
    ? was.a
    : all.length
      ? ACC[all[0]].mail.source_id
      : null;
  const same = a && a === was?.a;
  S.tidy = {
    a,
    days: was?.days ?? 14,
    look: same ? was.look : null,
    moves: same ? was.moves : [],
    to: {},
    off: {},
    wrong: "",
  };
  if (a) read();
}

const MOVING = ["moving", "back"];
function moveRow(L, x) {
  const t = L.t;
  const to = esc(folderName(x.folder));
  const n = (k) => k.toLocaleString("en-GB");
  const words = {
    moving: `${n(x.moved)} of ${n(x.mails)} moved to ${to}`,
    stopped: `Stopped. ${n(x.moved)} of ${n(x.mails)} moved to ${to}`,
    done: `${many(x.moved, "mail")} moved to ${to}`,
    back: `Putting back, ${n(x.moved)} to go`,
    back_stopped: `${many(x.moved, "mail")} still in ${to}`,
  }[x.state];
  const part = !x.mails
    ? 1
    : x.state.startsWith("back")
      ? 1 - x.moved / x.mails
      : (x.mails - x.to_go) / x.mails;
  const b = (label, say) =>
    btn(L, `!tidysay:${x.id}:${say}`, label, { k: "quiet", h: 44, px: 10, fs: 14 });
  const goes = MOVING.includes(x.state);
  return d(
    `padding: 10px 0; border-bottom: 1px solid ${L.line}`,
    d(`font-weight: 600; ${ELL}`, esc(x.name)) +
      `<p role="status" style="margin: 0; font-size: 13px; color: ${t.ink3}">${words}</p>` +
      (goes
        ? d(
            `height: 5px; margin-top: 8px; border-radius: 9px; background: ${t.border}; overflow: hidden`,
            d(`height: 100%; width: ${Math.round(part * 100)}%; background: ${t.accent}`, ""),
          )
        : "") +
      (x.trouble ? p(`margin: 4px 0 0; font-size: 13px`, esc(x.trouble)) : "") +
      d(
        "display: flex; flex-wrap: wrap; margin-left: -10px",
        (x.state === "moving" ? b("Stop", "stop") : "") +
          (x.state.endsWith("stopped") ? b("Go on", "go_on") : "") +
          (x.state === "done" && ruleOf(x)
            ? btn(L, `!tidyrule:${x.id}`, "New mail too", { k: "quiet", h: 44, px: 10, fs: 14 })
            : "") +
          (["done", "stopped"].includes(x.state) && x.moved ? b("Undo", "take_back") : "") +
          (goes ? "" : b("Close", "close")),
      ),
    `data-key="m${x.id}"`,
  );
}
const pileRow = (L, x) => {
  const t = L.t;
  const to = goal(x);
  const who = encodeURIComponent(x.who);
  const n = going(x).length;
  return d(
    `display: flex; align-items: center; gap: 10px; min-height: 66px; border-bottom: 1px solid ${L.line}`,
    act(
      L,
      `Pile:${who}`,
      "flex: 1; min-width: 0; min-height: 66px; text-align: left; line-height: 1.3",
      d(
        "display: flex; gap: 8px; align-items: baseline",
        sp(`font-weight: 600; ${ELL}`, esc(nameOf(x))) +
          sp(`flex: none; font-size: 13px; color: ${t.ink3}`, many(x.mails.length, "mail")),
      ) +
        d(
          `display: flex; align-items: center; gap: 5px; margin-top: 2px; font-size: 14px; color: ${t.ink2}`,
          ic("folder", 15, 2) +
            sp(
              ELL,
              to ? (to.id === null ? `New folder ${esc(to.name)}` : esc(to.name)) : "No folder yet",
            ),
        ),
    ) +
      (x.left
        ? btn(L, `!tidyleave:${who}:0`, "Show again", { k: "sec", h: 44, px: 12, fs: 14 })
        : to && n
          ? btn(L, `!tidymove:${who}`, "Move", {
              k: "tint",
              h: 44,
              px: 15,
              fs: 15,
              label: `Move ${many(n, "mail")} to ${esc(to.name)}`,
            })
          : btn(L, `Pile:${who}`, "Look", { k: "sec", h: 44, px: 15, fs: 15 })),
    `data-key="p${esc(who)}"`,
  );
};
const row = (x) =>
  d("display: flex; gap: 7px; overflow-x: auto; margin: 0 -16px; padding: 2px 16px 10px", x);

V.Tidy = (L, S) => {
  const t = L.t;
  const T = S.tidy;
  const all = files();
  if (!T?.a)
    return full(
      L,
      top(L, "Tidy up") +
        d(
          "padding: 16px; display: flex; flex-direction: column; gap: 14px",
          p("", "PM may not move mail in any of your accounts yet. Sign in again to allow that.") +
            btn(L, "Accounts", "Open Accounts", { h: 48 }),
        ),
    );
  const piles = T.look?.piles.filter((x) => !x.left) ?? [];
  const left = T.look?.piles.filter((x) => x.left) ?? [];
  return full(
    L,
    top(L, "Tidy up", btn(L, "Rules", "Rules", { k: "quiet", h: 44, px: 10 })) +
      `<div class="scr" style="${SCR}; padding: 2px 16px 24px">` +
      (all.length > 1
        ? row(
            all
              .map((k) =>
                chip(L, esc(ACC[k].n), ACC[k].mail.source_id === T.a, {
                  to: `!tidyof:${k}`,
                  dot: ACC[k].c,
                }),
              )
              .join(""),
          )
        : "") +
      row(AGES.map(([n, s]) => chip(L, s, T.days === n, { to: `!tidyage:${n}` })).join("")) +
      (T.wrong ? p(`color: ${t.st_due}; font-weight: 600`, esc(T.wrong)) : "") +
      T.moves.map((x) => moveRow(L, x)).join("") +
      (!T.look
        ? T.wrong
          ? ""
          : p(`padding: 20px 0; color: ${t.ink3}`, "Looking through the inbox")
        : (piles.map((x) => pileRow(L, x)).join("") ||
            p(`padding: 24px 0; text-align: center; color: ${t.ink3}`, "Nothing here to tidy.")) +
          (T.look.rest
            ? p(
                `margin-top: 12px; font-size: 13px; color: ${t.ink3}`,
                `${many(T.look.rest, "mail")} in no group. They stay in the inbox.`,
              )
            : "") +
          (left.length
            ? act(
                L,
                "!tidyleft",
                `min-height: 44px; font-size: 14px; font-weight: 600; color: ${t.accent_text}`,
                T.showLeft ? "Hide what you left" : `Show the ${left.length} you left`,
                "",
                `aria-expanded="${!!T.showLeft}"`,
              ) + (T.showLeft ? left.map((x) => pileRow(L, x)).join("") : "")
            : "")) +
      "</div>",
  );
};

V.Pile = (L, S) => {
  const t = L.t;
  const x = pileOf(S.arg);
  if (!x)
    return full(
      L,
      top(L, "") +
        d(
          "padding: 16px",
          S.tidy?.look ? p(`color: ${t.ink3}`, "These are out of the inbox already.") : "",
        ),
    );
  const to = goal(x);
  const off = leftOut(x);
  const n = going(x).length;
  const rows = S.tidy.mails?.of === x.who ? S.tidy.mails.list : null;
  return full(
    L,
    top(L, esc(nameOf(x))) +
      `<div class="scr" style="${SCR}; padding: 0 16px 16px">` +
      p(
        `margin: 0 0 6px; font-size: 14px; color: ${t.ink3}`,
        `${many(x.mails.length, "mail")}, ${about(x)}`,
      ) +
      setRow(
        L,
        "folder",
        to ? esc(to.name) : "Choose a folder",
        to ? (to.id === null ? "A new folder" : "Where they go") : "PM has no suggestion for these",
        `PileTo:${S.arg}`,
      ) +
      (rows
        ? rows
            .map(
              (m) =>
                `<label data-key="g${m.id}" style="min-height: 54px; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}; cursor: pointer"><input class="ck" type="checkbox" data-pile="${m.id}"${off[m.id] ? "" : " checked"}><span style="flex: 1; min-width: 0; line-height: 1.3"><span style="display: block; font-weight: 600; ${ELL}">${esc(m.subject || "(No subject)")}</span><span style="display: block; font-size: 13px; color: ${t.ink3}; ${ELL}">${esc(m.from.name || m.from.address)}, ${new Date(m.received_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span></span></label>`,
            )
            .join("") +
          (rows.length < x.mails.length
            ? btn(L, "!pilemore", `Show more of ${x.mails.length.toLocaleString("en-GB")}`, {
                k: "quiet",
                h: 48,
              })
            : "")
        : p(`padding: 16px 0; color: ${t.ink3}`, "Fetching them")) +
      "</div>" +
      bottom(
        L,
        "gap: 10px",
        btn(L, `!tidyleave:${S.arg}:${x.left ? 0 : 1}`, x.left ? "Show again" : "Leave them", {
          k: "sec",
          h: 48,
        }) +
          btn(
            L,
            to ? `!tidymove:${S.arg}` : `PileTo:${S.arg}`,
            to ? `Move ${n.toLocaleString("en-GB")}` : "Choose a folder",
            {
              h: 48,
              s: `flex: 1${to && !n ? "; opacity: 0.5" : ""}`,
            },
          ),
      ),
  );
};
export async function openPile(who, more = 0) {
  const x = pileOf(who);
  if (!x) return;
  const was = S.tidy.mails?.of === x.who ? S.tidy.mails.list : [];
  if (was.length && !more) return;
  try {
    const next = await call("mail_tidy_mails", {
      ids: x.mails.slice(was.length, was.length + PAGE),
    });
    S.tidy.mails = { of: x.who, list: [...was, ...next] };
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
  app.draw();
}
/** A mail of the pile goes along, or stays. */
export function tickPile(id, on) {
  const x = pileOf(S.arg);
  if (!x) return;
  const off = (S.tidy.off[x.who] ??= {});
  if (on) delete off[id];
  else off[id] = 1;
  app.draw();
}
M.PileTo = (L, S, who) => {
  const t = L.t;
  const x = pileOf(who);
  if (!x) return null;
  const q = S.find.trim();
  const now = goal(x)?.id;
  const own = placesFor(S.tidy.a).filter((f) => f.role !== "archive");
  const archive = archiveOf({ a: S.tidy.a });
  const hit = (f) => folderName(f.id).toLowerCase().includes(q.toLowerCase());
  const all = [...(archive ? [archive] : []), ...own].filter((f) => !q || hit(f));
  const line = (go, icon, label, above, on) =>
    act(
      L,
      go,
      "width: 100%; min-height: 50px; padding: 0 20px; display: flex; align-items: center; gap: 14px; text-align: left",
      ic(icon, 22) +
        d(
          "flex: 1; min-width: 0; line-height: 1.25; overflow-wrap: anywhere",
          d("font-weight: 500", label) +
            (above ? d(`font-size: 13px; color: ${t.ink3}`, above) : ""),
        ) +
        (on ? ic("check", 20, 2.2) : ""),
      "",
      `aria-pressed="${!!on}"`,
    );
  return [
    "Where they go",
    field(L, "find", "find", "Find a folder", {
      i: "search",
      hint: "Find or name a folder",
      value: esc(S.find),
      s: "flex: none; margin: 6px 16px 10px",
    }) +
      `<div class="scr" style="${SCR}">` +
      all
        .map((f) =>
          line(
            `!pileto:${who}:${f.id}`,
            f === archive ? "archive" : "folder",
            esc(folderName(f.id)),
            f === archive ? "" : esc(folderAbove(f.name)),
            f.id === now,
          ),
        )
        .join("") +
      (q && !own.some((f) => f.name.toLowerCase() === q.toLowerCase())
        ? line(`!pilenew:${who}`, "plus", `New folder “${esc(q)}”`)
        : "") +
      "</div>",
    { tall: 1 },
  ];
};

// --- rules -----------------------------------------------------------------------------------------------------

const either = (all) => all.map((x) => esc(x)).join(" or ");
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const which = ({ when: w }) =>
  capital(
    [
      w.newsletters && "newsletters",
      w.from.length && `from ${either(w.from)}`,
      w.to.length && `to ${either(w.to)}`,
      w.subject.length && `with ${either(w.subject)} in the subject`,
      w.files && "with files",
    ]
      .filter(Boolean)
      .join(", "),
  );
const what = (r) =>
  capital(
    [
      r.does.folder !== null &&
        (["all", "archive"].includes(folderById(r.does.folder)?.role)
          ? "archived"
          : `goes to ${esc(folderName(r.does.folder))}`),
      r.does.read && "marked as read",
      r.does.tag !== null &&
        `tagged ${esc(S.lists.tags?.find((x) => x.id === r.does.tag)?.name ?? "with a tag that is gone")}`,
    ]
      .filter(Boolean)
      .join(", "),
  );
const PROVIDER = { gmail: "Gmail", outlook: "Outlook" };
/** The rule that does with new mail what was done with a pile. None for a pile that no rule can tell. */
export function ruleOf(move) {
  const box = mailbox(move.source_id);
  if (!box || folderById(move.folder)?.role !== "other") return null;
  const at = move.who.indexOf(":");
  const [kind, value] = at < 0 ? [move.who, ""] : [move.who.slice(0, at), move.who.slice(at + 1)];
  const news = kind === "news";
  if (!news && !["at", "from"].includes(kind)) return null;
  return {
    source_id: move.source_id,
    said: "",
    when: { from: news ? [] : [value], to: [], subject: [], files: false, newsletters: news },
    does: { folder: move.folder, read: false, tag: null },
    // In the account itself only where the person let PM make rules there. Gmail's own know no newsletters.
    at_provider:
      box.can_rule && (box.provider === "outlook" || (box.provider === "gmail" && !news)),
  };
}
export const openRules = () =>
  call("mail_rules").then(
    (all) => {
      S.rules = all;
      app.draw();
    },
    (e) => app.say(why(e), { icon: "x" }),
  );
V.Rules = (L, S) => {
  const t = L.t;
  const at = S.accounts.filter((k) => S.rules?.some((r) => r.source_id === ACC[k].mail?.source_id));
  return full(
    L,
    top(L, "Mail rules") +
      `<div class="scr" style="${SCR}; padding: 0 16px 24px">` +
      p(
        `margin: 0 0 8px; font-size: 14px; color: ${t.ink3}`,
        "What PM does with new mail by itself. Move a group in Tidy up, press “New mail too”, and it is a rule.",
      ) +
      (!S.rules
        ? ""
        : at
            .map(
              (k) =>
                (at.length > 1 ? h2(L, esc(ACC[k].n), "margin: 14px 0 2px") : "") +
                S.rules
                  .filter((r) => r.source_id === ACC[k].mail.source_id)
                  .map((r) =>
                    d(
                      `display: flex; align-items: center; gap: 12px; min-height: 66px; border-bottom: 1px solid ${L.line}`,
                      act(
                        L,
                        `Rule:${r.id}`,
                        `flex: 1; min-width: 0; padding: 9px 0; text-align: left; line-height: 1.35; overflow-wrap: anywhere${r.on ? "" : "; opacity: 0.7"}`,
                        d("font-weight: 600", which(r)) +
                          d(
                            `font-size: 14px; color: ${r.lost || r.trouble ? t.st_due : t.ink2}`,
                            r.lost
                              ? "Its folder or tag is gone, so it does nothing"
                              : r.trouble
                                ? esc(r.trouble)
                                : what(r),
                          ),
                      ) +
                        `<input class="sw" type="checkbox" role="switch" data-rule="${r.id}" aria-label="${which(r)}"${r.on ? " checked" : ""}>`,
                      `data-key="r${r.id}"`,
                    ),
                  )
                  .join(""),
            )
            .join("") ||
          p(`padding: 24px 0; text-align: center; color: ${t.ink3}`, "No rules yet.")) +
      "</div>",
  );
};
M.Rule = (L, S, id) => {
  const r = S.rules?.find((r) => r.id === +id);
  if (!r) return null;
  const at = mailbox(r.source_id)?.provider;
  const last =
    r.last_at && new Date(r.last_at).toLocaleDateString("en-GB", { dateStyle: "medium" });
  return [
    "Rule",
    d(
      "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 12px; overflow-wrap: anywhere",
      p("font-weight: 600", which(r)) +
        p("", what(r)) +
        p(
          `font-size: 14px; color: ${L.t.ink3}`,
          (r.at_provider
            ? `It runs in ${PROVIDER[at] ?? "the mail account"} itself, also while PM is closed.`
            : "It runs in PM on this phone, when new mail comes.") +
            (r.caught ? ` It has done ${many(r.caught, "mail")}, last on ${last}.` : ""),
        ) +
        btn(L, `!dropRule:${r.id}`, "Delete the rule", {
          k: "quiet",
          i: "trash",
          h: 48,
          px: 0,
          s: `align-self: flex-start; color: ${L.t.st_due}`,
        }),
    ),
  ];
};
/** A rule was switched on or off. */
export async function turnRule(id, on) {
  const r = S.rules.find((r) => r.id === id);
  r.on = on;
  app.draw();
  await call("turn_mail_rule", { id, on }).catch((e) => {
    r.on = !on;
    app.say(why(e), { icon: "x" });
  });
  openRules();
}

const busy = new Set();
Object.assign(DO, {
  tidyof(k) {
    S.tidy = { ...S.tidy, a: ACC[k].mail.source_id, look: null, to: {}, off: {} };
    read();
  },
  tidyage(n) {
    S.tidy = { ...S.tidy, days: +n, look: null };
    read();
  },
  tidyleft() {
    S.tidy.showLeft = S.tidy.showLeft ? 0 : 1;
  },
  pilemore() {
    openPile(S.arg, 1);
  },
  pileto(who, id) {
    S.tidy.to[pileOf(who).who] = +id;
    S.sheet = null;
  },
  async pilenew(who) {
    const name = S.find.trim();
    const x = pileOf(who);
    const id = await call("make_mail_folder", { sourceId: S.tidy.a, name });
    await loadAccounts();
    S.tidy.to[x.who] = id;
    S.sheet = null;
  },
  async tidyleave(who, on) {
    const x = pileOf(who);
    await call("leave_mail_pile", { sourceId: S.tidy.a, who: x.who, left: on === "1" });
    await read();
    if (S.scr === "Pile") app.press("back");
  },
  async tidymove(who) {
    const x = pileOf(who);
    const mails = going(x);
    const to = goal(x);
    if (!mails.length || busy.has(x.who)) return;
    busy.add(x.who);
    try {
      let folder = to.id;
      if (folder === null) {
        folder = await call("make_mail_folder", { sourceId: S.tidy.a, name: to.name });
        await loadAccounts();
        // Were the move refused, the folder is there by now and isn't made twice.
        S.tidy.to[x.who] = folder;
      }
      const yes = { source_id: S.tidy.a, who: x.who, name: nameOf(x), folder, mails };
      await call("move_mail_pile", { yes });
      await read();
      if (S.scr === "Pile") app.press("back");
    } finally {
      busy.delete(x.who);
    }
  },
  async tidysay(id, say) {
    await call("say_to_mail_move", { id: +id, say });
    await read();
  },
  async tidyrule(id) {
    const move = S.tidy.moves.find((x) => x.id === +id);
    const rule = ruleOf(move);
    const { id: made } = await call("save_mail_rule", { id: null, rule, now: false });
    await call("say_to_mail_move", { id: move.id, say: "close" });
    await read();
    app.say(`New mail goes to ${folderName(move.folder)} too`, {
      act: "Undo",
      then: () =>
        call("delete_mail_rule", { id: made }).catch((e) => app.say(why(e), { icon: "x" })),
    });
  },
  async dropRule(id) {
    const r = S.rules.find((r) => r.id === +id);
    S.sheet = null;
    await call("delete_mail_rule", { id: r.id });
    await openRules();
    const { source_id, said, when, does, at_provider } = r;
    app.say("Rule deleted", {
      act: "Undo",
      then: () =>
        call("save_mail_rule", {
          id: null,
          rule: { source_id, said, when, does, at_provider },
          now: false,
        }).then(openRules, (e) => app.say(why(e), { icon: "x" })),
    });
  },
});
