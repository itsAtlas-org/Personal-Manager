// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which of the slow CI jobs does this pull request need?
//
// WHY. Every pull request bumps PM's version, and that edits package.json, both lockfiles,
// tauri.conf.json and Cargo.toml. So a `paths:` filter naming those files matches every pull request:
// the Linux and macOS installers were built (17 and 43 minutes) for changes that could not affect
// them, and the macOS ones queued for the five Mac runners the whole organisation shares. `paths:`
// sees file names only. This reads the files, and leaves PM's own version number out.
//
// HOW IT ASKS. On a pull request GitHub checks out a merge commit whose first parent is the base, so
// `HEAD^1..HEAD` is exactly what the pull request adds, also for one stacked on another. It needs
// `fetch-depth: 2`.
//
// IT FAILS TOWARDS RUNNING. Not a pull request, no second commit, a file it cannot parse: the answer is
// "run". And the jobs run when this one did not succeed (`needs.changed.result != 'success'`).
//
// Usage (in a workflow step): node scripts/ci-changed.mjs linux-bundle macos-bundle rust-os
// It writes one `<name>=true|false` line for each to $GITHUB_OUTPUT and says why on stdout.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Every pull request that prepares a release changes this, and seldom another. That one runs everything:
 * it is the last look before a tag, and its own changes are a version number and some words.
 */
const RELEASE = ".github/RELEASE_NOTES.md";

/** What every installer is made from. An entry ending in "/" is a folder. */
const PACKAGING = [
  RELEASE,
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "src-tauri/build.rs",
  "src-tauri/tauri.conf.json",
  "src-tauri/icons/",
  "src-tauri/capabilities/",
  ".cargo/",
  "rust-toolchain.toml",
  "package.json",
  "package-lock.json",
  "scripts/fetch-python.mjs",
  "scripts/ci-changed.mjs",
];

export const LANES = {
  "linux-bundle": [
    ...PACKAGING,
    "src-tauri/tauri.linux.conf.json",
    "src-tauri/linux/",
    "scripts/bundle-rpm.mjs",
    "scripts/smoke-bundled-python.sh",
    ".github/workflows/linux-bundle-dryrun.yml",
  ],
  "macos-bundle": [
    ...PACKAGING,
    "src-tauri/tauri.macos.conf.json",
    "src-tauri/Entitlements.plist",
    "src-tauri/Info.plist",
    "scripts/check-macos-bundle.sh",
    ".github/workflows/macos-bundle-dryrun.yml",
  ],
  // The Windows and macOS compile, lint and test jobs, which run on main after every merge. This is which
  // pull requests get them before it: those that move a dependency, or touch the parts that do different
  // things on each system. `namesASystem` adds the ones that change a line meant for one of the two.
  "rust-os": [
    RELEASE,
    "src-tauri/Cargo.toml",
    "src-tauri/Cargo.lock",
    "src-tauri/build.rs",
    "src-tauri/src/vault/",
    "src-tauri/src/secrets.rs",
    "src-tauri/src/secrets/",
    "src-tauri/src/sidecar_sandbox.rs",
    "src-tauri/src/sidecar_sandbox_macos.rs",
    "src-tauri/src/speech/",
    "sidecar/pm_voice.py",
    "sidecar/requirements-voice.lock",
    ".cargo/",
    "rust-toolchain.toml",
    "scripts/fetch-python.mjs",
    "scripts/ci-changed.mjs",
    ".github/workflows/rust-os.yml",
  ],
};

/** Files the installers carry: what is in them cannot break a build, but one that is gone or renamed does. */
const CARRIED = ["sidecar/", "LICENCE.txt"];

/** Only the numbers. A change from `-alpha` to `-beta` or to none changes how the rpm is labelled. */
const digits = (version) => String(version).replace(/^\d+\.\d+\.\d+/, "0.0.0");

const json = (text, edit) => {
  const parsed = JSON.parse(text);
  edit(parsed);
  return JSON.stringify(parsed);
};

