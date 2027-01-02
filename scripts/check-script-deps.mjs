// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Build-tooling dependency gate (INVARIANTS.md I-18). `scripts/` is zero-dependency by rule:
// every gate in here runs in pr.yml's `hygiene` job, which has NO `npm ci` step and therefore no
// node_modules — so a check script that imported an npm package would pass locally and die only
// in CI. That is the hard reason, on top of the soft one (a build script is the easiest place for
// a dependency to arrive unnoticed).
//
// The rule is not "no dependencies ever" — one is already justified (`@huggingface/gguf`, reading
// MoE expert counts out of a binary GGUF header). It is that each one is a DECISION someone made
// on the record: an entry in ALLOWED below, stating the file, the specifier and why. Adding a
// dependency then means editing a file that states the bar, not hoping the next person reads a
// comment in a different file.
//
// Asserted, both directions plus the bar itself:
//   1. every non-`node:`, non-relative import in a tracked `scripts/*.mjs` is in ALLOWED;
//   2. every ALLOWED entry is still imported (a stale exception is a rule nobody is following);
//   3. each allowed specifier is a devDependency (never shipped) at an EXACT pin (no range) —
//      the two properties the existing justification actually claims.
//
// Pure Node built-ins, ESM, no dependencies. (Yes: this gate is bound by the rule it enforces.)

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");

