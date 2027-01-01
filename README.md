# PM — Personal Manager

![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)

> [!WARNING]
> **PM is in alpha.** It's usable day to day, but still under active development —
> expect rough edges and changes between versions. Releases carry a semver
> pre-release tag (e.g. an `-alpha` / `-beta` suffix), which sorts below the matching
> stable version.

A local-first desktop app that **archives your knowledge so you can find and use it**
and **gives you one clean view of everything you have going on**. Your data stays on
your device: the local database (settings, search index, metadata) is always
encrypted, and your documents live in a Markdown vault you can keep private to this
device or protect with a passphrase and carry between machines. Little leaves your device:
the model API calls that power chat — to your cloud AI provider, or to a local model server you
run (one on this machine sends nothing off it; a remote or LAN one receives the chats you route to
it) — a launch-time update check, a fetch of PM's signed mod safety list, a one-time first-run download of PM's local models, and — only if
you set them up — a web search for a chat message you switch it on for (what you typed in that
message goes to Brave with your own key; if you also let PM decide when to search, words from what you
typed in a chat can go there without you pressing Web), a calendar fetch (plus the event changes you make, if you
turn on editing for a Google account), the parts of a map you look at, if you turn on streaming, or of an
area you choose to download, a read-only sync of any cloud accounts you connect, and encrypted backups
to your own cloud (or to a folder or a USB drive, which sends nothing).

