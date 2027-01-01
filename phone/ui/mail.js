// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mail: the lists, one mail, filing it, and writing.
import {
  mix,
  rgba,
  inkOn,
  esc,
  d,
  sp,
  p,
  ELL,
  ic,
  act,
  ib,
  av,
  dot,
  btn,
  scr,
  full,
} from "./look.js";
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
  accTag,
  bottom,
  mic,
  field,
} from "./parts.js";
import { TODAY, NOW, hm, long, wd } from "./days.js";
import { call, why } from "./engine.js";
import { paper, siteOf } from "./mailpage.js";
import { folderAbove, treeOf, unreadIn as unreadWithin } from "./folders.js";
import {
  S,
  ACC,
  app,
  M1,
  putMail,
  mailbox,
  mailsIn,
  boxes,
  boxName,
  loadBox,
  unreadIn,
  folderById,
  folderEnd,
  archiveOf,
  placesFor,
  takeOut,
  eventsOn,
  initials,
  faceOf,
  loadAccounts,
  loadLists,
  copying,
  trouble,
  remember,
} from "./store.js";

const NOTFILED = ["Sent", "Spam", "others"]; // lists whose mail isn't waiting to be filed
const canFile = (m) => !!mailbox(m.a)?.can_file;
// To the provider's own bin, which PM has no list of here: the way back is Undo, or the provider's app.
const canBin = (m) => canFile(m) && S.box !== "Spam";
const named = (x) => x.name || x.address || "Someone";
const first = (x) => named(x).split(/[\s@]/)[0];

/* ── the list ── */
const pill = (L, m) => {
  const c = L.paper;
  if (!m.to)
    return act(
      L,
      "MoveTo:" + m.id,
      `position: absolute; right: 0; bottom: 0; height: 40px; width: 48px; display: flex; align-items: center; justify-content: center; color: ${c.ink3}`,
      ic("folder", 19),
      `Choose a folder for ${esc(m.s)}`,
    );
  const st = {
    daybook: `background: ${c.accent_soft}; color: ${c.accent_text}; border-radius: 99px`,
    front: `color: ${c.accent_text}; border: 1px solid ${c.accent_text}; box-sizing: border-box`,
    strip: `background: ${c.accent}; color: ${c.accent_ink}; border-radius: 2px`,
    sky: `background: ${L.mode === "dark" ? "rgba(255,255,255,0.16)" : rgba(c.accent, 0.1)}; color: ${c.accent_text}; border-radius: 99px`,
    plain: `background: ${c.surface}; color: ${c.ink}`,
    poster: `background: ${L.t.block2}; color: ${inkOn(L.t.block2, L.t.block2_ink ?? c.ink, c.ink)}; border-radius: 6px`,
    margin: `color: ${c.ink}; border: 1.3px solid ${c.ink3}; box-sizing: border-box; border-radius: 10px 90px 10px 90px/90px 10px 90px 10px`,
  }[L.b];
  return act(
    L,
    "!file:" + m.id,
    `position: absolute; right: 0; bottom: 0; height: 40px; max-width: 60%; padding: 12px ${L.b === "margin" ? 12 : 14}px 4px 8px`,
    sp(
      `height: 24px; padding: 0 10px 0 8px; display: flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; white-space: nowrap; ${st}`,
      ic("folder", 16, 2) + sp(ELL, esc(m.to.name)),
    ),
    "File in " + esc(m.to.name),
  );
};
// one mail in three lines: who and when, what, how it starts. The folder it would go to sits at the end of the last line.
export const row = (L, m, o = {}) => {
  const c = L.paper,
    b = L.b,
    acc = m.acc ?? ACC[m.k],
    mg = b === "margin",
    w = m.u ? L.mail.unread : L.mail.read;
  // ruled or dotted paper shows through
  const ground = o.on ? mix(w.bg, L.t.accent, 0.14) : w.bg === L.mail.page ? "" : w.bg;
  const lit = ground && `; background-color: ${mg ? rgba(ground, 0.6) : ground}`;
  const g = {
    daybook: `padding: 8px 14px 8px 12px; border-bottom: 1px solid ${c.border}`,
    front: `padding: 8px 14px 8px 16px; border-bottom: 1px solid ${c.border2}`,
    strip: `margin: 0 8px 4px; padding: 7px 12px 7px 20px; border-radius: 3px; box-shadow: inset 9px 0 0 ${acc.c}, 0 1px 0 rgba(0,0,0,0.25)`,
    sky: `padding: 8px 14px 8px 12px; ${o.first ? "" : `border-top: 1px solid ${L.mode === "dark" ? "rgba(255,255,255,0.12)" : "rgba(28,48,96,0.10)"}`}`,
    plain: `padding: 8px 14px 8px 16px; border-bottom: 1px solid ${c.border}`,
    poster: `margin: 0 8px 5px; padding: 8px 12px 8px 10px; border-radius: 6px`,
    margin: "padding: 0 12px 0 0; height: 78px",
  }[b];
  const lh = mg ? 26 : 19,
    said = `color: ${w.ink}; font-weight: ${w.weight}; -webkit-text-stroke: ${w.stroke} currentColor`;
  const room = o.still ? 0 : m.to ? Math.min(170, m.to.name.length * 7.6 + 48) : 44;
  const mark = m.u
    ? sp(
        `flex: none; align-self: center; width: 8px; height: 8px; border-radius: ${["front", "strip", "plain", "poster"].includes(b) ? "0" : "99px"}; background: ${["daybook", "sky", "margin"].includes(b) ? c.accent : L.t.hot}`,
      )
    : "";
  const face =
    b === "front" || b === "plain" || b === "strip"
      ? ""
      : sp(
          `position: relative; flex: none; ${mg ? "width: 48px; padding: 8px 0 0 8px; box-sizing: border-box" : ""}`,
          av(L, esc(m.ini), m.c, 38) +
            sp(
              `position: absolute; ${mg ? "left: 34px; top: 34px" : "left: 27px; top: 27px"}; width: 11px; height: 11px; border-radius: 99px; background: ${acc.c}; box-shadow: 0 0 0 2px ${w.bg}`,
            ),
        );
  const open = act(
    L,
    "Read:" + m.id,
    `flex: 1; min-width: 0; display: flex; gap: ${mg ? 12 : 11}px`,
    face +
      d(
        "flex: 1; min-width: 0",
        d(
          `display: flex; align-items: baseline; gap: 6px; line-height: ${lh}px`,
          mark +
            sp(
              `flex: 1; min-width: 0; font-size: 15px; ${said}; ${ELL}`,
              esc(m.n) +
                (m.many > 1
                  ? sp(
                      `margin-left: 6px; font-size: 12px; font-weight: 600; color: ${w.text}; -webkit-text-stroke: 0`,
                      m.many,
                    )
                  : ""),
            ) +
            (m.files ? sp(`align-self: center; color: ${w.text}`, ic("clip", 14)) : "") +
            (b === "front" || b === "plain" ? sp("align-self: center", dot(acc.c, 8)) : "") +
            sp(
              `flex: none; font-size: 12px; ${m.u ? said : `color: ${w.text}`}; font-family: ${L.t.num}`,
              m.t,
            ),
        ) +
          d(
            `font-size: ${b === "front" ? 17 : 15}px; line-height: ${lh}px; ${said}; ${ELL}${b === "front" ? `; font-family: ${L.t.head}` : ""}`,
            esc(m.s),
          ) +
          d(
            `font-size: 14px; line-height: ${lh}px; min-height: ${lh}px; color: ${w.text}; padding-right: ${Math.round(room)}px; ${ELL}`,
            esc(m.x),
          ),
      ),
    `${esc(acc.n)}. ${m.u ? "Unread. " : ""}${esc(m.n)}, ${esc(m.s)}, ${m.t}`,
  );
  return `<article data-mail="${m.id}" style="position: relative; color: ${c.ink}; display: flex; ${g}${lit}">${open}${o.still ? "" : pill(L, m)}</article>`;
};
const day = (L, s) => {
  const c = L.t;
  return `<h2 style="margin: 0; ${{ daybook: "padding: 7px 14px 1px; font-size: 13px; font-weight: 600", front: `margin: 6px 16px 0; padding: 4px 0 0; border-top: 3px solid ${c.ink}; font-size: 13px; font-weight: 700`, strip: "padding: 5px 10px 4px; font-size: 13px; font-weight: 600", sky: "padding: 6px 18px 4px; font-size: 13px; font-weight: 600", plain: "padding: 8px 16px 0; font-size: 13px; font-weight: 400", poster: "padding: 6px 12px 5px; font-size: 13px; font-weight: 700", margin: `padding: 0 0 0 ${MG}px; height: 26px; line-height: 28px; font-size: 14px; font-weight: 700` }[L.b]}; color: ${c.ink2}">${s}</h2>`;
};
export const marginLine = (L) =>
  L.b === "margin"
    ? d(
        `position: absolute; left: 54px; top: 0; bottom: 0; width: 1.5px; box-shadow: 3.5px 0 0 ${rgba(L.t.margin_line, 0.55)}; background: ${L.t.margin_line}; pointer-events: none`,
      )
    : "";

