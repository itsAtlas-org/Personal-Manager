// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contacts: the people of the signed-in accounts. The engine fetches them from Google and iCloud itself and
// keeps them in step (src-tauri/src/contacts_sync), as on the laptop; what is changed here goes back there when
// the account allows it. This page lists them, calls and writes to them, and changes the plain things.
import { ELL, act, av, btn, d, esc, full, ib, ic, p, scr, sp } from "./look.js";
import {
  DO,
  END,
  FADE,
  HID,
  M,
  V,
  field,
  h1,
  h2,
  head,
  setRow,
  tabbed,
  tools,
  top,
} from "./parts.js";
import { MONTHS, TODAY, dayFrom, fromIso, short, year } from "./days.js";
import { S, app, faceOf, initials, remember } from "./store.js";
import { call, on, phone, why } from "./engine.js";
import { draftFor } from "./mail.js";

// --- reading ---------------------------------------------------------------------------------------------

/** Everybody, by first name. */
async function load() {
  const [people, states] = await Promise.all([
    call("list_people", { filter: "All", query: null, sort: "First" }),
    call("contacts_sync_status"),
  ]);
  S.people = people;
  S.peopled = states;
  if (S.scr === "Person") await open(S.arg);
  if (["Contacts", "Person"].includes(S.scr)) app.draw();
}
const soonLoad = () => load().catch((e) => app.say(why(e), { icon: "x" }));
async function open(id) {
  S.person = await call("get_person", { id: +id });
  readChats();
}
export function openContacts() {
  soonLoad();
  call("sync_contacts_if_due").catch((e) => console.warn(why(e)));
}
export function openPerson(id) {
  if (S.person?.id !== +id) S.person = null;
  open(id).then(app.draw, (e) => app.say(why(e), { icon: "x" }));
}
/** Pulled down: ask the accounts now, and not only if it is time. */
export async function freshContacts() {
  S.peopled = await call("sync_contacts_now", { email: null });
  await load();
}
let waits;
export const startContacts = () =>
  on("people://changed", () => {
    clearTimeout(waits);
    // A first copy says so for every handful of people.
    waits = setTimeout(() => S.people && soonLoad(), 400);
  });

const plain = (s) =>
  `${s ?? ""}`
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
let asked = 0;
/** The engine finds them as on the laptop: by name, nickname, company, address or number, without accents. */
export async function findPeople(words) {
  const q = words.trim(),
    n = ++asked;
  if (!q) return void (S.pfound = null);
  const found = await call("search_people", { query: q, limit: 100 });
  if (n !== asked) return;
  S.pfound = found;
  app.draw();
}

// --- the list ----------------------------------------------------------------------------------------------

export const personRow = (L, x) =>
  act(
    L,
    `Person:${x.id}`,
    "width: 100%; min-height: 56px; display: flex; align-items: center; gap: 13px",
    av(L, esc(initials(x.display_name)), faceOf(x.uid), 40) +
      d(
        "flex: 1; min-width: 0; line-height: 1.3",
        d(
          `font-weight: 600; font-size: 16px; ${ELL}`,
          esc(x.display_name) + (x.is_me ? " (you)" : ""),
        ) + (under(x) ? d(`font-size: 14px; color: ${L.t.ink3}; ${ELL}`, esc(under(x))) : ""),
      ) +
      (x.starred ? sp(`color: ${L.t.accent_text}`, ic("starred", 18, 2)) : ""),
    "",
    `data-key="p${x.id}"`,
  );
/** The company, or the first address or number. Never the name once more. */
const under = (x) => (x.company && x.company !== x.display_name ? x.company : (x.primary ?? ""));
const letter = (x) => {
  const c = plain(x.display_name).trim()[0]?.toUpperCase() ?? "";
  return /\p{L}/u.test(c) ? c : "#";
};

