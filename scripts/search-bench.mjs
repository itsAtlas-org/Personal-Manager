// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Runs the test bench for search (#1708, `just search-bench`) and prints what it measured, beside an
// earlier run when asked to. tests/search-bench/README.md says what it does and how to read it.
//
//   just search-bench                                   every language, both pairs of models
//   just search-bench --languages en,de --models multilingual
//   just search-bench --save before                     keeps the numbers under a name
//   just search-bench --save after --against before     and shows what changed since
//   just search-bench --show after --against before     prints two runs again, measuring nothing
//
// Also: --passages 8 (how many an answer gets, 6 unless told), --no-articles (without the download from
// XQuAD), --folder (where the engine, the models and the numbers are kept).
//
// Pure Node built-ins, ESM, no dependencies.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// XQuAD (github.com/google-deepmind/xquad, CC BY-SA 4.0): 48 articles and questions about them, the same
// in every language and translated by people. Downloaded, never committed; the sums make two runs alike.
const ARTICLES =
  "https://raw.githubusercontent.com/google-deepmind/xquad/7d30520c717524000f0d9d2f9c10a069acd9d285";
const ARTICLE_SUMS = {
  en: "e4c57d1c9143aaa1c5d265ba5987a65f4e69528d2a98f29d6e75019b10344f29",
  de: "990b5d746746ed65ed4702ea5f35f99ffa4e2f1c390c07d003642acd937916f9",
  hi: "df2cce3532b37e9beb8979704b5c9a4bf874358f105395a298b89427b43b9d24",
  zh: "691d0b3359bc6b8faa8de931dfdfe21d50a65861ae348e32a0d1a0190b0c8835",
};

async function articlesIn(folder, languages) {
  mkdirSync(folder, { recursive: true });
  const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");
  for (const language of languages) {
    const file = join(folder, `${language}.json`);
    if (existsSync(file) && sum(readFileSync(file)) === ARTICLE_SUMS[language]) continue;
    const reply = await fetch(`${ARTICLES}/xquad.${language}.json`);
    if (!reply.ok) throw new Error(`XQuAD (${language}) couldn't be downloaded: ${reply.status}`);
    const bytes = Buffer.from(await reply.arrayBuffer());
    if (sum(bytes) !== ARTICLE_SUMS[language]) throw new Error(`XQuAD (${language}) has changed`);
    writeFileSync(file, bytes);
  }
  return folder;
}

const share = (list, test) => (list.length ? (100 * list.filter(test).length) / list.length : NaN);
const mean = (list) => list.reduce((sum, n) => sum + n, 0) / list.length;

/** Whether every passage the question needs is among the first `many`, or among those the answer gets. */
const within = (asked, many = asked.sent) =>
  asked.places.every((place) => place !== null && place <= many);

/** What one run of one language comes to, as rows of numbers. `threshold` is the confidence gate's. */
export function summary(run, threshold) {
  const answerable = run.asked.filter((a) => a.needs > 0);
  const unanswerable = run.asked.filter((a) => a.needs === 0);
  const row = (name, list) => ({
    name,
    questions: list.length,
    sent: share(list, (a) => within(a)),
    first20: share(list, (a) => within(a, 20)),
    // 1 when the last passage needed is first, 0.5 when it is second, 0 when it isn't found.
    place: mean(
      list.map((a) => (within(a, Infinity) ? a.needs / Math.max(a.needs, ...a.places) : 0)),
    ),
  });
  const kinds = [...new Set(answerable.map((a) => a.kind))];
  const versions = answerable.filter((a) => a.kind === "two versions");
  const above = (a) => a.old_place !== null && (a.places[0] === null || a.old_place < a.places[0]);
  return {
    rows: [
      ...kinds.map((kind) =>
        row(
          kind,
          answerable.filter((a) => a.kind === kind),
        ),
      ),
      row(
        "in PM",
        answerable.filter((a) => !a.connected),
      ),
      row(
        "in connected files",
        answerable.filter((a) => a.connected),
      ),
      row("all", answerable),
    ],
    oldAbove: versions.filter(above).length,
    versions: versions.length,
    // The gate calls a match weak below its threshold: right where nothing answers, wrong where the
    // answer was found.
    weakThoughFound: answerable.filter((a) => within(a) && a.top_score < threshold).length,
    found: answerable.filter((a) => within(a)).length,
    sureOfNothing: unanswerable.filter((a) => a.top_score >= threshold).length,
    unanswerable: unanswerable.length,
    characters: mean(run.asked.map((a) => a.characters)),
  };
}

