// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// `just words`: PM's texts and their translations fit together. It fails on
//   - a text in the code that a language has no translation of,
//   - a translation that lost a `{name}` or a `<b>` of the English text, or has too few forms,
//   - a translation nothing in the code uses any more,
//   - a text a person would read that no `say(…)` goes round (scripts/words/stays.json has the ones that stay
//     as they are: names, commands, what only a developer sees).
//
// `just words-tidy` writes the files anew: in order, without the ones nothing uses, and with an empty text
// for each that is missing, which then only has to be filled in. `just words-mark <file> …` puts `say(…)`
// round the texts of a file that have none. `just words-list <folder>` writes a table of all texts for each
// language, for a reader who corrects them, and `just words-take <language> <file>` takes the corrections.
// How to is in src/locales/README.md.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  cataloguesFor,
  LANGUAGES,
  MODEL_LISTS,
  ofManifest,
  ofModelList,
  pathOf,
  saidInRust,
  saidToThePage,
  written,
  wrongWith,
} from "./words/catalogues.mjs";
import { isNoText, look, program } from "./words/find.mjs";
import { listedFiles } from "./words/rust.mjs";
import { corrections, csv, rows } from "./words/sheet.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

/** Nothing here is read by a person who uses PM, or it is always English: tests, What's new, the tools of a
 *  developer build, and the words' own files. */
const NOT_LOOKED_AT =
  /\.test\.|\.d\.ts$|\/test\/|vite\.config|fake|Fixture|docEditor\/fuzz|judge\.ts|[tT]esting\.ts|\.bench\.ts|tsneBench|memoryHost|changelog\.ts|components\/dev\/|DevView|src\/locales|kit\/lib\/(plainW|w)ords\.ts|kit\/design\/timezones/;

const tracked = (...paths) =>
  execFileSync("git", ["ls-files", "-co", "--exclude-standard", "--", ...paths], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .filter((f) => f && existsSync(f));

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});