/** What the accounts' contacts are doing, when that is worth a word. */
function trouble(L) {
  const states = S.peopled ?? [];
  const say = (s, to = "") =>
    d(
      `margin: 4px 0 10px; padding: 11px 14px; font-size: 14px; ${L.fill}`,
      to ? act(L, to, "width: 100%; min-height: 24px", s) : s,
    );
  const out = states.find((x) => x.signed_out);
  if (out)
    return say(`PM was signed out of ${esc(out.account)}’s contacts. Sign in again.`, "Accounts");
  const wrong = states.find((x) => x.error && !x.offline);
  if (wrong) return say(`${esc(wrong.account)}: ${esc(wrong.error)}`);
  return "";
}

V.Contacts = (L, S) => {
  const t = L.t;
  const all = S.people;
  const q = S.pq.trim();
  const found = all && (q ? (S.pfound ?? []) : all);
  const pad = L.b === "margin" ? 14 : 16;
  const none = () =>
    S.accounts.length
      ? p(
          `padding-top: 30px; text-align: center; color: ${t.ink3}`,
          S.peopled?.length
            ? S.peopled.some((x) => x.syncing || !x.last_synced_at)
              ? "Fetching your contacts"
              : "Your accounts have no contacts."
            : "None of your accounts shares its contacts with PM yet.",
        ) +
        (S.peopled?.length
          ? ""
          : d("padding-top: 16px", btn(L, "Accounts", "Open Accounts", { k: "quiet", h: 46 })))
      : p(
          `padding: 30px 0 16px; text-align: center; color: ${t.ink3}`,
          "Sign in to an account, and its contacts are here.",
        ) + btn(L, "Accounts", "Add an account", { h: 50 });
  const groups = [];
  if (found && !q) {
    const starred = found.filter((x) => x.starred);
    if (starred.length) groups.push(["Starred", starred]);
  }
  for (const x of found ?? []) {
    const k = q ? "" : letter(x);
    if (groups.at(-1)?.[0] !== k) groups.push([k, []]);
    groups.at(-1)[1].push(x);
  }
  return tabbed(
    L,
    S,
    "Contacts",
    head(L, h1(L, "Contacts"), tools(L, S, ["PersonEdit:new", "plus", "Add a person"])) +
      d(
        `flex: none; padding: 2px ${pad}px 8px`,
        `<label style="height: 44px; padding: 0 13px; display: flex; align-items: center; gap: 9px; border-radius: ${L.r14}; ${L.fill}">${ic("search", 20)}<span style="${HID}">Search contacts</span><input id="pq" data-in="pq" type="search" autocomplete="off" autocapitalize="off" enterkeyhint="search" placeholder="${all?.length ? `Search ${all.length.toLocaleString("en-GB")} ${all.length === 1 ? "person" : "people"}` : "Search"}" value="${esc(S.pq)}" style="flex: 1; min-width: 0; appearance: none; border: 0; background: none; outline: none; font: inherit; font-size: 16px; color: ${L.fc.ink}"></label>`,
      ) +
      scr(
        `padding: 0 ${pad}px ${END(L) + 10}px${FADE(L)}`,
        trouble(L) +
          (!all
            ? ""
            : !all.length
              ? none()
              : !found.length
                ? p(
                    `padding-top: 30px; text-align: center; color: ${t.ink3}`,
                    S.pfound ? "Nobody found." : "",
                  )
                : groups
                    .map(([k, list]) =>
                      // What is out of sight isn't laid out: some people have thousands.
                      d(
                        `content-visibility: auto; contain-intrinsic-size: auto ${list.length * 56 + 30}px`,
                        (k
                          ? h2(L, esc(k), `padding: 8px 0 2px; color: ${t.ink3}; font-size: 15px`)
                          : "") + list.map((x) => personRow(L, x)).join(""),
                        `data-key="g${esc(k)}"`,
                      ),
                    )
                    .join("")),
        "data-pull",
      ),
  );
};

