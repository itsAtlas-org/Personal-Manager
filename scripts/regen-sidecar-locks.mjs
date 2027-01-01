// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Regenerates the sidecar's hash-pinned dependency locks. NOT part of `just check` — it
// reaches the network and rewrites generated files. Run it (`just lock-regen`) whenever
// sidecar/requirements.txt or the optional pins in sidecar.rs change, then commit the result;
// `just check-requirements-lock` is what fails if you forget.
//
// Needs `uv` on PATH. uv rather than pip-tools for one reason that decided the whole shape of
// this: `--universal` resolves across every platform AND every Python version at once, emitting
// environment markers where the resolution forks. One file therefore covers Windows, macOS and
// Linux and every CPython from MIN_PYTHON upwards — which matters because MIN_PYTHON is 3.12 and
// macOS prefers a system interpreter over PM's downloaded 3.12, so the real deployed range is
// much wider than "the version we ship".
//
// Run from the repo root: uv writes `# via -r sidecar/requirements.txt` annotations using the
// path it was given, so a relative path is what keeps the committed file machine-independent.
// The optional components are fed on STDIN instead — their pins live in Rust, not in a file uv
// could name, and stdin leaves no path in the output at all.
//
// `PM_LOCK_KEEP=1 just lock-regen` resolves with the committed locks as PREFERENCES (uv keeps a
// version an `--output-file` already holds unless an input forces it to move), for a change that
// moves packages between locks, or drops a component, rather than upgrading them. Without it every
// regen also takes whatever upstream released since the last one, which is right for a Dependabot
// batch and wrong for a move: taking the old speech engine out of the base install that way would
// have upgraded some thirty unrelated packages, majors among them, for every user. A new lock
// prefers what the base lock held, so a package that moves out of the base keeps its version and
// an installed copy stays valid.
//
// `PM_LOCK_MIN_AGE_DAYS=7 just lock-regen` takes no release uploaded in the last 7 days, the same
// wait .github/dependabot.yml gives its proposals. The cut decides VERSIONS only: each lock is then
// hashed by a second, uncut resolution (see `withHashesFrom`). The monthly check
// (scripts/sidecar-lock-drift.mjs) resolves this way, so its advice is to regenerate this way too.
// So is a weekly Dependabot sidecar batch, which edits requirements*.txt and not the locks; add
// `PM_LOCK_KEEP=1` when only the bumped pins, and what they force, should move.
// An aged run, even with it, also steps back a locked release younger than 7 days, such as a security
// fix taken early: uv ignores a preference the cut excludes. Check the lock diff for downgrades.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { normalise, parseEntries, parseRequirements } from "./check-requirements-lock.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SIDECAR_RS = "src-tauri/src/sidecar.rs";
const BASE_INPUT = "sidecar/requirements.txt";
const BASE_OVERRIDE = "sidecar/requirements-override.txt";
const BASE_LOCK = "sidecar/requirements.lock";
const VOICE_INPUT = "sidecar/requirements-voice.txt";
const VOICE_LOCK = "sidecar/requirements-voice.lock";

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// CRLF is normalised away before hashing, and check-requirements-lock.mjs does the same.
// `.gitattributes` pins the repo to `eol=lf`, but a Windows working copy can hold CRLF — hashing
// raw bytes stamps a digest only this machine can reproduce, and the gate then fails on every Linux
// runner while passing here.
const sha256 = (text) =>
  createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");

/** The `MIN_PYTHON` floor, read from Rust so the lock can never target a version PM won't use. */
export function pythonFloor(rustSource) {
  const m = rustSource.match(/const MIN_PYTHON:\s*\(u32,\s*u32\)\s*=\s*\((\d+),\s*(\d+)\)/);
  if (!m) throw new Error(`could not find MIN_PYTHON in ${SIDECAR_RS}`);
  return `${m[1]}.${m[2]}`;
}

/** The optional components' pins, read from Rust — the source of truth for each (L-6). */
export function optionalPins(rustSource) {
  const ocr = rustSource.match(/const OPTIONAL_OCR_PINS:\s*&\[&str\]\s*=\s*&\[([^\]]+)\]/);
  if (!ocr) throw new Error(`could not find the optional pins in ${SIDECAR_RS}`);
  const list = (m) => [...m[1].matchAll(/"([^"]+)"/g)].map((p) => p[1]);
  return {
    ocr: list(ocr),
  };
}