const pair = (run) => `${run.embedder} + ${run.reranker}`;
const label = (run) => `${pair(run)}, ${run.language}`;

/** The report of `result`, with what changed since `earlier` when there is one. */
export function report(result, earlier) {
  const lines = [];
  const was = (run) => earlier?.runs.find((r) => label(r) === label(run));
  const number = (now, before, digits = 0) => {
    const text = Number.isNaN(now) ? "-" : now.toFixed(digits);
    if (before === undefined || Number.isNaN(before)) return text;
    const change = Number(now.toFixed(digits)) - Number(before.toFixed(digits));
    return change === 0 ? text : `${text} (${change > 0 ? "+" : ""}${change.toFixed(digits)})`;
  };
  const cells = (...row) =>
    row.map((cell, i) => (i ? String(cell).padStart(13) : cell.padEnd(24))).join("");
  for (const run of result.runs) {
    const now = summary(run, run.threshold);
    const old = was(run);
    const before = old && summary(old, old.threshold);
    lines.push("", label(run), `${run.files} files, ${run.passages} passages`);
    lines.push(
      cells("of 100 questions", "asked", `in the ${result.passages}`, "in first 20", "place"),
    );
    for (const row of now.rows) {
      const then = before?.rows.find((r) => r.name === row.name);
      lines.push(
        cells(
          row.name,
          row.questions,
          number(row.sent, then?.sent),
          number(row.first20, then?.first20),
          number(row.place, then?.place, 2),
        ),
      );
    }
    const of = (key, all) => `${number(now[key], before?.[key])} of ${now[all]}`;
    lines.push(`old version above the new one: ${of("oldAbove", "versions")}`);
    lines.push(`found, but called a weak match: ${of("weakThoughFound", "found")}`);
    lines.push(`no answer, but called a good match: ${of("sureOfNothing", "unanswerable")}`);
    lines.push(
      `${number(run.seconds, old?.seconds, 2)} s a question, ` +
        `${number(run.memory / 1e6, old && old.memory / 1e6)} MB of memory, ` +
        `${number(now.characters, before?.characters)} characters sent`,
    );
  }
  lines.push("", "On the disk:");
  for (const [model, size] of result.downloads) lines.push(`${number(size / 1e6)} MB  ${model}`);
  return lines.join("\n").trimStart();
}

async function main() {
  const text = { type: "string" };
  const { values: options } = parseArgs({
    options: {
      languages: text,
      models: text,
      passages: text,
      folder: text,
      save: text,
      against: text,
      show: text,
      "no-articles": { type: "boolean" },
    },
  });
  const folder = resolve(options.folder ?? join(repoRoot, "src-tauri", "target", "search-bench"));
  const numbers = (name) => join(folder, "numbers", `${name}.json`);
  const read = (name) => JSON.parse(readFileSync(numbers(name), "utf8"));
  mkdirSync(join(folder, "numbers"), { recursive: true });
  const name = options.show ?? options.save ?? "last";
  if (!options.show) {
    const env = { ...process.env, PM_BENCH_FOLDER: folder, PM_BENCH_OUT: numbers(name) };
    const languages = options.languages?.split(",") ?? Object.keys(ARTICLE_SUMS);
    env.PM_BENCH_LANGUAGES = languages.join(",");
    if (options.models) env.PM_BENCH_MODELS = options.models;
    if (options.passages) env.PM_BENCH_PASSAGES = options.passages;
    if (!options["no-articles"]) {
      env.PM_BENCH_ARTICLES = await articlesIn(join(folder, "articles"), languages);
    }
    const manifest = join(repoRoot, "src-tauri", "Cargo.toml");
    const test = ["measure_the_search", "--", "--ignored", "--nocapture"];
    const cargo = ["test", "--manifest-path", manifest, "--lib", ...test];
    execFileSync("cargo", cargo, { stdio: "inherit", env });
  }
  console.log(report(read(name), options.against && read(options.against)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
