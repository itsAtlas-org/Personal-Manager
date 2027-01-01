PM desktop release — **v3.408.1-alpha**.

## Install

⬇️ **Download ONE file — the one for your system. Ignore everything else on this page.**

🪟 **Windows** — download the file ending in **`-setup.exe`** and run it.
🍎 **macOS** (an Apple Silicon Mac with macOS 14 or newer) — download the **`.dmg`** file, then drag **PM** to **Applications**.
🐧 **Linux (x86_64)** — the **`.AppImage`** runs on any distro and auto-updates like the others; or install the native **`.rpm`** (Fedora/RHEL) or **`.deb`** (Debian/Ubuntu). One-line commands and how to pick are in the **Linux guide** near the bottom of this page.

That's it — nothing else to install. On **Windows and Linux** that one file carries a private Python runtime for the document features; on **macOS** the app fetches one itself if your Mac doesn't have a suitable one. Either way, the first time you use a document feature PM sets up the rest of its document engine, so that first use needs a connection. The Pinboard and the Document Map are **mods**, add-ons that are not part of the installer. If you used them before, PM downloads them the first time you open it after updating; otherwise add them from the **Mods** tab inside PM. Either way that needs a connection.

**🪟 Windows — if a blue "Windows protected your PC" box appears.** The installer isn't code-signed yet, so SmartScreen is cautious. Click **More info → Run anyway**. If Windows instead says **Smart App Control** blocked the app, there is no Run anyway button: Smart App Control only runs signed apps and PM isn't signed yet. Turning it off in **Windows Security → App & browser control** lets the installer run. That is your call to make.

**🍎 macOS — first launch.** PM's alpha builds aren't signed or notarized by Apple yet, so macOS blocks the first open (you may see "PM is damaged" or an "unidentified developer" message). To open it once:

> 1. Move **PM** to **Applications** and try to open it.
> 2. Open **System Settings → Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the PM message; confirm with your password or Touch ID.
>
> Or, in Terminal: `xattr -dr com.apple.quarantine /Applications/PM.app`
>
> This is a one-time step per version and goes away once PM is notarized.

## Already have PM? You don't need this page

PM updates itself. Open your installed copy and it downloads this version quietly in the background, then shows a small banner — click **Restart now** (or later, whenever suits you) and you're on the new version. Your documents, projects, chats and settings are kept. If a version needs anything from you, or changes something on the way, **What's new** below says so.

**🍎 If the banner says the update couldn't apply** (possible on macOS while PM is unsigned): download the `.dmg` above and drag **PM** to **Applications** again, choosing **Replace** when asked. Everything you have is kept — just replace the old copy rather than keeping two around. **Not on macOS 13 or older:** this version won't open there, so update macOS first (next paragraph).

**🍎 On macOS 13 or older? Update macOS first.** PM now needs macOS 14 or newer, because the engine behind its search and photo models no longer supports older Macs. Update macOS in **System Settings → General → Software Update** (on macOS 12 or older, **Apple menu → System Preferences → Software Update**) before you click **Restart now**: macOS won't open the new PM until it's on macOS 14. PM 3.221 and later waits by itself and tells you; an older PM would install an update that macOS won't open. **Intel Macs** no longer receive updates and keep the version they have.

Already clicked **Restart now** on macOS 13 or older, and PM won't open? Update macOS to 14 and PM opens as the new version. If you need PM before you can do that, reinstall the version you had from its release page (everything you have is kept) — but a copy older than 3.221 will offer this version again, so don't click **Restart now**, **Restart to update**, **Try again** or **Download it manually** on it until macOS is on 14.

**🐧 Linux.** The **AppImage** updates itself exactly like the Windows app. A **package** install (**`.rpm`** or **`.deb`**) can't self-update — PM only shows a small "reinstall to update" note when a new version lands; download the new package (see the Linux guide below) and run the same install command. Your notes, projects and settings are kept.

## What's new in 3.408.1-alpha

**Mail from more providers, help with writing it, one sign-in for everything, and two new mods for your travels and the people you know**, with many repairs since v3.361.1.

Three things to know when you update:

