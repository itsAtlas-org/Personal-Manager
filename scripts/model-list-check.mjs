// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The weekly look at PM's list of local models (.github/workflows/model-list-check.yml, #447).
//
//   node scripts/model-list-check.mjs          build the list again and say what would differ, and name
//                                              new models people download a lot. It rewrites the list IN
//                                              PLACE: run it on a throwaway tree.
//   node scripts/model-list-check.mjs report   open, update or close the one issue that says so.
//
// It never commits, pushes or opens a pull request: a person decides which models PM offers. A run
// that can't finish goes red and leaves the issue alone, so a bad day at Hugging Face never reads as
// "nothing changed", and never takes a model out.
//
// Pure Node built-ins, ESM, no dependencies (INVARIANTS.md I-18). The generator it starts needs `npm ci`.

import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { keepOneIssue } from "./one-issue.mjs";
import { ddmmyyyy, realGh } from "./provider-checks/report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LIST = "src-tauri/local_models.json";
const LEDGER = "src-tauri/model_licences.json";

/** The generator's own exit code for "a person has to read a licence first" (its `EXIT_LICENCE`). */
export const EXIT_LICENCE = 3;
/** After this many days without a person looking for new models, the issue says so. */
export const LOOK_AGAIN_DAYS = 60;
/** Who converts models into files Ollama can fetch, as in the list today. */
const MAKERS = ["bartowski", "unsloth", "ggml-org"];
/** Downloads in the last month before a new model is worth a person's time. */
const MIN_DOWNLOADS = 50_000;
const MAX_NEW = 10;

const LABEL = "model-list-check";
const MARKER = "<!-- pm-model-list-check -->";

/** What can differ about a model in the list, in the words the issue uses. */
const PARTS = {
  quants: "file sizes or downloads",
  licence: "licence",
  projector_gb: "the size of its picture part",
  kv_cache: "memory for the conversation",
  context_length: "context length",
  parameters_b: "parameter count",
  active_parameters_b: "parameter count",
};

// The issue is public and the job that looks has read the web, so only these shapes are ever posted.
const REPO = /^[A-Za-z0-9_.-]{1,60}\/[A-Za-z0-9_.-]{1,100}$/;
const LICENCE = /^[a-z0-9.-]{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What building the list again changed: `{ repo, what }`, `what` from a fixed list of words. */
export function differences(before, after) {
  const was = new Map(before.map((e) => [e.repo, e]));
  const now = new Map(after.map((e) => [e.repo, e]));
  const out = [];
  for (const repo of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const a = was.get(repo);
    const b = now.get(repo);
    if (!b) out.push({ repo, what: ["no longer qualifies"] });
    else if (!a) out.push({ repo, what: ["now qualifies"] });
    else {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
      const moved = keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
      if (moved.length) {
        out.push({ repo, what: [...new Set(moved.map((k) => PARTS[k] ?? "other facts"))].sort() });
      }
    }
  }
  return out;
}

const plainName = (repo) =>
  repo
    .split("/")
    .pop()
    .replace(/-GGUF$/i, "")
    .toLowerCase();

/**
 * New models worth a person's look, the most downloaded first: made since somebody last looked, of a
 * size a home computer could run, for text, and not a changed copy of another model. One line for
 * each model, however many people converted it.
 */
export function newcomers(models, ledger) {
  const have = new Set(Object.keys(ledger.models).map(plainName));
  const best = new Map();
  for (const m of models) {
    const params = Number(m.gguf?.total) / 1e9;
    const name = plainName(m.id ?? "");
    const fits =
      REPO.test(m.id ?? "") &&
      params >= 0.3 &&
      params <= 130 &&
      m.downloads >= MIN_DOWNLOADS &&
      (m.createdAt ?? "").slice(0, 10) >= ledger.looked.on &&
      [undefined, null, "text-generation", "image-text-to-text", "any-to-any"].includes(
        m.pipeline_tag,
      ) &&
      !/abliterat|uncensored|heretic|unbound|embed|rerank|-ocr|-tts|-asr|image|video/i.test(name);
    if (!fits || have.has(name)) continue;
    const row = {
      repo: m.id,
      billions: Math.round(params * 10) / 10,
      context: Number(m.gguf.context_length) || 0,
      licence: LICENCE.test(m.cardData?.license ?? "") ? m.cardData.license : "unknown",
      downloads: m.downloads,
      since: m.createdAt.slice(0, 10),
    };
    if (!best.has(name) || best.get(name).downloads < row.downloads) best.set(name, row);
  }
  return [...best.values()].sort((a, b) => b.downloads - a.downloads).slice(0, MAX_NEW);
}

/** The day somebody last looked, when that is more than `LOOK_AGAIN_DAYS` ago, or null. */
export function lookedTooLongAgo(ledger, now = new Date()) {
  const days = (now.getTime() - Date.parse(ledger.looked.on)) / 86_400_000;
  return days > LOOK_AGAIN_DAYS ? ledger.looked.on : null;
}

async function popular(author) {
  const fields = ["gguf", "createdAt", "downloads", "pipeline_tag", "cardData"];
  const query = fields.map((f) => `expand[]=${f}`).join("&");
  const url = `https://huggingface.co/api/models?author=${author}&library=gguf&sort=downloads&limit=100&${query}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "pm-model-list-check" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Hugging Face answered ${res.status} for ${author}`);
  return res.json();
}

