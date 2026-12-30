// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The monthly "is the document engine behind?" check (.github/workflows/sidecar-lock-refresh.yml).
// Dependabot bumps the pins a person writes in sidecar/requirements*.txt, but not the transitive pins
// in the hash-pinned locks, so those only moved when somebody happened to run `just lock-regen`.
//
//   node scripts/sidecar-lock-drift.mjs          resolve again and list what would move. It rewrites
//                                                the locks IN PLACE: run it on a throwaway tree.
//   node scripts/sidecar-lock-drift.mjs report   open, update or close the one issue that says so.
//
// It never commits, pushes or opens a PR: a person regenerates, reads any new licence and opens one.
//
// Pure Node built-ins, ESM, no dependencies (INVARIANTS.md I-18). `resolve` needs `uv` on PATH.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { normalise, parseEntries, scan } from "./check-requirements-lock.mjs";
import { LOCKS } from "./check-sidecar-licences.mjs";
import { ddmmyyyy, realGh } from "./provider-checks/report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The wait before a release counts, the same as `cooldown` in .github/dependabot.yml. */
export const MIN_AGE_DAYS = 7;

const LABEL = "sidecar-lock-refresh";
const MARKER = "<!-- pm-sidecar-lock-refresh -->";
const WITHDRAWN = " (the locked release is withdrawn)";
// The issue is public and the resolving job has read the web, so only this shape is ever posted.
const CHANGE =
  /^[A-Za-z0-9._-]{1,80}: [A-Za-z0-9.+!, ]{1,120} -> [A-Za-z0-9.+!, ]{1,120}( \(the locked release is withdrawn\))?$/;

function versionsByName(lockTexts) {
  const out = new Map();
  for (const { name, version } of lockTexts.flatMap(parseEntries)) {
    const key = normalise(name);
    if (!out.has(key)) out.set(key, new Set());
    out.get(key).add(version);
  }
  return out;
}

const compareVersions = (a, b) => a.localeCompare(b, "en", { numeric: true });

/**
 * Why a fresh resolution might pass over a locked release, from PyPI's record of it (null when PyPI
 * no longer has it): "withdrawn" (deleted or yanked), "waiting" (first uploaded inside the wait) or
 * "current" (neither).
 */
export function standing(release, now = new Date()) {
  if (!release?.urls.length || release.info.yanked) return "withdrawn";
  const first = Math.min(...release.urls.map((f) => Date.parse(f.upload_time_iso_8601)));
  return now.getTime() - first < MIN_AGE_DAYS * 86_400_000 ? "waiting" : "current";
}

/** `standing` of one locked release. Any other answer from PyPI fails the run. */
async function pypiStanding(name, version) {
  const url = `https://pypi.org/pypi/${name}/${encodeURIComponent(version)}/json`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return standing(null);
  if (!res.ok) throw new Error(`PyPI answered ${res.status} for ${name} ${version}`);
  return standing(await res.json());
}

/**
 * One line per package the fresh resolution would move. A move that is only DOWNWARDS is left out
 * when every locked release it steps back from is merely younger than the wait: PM is not behind.
 * uv also steps back from a yanked or deleted release, and that one has to be said.
 */
export async function driftLines(before, after, standingOf = pypiStanding) {
  const old = versionsByName(before);
  const fresh = versionsByName(after);
  const lines = [];
  for (const name of [...new Set([...old.keys(), ...fresh.keys()])].sort()) {
    const was = old.get(name) ?? new Set();
    const now = fresh.get(name) ?? new Set();
    const gone = [...was].filter((v) => !now.has(v));
    const added = [...now].filter((v) => !was.has(v));
    if (!gone.length && !added.length) continue;
    const downgrade =
      gone.length > 0 &&
      added.length > 0 &&
      added.every((a) => gone.every((g) => compareVersions(a, g) < 0));
    let note = "";
    if (downgrade) {
      const states = await Promise.all(gone.map((v) => standingOf(name, v)));
      if (states.every((s) => s === "waiting")) continue;
      if (states.includes("withdrawn")) note = WITHDRAWN;
    }
    lines.push(`${name}: ${gone.join(", ") || "none"} -> ${added.join(", ") || "none"}${note}`);
  }
  return lines;
}