const PIECE = 30,
  at = new Map();
/** Bring the list in `slot` up to date. It is kept in pieces, and only a piece that changed is drawn. */
export function fillMails(slot, L) {
  const b = S.box,
    ms = mailsIn(b),
    still = NOTFILED.includes(b);
  if (slot.box !== b) {
    if (slot.box) at.set(slot.box, slot.scrollTop);
    slot.box = b;
    slot.replaceChildren();
    slot.html = [];
    slot.fresh = 1;
  }
  const out = [];
  let part = [],
    was = "";
  const close = () => {
    if (part.length) {
      const r = part
        .map((m, i) => row(L, m, { first: !i, still, on: view.wide && +S.pane === m.id }))
        .join("");
      out.push(
        (was !== "Today" && part.head ? day(L, was) : "") +
          (L.b === "sky"
            ? d(
                `margin: 0 8px; ${part.head ? "border-top-left-radius: 18px; border-top-right-radius: 18px; " : ""}${part.last ? "border-bottom-left-radius: 18px; border-bottom-right-radius: 18px; " : ""}overflow: hidden; ${L.glass}; background: ${rgba(L.mail.page, 0.88)}`,
                r,
              )
            : r),
      );
    }
  };
  for (const m of ms) {
    if (m.when !== was || part.length >= PIECE) {
      const h = m.when !== was;
      part.last = h;
      close();
      part = [];
      part.head = h;
      was = m.when;
    }
    part.push(m);
  }
  part.last = 1;
  close();
  const more = boxes.get(b)?.next;
  out.push(
    more
      ? d(
          `padding: 18px; text-align: center; font-size: 13px; color: ${L.t.ink3}`,
          "More is coming",
        )
      : "",
  );
  out.forEach((h, i) => {
    if (slot.html[i] === h) return;
    let e = slot.children[i];
    if (!e) {
      e = document.createElement("div");
      e.className = "mails";
      slot.append(e);
    }
    e.innerHTML = h;
    slot.html[i] = h;
  });
  while (slot.children.length > out.length) slot.lastChild.remove();
  slot.html.length = out.length;
  slot.style.paddingBottom = END(L) + "px";
  if (slot.fresh) {
    slot.fresh = 0;
    slot.scrollTop = at.get(b) ?? 0;
  }
  if (!slot.heard) {
    slot.heard = 1;
    slot.addEventListener(
      "scroll",
      () => {
        if (slot.scrollHeight - slot.scrollTop - slot.clientHeight < 1800) loadBox(S.box, true);
      },
      { passive: true },
    );
  }
}

V.Main = (L, S) => {
  const t = L.t,
    have = boxes.get(S.box),
    ms = mailsIn(S.box);
  const nx = eventsOn(TODAY).find((e) => !e.all && e.s > NOW);
  const busy = copying(),
    bad = S.accounts.filter((k) => ["Needs a new sign-in"].includes(trouble(k)));
  const top =
    head(
      L,
      act(
        L,
        "Boxes",
        `min-width: 0; display: flex; align-items: center; gap: 5px; min-height: 46px`,
        (S.box.includes("@") ? dot(ACC[S.box].c, 12) : "") +
          h1(L, esc(boxName(S.box))) +
          ic("down", 19, 2.2),
        esc(boxName(S.box)) + ", choose what to see",
      ),
      tools(L, S, ["Write", "pen", "New mail"]),
    ) +
    (bad.length
      ? act(
          L,
          "Accounts",
          `flex: none; min-height: 40px; padding: 0 16px 0 ${L.b === "margin" ? MG : 16}px; font-size: 14px; font-weight: 600; color: ${t.st_due}`,
          `${esc(ACC[bad[0]].n)} needs a new sign-in`,
        )
      : "") +
    (busy
      ? d(
          `flex: none; padding: 2px 16px 6px ${L.b === "margin" ? MG : 16}px; font-size: 13px; color: ${t.ink3}`,
          `Copying your mail to this phone, ${busy}`,
        )
      : "");
  const none = !S.accounts.length
    ? ["No account yet", btn(L, "AddAccount", "Add an account", { i: "plus" })]
    : have?.wrong
      ? [esc(have.wrong), btn(L, "!again", "Try again", { k: "tint", i: "refresh" })]
      : !have
        ? ["Reading your mail", ""]
        : [
            S.box === "all" ? "Every inbox is empty" : "Nothing here",
            nx
              ? btn(L, "Focus", `Next: ${esc(nx.n)} at ${hm(nx.s)}`, {
                  k: "tint",
                  i: "focus",
                  s: `max-width: 100%; overflow: hidden`,
                })
              : "",
          ];
  const body = ms.length
    ? `<div class="scr" data-slot="mails" data-pull style="flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain${FADE(L)}"></div>`
    : d(
        "flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 0 34px 40px; text-align: center; touch-action: none",
        (have && !have.wrong && S.accounts.length
          ? d(
              `width: 76px; height: 76px; border-radius: ${L.r14 === "0" ? "0" : "22px"}; background: ${t.hot}; color: ${t.hot_ink}; display: flex; align-items: center; justify-content: center; transform: rotate(-4deg)`,
              ic("check", 44, 2.2),
            )
          : "") +
          `<h2 style="margin: 6px 0 0; ${L.h1}; line-height: 1.25">${none[0]}</h2>` +
          none[1],
        S.accounts.length ? "data-pull" : "",
      );
  if (!view.wide) return tabbed(L, S, "Mail", marginLine(L) + top + body);
  const m = M1(S.pane);
  return tabbed(
    L,
    S,
    "Mail",
    d(
      "flex: 1; min-height: 0; display: flex",
      d(
        "position: relative; flex: none; width: 44%; max-width: 400px; display: flex; flex-direction: column",
        marginLine(L) + top + body,
      ) +
        d(
          `flex: 1; min-width: 0; display: flex; flex-direction: column; border-left: 1px solid ${L.line}`,
          m ? mailView(L, S, m, 1) : "",
        ),
    ),
  );
};

