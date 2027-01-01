// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The menu, the settings, the accounts and their sign-in, the setup, search, and what is shared into PM.
import {
  mix,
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
  chip,
  scr,
  page,
  full,
  sw,
  seg,
  look,
  NAMES,
  SCHEMES,
} from "./look.js";
import { view } from "./view.js";
import {
  V,
  M,
  DO,
  TAB,
  CAN,
  NOWTABS,
  barOf,
  ROW,
  h1,
  h2,
  top,
  accTag,
  setRow,
  HID,
  field,
} from "./parts.js";
import { dayOf, hourOf, hm, long, stamp } from "./days.js";
import { call, phone, why } from "./engine.js";
/* global VERSION */
import { row, draftFor } from "./mail.js";
import { newNote, noteWords } from "./notes.js";
import { safe } from "./lock.js";
import { healthWords } from "./health.js";
import { keepLink, urlIn } from "./links.js";
import { linkWords } from "./link.js";
import { aiWords } from "./ai.js";
import { chatWords, personRow } from "./contacts.js";
import { focusWords } from "./focus.js";
import {
  S,
  ACC,
  ACCOUNT_COLOURS,
  app,
  noteName,
  trouble,
  copying,
  remember,
  watchThem,
  remindAll,
  reloadAll,
  putMail,
  calendarOf,
  editable,
  M1,
  keepNote,
  wantDays,
} from "./store.js";

/* ── the menu ── */
// The laptop first, then a tab only if it was taken out of the bar.
M.Menu = (L, S) => {
  const t = L.t;
  const lk = (i, n, to) =>
    act(
      L,
      to,
      `height: 68px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; font-size: 13px; font-weight: 600; background: ${t.surface}; border-radius: ${L.r14}`,
      ic(i, 24) + n,
    );
  const out = NOWTABS.filter((k) => !S.bar.includes(k)),
    row = (n, x) =>
      d(`display: grid; grid-template-columns: repeat(${n}, minmax(0, 1fr)); gap: 7px`, x);
  return [
    "PM",
    scr(
      "padding: 2px 14px 0; display: flex; flex-direction: column; gap: 8px",
      act(
        L,
        "Link",
        `flex: none; width: 100%; min-height: 60px; padding: 0 14px; display: flex; align-items: center; gap: 13px; border-radius: ${L.r14}; border: 1.5px solid ${t.border2}`,
        ic("laptop", 26) +
          d(
            "flex: 1; line-height: 1.3",
            d("font-weight: 600", linkWords()[0]) +
              d(`font-size: 13px; color: ${t.ink3}`, linkWords()[1]),
          ) +
          ic("right", 20, 2),
      ) +
        d(
          `flex: none; min-height: 60px; padding: 0 14px; display: flex; align-items: center; gap: 13px; border-radius: ${L.r14}; border: 1.5px solid ${t.border2}`,
          ic("battery", 26) +
            d(
              "flex: 1; line-height: 1.3",
              d("font-weight: 600", "Battery saver") +
                d(
                  `font-size: 13px; color: ${t.ink3}`,
                  "No movement or vibration, checks once a minute",
                ),
            ) +
            sw(L, S.on.saver, "Battery saver", "saver"),
        ) +
        (out.length
          ? row(Math.min(out.length, 4), out.map((k) => lk(TAB[k][1], k, TAB[k][2])).join(""))
          : "") +
        row(
          3,
          lk("lock", "Lock now", "!lock") +
            lk("doc", "Saved links", "Links") +
            lk("set", "Settings", "Settings"),
        ),
    ),
    { above: 1 },
  ];
};
/* ── settings ── */
const SIZES = ["Small", "Default", "Large", "XL"],
  MODES = ["Light", "Dark", "Phone", "Daytime"];
export const SWIPE = {
  file: ["File it", "folder"],
  archive: ["Archive", "archive"],
  bin: ["Delete", "trash"],
  reply: ["Reply", "reply"],
  unread: ["Read, unread", "unread"],
  none: ["Nothing", "minus"],
};
V.Settings = (L, S) =>
  full(
    L,
    top(L, "Settings") +
      scr(
        "padding: 0 16px 24px",
        setRow(
          L,
          "paint",
          "Look",
          `${NAMES[S.look]}${{ Daytime: ", dark in the evening", Phone: ", follows the phone" }[S.mode] ?? `, ${S.mode.toLowerCase()}`}`,
          "Look",
        ) +
          setRow(L, "textsize", "Text size", S.size, "Sizes") +
          setRow(L, "bar", "Bottom bar", S.bar.join(", "), "Bar") +
          setRow(L, "focus", "Focus", focusWords(), "FocusPick") +
          setRow(
            L,
            "mail",
            "Accounts",
            S.accounts.map((a) => esc(ACC[a].n)).join(", ") || "None yet",
            "Accounts",
          ) +
          setRow(L, "bell", "Notifications", "", "Notifs") +
          setRow(L, "phone", "Home screen", "Your events and quick buttons", "Home") +
          setRow(L, "lock", "Security", safe(), "Security") +
          setRow(
            L,
            "route",
            "Swipes in Mail",
            `Right: ${SWIPE[S.sw.r][0].toLowerCase()}. Left: ${SWIPE[S.sw.l][0].toLowerCase()}`,
            "Swipes",
          ) +
          setRow(L, "spark", "PM’s assistant", aiWords(), "Assistant") +
          setRow(L, "heart", "Health", healthWords(), "Health") +
          setRow(L, "chat", "Chat apps", chatWords(), "Chats") +
          setRow(L, "laptop", ...linkWords(), "Link") +
          setRow(L, "refresh", "Show the setup again", "", "!setupagain") +
          p(
            `padding-top: 14px; font-size: 13px; color: ${L.t.ink3}`,
            `PM for Android ${VERSION}. Speaking turns into words on this phone, nothing is sent.`,
          ),
      ),
  );
