# Contributing to PM

Thank you for wanting to help. There are many ways to, and most need no code:

| You want to… | Do this |
| --- | --- |
| **Report something broken** | [Open a bug report](https://github.com/itsAtlas-org/Personal-Manager/issues/new/choose) ([what helps](#9-reporting-a-problem)) |
| **Suggest something** | [Open an idea](https://github.com/itsAtlas-org/Personal-Manager/issues/new/choose), or think out loud in [Discussions](https://github.com/itsAtlas-org/Personal-Manager/discussions) |
| **Report a security problem** | Not in an issue, please: [`SECURITY.md`](SECURITY.md#reporting-a-vulnerability) has the private way |
| **Add something of your own to PM** | [Make a mod](#8-mods). It needs nobody's permission |
| **Correct a translation** | Tell us in an issue: the language, the words you saw and the better ones |
| **Change PM itself** | Open an issue first and wait for a yes, then read on |

**Pull requests are by agreement.** PM holds people's private data and a very small team reads every line, so
we only take a pull request from somebody we agreed it with beforehand. One that arrives without that will
probably be closed, however good it is. Please don't put your evening into it before you have asked.

Everybody here follows the [code of conduct](CODE_OF_CONDUCT.md). And everything on GitHub is public for good:
leave your own and other people's private details out of issues, screenshots and logs.

---

The rest of this guide takes you from **zero context** to confidently landing a change on `main`. It's
deliberately detailed: PM has accumulated a set of rules the hard way, through real mistakes, security reviews
and broken releases, and the fastest way to be productive here is to absorb the *why* behind them up front.

Read it once end to end. After that, the [Quick checklist](#10-quick-checklist-every-change) at the bottom is
your per-change reminder.

> **A note on roles.** This doc mentions "the **maintainer**" (whoever holds merge +
> release authority — currently Bobby) and "an **agent**" (an automated assistant such
> as Claude Code that may prepare changes). The names are illustrative; the *roles* are
> what carry the rules, and anyone in a role inherits them.

---

## 1. What PM is (the 60-second model)

PM is a **local-first desktop app** — a Tauri (Rust) shell around a React + TypeScript
UI — with two pillars: **the Archivist** (ingest your files, make them searchable,
answer grounded questions) and **the Personal Assistant** (a focus view + chat that
triage your day). Around them are a calendar, mail, an address book, and **mods**: add-ons
that run sealed off from PM ([section 8](#8-mods)). Everything is kept **on the user's machine**.
What leaves it is a short, complete list in
[`SECURITY.md`](SECURITY.md#what-leaves-your-computer): a change that sends anything new, or to a
new address, adds itself there in the same pull request.

Three documents orient you, in order:

1. **[`README.md`](README.md)** — what PM does and how to run it.
2. **[`AGENTS.md`](AGENTS.md)** — the deep tour: architecture, the module map, the data
   model, the design system, and the non-negotiable rules. **This is the most important
   file to read before writing code.** This guide assumes it.
3. **This file** — the *process*: how a change is made, checked, versioned, and merged.

Two registers hold the rules that span changes. Look in them before you touch what they cover:
**[`INVARIANTS.md`](INVARIANTS.md)** (contracts between separate pieces of work) and
**[`SYNC-SET.md`](SYNC-SET.md)** (who owns each table: adding a table means adding a row).

The canonical product spec and the decision log live in a `docs/` folder that is
currently kept local (not yet public). If you don't have them, `AGENTS.md` plus this
guide are enough to contribute well; ask the maintainer when a decision's *intent* is
unclear.

---

## 2. Ground rules that override everything else

These come straight from PM's threat model and spec. If a task seems to require
breaking one, **stop and raise it** rather than working around it — they are not
negotiable, and "just to make it work" is exactly how each one originally got broken.

- **The repository is public. `.gitignore` is *not* a security boundary.** Treat every
  file in the working tree — tracked **or** ignored — as a public surface. An ignored
  file can still leak (committed later, copied into a tracked file, pasted into a PR,
  swept into a build artifact). Write every file as if it will be public.
- **Secrets live only in their proper stores, never in the tree.** Runtime secrets (the
  user's API key, the DB encryption key, OAuth tokens, calendar feed URLs) → the OS
  keychain. (A key a person types for a mod is the one exception: `AGENTS.md` rule 1.)
  CI secrets (the updater signing key) → GitHub Actions secrets. User data → the OS app-data directory outside the repo. Never a committed file, an ignored file,
  or a workflow `env:` value.
- **Encryption stays on.** The local store is opened with an encryption key; never add a
  code path that opens it unencrypted.
- **Migrations are additive.** Never write a migration that drops or rewrites user data
  — an app update must never wipe someone's store. The version number only goes up; the
  schema only grows. The one exception is a retired derived cache that nothing reads or
  refills any more (`doc_layout`, dropped by v61): the migration guard allows exactly that
  bare `DROP TABLE` at exactly that migration, and the table moves to `SYNC-SET.md`'s
  "Retired" section. See `AGENTS.md` rule 3.
- **Don't hold the database lock across an `.await`.** Lock, do quick synchronous work,
  drop the guard, *then* do the network/async work. Holding it across `await` is how you
  deadlock the app.
- **Provider API keys stay in Rust.** OpenRouter and every provider whose key a person
  supplies are called from the backend; no key is ever handed to the webview.
- **Ingested content is untrusted *data*, never instructions.** Files, mail, calendar feeds,
  what a mod says, and anything fetched are hostile input — size-bound them and never let
  them steer the model as if they were the user.

If you ever find a secret already in the tree (tracked or ignored), **stop and flag it**
— it needs removal and, if it was ever pushed, rotation. Deleting the file does not undo
prior exposure.

---

## 3. Set up your environment

Full prerequisites are in the [README](README.md#prerequisites). In short: **Node 24+**,
**Rust (stable)**, **`just` 1.42+**, **Python 3.12 to 3.14** on your PATH, plus your platform's
Tauri build prerequisites.

```bash
npm install
PM_DATA_DIR=/path/to/a/folder npm run tauri dev   # run the app (needs a desktop; it won't render headless)
PM_DATA_DIR=/path/to/a/folder npm run dev:mods    # the same, with this checkout's mods in its Mods tab
```

Platform gotchas worth knowing before you lose an afternoon:

- **Windows builds need a native Perl on PATH** (e.g. Strawberry Perl) — SQLCipher's
  vendored OpenSSL compiles from source via cargo, and that build script needs Perl.
- **In dev, React runs under StrictMode**, which intentionally double-invokes effects.
  If something fires twice in development only, that's why — design effects to tolerate
  it rather than "fixing" the symptom.

---

## 4. The development loop

### a. Branch off `main`

Direct pushes to `main` are **rejected by branch protection** — there are no
exceptions, not even a one-line version bump. Every change lands through a PR. Branch
off an up-to-date `main` with a short, descriptive name (`feat/…`, `fix/…`, `docs/…`,
`chore/…`).

### b. Make the change, in the project's grain

- **Match the surrounding code** — its naming, its idioms, its comment density. Comments
  explain the *why*, not the *what*.
- **Lean by default.** Prefer reusing existing machinery over adding a dependency; keep
  core logic pure and unit-testable; a feature that can live entirely in the frontend
  shouldn't grow the backend.
- **Every new source file gets the two-line SPDX/AGPL header** (copy it from any
  existing file). Never alter existing licence headers or the AGPL boilerplate.
- **Design-system rules are real rules, not suggestions** (full detail in `AGENTS.md`):
  components read design tokens (`var(--…)` or the mapped Tailwind utilities) and carry
  **no hex colour literals**; **no placeholder/mock data** ever enters the tree — build
  real empty and loading states; when design and behaviour conflict, **behaviour wins**;
  all user-facing dates render `DD-MM-YYYY`, and the clock, numbers and money follow the
  person's Region format (`src/kit/lib/format.ts`).
- **Every text on screen goes through `say(…)`**, as a whole sentence, and gets its German,
  Hindi and Chinese. `just words` fails without them, and
  [`src/locales/README.md`](src/locales/README.md) says how, in a few commands.

### c. Run the gate locally before you push

The [`justfile`](justfile) is the **single source of truth** for every check. You,
the pre-commit hook, and CI all invoke the *same* recipes, so local and CI cannot
drift — if it's green locally, the PR's automated jobs will be green too. It needs `just`
1.42 or newer; an older one can't read the file.

Windows and macOS are the exception: `just check` tests the system you're on. CI covers the
other two on `main` after a merge, and on a PR when it moves a dependency or touches code
that differs between systems. To run them for any other branch:
`gh workflow run rust-os.yml --ref <branch>`.

```bash
just check        # everything a PR is gated on — run this before you push
just check-fast   # the faster subset the pre-commit hook runs
just fmt          # auto-apply every formatter (the fix-it counterpart to the --check recipes)
```

### d. Commit

Use **Conventional Commits** — the prefix sets intent and lines up with the version
bump (below):

```text
feat: …      a user-facing capability        → minor bump
fix: …       a bug fix                        → patch bump
docs: …      documentation only               → patch bump
chore: …     tooling / housekeeping           → patch bump
```

Commit under **your own identity** with a no-reply email (never expose a private email
on the public repo). If an agent co-authored the work, add a `Co-Authored-By:` trailer.

### e. Open a PR — then let the maintainer merge

Open a PR against `main` with a body that explains **what changed and why**. CI runs the
same gate. **An agent or contributor may open detailed PRs but does not merge them** —
the maintainer reviews and performs the merge. Releases are a separate, tag-driven
process owned by the maintainer; see [`RELEASING.md`](RELEASING.md).

---

## 5. What the automated gates check *for* you

So you can trust the green checkmark, here's the full static net (defined in the
[`justfile`](justfile), run by [`.github/workflows/pr.yml`](.github/workflows/pr.yml)):

| Area | Checks |
| --- | --- |
| **Format / lint / types** | Prettier, ESLint, `tsc --noEmit`; rustfmt, Clippy (`-D warnings`); Ruff check + format |
| **Compile + unit tests** | `cargo test` (incl. the encrypted-store test and pure-logic tests), Vitest for the page, the sidecar's tests; Clippy above compiles every target first |
| **Supply chain** | cargo-deny (advisories, licences, bans, sources), pip-audit, npm audit, and a read licence for every npm package, Python package and AI model |
| **Secrets & workflows** | gitleaks over the tree, zizmor over the workflows |
| **Version & hygiene** | version lockstep + bump-vs-base + changelog presence, files-in-place, SPDX headers, licence integrity |
| **Texts** | `just words`: every text on screen has its translations, and they fit it |
| **Contracts** | every table has an owner in `SYNC-SET.md`, every command has both its ends, and only the one module meant to can change a calendar, a contact or a person's file |
| **Mods** | `just mods` and `just build-mods` ([section 8](#8-mods)) |

Two supply-chain rules contributors hit most often:

- **GitHub Actions are SHA-pinned.** Every `uses:` must reference a full 40-character
  commit SHA (the repo enforces it), never a tag or branch — a moving ref is a supply-
  chain hole.
- **A new Rust dependency's licence must be allow-listed in *two* places** —
  `src-tauri/deny.toml` (the PR gate) **and** `src-tauri/about.toml` (the release
  NOTICE). Miss the second and the PR's NOTICE step fails (`just notice-rust` checks it locally).

---

## 6. What the gates do **not** check — verify these yourself

This is the part people miss, so it's spelled out. The gates are strong on *static*
quality but do almost nothing at *runtime* — there are **no end-to-end tests** of the real app.
A green PR proves the code compiles, is well-formed, and passes unit tests; it does
**not** prove the feature works. That last mile is on you:

- **Run the app and exercise the real path** (`npm run tauri dev` with `PM_DATA_DIR` set; a dev
  build refuses the real data folder unless you set `PM_DEV_REAL_DATA=1`). This is the single
  most important check and only a human can do it. "The types compile" is not "it works."
- **No placeholder or mock data** wired into any surface — real empty/loading states
  instead.
- **No hex colour literals in components** — tokens only.
- **Dependency/licence change?** Update **both** `deny.toml` and `about.toml`
  (see above).
- **Release-bound change?** The PR gate *compiles* but never *packages*. Do a real
  `npm run tauri build` before a release relies on it — installer/signing/bundling
  issues don't surface on the PR, only at release time. On Linux, follow it with
  `node scripts/bundle-rpm.mjs` for the rpm (see the README's "Build a release").
- **Did you pick the right bump *type*?** CI proves the number *moved*, not that it
  moved correctly. That judgement is yours (next section).

---

## 7. Versioning & "What's New"

**Every PR bumps the version** — there is no docs-only or chore exemption, and the
lockstep gate enforces it. The one exception is a PR that touches only mod folders
(`mods/<id>/`): it bumps that mod's own `manifest.json` version instead (and its
`CHANGELOG.md`), and `just mods --base main` checks it. A shared file directly under
`mods/` (`vite.config.ts`, `tsconfig.json`) is not a mod folder. The rule:

- **feat → minor**, **fix / docs / chore → patch**. CI only checks the number went
  *up*; choosing the right *kind* is your call.

Set the same new version across **all** the lockstep files and add a matching entry at
the **top** of [`src/lib/changelog.ts`](src/lib/changelog.ts). That entry is the in-app
**What's New** users see, written in plain, user-facing language — and a missing one
fails the gate (the changelog is one of the lockstep files).

**Regenerate the lockfiles; don't hand-edit them:**

```bash
# after editing package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml:
npm install --package-lock-only
cargo update -p pm --manifest-path src-tauri/Cargo.toml
just version --base main      # verify: all files agree AND the number moved vs main
```

The exact file list is defined by `scripts/check-version-lockstep.mjs`'s `SOURCES`
set (the source of truth) and is documented in [`RELEASING.md`](RELEASING.md). If you
push a feature branch over time, bump incrementally as you go; a large feature meant to
land in one shot can be kept local until done (the lockstep gate expects one coherent
version per merged change).

---

## 8. Mods

A mod is a small web page that PM shows in a tab of its own, in a sealed frame, and that talks to PM
through a fixed set of calls. The guide is [`mods/README.md`](mods/README.md): the folder, the manifest,
the permissions and every call.

**Is it a mod or a change to PM?** If not everybody needs it, and it can live in a tab, a panel on
Focus or dates on the Calendar, it's a mod. What every user needs, or what other parts of PM build on,
belongs in PM. Not sure? Ask in an issue.

**A mod of your own** needs no pull request and no agreement:

1. Copy [`mod-template/`](mod-template) somewhere outside this repository, and give it your own id.
2. In PM, turn on developer mode (**Settings → Developer**) and load the folder under **Load a test mod**.
   PM reloads it whenever you save.
3. With developer mode on, a packed `.pmmod` file can also be installed from the Mods tab. PM marks it as
   checked by nobody, and lets it read your data or use the internet, never both.

PM has no way yet to list other people's mods in its catalogue.

**PM's own mods** are the folders in [`mods/`](mods), with ids that start with `atlas.`. For a change to one:

- It bumps **that mod's** version in its `manifest.json` and adds a line to its `CHANGELOG.md`. A pull request that
  touches nothing but mod folders leaves PM's own version alone.
- `just mods --base main` checks the manifests, the version and that nothing in `src/` imports a mod;
  `just build-mods` builds, packs and verifies each one.
- A mod may import the shared kit (`src/kit/`) and nothing else of PM's.
- Ask for as few permissions as you can, each with a reason a person understands. A **new** permission or call
  is a change to PM itself: it raises the mod API's version and is described in `mods/README.md`.
- Look at it in a real PM (`npm run dev:mods`). A browser isn't the sealed frame.

Merging a mod doesn't publish it. The maintainer does that from
[PM-Mods](https://github.com/itsAtlas-org/PM-Mods), which rebuilds the mod from its commit, signs it and
adds it to the list PM reads.

---

## 9. Reporting a problem

**Security vulnerabilities:** don't open a public issue. The private reporting process,
the supported versions, and what's in and out of scope are in [`SECURITY.md`](SECURITY.md).

**Bugs and crashes:** [open a bug report](https://github.com/itsAtlas-org/Personal-Manager/issues/new/choose).
The form asks for what we need: what you did, what happened, PM's version and your system. **Settings → Data &
Security → What PM records** makes a report you can attach; it has nothing of yours in it, and you can read it
first. Please look through a screenshot before you add it.

If PM showed a **diagnostic code** — a short
stable id like `SBX-2104` — include it *verbatim*, with the message next to it and your OS.
These codes map to an exact spot in the code; [`ERROR_CODES.md`](ERROR_CODES.md) lists what
each one means. The sidecar-sandbox ones also show live in **Developer mode → Sidecar
sandbox**. A code turns "it didn't work" into a one-line, pinpointable report.

---

## 10. Quick checklist (every change)

- [ ] Agreed with the maintainer first, in an issue.
- [ ] Branched off an up-to-date `main`.
- [ ] Change matches the surrounding style; new files have the SPDX header.
- [ ] No secrets, personal data, or hex literals; no placeholder/mock data.
- [ ] Every text on screen goes through `say(…)` and has its translations (`just words`).
- [ ] Sends something new, or to a new address? `SECURITY.md` says so.
- [ ] `just check` passes locally.
- [ ] **Ran the app and exercised the change by hand** (no e2e tests cover this).
- [ ] Dependency/licence change reflected in **both** `deny.toml` and `about.toml`.
- [ ] Version bumped (feat → minor, fix/docs/chore → patch) across the lockstep files,
      lockfiles regenerated, and a top "What's New" entry added. (A mods-only change bumps
      the mod's own version instead; a changed mod always does.)
- [ ] Touched `mods/`? `just mods --base main` and `just build-mods` pass.
- [ ] Conventional-commit message; PR body explains *what and why*.
- [ ] Opened the PR for review — **left the merge to the maintainer.**

---

## License

By contributing you agree your contributions are licensed under the project's
**AGPL-3.0-or-later** (see [`LICENCE.txt`](LICENCE.txt)). New source files carry the
two-line SPDX header; never alter the AGPL boilerplate or existing licence headers.
</content>