This repo is the **application code**. Your personal data is never committed — it lives
in a separate, machine-local data directory (see [Where your data lives](#where-your-data-lives)).

> **The always-current feature list is in the app itself.** PM ships an in-app
> **What's New** view, sourced from [`src/lib/changelog.ts`](src/lib/changelog.ts),
> which records every release. This README describes what PM *is* and how to run it;
> the changelog is the canonical, up-to-date record of what it *does* right now.

## What PM does

PM is built around two pillars. This is a curated tour of what makes PM *distinctive* —
not an exhaustive list; the in-app **What's New** is the complete, current record.

### The Archivist — your searchable second brain

- **Ingest almost anything, on-device.** Drag in files, whole folders, photos (read with
  on-device OCR) or spreadsheets (indexed row-by-row, not mangled into one blob) — each is
  converted to Markdown, chunked, embedded and indexed locally in a managed Python sidecar,
  set up automatically on first use. The Markdown vault is the rebuildable source of truth.
- **Index your cloud and your computer.** Connect Google Drive or
  OneDrive, or point PM at a folder on your own machine (iCloud Drive's too, on a Mac or a PC
  with iCloud for Windows), and it indexes what's inside so it turns up in search — reading
  each file to index it, never importing it. Of Google Drive, PM keeps encrypted copies of the
  files you open (or of everything, or nothing: your choice), so they open without the internet
  too. Folders stay live: edit a file and it
  re-indexes within seconds. Word files, Google Docs and text files can be edited in PM and are
  saved back where they live, once you allow it for the account.
- **Grounded answers, with citations.** Ask a question and get an answer drawn from your own
  material, each source cited. Retrieval blends meaning and keywords — and works in
  non-space-separated scripts like Chinese and Japanese — so the right passage surfaces even
  when your wording doesn't match the page.
- **Your conversations are a source too.** Chats with PM fold into the same searchable
  memory: a decision or preference you mentioned weeks ago can resurface later, cited back to
  the exact turn.
- **Sorting review that learns you.** PM proposes a project, tags and importance for each new
  document; you confirm or correct in one pass. Those corrections — and the names and aliases
  you teach it — distil into a short, readable profile that shapes future suggestions.

### The Personal Assistant — one clean view

- **Focus view.** Every project on one screen, each with a single honest status, plus a
  short daily briefing that synthesises your real projects and agenda into "here's your
  picture today."
- **A "what needs your attention" layer.** Approaching deadlines, today's events and
  prep-ahead nudges become stable, tracked items you can mark done — not a paragraph the
  model rewrites each morning. Resolve one and it stays resolved.
- **Milestones & deadlines** on each project feed straight into the briefing, Focus and the
  calendar — sorted by deadline, by name, or by hand — and the same conversation, chat or
  briefing all read from one honest picture of what matters.
- **Per-project view.** Click in and everything narrows to that project: its files beside a
  chat that answers only from them.
- **Chats ask first.** A chat can search the web, so it sees nothing of yours until you allow it. PM asks
  when a question needs your calendar, tasks, files, contacts or notes, for that chat or for every chat.
- **A pinboard to think on (a mod).** A board for notes, checklists and timelines you can drag,
  resize and tidy into folders, with undo when you change your mind. Nothing on it is
  trapped there: a note can become a real document in your vault when it's ready, and a
  timeline can become a project's milestones. If you already used the Pinboard, PM downloads
  it once for you, from the same catalogue as every mod, and copies your board across as it was;
  you switch it on the first time you open it. Anyone else finds it in the Mods tab.
- **A map of your knowledge (an optional mod).** The Document Map lays your documents out by
  meaning — related material clusters together — as a navigable map you can explore. If you
  already had documents, PM downloads it once for you, from the same catalogue as every mod,
  and you switch it on the first time you open it; anyone else finds it in the Mods tab.
- **One calendar, changed where it lives.** Gather Google, Outlook and iCal calendars into one
  agenda — Month, Week, Day, Year and Agenda views, extra timezones down the side, and your
  own working hours — with schedule-aware chat answers and an automatic "Due soon" when a
  one-off event is linked to a project or names it. Your milestones and pinboard timelines show
  alongside as markers you can toggle off. PM only reads your calendars unless you turn on editing for a Google, Outlook or iCloud account;
  then you can create events on its calendars (+ New event, or press c; Shift+C or a click on the
  calendar opens a quick box, and the new event shows as you type), change, drag and delete the
  events you can edit (repeating ones and ones with guests included, asking before anyone is
  emailed), give them a Google Meet call, a formatted description, notifications and a colour,
  duplicate them, move the ones you organise to another calendar you own there, answer
  invitations or remove them from your calendar, and change what Google allows on birthdays and
  events from Gmail; on a calendar
  shared with you to view only, PM can open an email asking its owner for edit access. Outlook
  events have no colours, Meet calls, moves between calendars or "this and following" in PM yet, and
  Outlook always emails guests about a change, which PM says first. Every
  change goes straight to Google, Outlook or iCloud, a save never overwrites a field someone changed there in the
  meantime, and a new event whose save loses the connection is looked for there before it's
  ever sent again.
- **An address book of your own.** People are records with a permanent id, so two Sams never
  collide and a rename never loses anyone: names, emails, phones, addresses, socials, work and
  school, a birthday (a 29 February one asks which day to mark in other years), where you met,
  and the projects they belong to. Import a vCard file from your phone or iCloud, export one any
  time or copy people as a table into a spreadsheet, merge duplicates (with Undo), and keep a timeline of when you met. After a meeting with
  guests PM asks who you met, and remembers. Deleting someone keeps them in a 30-day Trash.
  Link a Google account to copy its contacts in once, or keep them in sync: PM keeps its own
  copy, sends your changes back only after a separate switch, deletes a Google contact only when
  you tick the box, and asks you which side to keep when you and Google changed the same detail.
  Outlook contacts, personal or Microsoft 365, come in the same way, and PM only reads those.
- **Bring your own model.** Choose your model through OpenRouter — separate chat and
  background models, spend at a glance, and zero-data-retention requested on every call. The
  list offers only models a provider will actually serve on those terms, so a model can't
  quietly become the less private option; you can still enter any model id by hand. PM
  starts you on a cheap default; add a second model and turn on auto-switch to get automatic
  fallback when one is rate-limited.
- **Command palette.** A single keystroke (Ctrl/Cmd+K) to jump to any project, file, or past
  conversation.

### Cross-cutting

- **Private by design.** The local store is always encrypted, PM's secrets live in the OS
  keychain (a key you type for a mod is the one exception, kept in the encrypted store), and ingested content is treated as untrusted data — never as instructions.
- **Encrypted, restore-anywhere backups.** Pack your whole vault into a single
  passphrase-protected file, on demand or on a schedule, straight to your own Proton Drive
  or Google Drive, or to a folder or a USB drive, and restore it on any machine.
- **Portable when you want it.** Keep a vault private to one device, or protect it with
  a passphrase to open it from another profile or machine; either way you can export
  everything to plain Markdown at any time. Encryption protects your notes; it never
  locks you in.
- **Optional app lock.** Ask PM to confirm it's you before it opens: with Windows Hello, or
  on Linux in your desktop's own password window, with a fingerprint or a face where your
  system takes one (not on macOS yet). A convenience gate for the window, not a second
  password on your already-encrypted data.
- **Keeps itself current.** Tagged releases are built and signed in CI; each running app
  downloads updates in the background and offers a one-click restart.

## Tech stack

- **Shell:** Tauri v2 (Rust) · **UI:** React + TypeScript + Tailwind (Vite)
- **Store:** one bundled SQLite connection — SQLCipher encryption + `sqlite-vec`
  (vectors) + FTS5 (keyword), all vendored (no system libs)
- **Secrets:** OS keychain (`keyring`) · **Model gateway:** OpenRouter (streaming)
- **On-device ML:** a managed Python sidecar for document conversion, local embeddings,
  and photo OCR — provisioned on first use
- **Design system:** a token-driven, accent-driven OKLCH theme (`src/theme/`) with
  switchable System / Mode / Accent / Depth axes and self-hosted fonts. The full design
  reference lives in [`design-system-docs/`](design-system-docs/); the rules for working
  with it are in [`AGENTS.md`](AGENTS.md#design-system-v2).

For a full tour of the architecture and the rules for working in this repo, see
[`AGENTS.md`](AGENTS.md).

## Prerequisites

- **Node.js** 24+ (LTS) and **Rust** (stable)
- **Python** 3.12 to 3.14 — needed for development (`tauri dev`) and as the base for the
  document sidecar's managed virtual environment, built on first use. PM finds a suitable
  interpreter automatically: `PM_PYTHON`, then versioned names newest-first (`python3.14` …
  `python3.12`), `python3`/`python`, and common macOS locations (Homebrew, python.org) — so even
  a Finder-launched app finds one off its stripped PATH. It also rebuilds the venv if that
  interpreter is older than 3.12 (the floor was 3.10 until Pillow 13, which needs 3.11, and 3.11
  until the 3.12 raise that CI and every installer already ran on); a 3.15 is skipped too. Set
  `PM_PYTHON` only for an unusual setup. (Packaged
  **Windows and Linux** release builds **bundle** a standalone interpreter at build time —
  `npm run tauri build` fetches it via [`scripts/fetch-python.mjs`](scripts/fetch-python.mjs)
  — so end users need no Python install. On **macOS**, packaged apps instead **download** a
  pinned standalone interpreter into PM's data directory on first run **only if** no suitable
  Python is found — so macOS end users need no manual install either. The two use different
  mechanisms because build-time bundling into the signed `.app` is gated on the Apple-signing
  pipeline, whereas a runtime download into PM's data directory isn't — see
  [`docs/MACOS-SIGNING.md`](docs/MACOS-SIGNING.md). Development from source still needs Python
  3.12 to 3.14 on your machine on every platform.)
- **Tauri OS prerequisites:** see <https://tauri.app/start/prerequisites/>
  - Windows: Microsoft C++ Build Tools + WebView2 (preinstalled on Win 11)
  - macOS: Xcode Command Line Tools
  - Linux (dev, Debian/Ubuntu names): `libwebkit2gtk-4.1-dev`, `librsvg2-dev`, `libssl-dev`,
    `build-essential`, `libayatana-appindicator3-dev`, `libdbus-1-dev`, `libasound2-dev`
    (Fedora: `webkit2gtk4.1-devel gtk3-devel librsvg2-devel openssl-devel dbus-devel alsa-lib-devel`).
    On a fresh Windows or Linux clone, run `just fetch-python` (or any `just` compile
    recipe) once before `npm run tauri dev` or a raw `cargo check` — the Tauri build
    script requires the bundled-interpreter resource (`src-tauri/python/`) to exist.

## Run it

```bash
npm install
PM_DATA_DIR=/path/to/a/data/folder npm run tauri dev
```

A dev build refuses to start on the real data folder the installed app uses. Point `PM_DATA_DIR`
at another folder (a copy, or an empty one for a fresh start), or set `PM_DEV_REAL_DATA=1` to use
the real folder on purpose.

On first launch, paste your **OpenRouter API key** (from <https://openrouter.ai/keys>)
into the welcome screen. It's stored in your OS keychain — never on disk or in this
repo. Then start chatting.

## Build a release

A local build (unsigned, for testing the bundle):

```bash
npm run tauri build
```

On Linux that makes the AppImage and the deb. The rpm takes a second step,
`node scripts/bundle-rpm.mjs`, because rpm won't accept the `-` in `-alpha`: the rpm
is labelled `+alpha` inside and keeps the usual `PM-<version>-1.x86_64.rpm` file name.

Shipping a real auto-updatable release is tag-driven and handled by CI: bump the
version, push a `vX.Y.Z` tag (a pre-release suffix like `-alpha`/`-beta` is allowed),
and the installers + update feed publish to this repo's releases. Add a matching
[`src/lib/changelog.ts`](src/lib/changelog.ts) entry for every release. Full steps,
the lockstep version files, and the one-time setup live in
[`RELEASING.md`](RELEASING.md).

**Code signing.** The auto-update feed is cryptographically signed, so updates are
always verified. The **installers themselves are not yet OS code-signed**, so each may
warn once on first launch — Windows SmartScreen (**More info → Run anyway**) and macOS
Gatekeeper (**Open Anyway**); the release notes spell this out for downloaders. The
macOS Apple-signing pipeline is already wired and dormant: add the `APPLE_*` GitHub
Actions secrets and macOS builds sign + notarize automatically, with no code change.

## Installing on macOS

PM on Mac needs an **Apple Silicon Mac (M1 or later) with macOS 14 Sonoma or newer**. Download
the `.dmg` from the releases page, open it and drag **PM** to **Applications**.

Why: the engine that runs PM's search and photo models (onnxruntime) no longer supports Intel
Macs, or macOS 13 and older, so PM's documents, search and map couldn't be set up on those Macs.

- **Intel Macs** stop receiving updates. A PM already installed on one stays on the version it
  has: the update feed no longer lists Intel Macs, so its update check finds nothing. (Its
  document engine already can't be set up there, for the same reason.)
- **PM set to open using Rosetta** (an older PM on an Apple Silicon Mac, ticked in its **Get
  Info** window) counts as an Intel Mac to the update check, so it isn't offered updates either.
  Untick **Open using Rosetta**, or download the new `.dmg`.
- **macOS 13 or older on Apple Silicon:** update macOS first (**System Settings → General →
  Software Update**, or on macOS 12 or older, **Apple menu → System Preferences → Software
  Update**; every Apple Silicon Mac can run macOS 14), then install or update PM. A PM from
  before 3.175 is still offered the update there and can't tell it needs macOS 14, and macOS
  won't open the updated PM until it's on macOS 14 — so update macOS before you click **Restart
  now**. From 3.175 on, PM checks which macOS an update needs before it downloads it, and if
  this Mac's macOS is too old it says so instead.

  Already clicked **Restart now** and PM won't open? Update macOS to 14 and PM opens as the new
  version. If you need PM before you can do that, reinstall the version you had from its release
  page (your documents, projects and settings are kept) — but that copy will offer the new
  version again, so don't click **Restart now**, **Restart to update**, **Try again** or
  **Download it manually** on it until macOS is on 14.

## Installing on Linux

Three formats ship per release, all x86_64 — pick one:

- **AppImage** (any distro; the only self-updating format — it auto-updates like the
  Windows build): download, `chmod +x PM_*.AppImage`, run. Keep it somewhere you own
  (e.g. `~/Applications/`) so it can replace itself in place. If your distro lacks FUSE
  (recent Fedora minimal installs), either `sudo dnf install fuse` (Fedora) /
  `sudo apt install libfuse2` (Debian/Ubuntu) or run with `--appimage-extract-and-run`.
- **rpm** (Fedora/RHEL): `sudo dnf install ./PM-*.rpm` — adds a menu entry and
  icon; the downloaded file is disposable afterwards.
- **deb** (Debian/Ubuntu/Mint): `sudo apt install ./PM_*.deb` — same as the rpm.

A **package** install (rpm/deb) can't self-update: the in-app updater only replaces an
AppImage in place, so PM detects a package install and, rather than a doomed auto-update,
shows a "reinstall to update" note linking to the releases page. Update by installing the
next release's package. If `dnf` refuses the rpm because it isn't signed, allow it once with
`sudo dnf install --nogpgcheck ./PM-*.rpm`.

Two Linux-specific notes:

- **Secrets need a running keychain.** PM stores its encryption keys in the
  freedesktop Secret Service — KWallet (KDE) or GNOME Keyring — over D-Bus. Every
  mainstream desktop provides one; expect a one-time wallet/keyring prompt on first
  launch. On a minimal window-manager setup you must run one yourself, or PM cannot
  store the key that protects its database.
- **Uninstalling** (rpm/deb removal or deleting the AppImage) leaves PM's data —
  including the multi-hundred-MB regenerable `runtime/` (Python venv + models) —
  under `~/.local/share/Personal Manager`. Free it from **Settings → Storage**, use
  **Settings → Remove PM data** before uninstalling, or delete the folder by hand.
  (An rpm `%postun` / deb maintainer script is deliberately not used: it runs as root
  and can't safely enumerate per-user data.)

## Moving between computers (Windows ↔ Linux ↔ macOS)

Your vault travels with an encrypted **backup** (Settings → Backup): one
passphrase-protected `.pmbackup` file containing the database, the Markdown vault, and
your settings. The archive is fully cross-platform — its only lock is the passphrase
you set (the app-lock plays no role in backups).

On the new machine: install PM, then **Settings → Backup → Restore** (from a copied
file, or straight from a USB drive, Proton Drive or Google Drive), enter the passphrase, and
**Switch to restored vault**. The store's encryption key travels inside the encrypted
archive and is re-seeded into the new machine's keychain automatically.

What doesn't travel (by design — re-add on the new machine):

- **API keys and cloud sign-ins** (OpenRouter, Google/Microsoft, iCal URLs) stay in
  the old machine's keychain — re-enter/reconnect them.
- **Watched local folders** point at paths on the old machine, so they show as
  unreachable — remove and re-add them by their new paths. Until you do, their
  already-indexed content **remains searchable and citable** (embeddings and
  summaries live in the database); only opening the full original file needs the
  files present.
- **App lock** re-arms only where the OS can verify (not on macOS yet, and on Linux once
  the system knows PM's question — you're never locked out by a restored setting).
- The Python runtime and on-device models re-download on first use.

## Useful commands

```bash
npm run build                                      # type-check + bundle the frontend
cargo test  --manifest-path src-tauri/Cargo.toml   # run backend tests
cargo build --manifest-path src-tauri/Cargo.toml   # compile the backend
```

## Where your data lives

A stable directory **outside** this repo and the app bundle, so updates never touch it.
It holds the encrypted `pm.sqlite` store and a `vault/` of Markdown (the rebuildable
source of truth). The folder is named **`Personal Manager`** for easy backup:

- Windows: `%LOCALAPPDATA%\Personal Manager`
- macOS: `~/Library/Application Support/Personal Manager`
- Linux: `~/.local/share/Personal Manager`

The folder name is deliberately decoupled from the app's bundle identifier
(`org.itsatlas.pm`, which stays fixed because the OS keychain is keyed to it). Override
the location for development with the `PM_DATA_DIR` environment variable (a dev build refuses
the real folder unless `PM_DATA_DIR` is set or `PM_DEV_REAL_DATA=1`). Encryption and
API keys live in the OS keychain, never in the data directory.

## Privacy & security

Local-first by design. The database is always encrypted at rest (SQLCipher) and PM's own
secrets live in the OS keychain. The one exception is a key you type for a mod: it is kept in
the encrypted database, anyone who can open the vault (a shared vault included) can use it, and
backups and exports leave it out. The Markdown vault's at-rest protection depends on how you set
it up:

- A **device vault** (the default) stores Markdown as plaintext on disk and relies on
  your OS full-disk encryption (BitLocker / FileVault / LUKS) — so enable that. You can
  have PM encrypt the files too, at setup or later in Settings → Data & Security; it is
  off by default, because other tools can then no longer read them.
- A **passphrase-protected vault** additionally encrypts each Markdown file at rest,
  so it stays protected even when shared or carried to another machine.

Either way, you can export everything to plain Markdown whenever you like. Outbound traffic
is limited and enumerable: the model API calls that power chat — to your cloud AI provider
(OpenRouter) by default, or, if you configure one, to a local model server (a server on this
machine sends nothing off it; a remote or LAN server receives the chats you route to it, and PM
refuses to send a token and chats in the clear to a public address); a check for updates on launch
(and the download if you accept one); a fetch of PM's signed mod safety list — two small files from
the project's public `PM-Mods` GitHub release, at launch and every six hours, which send nothing but
a generic `PM-mods/1` user agent and which PM accepts only if they carry the project's signature
(and, for a mod you install from the catalogue, its package and its updates from the same place, checked against that list's hash before PM reads them). PM also installs the Document Map once from that same catalogue, for a vault that already had documents when the Map stopped being built in; the screen where you turn it on says PM downloaded it for you; a look at this project's public list of issues and pull requests on GitHub (`api.github.com`), when you ask in the Focus box for something PM doesn't have or what is coming to it, at most once an hour, with nothing you typed and nothing about you in the request; the websites each installed mod declares it will fetch from and you allow (only those exact hostnames, over HTTPS to the public internet, never to an address on this machine or your network, with no proxy), and, if a mod uses AI, its requests through your own Background AI route with the monthly limit you set; a one-time first-run download of PM's on-device models
and Python dependencies (your local model runner, if you use one, fetches model weights itself —
PM does not); and — only if you turn them on — a web search, for each chat message you switch it on
for (PM sends what you typed in that message to Brave's Search API, `api.search.brave.com`, with your
own Brave key, and sends nothing of your files, your profile or the rest of the chat; it does so even
when your chat runs on a local model. If you turn on "Let PM decide when to search", your chat model is
asked before each answer whether the web would help, and search words taken from what you typed in the
last few messages of the chat can go to Brave without you pressing Web), a calendar fetch (plus the event changes you make,
if you turn on editing for a Google account), a read of the contacts of a Google account you link
for People (plus the changes you make in PM, if you turn on sending them for that account), a read of
the contacts of a Microsoft account you link for People, the parts
of a map you look at in one of PM's own mods (from OpenFreeMap, if you turn on streaming) or of an
area of it you choose to download, the lists of the world's postcodes and towns, if you choose to download them so that PM can
place your people on it (from GeoNames), a read-only sync of the cloud accounts you connect
(Google Drive, Google Sheets, OneDrive), the documents there that you edit in PM, and encrypted backups to your
chosen cloud (Proton Drive or Google Drive; one to a folder or a USB drive goes over the
network only if you choose a network folder). Nothing else leaves the machine from PM itself: it
has no telemetry, analytics, or crash reporting. What fails or is slow it records on your computer
only (Settings → Data & Security), for a report you can read and hand on yourself. It also switches off the usage reporting of the
libraries in its document engine. Two pieces PM relies on do reporting of their own. On Windows,
PM's windows are drawn by Microsoft's Edge WebView2 Runtime, part of Windows, which sends Microsoft
its required diagnostic data whatever Windows' settings say (no app can turn that off), and more
when Windows' optional diagnostic data is on. PM tells it to keep its crash reports on your
computer: if one of its processes crashes, the crash dump stays in WebView2's own crash folder, and
nothing sends it to Microsoft. In a rare run where PM can't confirm that, crash reports follow
Windows' settings for that run: when PM couldn't start WebView2 that way and fell back to its
defaults rather than not opening, when the WebView2 Runtime is too old to have the option, or
possibly the first launch after the update that brings this, if the previous version's WebView2
was still running. And Proton Drive's command-line tool, once installed, reports to Proton if your
Proton account's "Collect usage diagnostics" was on when the tool last signed in, and can send a
crash report if it fails while starting up, before it has read that setting. Settings → Backup
says where to turn the setting off; then disconnect and reconnect Proton Drive there, since the tool
reads it only when it signs in. That is everything PM sends. Apart from the moment a sign-in waits on this computer for its
answer, there is one thing that can reach PM:
an AI app on the same computer, if you connect one (Settings → Data & Security, offered in release
builds on Linux, and hidden on macOS and Windows until PM has been tested there). It is off by default and per computer, talks to
PM through a local socket in a folder only your account can enter (no network port), needs a
token you generate for it, and can only read what you tick for it in this version, so it cannot change anything; what it
reads goes on to that app's own AI provider, outside PM's zero-data-retention promise. The repo
holds code only — see [`SECURITY.md`](SECURITY.md) for the security policy and how to report an issue privately.

## Contributing & releasing

[`CONTRIBUTING.md`](CONTRIBUTING.md) covers the change workflow, the one-command check
gate, and what to verify by hand; [`RELEASING.md`](RELEASING.md) is the release
runbook; and [`AGENTS.md`](AGENTS.md) is the deep orientation for the codebase and its
non-negotiable rules.

## Third-party software

`THIRD-PARTY-NOTICES.txt`, attached to each release, lists PM's own dependencies and their
licences: the Rust crates it is built from, and the npm packages compiled into its interface,
including the typefaces it self-hosts. It also credits the map data PM embeds: the time zone
boundaries that turn a location into a time zone (timezone-boundary-builder, © OpenStreetMap
contributors, under the Open Database License 1.0). Mods are downloaded separately, and each
carries its own licence and notices.

Windows and Linux builds bundle a relocatable **CPython** runtime from
[python-build-standalone](https://github.com/astral-sh/python-build-standalone) for the document
features. Python itself is distributed under the PSF License Agreement. That runtime also links
**OpenSSL, SQLite, libffi, liblzma, mpdecimal, bzip2, expat and zlib**, each under its own terms,
so PM ships the licence-bearing build rather than the smaller `install_only` one:
`python/licenses/` inside the installed app holds one file per component, CPython's own among them
as `LICENSE.cpython.txt`. They come from the exact build PM pins, so they can't drift from what is
linked.

The document features also install a small set of **Python packages from PyPI** the first time you
use them, onto your machine and not inside the installer, which is why they aren't in that file.
Each is recorded with its licence in [`sidecar/licences.json`](sidecar/licences.json), and a check
refuses a package whose terms nobody has read.

## License

Copyright (C) 2026 Bobby Yu

PM is free software: you can redistribute it and/or modify it under the terms of the
**GNU Affero General Public License** as published by the Free Software Foundation,
either version 3 of the License, or (at your option) any later version
(`AGPL-3.0-or-later`).

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the full license text in [`LICENCE.txt`](LICENCE.txt) for
details.
</content>
</invoke>