M.Sizes = (L, S) => [
  "Text size",
  d(
    "padding: 4px 16px 0; display: flex; flex-direction: column; gap: 14px",
    seg(
      L,
      SIZES.map((x) => [x, "!size:" + x, S.size === x]),
    ) +
      p(
        `font-size: 14px; color: ${L.t.ink3}`,
        "In the calendar, two fingers also squeeze and stretch the hours.",
      ),
  ),
];
const SAY = {
  Menu: "All the rest",
  Add: "New mail, event, task or note",
  Speak: "Speak a note right away",
  Focus: "What comes next",
  Projects: "How each one stands, its milestones and tasks",
  Contacts: "Call them, write to them",
  Health: "Sleep, steps and the body, day by day",
};
V.Bar = (L, S) => {
  const t = L.t,
    n = S.bar.length;
  const nm = (k, r) =>
    d(
      `min-height: 50px; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
      sp(`color: ${t.ink2}`, ic(TAB[k][1], 22)) +
        d(
          "flex: 1; min-width: 0; line-height: 1.3",
          d("font-size: 16px; font-weight: 600", k) +
            (SAY[k] ? d(`font-size: 13px; color: ${t.ink3}; ${ELL}`, SAY[k]) : ""),
        ) +
        r,
    );
  const w = "width: 42px",
    off = `${w}; opacity: 0.3; pointer-events: none`;
  return page(
    L,
    "",
    top(L, "Bottom bar", sp(`font-size: 14px; color: ${t.ink3}`, `${n} of 5`)) +
      scr(
        "padding: 0 16px 16px",
        S.bar
          .map((k, i) =>
            nm(
              k,
              ib(L, `!barmove:${k}:-1`, "up", `Move ${k} left`, { s: i ? w : off, z: 20 }) +
                ib(L, `!barmove:${k}:1`, "down", `Move ${k} right`, {
                  s: i < n - 1 ? w : off,
                  z: 20,
                }) +
                ib(L, "!baroff:" + k, "x", `Take ${k} out`, { s: w, z: 20 }),
            ),
          )
          .join("") +
          h2(L, "Can go in", "margin: 14px 0 0") +
          CAN.filter((k) => !S.bar.includes(k))
            .map((k) =>
              nm(k, ib(L, "!baron:" + k, "plus", `Put ${k} in`, { s: w, z: 22, c: t.accent_text })),
            )
            .join("") +
          p(
            `margin-top: 12px; font-size: 14px; color: ${t.ink3}`,
            "Three to five. You can also hold any button in the bar.",
          ),
      ),
    barOf(S),
  );
};
// what holding a button in the bar opens: everything it can hold, ticked or not. Drag to change the order.
M.BarPick = (L, S) => {
  const t = L.t,
    all = [...S.bar, ...CAN.filter((k) => !S.bar.includes(k))];
  return [
    "Bottom bar",
    scr(
      "padding: 0 20px",
      p(
        `font-size: 14px; color: ${t.ink3}; margin-bottom: 4px`,
        "Tick three to five. Drag them, here or in the bar, to change the order.",
      ) +
        all
          .map((k) => {
            const on = S.bar.includes(k);
            return d(
              `min-height: 50px; display: flex; align-items: center; background: ${t.bg}; border-bottom: 1px solid ${L.line}`,
              `<label style="flex: 1; min-width: 0; min-height: 50px; display: flex; align-items: center; gap: 13px; cursor: pointer"><input class="ck" type="checkbox" data-bar="${k}"${on ? " checked" : ""}><span style="color: ${t.ink2}">${ic(TAB[k][1], 22)}</span><span style="flex: 1; min-width: 0; font-weight: 600">${k}</span></label>` +
                (on
                  ? `<span data-grip aria-hidden="true" style="flex: none; width: 48px; height: 50px; display: flex; align-items: center; justify-content: center; color: ${t.ink3}; touch-action: none">${ic("grip", 22, 2)}</span>`
                  : ""),
              `data-key="${k}"${on ? ` data-row="${k}"` : ""}`,
            );
          })
          .join(""),
    ),
    { above: 1 },
  ];
};
M.Swipes = (L, S) => {
  const t = L.t;
  const one = (k, s, i) =>
    d(
      "display: flex; align-items: center; gap: 10px; margin-top: 8px",
      sp(`color: ${t.ink3}`, ic(i, 22, 2)) + h2(L, s),
    ) +
    d(
      "display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px",
      Object.entries(SWIPE)
        .map(([x, [n, ii]]) =>
          act(
            L,
            `!swipe:${k}:${x}`,
            `height: 62px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-size: 13px; font-weight: 600; ${S.sw[k] === x ? L.prim + `; border-radius: ${L.r14}` : `background: ${t.surface}; border-radius: ${L.r14}`}`,
            ic(ii, 22) + n,
            `${s}: ${n}`,
            `aria-pressed="${S.sw[k] === x}"`,
          ),
        )
        .join(""),
    );
  return [
    "Swipes in Mail",
    scr(
      "padding: 0 20px",
      one("r", "Swipe right", "right") +
        d("height: 10px") +
        one("l", "Swipe left", "left") +
        d("height: 16px") +
        btn(L, "!trymail", "Try it in Mail", { h: 48, s: "width: 100%" }),
    ),
  ];
};
const swatch = (L, S, k, h = 112) => {
  const t = L.t,
    K = look(k, L.mode, S.scheme[k] ?? SCHEMES[k][0][0]),
    c = K.t,
    b = K.b,
    sel = k === S.look;
  const r = K.rBtn.startsWith("18px") ? "8px" : K.rBtn;
  const bg = b === "sky" ? `linear-gradient(180deg, ${c.sky0}, ${c.sky1} 55%, ${c.sky2})` : c.bg;
  const thin = ["front", "plain", "margin"].includes(b);
  const line = (w, x) => sp(`display: block; height: 8px; width: ${w}%; ${x}`);
  const bar = line(
    100,
    `background: ${["sky", "strip", "poster"].includes(b) ? K.pp.bg : thin ? c.ink3 : c.surface}; height: ${thin ? 3 : 15}px; border-radius: ${r}`,
  );
  return act(
    L,
    "!dress:" + k,
    "display: flex; flex-direction: column; gap: 4px",
    d(
      `height: ${h}px; box-sizing: border-box; padding: ${h < 90 ? "8px 8px" : "12px 12px"} 0; overflow: hidden; position: relative; border-radius: ${h < 90 ? 12 : 16}px; background: ${bg}; ${b === "margin" ? `background-image: linear-gradient(to top, ${c.ruled} 1px, transparent 1px); background-size: 100% 15px; ` : ""}box-shadow: 0 0 0 ${sel ? `3px ${t.accent}` : `1px ${t.border2}`}; display: flex; flex-direction: column; gap: ${h < 90 ? 4 : 7}px`,
      d(
        `font-family: ${c.head}; font-size: ${h < 90 ? 15 : 19}px; line-height: 1.1; color: ${c.ink}; font-weight: ${["front", "plain"].includes(b) ? 500 : 700}`,
        "Mail",
      ) +
        line(100, `background: ${c.hot}; height: 15px; border-radius: ${r}`) +
        bar +
        bar +
        line(46, `background: ${K.primC[0]}; height: 16px; border-radius: ${r}`),
    ) +
      d(
        "display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 600; white-space: nowrap",
        NAMES[k] + (sel ? ic("check", 18, 2.5) : ""),
      ),
    NAMES[k],
    `aria-pressed="${sel}"`,
  );
};
V.Look = (L, S) => {
  const t = L.t,
    sc = S.scheme[S.look] ?? SCHEMES[S.look][0][0];
  return full(
    L,
    top(L, "Look") +
      scr(
        "padding: 6px 16px 24px",
        d(
          `display: grid; grid-template-columns: repeat(${view.wide ? 4 : 3}, minmax(0, 1fr)); gap: 10px`,
          Object.keys(NAMES)
            .map((k) => swatch(L, S, k))
            .join(""),
        ) +
          h2(L, "Colours", "margin: 14px 0 4px") +
          d(
            "display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px",
            SCHEMES[S.look]
              .map(([id, n, c]) =>
                act(
                  L,
                  "!scheme:" + id,
                  "display: flex; align-items: center; gap: 8px; min-height: 44px; font-size: 14px; font-weight: 600",
                  sp(
                    `flex: none; width: 28px; height: 28px; border-radius: 99px; background: linear-gradient(90deg, ${c[0]} 50%, ${c[1]} 50%); box-shadow: 0 0 0 ${id === sc ? 3 : 1}px ${id === sc ? t.accent : t.border2}; position: relative`,
                  ) + sp(ELL, n),
                  n,
                  `aria-pressed="${id === sc}"`,
                ),
              )
              .join(""),
          ) +
          h2(L, "Light or dark", "margin: 12px 0 6px") +
          seg(
            L,
            MODES.map((x) => [x, "!mode:" + x, S.mode === x]),
          ) +
          h2(L, "Text size", "margin: 14px 0 6px") +
          seg(
            L,
            SIZES.map((x) => [x, "!size:" + x, S.size === x]),
          ) +
          d(
            "margin-top: 8px; min-height: 48px; display: flex; align-items: center; gap: 14px",
            sp("flex: 1; font-weight: 600", "High contrast") +
              sw(L, S.on.high, "High contrast", "high"),
          ),
      ),
  );
};
// notifications: what PM may tell, and what Android allows
V.Notifs = (L, S) =>
  full(
    L,
    top(L, "Notifications") +
      scr(
        "padding: 0 16px 24px",
        (S.phone.notify === false || (S.phone.hushed && S.on["al-mail"])
          ? d(
              `margin: 4px 0 8px; padding: 12px 14px; ${L.fill}`,
              p(
                "font-weight: 600",
                S.phone.notify === false
                  ? "Android doesn’t let PM show notifications."
                  : "New mail is turned off in Android’s settings.",
              ) + d("margin-top: 10px; display: flex", btn(L, "!allownotify", "Allow", { h: 44 })),
            )
          : "") +
          setRow(
            L,
            "bell",
            "Remind me of events",
            "When the event says, or its calendar",
            null,
            sw(L, S.on["al-ev"], "Remind me of events", "al-ev"),
          ) +
          setRow(
            L,
            "flash",
            "Show new mail right away",
            "Keeps one small notification open",
            null,
            sw(L, S.on["al-mail"], "Show new mail right away", "al-mail"),
          ) +
          (S.on["al-mail"]
            ? S.accounts
                .filter((k) => ["gmail", "icloud"].includes(ACC[k].mail?.provider))
                .map((k) =>
                  d(
                    `min-height: 48px; padding-left: 35px; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
                    d(
                      "flex: 1; min-width: 0",
                      accTag(k) + d(`font-size: 13px; color: ${L.t.ink3}; ${ELL}`, watchSay(S, k)),
                    ) + sw(L, S.on["away-" + k] !== 0, esc(ACC[k].n), "away-" + esc(k)),
                  ),
                )
                .join("") +
              setRow(L, "bell", "Show me one now", "What a new mail looks like", "!example") +
              (S.phone.unlimited === false
                ? setRow(
                    L,
                    "sun",
                    "Let it run in the background",
                    "Else Android may stop it after a while",
                    "!unlimited",
                  )
                : "")
            : p(
                `margin-top: 10px; font-size: 14px; color: ${L.t.ink3}`,
                "Without it, PM looks for mail when you open it.",
              )) +
          setRow(
            L,
            "set",
            "Android’s own settings",
            "Sound, and what shows on the lock screen",
            "!androidset",
          ),
      ),
  );