/** Regenerate the locks as `PM_LOCK_MIN_AGE_DAYS=7 just lock-regen` would, and compare. */
async function resolve() {
  const read = () => LOCKS.map((p) => readFileSync(join(ROOT, p), "utf8"));
  const before = read();
  execFileSync(process.execPath, ["scripts/regen-sidecar-locks.mjs"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, PM_LOCK_MIN_AGE_DAYS: String(MIN_AGE_DAYS), PM_LOCK_KEEP: "" },
  });
  // The gate's own floors: a resolution that came out empty or unhashed is a failure, not "clear".
  const { failures } = scan(ROOT);
  if (failures.length) throw new Error(`the fresh locks are not sound:\n${failures.join("\n")}`);
  const changes = await driftLines(before, read());
  console.log(changes.length ? changes.join("\n") : "Nothing is out of date.");
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `changes=${JSON.stringify(changes)}\n`);
  }
}

/** The resolving job's output, or a throw: not knowing is never read as "clear". */
export function parseChanges(text) {
  const list = JSON.parse(text || "null");
  if (!Array.isArray(list) || !list.every((l) => typeof l === "string" && CHANGE.test(l))) {
    throw new Error("sidecar-lock-drift: the list of changes is missing or malformed");
  }
  return list;
}

function issueBody(changes, fingerprint, date) {
  return [
    MARKER,
    fingerprint,
    `The monthly check resolved the document engine's and the speech engine's locks again and found that packages Dependabot does not watch would now move. Releases younger than ${MIN_AGE_DAYS} days are left out. Checked ${date} (UTC).`,
    "",
    "### What would change",
    ...changes.map((c) => `- ${c}`),
    "",
    "### To take them in",
    `On a branch, run \`PM_LOCK_MIN_AGE_DAYS=${MIN_AGE_DAYS} just lock-regen\`, read anything it flags in \`sidecar/licences.json\`, and open a PR that closes this issue.`,
    "",
    "This issue is opened and closed by `.github/workflows/sidecar-lock-refresh.yml`. It closes itself when a later run finds nothing out of date, and a run that cannot finish leaves it alone.",
  ].join("\n");
}

/** Bring the one issue in line with what the resolving job found. Returns what it did. */
export function report({ env, gh, now = new Date() }) {
  const repo = env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("sidecar-lock-drift: GITHUB_REPOSITORY is not set");
  const changes = parseChanges(env.CHANGES);
  const date = ddmmyyyy(now);
  // By label, which only somebody with write access can set, then by the body's marker.
  const open = JSON.parse(
    gh(["api", `repos/${repo}/issues?labels=${LABEL}&state=open&per_page=5`]),
  ).find((i) => !i.pull_request && i.body?.includes(MARKER));
  const onIssue = (verb, args, input) =>
    gh(["issue", verb, String(open.number), "--repo", repo, ...args], input && { input });
  const comment = (text) => onIssue("comment", ["--body-file", "-"], text);

  if (!changes.length) {
    if (!open) return "clear (no issue open)";
    comment(`Nothing is out of date as of ${date}.`);
    onIssue("close", ["--reason", "completed"]);
    return "clear (issue closed)";
  }
  const fingerprint = `<!-- fp:${createHash("sha256").update(changes.join("\n")).digest("hex")} -->`;
  const body = issueBody(changes, fingerprint, date);
  if (open) {
    if (open.body.includes(fingerprint)) return "issue already open, unchanged";
    onIssue("edit", ["--body-file", "-"], body);
    comment(`Changed as of ${date}: the list in the description is current.`);
    return "issue updated";
  }
  const about = ["--description", "Opened by the monthly document engine check"];
  gh(["label", "create", LABEL, "--repo", repo, "--force", "--color", "5319e7", ...about]);
  gh(
    [
      ...["issue", "create", "--repo", repo, "--body-file", "-"],
      ...["--title", "Document engine: newer packages to take in"],
      ...["--assignee", "BBYU26", "--label", LABEL],
    ],
    { input: body },
  );
  return "issue opened";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "report") console.log(report({ env: process.env, gh: realGh }));
  else await resolve();
}
