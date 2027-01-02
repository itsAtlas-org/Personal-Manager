# Releasing PM

Operational runbook for cutting a public release of PM. Read this end to end before
doing anything release-related — even if you only mean to "bump a version."

Releases are **cryptographically signed** and **auto-update onto every installed
copy**. The steps below — and the order they run in — are load-bearing: a release
that builds fine but is assembled wrong can fail *silently*, leaving users
un-prompted on an old version with no error anywhere. Follow the sequence exactly.

> **Roles in this doc.** "The **maintainer**" is whoever holds merge + tag authority
> (currently Bobby). "An **agent**" is an automated assistant that prepares the work
> (e.g. Claude Code). The names are illustrative — the *roles* are what matter, and
> anyone stepping into a role inherits its rules.

---

## The one idea to hold

**A release is a git tag — nothing more.** Releasing does **not** modify `main`
and does **not** create a release branch. You pick a commit on `main`, make sure
its version files already read the release version, and push a tag at that commit.

The tag is the trigger. CI reacts to it by building, signing, and publishing.
Everything else is a consequence of the tag.

`main` sitting ahead of the last release tag — carrying merged features users
can't see yet — is the **correct, expected state**. The absence of a newer tag is
what holds those features back, not a branch.

---

## Who does what (read this first)

Two actions in this process are irreversible and **belong to the maintainer alone**:
**merging the version-bump PR** and **pushing the tag**.

- **An agent (or any contributor) prepares.** Opens the version-bump PR, surfaces the
  exact tag command and the commit SHA it should point at, monitors CI, and reports
  back. Preparation **stops** at each human gate and waits.
- **No agent or contributor**, on their own initiative:
  - merges a release PR,
  - pushes a `v*` tag (no repo rule stops one: the only ruleset covers `main`, so anyone
    with push rights could, and this rule is the only control),
  - creates a GitHub Release through the web UI.
- **The maintainer owns** the merge and the tag push, every time.

Pushing a release tag ships signed binaries to **everyone** who has PM installed.
Treat the tag push as requiring the maintainer's explicit go-ahead **every single
time** — it is never a routine, fire-and-forget command.

---

## Versioning scheme

PM's roadmap phases are called **Stages**. Code version numbers are **separate** from
Stages — don't conflate them.

- **Every PR moves the number.** Feature PRs bump the **minor**
  (`v2.3 → v2.4`); fixes and chores bump the **patch** (`v2.4.0 → v2.4.1`). This is
  CI-enforced (see [`CONTRIBUTING.md`](CONTRIBUTING.md) and the version gate).
- **A Stage ship is a major bump.** Each major (`vX.0.0`, with minor/patch reset to 0) marks
  a Stage shipping to users, and that release PR performs the major bump.
- **A release inside a Stage keeps the walking number.** Its release PR bumps like any other
  PR: a patch (as `v3.169.1-alpha` did), or a minor when the maintainer wants the release to
  stand out. The maintainer picks the number.
- **Every version has a suffix**, `-alpha` or `-beta`, and for a release it says who is offered it (next
  section). `main` walks on with `-alpha`; the release PR of a beta sets `-beta`. A suffix sorts *below* the
  same number without one, and `-alpha` below `-beta`, which is what we want.

### Alpha and beta: who is offered a release

Agreed on 15-07-2026, and in the code since #1737:

| Tag | On GitHub | Who is offered it |
| --- | --- | --- |
| Anything up to and including `v4.0.0-beta`, the first beta | an ordinary release | everybody |
| `-beta` after that, or no suffix | an ordinary release | everybody |
| `-alpha` after `v4.0.0-beta` | a **pre-release** | who switched on **Settings → General → Updates → Tell me about alpha releases** |

- **The suffix decides, and CI does the marking** (`scripts/release-channel.mjs`, asked by the publish job).
  Nobody marks anything by hand.
- **How it works.** The updater's feed is `releases/latest`, which passes over a pre-release. With the switch
  on, PM reads the list of releases on GitHub instead and is offered the newest of both kinds
  (`src-tauri/src/alpha_releases.rs`). The Linux packages get the same answer: their note names that
  version and leads to its own page.