/** Every text in the code by the catalogue it belongs in, each with where it is; and what isn't marked. */
function texts() {
  const files = tracked("src", "mods").filter((f) => /\.tsx?$/.test(f) && !NOT_LOOKED_AT.test(f));
  const checked = program(files);
  const places = new Map();
  const problems = [];
  const stays = read("scripts/words/stays.json");
  const stayed = new Set();
  for (const file of files) {
    const { keys, left, problems: odd } = look(checked, file);
    for (const { key, line } of keys) {
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(`${file}:${line}`);
    }
    for (const { line, why } of odd) problems.push(`${file}:${line}: ${why}`);
    for (const { line, text } of left) {
      if (isNoText(text)) continue;
      if (stays[file]?.includes(text)) stayed.add(`${file}\n${text}`);
      else problems.push(`${file}:${line}: goes to a person without say(…): ${text}`);
    }
  }
  for (const [file, list] of Object.entries(stays))
    for (const text of list)
      if (!stayed.has(`${file}\n${text}`))
        problems.push(`scripts/words/stays.json: ${file} no longer has: ${text}`);

  const wanted = new Map();
  const want = (catalogue, key, at) => {
    if (!wanted.has(catalogue)) wanted.set(catalogue, new Map());
    wanted.get(catalogue).set(key, at);
  };
  for (const [key, at] of places)
    for (const catalogue of cataloguesFor(at.map((p) => p.replace(/:\d+$/, ""))))
      want(catalogue, key, at[0]);

  for (const file of tracked("src-tauri/src")) {
    if (!file.endsWith(".rs") || /tests?\.rs$|_tests\//.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const key of saidInRust(source)) want("system", key, file);
    const { texts: said, gone } = saidToThePage(file, source);
    for (const key of said) want("errors", key, file);
    for (const text of gone)
      problems.push(`scripts/words/rust.json: ${file} no longer has: ${text}`);
  }
  for (const file of tracked("mods").filter((f) => f.endsWith("/manifest.json")))
    for (const key of ofManifest(read(file))) want("mods", key, file);
  for (const file of MODEL_LISTS)
    for (const key of ofModelList(read(file))) want("errors", key, file);
  for (const file of listedFiles())
    if (!existsSync(`src-tauri/src/${file}`))
      problems.push(`scripts/words/rust.json: there is no ${file}`);
  return { wanted, problems };
}

const marking = process.argv.indexOf("--mark");
if (marking !== -1) {
  const files = process.argv.slice(marking + 1);
  const checked = program(files);
  for (const file of files) {
    const { text, changed, problems } = look(checked, file);
    if (changed) writeFileSync(file, text);
    for (const { line, why } of problems) console.log(`${file}:${line}: ${why}`);
  }
  console.log(
    "words: marked. Read the difference: a name or a command that is no text goes back as it was.",
  );
  process.exit(0);
}

const taking = process.argv.indexOf("--take");
if (taking !== -1) {
  const [language, file] = process.argv.slice(taking + 1);
  if (!LANGUAGES.includes(language) || !file)
    throw new Error(`say which language (${LANGUAGES.join(", ")}) and which file`);
  const wrong = [];
  const paths = tracked("src/locales", "src/kit/locales", "mods").filter(
    (f) => f.endsWith(`/locales/${language}.json`) || f.startsWith(`src/locales/${language}/`),
  );
  const all = new Map(paths.map((path) => [path, read(path)]));
  let taken = 0;
  for (const { key, better } of corrections(readFileSync(file, "utf8"))) {
    const why = wrongWith(key, better, language);
    const holders = [...all.values()].filter((words) => Object.hasOwn(words, key));
    if (why || !holders.length)
      wrong.push(`${why || "PM no longer says this"}: ${key}\n    ${better}`);
    else {
      for (const words of holders) words[key] = better;
      taken++;
    }
  }
  for (const [path, words] of all) writeFileSync(path, written(words));
  console.log(`words: ${taken} corrections taken`);
  if (wrong.length) console.error(`${wrong.length} not taken:\n${wrong.join("\n")}`);
  process.exit(wrong.length ? 1 : 0);
}

const { wanted, problems } = texts();
if (wanted.size < 5) problems.push("too few texts found: the search is broken, not the texts");
const tidy = process.argv.includes("--tidy");

const listing = process.argv.indexOf("--list");
if (listing !== -1) {
  const folder = process.argv[listing + 1];
  if (!folder) throw new Error("say which folder the tables go in");
  mkdirSync(folder, { recursive: true });
  // A text that stands in several catalogues is one line, with the place it is met in first.
  const once = new Map();
  for (const catalogue of ["app", "kit", "system", "errors", "mods", ...wanted.keys()])
    for (const [key, at] of wanted.get(catalogue) ?? [])
      if (!once.has(key)) once.set(key, { key, catalogue, at });
  for (const language of LANGUAGES) {
    const words = new Map([...wanted.keys()].map((c) => [c, read(pathOf(c, language))]));
    const lines = rows([...once.values()], (catalogue, key) => words.get(catalogue)[key] ?? "");
    writeFileSync(join(folder, `pm-words-${language}.csv`), csv(lines));
  }
  console.log(
    `words: a table of ${once.size} texts for each of ${LANGUAGES.join(", ")} in ${folder}`,
  );
  process.exit(0);
}

for (const [catalogue, keys] of [...wanted].sort()) {
  for (const language of LANGUAGES) {
    const path = pathOf(catalogue, language);
    const have = read(path);
    if (tidy) {
      const next = Object.fromEntries([...keys.keys()].map((k) => [k, have[k] ?? ""]));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, written(next));
      continue;
    }
    for (const [key, at] of keys) {
      const wrong = Object.hasOwn(have, key)
        ? wrongWith(key, have[key], language)
        : "isn't translated";
      if (wrong) problems.push(`${path}: ${wrong}: ${JSON.stringify(key)} (${at})`);
    }
    for (const key of Object.keys(have))
      if (!keys.has(key))
        problems.push(`${path}: nothing uses it any more: ${JSON.stringify(key)}`);
  }
}
// A mod that no longer says anything, or a language that isn't one of PM's.
for (const path of tracked("src/locales", "mods").filter((f) => /\/locales\/.*\.json$/.test(f)))
  if (![...wanted.keys()].some((c) => LANGUAGES.some((l) => pathOf(c, l) === path)))
    problems.push(`${path}: nothing says these words`);

if (tidy) {
  console.log("words: written anew. An empty text is one to translate; `just words` lists them.");
} else if (problems.length) {
  const shown = process.argv.includes("--all") ? problems : problems.slice(0, 60);
  console.error(shown.join("\n"));
  if (problems.length > shown.length) console.error(`… and ${problems.length - shown.length} more`);
  console.error(`\nwords: ${problems.length} to put right. How: src/locales/README.md`);
  process.exit(1);
} else {
  const n = [...wanted.values()].reduce((sum, keys) => sum + keys.size, 0);
  console.log(`words: ${n} texts, each in ${LANGUAGES.length} languages besides English`);
}