// --- one person ---------------------------------------------------------------------------------------------

const many = (x, kind) => x.details.filter((y) => y.kind === kind);
const nice = (s, or) => esc(s ? s[0].toUpperCase() + s.slice(1) : or);
/** "4 Mar 1988, 38 years old", and without a year just the day. */
export function born(iso, today = TODAY) {
  const m = /^(?:(\d{4})|-)-(\d\d)-(\d\d)$/.exec(iso ?? "");
  if (!m) return "";
  const day = `${+m[3]} ${MONTHS[m[2] - 1]}`;
  if (!m[1]) return day;
  const had = dayFrom(year(today), m[2] - 1, +m[3]) <= today;
  return `${day} ${m[1]}, ${year(today) - m[1] - (had ? 0 : 1)} years old`;
}
const number = (s) => s.replace(/(?!^\+)\D/g, "");

const faceAndName = (L, x, job) =>
  d(
    "display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 4px 0 16px",
    av(L, esc(initials(x.display_name)), faceOf(x.uid), 76) +
      d(
        "max-width: 100%; margin-top: 4px",
        h1(L, esc(x.display_name)).replace("white-space: nowrap", "white-space: normal"),
      ) +
      (job
        ? p(
            `font-size: 15px; color: ${L.t.ink2}; overflow-wrap: anywhere`,
            [job.parts?.title, job.value].filter(Boolean).map(esc).join(", "),
          )
        : ""),
  );

