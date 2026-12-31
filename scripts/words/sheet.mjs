// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The texts as a table for a person who reads the language and not the code: one line for each text, in the
// order somebody meets them in PM, with an empty column for what it should say instead. `just words-list`
// writes one such table for each language, and `just words-take <file>` puts the corrections back.

/** The part of PM a text is met in, by its file. The first that fits counts; the order is the table's. */
const PARTS = [
  ["Setup", /onboarding|setupScreens|SetupFlow/],
  ["Sidebar, search and windows", /Sidebar|CommandPalette|\/actions\.|WindowBar|WhatsNew|\/App\./],
  ["Settings", /\/settings\/|Settings|\/look\/|LookPicker|kit\/design|help/i],
  ["Accounts and connections", /connectors\/|Connection|Connector|connector/],
  ["Privacy, vault and backup", /backup|vault|lock|RemovePm|wipe/i],
  ["AI, search and voice", /localai|localAi|[mM]odel|voice|speech|dailyLimit|\/ai[A-Z]/],
  ["Assistant and chat", /assistant|[cC]hat|Focus(Box|Answer)/],
  ["Focus", /Focus|focus|[bB]riefing|\/panel\/|Notice|notice/],
  ["Tasks and milestones", /[tT]ask|[mM]ilestone|reminder/i],
  ["Calendar", /[cC]alendar|recurrence|runway|[eE]vent/],
  ["Mail", /[mM]ail/],
  ["People", /[pP]eople|[pP]erson|contacts|[rR]elation/],
  ["Documents and projects", /[dD]oc|[pP]roject|[rR]eview|Teach|[fF]older|[eE]ntry/],
  ["Mods tab", /\/mods\/|[mM]od(Install|Bridge|Frame|Page)/],
];
const MODS = "Mod: ";
const ELSEWHERE = "Everywhere in PM";
const SYSTEM = "Notifications and the tray";
const ERRORS = "Messages when something can't be done";

export const partOf = (catalogue, at) => {
  if (catalogue === "errors") return ERRORS;
  if (catalogue === "system") return SYSTEM;
  const mod = /^mods\/(?:\w+\.)?([\w-]+)\//.exec(at)?.[1];
  if (mod) return MODS + mod;
  return PARTS.find(([, fits]) => fits.test(at))?.[0] ?? ELSEWHERE;
};

const place = (part) => {
  const at = PARTS.findIndex(([name]) => name === part);
  if (at !== -1) return at;
  return [ELSEWHERE, SYSTEM, ERRORS].indexOf(part) + (part.startsWith(MODS) ? 200 : 100);
};

export const COLUMNS = ["Part of PM", "English", "Meant as", "Now", "Better", "Id"];

/** One line for each text: `texts` has its key, the catalogues it stands in and the first place in the code. */
export function rows(texts, words) {
  return texts
    .map(({ key, catalogue, at }) => {
      const cut = key.indexOf("::");
      return {
        part: partOf(catalogue, at),
        english: cut === -1 ? key : key.slice(cut + 2),
        meant: cut === -1 ? "" : key.slice(0, cut),
        now: words(catalogue, key),
        key,
      };
    })
    .sort(
      (a, b) => place(a.part) - place(b.part) || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0),
    )
    .map((r) => [r.part, r.english, r.meant, r.now, "", r.key]);
}

const cell = (text) => (/[",\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** As a file every table program opens; the mark in front tells Excel that it is UTF-8. */
export const csv = (lines) =>
  `\uFEFF${[COLUMNS, ...lines].map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;

/** The lines of such a file, however the program that saved it writes them (`,` or `;`). */
export function readCsv(source) {
  const text = source.replace(/^\uFEFF/, "");
  const between = /^[^\n]*?;/.test(text) && !/^[^\n;]*,/.test(text) ? ";" : ",";
  const lines = [];
  let line = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === between) {
      line.push(field);
      field = "";
    } else if (c === "\n") {
      lines.push([...line, field.replace(/\r$/, "")]);
      line = [];
      field = "";
    } else field += c;
  }
  if (field || line.length) lines.push([...line, field]);
  return lines;
}

/** What a corrected table asks for: a key and its new words, for each line with something under "Better". */
export function corrections(source) {
  const [head = [], ...lines] = readCsv(source);
  const better = head.indexOf("Better");
  const id = head.indexOf("Id");
  if (better === -1 || id === -1) throw new Error('the table needs its "Better" and "Id" columns');
  return lines
    .filter((l) => l[id] && l[better]?.trim())
    .map((l) => ({ key: l[id], better: l[better].trim() }));
}