- **Update PM everywhere you use it.** If you share your vault with another account on this computer, update PM there too: once this version has opened the vault, an older one can't, and says to update. The same goes for backups: update PM on any computer before you restore a new backup there.
- **PM now keeps a record of its own failures and slow moments**, so that a problem can be looked up later. It stays on your computer, isn't in backups, and PM sends it nowhere. What you do in PM is recorded only if you say yes: PM asks once. **Settings › Data & Security › What PM records** shows it, turns it off, deletes it, or makes a report you can read before you hand it on.
- **The Review tab is now part of Documents.** New files wait under **To review**, one line each. You can approve them in **All files**, **Folders** and **Projects** too, and for half a minute **Undo** puts back what you approved by mistake. **Teach** is a tab of its own.

And here's what's new:

- **Mail from more providers.** Link Yahoo, Fastmail, GMX, your work or a domain of your own in **Settings › Connectors › Other email**, with its password. PM looks for the server and says what the provider wants first, such as an app password. You can file mail there if the server allows it, and send from it once you turn that on. Work mail that Google or Microsoft runs is linked under their names instead. Proton, Tuta and HEY can't be linked.

- **Help with your mail.** With the assistant on, say what a mail should say, under the text or in the **Focus** box, and the assistant writes it. You read it, change it and send it yourself: the assistant never sends. Chats and the Focus box can also answer from your mail, with a link to each mail they used. All of this reads only the accounts you allow, and what it reads goes to the AI model you chose, which can be a company on the internet.

- **A quicker Mail tab.** Select several mails and archive, move, tag or mark them together. One **Undo** takes back an archive, a move or a mark for all of them. Outlook mail can be tagged and marked, but not moved yet. Stack a conversation in one row if you like. Unread mail is bolder. The first copy of a Gmail mailbox is faster, and new mail arrives while it runs.

- **One sign-in.** Link Google or Microsoft once and allow everything: calendar, contacts, files and mail. An account you linked before has **Allow everything**, which asks only for what is missing. Setup asks how much to go through: quick, detailed, or every setting. You find it again in **Settings › General**, **Run setup again**.

- **Open PM from anywhere.** The keyboard shortcut can open a small window with only what you tick: today's briefing, your tasks, what is coming up, and the assistant. Where your computer allows it, it comes up on the desktop you are on or at the mouse pointer. On KDE the Copilot key can open PM too.

- **Calendar and Focus.** PM suggests who a new meeting is with, from your own calendars and contacts, and adds nobody by itself. An event you move or add from Focus stands in the list of what the assistant changed, with **Undo**, and it keeps the end and the time zone you typed. In **Day** and **Week**, the ← and → keys now move one day instead of everything on screen. **Options** in the Calendar changes that.

- **Documents.** Close a document while it is still being saved: PM goes on saving, and if it can't, it says so and keeps your text.

- **Times and numbers your way.** **Settings › General** has a **Region format**: the same as your computer, British (15:30) or American (3:30 PM).

- **Smoother.** PM does less work for each picture it draws, most of all on Linux. The soft light that follows the pointer can be switched off in **Settings › Look**.

- **German, Hindi and Simplified Chinese.** PM finds their words in search, and understands them in questions and in photos. At the first start it goes once, by itself, through what is already indexed, so that Hindi and Chinese words are found. If your search was already set to **Multilingual** and you have files in Hindi, press **Rebuild now** in **Documents** instead. To find things by meaning in these languages, choose **Multilingual** in **Settings › Search** (about 1 GB, once). PM's own screens can be tried in the three languages: turn on **Test more languages** in **Settings › Developer**. No native speaker has checked the texts yet.

- **Meetings.** If you have the Meetings mod, a call's document now says who spoke: You or Others. With a model on your own computer (a 101 MB download, once you ask for it) it tells each voice apart, also in a room, and you give the speakers their names. **Say who spoke** in the Meetings tab turns it off.

- **Mods.** New versions follow shortly after this release, with two new mods. **Travel** keeps your flights, trips and tickets, and shows where you've been. It can bring them in from your calendar, your mail, or an export from Google, when you ask it to. **People Map** shows who knows whom in your contacts. **World Map** can show the flights you have in Travel, and the places you saved in Google Maps. It asks for a new permission, so its update waits for your yes in the **Mods** tab. The mods you have go on working until then.

Every line above has its full story inside the app: open **What's New** from the sidebar for the release-by-release detail.

> This is an **alpha**: expect rough edges, and please report anything that bites.

## 🐧 Linux — the detailed install & update guide

**Download ONE file that matches your system**, then follow its row. Not sure which? Pick the **AppImage** if you want automatic updates; pick the native **rpm/deb** if you'd rather PM just land in your app menu with no fuss.