V.Person = (L, S) => {
  const t = L.t,
    x = S.person;
  if (!x) {
    // What the list knows already, until the whole record is read.
    const y = S.people?.find((y) => y.id === +S.arg);
    return full(L, top(L, "") + scr("padding: 0 16px 24px", y ? faceAndName(L, y) : ""));
  }
  const phones = many(x, "phone"),
    mails = many(x, "email"),
    job = many(x, "work")[0];
  const big = (to, icon, name, off) =>
    act(
      L,
      off ? "" : to,
      `flex: 1; min-width: 0; height: 62px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-size: 14px; font-weight: 600; ${L.fill}; border-radius: ${L.r14}${off ? "; opacity: 0.4" : ""}`,
      ic(icon, 23) + name,
      "",
      off ? "disabled" : "",
    );
  const one = (list, way, pick) => (list.length > 1 ? pick : `!${way}:${list[0]?.id}`);
  const row = (icon, a, b, to, r) => setRow(L, icon, a, b, to, r);
  const word = `overflow-wrap: anywhere`;
  const dated = (y) =>
    /^(\d{4}|-)-\d\d-\d\d$/.test(y.value) ? born(y.value).split(",")[0] : y.value;
  return full(
    L,
    top(
      L,
      "",
      ib(L, "!star", x.starred ? "starred" : "star", x.starred ? "Take the star off" : "Star", {
        z: 23,
        c: x.starred ? t.accent_text : t.ink2,
        x: `aria-pressed="${x.starred}"`,
      }) + ib(L, `PersonEdit:${x.id}`, "pen", "Change", { z: 22 }),
    ) +
      scr(
        "padding: 0 16px 24px",
        faceAndName(L, x, job) +
          d(
            "display: flex; gap: 8px; margin-bottom: 14px",
            big(one(phones, "ring", "Which:ring"), "call", "Call", !phones.length) +
              big(one(phones, "text", "Which:text"), "chat", "Message", !phones.length) +
              big(one(mails, "mailto", "Which:mailto"), "mail", "Mail", !mails.length),
          ) +
          phones
            .map((y) =>
              row(
                "call",
                esc(y.value),
                nice(y.label, "Phone"),
                `!ring:${y.id}`,
                ib(L, `!text:${y.id}`, "chat", `Message ${esc(y.value)}`),
              ),
            )
            .join("") +
          chatRows(L, x, phones) +
          mails
            .map((y) =>
              row("mail", sp(word, esc(y.value)), nice(y.label, "Mail"), `!mailto:${y.id}`),
            )
            .join("") +
          many(x, "address")
            .map((y) =>
              row(
                "pin",
                sp("white-space: pre-line", esc(y.value)),
                nice(y.label, "Address"),
                `!where:${y.id}`,
              ),
            )
            .join("") +
          (x.birthday ? row("cal", esc(born(x.birthday)), "Birthday") : "") +
          many(x, "date")
            .map((y) => row("cal", esc(dated(y)), nice(y.label, "Date")))
            .join("") +
          many(x, "web")
            .filter((y) => /^(https?:\/\/|[\w-]+\.[\w.-]+)/i.test(y.value))
            .map((y) =>
              row(
                "globe",
                sp(word, esc(y.value.replace(/^https?:\/\/(www\.)?/, ""))),
                nice(y.label, "Website"),
                `!web:${y.id}`,
              ),
            )
            .join("") +
          many(x, "work")
            .slice(1)
            .map((y) => row("meet", esc(y.value), esc(y.parts?.title ?? "Work")))
            .join("") +
          many(x, "relation")
            .map((y) =>
              row(
                "people",
                esc(y.value),
                nice(y.label, "Related"),
                y.linked && !y.linked.in_trash ? `Person:${y.linked.id}` : "",
              ),
            )
            .join("") +
          [...many(x, "nickname"), ...many(x, "school"), ...many(x, "custom")]
            .map((y) =>
              row(
                "tag",
                esc(y.value),
                nice(y.label, { nickname: "Nickname", school: "School" }[y.kind] ?? "Other"),
              ),
            )
            .join("") +
          (x.labels.length
            ? row("tag", x.labels.map((y) => esc(y.name)).join(", "), "Labels")
            : "") +
          (x.notes.trim()
            ? h2(L, "Notes", "margin: 16px 0 4px") +
              p(`white-space: pre-wrap; font-size: 15px; ${word}`, esc(x.notes.trim()))
            : "") +
          p(
            `margin-top: 16px; font-size: 13px; color: ${t.ink3}`,
            x.sources.length
              ? `From ${[...new Set(x.sources.map((y) => FROM[y.provider] ?? "a file"))].join(" and ")}${x.last_met ? `. Last met ${short(fromIso(x.last_met))}` : ""}.`
              : "Only in PM.",
          ),
      ),
  );
};
const FROM = { google: "Google", icloud: "iCloud", microsoft: "Outlook" };

/** Which number or address, where somebody has more than one. */
M.Which = (L, S, way) => {
  const list = many(S.person, way === "mailto" ? "email" : "phone");
  return [
    { ring: "Call", text: "Message", mailto: "Write to" }[way],
    d(
      "padding: 0 20px",
      list
        .map((y) =>
          setRow(
            L,
            { ring: "call", text: "chat", mailto: "mail" }[way],
            esc(y.value),
            nice(y.label, ""),
            `!${way}:${y.id}`,
          ),
        )
        .join(""),
    ),
  ];
};