const watchSay = (S, k) => {
  const x = S.phone.states?.[ACC[k].mail.address] ?? S.phone.states?.[k];
  const s = typeof x === "string" ? x : (x?.state ?? x?.says);
  return s ? esc(s) : "Connects when PM is open";
};

M.Quiet = (L) => [
  "Notifications are off",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
    p("", "Android doesn’t let PM show notifications, so nothing can appear yet.") +
      p("", "Once it was told no, Android doesn’t ask again. You can allow them in its settings.") +
      btn(L, "!androidset", "Open Android’s settings", { h: 50 }) +
      btn(L, "back", "Not now", { k: "quiet", h: 44 }),
  ),
];

/* ── accounts ── */
V.Accounts = (L, S) => {
  const c = L.fc,
    busy = copying();
  const ac = (k) => {
    const a = ACC[k],
      bad = trouble(k),
      left = S.left?.[k] ?? [];
    return d(
      `padding: 8px 14px 6px; ${L.fill}; ${L.b === "daybook" ? "border-radius: 18px" : ""}`,
      d(
        "display: flex; align-items: center; gap: 12px",
        dot(a.c, 16) +
          d(
            "flex: 1; min-width: 0",
            d(`font-size: 17px; font-weight: 700; ${ELL}`, esc(a.n)) +
              d(`font-size: 13px; color: ${c.ink3}; ${ELL}`, esc(a.address)),
          ) +
          ib(L, "AccountMore:" + k, "more", `More for ${esc(a.n)}`, { c: c.ink2 }),
      ) +
        d(
          `margin-top: 4px; padding: 6px 0 4px; border-top: 1px solid ${mix(c.bg, c.ink, 0.16)}; display: flex; flex-direction: column; gap: 4px; font-size: 14px`,
          [
            [
              a.mail,
              "mail",
              a.mail
                ? a.mail.can_file && a.mail.can_send
                  ? "Mail: read, file and send"
                  : a.mail.can_file
                    ? "Mail: read and file"
                    : a.mail.can_mark
                      ? "Mail: read only"
                      : "Mail: read only, and what you read here stays unread there"
                : "No mail",
            ],
            [
              a.cal,
              "cal",
              a.cal
                ? S.calendars.some((x) => x.a === k && editable(x))
                  ? "Calendar: read and change"
                  : "Calendar: read only"
                : "No calendar",
            ],
          ]
            .map(([on, i, s]) =>
              d(
                `display: flex; align-items: center; gap: 10px${on ? "" : "; opacity: 0.7"}`,
                ic(i, 18) + s,
              ),
            )
            .join(""),
        ) +
        (bad
          ? d(`padding: 4px 0; font-size: 14px; font-weight: 600; color: ${c.st_due}`, esc(bad))
          : "") +
        (bad === "Needs a new sign-in" || left.length
          ? d(
              "padding: 4px 0 6px; display: flex",
              btn(L, "!whole:" + k, bad ? "Sign in again" : "Allow everything", {
                k: "tint",
                h: 42,
                fs: 15,
              }),
            )
          : ""),
      `data-key="${esc(k)}"`,
    );
  };
  return full(
    L,
    top(L, "Accounts") +
      scr(
        "padding: 4px 12px 24px",
        d(
          "display: flex; flex-direction: column; gap: 9px",
          S.accounts.map(ac).join("") +
            btn(L, "AddAccount", "Add an account", { k: "sec", i: "plus", h: 48 }) +
            (busy
              ? p(
                  `padding: 2px 6px; font-size: 14px; color: ${L.t.ink3}`,
                  `Copying your mail to this phone, ${busy}. It goes on while PM is open.`,
                )
              : ""),
        ),
      ),
  );
};
M.AccountMore = (L, S, k) => {
  const a = ACC[k];
  return [
    esc(a.n),
    scr(
      "",
      field(L, "acname", "acname", "Its name here", {
        i: "tag",
        value: esc(S.acname),
        enter: "acsave:" + esc(k),
        s: "margin: 4px 20px 10px",
      }) +
        d(
          "padding: 0 20px 10px; display: flex; gap: 9px; flex-wrap: wrap",
          ACCOUNT_COLOURS.map((c) =>
            act(
              L,
              `!accolour:${k}:${c.slice(1)}`,
              `width: 38px; height: 38px; border-radius: 99px; background: ${c}; box-shadow: 0 0 0 ${a.c === c ? `3px ${L.t.bg}, 0 0 0 6px ${L.t.accent}` : `1px ${L.t.border2}`}`,
              "",
              "Colour",
            ),
          ).join(""),
        ) +
        (a.mail ? act(L, "!box:" + k, ROW, ic("mail", 23) + "Open this inbox") : "") +
        (S.left?.[k]?.length
          ? act(L, "!whole:" + k, ROW, ic("shield", 23) + "Allow everything")
          : "") +
        act(
          L,
          "AccountGone:" + k,
          `${ROW}; color: ${L.t.st_due}`,
          ic("trash", 23) + "Take it off this phone",
        ),
    ),
  ];
};
M.AccountGone = (L, S, k) => [
  `Take ${esc(ACC[k].n)} off?`,
  d(
    "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 18px",
    p(
      "",
      "PM forgets its mail, its calendars and the sign-in on this phone. Nothing changes in the account itself.",
    ) +
      d(
        "display: flex; gap: 10px",
        btn(L, "back", "Keep it", { k: "sec", h: 48, s: "flex: 1" }) +
          btn(L, "!acremove:" + k, "Take it off", {
            h: 48,
            s: `flex: 1; background: ${L.t.st_due}; color: ${inkOn(L.t.st_due, L.t.bg, "#ffffff")}`,
          }),
      ),
  ),
];
const way = (L, go, s, b) =>
  act(
    L,
    go,
    `${ROW}; min-height: 58px`,
    ic("mail", 23) +
      d(
        "flex: 1; line-height: 1.3",
        d("font-weight: 600", s) + d(`font-size: 13px; font-weight: 400; color: ${L.t.ink3}`, b),
      ) +
      ic("right", 20, 2),
  );
