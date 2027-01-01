// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sentences PM's Rust side answers the page with: a refusal, or what went wrong. Rust says them in
// English, always, and the page translates them (src/lib/said.ts): so a log, a test and a report to PM's
// makers have one text for one thing. Nothing marks them in the code. A text counts when it reads like a
// sentence for a person: it starts with a capital letter, a quote or a hole, and has three words.
//

// `rust.json` beside this file has what the code can't say itself:
//   - `notShown`: files whose sentences only an AI, another program or PM's makers read,
//   - `stays`: a file's sentences that a person never sees,
//   - `also`: what has no capital letter, but is shown: the pieces a sentence is filled with, and the older
//     messages. A new one has to be written there by hand.

import { readFileSync } from "node:fs";

const LISTS = JSON.parse(readFileSync(new URL("./rust.json", import.meta.url), "utf8"));
const NOT_SHOWN = LISTS.notShown.map((s) => new RegExp(s));

/** A Rust source without its comments and its tests, each string kept. */
export function codeOf(source) {
  let out = "";
  let at = 0;
  const strings = [];
  while (at < source.length) {
    const c = source[at];
    const two = source.slice(at, at + 2);
    if (two === "//") {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end;
      continue;
    }
    if (two === "/*") {
      let depth = 1;
      at += 2;
      while (at < source.length && depth > 0) {
        const pair = source.slice(at, at + 2);
        if (pair === "/*") depth += 1;
        if (pair === "*/") depth -= 1;
        at += pair === "/*" || pair === "*/" ? 2 : 1;
      }
      continue;
    }
    const raw = /^b?r(#*)"/.exec(source.slice(at, at + 12));
    if (raw && !/\w/.test(source[at - 1] ?? "")) {
      const close = `"${raw[1]}`;
      const from = at + raw[0].length;
      const end = source.indexOf(close, from);
      out += `"${strings.length}"`;
      strings.push(null);
      at = end + close.length;
      continue;
    }
    if (c === '"') {
      let end = at + 1;
      while (source[end] !== '"') end += source[end] === "\\" ? 2 : 1;
      out += `"${strings.length}"`;
      strings.push(source.slice(at + 1, end));
      at = end + 1;
      continue;
    }
    const letter = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'])'/u.exec(
      source.slice(at, at + 14),
    );
    if (letter) {
      out += "' '";
      at += letter[0].length;
      continue;
    }
    out += c;
    at += 1;
  }
  return { code: withoutTests(out), strings };
}

/** Everything `#[cfg(test)]` stands before, gone: a module, a function, a line. */
function withoutTests(code) {
  let left = code;
  for (;;) {
    const at = left.search(/#\[cfg\((?:test|all\(test)[^\n]*\]/);
    if (at < 0) return left;
    let end;
    let depth = 0;
    let item = false;
    for (end = left.indexOf("]", at) + 1; end < left.length; end += 1) {
      const c = left[end];
      if (c === "{" || c === "(" || c === "[") depth += 1;
      if (c === "}" || c === ")" || c === "]") depth -= 1;
      if (depth === 0 && ((c === "}" && (item = true)) || c === ";" || c === ",")) break;
      if (depth < 0) break;
    }
    left = left.slice(0, at) + left.slice(item ? end + 1 : Math.max(end, at + 1));
  }
}

const unescape = (text) =>
  text
    .replace(/\\\n\s*/g, "")
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\(["'\\])/g, "$1");

/** The holes as the page's texts have them: `{}` gets its number, `{n:>2}` is `{n}`. */
function withNamedHoles(text) {
  let next = 0;
  // `{{` and `}}` are the braces themselves.
  return text.replace(/\{\{|\}\}|\{(\w*)(?::[^{}]*)?\}/g, (all, name) =>
    name === undefined ? all[0] : `{${name === "" ? next++ : name}}`,
  );
}

const LOGS =
  /\b(?:e?println|eprint|print|panic|unreachable|todo|debug_assert(?:_eq|_ne)?|assert(?:_eq|_ne)?|log|warn|info|debug|trace|error|note_error|diag)!\s*\(\s*(?:[^")]*?,\s*)?$/;
const ASKS =
  /(?:\.expect|\.contains|\.starts_with|\.ends_with|\.replace|\.strip_prefix|\.find|\.execute|\.query_row|\.prepare(?:_cached)?|\.execute_batch|\.query_map|env::var)\(\s*$/;

export function isSentence(text) {
  if (!/^["“‘(]?(?:\p{Lu}|\{)/u.test(text)) return false;
  // SQL, a prompt ("You are PM's …"), markup, a list of names.
  if (
    /^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|ATTACH|BEGIN|WITH|VACUUM|REPLACE|ON CONFLICT)\b|\b(?:SELECT .+ FROM|IS (?:NOT )?NULL|AND \w+\.\w+ ?=)/.test(
      text,
    )
  )
    return false;
  if (
    /\b(?:WHERE|ORDER BY|JOIN|SILENT|RELEASE|offline_access|FETCH|FROM|COALESCE)\b|AND u\.|\+https/.test(
      text,
    )
  )
    return false;
  if (/^You (?:are|decide|write|turn|read|extract|design|clean|maintain)\b/.test(text))
    return false;
  if (/<\/?[a-zA-Z:]+[ >]|\w+\/\w+_\w+/.test(text)) return false;
  if (/https?:\/\/\S+$/.test(text) && !/\s/.test(text)) return false;
  if (/[{}]\s*:\s*[{}"]|=\{|^\{\w*\}[/:_=-]/.test(text)) return false;
  // To an AI PM speaks of "the user", to the person of "you".
  if (/\n|\bthe user\b|\bJSON\b|\bDATA\b/i.test(text)) return false;
  const words = text.replace(/\{\w*\}/g, " ").match(/\p{L}[\p{L}'’]+/gu) ?? [];
  return words.length >= 3 && / /.test(text);
}

/** Every string of one Rust file with its holes named, and whether it goes to a log or is only looked for. */
function stringsOf(source) {
  const { code, strings } = codeOf(source);
  const all = [];
  for (const m of code.matchAll(/"(\d+)"/g)) {
    const raw = strings[Number(m[1])];
    if (raw === null) continue;
    const before = code.slice(Math.max(0, m.index - 120), m.index);
    all.push({
      text: withNamedHoles(unescape(raw)),
      aside: LOGS.test(before) || ASKS.test(before),
    });
  }
  return all;
}

/** What one Rust file (`file` under src-tauri/src/) says to the page, each text once; and which of the
 *  lists' texts for it are no longer in it. */
export function sentencesIn(file, source, lists = LISTS, notShown = NOT_SHOWN) {
  const stays = lists.stays[file] ?? [];
  const also = lists.also[file] ?? [];
  const shown = !notShown.some((s) => s.test(file));
  if (!shown && !also.length) return { texts: [], gone: stays };
  const all = stringsOf(source);
  const there = new Set(all.map((s) => s.text));
  const sentences = shown
    ? all.filter((s) => !s.aside && isSentence(s.text)).map((s) => s.text)
    : [];
  return {
    texts: [
      ...new Set([
        ...sentences.filter((t) => !stays.includes(t)),
        ...also.filter((t) => there.has(t)),
      ]),
    ],
    gone: [...stays.filter((t) => !sentences.includes(t)), ...also.filter((t) => !there.has(t))],
  };
}

/** The files the lists speak of, so that one that is gone is noticed. */
export const listedFiles = () => [
  ...new Set([...Object.keys(LISTS.stays), ...Object.keys(LISTS.also)]),
];