// The wording below is part of every lock's BYTES, and the base lock's hash is each venv's `.ready`
// marker: reword it (even the stale "scipy for t-SNE") and every installed PM rebuilds its document
// engine. Leave it until the base lock has to move for another reason.
function header(lines) {
  return [
    "# PM sidecar dependency lock - GENERATED, DO NOT EDIT BY HAND.",
    "#",
    "# Regenerate with `just lock-regen` (needs `uv` on PATH) and commit the result.",
    "# `just requirements-lock` fails if this file drifts from the inputs stamped below. It runs in",
    "# check-fast, in pr.yml's hygiene job and in release.yml's guards job, so a stale lock blocks a",
    "# merge AND a release.",
    "#",
    "# Every entry is pinned with `==` and carries the SHA-256 of every artifact PyPI publishes for",
    "# that version, and the sidecar installs with `--require-hashes`: an artifact whose digest does",
    "# not match is refused rather than executed. Before this file existed only the top-level packages",
    "# were pinned, and every transitive dependency was whatever PyPI served on the day a user first",
    "# ran PM - in the one process that opens untrusted PDFs, documents and images.",
    "#",
    "# Universal resolution: ONE file covers Windows, macOS and Linux and every CPython from the",
    "# MIN_PYTHON floor upwards, with environment markers where the resolution forks by interpreter",
    "# (numpy, and scipy for t-SNE) or by platform (colorama, magika, tzdata, hf-xet).",
    "#",
    "# The base lock is also resolved with sidecar/requirements-override.txt, which lifts a declared",
    "# bound in one dependency's metadata (that file says which, and why), so every install of these",
    "# locks passes `--no-deps`: pip would otherwise re-apply the bound and refuse the lock.",
    "#",
    ...lines,
    "",
  ].join("\n");
}

/** The speech engine's lock says what it is itself: none of the text above is about it. */
function voiceHeader(lines) {
  return [
    "# PM speech engine dependency lock - GENERATED, DO NOT EDIT BY HAND.",
    "#",
    "# Regenerate with `just lock-regen` (needs `uv` on PATH) and commit the result.",
    "# `just requirements-lock` fails if this file drifts from the input stamped below.",
    "#",
    "# Installed with `--require-hashes` into a virtual environment of its own, so it is not resolved",
    "# against the document engine's lock. One file covers Windows, macOS and Linux and every CPython",
    "# from the MIN_PYTHON floor upwards.",
    "#",
    ...lines,
    "",
  ].join("\n");
}

/**
 * What a lock is resolved with as preferences in keep mode (see the header): its own committed
 * text, or for a lock that doesn't exist yet the committed base lock, which is where every package
 * a new optional lock takes over used to live. `committed` maps a path to its text, or null.
 */
export function preferenceFor(path, committed) {
  return committed[path] ?? committed[BASE_LOCK] ?? null;
}

/**
 * The uv arguments for `PM_LOCK_MIN_AGE_DAYS` (none when it is unset). The pins a person wrote
 * (`exact`) are exempt: each names one version, so the wait cannot let anything newer in through
 * them, and without the exemption a pin moved within the week (a security fix) would not resolve.
 */
export function ageArgs(days, exact, now = new Date()) {
  if (!days) return [];
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`PM_LOCK_MIN_AGE_DAYS must be a whole number of days, not "${days}"`);
  }
  const cutoff = new Date(now.getTime() - n * 86_400_000).toISOString();
  return [
    "--exclude-newer",
    cutoff,
    ...exact.flatMap((name) => ["--exclude-newer-package", `${name}=${now.toISOString()}`]),
  ];
}

/**
 * `body` with each entry's hashes replaced by those `full`, an uncut resolution of the same pins,
 * carries. `--exclude-newer` filters single FILES, not releases: a release uploaded across the
 * cutoff is still picked, but its later wheels get no hash, `--require-hashes` then refuses them on
 * that platform, and a later keep-mode run carries the short list forward.
 */
export function withHashesFrom(body, full) {
  const key = (name, version) => `${normalise(name)}==${version}`;
  const hashes = new Map(parseEntries(full).map((e) => [key(e.name, e.version), e.hashes]));
  return body.replace(
    /^([A-Za-z0-9._-]+)==([^\s;\\]+)(.*) \\\n(?:[ \t]+--hash=.*\n)+/gm,
    (_, name, version, rest) => {
      const all = hashes.get(key(name, version));
      if (!all?.length) throw new Error(`no uncut hashes for ${name}==${version}`);
      const lines = all.map((h) => `    --hash=sha256:${h}`).join(" \\\n");
      return `${name}==${version}${rest} \\\n${lines}\n`;
    },
  );
}

const UV = ["pip", "compile", "--universal", "--generate-hashes", "--no-header"];

/** uv's output. It emits CRLF on Windows and `.gitattributes` pins the tree to LF, so normalise
 *  here rather than leaving a file that reports as modified when it is checked out elsewhere. */