async function look() {
  const read = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
  const ledger = read(LEDGER);
  const before = read(LIST).entries;
  const models = (await Promise.all(MAKERS.map(popular))).flat();
  const run = spawnSync(process.execPath, ["scripts/generate-local-catalog.mjs"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (run.status !== 0 && run.status !== EXIT_LICENCE) {
    throw new Error(`the list could not be built again (exit code ${run.status})`);
  }
  const found = {
    changed: differences(before, read(LIST).entries),
    licences: Object.entries(read(LEDGER).models)
      .filter(([, row]) => !row.licence)
      .map(([repo]) => repo),
    newcomers: newcomers(models, ledger),
    looked: lookedTooLongAgo(ledger),
  };
  console.log(JSON.stringify(found, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `found=${JSON.stringify(found)}\n`);
  }
}

/** The looking job's output, or a throw: not knowing is never read as "nothing changed". */
export function parseFound(text) {
  const f = JSON.parse(text || "null");
  const words = new Set([
    ...Object.values(PARTS),
    "no longer qualifies",
    "now qualifies",
    "other facts",
  ]);
  const number = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const sound =
    f &&
    [f.changed, f.licences, f.newcomers].every(Array.isArray) &&
    f.changed.every((c) => REPO.test(c.repo) && c.what.every((w) => words.has(w))) &&
    f.licences.every((r) => REPO.test(r)) &&
    f.newcomers.every(
      (n) =>
        REPO.test(n.repo) &&
        LICENCE.test(n.licence) &&
        DAY.test(n.since) &&
        [n.billions, n.context, n.downloads].every(number),
    ) &&
    (f.looked === null || DAY.test(f.looked));
  if (!sound) throw new Error("model-list-check: what was found is missing or malformed");
  return f;
}

const link = (repo) => `[${repo}](https://huggingface.co/${repo})`;

function issueBody(f, fingerprint, date) {
  const part = (title, lines) => (lines.length ? [`### ${title}`, ...lines, ""] : []);
  const thousands = (n) => `${Math.round(n / 1000).toLocaleString("en")},000`;
  return [
    MARKER,
    fingerprint,
    `The weekly look at the local models PM offers found something for a person to decide. Checked ${date} (UTC).`,
    "",
    ...part(
      "Models in the list that changed",
      f.changed.map((c) => `- ${link(c.repo)}: ${c.what.join(", ")}`),
    ),
    ...part(
      "Licences somebody has to read again",
      f.licences.map((r) => `- ${link(r)}`),
    ),
    ...part(
      "New models people download a lot",
      f.newcomers.map(
        (n) =>
          `- ${link(n.repo)}: ${n.billions} billion parameters, ${Math.round(n.context / 1024)}k context, licence \`${n.licence}\`, about ${thousands(n.downloads)} downloads in a month, there since ${n.since}`,
      ),
    ),
    ...part(
      "Time to look for better models",
      f.looked ? [`- Nobody has gone through the new models since ${f.looked}.`] : [],
    ),
    "### To settle it",
    "- Run `just generate-local-catalog` on a branch for what changed, and read any licence it asks about.",
    `- To add a model, give it a row in \`${LEDGER}\` first. Note which older one it replaces, if it does.`,
    `- After looking through the new ones, set \`looked.on\` there to that day, and say why one was left out. They are then not named again.`,
    "",
    "This issue is opened and closed by `.github/workflows/model-list-check.yml`. It closes itself when a later run finds nothing, and a run that can't finish leaves it alone.",
  ].join("\n");
}

/** Bring the one issue in line with what the looking job found. Returns what it did. */
export function report({ env, gh, now = new Date() }) {
  const f = parseFound(env.FOUND);
  const date = ddmmyyyy(now);
  return keepOneIssue({
    env,
    gh,
    label: LABEL,
    marker: MARKER,
    title: "Local models: something to decide about the list",
    description: "Opened by the weekly look at the local models",
    // Download figures move every day, so they are no news by themselves.
    found: [
      ...f.changed.map((c) => `${c.repo}: ${c.what.join(", ")}`),
      ...f.licences.map((r) => `licence ${r}`),
      ...f.newcomers.map((n) => `new ${n.repo}`).sort(),
      ...(f.looked ? [`looked ${f.looked}`] : []),
    ],
    body: (fingerprint) => issueBody(f, fingerprint, date),
    clear: `Nothing to decide as of ${date}.`,
    changed: `Changed as of ${date}: the description is current.`,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "report") console.log(report({ env: process.env, gh: realGh }));
  else await look();
}