- **The switch has to be out before the first alpha after `v4.0.0-beta`.** A PM from before it reads
  `releases/latest` alone, so it would stop hearing of alphas without a word. Any release up to and including
  `v4.0.0-beta` brings it to everybody.
- **Switching it off on an alpha** changes nothing at once: PM stays on that alpha until a beta is newer, and
  Settings says so. It never goes back to an older version, because a store that a newer PM has opened can't be
  opened by an older one (INVARIANTS.md I-28). So never "fix" a bad alpha with a beta of a lower number.
- **A fault in an alpha that matters to the betas as well** is fixed by the next beta. A fault in a beta is
  fixed by a beta, not by an alpha: the others would never see it.

**The first beta** also needs these words changed by hand: the status badge and the warning at the top of
`README.md`, the first lines and "Supported versions" in `SECURITY.md`, and the last paragraph of
`.github/RELEASE_NOTES.md` (a test holds that one to the version in the file). In PM itself the titles and the
badges follow the version.

Because **every** PR already bumps the version and adds a "What's New" entry, the
in-between work is recorded as it lands. The release PR's job is to finalise the
version to the ship number and roll the accumulated entries into the release notes —
users only see them at the ship, so *late, not live* is the expected experience.

---

## The lockstep version files

PM keeps its version in **several files that must always agree** — with each other
**and** with the git tag at release time. Drift across these is a known, recurring
failure mode; never bump some and defer the rest.

The canonical list is whatever
[`scripts/check-version-lockstep.mjs`](scripts/check-version-lockstep.mjs) actually
checks — **that script is the source of truth.** As of writing its `SOURCES` set is
these (note `package-lock.json` carries the version in **two** places):

1. `package.json` — `.version`
2. `package-lock.json` — root `.version`
3. `package-lock.json` — `packages[""].version` (the self-referential entry)
4. `src-tauri/tauri.conf.json` — `.version`
5. `src-tauri/Cargo.toml` — `[package]` `version`
6. `src-tauri/Cargo.lock` — the `version` of the `[[package]] name = "pm"` entry
7. `src/lib/changelog.ts` — the **top** `CHANGELOG` entry's `version` (this is what
   makes a missing "What's New" entry fail the gate — the newest entry must name the
   new version)

> ⚠ If that script's `SOURCES` set ever changes, **this list follows it** — re-confirm
> against the script before editing, don't trust this prose alone.

The invariant is the only thing that truly matters:

```text
all lockstep files == each other == the pushed git tag (e.g. v2.0.0-alpha)
```

**Regenerate the lockfiles; don't hand-edit them.** Bump the three manifests, then let
the tooling rewrite the locks:

```bash
# after editing package.json / src-tauri/tauri.conf.json / src-tauri/Cargo.toml:
npm install --package-lock-only
cargo update -p pm --manifest-path src-tauri/Cargo.toml
just version --base main        # or: node scripts/check-version-lockstep.mjs --base main
```

---

## Cutting a release — step by step

The worked example uses `v2.0.0-alpha`; substitute the real version for later ships.

### 1. Get `main` to the exact shipping state

Everything intended for this release has merged; CI on the latest `main` commit is
green. There is **no separate "stabilise" phase** — `main` has been release-quality
all along behind branch protection. Preparing to release is mostly *confirming* `main`
is where you want it and not merging anything new for the moment.

> The commit you tag is precisely what users get. Nothing can slip in afterward
> without cutting a new tag — that's the point.

(If anyone else has write access, give them a heads-up to hold merges briefly.)

### 2. Open the release PR — the version bump *(an agent may prepare this, then stops)*

On a branch, set **all** lockstep files to the release version (regenerating the
locks) and roll the accumulated per-PR "What's New" entries into the release notes —
which live in **two places**, both part of this PR:

- **`src/lib/changelog.ts`** — add the release's entry at the top: an at-a-glance
  digest of the accumulated per-PR entries (which stay below it as the detail).
  The lockstep gate reads this top entry, so a missing one fails the version check.
  **Set `release: true` on this digest entry** (the per-PR entries below it stay
  unmarked) so What's New badges the release boundary — the `--tag` release gate
  refuses to tag if the newest entry lacks it.
