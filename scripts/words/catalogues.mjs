// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The files the translations are in, which of PM's texts belongs in which, and what a translation has to
// keep of the English text. `scripts/words.mjs` puts these to the code.

import { sentencesIn } from "./rust.mjs";

export const LANGUAGES = ["de", "hi", "zh-Hans"];

/** How many forms a counted text has in each: "Datei|Dateien", and Chinese has one. */
const FORMS = { de: 2, hi: 2, "zh-Hans": 1 };

/** The file (without its language) for a text of `source`: a mod carries its own, and the kit's, which PM
 *  and its mods share, are apart from the rest of PM's. */
export function catalogueFor(source) {
  const mod = /^mods\/([^/]+)\/src\//.exec(source);
  if (mod) return `mods/${mod[1]}/src/locales`;
  return source.startsWith("src/kit/") || source.startsWith("mods/") ? "kit" : "app";
}

/** Where a catalogue's words in one language are. */
export function pathOf(catalogue, language) {
  if (catalogue.startsWith("mods/")) return `${catalogue}/${language}.json`;
  if (catalogue === "kit") return `src/kit/locales/${language}.json`;
  return `src/locales/${language}/${catalogue}.json`;
}

/** The catalogues a text has to be in, for all the places it is used in. The kit's words are loaded with
 *  PM's and with every mod's, so a text that is in the kit is nowhere else. */
export function cataloguesFor(sources) {
  const all = [...new Set(sources.map(catalogueFor))];
  return all.includes("kit") ? ["kit"] : all.sort();
}

const HOLE = /\{(\w+)\}/g;
const TAG = /<\/?(\w+)\/?>/g;
const found = (text, what) => [...text.matchAll(what)].map((m) => m[0]);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const once = (list) => [...new Set(list)].sort();

/** What is wrong with `said` as the translation of `key`, in a few words, or null. */
export function wrongWith(key, said, language) {
  if (typeof said !== "string" || said.trim() === "") return "isn't translated";
  const bare = key.replace(/^[^:<>{}]+::/, "");
  // Two forms stand close together, `{n} file|{n} files`; in ` | ` it is a sign of a command's.
  const forms = said.split(/(?<! )\|(?! )/);
  const originals = bare.split(/(?<! )\|(?! )/);
  const counted = originals.length > 1;
  if (counted && forms.length !== FORMS[language])
    return `needs ${FORMS[language]} ${FORMS[language] === 1 ? "form" : "forms, with | between them"}`;
  if (!counted && forms.length !== 1) return "has a | that the English text hasn't";
  const holes = once(found(bare, HOLE));
  const tags = once(found(bare, TAG));
  for (const form of forms) {
    if (form !== form.trim() && bare === bare.trim()) return "has a space at its start or end";
    const unknown = found(form, HOLE).find((h) => !holes.includes(h));
    if (unknown) return `has ${unknown}, which the English text hasn't`;
    if (!same(once(found(form, TAG)), tags))
      return `has other tags than the English text (${tags.join(" ") || "none"})`;
  }
  // The number itself may go where the form says it ("Eine Datei"), and so may the holes of one form only.
  const everywhere = holes.filter((h) => h !== "{n}" && originals.every((f) => f.includes(h)));
  const gone = everywhere.find((h) => !forms.every((f) => f.includes(h)));
  if (gone) return `lost ${gone}`;
  const last = originals.at(-1);
  if (last.includes("{n}") && !forms.at(-1).includes("{n}")) return "lost {n}";
  return null;
}

/** A catalogue as it is written down: the English texts in order, one line each. */
export function written(words) {
  const keys = Object.keys(words).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `${JSON.stringify(Object.fromEntries(keys.map((k) => [k, words[k]])), null, 2)}\n`;
}

/** What Rust says itself (src-tauri/src/app_language.rs): the texts in its `say("…")` and `say_with("…"`. */
export function saidInRust(source) {
  if (!/\bapp_language::(\{|say)/.test(source)) return [];
  const code = source.split("#[cfg(test)]\nmod tests")[0];
  const texts = [];
  for (const m of code.matchAll(/\bsay(?:_with)?\(\s*"((?:[^"\\]|\\[\s\S])*)"/g))
    texts.push(JSON.parse(`"${m[1].replace(/\\\n\s*/g, "")}"`));
  return texts;
}

/** What Rust answers a page with, which the page translates (`said` in src/lib/said.ts). */
export function saidToThePage(file, source) {
  const { texts, gone } = sentencesIn(file.replace(/^src-tauri\/src\//, ""), source);
  const itself = new Set(saidInRust(source));
  return { texts: texts.filter((t) => !itself.has(t)), gone };
}

/** What a mod's manifest says to a person: its name, what it does and why, its tabs' names and its help. */
export function ofManifest({ name, description, permissions = [], contributions = {} }) {
  const { help = [] } = contributions;
  const labels = ["nav.tab", "calendar.overlay", "focus.panel", "assistant.things"].map(
    (c) => contributions[c]?.label,
  );
  return [
    name,
    description,
    ...permissions.map((p) => p.why),
    ...labels,
    ...help.flatMap((h) => [h.title, h.body]),
  ].filter(Boolean);
}

/** PM's lists of AI models, which have a few sentences on some of them. */
export const MODEL_LISTS = ["speech", "local", "direct"].map((l) => `src-tauri/${l}_models.json`);

/** What such a list says to a person: the lines on a model and on its licence. */
export function ofModelList(value) {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(ofModelList);
  return Object.entries(value).flatMap(([name, held]) =>
    typeof held === "string"
      ? /^(about|summary|note)$/.test(name)
        ? [held]
        : []
      : ofModelList(held),
  );
}