M.Boxes = (L, S) => {
  const t = L.t;
  const cnt = (b) =>
    b === "Drafts"
      ? S.drafts.length
      : b === "you"
        ? S.lists.you
        : b === "others"
          ? S.lists.others
          : b === "news"
            ? S.lists.newsletters
            : b === "all"
              ? S.accounts.reduce((n, k) => n + unreadIn(k), 0)
              : b.includes("@")
                ? unreadIn(b)
                : b[0] === "f"
                  ? (folderById(b.slice(1))?.unread ?? 0)
                  : 0;
  const go = (b) => (b === "Drafts" ? "Drafts" : "!box:" + b);
  const big = (b, s, lead) => {
    const on = S.box === b,
      n = cnt(b);
    return act(
      L,
      go(b),
      `min-width: 0; min-height: 54px; padding: 0 12px; display: flex; align-items: center; gap: 9px; border-radius: ${L.r14}; font-weight: 600; ${on ? L.prim + `; border-radius: ${L.r14}` : `background: ${t.surface}`}`,
      lead +
        sp(`flex: 1; min-width: 0; ${ELL}`, s) +
        (n ? sp("font-size: 14px; font-weight: 500", n) : ""),
      "",
      `aria-pressed="${on}"`,
    );
  };
  const r = (i, s, b) => {
    const n = cnt(b),
      on = S.box === b;
    return act(
      L,
      go(b),
      `min-width: 0; min-height: 44px; padding: 0 12px; display: flex; align-items: center; gap: 10px; border-radius: ${L.r14}; ${on ? `background: ${t.accent_soft}; font-weight: 700` : ""}`,
      sp(`color: ${t.ink2}`, ic(i, 20)) +
        sp(
          `flex: 1; min-width: 0; line-height: 1.2; ${s.includes(" ") && view.w < 400 ? "" : ELL}`,
          s,
        ) +
        (n ? sp(`font-size: 13px; color: ${t.ink3}`, n) : ""),
    );
  };
  const g = (x, gap = 0) =>
    d(`display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${gap}px`, x);
  const line = d(`height: 1px; margin: 8px 12px; background: ${t.border}`);
  const own = S.accounts
    .filter((k) => ACC[k].mail)
    .map((k) => [k, treeOf(ACC[k].mail.folders.filter((f) => f.role === "other"))])
    .filter((x) => x[1].length);
  /** A folder with all of its name, and under it, a step to the right, what is in it. */
  const node = (k, n, deep = 0) => {
    const box = n.folder && "f" + n.folder.id,
      on = S.box === box,
      key = `${k}/${n.path}`,
      has = n.inside.length,
      // What is open here is never out of sight.
      holds = (x) => S.box === "f" + x.folder?.id || x.inside.some(holds),
      open = has && (S.folds[key] ?? n.inside.some(holds)),
      unread = open ? (n.folder?.unread ?? 0) : unreadWithin(n),
      fold = `!fold:${esc(key)}:${open ? 0 : 1}`;
    return (
      d(
        `display: flex; align-items: center; margin-left: ${deep * 20}px; border-radius: ${L.r14}; ${on ? `background: ${t.accent_soft}; font-weight: 700` : ""}`,
        act(
          L,
          box ? go(box) : fold,
          "flex: 1; min-width: 0; min-height: 46px; padding: 6px 4px 6px 12px; display: flex; align-items: center; gap: 12px",
          sp(`flex: none; color: ${t.ink2}`, ic("folder", 20)) +
            sp("flex: 1; min-width: 0; line-height: 1.25; overflow-wrap: anywhere", esc(n.name)) +
            (unread ? sp(`flex: none; font-size: 13px; color: ${t.ink3}`, unread) : ""),
          "",
          on ? 'aria-current="true"' : "",
        ) +
          (has
            ? ib(
                L,
                fold,
                open ? "up" : "down",
                `${open ? "Hide" : "Show"} what is in ${esc(n.name)}`,
                {
                  z: 19,
                  s: "width: 46px; height: 46px",
                },
              )
            : sp("flex: none; width: 46px", "")),
        `data-key="${esc(key)}"`,
      ) + (open ? n.inside.map((x) => node(k, x, deep + 1)).join("") : "")
    );
  };
  return [
    "Mail",
    scr(
      "padding: 4px 8px 0",
      d(
        "padding: 0 4px",
        g(
          big("all", "All inboxes", ic("mail", 20)) +
            S.accounts
              .filter((k) => ACC[k].mail)
              .map((a) => big(a, esc(ACC[a].n), dot(ACC[a].c, 12)))
              .join(""),
          7,
        ),
      ) +
        d("height: 8px") +
        g(
          r("reply", "Waiting on you", "you") +
            r("clock", "Waiting on others", "others") +
            r("news", "Newsletters", "news") +
            r("pen", "Drafts", "Drafts") +
            r("spark", "Starred", "Flagged") +
            r("send", "Sent", "Sent") +
            r("archive", "All mail", "All") +
            r("flash", "Spam", "Spam"),
        ) +
        line +
        act(
          L,
          "Tidy",
          "width: 100%; min-height: 48px; padding: 0 12px; display: flex; align-items: center; gap: 10px; text-align: left",
          sp(`color: ${t.ink2}`, ic("folder", 20)) +
            sp("flex: 1", "Tidy up the inbox") +
            sp(`color: ${t.ink3}`, ic("right", 18)),
        ) +
        own
          .map(
            ([k, fs]) =>
              line +
              (own.length > 1
                ? d(`padding: 0 12px 4px; font-size: 13px; color: ${t.ink3}`, accTag(k))
                : "") +
              fs.map((n) => node(k, n)).join(""),
          )
          .join(""),
    ),
  ];
};

/* ── one mail ── */
/** Fetch the rest of a mail: its words, how it looks, its files and its conversation. */
export async function openMail(id) {
  id = +id;
  let m = M1(id);
  if (m?.full && !m.full.wrong) return seen(m);
  const f = { wait: 1 };
  if (m) m.full = f;
  try {
    const [o, look] = await Promise.all([
      call("open_mail", { id }),
      call("mail_page", { id }).catch(() => null),
    ]);
    if (!m) {
      m = putMail(o.mail.row);
      m.full = f;
    }
    Object.assign(f, {
      wait: 0,
      to: o.mail.to,
      cc: o.mail.cc,
      files: o.mail.files,
      cut: o.mail.cut,
      says: o.no_text,
      talk: (o.talk ?? []).filter((r) => r.id !== id).map((r) => putMail(r).id),
      look,
      web: look?.on_the_web.length && look.web_pictures === "ask" ? 1 : 0,
    });
    f.paper = paper(id, look, o.no_text ?? o.mail.text);
    if (look?.web_pictures === "always") f.paper.web();
    lookTwice(m);
    seen(m);
  } catch (e) {
    if (m) {
      f.wait = 0;
      f.wrong = why(e);
    } else {
      app.say(why(e), { icon: "x" });
      app.press("back");
    }
  }
  app.draw();
}
/** A mail made of false links says the same thing in each: this many are enough to be told. */
const MOST_LINKS = 3;
/** Which sites in an open mail are written to be taken for another. The engine compares the letters here on
 *  the phone. A hint that can't be had is no reason to trouble anybody. */
async function lookTwice(m) {
  const f = m.full;
  const from = siteOf(`mailto:${m.from.address}`);
  const sites = f.paper.sites;
  const hosts = [...new Set([from, ...sites])].filter(Boolean);
  const like = hosts.length ? await call("mail_lookalikes", { hosts }).catch(() => ({})) : {};
  f.paper.like = like;
  const line = (start, site) => `${start} ${site}. That looks like ${like[site]}, but isn’t.`;
  f.twice = [
    ...(like[from] ? [line("This mail came from", from)] : []),
    ...sites
      .filter((x) => like[x] && x !== from)
      .slice(0, MOST_LINKS)
      .map((x) => line("A link goes to", x)),
  ];
  if (f.twice.length) app.draw();
}
/** Opened or not, for the engine too, which then counts anew what each mailbox has unread. */
async function mark(ids, opened) {
  await call("mark_mail_opened", { ids, opened });
  await loadAccounts();
  app.draw();
}
function seen(m) {
  if (!m.u) return;
  m.u = 0;
  mark(m.ids, true).catch((e) => console.warn(why(e)));
}
V.Read = (L, S) => {
  const m = M1(S.arg);
  return full(
    L,
    m
      ? mailView(L, S, m)
      : d("flex: none; padding: 0 4px", ib(L, "back", "left", "Back", { z: 24 })),
  );
};
const size = (n) =>
  n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;