function uv(args, input) {
  const out = execFileSync("uv", args, {
    cwd: ROOT,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.replace(/\r\n/g, "\n").replace(/^\n+/, "");
}

function compile({ label, args, age, floor, stdin, stamps, prefer, head = header }) {
  process.stderr.write(`lock-regen: resolving ${label} ...\n`);
  // uv reads preferences only from its `--output-file`, so keep mode hands it a scratch copy; the
  // result is still taken from stdout, and the copy is thrown away.
  const scratch = prefer ? mkdtempSync(join(tmpdir(), "pm-lock-")) : null;
  const outArgs = [];
  if (scratch) {
    const file = join(scratch, "prefer.txt");
    writeFileSync(file, prefer);
    outArgs.push("--output-file", file);
  }
  let body;
  try {
    body = uv([...args, ...age, ...outArgs], stdin);
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  if (age.length) {
    // The same pins again with no cutoff and no preferences, for the whole list of hashes.
    const pinned = parseEntries(body).map(
      (e) => `${e.name}==${e.version}${e.marker && ` ; ${e.marker}`}\n`,
    );
    const only = ["--no-deps", "--no-annotate", "--python-version", floor, "-"];
    body = withHashesFrom(body, uv([...UV, ...only], pinned.join("")));
  }
  return head(stamps) + body;
}

function main() {
  const rust = read(SIDECAR_RS);
  const floor = pythonFloor(rust);
  const pins = optionalPins(rust);
  const baseInputHash = sha256(read(BASE_INPUT));
  const overrideHash = sha256(read(BASE_OVERRIDE));
  const optionalLocks = ["ocr"].map((n) => `sidecar/requirements-${n}.lock`);
  // Read before anything is rewritten: the base lock is about to change under the optional ones.
  const keep = process.env.PM_LOCK_KEEP === "1";
  const committed = Object.fromEntries(
    [BASE_LOCK, ...optionalLocks, VOICE_LOCK].map((p) => [
      p,
      existsSync(join(ROOT, p)) ? read(p) : null,
    ]),
  );
  if (keep) process.stderr.write("lock-regen: keep mode, the committed locks are preferences\n");
  const prefer = (path) => (keep ? preferenceFor(path, committed) : null);
  const exact = parseRequirements(
    [read(BASE_INPUT), read(VOICE_INPUT), ...Object.values(pins).flat()].join("\n"),
  );
  const age = ageArgs(
    process.env.PM_LOCK_MIN_AGE_DAYS,
    exact.map((p) => p.name),
  );

  // `--override` on the base compile only: it lifts a dependency's declared bound (see that
  // file's header). The optional locks inherit the result through the
  // base-lock constraint below rather than taking the override themselves.
  const base = compile({
    label: BASE_LOCK,
    args: [...UV, BASE_INPUT, "--override", BASE_OVERRIDE, "--python-version", floor],
    age,
    floor,
    stamps: [
      "# pm-lock: 1",
      `# pm-python-floor: ${floor}`,
      `# pm-input: ${BASE_INPUT}@sha256:${baseInputHash}`,
      `# pm-override: ${BASE_OVERRIDE}@sha256:${overrideHash}`,
    ],
    prefer: prefer(BASE_LOCK),
  });
  writeFileSync(join(ROOT, BASE_LOCK), base);

  // The optional locks resolve AGAINST the base lock. Without that constraint an on-demand
  // install could move a package the base venv already depends on — pip would happily swap the
  // numpy that fastembed and onnxruntime are running on, mid-session.
  const baseLockHash = sha256(base);
  const optionalInputHash = sha256(read("sidecar/requirements-optional.txt"));
  for (const [name, list] of [["ocr", pins.ocr]]) {
    const out = `sidecar/requirements-${name}.lock`;
    const body = compile({
      label: out,
      // `--no-deps`: what PM runs of these packages needs nothing that isn't in the base lock.
      // rapidocr is here for the models in its wheel, and would bring OpenCV (see sidecar.rs,
      // OPTIONAL_OCR_PINS). A new pin that does need a package has to pin that too.
      args: [...UV, "-", "--no-deps", "--python-version", floor, "--constraint", BASE_LOCK],
      age,
      floor,
      stdin: list.join("\n") + "\n",
      stamps: [
        "# pm-lock: 1",
        `# pm-python-floor: ${floor}`,
        `# pm-input: sidecar/requirements-optional.txt@sha256:${optionalInputHash}`,
        `# pm-constraint: ${BASE_LOCK}@sha256:${baseLockHash}`,
        `# pm-pins: ${list.join(" ")}`,
      ],
      prefer: prefer(out),
    });
    writeFileSync(join(ROOT, out), body);
  }

  // The speech engine has a venv of its own, so its lock takes no constraint from the base lock.
  const voice = compile({
    label: VOICE_LOCK,
    args: [...UV, VOICE_INPUT, "--python-version", floor],
    age,
    floor,
    stamps: [
      "# pm-lock: 1",
      `# pm-python-floor: ${floor}`,
      `# pm-input: ${VOICE_INPUT}@sha256:${sha256(read(VOICE_INPUT))}`,
    ],
    // Its own committed text only: the base lock is no guide to an environment it has no part in.
    prefer: keep ? committed[VOICE_LOCK] : null,
    head: voiceHeader,
  });
  writeFileSync(join(ROOT, VOICE_LOCK), voice);

  process.stderr.write("lock-regen: done. Run `just requirements-lock` to verify.\n");
}

// Run only when invoked directly, so the test can import the pure helpers without shelling out.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