const of = (id) => S.person.details.find((y) => y.id === +id)?.value ?? "";
const go = (url, more) => {
  S.sheet = null;
  return phone("open", { url, ...more }).catch((e) => app.say(why(e), { icon: "x" }));
};
Object.assign(DO, {
  // Android's own dialler opens with the number in it: PM calls nobody by itself.
  ring: (id) => void go(`tel:${encodeURIComponent(number(of(id)))}`),
  text: (id) => void go(`smsto:${encodeURIComponent(number(of(id)))}`),
  where: (id) => void go(`geo:0,0?q=${encodeURIComponent(of(id).replace(/\s*\n\s*/g, ", "))}`),
  web(id) {
    const s = of(id);
    go(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  },
  mailto(id) {
    S.sheet = null;
    draftFor("new", { with: { to: [{ name: S.person.display_name, address: of(id) }] } });
  },
  async star() {
    const x = S.person;
    const put = (on) => {
      for (const y of [x, S.people?.find((y) => y.id === x.id)]) if (y) y.starred = on;
      app.draw();
    };
    put(!x.starred);
    await call("star_people", { ids: [x.id], starred: x.starred }).catch((e) => {
      put(!x.starred);
      app.say(why(e), { icon: "x" });
    });
  },
});

// --- WhatsApp, Signal, Telegram -------------------------------------------------------------------------------

// These apps note in the phone's own contacts who is on them, and Android lets PM look there once the person
// says so (Chats.kt). PM asks for the numbers of the person on the screen, and keeps none of it.
const looks = () => !!(S.on.chats && S.phone.chats);
export const chatWords = () =>
  looks()
    ? "WhatsApp, Signal and Telegram, on a person’s page"
    : S.on.chats
      ? "Android doesn’t let PM look any more"
      : "Open a chat from a person’s page";

async function readChats() {
  const x = S.person;
  if (!x || !looks()) return;
  const numbers = many(x, "phone").map((y) => number(y.value));
  const list = numbers.length
    ? await phone("chats", { numbers }).then(
        (y) => y.list,
        (e) => (console.warn(why(e)), []),
      )
    : [];
  if (S.person?.id !== x.id) return;
  S.chats = { of: x.id, list };
  if (S.scr === "Person") app.draw();
}
/** Android has said what PM may do: it may look now, or no longer. */
export function heardOfChats() {
  if (S.scr === "Person" && looks() && S.chats?.of !== S.person?.id) readChats();
}
/** The chats of the person on the screen, or the way to turn this on until somebody said no to it. */
function chatRows(L, x, phones) {
  if (!phones.length) return "";
  if (!looks())
    return S.on.chats === 0 || (S.on.chats && S.phone.chats === undefined)
      ? ""
      : setRow(
          L,
          "chat",
          "WhatsApp, Signal, Telegram",
          "See who is there, and open the chat",
          "Chats",
        );
  const said = (n) => phones.find((y) => number(y.value) === n)?.value;
  return (S.chats?.of === x.id ? S.chats.list : [])
    .map((y) =>
      setRow(
        L,
        "chat",
        esc(y.app),
        phones.length > 1 ? esc(said(y.number) ?? "") : "Open the chat",
        `!chat:${y.row}`,
      ),
    )
    .join("");
}
M.Chats = (L) => [
  "Chat apps",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
    p(
      "",
      "A person’s page shows whether they are on WhatsApp, Signal or Telegram, and opens the chat there. PM can’t read the messages.",
    ) +
      p(
        `font-size: 14px; color: ${L.t.ink3}`,
        "Android asks whether PM may see this phone’s contacts, because these apps note it there. PM only looks for the numbers of the person you open. Nothing of it is kept or sent.",
      ) +
      (looks()
        ? btn(L, "!chatsoff", "Turn off", { k: "quiet", h: 50 })
        : btn(L, "!chatson", "Turn on", { h: 50 }) +
          (S.on.chats === 0 ? "" : btn(L, "!chatsoff", "No, thanks", { k: "quiet", h: 44 }))),
  ),
];
M.ChatsNone = (L) => [
  "PM may not look yet",
  d(
    "padding: 2px 24px 0; display: flex; flex-direction: column; gap: 14px",
    p(
      "",
      "After two times no, Android doesn’t ask again. You can allow it under Permissions, Contacts.",
    ) +
      btn(L, "!chatsset", "Open Android’s settings", { h: 50 }) +
      btn(L, "back", "Not now", { k: "quiet", h: 44 }),
  ),
];
Object.assign(DO, {
  async chatson() {
    S.phone.chats = !!(await phone("chatsask")).chats;
    S.on.chats = 1;
    remember();
    if (!S.phone.chats) return app.press("ChatsNone");
    S.sheet = null;
    app.draw();
    await readChats();
  },
  chatsoff() {
    S.sheet = null;
    S.on.chats = 0;
    S.chats = null;
    remember();
    app.draw();
  },
  chatsset() {
    S.sheet = null;
    phone("settings", { all: true }).catch((e) => app.say(why(e), { icon: "x" }));
  },
  chat: (row) =>
    void phone("chat", { row: +row }).catch((e) => {
      app.say(why(e), { icon: "x" });
      readChats();
    }),
});