// ---------------------------------------------------------------------------------------------
// The allowlist. One entry per (file, specifier). Adding one is the decision; state why.
//
// `pinExempt` opts an entry out of the exact-version rule and REQUIRES a reason, so a loosened pin
// is a visible decision rather than a silent one.
// ---------------------------------------------------------------------------------------------
const ALLOWED = [
  {
    file: "scripts/words/find.mjs",
    specifier: "typescript",
    why: "Finds every `say(…)`, and every text a person would read without one, by the compiler's own syntax tree and types. A text in JSX, a template or a table can't be told from code by a regular expression, and the compiler is already here for `just tsc`; no dependency is added.",
    pinExempt:
      "It is the repo's one compiler, on the `~` range `just tsc` and typescript-eslint use. A scripts/ gate must not dictate its version.",
  },
  {
    file: "scripts/words.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries below. The gate decides whether a text can reach a person untranslated; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the other vitest entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/generate-local-catalog.mjs",
    specifier: "@huggingface/gguf",
    why: "Reads MoE expert counts out of a binary GGUF header over HTTP range requests. A maintained format library prevents a correctness bug we cannot cheaply verify by hand; dev-only, never shipped, and the generator is deliberately not part of `just check`.",
  },
  {
    file: "scripts/app-lock-cover.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries below. It holds together one mark that a stylesheet and three sources spell, so that PM's lock really hides the page; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the other vitest entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/bundle-rpm.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries below. The rpm's version label is otherwise exercised only by the Linux bundle dry-run and a release, so its rule is pinned where `just frontend-test` (which has node_modules) collects it through the vitest include glob; no dependency is added.",
    pinExempt:
      "Same reason as the other vitest entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/ci-changed.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The script decides which slow CI jobs a pull request skips, so a wrong `skip` is a job that silently stops running; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/dev-mods.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The script signs a list PM must accept and puts back a data folder's own record afterwards; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/search-bench.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. It holds the sums behind `just search-bench`, whose numbers decide what changes in the search; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/extension.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. It holds the browser extension to its few permissions and to the address PM reads; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/mod-icons.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. It reads src/styles/shell.css, which Vitest gives a test under src/ as an empty string; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/release-channel.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The script decides whether a release reaches everybody or only who asked for alphas, and both wrong answers are silent; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/release-notes.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The release page links straight to each installer, and an old version left in a link would hand people an old PM; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/relation-words.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. It holds People Map's copy of the relation words to PM's own list, which a mod may not import; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-tauri-versions.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The gate stands in for a failure only a full installer build used to show; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-action-pins.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, reached exactly as the catalog generator's test below reaches it. Adds no new dependency — `just frontend-test` already collects this file through a vitest include glob.",
    pinExempt:
      "Same reason as the entry below: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not be the thing that dictates the whole repo's runner version.",
  },
  {
    file: "scripts/check-requirements-lock.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the two entries around it. The gate it tests is the one standing between a user's machine and an unverified Python dependency, so it is worth testing properly; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/sidecar-lock-drift.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The monthly check's failure that matters is a silent one (an issue closed by a run that learnt nothing), so it is run against a fake uv and a fake gh; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/model-list-check.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The weekly check posts on a public issue what it read on the web, and must never close it after learning nothing, so both are run against a fake gh; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-sidecar-licences.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate decides whether a Python package's licence has been read by a human before PM tells a user's machine to install it, and its version model (one package, several pinned versions behind environment markers) is subtle enough to have been wrong once already; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-model-licences.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate stands between a user and a model download whose publisher terms nobody read, and the property it turns on — that the catalogue's COPY of a licence still matches the ledger a human approved — is invisible without a test that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-ipc-commands.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate's whole substance is its extraction, and the extraction was wrong twice before it ran clean — each time by silently skipping a real call site and then reporting its command as missing from the backend. A gate that can stop seeing part of its subject has to be tested against the shapes that broke it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-files-in-place.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The gate had no test of its own, and its mods rules (a tracked packed mod or stage dir, a mod test no runner collects, the mods root entry) each fail silently in the passing direction if a regex drifts; the test runs a copy of the gate in a throwaway git repo. `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-calendar-write-fence.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate is what keeps every model path away from the code that changes someone's Google Calendar (#884), and a text fence is only as good as the shapes it is shown — each rule is pinned against a tree that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-contacts-write-fence.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate is what keeps every model path away from the code that changes someone's Google Contacts (I-40), and a text fence is only as good as the shapes it is shown — each rule is pinned against a tree that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-document-write-fence.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This gate is what keeps every model path away from the code that changes someone's own files (I-43), and a text fence is only as good as the shapes it is shown — each rule is pinned against a tree that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-tasks-emit.test.mjs",
    specifier: "vitest",
    why: 'The repo\'s existing test runner, on the same terms as the entries around it. This gate is what keeps "the task list changed" announced from one place as writers are added (the mod handlers of PR C), and a text gate is only as good as the shapes it is shown, so each rule is pinned against a tree that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.',
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-people-emit.test.mjs",
    specifier: "vitest",
    why: 'The repo\'s existing test runner, on the same terms as the entries around it. This gate keeps "the address book changed" announced from one place as writers are added (an import, a merge, the Google sync), and a text gate is only as good as the shapes it is shown, so each rule is pinned against a tree that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.',
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/gates-inspect-something.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This is the floor under every other gate — each one already PRINTED how much it inspected, and not one FAILED on a zero, so a glob typo or a moved directory would have left a gate scanning nothing and still reporting green; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/design-tokens.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This guard is in scripts/ rather than src/ for a mechanical reason, not a stylistic one: its authority is the `@theme inline` block of src/index.css, and Vitest stubs every CSS import to an empty string, so a test inside src/ cannot read the file it is about — while `node:fs` is unavailable there because the frontend tsconfig deliberately carries no `@types/node`. `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/design-tokens.test.mjs",
    specifier: "jsdom",
    why: "\"Is this selector legal CSS?\" is a parser's question, and the one that has to be answered here is a NESTING rule — `:has()` inside `:has()` — which a regex cannot see. It shipped: an invalid selector sat in a comma-separated list and silently took the whole rule, including its valid twin, out of the stylesheet. jsdom's engine (nwsapi) is spec-faithful on exactly this and agrees with Blink/WebKit/Gecko. It is already a devDependency for the ~40 jsdom-environment component tests, so nothing new is installed, and this file is collected by `just frontend-test` (which has node_modules) rather than by pr.yml's dependency-free hygiene job — the same footing as the vitest import beside it.",
    pinExempt:
      "Same reason as the vitest entries: jsdom is a repo-wide devDependency on a `^` range, governed by the normal npm/Dependabot flow and used by every component test in the tree. One scripts/ test must not dictate its version for all of them.",
  },
  {
    file: "scripts/updater-manifest.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The updater feed decides which Macs are offered an update: listing the Mac bundle under the Intel key, or dropping the minimum macOS PM checks before it downloads, would install a PM that can't set up its document engine or can't open at all, and only a real release would show it. So the builder and the verifier are pinned here, and run as the publish job runs them; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/generate-local-catalog.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, reached by a scripts/ test the same way 56 src/ tests reach it. It adds no new dependency — `just frontend-test` already runs this file via a vitest include glob.",
    pinExempt:
      "Exact-pinning is the right bar for a format library whose behaviour we cannot verify by hand. It is the wrong bar for the shared test runner: vitest is a repo-wide devDependency on `^`, governed by the normal npm/Dependabot flow and used by every other test in the tree. Pinning it here would let one scripts/ test dictate the whole repo's runner version.",
  },
  {
    file: "scripts/generate-npm-notice.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The NOTICE's hand-added half carries the MIT notice of data compiled into PM (the country address formats), and a notice that silently stops being written is a licence breach nobody sees; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/pack-mod.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. pack-mod writes the `.pmmod` file PM verifies and the pm-mods job signs, so its zip writer, its mirror of package.rs's refusals and its constants are each pinned by a test that fails without them; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/mods-build.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. This file runs the real Vite build of a mod and the pack-mod step after it, because what Vite emits (a module script, `crossorigin`, `data:` URLs, a worker's packages) cannot be faked; `just frontend-test` already collects it through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/mods-build.test.mjs",
    specifier: "vite",
    why: "The mods' build is Vite (mods/vite.config.ts), and the test runs that build in-process the way `just build-mods` runs it from the command line. vite is already the app's own devDependency, so nothing new is installed; this file lives in a test (collected by `just frontend-test`, which has node_modules), never in the dependency-free hygiene job, and the packer itself imports no vite.",
    pinExempt:
      "vite is the repo-wide build tool on a `^` range, governed by the normal npm/Dependabot flow and used by the app's own build. A scripts/ test must not dictate its version.",
  },
  {
    file: "scripts/npm-audit.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. The npm audit gate has one way out (a dated acceptance that holds only while the advisory stays out of the shipped tree), and each rule that keeps it shut fails silently in the passing direction if it drifts, so each is shown a report that breaks it; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
  {
    file: "scripts/check-mods.test.mjs",
    specifier: "vitest",
    why: "The repo's existing test runner, on the same terms as the entries around it. check-mods decides whether a mod folder ships in the installer or a PM file reaches into a mod, and its D12 half decides whether a change owes PM's version bump at all; each rule fails silently in the passing direction if a pattern drifts, so each is shown a tree that breaks it, run over throwaway trees and git repos; `just frontend-test` already collects this file through a vitest include glob, so no dependency is added.",
    pinExempt:
      "Same reason as the neighbouring entries: vitest is the repo-wide test runner on a `^` range, governed by the normal npm/Dependabot flow. A scripts/ test must not dictate the whole repo's runner version.",
  },
];

// ---------------------------------------------------------------------------------------------
// Scan. Matched at STATEMENT level, not by searching the file text for a quoted specifier.
//
// The text-search version of this scanner was wrong, and wrong in an instructive way: it flagged
// this very file, because a gate that documents the syntax it matches necessarily contains that
// syntax in its own prose. Any file explaining an import rule would trip it. So:
//
//   - static imports must begin a line (ESM requires top level, and prettier formats them that
//     way here), which excludes every comment line for free;
//   - the `from` clause is then found within the same statement, bounded by the terminating `;`,
//     so a multi-line `import { … } from "node:fs"` is still caught while the match cannot run on
//     past the statement into unrelated text;
//   - dynamic `import(…)` can appear mid-expression, so it is matched per line, skipping lines
//     that are comment continuations.
//
// The remaining bias is still toward over-matching: a dynamic import written inside a trailing
// `/* … */` on a code line would be reported. That direction is safe — a false positive fails
// loudly and is one allowlist line away — whereas a missed import is a gate that passes forever
// while checking nothing.
// ---------------------------------------------------------------------------------------------

/** True for a line that is purely comment: `//…`, or a `*`/`/*` block continuation. */
const isCommentLine = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);

/** Every module specifier `src` imports, static or dynamic. */
function specifiersIn(src) {
  const found = [];
  // Static: a line-initial `import`/`export`, up to that statement's `from "…"`. `[^;]*?` cannot
  // cross a statement boundary; the `s` flag lets it cross newlines within one.
  for (const m of src.matchAll(/^[ \t]*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gms)) {
    found.push(m[1]);
  }
  // Static side-effect: a line-initial bare `import "…"`.
  for (const m of src.matchAll(/^[ \t]*import\s*["']([^"']+)["']/gm)) found.push(m[1]);
  // Dynamic, per line so comment continuations can be skipped.
  for (const line of src.split("\n")) {
    if (isCommentLine(line)) continue;
    for (const m of line.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.push(m[1]);
  }
  return found;
}

/** A specifier that needs no permission: a Node built-in, or a path inside the repo. */
const isFree = (spec) =>
  spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../");

const files = execFileSync("git", ["ls-files", "scripts/*.mjs"], {
  cwd: repoRoot,
  encoding: "utf8",
})
  .split("\n")
  .map((f) => f.trim())
  .filter(Boolean);

const problems = [];
const seen = new Set(); // `${file}\0${specifier}` actually imported
let totalSpecifiers = 0;

for (const file of files) {
  for (const spec of specifiersIn(read(file))) {
    totalSpecifiers += 1;
    if (isFree(spec)) continue;
    seen.add(`${file}\0${spec}`);
    if (!ALLOWED.some((a) => a.file === file && a.specifier === spec)) {
      problems.push(
        `${file} imports "${spec}" — not a node: builtin, not a repo-relative path, and not in ALLOWED`,
      );
    }
  }
}

// Parser sanity: this repo has ~36 imports across scripts/. If we parsed almost none, the scanner
// broke and every assertion above is vacuously true — which is exactly how a gate passes forever
// while checking nothing.
if (totalSpecifiers < 10) {
  console.error(
    `✗ script-deps: parsed only ${totalSpecifiers} import specifiers across ${files.length} files.\n`,
  );
  console.error("  That is the parser being broken, not the scripts being clean. Fix the scanner.");
  process.exit(1);
}

// Direction 2: no stale exception.
for (const entry of ALLOWED) {
  if (!files.includes(entry.file)) {
    problems.push(
      `ALLOWED lists ${entry.file}, which is not a tracked scripts/*.mjs — drop the entry or fix the path`,
    );
  } else if (!seen.has(`${entry.file}\0${entry.specifier}`)) {
    problems.push(
      `ALLOWED permits "${entry.specifier}" in ${entry.file}, but nothing there imports it — drop the entry`,
    );
  }
}

// Direction 3: the exception must still meet the bar it was granted on.
const pkg = JSON.parse(read("package.json"));
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
for (const { specifier, pinExempt } of ALLOWED) {
  const dev = pkg.devDependencies?.[specifier];
  const prod = pkg.dependencies?.[specifier];
  if (prod !== undefined) {
    problems.push(
      `"${specifier}" is in dependencies — a scripts/ dependency must be devDependencies only (never shipped)`,
    );
  }
  if (dev === undefined && prod === undefined) {
    problems.push(`"${specifier}" is allowed for scripts/ but is not in package.json at all`);
  } else if (dev !== undefined && !EXACT.test(dev) && !pinExempt) {
    problems.push(
      `"${specifier}" is pinned "${dev}" — a scripts/ dependency takes an exact version, no range operator (or an explicit \`pinExempt\` reason)`,
    );
  }
  // An exemption with no stated reason is not an exemption, it is an unexplained hole.
  if (pinExempt !== undefined && String(pinExempt).trim().length < 20) {
    problems.push(
      `"${specifier}" sets pinExempt without a real reason — state why the exact-pin rule does not apply`,
    );
  }
}

if (problems.length) {
  console.error("✗ script-deps: scripts/ dependency rule broken:\n");
  for (const p of problems) console.error(`  • ${p}`);
  console.error(
    "\n  scripts/ is zero-dependency by default (INVARIANTS.md I-18). pr.yml's hygiene job runs\n" +
      "  no `npm ci`, so an unlisted import passes locally and fails only in CI. If the dependency\n" +
      "  is genuinely justified, add it to ALLOWED in this file with the reason — that entry IS the\n" +
      "  decision.",
  );
  process.exit(1);
}

console.log(
  `✓ script-deps: ${totalSpecifiers} imports across ${files.length} scripts, ` +
    `${ALLOWED.length} allowed exception${ALLOWED.length === 1 ? "" : "s"}, all still justified`,
);