M.AddAccount = (L) => [
  "Add an account",
  way(L, "!google", "Google", "Mail, calendar and contacts") +
    way(L, "Apple", "iCloud", "Mail and calendar, with an app-specific password") +
    p(
      `padding: 10px 24px 0; font-size: 14px; color: ${L.t.ink3}`,
      "Outlook and other mail servers come in a later version.",
    ),
];
// Google: PM signs in with the person's own Google project, as on the laptop
V.Google = (L, S) => {
  const t = L.t,
    F = S.form;
  return full(
    L,
    top(L, "Your Google project") +
      scr(
        "padding: 4px 16px 24px; line-height: 1.45",
        p(
          "",
          "PM signs in to Google through your own Google project, the same one your laptop uses. You need this once.",
        ) +
          d(
            `margin: 12px 0; padding: 12px 14px; ${L.fill}; font-size: 15px`,
            p("font-weight: 600", "Where to find it") +
              `<ol style="margin: 6px 0 0; padding-left: 20px"><li>Open Google Cloud, then Clients.</li><li>Open the client of the kind “Desktop app”.</li><li>Copy the client ID. Google shows a secret only when it is made, so press “Add secret” there for a new one. The laptop keeps its own.</li></ol><p style="margin: 8px 0 0"><b>Do this on a computer.</b> On a phone Google’s page leaves “Add secret” out. Then send the two to yourself, or the file you downloaded from Google back then.</p>` +
              act(
                L,
                "!cloud",
                `margin-top: 4px; min-height: 44px; display: flex; align-items: center; gap: 8px; font-weight: 600; color: ${L.fc.accent_text}`,
                "Open Google Cloud" + ic("right", 17, 2.2),
              ),
          ) +
          `<label style="position: relative; display: flex; align-items: center; justify-content: center; gap: 9px; min-height: 48px; margin-bottom: 14px; ${L.fill}; font-weight: 600">${ic("doc", 20)}Choose the file<input type="file" data-project accept="application/json,.json" aria-label="Choose the file from Google" style="position: absolute; inset: 0; width: 100%; box-sizing: border-box; opacity: 0"></label>` +
          `<label style="display: block"><span style="font-size: 14px; font-weight: 600">Client ID, or everything in the file</span><textarea id="gid" data-in="form.id" rows="3" autocomplete="off" autocapitalize="off" spellcheck="false" style="display: block; width: 100%; box-sizing: border-box; margin-top: 5px; padding: 11px 13px; border: 1.5px solid ${t.ink4}; border-radius: ${L.r14}; background: ${L.fc.bg}; color: ${L.fc.ink}; font: inherit; font-size: 15px; resize: none">${esc(F.id)}</textarea></label>` +
          d("height: 12px") +
          `<label style="display: block"><span style="font-size: 14px; font-weight: 600">Client secret</span><input id="gse" data-in="form.secret" type="password" autocomplete="off" style="display: block; width: 100%; height: 50px; box-sizing: border-box; margin-top: 5px; padding: 0 13px; border: 1.5px solid ${t.ink4}; border-radius: ${L.r14}; background: ${L.fc.bg}; color: ${L.fc.ink}; font: inherit" value="${esc(F.secret)}"></label>` +
          d(
            "margin-top: 16px; display: flex",
            btn(L, "!project", "Go on to Google", { h: 50, s: "flex: 1" }),
          ) +
          p(
            `margin-top: 12px; font-size: 14px; color: ${t.ink3}`,
            "Both are kept in this phone’s secure store and go nowhere but Google.",
          ),
      ),
  );
};
/** What was pasted: the two words, or Google's whole file. */
export function project(F) {
  const all = F.id.trim();
  try {
    const j = JSON.parse(all),
      x = j.installed ?? j.web ?? j;
    if (x.client_id) return { id: x.client_id, secret: x.client_secret ?? F.secret.trim() };
  } catch {
    /* not the file */
  }
  const id = /[\w-]+\.apps\.googleusercontent\.com/.exec(all)?.[0],
    secret = /GOCSPX-[\w-]+/.exec(`${all} ${F.secret}`)?.[0] ?? F.secret.trim();
  return { id: id ?? "", secret };
}
M.Signing = (L, S) => [
  "Signing in",
  d(
    "padding: 4px 24px 0; display: flex; flex-direction: column; gap: 16px",
    p(
      "",
      S.signing?.says ??
        "Google’s own page is open. PM goes on by itself once you have allowed it.",
    ) +
      p(
        `font-size: 14px; color: ${L.t.ink3}`,
        "Tick every box there. A box left empty stays off in PM.",
      ) +
      d(
        "display: flex; gap: 10px",
        (S.signing?.url
          ? btn(L, "!signpage", "Open the page again", { k: "sec", h: 48, px: 10, s: "flex: 1.5" })
          : "") + btn(L, "!signstop", "Stop", { k: "sec", h: 48, s: "flex: 1" }),
      ),
  ),
];
M.Apple = (L, S) => [
  "iCloud",
  d(
    "padding: 4px 20px 0; display: flex; flex-direction: column; gap: 11px",
    p(
      "",
      "Apple wants an app-specific password for apps like PM. You make one at account.apple.com, under Sign-In and Security.",
    ) +
      act(
        L,
        "!applepage",
        `min-height: 40px; display: flex; align-items: center; gap: 6px; font-weight: 600; color: ${L.t.accent_text}`,
        "Open that page" + ic("right", 17, 2.2),
      ) +
      field(L, "apid", "form.apple", "Apple Account", {
        type: "email",
        caps: "off",
        hint: "name@icloud.com",
        value: esc(S.form.apple),
        key: "next",
      }) +
      field(L, "appw", "form.pass", "App-specific password", {
        type: "password",
        caps: "off",
        hint: "xxxx-xxxx-xxxx-xxxx",
        value: esc(S.form.pass),
        enter: "apple",
      }) +
      btn(L, "!apple", S.linking ? "Signing in" : "Sign in", { h: 50 }),
  ),
];
/** Which services an account was not asked for yet. */
export async function loadLeft() {
  try {
    const all = await call("accounts_not_everything");
    S.left = Object.fromEntries(
      all
        .filter((x) => x.company === "google")
        .map((x) => [x.email.toLowerCase(), x.left.filter((l) => l.service !== "files")])
        .filter((x) => x[1].length),
    );
  } catch (e) {
    console.warn(why(e));
  }
}
const SERVICES = { calendar: "calendar", contacts: "contacts", mail: "mail" };
async function google(email) {
  S.signing = { says: "" };
  S.sheet = ["Signing", ""];
  app.put("sheet");
  const mine = S.signing;
  try {
    const r = await call("link_google_everything", {
      services: Object.keys(SERVICES),
      email: email ?? null,
      clientId: null,
      clientSecret: null,
    });
    if (S.signing !== mine) return;
    S.signing = null;
    S.sheet = null;
    await afterLink();
    const not = r.services.filter(
      (x) => x.came === "not" || x.came === "reads" || x.came === "held",
    );
    app.say(
      not.length
        ? `${r.email} is in, but ${not[0].says ?? `its ${SERVICES[not[0].service]} isn’t allowed yet`}`
        : `${r.email} is signed in`,
      { icon: not.length ? "shield" : "check", time: not.length ? 9000 : 0 },
    );
    app.draw();
  } catch (e) {
    if (S.signing !== mine) return;
    S.signing = null;
    S.sheet = null;
    app.say(why(e), { icon: "x", time: 9000 });
    app.draw();
  }
}
async function afterLink() {
  await reloadAll();
  await loadLeft();
  call("sync_calendar", { sources: null }).catch((e) => console.warn(why(e)));
  call("sync_mail_if_due").catch(() => {});
  watchThem().catch(() => {});
}
/** The engine asks for Google's page to be opened, or says that it isn't needed any more. */
export const signOpen = (x) => {
  if (S.signing) Object.assign(S.signing, { id: x.id, url: x.url });
  phone("open", { url: x.url }).catch((e) => app.say(why(e), { icon: "x" }));
  app.draw();
};
Object.assign(DO, {
  google() {
    S.sheet = null;
    if (!S.google) return app.leave("Google");
    google();
  },
  whole(k) {
    S.sheet = null;
    if (ACC[k].mail?.provider === "icloud" || ACC[k].cal?.provider === "icloud") {
      S.form.apple = ACC[k].address;
      return app.go("Apple");
    }
    google(ACC[k].address);
  },
  cloud() {
    phone("open", { url: "https://console.cloud.google.com/auth/clients" }).catch((e) =>
      app.say(why(e), { icon: "x" }),
    );
  },
  applepage() {
    phone("open", { url: "https://account.apple.com/account/manage" }).catch((e) =>
      app.say(why(e), { icon: "x" }),
    );
  },
  /** The file was chosen: the fields show what is in it. */
  async projectfile(text) {
    const { id, secret } = project({ id: text, secret: "" });
    if (!id || !secret) return app.say("That isn’t the file of a Google client", { icon: "x" });
    Object.assign(S.form, { id, secret });
    app.draw();
  },
  async project() {
    const { id, secret } = project(S.form);
    if (!id)
      return app.say("That is no Google client ID. It ends with apps.googleusercontent.com", {
        icon: "x",
      });
    if (!secret) return app.say("The secret is missing", { icon: "x" });
    try {
      await call("set_google_client", { clientId: id, clientSecret: secret });
      S.google = 1;
      S.form.id = S.form.secret = "";
      app.back();
      google();
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
  },
  signpage() {
    phone("open", { url: S.signing.url }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  signstop() {
    const s = S.signing;
    S.signing = null;
    S.sheet = null;
    if (s?.id !== undefined) call("cancel_sign_in", { id: s.id }).catch(() => {});
  },
  async apple() {
    const F = S.form;
    if (S.linking) return;
    if (!/@/.test(F.apple) || !F.pass.trim())
      return app.say("Fill in both first", { icon: "text" });
    S.linking = 1;
    app.draw();
    try {
      await call("link_icloud_account", {
        appleId: F.apple.trim(),
        appSecret: F.pass.trim(),
        mode: "live",
        calendar: true,
        mail: { address: null },
      });
      F.pass = "";
      S.sheet = null;
      await afterLink();
      app.say("iCloud is signed in");
    } catch (e) {
      app.say(why(e), { icon: "x", time: 9000 });
    }
    S.linking = 0;
    app.draw();
  },
  acsave(k) {
    S.names[k] = { ...S.names[k], n: S.acname.trim() };
    S.sheet = null;
    remember();
    app.accounts();
  },
  accolour(k, c) {
    S.names[k] = { ...S.names[k], c: "#" + c };
    remember();
    app.accounts();
  },
  async acremove(k) {
    const a = ACC[k],
      n = a.n;
    S.sheet = null;
    app.say(`Taking ${n} off`, { icon: "trash" });
    try {
      if ((a.mail ?? a.cal)?.provider === "icloud")
        await call("unlink_icloud_account", { appleId: a.mail?.owner ?? a.address });
      else {
        if (a.mail) await call("unlink_google_mail", { email: a.address });
        if (a.cal) await call("disconnect_google_calendar_account", { email: a.address });
        await call("stop_contacts_syncing", { email: a.address }).catch(() => {});
      }
      if (S.box === k) S.box = "all";
      await reloadAll();
      watchThem().catch(() => {});
      app.say(`${n} is off this phone`);
    } catch (e) {
      app.say(why(e), { icon: "x" });
    }
    app.draw();
  },
  async allownotify() {
    await phone("notify").catch(() => {});
    await app.status();
    if (S.phone.notify === false || S.phone.hushed) phone("settings").catch(() => {});
  },
  async example() {
    if ((await phone("notify").catch(() => null))?.notify === false) {
      S.sheet = ["Quiet", ""];
      return "sheet";
    }
    if (S.phone.hushed) return DO.allownotify();
    await phone("example");
    app.say("It is at the top of the phone now", { icon: "bell" });
  },
  async unlimited() {
    await phone("unlimited").catch((e) => app.say(why(e), { icon: "x" }));
    app.status();
  },
  androidset() {
    S.sheet = null;
    phone("settings").catch(() => {});
  },
  barmove(k, n) {
    const b = [...S.bar],
      i = b.indexOf(k),
      j = i + +n;
    if (j < 0 || j >= b.length) return;
    [b[i], b[j]] = [b[j], b[i]];
    S.bar = b;
    remember();
  },
  baroff(k) {
    if (S.bar.length < 4)
      return app.say("Three is the fewest. Put another one in first", { icon: "bar" });
    S.bar = S.bar.filter((x) => x !== k);
    remember();
  },
  baron(k) {
    if (S.bar.length > 4) return app.say("Five is the most. Take one out first", { icon: "bar" });
    S.bar = [...S.bar, k];
    remember();
  },
  bartick: (k) => (S.bar.includes(k) ? DO.baroff(k) : DO.baron(k)),
  swipe(k, x) {
    S.sw[k] = x;
    remember();
  },
  trymail() {
    S.sheet = null;
    S.box = "all";
    return app.leave("Main");
  },
  dress(k) {
    S.look = k;
    remember();
  },
  scheme(id) {
    S.scheme[S.look] = id;
    remember();
  },
  mode(m) {
    S.mode = m;
    remember();
  },
  size(z) {
    S.size = z;
    remember();
  },
  setupagain() {
    S.setup = 1;
    S.stack = [];
    return app.leave("Hello");
  },
  step(x) {
    return app.leave(x);
  },
  async setupdone() {
    // What was switched on needs Android's leave. Whoever only looks around isn't asked.
    if (S.scr === "Allow" && (S.on["al-ev"] || S.on["al-mail"])) {
      await phone("notify").catch(() => {});
      await app.status();
      if (S.on["al-mail"] && S.phone.notify && S.phone.unlimited === false)
        await phone("unlimited").catch(() => {});
    }
    S.setup = 0;
    S.ready = 1;
    S.stack = [];
    remember();
    remindAll();
    watchThem().catch(() => {});
    return app.leave("Focus");
  },
});

/* ── the setup ── */
const STEPS = ["Fit", "Signin", "Allow"];
const steps = (L, S, k) => {
  const i = STEPS.indexOf(k);
  return `<div role="img" aria-label="Step ${i + 1} of 3" style="flex: none; display: flex; gap: 5px; padding: 8px 16px 0">${STEPS.map((_, j) => sp(`flex: 1; height: 5px; border-radius: ${L.r14 === "0" ? 0 : 9}px; background: ${j <= i ? L.primC[0] : L.t.border2}`)).join("")}</div>`;
};
const ask = (L, S, k, h, sub) =>
  steps(L, S, k) +
  d(
    "flex: none; padding: 14px 16px 6px",
    `<h1 style="margin: 0; ${L.h1}; font-size: ${L.b === "front" ? 34 : 28}px">${h}</h1>` +
      (sub ? p(`margin-top: 6px; font-size: 16px; color: ${L.t.ink2}`, sub) : ""),
  );
const low = (x) =>
  scr(
    "padding: 0 16px; display: flex; flex-direction: column",
    d("margin-top: auto; padding: 8px 0 10px", x),
  );
const foot = (L, x) => d("flex: none; padding: 8px 16px 14px; display: flex; gap: 8px", x);
V.Hello = (L, S) => {
  const t = L.t;
  return full(
    L,
    d(
      `flex: 1; min-height: 0; margin: 8px 12px 0; border-radius: ${{ daybook: "28px", sky: "32px", margin: L.rCard }[L.b] ?? L.r14}; background: ${t.hot}; color: ${t.hot_ink}; display: flex; flex-direction: column; justify-content: space-between; padding: 20px`,
      d(
        "flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center",
        view.short
          ? ""
          : d(
              "display: flex; align-items: flex-end; gap: 14px",
              ic("mail", view.w < 380 ? 72 : 96, 1.2) +
                ic("phone", view.w < 380 ? 150 : 200, 0.9) +
                ic("cal", view.w < 380 ? 72 : 96, 1.2),
            ),
      ) +
        `<h1 style="margin: 0; font-family: ${t.head}; font-size: ${view.short ? 32 : 42}px; line-height: 1.05; font-weight: ${L.b === "front" || L.b === "plain" ? 500 : 700}; letter-spacing: -0.02em">PM, now in your pocket</h1>`,
    ) +
      d(
        "flex: none; padding: 14px 16px 14px; display: flex; flex-direction: column; gap: 8px",
        btn(L, "!step:Fit", "Set it up", { i: "right", h: 54, fs: 17 }) +
          btn(L, "!setupdone", "Look around first", { k: "quiet", h: 44 }),
      ),
  );
};
// a small picture of what PM shows, with made-up mail and events. It can't be pressed.
const FAKE = ["#b87420", "#8a63d2", "#2f9468"];
const pretendMail = [
  [
    "Tom Reyes",
    "Contract for the harbour room",
    "The signed copy is attached, and the big table can stay",
    "11:42",
    0,
    1,
    "Contracts",
  ],
  [
    "Priya Nair",
    "Second round of drawings",
    "Here are the three views you asked for",
    "10:15",
    1,
    1,
    "Clients",
  ],
  [
    "The Sail Shop",
    "Your order is on its way",
    "It should arrive on Thursday",
    "09:30",
    0,
    0,
    "Orders",
  ],
  ["Ann Reed", "Porto in March?", "I looked at trains, and there is one", "Mon", 2, 0, ""],
  ["Library", "Two books are due", "You can renew them once more", "Mon", 0, 0, "House"],
  [
    "Mira Holm",
    "Photos from the boat",
    "They came out better than I thought",
    "Sun",
    2,
    0,
    "Family",
  ],
  ["Ben Okafor", "Paint for the hull", "Two tins are enough, I think", "Sun", 1, 0, "Boat"],
  ["City Baths", "New opening hours", "From Monday we open at seven", "Sat", 0, 0, ""],
  ["Ann Reed", "The recipe", "It needs more lemon than you would think", "Sat", 2, 0, "Family"],
  ["Tom Reyes", "Keys", "They are at the desk under your name", "Fri", 1, 0, "Contracts"],
];
const pretendDays = [
  [
    [9, 10, 0, "Standup"],
    [10.5, 12, 1, "Drawings with Priya"],
    [13, 14, 0, "Lunch"],
    [15, 16.5, 2, "Boat yard"],
  ],
  [
    [8.5, 9.5, 2, "Swim"],
    [11, 12, 1, "Call with Tom"],
    [14, 17, 0, "Workshop"],
  ],
  [
    [9, 10, 0, "Standup"],
    [12, 13.5, 2, "Ann"],
    [16, 17, 1, "Review"],
  ],
];
const example = (L, S, x) => {
  const t = L.t;
  if (x === "mail")
    return page(
      L,
      "Mail",
      d("flex: none; padding: 6px 16px 8px", h1(L, "All inboxes")) +
        pretendMail
          .map(([n, s, b, at, a, u, to], i) =>
            row(
              L,
              {
                id: i,
                k: "",
                acc: { c: FAKE[a], n: "" },
                ini: n
                  .split(" ")
                  .map((w) => w[0])
                  .join("")
                  .slice(0, 2),
                c: ["#8aa0b8", "#d59a8c", "#a9a6cc", "#8fb7b3", "#a9b98a", "#c3a6c9"][i % 6],
                n,
                s,
                x: b,
                t: at,
                u,
                many: 1,
                files: i ? 0 : 1,
                to: to ? { id: 0, name: to } : null,
              },
              { first: !i },
            ),
          )
          .join(""),
      barOf(S),
    );
  const h = 46;
  return page(
    L,
    "Calendar",
    d("flex: none; padding: 6px 16px 6px", h1(L, "Today")) +
      d(
        "flex: 1; position: relative; display: flex; padding-left: 42px",
        [8, 9, 10, 11, 12, 13, 14, 15, 16, 17]
          .map((k) =>
            sp(
              `position: absolute; left: 0; width: 36px; text-align: right; top: ${(k - 7.5) * h - 8}px; font-size: 12px; color: ${t.ink3}`,
              hm(k),
            ),
          )
          .join("") +
          pretendDays
            .map((es) =>
              d(
                `position: relative; flex: 1; border-left: 1px solid ${L.line}`,
                es
                  .map(([a, z, i, n]) =>
                    d(
                      `position: absolute; left: 1px; right: 2px; top: ${(a - 7.5) * h}px; height: ${(z - a) * h - 2}px; box-sizing: border-box; overflow: hidden; padding: 3px 6px; font-size: 13px; font-weight: 600; border-radius: ${L.r14 === "0" ? 0 : 7}px; background: ${mix(L.b === "sky" ? L.pp.bg : t.bg, FAKE[i], L.mode === "dark" ? 0.32 : 0.18)}; border-left: 4px solid ${FAKE[i]}; color: ${L.b === "sky" ? L.pp.ink : t.ink}`,
                      n,
                    ),
                  )
                  .join(""),
              ),
            )
            .join(""),
      ),
    barOf(S),
  );
};
const mini = (L, S, x, k) => {
  const w = Math.round(view.w * k),
    h = Math.round(view.h * k);
  return d(
    `flex: none; width: ${w}px; height: ${h}px; overflow: hidden; border-radius: ${Math.round(34 * k) + 6}px; box-shadow: 0 0 0 3px #15181f, 0 0 0 4px ${L.t.border2}, 0 14px 26px -10px rgba(16,18,30,0.5)`,
    d(
      `width: ${view.w}px; height: ${view.h}px; transform: scale(${k}); transform-origin: 0 0`,
      example(L, S, x).replace(/ (data-(go|mail|hold|k)(="[^"]*")?|id="[^"]*")/g, ""),
    ),
  );
};
const show = (L, S, rest) => {
  const n = 2,
    k = Math.min((view.w - 32 - 12) / n / view.w, (view.h - rest - 34) / view.h, 0.42);
  return k < 0.13
    ? ""
    : `<div aria-hidden="true" inert style="flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; gap: 12px">${mini(L, S, "mail", k)}${mini(L, S, "cal", k)}</div>`;
};
const under = (x) => d("flex: none; padding: 0 16px 10px", x);
V.Signin = (L, S) => {
  const t = L.t,
    n = S.accounts.length,
    pre = show(L, S, 360 + n * 62);
  const r = (k) =>
    d(
      `min-height: 60px; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
      dot(ACC[k].c, 14) +
        d(
          "flex: 1; min-width: 0",
          d("font-size: 16px; font-weight: 600", esc(ACC[k].n)) +
            d(`font-size: 13px; color: ${t.ink3}; ${ELL}`, esc(ACC[k].address)),
        ) +
        sp(
          `flex: none; display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; color: ${t.st_quick}`,
          ic("check", 19, 2.4) + "Signed in",
        ),
    );
  const add = (go, s, b) =>
    d(
      `min-height: 62px; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
      sp(`color: ${t.ink2}`, ic("mail", 22)) +
        d(
          "flex: 1; min-width: 0; line-height: 1.3",
          d("font-size: 16px; font-weight: 600", s) + d(`font-size: 13px; color: ${t.ink3}`, b),
        ) +
        btn(L, go, "Add", { k: "tint", h: 44, px: 16, fs: 15 }),
    );
  return full(
    L,
    ask(
      L,
      S,
      "Signin",
      "Add your accounts",
      "As many as you like. Mail and calendar come with each.",
    ) +
      pre +
      (pre ? under : low)(
        S.accounts.map(r).join("") +
          add("!google", n ? "Another Google account" : "Google", "Mail, calendar and contacts") +
          add("Apple", "iCloud", "With an app-specific password"),
      ) +
      foot(
        L,
        btn(L, "!step:Allow", n ? "Continue" : "Later", { k: n ? "" : "sec", h: 50, s: "flex: 1" }),
      ),
  );
};
V.Allow = (L, S) => {
  const o = S.on,
    pre = show(L, S, 470);
  return full(
    L,
    ask(L, S, "Allow", "What may PM do?") +
      pre +
      (pre ? under : low)(
        [
          ["bell", "Remind you of events", "At the time set on each event", "al-ev"],
          ["flash", "Show new mail right away", "Keeps one small notification open", "al-mail"],
        ]
          .map(([i, a, b, k]) => setRow(L, i, a, b, null, sw(L, o[k], a, k), 66))
          .join("") + setRow(L, "lock", "Security", safe(), "Security", "", 66),
      ) +
      foot(L, btn(L, "!setupdone", "Open PM", { i: "check", h: 52, s: "flex: 1" })),
  );
};
V.Fit = (L, S) => {
  // What was chosen shows at once, where the screen has room for it.
  const pre = view.wide ? "" : show(L, S, 610);
  return full(
    L,
    ask(L, S, "Fit", "Make it yours") +
      (pre ? under : (x) => scr("padding: 0 16px 10px", x))(
        h2(L, "Text size", "margin: 4px 0 6px") +
          seg(
            L,
            SIZES.map((x) => [x, "!size:" + x, S.size === x]),
          ) +
          h2(L, "Look", "margin: 14px 0 6px") +
          d(
            `display: grid; grid-template-columns: repeat(${view.wide ? 7 : 4}, minmax(0, 1fr)); gap: 10px`,
            Object.keys(NAMES)
              .map((k) => swatch(L, S, k, 64))
              .join(""),
          ) +
          h2(L, "Light or dark", "margin: 12px 0 6px") +
          seg(
            L,
            MODES.map((x) => [x, "!mode:" + x, S.mode === x]),
          ) +
          act(
            L,
            "Bar",
            `width: 100%; margin-top: 14px; min-height: 54px; display: flex; align-items: center; gap: 13px; border-top: 1px solid ${L.line}; border-bottom: 1px solid ${L.line}`,
            ic("bar", 22) +
              d(
                "flex: 1; min-width: 0",
                d("font-weight: 600; font-size: 16px", "Bottom bar") +
                  d(`font-size: 13px; color: ${L.t.ink3}; ${ELL}`, S.bar.join(", ")),
              ) +
              ic("right", 19, 2),
          ),
      ) +
      pre +
      foot(L, btn(L, "!step:Signin", "Continue", { h: 50, s: "flex: 1" })),
  );
};

/* ── search ── */
let asked = 0,
  waits;
/** Look for the words, a moment after the last letter. */
export function searchSoon() {
  clearTimeout(waits);
  const q = S.q.trim();
  if (!q) {
    S.found = { q: "", mail: [], events: [], people: [] };
    return;
  }
  waits = setTimeout(async () => {
    const n = ++asked;
    const [m, e, who] = await Promise.allSettled([
      call("list_mail", {
        wanted: {
          scope: { kind: "everything" },
          words: q,
          stacked: true,
          unread_only: false,
          after: null,
        },
      }),
      call("search_calendar_events", {
        query: q,
        hidden: Object.keys(S.hidden).filter((k) => S.hidden[k]),
        limit: 30,
      }),
      call("search_people", { query: q, limit: 30 }),
    ]);
    if (n !== asked) return;
    S.found = {
      q,
      mail: m.value?.rows.slice(0, 40).map((r) => putMail(r).id) ?? [],
      events: e.value ?? [],
      people: who.value ?? [],
      wrong: m.reason ? why(m.reason) : "",
    };
    app.draw();
  }, 220);
}
V.Search = (L, S) => {
  const t = L.t,
    q = S.q.trim().toLowerCase(),
    F = S.found;
  const mk = (s) => {
    s = String(s ?? "");
    const i = q ? s.toLowerCase().indexOf(q) : -1;
    return i < 0
      ? esc(s)
      : esc(s.slice(0, i)) +
          `<span style="background: ${t.hot}; color: ${t.hot_ink}; border-radius: ${L.r14 === "0" ? 0 : 4}px; padding: 0 3px">${esc(s.slice(i, i + q.length))}</span>` +
          esc(s.slice(i + q.length));
  };
  const ml = q ? F.mail.map(M1).filter(Boolean) : [],
    ev = q ? F.events : [],
    pe = q ? F.people : [],
    nt = q ? S.notes.filter((n) => noteWords(n).toLowerCase().includes(q)) : [];
  const r = (lead, a, b, m, to) =>
    act(
      L,
      to,
      `width: 100%; min-height: 54px; padding: 6px 0; display: flex; align-items: center; gap: 12px; border-bottom: 1px solid ${L.line}`,
      lead +
        d(
          "flex: 1; min-width: 0",
          d(`font-weight: 600; ${ELL}`, mk(a)) +
            d(`font-size: 14px; color: ${t.ink3}; ${ELL}`, mk(b)),
        ) +
        sp(`flex: none; font-size: 13px; color: ${t.ink3}`, m),
    );
  const sq = (i, c) =>
    sp(
      `flex: none; width: 38px; height: 38px; display: flex; align-items: center; justify-content: center; border-radius: ${L.r14}; background: ${mix(t.bg, c, 0.24)}; color: ${t.ink}`,
      ic(i, 22),
    );
  const can = (k) => S.qf === "All" || S.qf === k;
  const sec = (k, rows) =>
    can(k) && rows.length
      ? h2(L, k, "margin: 10px 0 0") + (S.qf === "All" ? rows.slice(0, 8) : rows).join("")
      : "";
  const ce = (e) => {
    const at = new Date(e.all_day ? e.start + "T00:00" : e.start),
      n = dayOf(at);
    return r(
      sq("cal", calendarOf(e.calendar_id)?.color ?? t.accent),
      e.summary || "(No title)",
      `${long(n)}${e.all_day ? "" : ", " + hm(hourOf(at))}${e.location ? ", " + e.location : ""}`,
      "",
      `!found:${e.id}:${n}`,
    );
  };
  const body =
    sec(
      "Contacts",
      pe.map((x) => personRow(L, x)),
    ) +
    sec("Calendar", ev.map(ce)) +
    sec(
      "Mail",
      ml.map((m) => r(av(L, esc(m.ini), m.c, 38), m.n, m.s, m.t, "Read:" + m.id)),
    ) +
    sec(
      "Pinboard",
      nt.map((n) =>
        r(
          sq("note", t.hot),
          noteName(n),
          n.h ? n.txt || (n.items ?? []).map((x) => x[0]).join(", ") : "Note",
          stamp(n.at),
          "Note:" + n.id,
        ),
      ),
    );
  const c = (k, n, i) => chip(L, k, S.qf === k, { n, i, to: "!qf:" + k });
  return full(
    L,
    d(
      "flex: none; display: flex; align-items: center; gap: 4px; padding: 0 12px 0 4px",
      ib(L, "back", "left", "Back", { z: 24 }) +
        `<label style="flex: 1; min-width: 0; height: 44px; padding: 0 13px; display: flex; align-items: center; gap: 9px; border: 2px solid ${t.accent}; border-radius: ${L.r14}; background: ${L.fc.bg}; color: ${L.fc.ink}">${ic("search", 20)}<span style="${HID}">Search mail, calendar, notes and contacts</span><input id="q" data-in="q" type="search" autocomplete="off" autocapitalize="off" enterkeyhint="search" placeholder="Mail, calendar, notes, contacts" value="${esc(S.q)}" style="flex: 1; min-width: 0; appearance: none; border: 0; background: none; outline: none; font: inherit; font-size: 17px; color: ${L.fc.ink}"></label>`,
    ) +
      d(
        "flex: none; display: flex; gap: 8px; padding: 8px 14px 0; overflow-x: auto; scrollbar-width: none",
        c("All", ev.length + ml.length + nt.length + pe.length) +
          c("Mail", ml.length, "mail") +
          c("Calendar", ev.length, "cal") +
          c("Pinboard", nt.length, "board") +
          c("Contacts", pe.length, "people"),
        'class="scr"',
      ) +
      scr(
        "padding: 0 16px 24px",
        (F.wrong ? p(`padding-top: 12px; color: ${t.st_due}`, esc(F.wrong)) : "") +
          (body ||
            p(
              `padding-top: 40px; text-align: center; color: ${t.ink3}`,
              !q
                ? "Type a name, a place or a word."
                : F.q.toLowerCase() === q
                  ? "Nothing found."
                  : "Looking",
            )),
      ),
  );
};
DO.qf = (k) => {
  S.qf = k;
};
DO.found = async (id, n) => {
  S.day = +n;
  await wantDays(+n, +n);
  app.put(app.leave("Event", id));
};

/* ── what another app shares into PM ── */
M.Share = (L, S) => {
  const t = L.t,
    x = S.shared ?? { text: "" };
  const url = urlIn(x.text),
    title = x.title || x.text.replace(url, "").trim().split("\n")[0] || url;
  const lists = S.notes.filter((n) => n.k === "list").slice(0, 1);
  return [
    "Save to PM",
    d(
      "padding: 6px 20px 0",
      d(
        `padding: 13px 16px; border-radius: ${L.r14}; background: ${t.surface}; overflow-wrap: anywhere`,
        d(
          "font-weight: 600; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden",
          esc(title),
        ) +
          (url
            ? d(
                `font-size: 14px; color: ${t.ink3}; ${ELL}`,
                esc(url.replace(/^https?:\/\/(www\.)?/, "")),
              )
            : ""),
      ) +
        field(L, "share", "share", "Add a word", {
          value: esc(S.share ?? ""),
          s: "margin-top: 12px",
        }) +
        (url
          ? btn(L, "!shareto:link", "Save the link", {
              i: "doc",
              h: 52,
              s: "margin-top: 14px; width: 100%",
            }) +
            p(
              `margin-top: 6px; font-size: 14px; color: ${t.ink3}`,
              "It becomes a document on your computer, where PM helps you file it.",
            )
          : "") +
        d(
          "margin-top: 16px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px",
          [
            ["note", "New note", !url],
            ["check", "New task"],
            ...lists.map((n) => ["list", esc(noteName(n))]),
            ["mail", "New mail"],
            ["cal", "New event"],
          ]
            .map(([i, s, k]) =>
              act(
                L,
                "!shareto:" + i,
                `min-width: 0; height: 82px; padding: 0 6px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; font-size: 15px; font-weight: 600; ${k ? L.prim : `background: ${t.surface}`}; border-radius: ${L.r14}`,
                ic(i, 26) + sp(`max-width: 100%; ${ELL}`, s),
              ),
            )
            .join(""),
        ),
    ),
  ];
};
DO.shareto = (k) => {
  const x = S.shared,
    w = (S.share ?? "").trim(),
    all = [w, x.title && !x.text.includes(x.title) ? x.title : "", x.text]
      .filter(Boolean)
      .join("\n");
  S.sheet = null;
  S.share = "";
  S.shared = null;
  const line = w || x.title || x.text.split("\n")[0];
  if (k === "link")
    return void keepLink(urlIn(x.text), x.title, w).catch((e) => app.say(why(e), { icon: "x" }));
  if (k === "mail") return void draftFor("new", { with: { subject: x.title || w, text: all } });
  if (k === "cal") return app.newEvent({ txt: line, note: all });
  if (k === "check") {
    S.task = { t: line, day: "Today", why: all };
    return app.go("Task");
  }
  if (k === "list") {
    const n = S.notes.find((n) => n.k === "list");
    n.items.unshift([all.replace(/\n/g, " "), 0]);
    keepNote(n, true);
    return app.leave("Note", n.id);
  }
  return newNote({
    ...(x.title ? { h: x.title } : {}),
    txt: [w, x.text].filter(Boolean).join("\n"),
    c: "amber",
  });
};