// --- changing one ---------------------------------------------------------------------------------------------

const KINDS = { phone: "Phone", email: "Mail" };
/** What can be typed here: the rest of the record is handed back as it was. */
export function formOf(x) {
  const rows = (kind) =>
    (x ? many(x, kind) : []).map((y) => ({ id: y.id, label: y.label, value: y.value }));
  const f = {
    given: x?.given_name ?? "",
    family: x?.family_name ?? "",
    work: (x && many(x, "work")[0]?.value) ?? "",
    notes: x?.notes ?? "",
    rows: { phone: rows("phone"), email: rows("email") },
  };
  // A record that only has a name to show, such as a company's.
  if (x && !f.given && !f.family && !x.middle_name) f.given = x.display_name;
  for (const kind of Object.keys(KINDS)) {
    if (!f.rows[kind].length)
      f.rows[kind].push({ id: null, label: kind === "phone" ? "mobile" : "home", value: "" });
    f.rows[kind].forEach((r, i) => (f[`${kind}${i}`] = r.value));
  }
  return f;
}
/** The whole record as the engine wants it back. */
export function recordOf(x, f) {
  const kept = (y) => ({
    id: y.id,
    kind: y.kind,
    label: y.label,
    value: y.value,
    parts: y.parts,
    from_date: y.from_date,
    to_date: y.to_date,
    is_current: y.is_current,
    linked: y.linked?.id ?? null,
  });
  const old = x ? x.details.map(kept) : [];
  const put = (kind) =>
    f.rows[kind].flatMap((r, i) => {
      const value = f[`${kind}${i}`].trim();
      if (!value || r.gone) return [];
      const was = old.find((y) => y.id === r.id && y.kind === kind);
      if (!was) return [{ id: null, kind, label: r.label, value }];
      // What was read out of the old text says nothing of the new one.
      return [was.value.trim() === value ? was : { ...was, value, parts: null }];
    });
  const jobs = old.filter((y) => y.kind === "work");
  const work = f.work.trim();
  if (jobs[0] && !work) jobs.shift();
  else if (jobs[0]) jobs[0] = { ...jobs[0], value: work };
  else if (work) jobs.push({ id: null, kind: "work", label: "", value: work, is_current: true });
  const nameless = x && !x.given_name && !x.family_name && !x.middle_name;
  const same = nameless && f.given.trim() === x.display_name && !f.family.trim();
  return {
    display_name: nameless && !same ? "" : (x?.display_name ?? ""),
    given_name: same ? "" : f.given.trim(),
    middle_name: x?.middle_name ?? "",
    family_name: f.family.trim(),
    name_prefix: x?.name_prefix ?? "",
    name_suffix: x?.name_suffix ?? "",
    birthday: x?.birthday ?? null,
    leap_day: x?.leap_day ?? null,
    met_where: x?.met_where ?? "",
    met_on: x?.met_on ?? null,
    notes: f.notes,
    starred: x?.starred ?? false,
    details: [
      ...put("phone"),
      ...put("email"),
      ...jobs,
      ...old.filter((y) => !["phone", "email", "work"].includes(y.kind)),
    ],
  };
}