| Your distro | Download | Install & run | Updates | App-menu icon |
| --- | --- | --- | --- | --- |
| **Any distro** | `PM_*.AppImage` | `chmod +x PM_*.AppImage`, then `./PM_*.AppImage` | **Automatic**, in-app (like Windows/macOS) | Add it yourself |
| Fedora · RHEL | `PM-*.rpm` | `sudo dnf install ./PM-*.rpm` | Manual — reinstall the newer `.rpm` | Added for you |
| Debian · Ubuntu · Mint · Pop!_OS | `PM_*.deb` | `sudo apt install ./PM_*.deb` | Manual — reinstall the newer `.deb` | Added for you |

Every file carries the private Python runtime for the document features, so there's nothing else to install; the first time you use a document feature PM sets up the rest of its engine, which needs a connection. (Tip: to type a filename, press **Tab** to auto-complete it.)

**AppImage — the self-updating one.** The AppImage *is* the whole app in a single file; there's no installer step. Keep it somewhere you own, e.g. `~/Applications/`, so it can replace itself in place when it updates — **don't delete it.** It won't add its own menu entry: run it from the file, or use a helper like [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) to give it an icon. If it won't start and mentions **FUSE**, install the FUSE 2 runtime (`sudo dnf install fuse` on Fedora, `sudo apt install libfuse2` on Debian/Ubuntu) or run it with `./PM_*.AppImage --appimage-extract-and-run`.

**rpm / deb — the native packages.** These are real installers: your package manager copies PM into place, adds the menu entry and icon, and records it — so you can **delete the downloaded package afterwards** (unlike the AppImage). The leading `./` matters — it tells the package manager the file is local, and dependencies are pulled in for you. If the package is refused for being unsigned, allow it once: `sudo dnf install --nogpgcheck ./PM-*.rpm`, or confirm the prompt on Debian/Ubuntu. To update later, download the new release's package and run the same install command; your data is kept.

**Your data outlives any uninstall.** Removing PM (either format, or deleting the AppImage) leaves your vault, your downloaded mods and the regenerable `runtime/` (Python venv + models) under `~/.local/share/Personal Manager`. Clear it from **Settings → Storage**, or from **Settings → Data & Security → Remove PM data**, before uninstalling — or delete that folder by hand.

**App lock.** PM can ask who you are before it opens (Settings → Data & Security → App lock), in your desktop's own password window. The packages bring what that needs; the AppImage has a **Set it up** button there, which asks for an administrator's password once and adds `/usr/share/polkit-1/actions/org.itsatlas.pm.policy`.

**Secrets need a running keychain.** PM stores its encryption keys in the freedesktop Secret Service — KWallet (KDE) or GNOME Keyring — over D-Bus. Every mainstream desktop provides one, so expect a one-time wallet/keyring prompt on first launch. On a minimal window-manager setup you must run one yourself, or PM can't store the key that protects its database.

## Third-party

Windows and Linux builds bundle a relocatable **CPython** runtime from [python-build-standalone](https://github.com/astral-sh/python-build-standalone) for the document features. Python itself is distributed under the PSF License Agreement.

That runtime is not only CPython: it links **OpenSSL, SQLite, libffi, liblzma, mpdecimal, bzip2, expat and zlib**, each under its own terms. PM therefore ships the licence-bearing build rather than the smaller `install_only` one, so every component's licence travels with the binary: `python/licenses/` inside the installed app holds one file per component, CPython's own among them as `LICENSE.cpython.txt`. The licence files come from the exact build PM pins, so they cannot drift from what is actually linked.

PM's own third-party dependencies and their licences are listed in `THIRD-PARTY-NOTICES.txt`, attached to each release: the Rust crates it is built from, and the npm packages compiled into its interface — including the typefaces it self-hosts. It also credits the map data PM embeds: the time zone boundaries that turn a location into a time zone (timezone-boundary-builder, © OpenStreetMap contributors, under the Open Database License 1.0). The Pinboard and the Document Map are mods, downloaded separately, and each carries its own licence and notices.

The document features also install a small set of **Python packages from PyPI** the first time you use them — onto your machine, not inside the installer, which is why they are not in that file. Every one of them is recorded with its licence in `sidecar/licences.json` in the source repository, and a check refuses a package whose terms nobody has read.