- **`.github/RELEASE_NOTES.md`** — this file **is** the GitHub Release page (the publish job
  passes it as `--notes-file`), read by people who have never seen PM. Keep it short:
  - **The version**: replace the old one everywhere in the file. It stands in the first line and
    in each download link; `scripts/release-notes.test.mjs` fails on a link that names another one.
  - **What's new**: at most six lines of one or two short sentences, for what most people will
    notice. The rest goes in `changelog.ts`, which PM shows under What's New.
  - **Good to know**: only what somebody has to do, or would be surprised by.
  - **How to update isn't on the page.** PM's update banner says it, for each system
    (`src/components/UpdateBanner.tsx`), and links here. Change it there.
  - **Everything else stays as it is** unless installing or updating changes. Details belong in
    `README.md` (Installing on macOS, Installing on Linux, Third-party software), which the page
    links to. Where PM only runs with a protection of the system off (Smart App Control), say
    what else that changes, and match the update banner. Keep "Is it the real
    PM?".

  Three Linux formats ship — AppImage (self-updating), rpm, deb — and a package install can't
  self-update (it's shown a "reinstall to update" note; see `update_delivery.rs`).

Open the PR. **Stop here — do not merge.**

> A whole PR for a version string feels heavy, but direct pushes to `main` are
> rejected by branch protection, and that's correct: the bump *defines* the release,
> so it gets reviewed and CI-checked like any other change.

### 3. The maintainer merges; confirm `main` is green *(maintainer's hands)*

After merge, pull and confirm the lockstep files on `main` actually read the release
version and the post-merge CI passed. This is the last look before the trigger.

```bash
git checkout main
git pull origin main
# confirm every lockstep file reads the release version
```

### 4. Tag the bump commit and push *(maintainer's hands — irreversible)*

From an up-to-date `main`, create an **annotated** tag on the bump commit and push it.
The tag string must be **byte-identical** to what the lockstep files say.

```bash
git checkout main
git pull origin main
git tag -a v2.0.0-alpha -m "PM v2.0.0-alpha"

# sanity-check the tag sits on the bump commit BEFORE pushing:
git log -1 v2.0.0-alpha

git push origin v2.0.0-alpha
```

> **Order is the whole game.** The tag must point at the *already-bumped* commit. Tag
> before the bump merges and the build's internal version won't match the tag, and the
> updater manifest will be wrong. (Recovery is in Gotchas below.)

### 5. Let CI build, sign, and publish *(automatic — do not touch the UI)*

On the `v*` tag, the release workflow builds the per-platform installers, signs them
with the updater key (from the GitHub Actions secret — **never** a local laptop copy),
generates the updater manifest, and creates the GitHub Release with artifacts attached,
in-repo via `GITHUB_TOKEN`.

> Do **not** use GitHub's "Draft a new release" button. CI owns release creation; a
> manual release collides with what CI does. The preparer's role here is to watch the
> workflow and report success or failure.

> **There is no draft step.** The workflow publishes the release as soon as every job is
> green (about an hour after the tag), and installed copies are offered it at their next
> launch. The only review window is before the tag. All three installers are built on the
> release PR, because it changes `.github/RELEASE_NOTES.md`, and not on most others. If
> anything was merged after it, or one of the three didn't get to run there, start that
> **bundle dry-run** by hand on main before you tag (Actions → Windows, Linux or macOS bundle
> dry-run → Run workflow) and wait for it to pass. Then look at the newest **Windows and
> macOS** run on main: most PRs are merged without one, so it has to be green, and for the
> commit you're about to tag.

### 6. Verify end-to-end — the test that actually matters

Two checks:

1. Download the published artifact; confirm it installs and **reports the release
   version**.
2. The real one: take an **existing install on an older version** and confirm it
   **sees the update and applies it**.

Per-platform artifact set to expect on the release page: Windows `-setup.exe`,
macOS `.app.tar.gz` + `.dmg`, Linux `.AppImage` + `.rpm` + `.deb`, plus `latest.json`
(updater feed: `windows-x86_64`, `darwin-aarch64`, `linux-x86_64` — the
AppImage is the only Linux format the updater handles; rpm/deb users update by
reinstalling the next release's package), `SHA256SUMS`, and `THIRD-PARTY-NOTICES.txt`.

> **macOS is Apple Silicon only, macOS 14 or newer** (`minimumSystemVersion` in
> `tauri.conf.json`). onnxruntime, which runs PM's search and photo models, has published
> no Intel Mac or pre-14 Mac wheel since 1.24.1 (1.23.2 of October 2025 was the last), so
> the document engine can't be set up on those Macs. The macOS leg builds
> `aarch64-apple-darwin` alone, and `scripts/check-macos-bundle.sh` fails the build unless
> the `.app` is arm64 only and states that minimum. Two consequences to keep in mind:
>
> - **Intel Macs get no updates.** The feed lists the Mac bundle under `darwin-aarch64`
>   only, and the publish job's verifier refuses a `darwin-x86_64` entry. An Intel Mac on
>   an older, universal PM looks up `darwin-x86_64`, finds nothing, and keeps its version
>   with no prompt.
> - **Raising the minimum macOS.** `latest.json` carries `minimum_macos_version`, written
>   from `tauri.conf.json` and checked by the verifier. From 3.175.0 on, PM compares it
>   with the running macOS before it downloads an update and, if the Mac is too old, shows
>   which macOS the update needs instead (`src/lib/updateGate.ts`). Releases before 3.175.0
>   can't read the field: on an older macOS they download the update, and macOS then
>   refuses to open it. So a raise reaches those copies as an app that won't open until
>   macOS is updated — say so in the release notes whenever the minimum moves.
>   If the check itself ever changes, ship that change in an earlier release than the raise
>   that needs it (3.175.0 brought the check, and this raise came two tagged releases later).

> **Linux lane dry-run:** `.github/workflows/linux-bundle-dryrun.yml` builds the real
> AppImage + rpm + deb and smoke-tests the bundled interpreter **without a tag and without
> secrets** (it signs with a throwaway key). It runs automatically on the release PR (any PR
> that changes `.github/RELEASE_NOTES.md`), on every PR that changes what the packages are made from
> (`scripts/ci-changed.mjs` has the list; a version bump alone doesn't count), every Thursday
> on `main`, and via manual dispatch. The macOS lane does the same. Read both on the release PR,
> and use this one to answer version-format questions. rpm rejects the `-` in
> `-alpha`, so `scripts/bundle-rpm.mjs` builds the rpm in its own pass labelled `+alpha`
> (`rpm -q pm` shows `pm-3.155.1+alpha-1`) under the usual `PM-<version>-1.x86_64.rpm`
> file name; the dry-run reads that label back out of the package.

What a healthy update looks like: the app checks the feed **once, at launch** (there
is no mid-session poll — a copy that was already running won't notice until it's
reopened), downloads in the background, then shows a banner; clicking **Restart now**
applies the update and relaunches on the new version. On an **unsigned macOS** build
the in-place apply can be refused by Gatekeeper — the banner then degrades to a
manual-download link. That fallback appearing is the app working as designed, not a
broken release; the Windows path must apply in-place.

> "The release page looks right" is **not** the test. The entire value of signed
> auto-update is that installed copies trust and pull it. A release whose manifest the
> updater can't resolve fails *silently* — users simply never get prompted.

---

## Publishing a mod *(maintainer's hands — a published version is burned)*

A first-party mod (`mods/atlas.*/`: the Document Map, the Pinboard, News and World Map) never ships
in the installer. PM downloads it from the signed catalogue in the separate `itsAtlas-org/PM-Mods` repo,
and PM's own release job never touches the mod signing key. So a PM release that depends on a mod
version (for example, one that moves a feature out of core and into a mod) needs that version
**published first**, and the app tag comes after. Nothing here is automatic and no agent runs it.

1. **Merge the mod's PR into PM `main`.** The folder's `manifest.json` version went up (and its
   `CHANGELOG.md` has the entry); `just mods --base main` and `just build-mods` were green.
2. **Build it yourself at that exact commit** (the merge commit on `main`), on your own machine:
   `just build-mods`, then read the `sha256  file` line `scripts/pack-mod.mjs` prints for
   `mods/<id>/dist/<id>-<version>.pmmod`. Record the sha256 together with the commit.
3. **Open a PM-Mods catalogue PR** that pins `{repo, commit, path: mods/<id>}` and that sha256, and
   merge it. (The first time only, turn on CodeQL default setup in PM-Mods:
   `gh api -X PATCH repos/itsAtlas-org/PM-Mods/code-scanning/default-setup -f state=configured`.)
   **A mod that asks for `map.tiles`, `people.places`, `people.relations`, `health.read`, `trips.read`, `trips.share`, `places.read`, `places.offer`, `calendar.pick`, `calendar.sync` or `voice.words` waits for the app:** list it only once a PM
   release that sets such an entry aside is out (`src-tauri/src/mods/index.rs`, "Set aside"), so
   after the app tag and not before it. An older PM refuses the whole index over a permission it
   doesn't know: it takes no more pauses, removals or updates, for any mod, until the person updates
   PM.
4. **Approve the `mod-signing` run.** The build job checks out the pinned commit and packs it with no
   secrets; the sign job recomputes the sha256, refuses a mismatch, signs, uploads
   `<id>-v<version>` and replaces the signed `index` release (next `seq`, new `expires`).
   **Never make the `index` release immutable**: the sign job must be able to replace its assets.
5. **Check the result.** The `index` release lists the new version and a PM build pointed at it
   installs it. A published version is burned: a bad `1.1.0` is fixed by `1.1.1`, never re-tagged.

Then, before the PM tag (step 4 of the release), two checklist lines. Neither is a network gate in
the release job, so nothing stops a tag that skips them:

- The version in each shipped mod's `mods/<id>/manifest.json` is listed in the PM-Mods index (but
  not yet one that has to wait for the app, step 3 above).
- **The catalogue floor.** `MIN_INDEX_SEQ` in `src-tauri/src/mods/index.rs` equals the live
  index's `seq`, and is **never above it**. The live seq is on the `trusted comment` line (the
  third line) of `index.json.minisig` in the PM-Mods `index` release, as `seq:<n>` between tabs:
  `gh release download index -R itsAtlas-org/PM-Mods -p index.json.minisig -O - | grep '^trusted comment'`.
  A floor above the live seq makes a fresh install refuse the real catalogue; a floor below it
  lets a fresh install be fed an older authentic one. Raise it in the release PR, or in a PR
  before it.

The signed index also **expires**. The sign job gives it 60 days, and a scheduled `Publish` run in
PM-Mods re-signs it about once a month (next `seq`, new `expires`); that run waits for the
`mod-signing` approval like any other. An expired index no longer counts as a good fetch, and
after 30 days without one the Mods tab says the safety list has not been checked. So before a
release, also check that no `Publish` run is waiting for approval and that the index has weeks
left, not days.

---

## Fixing something already shipped — roll forward, never back

There is **one line of versions**, and auto-update keeps every install on the newest
one it is offered (alphas only where they were asked for). So you never go back to patch an old version — you **roll forward**. Fixing
something already shipped is not a special case; it is just normal work on `main` plus
another tag.

1. Land the fix on `main` as an ordinary PR. It bumps the **patch** like any fix
   (`2.0.0-alpha → 2.0.1-alpha`) and adds its own "What's New" entry.
2. Keep going if more fixes are needed — `2.0.1-alpha → 2.0.2-alpha → …`, each its own
   PR, the version walking forward on the single line.
3. When the line is good to ship again, tag a later `main` commit (e.g.
   `v2.0.4-alpha`) — same tag-and-push as any release. Everyone auto-updates to it.

```bash
# (each fix is a normal PR to main that bumps the patch + adds a changelog entry)
# when ready to ship the fixed line, from an up-to-date main:
git tag -a v2.0.4-alpha -m "PM v2.0.4-alpha"
git push origin v2.0.4-alpha                 # CI ships it (maintainer's go-ahead)
```

> **Never branch off a shipped tag to patch it.** There is no second line to support,
> so a back-branch only creates drift. The number always moves forward, and the newest
> tag is always what users get.

---

## Gotchas / never-do

- **Lockstep files always agree.** Never bump some and defer others; the tag must equal
  all of them. `scripts/check-version-lockstep.mjs` is the source of truth for the list
  — confirm against it before editing, don't guess paths.
- **The tag points at the bumped commit.** If you tagged the wrong commit, delete and
  re-push:
  ```bash
  git tag -d v2.0.0-alpha
  git push origin :refs/tags/v2.0.0-alpha
  # fix, then re-tag the correct commit and push again
  ```
- **CI creates the release, not the UI.** Never hand-create a GitHub Release.
- **The signing key never touches a laptop.** It lives only in the GitHub Actions
  secret, with a secure password manager as the offline copy of record. Local
  development (`tauri dev`) never needs it. Never move it into the repo tree — not a
  committed file, a git-ignored file, or a workflow `env:` value.
- **Never change "pre-release" on GitHub by hand.** CI sets it from the tag (see "Alpha and beta" above).
  The updater feed is `releases/latest/download/latest.json`, and GitHub resolves `latest` to the newest
  release that is **not** flagged pre-release (or draft). Flag a beta and nobody is offered it, silently,
  until a newer unflagged release exists. Take the flag off an alpha and everybody gets it.
  Step 6's update test is what proves the feed still resolves.
- **Re-running a failed release.** If the workflow fails after the tag exists (flaky
  runner, transient network), don't invent a new version — re-dispatch the same tag:
  `gh workflow run release.yml -f tag=vX.Y.Z`. If a partial GitHub Release was already
  created, delete it first so the publish step can recreate it cleanly. Only a release
  that never published is safe to re-run this way — once installs have *seen* a
  published release, fixes roll forward instead (see above).
- **Don't invent versions or dependency strings.** Use the **real** values from the
  repo. Made-up versions and made-up dependency versions are a recurring failure mode —
  if you're unsure, read the file, don't guess.
- **A new dependency licence must be allow-listed in two places.** Add it to **both**
  `src-tauri/deny.toml` (the PR gate) **and** `src-tauri/about.toml` (the release
  NOTICE). Both halves of the NOTICE are generated on every PR (the Rust half by
  `just notice-rust`, the npm half by `scripts/generate-npm-notice.mjs`), so a missing
  licence fails the PR, not the release. Regenerate the whole NOTICE with `just notice` (it
  needs `cargo-about` and an `npm ci` first).
- **Cross-platform commands.** PM builds on Windows and also runs/builds on macOS. Keep
  any release scripting shell-agnostic — don't leak PowerShell-only syntax into
  something that also runs on macOS CI, and vice versa. (The git commands above are
  identical on both.)
- **Leave AGPL boilerplate untouched.** Never edit licence headers as part of a bump.
- **SHA-pin every GitHub Action.** Release and PR workflows pin each `uses:` to a full
  commit SHA (enforced by the repo) — never a moving tag or branch.

---

## Definition of done

- [ ] All lockstep files read the release version, and they agree.
- [ ] The version in `mods/atlas.map/manifest.json` (and any other `mods/atlas.*` folder) is listed
      in the PM-Mods signed index, except one that has to wait for the app (see "Publishing a mod",
      step 3).
- [ ] `MIN_INDEX_SEQ` equals the live PM-Mods index's `seq` (never above it), and the index is
      not about to expire (see "Publishing a mod").
- [ ] Release PR merged to `main`; post-merge CI green.
- [ ] Annotated tag pushed, sitting on the bump commit; tag string == version.
- [ ] CI workflow completed: installers built, **signed**, manifest generated, GitHub
      Release created in-repo.
- [ ] Fresh install reports the correct version.
- [ ] An older install successfully **auto-updates** to this release. *(N/A for the very
      first ship — there is no prior install to update from; the fresh-install check
      above is the one that applies. Required from the second release on.)*
</content>
