# PM — Personal Manager

![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)

PM is a desktop app for Windows, macOS and Linux that brings your files, mail, calendars, contacts
and notes together in one place, on your own computer. You can find anything in it, ask questions
about it, and see each morning what matters today.

**[Download the newest version](https://github.com/itsAtlas-org/Personal-Manager/releases/latest)** ·
[Installing on macOS](#installing-on-macos) · [Installing on Linux](#installing-on-linux) ·
[Your data](#your-data) · [Building PM yourself](#building-pm-yourself)

> [!WARNING]
> **PM is in alpha.** It's usable day to day, but still under active development, so
> expect rough edges and changes between versions. Keep a backup (**Settings → Backup**).

This page says what PM is and how to run it. It follows the newest code, so the version you
download can be a little behind it. What each version brought is in the app, under **What's New**
([`src/lib/changelog.ts`](src/lib/changelog.ts)).

## What PM does

### The Archivist: everything you have, findable

- **Takes in almost anything.** Drop in files, folders, photos, scans or spreadsheets. PM reads
  them on your computer, turns them into Markdown and makes them searchable, by meaning as well as
  by word.
- **Connects to where your files already are.** Google Drive, OneDrive, folders on your computer
  and iCloud Drive (on a Mac or a PC). PM indexes what is inside and follows changes. It can keep
  encrypted copies, so that cloud files open without the internet too.
- **Brings your Notion over.** Choose the file that Notion exports, and its pages and databases become
  documents of your own, with their links, lists, tables and pictures.
- **Opens and edits documents.** Word files, Google Docs, PDFs, slides and sheets look like the
  files they are. Word files, Google Docs and text files can be changed in PM and are saved back
  where they live, once you allow that for the account.
- **Files things with you.** PM suggests a project, tags and an importance for each new file. You
  say yes or correct it, and it learns from that. The names you teach it and the preferences you
  set are listed under **Teach**, where you can change or delete each one.

### The assistant: what matters now

- **Focus** is the home screen: every project with one honest status, your day, and a short
  briefing.
- **The assistant** is off until you turn it on. Then it plans your day, answers questions about
  your own things right on Focus, and adds, moves or ticks off tasks and events when you ask. It
  shows you what will change, keeps a log, and can undo it.
- **Chats** answer from your material and name their sources. A chat can also search the web, so
  it sees nothing of yours until you allow it, one kind of data at a time.

### Your calendar, mail and people

- **Calendar.** Google, Outlook, iCloud and iCal calendars in one view. PM only reads them until you
  turn on editing for an account. Without a connection you can still change your own events: PM sends it later. Google calendars
  can be made, named and shared from PM too, and every calendar has the colour its service gives it.
- **Mail.** Gmail, Outlook, iCloud and other mailboxes side by side, with who is waiting for whom,
  rules in your own words, and help with writing. Sending is off until you turn it on, and nothing
  goes before you press Send on a last look at it.
- **People.** An address book of your own, with what you want to remember about each person. It can
  take in Google, Apple and Outlook contacts, and send changes back to Google and Apple if you want
  that.

### Mods

Mods are add-ons you install from the **Mods** tab. Each runs sealed off from the rest of PM and
can only do what you allow. These are PM's own:

| Mod | What it is for |
| --- | --- |
| **Pinboard** | Notes, task lists and timelines on one free board |
| **Document Map** | Your documents on a map, by meaning or by project |
| **World Map** | A map with the people you know and the places you've been |
| **People Map** | Who knows whom among your contacts |
| **Travel** | Your trips, flights, bookings and travel diary |
| **Health** | Steps, sleep and workouts beside what is usual for you |
| **Finances** | Subscriptions: what they cost and when to cancel |
| **News** | News on your topics, straight from the publishers |
| **Voice** | Speak instead of typing, and talk with the assistant |
| **Meetings** | Record a meeting and get a document of what was said |
| **Daily quote** | One of your own quotes a day on Focus |

A new one appears in the tab once it is published. You can also
[make a mod yourself](mods/README.md).

### The AI is your choice

PM works without any AI. With it, you choose which model does what: one that runs **on your own
computer** (PM helps you set it up), one key for many companies through **OpenRouter**, or your own
key for **OpenAI, Google Gemini or Anthropic**. PM asks OpenRouter for zero data retention on every
request. The companies' own keys follow those companies' terms. You see what is spent, and can set
a daily limit.

## Your data

PM has no account and no server of its own, and no telemetry, analytics or crash reporting. Your
things are in a folder on your computer, and the code is open.

| | |
| --- | --- |
| **The database** (mail, contacts, tasks, settings, search) | Always encrypted |
| **Keys and sign-ins** | In your system's keychain. A key you type for a mod is the one exception: it is in the encrypted database |
| **Your documents** | Markdown files you can open with any program. PM encrypts them too if you turn on **Encrypt your files too** or share the vault with a passphrase; otherwise your system's disk encryption protects them, so turn that on |
| **Backups** | One file locked with your passphrase, to Proton Drive, Google Drive, a folder or a USB drive. Nobody can open it without the passphrase, us included |
| **App lock** | Off until you turn it on. PM then asks for Windows Hello, Touch ID or your system's own check, and locks itself after a while and when your computer sleeps or locks. It asks again before an export, a backup you start, or a new connected app or phone. It guards the window; it is no second password on the data |
| **Leaving PM** | Export everything as plain Markdown at any time |

**What leaves your computer.** By itself, PM looks for updates and fetches the signed list of mods
and their safety notices, and downloads its document engine once. Everything else happens because
you set it up: questions to the AI you chose, the accounts you linked, a web search, a map, a
mod's own sites, a backup to your cloud. [`SECURITY.md`](SECURITY.md#what-leaves-your-computer)
lists every one of them and where it goes, and says what the parts PM is built on (such as
Microsoft's WebView2) report by themselves.

**What can ask PM.** Another AI app on the same computer, if you connect one. That is off by
default, offered on Linux only so far, and limited to what you tick.

### Where your data lives

A folder outside the app, so updates never touch it. It is named **`Personal Manager`** and
holds the encrypted `pm.sqlite` and, in `vault/`, your documents as Markdown:

- Windows: `%LOCALAPPDATA%\Personal Manager`
- macOS: `~/Library/Application Support/Personal Manager`
- Linux: `~/.local/share/Personal Manager`

## Installing

Get PM from
[this project's releases page](https://github.com/itsAtlas-org/Personal-Manager/releases/latest)
and nowhere else. The page says which file is for your computer. PM isn't signed for Windows or
macOS yet, so both warn you at the first start; the page shows what to press. After that PM updates
itself, and it checks the signature of every update. Linux packages are the exception, see below.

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
- **rpm** (Fedora): `sudo dnf install ./PM-*.rpm` — adds a menu entry and
  icon; the downloaded file is disposable afterwards.
- **deb** (Debian/Ubuntu/Mint): `sudo apt install ./PM_*.deb` — same as the rpm.

**Which Linux systems PM runs on:**

| System | |
| --- | --- |
| **Fedora** with KDE Plasma | Where PM is used every day |
| **Ubuntu 22.04 and 24.04** | PM 3.408.1 was installed and started there, without a desktop around it. Nobody has worked with it there yet |
| **Debian 12, Linux Mint 21**, and newer ones, and **Fedora** with another desktop | Should work, not tried |
| **Ubuntu 20.04, Debian 11, RHEL 9 and its relatives**, and older ones | Can't work: PM needs glibc 2.35 |

- PM needs a 64-bit Intel or AMD processor, **glibc 2.35** or newer, and for the packages
  **WebKitGTK 4.1**. The AppImage brings its own WebKitGTK. The rpm doesn't check for glibc: on a system that is
  too old it installs, and then PM doesn't start.
- On a kernel **older than 5.13**, or one without Landlock, the document engine has no way to the internet but
  can read your files: PM shows `SBX-4105` for that ([ERROR_CODES.md](ERROR_CODES.md)).
- PM draws its pages with the processor and not the graphics card, because WebKitGTK can crash on closing when
  it uses the card. To try it with the card, start PM with `WEBKIT_SKIA_ENABLE_CPU_RENDERING=0`.

It runs somewhere this table doesn't say, or doesn't where it should?
[Tell us](https://github.com/itsAtlas-org/Personal-Manager/issues/new/choose).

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
- **App lock** re-arms only where the OS can verify (on Linux once
  the system knows PM's question — you're never locked out by a restored setting).
- The Python runtime and on-device models re-download on first use.

## Building PM yourself

[`AGENTS.md`](AGENTS.md) has the full tour of the code and the rules for working in it, and
[`CONTRIBUTING.md`](CONTRIBUTING.md) says how a change is made. The repo holds code only: nobody's data
is ever in it.

### Tech stack

- **Shell:** Tauri v2 (Rust). **Interface:** React, TypeScript and Tailwind (Vite).
- **Store:** one SQLite connection with SQLCipher (encryption), `sqlite-vec` (meaning) and FTS5
  (words), all built in, with no system libraries.
- **Secrets:** the system's keychain (`keyring`).
- **Machine learning on the device:** a managed Python sidecar that converts documents, makes the
  embeddings and reads text in pictures. PM sets it up on first use.
- **Mods:** web pages in a sealed frame, which talk to PM through a fixed set of calls
  ([`mods/README.md`](mods/README.md)).
- **Design:** the looks and their tokens are described in
  [`design-system-docs/`](design-system-docs/) and [`AGENTS.md`](AGENTS.md#design-system-v2).

### Prerequisites

- **Node.js** 24 or newer (LTS) and **Rust** (stable).
- **[`just`](https://just.systems)** 1.42 or newer, which runs every check.
- **Python** 3.12 to 3.14. PM finds it by itself: `PM_PYTHON`, then `python3.14` to `python3.12`,
  `python3` or `python`, and the usual places on a Mac. Set `PM_PYTHON` only for an unusual setup.
  (People who install PM need no Python: Windows and Linux installers bring one, and on a Mac PM
  downloads a pinned one if it finds none.)
- **What Tauri needs on your system:** <https://tauri.app/start/prerequisites/>
  - Windows: Microsoft C++ Build Tools, WebView2 (part of Windows 11) and a native Perl on the
    `PATH`, such as Strawberry Perl, for SQLCipher's OpenSSL.
  - macOS: Xcode Command Line Tools.
  - Linux (Debian and Ubuntu): `libwebkit2gtk-4.1-dev`, `librsvg2-dev`, `libssl-dev`,
    `build-essential`, `libayatana-appindicator3-dev`, `libdbus-1-dev`, `libasound2-dev`.
    Fedora: `webkit2gtk4.1-devel gtk3-devel librsvg2-devel openssl-devel dbus-devel alsa-lib-devel`.
- On a fresh Windows or Linux clone, run `just fetch-python` once before anything compiles: the
  build needs the bundled interpreter (`src-tauri/python/`) to be there.

### Run it

```bash
npm install
PM_DATA_DIR=/path/to/a/data/folder npm run tauri dev
```

A dev build refuses to start on the real data folder the installed app uses. Point `PM_DATA_DIR`
at another folder (a copy, or an empty one for a fresh start), or set `PM_DEV_REAL_DATA=1` to use
the real folder on purpose. `npm run dev:mods` in place of `npm run tauri dev` also lists this
checkout's own mods in the Mods tab.

On the first start PM asks how much you want to set up, and where its AI should run. You can skip
the AI.

### Useful commands

```bash
just check                                         # everything a pull request is checked for
npm run build                                      # type-check + bundle the frontend
cargo test  --manifest-path src-tauri/Cargo.toml   # run backend tests
cargo build --manifest-path src-tauri/Cargo.toml   # compile the backend
```

### Build a release

A local build (unsigned, for testing the bundle):

```bash
npm run tauri build
```

On Linux that makes the AppImage and the deb. The rpm takes a second step,
`node scripts/bundle-rpm.mjs`, because rpm won't accept the `-` in `-alpha`: the rpm
is labelled `+alpha` inside and keeps the usual `PM-<version>-1.x86_64.rpm` file name.

A real release is made by CI from a `vX.Y.Z` tag. The steps, the version files and the signing setup
are in [`RELEASING.md`](RELEASING.md).

## Contributing

Found a bug, or missing something?
[Open an issue](https://github.com/itsAtlas-org/Personal-Manager/issues/new/choose).
For a question or a loose thought there are
[Discussions](https://github.com/itsAtlas-org/Personal-Manager/discussions).
[`CONTRIBUTING.md`](CONTRIBUTING.md) says how else you can help and how changes to PM are made, and the
[code of conduct](CODE_OF_CONDUCT.md) how we treat each other.

**Found a security problem?** Please don't open an issue: [`SECURITY.md`](SECURITY.md) has the private way.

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