export function startEdit(id) {
  const x = id === "new" ? null : S.person;
  S.pe = { of: x, ...formOf(x) };
}
V.PersonEdit = (L, S) => {
  const f = S.pe;
  if (!f) return full(L, top(L, "") + scr("", ""));
  const line = (k, name, o = {}) =>
    field(L, `pe-${k}`, `pe.${k}`, name, { value: esc(f[k]), s: "margin-bottom: 8px", ...o });
  const rows = (kind, o) =>
    h2(L, KINDS[kind], "margin: 12px 0 8px") +
    f.rows[kind]
      .map((r, i) =>
        r.gone
          ? ""
          : line(`${kind}${i}`, nice(r.label, KINDS[kind]), {
              ...o,
              r: ib(
                L,
                `!perowgone:${kind}:${i}`,
                "x",
                `Take ${KINDS[kind].toLowerCase()} ${i + 1} out`,
                { z: 18, s: "margin-right: -10px" },
              ),
            }),
      )
      .join("") +
    act(
      L,
      `!perow:${kind}`,
      `min-height: 44px; display: flex; align-items: center; gap: 8px; font-weight: 600; color: ${L.t.accent_text}`,
      ic("plus", 20, 2) + (kind === "phone" ? "Another number" : "Another address"),
    );
  return full(
    L,
    top(
      L,
      f.of ? "Change" : "New person",
      btn(L, "!pesave", S.saving ? "Saving" : "Save", { h: 40 }),
      "back",
      "x",
    ) +
      scr(
        "padding: 6px 16px 24px",
        line("given", "First name", { caps: "words" }) +
          line("family", "Last name", { caps: "words" }) +
          line("work", "Company", { caps: "words" }) +
          rows("phone", { type: "tel", caps: "off", i: "call" }) +
          rows("email", { type: "email", caps: "off", i: "mail" }) +
          h2(L, "Notes", "margin: 12px 0 8px") +
          `<textarea data-in="pe.notes" aria-label="Notes" rows="4" style="display: block; width: 100%; box-sizing: border-box; padding: 11px 13px; border: 1.5px solid ${L.t.ink4}; border-radius: ${L.r14}; background: none; outline: none; resize: none; font: inherit; font-size: 16px; color: ${L.t.ink}">${esc(f.notes)}</textarea>` +
          p(`margin-top: 12px; font-size: 13px; color: ${L.t.ink3}`, whereTo(f.of)),
      ),
  );
};
/** Where a change goes, said before it is made. */
function whereTo(x) {
  const at = (x?.sources ?? []).filter((y) => FROM[y.provider]).map((y) => FROM[y.provider]);
  if (!x) return "A new person is kept in PM on this phone.";
  return at.length
    ? `PM sends the change to ${[...new Set(at)].join(" and ")} if that account lets it.`
    : "This person is only in PM on this phone.";
}
Object.assign(DO, {
  perow(kind) {
    const rows = S.pe.rows[kind];
    rows.push({ id: null, label: kind === "phone" ? "mobile" : "home", value: "" });
    S.pe[`${kind}${rows.length - 1}`] = "";
    app.draw();
    DO.focus(`pe-${kind}${rows.length - 1}`);
  },
  perowgone(kind, i) {
    S.pe.rows[kind][i].gone = 1;
    app.draw();
  },
  async pesave() {
    if (S.saving) return;
    const x = S.pe.of,
      draft = recordOf(x, S.pe);
    if (!draft.display_name && !draft.given_name && !draft.family_name && !draft.details.length)
      return app.say("Write a name first", { icon: "text" });
    S.saving = 1;
    app.draw();
    try {
      let id = x?.id;
      if (x) await call("update_person", { id, draft, baseUpdatedAt: x.updated_at, order: null });
      else id = await call("create_person", { draft, order: null });
      S.pe = null;
      await open(id);
      if (x) app.press("back");
      else {
        app.back();
        app.put(app.leave("Person", id));
      }
      soonLoad();
    } catch (e) {
      app.say(why(e), { icon: "x", time: 9000 });
    } finally {
      S.saving = 0;
      app.draw();
    }
  },
});