const mailView = (L, S, m, pane = 0) => {
  const t = L.t,
    c = L.fc,
    ids = boxes.get(S.box)?.ids ?? [],
    i = ids.indexOf(m.id),
    f = m.full ?? { wait: 1 };
  const big = "width: 46px; height: 46px";
  const all = [...(f.to ?? []), ...(f.cc ?? [])],
    me = ACC[m.k].address.toLowerCase(),
    others = all.filter((x) => x.address.toLowerCase() !== me).length;
  const line = (a, l) =>
    l?.length
      ? d(
          "",
          sp("font-weight: 600", a + " ") +
            l.map((x) => esc(x.name ? `${x.name} (${x.address})` : x.address)).join(", "),
        )
      : "";
  const fc = (k, j) =>
    act(
      L,
      `!save:${m.id}:${j}`,
      `width: 100%; min-height: 46px; padding: 0 13px; display: flex; align-items: center; gap: 11px; ${L.fill}`,
      ic("doc", 20) +
        sp(`flex: 1; min-width: 0; font-weight: 600; ${ELL}`, esc(k.name)) +
        sp(`font-size: 13px; color: ${c.ink3}`, size(k.size)) +
        ic("down", 18, 2),
      "Save " + esc(k.name),
    );
  const talk = (f.talk ?? []).map(M1).filter(Boolean);
  return (
    d(
      `flex: none; display: flex; align-items: center; padding: 0 6px 0 ${pane ? 14 : 4}px; min-height: 46px`,
      (pane ? "" : ib(L, "back", "left", "Back to the list", { z: 24 })) +
        sp(
          `flex: 1; font-size: 13px; color: ${t.ink3}`,
          i >= 0 ? `${i + 1} of ${ids.length}${boxes.get(S.box).next ? "+" : ""}` : "",
        ) +
        (canFile(m) && !NOTFILED.includes(S.box)
          ? ib(L, "!archive:" + m.id, "archive", "Archive")
          : "") +
        (canBin(m) ? ib(L, "!bin:" + m.id, "trash", "Delete") : "") +
        ib(L, "!unread:" + m.id, "unread", "Mark unread") +
        ib(L, "MailMore:" + m.id, "more", "More"),
    ) +
    scr(
      "padding: 0 0 16px",
      d(
        "padding: 0 16px",
        `<h1 style="margin: 0; ${L.h1}; line-height: 1.2; overflow-wrap: anywhere; user-select: text">${esc(m.s)}</h1>` +
          d(
            "display: flex; gap: 11px; align-items: center; margin-top: 10px",
            av(L, esc(initials(named(m.from))), faceOf(m.from.address || named(m.from)), 40) +
              d(
                "flex: 1; min-width: 0",
                d(
                  "display: flex; justify-content: space-between; gap: 8px; align-items: baseline",
                  sp(`font-weight: 700; font-size: 16px; ${ELL}`, esc(named(m.from))) +
                    sp(`flex: none; font-size: 13px; color: ${t.ink3}`, m.t),
                ) +
                  act(
                    L,
                    "!more",
                    `display: flex; align-items: center; gap: 6px; min-height: 28px; font-size: 13px; color: ${t.ink3}`,
                    dot(ACC[m.k].c, 9) +
                      esc(ACC[m.k].n) +
                      (others ? `, and ${others} other${others > 1 ? "s" : ""}` : "") +
                      ic(S.more ? "up" : "down", 15, 2),
                    "Show who it went to",
                  ),
              ),
          ) +
          (S.more
            ? d(
                `margin-top: 6px; padding: 10px 14px; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; user-select: text; ${L.fill}`,
                line("From", [m.from]) +
                  line("To", f.to) +
                  line("Copy to", f.cc) +
                  d(
                    `color: ${c.ink3}`,
                    new Date(m.at).toLocaleString("en-GB", {
                      dateStyle: "full",
                      timeStyle: "short",
                    }),
                  ),
              )
            : "") +
          (f.twice?.length
            ? `<section role="status" aria-label="Look twice" style="margin-top: 10px; padding: 12px 14px; ${L.fill}; border-left: 4px solid ${c.st_due ?? t.st_due}; font-size: 14px; line-height: 1.45; overflow-wrap: anywhere">` +
              d(
                "display: flex; gap: 9px; align-items: center; font-weight: 700",
                ic("warn", 20) + "Look twice",
              ) +
              f.twice.map((x) => p("margin: 4px 0 0", esc(x))).join("") +
              "</section>"
            : "") +
          (f.web
            ? act(
                L,
                "Pictures:" + m.id,
                `width: 100%; margin-top: 10px; min-height: 44px; padding: 0 13px; display: flex; align-items: center; gap: 11px; ${L.fill}; font-size: 14px; font-weight: 600`,
                ic("paint", 19) + "Show its pictures",
              )
            : ""),
      ) +
        (f.wait
          ? d(`padding: 26px 16px; color: ${t.ink3}`, "Fetching it")
          : f.wrong
            ? d(
                "padding: 20px 16px; display: flex; flex-direction: column; gap: 12px; align-items: flex-start",
                esc(f.wrong) + btn(L, "!reopen:" + m.id, "Try again", { k: "tint", i: "refresh" }),
              )
            : `<div data-slot="paper" data-id="${m.id}" style="margin: 12px ${L.r14 === "0" ? 0 : 8}px 0; border-radius: ${L.r14 === "0" ? 0 : 12}px; overflow: hidden; background: #fff"></div>`) +
        (f.cut
          ? p(
              `padding: 8px 16px; font-size: 14px; color: ${t.ink3}`,
              "This mail is very long. Only its start is here.",
            )
          : "") +
        (f.files?.length
          ? d(
              "margin: 14px 16px 0; display: flex; flex-direction: column; gap: 6px",
              f.files.map(fc).join(""),
            )
          : "") +
        (talk.length
          ? d(
              "margin: 16px 0 0; padding: 0 16px",
              h2(L, "The conversation") +
                talk
                  .reverse()
                  .map((x) =>
                    act(
                      L,
                      "Read:" + x.id,
                      `width: 100%; min-height: 50px; display: flex; align-items: center; gap: 11px; border-bottom: 1px solid ${L.line}`,
                      av(
                        L,
                        esc(initials(named(x.from))),
                        faceOf(x.from.address || named(x.from)),
                        32,
                      ) +
                        d(
                          "flex: 1; min-width: 0; line-height: 1.3",
                          d(`font-weight: 600; ${ELL}`, esc(named(x.from))) +
                            d(`font-size: 13px; color: ${t.ink3}; ${ELL}`, esc(x.x)),
                        ) +
                        sp(`flex: none; font-size: 12px; color: ${t.ink3}`, x.t),
                    ),
                  )
                  .join(""),
            )
          : ""),
    ) +
    bottom(
      L,
      "",
      ib(L, "!reply:" + m.id, "reply", "Reply", { s: big, c: L.ftc.ink2 }) +
        (others && all.length > 1
          ? ib(L, "!replyall:" + m.id, "replyall", "Reply to all", { s: big, c: L.ftc.ink2 })
          : "") +
        ib(L, "!forward:" + m.id, "fwd", "Forward", { s: big, c: L.ftc.ink2 }) +
        d("flex: 1") +
        (NOTFILED.includes(S.box)
          ? ""
          : m.to
            ? d(
                `min-width: 0; display: flex; overflow: hidden; ${L.prim}`,
                act(
                  L,
                  "!file:" + m.id,
                  `min-width: 0; height: 46px; padding: 0 12px 0 15px; display: flex; align-items: center; gap: 8px; font-weight: 700`,
                  ic("folder", 20, 2) + sp(ELL, (view.w < 400 ? "" : "File in ") + esc(m.to.name)),
                  "File in " + esc(m.to.name),
                ) +
                  act(
                    L,
                    "MoveTo:" + m.id,
                    `flex: none; width: 44px; height: 46px; display: flex; align-items: center; justify-content: center; border-left: 1px solid ${rgba(L.primC[1], 0.35)}`,
                    ic("down", 19, 2.2),
                    "Another folder",
                  ),
              )
            : btn(L, "MoveTo:" + m.id, "File in…", { i: "folder", h: 46 })),
    )
  );
};
export function fillPaper(slot) {
  const f = M1(slot.dataset.id)?.full;
  if (f?.paper && slot.firstChild !== f.paper.box) slot.replaceChildren(f.paper.box);
}
M.Pictures = (L, S, a) => {
  const m = M1(a);
  return [
    "Its pictures",
    d(
      "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
      p("", `They come from the web, so ${esc(named(m.from))} can see that you opened this mail.`) +
        btn(L, "!pictures:" + a + ":0", "Show them this time", { h: 48 }) +
        btn(L, "!pictures:" + a + ":1", "Always for this sender", { h: 48, k: "sec" }),
    ),
  ];
};
Object.assign(DO, {
  pictures(id, always) {
    const m = M1(id);
    S.sheet = null;
    m.full.web = 0;
    m.full.paper.web();
    if (+always)
      call("show_pictures_from", { id: +id, always: true }).catch((e) =>
        app.say(why(e), { icon: "x" }),
      );
  },
  reopen(id) {
    M1(id).full = null;
    openMail(id);
  },
  more() {
    S.more = S.more ? 0 : 1;
  },
  async save(id, file) {
    app.say("Saving it", { icon: "down" });
    try {
      const at = await call("save_mail_file", { mail: +id, file: +file });
      const n = M1(id).full.files[+file].name;
      if (at) app.say(`${n} is in your downloads`, { act: "Open", then: () => app.show(at, n) });
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
  },
});

M.MailMore = (L, S, a) => {
  const m = M1(a);
  const r = (i, s, go) => act(L, go, ROW, ic(i, 23) + s);
  const wait = boxes.get("you")?.ids.includes(m.id);
  const f = canFile(m) && !NOTFILED.includes(S.box);
  return [
    "More",
    (f ? r("folder", "Choose a folder", "MoveTo:" + m.id) : "") +
      r("unread", "Mark unread", "!unread:" + m.id) +
      r("clock", wait ? "Nobody is waiting" : "Someone is waiting on me", "!wait:" + m.id) +
      r("check", "Make it a task", "!mailtask:" + m.id) +
      r("cal", "Make it an event", "!mailev:" + m.id) +
      (f ? r("archive", "Archive", "!archive:" + m.id) : "") +
      (canBin(m) ? r("trash", "Delete", "!bin:" + m.id) : ""),
  ];
};
M.MoveTo = (L, S, a) => {
  const t = L.t,
    m = M1(a);
  const q = S.find.trim().toLowerCase();
  if (!canFile(m))
    return [
      "File in",
      d(
        "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 14px",
        p(
          "",
          `PM may read the mail of ${esc(ACC[m.k].n)}, but not move or delete it. Sign in again to allow that.`,
        ) + btn(L, "!whole:" + m.k, "Sign in again", { h: 48 }),
      ),
    ];
  const all = placesFor(m.a),
    lately = (S.lately[m.k] ?? []).map((id) => all.find((f) => f.id === id));
  const best = q
    ? []
    : [
        ...new Map(
          [
            m.to && all.find((f) => f.id === m.to.id),
            ...m.likely.map((id) => all.find((f) => f.id === id)),
            ...lately,
          ]
            .filter(Boolean)
            .map((f) => [f.id, f]),
        ).values(),
      ].slice(0, 4);
  const rest = all.filter((f) => f.name.toLowerCase().includes(q) && !best.includes(f));
  const f = (x, note, big) =>
    act(
      L,
      `!fileto:${m.id}:${x.id}`,
      `width: calc(100% - 32px); min-height: ${big ? 58 : 50}px; margin: 0 16px ${big ? 8 : 0}px; padding: 0 16px; display: flex; align-items: center; gap: 14px; border-radius: ${L.r14}; ${big === 2 ? `${L.prim}; border-radius: ${L.r14}` : big ? `background: ${t.surface}` : ""}`,
      ic("folder", 22) +
        d(
          "flex: 1; min-width: 0; padding: 6px 0; line-height: 1.25; overflow-wrap: anywhere",
          d(`font-weight: ${big ? 600 : 500}`, esc(folderEnd(x.name))) +
            (folderAbove(x.name)
              ? d("font-size: 13px; opacity: 0.75", esc(folderAbove(x.name)))
              : ""),
        ) +
        (note ? sp("flex: none; font-size: 14px", note) : ""),
    );
  const said = m.to
    ? {
        subject: "as before",
        sender: `like others from ${esc(first(m.from))}`,
        company: "like others from there",
      }[m.to.like]
    : "";
  const typed = esc(S.find.trim());
  return [
    "File in",
    field(L, "find", "find", "Find a folder", {
      i: "search",
      hint: "Find or name a folder",
      value: typed,
      s: "flex: none; margin: 6px 16px 14px",
    }) +
      scr(
        "",
        best
          .map((x, i) => {
            const sure = !i && m.to?.id === x.id;
            return f(x, sure && view.w > 380 ? said : "", sure ? 2 : 1);
          })
          .join("") +
          rest.map((x) => f(x)).join("") +
          (q && !all.some((x) => x.name.toLowerCase() === q)
            ? act(
                L,
                `!newfolder:${m.id}`,
                `min-height: 50px; margin: 0 16px; padding: 0 16px; display: flex; align-items: center; gap: 14px; color: ${t.accent_text}; font-weight: 600`,
                ic("plus", 22, 2) + `New folder “${typed}”`,
              )
            : q
              ? ""
              : act(
                  L,
                  "!focus:find",
                  `min-height: 50px; margin: 0 16px; padding: 0 16px; display: flex; align-items: center; gap: 14px; color: ${t.accent_text}; font-weight: 600`,
                  ic("plus", 22, 2) + "New folder",
                )),
      ),
    { tall: 1 },
  ];
};

/* filing: the list changes at once, the mailbox a moment later */
let filing = Promise.resolve();
function gone(m, folder, words) {
  if (!folder) return app.say("This account has no place for that", { icon: "x" });
  const from = /^f\d/.test(S.box) ? +S.box.slice(1) : undefined;
  return takeAway(m, words, () =>
    call("file_mail", { mails: m.ids.map((id) => ({ id, folder: folder.id, from })) }),
  );
}
function takeAway(m, words, ask, icon) {
  const ids = boxes.get(S.box)?.ids ?? [],
    i = ids.indexOf(m.id),
    next = ids[i + 1] ?? ids[i - 1];
  const open = S.scr === "Read" && +S.arg === m.id;
  const back = takeOut(m);
  S.sheet = null;
  let taken = 0;
  const work = filing.then(ask);
  filing = work.catch(() => {});
  work.then(
    (r) => {
      if (r.stopped || (!r.moved.length && !r.press)) {
        if (!taken) {
          back();
          app.say(r.stopped ?? "It isn’t in that folder any more", { icon: "x" });
          loadBox(S.box);
        }
      }
    },
    (e) => {
      back();
      app.say(why(e), { icon: "x" });
      app.draw();
    },
  );
  app.say(words, {
    ...(icon ? { icon } : {}),
    act: "Undo",
    then() {
      taken = 1;
      back();
      app.draw();
      filing = filing
        .then(async () => {
          const r = await work.catch(() => null);
          if (r?.press) await call("undo_mail_filing", { press: r.press });
          await loadBox(S.box);
        })
        .catch((e) => app.say(why(e), { icon: "x" }));
    },
  });
  if (+S.pane === m.id && next) {
    S.pane = next;
    openMail(next);
  }
  if (open) {
    if (next) {
      S.arg = "" + next;
      S.more = 0;
      openMail(next);
      return "push";
    }
    return app.back();
  }
  return "";
}
const unread = (m, u) => {
  m.u = u;
  mark(u ? [m.id] : m.ids, !u).catch((e) => app.say(why(e), { icon: "x" }));
};
/** Pulled down: look for new mail in what is on screen, now, and say so when a mailbox can't be reached. */
export async function freshMail() {
  const box = S.box;
  const all = (box.includes("@") ? [box] : S.accounts).filter((k) => ACC[k].mail);
  const looks = all.map((k) => call("sync_mailbox", { sourceId: ACC[k].mail.source_id }));
  await Promise.race([Promise.allSettled(looks), new Promise((r) => setTimeout(r, 20000))]);
  await loadAccounts();
  await Promise.all([loadLists(), loadBox(box)]);
  app.draw();
  const wrong = (m) =>
    m?.needs_reconnect
      ? "needs a new sign-in"
      : m?.live.offline
        ? "can’t be reached right now"
        : m?.live.error && "couldn’t be read";
  const bad = all.find((k) => wrong(ACC[k].mail));
  if (bad) app.say(`${ACC[bad].n} ${wrong(ACC[bad].mail)}`, { icon: "x" });
}

Object.assign(DO, {
  box(b) {
    S.box = b;
    S.sheet = null;
    if (!boxes.has(b) || b !== "all") loadBox(b);
    else app.draw();
    if (S.scr !== "Main") return app.leave("Main");
  },
  again() {
    loadBox(S.box);
    call("sync_mail_if_due").catch(() => {});
  },
  file(id) {
    const m = M1(id);
    if (!m.to) return app.go("MoveTo", id);
    return DO.fileto(id, m.to.id);
  },
  archive: (id) => {
    const m = M1(id);
    if (!canFile(m)) return app.go("MoveTo", id);
    return gone(m, archiveOf(m), "Archived");
  },
  fold(key, open) {
    S.folds[key] = +open;
    remember();
  },
  bin(id) {
    const m = M1(id);
    if (!canFile(m)) return app.go("MoveTo", id);
    const n = m.ids.length;
    return takeAway(
      m,
      n > 1 ? `${n} mails deleted` : "Deleted",
      () => call("bin_mail", { mails: m.ids }),
      "trash",
    );
  },
  fileto(id, f) {
    const m = M1(id),
      to = folderById(f);
    const l = (S.lately[m.k] ??= []);
    S.lately[m.k] = [to.id, ...l.filter((x) => x !== to.id)].slice(0, 4);
    remember();
    return gone(m, to, `Moved to ${folderEnd(to.name)}`);
  },
  async newfolder(id) {
    const m = M1(id),
      name = S.find.trim();
    app.say(`Making “${name}”`, { icon: "folder" });
    try {
      const f = await call("make_mail_folder", { sourceId: m.a, name });
      await app.accounts();
      app.go("");
      app.put(DO.fileto(id, f));
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
  },
  unread(id) {
    const m = M1(id);
    unread(m, 1);
    S.sheet = null;
    app.say("Marked unread", { icon: "unread" });
    return S.scr === "Read" ? app.back() : "";
  },
  swap(id) {
    const m = M1(id);
    unread(m, m.u ? 0 : 1);
    app.say(m.u ? "Marked unread" : "Marked read", { icon: "unread" });
  },
  async wait(id) {
    const on = !boxes.get("you")?.ids.includes(+id);
    S.sheet = null;
    try {
      await call("put_mail_waiting", { id: +id, waiting: on });
      await loadBox("you");
      await loadLists();
      app.say(on ? "In “Waiting on you”" : "Nobody is waiting");
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
    app.draw();
  },
  mailtask(id) {
    const m = M1(id);
    S.task = { t: m.s, day: "Today", why: `From a mail by ${named(m.from)}` };
    S.sheet = ["Task", ""];
    return "sheet";
  },
  mailev(id) {
    const m = M1(id);
    S.sheet = null;
    return app.newEvent({ txt: m.s });
  },
});

/* ── writing ── */
const party = (x) => ({ name: x.name ?? "", address: x.address });
let saving,
  saved = Promise.resolve();
/** Keep the draft in PM, a moment after the last letter. */
export function keepDraft(now) {
  const D = S.draft;
  if (!D?.id) return saved;
  clearTimeout(saving);
  const write = () => {
    saving = null;
    const edit = {
      source_id: D.source_id,
      from_name: D.from_name,
      to: D.to.map(party),
      cc: D.cc.map(party),
      bcc: D.bcc.map(party),
      subject: D.subject,
      text: D.text,
      quoted: !!D.quote,
    };
    saved = saved
      .catch(() => {})
      .then(() => call("save_mail_draft", { id: D.id, edit }))
      .then((n) => {
        for (const k of ["files", "files_left", "state", "said", "came_from"]) D[k] = n[k];
      });
    return saved;
  };
  if (now) return write();
  saving = setTimeout(() => write().catch((e) => app.say(why(e), { icon: "x" })), 700);
  return saved;
}
export async function draftFor(kind, o = {}) {
  S.sheet = null;
  try {
    const from =
      o.from ??
      (S.box.includes("@")
        ? S.box
        : (S.accounts.find((k) => ACC[k].mail?.can_send) ?? S.accounts.find((k) => ACC[k].mail)));
    if (!o.about && !ACC[from].mail)
      return app.say("Add an account with mail first", { icon: "mail" });
    const n = await call("start_mail_draft", {
      kind,
      sourceId: o.about ? null : ACC[from].mail.source_id,
      about: o.about ?? null,
    });
    S.draft = { ...n, ...o.with };
    if (o.with) keepDraft();
    S.drafts.unshift(S.draft);
    app.put(app.leave("Write"));
    if (n.files_left)
      call("bring_mail_files", { id: n.id }).then(
        (x) => {
          Object.assign(n === S.draft ? n : (S.draft ?? n), {
            files: x.files,
            files_left: x.files_left,
          });
          app.draw();
        },
        (e) => app.say(why(e), { icon: "x" }),
      );
  } catch (e) {
    app.say(why(e), { icon: "x" });
  }
}
const chipP = (L, x, k, i) =>
  act(
    L,
    `!unto:${k}:${i}`,
    `min-width: 0; max-width: 100%; height: 38px; padding: 0 12px 0 5px; display: flex; align-items: center; gap: 8px; ${L.fill}; border-radius: ${L.r99}; font-size: 15px; font-weight: 500`,
    av(L, esc(initials(named(x))), faceOf(x.address), 28) + sp(ELL, esc(named(x))),
    "Remove " + esc(named(x)),
  );
const TITLE = { new: "New mail", reply: "Reply", reply_all: "Reply to all", forward: "Forward" };
V.Write = (L, S) => {
  const t = L.t,
    D = S.draft,
    c = L.fc;
  if (!D) return full(L, "");
  const fld = (k, v) =>
    d(
      `flex: none; min-height: 46px; margin: 0 16px; border-bottom: 1px solid ${L.line}; display: flex; align-items: center; gap: 12px`,
      sp(`flex: none; width: 52px; font-size: 14px; color: ${t.ink3}`, k) + v,
    );
  const z = "width: 46px; height: 46px";
  const from = S.accounts.find((k) => ACC[k].mail?.source_id === D.source_id) ?? "";
  const who = (k, name) =>
    fld(
      name,
      d(
        "flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 0",
        D[k].map((x, i) => chipP(L, x, k, i)).join(""),
      ) + ib(L, "People:" + k, "plus", `Add a person, ${name}`),
    );
  const cc = D.cc.length || D.bcc.length || S.cc;
  return full(
    L,
    d(
      "flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 2px 4px",
      ib(L, "!closedraft", "x", "Close and keep the draft") +
        d("flex: 1; min-width: 0; padding-left: 4px", h1(L, TITLE[D.kind])) +
        ib(L, "DraftMore", "more", "More") +
        btn(L, "!look", "Send", { i: "send", h: 46 }),
    ) +
      (D.said || D.state === "unsure"
        ? d(
            `flex: none; margin: 0 16px 6px; padding: 10px 14px; font-size: 14px; ${L.fill}`,
            esc(D.said ?? "This mail may have gone out. Look in Sent before you send it again."),
          )
        : "") +
      fld(
        "From",
        act(
          L,
          "From",
          "min-width: 0; min-height: 44px; display: flex; align-items: center; gap: 8px",
          accTag(from) + ic("down", 17, 2),
          `From ${esc(ACC[from].n)}, change`,
        ),
      ) +
      who("to", "To") +
      (cc ? who("cc", "Copy") + (D.bcc.length || S.cc ? who("bcc", "Hidden") : "") : "") +
      fld(
        "Subject",
        `<label style="flex: 1; min-width: 0"><span style="${HID}">Subject</span><input id="subj" data-in="draft.subject" value="${esc(D.subject)}" autocapitalize="sentences" placeholder="What it’s about" style="width: 100%; border: 0; background: none; outline: none; padding: 10px 0; font: inherit; font-weight: 500; color: ${t.ink}"></label>`,
      ) +
      scr(
        "padding: 12px 16px; font-size: 16px; line-height: 1.5",
        `<label><span style="${HID}">Your mail</span><textarea id="body" data-in="draft.text" data-grow rows="6" autocapitalize="sentences" placeholder="Write, or press the microphone" style="display: block; width: 100%; box-sizing: border-box; border: 0; outline: none; resize: none; overflow: hidden; background: none; padding: 0; font: inherit; color: ${t.ink}">${esc(D.text)}</textarea></label>` +
          D.files
            .map((f) =>
              d(
                `margin-top: 10px; min-height: 50px; padding: 0 6px 0 14px; display: flex; align-items: center; gap: 12px; ${L.fill}`,
                ic("doc", 22) +
                  sp(
                    `flex: 1; min-width: 0; font-size: 16px; font-weight: 600; ${ELL}`,
                    esc(f.name),
                  ) +
                  sp(`font-size: 13px; color: ${c.ink3}`, size(f.size)) +
                  ib(L, "!nofile:" + f.id, "x", "Remove the file", { z: 20, c: c.ink2 }),
              ),
            )
            .join("") +
          (D.files_left
            ? p(
                `margin-top: 10px; font-size: 14px; color: ${t.ink3}`,
                `Fetching ${D.files_left} file${D.files_left > 1 ? "s" : ""} of that mail`,
              )
            : "") +
          (D.quote
            ? act(
                L,
                "!more",
                `margin-top: 16px; min-height: 44px; display: flex; align-items: center; gap: 8px; text-align: left; font-size: 14px; color: ${t.ink3}`,
                ic(S.more ? "down" : "right", 18, 2) + esc(D.quote.head.split("\n")[0]),
              ) +
              (S.more
                ? d(
                    `padding-left: 14px; border-left: 3px solid ${L.line}; font-size: 15px; color: ${t.ink2}; white-space: pre-wrap; overflow-wrap: anywhere`,
                    esc(D.quote.text),
                  )
                : "")
            : ""),
      ) +
      bottom(
        L,
        "padding: 5px 10px 8px; gap: 4px",
        ib(L, "!attach", "clip", "Attach a file", { s: z, c: L.ftc.ink2 }) +
          ib(L, "!times", "cal", "Offer free times", { s: z, c: L.ftc.ink2 }) +
          (S.as.sw?.on && S.as.ai
            ? ib(L, "Help", "spark", "Have the assistant write", { s: z, c: L.ftc.ink2 })
            : "") +
          d("flex: 1") +
          mic(L, "Speak:write", "Speak instead", 46),
      ),
  );
};
M.DraftMore = (L, S) => {
  const D = S.draft,
    r = (i, s, go) => act(L, go, ROW, ic(i, 23) + s);
  return [
    "This mail",
    r("people", "Copy and hidden copy", "!cc") +
      (D.quote ? r("minus", "Leave out what it answers", "!noquote") : "") +
      r("trash", "Throw the draft away", "!dropdraft"),
  ];
};
M.From = (L, S) => [
  "From",
  S.accounts
    .filter((k) => ACC[k].mail)
    .map((k) =>
      act(
        L,
        "!from:" + k,
        ROW,
        dot(ACC[k].c, 14) +
          d(
            "flex: 1; min-width: 0; line-height: 1.3",
            d("font-weight: 600", esc(ACC[k].n)) +
              d(`font-size: 13px; color: ${L.t.ink3}; ${ELL}`, esc(ACC[k].address)),
          ) +
          (ACC[k].mail.source_id === S.draft.source_id ? ic("check", 22, 2.4) : ""),
      ),
    )
    .join(""),
];
// who to add: to a mail, or to an event
let asked = 0;
export function lookPeople() {
  const words = S.who.q.trim(),
    n = ++asked;
  call("mail_people", { words }).then(
    (l) => {
      if (n !== asked) return;
      S.who.list = l;
      app.draw();
    },
    (e) => console.warn(why(e)),
  );
}
const ADDR = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$/;
M.People = (L, S, k) => {
  const have = k === "event" ? S.ev.ppl : S.draft[k],
    q = S.who.q.trim();
  const typed =
    ADDR.test(q) && !S.who.list.some((x) => x.address.toLowerCase() === q.toLowerCase())
      ? [{ name: "", address: q }]
      : [];
  S.who.now = [...typed, ...S.who.list];
  return [
    { event: "Who’s coming", to: "To", cc: "Copy to", bcc: "Hidden copy to" }[k],
    field(L, "who", "who.q", "A name or an address", {
      i: "search",
      value: esc(S.who.q),
      type: "email",
      caps: "off",
      enter: "person:" + k + ":0",
      s: "flex: none; margin: 6px 16px 8px",
    }) +
      scr(
        "",
        S.who.now
          .map((x, i) =>
            act(
              L,
              `!person:${k}:${i}`,
              "width: 100%; min-height: 56px; padding: 0 20px; display: flex; align-items: center; gap: 14px",
              av(L, esc(initials(named(x))), faceOf(x.address), 38) +
                d(
                  "flex: 1; min-width: 0; line-height: 1.3",
                  d(`font-weight: 600; ${ELL}`, esc(named(x))) +
                    (x.name
                      ? d(`font-size: 14px; color: ${L.t.ink3}; ${ELL}`, esc(x.address))
                      : ""),
                ) +
                (have.some((y) => y.address === x.address) ? ic("check", 22, 2.4) : ""),
            ),
          )
          .join("") ||
          p(
            `padding: 14px 24px; color: ${L.t.ink3}`,
            q ? "Nobody PM knows. Type the whole address." : "",
          ),
      ),
    { tall: 1 },
  ];
};
M.CheckSend = (L, S) => {
  const t = L.t,
    D = S.draft,
    K = S.check;
  const line = (k, v) =>
    d(
      `display: flex; gap: 14px; padding: 9px 0; border-bottom: 1px solid ${t.border}`,
      sp(`width: 60px; flex: none; color: ${t.ink3}; font-size: 15px`, k) +
        d("flex: 1; min-width: 0; overflow-wrap: anywhere", v),
    );
  if (!K) return ["Send this?", ""];
  const l = (x) =>
    x
      .map((y) =>
        d(
          "",
          sp("font-weight: 600", esc(named(y))) +
            (y.name ? d(`font-size: 14px; color: ${t.ink3}`, esc(y.address)) : ""),
        ),
      )
      .join("");
  const n = K.to.length + K.cc.length + K.bcc.length;
  return [
    "Send this?",
    scr(
      "padding: 4px 24px 0",
      line("From", l([K.from])) +
        (K.to.length ? line("To", l(K.to)) : "") +
        (K.cc.length ? line("Copy", l(K.cc)) : "") +
        (K.bcc.length ? line("Hidden", l(K.bcc)) : "") +
        (K.added.length
          ? d(
              `padding: 9px 0; font-size: 14px; color: ${t.st_due}`,
              `New in this conversation: ${esc(K.added.join(", "))}`,
            )
          : "") +
        line("Subject", esc(K.subject) || "No subject") +
        K.files.map((f) => line("File", esc(f.name))).join("") +
        d(
          `padding: 14px 0 16px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere`,
          esc(D.text) || sp(`color: ${t.ink3}`, "No words yet"),
        ),
    ) +
      d(
        "flex: none; padding: 10px 24px 0; display: flex; gap: 10px",
        btn(L, "back", "Not yet", { k: "sec", s: "flex: 1", h: 48, px: 8 }) +
          btn(
            L,
            "!send",
            S.sending
              ? "Sending"
              : `Send to ${esc(first(K.to[0] ?? K.cc[0] ?? K.bcc[0]))}${n > 1 ? ` and ${n - 1} more` : ""}`,
            { i: "send", s: "flex: 1.6; min-width: 0; overflow: hidden", h: 48, px: 8 },
          ),
      ),
  ];
};
V.Drafts = (L, S) =>
  full(
    L,
    d(
      "flex: none; display: flex; align-items: center; padding: 0 12px 0 4px; min-height: 46px",
      ib(L, "back", "left", "Back", { z: 24 }) + h1(L, "Drafts"),
    ) +
      scr(
        "padding: 0 16px 24px",
        S.drafts
          .map((D) =>
            act(
              L,
              "!draft:" + D.id,
              `width: 100%; min-height: 58px; display: flex; flex-direction: column; justify-content: center; border-bottom: 1px solid ${L.line}`,
              d(
                `font-weight: 600; ${ELL}`,
                (D.to.length ? "To " + esc(D.to.map(named).join(", ")) : "To nobody yet") +
                  (D.state === "unsure"
                    ? sp(`color: ${L.t.st_due}`, " may have gone out")
                    : D.said
                      ? sp(`color: ${L.t.st_due}`, " not sent")
                      : ""),
              ) +
                d(
                  `font-size: 14px; color: ${L.t.ink3}; ${ELL}`,
                  esc(D.subject || D.text || "Nothing written yet"),
                ),
            ),
          )
          .join("") || p(`padding-top: 30px; text-align: center; color: ${L.t.ink3}`, "No drafts."),
      ),
  );
const empty = (D) => !D.text.trim() && !D.subject.trim() && !D.to.length && !D.files.length;
const forget = (D) => {
  clearTimeout(saving);
  S.drafts = S.drafts.filter((x) => x.id !== D.id);
  if (S.draft === D) S.draft = null;
};
/** The free hours of the next working days, in words. */
function freeTimes() {
  const out = [];
  for (let n = TODAY + 1; out.length < 3 && n < TODAY + 10; n++) {
    if (["Saturday", "Sunday"].includes(wd(n))) continue;
    let a = 9;
    const gaps = [];
    for (const e of eventsOn(n).filter((e) => !e.all)) {
      if (e.s - a >= 1) gaps.push([a, Math.min(18, e.s)]);
      a = Math.max(a, e.e);
    }
    if (18 - a >= 1) gaps.push([a, 18]);
    const g = gaps
      .filter(([x, y]) => y - x >= 1 && x < 18)
      .sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    if (g) out.push(`${long(n)} between ${hm(g[0])} and ${hm(g[1])}`);
  }
  return out;
}
Object.assign(DO, {
  reply: (id) => void draftFor("reply", { about: +id }),
  replyall: (id) => void draftFor("reply_all", { about: +id }),
  forward: (id) => void draftFor("forward", { about: +id }),
  mailto: (a) =>
    void draftFor("new", { with: { to: [{ name: "", address: decodeURIComponent(a) }] } }),
  draft(id) {
    S.draft = S.drafts.find((x) => x.id === +id);
    S.cc = 0;
    return app.leave("Write");
  },
  async closedraft() {
    const D = S.draft;
    if (D && empty(D)) {
      forget(D);
      call("discard_mail_draft", { id: D.id }).catch(() => {});
    } else if (D) {
      keepDraft(1).catch((e) => app.say(why(e), { icon: "x" }));
      app.say("Kept in Drafts");
    }
    app.put(app.back());
  },
  dropdraft() {
    const D = S.draft;
    S.sheet = null;
    forget(D);
    call("discard_mail_draft", { id: D.id }).catch((e) => app.say(why(e), { icon: "x" }));
    app.say("Draft thrown away", { icon: "trash" });
    return app.back();
  },
  cc() {
    S.cc = 1;
    S.sheet = null;
  },
  noquote() {
    S.draft.quote = null;
    S.sheet = null;
    keepDraft();
  },
  from(k) {
    S.draft.source_id = ACC[k].mail.source_id;
    S.sheet = null;
    keepDraft();
  },
  unto(k, i) {
    S.draft[k].splice(+i, 1);
    keepDraft();
  },
  person(k, i) {
    const x = S.who.now[+i];
    if (!x) return;
    const l = k === "event" ? S.ev.ppl : S.draft[k],
      at = l.findIndex((y) => y.address === x.address);
    at < 0 ? l.push(party(x)) : l.splice(at, 1);
    S.who = { q: "", list: S.who.list };
    S.sheet = null;
    if (k !== "event") keepDraft();
  },
  async attach() {
    const D = S.draft;
    S.picking = 1;
    try {
      await keepDraft(1);
      const n = await call("attach_to_mail_draft", { id: D.id });
      if (n) Object.assign(D, { files: n.files });
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
    S.picking = 0;
    app.draw();
  },
  async nofile(f) {
    const D = S.draft;
    try {
      const n = await call("drop_mail_draft_file", { id: D.id, file: +f });
      Object.assign(D, { files: n.files });
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
    app.draw();
  },
  times() {
    const D = S.draft,
      l = freeTimes();
    if (!l.length) return app.say("No free hour in the next days", { icon: "cal" });
    D.text =
      (D.text ? D.text.trimEnd() + "\n\n" : "") +
      `I’m free on ${l.length > 1 ? l.slice(0, -1).join(", on ") + ", or on " + l.at(-1) : l[0]}.`;
    keepDraft();
  },
  async look() {
    const D = S.draft,
      box = mailbox(D.source_id);
    if (!D.to.length && !D.cc.length && !D.bcc.length)
      return app.say("Choose who it goes to first", { icon: "people" });
    if (!box.can_send) {
      if (box.provider === "gmail") return app.press("Sending:" + D.source_id);
      try {
        await call("let_mail_send", { sourceId: D.source_id, on: true });
        await app.accounts();
      } catch (e) {
        return app.say(why(e), { icon: "x" });
      }
    }
    try {
      await keepDraft(1);
      S.check = await call("look_at_mail_draft", { id: D.id });
      S.sending = 0;
      S.sheet = ["CheckSend", ""];
      app.put("sheet");
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
  },
  async send() {
    const D = S.draft;
    if (S.sending) return;
    S.sending = 1;
    app.draw();
    const to = named(S.check.to[0] ?? S.check.cc[0] ?? S.check.bcc[0]);
    try {
      const r = await call("send_mail_draft", { id: D.id, seal: S.check.seal });
      S.sending = 0;
      if (r === "sent" || r === "sent_without_copy") {
        forget(D);
        S.sheet = null;
        S.stack = S.stack.filter((x) => x[0] !== "Write");
        app.say(r === "sent" ? `Sent to ${to}` : `Sent to ${to}, but no copy is in Sent`, {
          icon: "send",
        });
        app.put(app.back());
      } else {
        await loadLists();
        S.draft = S.drafts.find((x) => x.id === D.id) ?? D;
        S.sheet = null;
        app.say(
          r === "unsure"
            ? "It may have gone out. Look in Sent first"
            : (S.draft.said ?? "It didn’t go out"),
          { icon: "x" },
        );
        app.draw();
      }
    } catch (e) {
      S.sending = 0;
      S.sheet = null;
      app.say(why(e), { icon: "x" });
      app.draw();
    }
  },
});
M.Sending = (L, S, a) => {
  const k = S.accounts.find((x) => ACC[x].mail?.source_id === a);
  return [
    "Sending from this account",
    d(
      "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 14px",
      p("", `PM may read the mail of ${esc(ACC[k].n)}, but not send from it yet.`) +
        btn(L, "!whole:" + k, "Allow it at Google", { h: 48 }),
    ),
  ];
};