/** The files that carry PM's version, each with a way to read it without the number. */
const WITHOUT_VERSION = {
  "package.json": (text) => json(text, (j) => (j.version = digits(j.version))),
  "src-tauri/tauri.conf.json": (text) => json(text, (j) => (j.version = digits(j.version))),
  "package-lock.json": (text) =>
    json(text, (j) => {
      j.version = digits(j.version);
      j.packages[""].version = digits(j.packages[""].version);
    }),
  "src-tauri/Cargo.toml": (text) =>
    text.replace(/(^\[package\]\nname = "pm"\nversion = ")([^"]+)/m, (_, a, v) => a + digits(v)),
  "src-tauri/Cargo.lock": (text) =>
    text.replace(
      /(^\[\[package\]\]\nname = "pm"\nversion = ")([^"]+)/m,
      (_, a, v) => a + digits(v),
    ),
};

/** Whether a file that carries PM's version changed in anything else. Unreadable counts as changed. */
export function changedBeyondVersion(path, before, after) {
  const read = WITHOUT_VERSION[path];
  if (!read) return before !== after;
  const lf = (text) => text.replace(/\r\n/g, "\n");
  try {
    return read(lf(before)) !== read(lf(after));
  } catch {
    return true;
  }
}

const SYSTEM_LINE = /\bcfg!?\s*[([].*\b(windows|macos)\b|\bwindows_sys\b/;

/**
 * Whether a Rust file's lines that are for Windows or macOS alone differ (`#[cfg(windows)]` and the like).
 * It sees such code arrive, go or get another condition, not an edit inside it: main sees that one.
 */
export function namesASystem(before, after) {
  const lines = (text) => text.split("\n").filter((line) => SYSTEM_LINE.test(line));
  return lines(before).join("\n") !== lines(after).join("\n");
}

const matches = (path, entries) =>
  entries.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry));

/**
 * The files that make a lane run, out of `changes` (`{ status, path }`, status as git prints it).
 * `sidesOf({ status, path })` gives a file's `[before, after]`, "" for the side it isn't on; it is asked
 * only about the files whose content decides.
 */
export function reasons(lane, changes, sidesOf) {
  const entries = LANES[lane];
  if (!entries) throw new Error(`no such lane: ${lane} (${Object.keys(LANES).join(", ")})`);
  return changes
    .filter((change) => {
      const { status, path } = change;
      if (lane.endsWith("-bundle") && status !== "M" && matches(path, CARRIED)) return true;
      if (matches(path, entries)) {
        if (status !== "M" || !(path in WITHOUT_VERSION)) return true;
        return changedBeyondVersion(path, ...sidesOf(change));
      }
      if (lane !== "rust-os" || !/^src-tauri\/.*\.rs$/.test(path)) return false;
      return namesASystem(...sidesOf(change));
    })
    .map(({ path }) => path);
}

/** `git diff --name-status -z --no-renames` as `{ status, path }`. */
export function parseChanges(raw) {
  const parts = raw.split("\0").filter(Boolean);
  if (parts.length % 2) throw new Error("git's list of changes has an odd number of parts");
  const changes = [];
  for (let i = 0; i < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] });
  return changes;
}

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

function answers(lanes, event) {
  if (event !== "pull_request") {
    return lanes.map((lane) => ({ lane, run: true, why: `a ${event || "local"} run` }));
  }
  const changes = parseChanges(
    git("diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD"),
  );
  const sidesOf = ({ status, path }) => [
    status === "A" ? "" : git("show", `HEAD^1:${path}`),
    status === "D" ? "" : git("show", `HEAD:${path}`),
  ];
  return lanes.map((lane) => {
    const because = reasons(lane, changes, sidesOf);
    const more = because.length > 5 ? ` and ${because.length - 5} more` : "";
    return {
      lane,
      run: because.length > 0,
      why: because.length
        ? because.slice(0, 5).join(", ") + more
        : `none of the ${changes.length} changed files bears on it, apart from PM's version`,
    };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lanes = process.argv.slice(2);
  for (const lane of lanes) reasons(lane, [], () => []); // a misspelt lane stops here
  let result;
  try {
    result = answers(lanes, process.env.GITHUB_EVENT_NAME);
  } catch (error) {
    result = lanes.map((lane) => ({ lane, run: true, why: `could not tell: ${error.message}` }));
  }
  for (const { lane, run, why } of result) {
    console.log(`${run ? "run " : "skip"}  ${lane}: ${why}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lane}=${run}\n`);
  }
}
