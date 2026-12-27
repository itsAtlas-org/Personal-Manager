PM desktop release — **v3.235.1-alpha**.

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

**🍎 On macOS 13 or older? Update macOS first.** PM now needs macOS 14 or newer, because the engine behind its search and photo models no longer supports older Macs. Update macOS in **System Settings → General → Software Update** (on macOS 12 or older, **Apple menu → System Preferences → Software Update**) before you click **Restart now**: macOS won't open the new PM until it's on macOS 14. **Intel Macs** no longer receive updates and keep the version they have.

Already clicked **Restart now** on macOS 13 or older, and PM won't open? Update macOS to 14 and PM opens as the new version. If you need PM before you can do that, reinstall the version you had from its release page (everything you have is kept) — but that copy will offer this version again, so don't click **Restart now**, **Restart to update**, **Try again** or **Download it manually** on it until macOS is on 14.

**🐧 Linux.** The **AppImage** updates itself exactly like the Windows app. A **package** install (**`.rpm`** or **`.deb`**) can't self-update — PM only shows a small "reinstall to update" note when a new version lands; download the new package (see the Linux guide below) and run the same install command. Your notes, projects and settings are kept.

## What's new in 3.235.1-alpha

**Your iPhone's contacts and calendars**, an address book that does much more, today's tasks on Focus, and the fixes since v3.221.0.

Three things to know when you update:

- **The document engine sets itself up again, once.** That happens the next time PM needs it, and it needs the internet. **Documents** offers **Set it up now** if you'd rather do it first.
- **Update PM everywhere you use it.** If you share your vault with another account on this computer, update PM there too: once this version has opened the vault, PM 3.221.0 can't open it, and says to update. The same goes for backups: update PM on any computer before you restore a new backup there.
- **Before you change your vault's passphrase, share the vault or make it private,** let any imports and syncs finish and have a recent backup. While it runs, don't add files, chat or save notes. In this version and the ones before it, a file PM writes during the change can end up unreadable. The fix is on its way.

And here's what's new:

- **Apple (iCloud).** Link your Apple account in **Settings › Connectors › Apple (iCloud)** with an app-specific password you make for PM at account.apple.com. Your iCloud calendars show in PM, read-only. Your Apple contacts can be copied in once or kept in sync, and the lists you made on your iPhone arrive as labels. PM sends your changes to iCloud only if you turn that on. Sending is brand new and has had little use on real accounts, so save a copy of your contacts from iCloud.com first (a PM backup can't put iCloud back), and check your first change on your iPhone.

- **People.** Labels can sit under other labels, as deep as you like. Phone numbers carry their country, lay themselves out as you type, and are found however you type them. **Find** looks an address up with komoot's search of OpenStreetMap places and fills it in the way that country writes it; the first time, PM says what it sends and to whom, and asks. Where PM can tell from someone's address or where they are now, it shows how far ahead or behind you they are, like "3 hours ahead · 18:40 there". Every row has a tick box, **Starred first** keeps your favourites at the top, and **Export…** has **Copy as table** for a spreadsheet, a document or a Pinboard note.

- **Contacts that stay in step.** Every account you keep in sync, Google or Apple, has a **Sync** switch to pause it, a choice of what happens to its lists, and one **Remove…** choice. A person's record says when a detail isn't in all of PM, Google and iCloud. If a contact's details changed in two places, PM asks instead of writing over them. And linking Google Contacts, which could stop with "leave every box ticked", should work now.

- **Focus and the briefing.** **Today's tasks** sits under the briefing: tick tasks off, edit them or add one. The briefing now takes in your tasks and the week ahead in your calendar, so those go to the model that writes it (make a calendar Quiet to keep it out). It gives clock times, and on an empty day says so instead of holding on to an old one.

- **The Calendar and the sidebar.** Day, Week, Month, Year and Agenda share one top bar. **Hide done** is now **Show done**, under **Options**, and so are the All or All-day choice, the hours and the Agenda's layout. New events and tasks come from one add button, with more choices behind its arrow. In the sidebar, hold a tab for a second until it lifts, then drag it into place.

- **Chat.** The **Sources** under a reply list only what the reply cited, under the same numbers as in the text. If it cited nothing, PM just says how many files it looked through. A project with only a milestone or a task in it now shows up when you type @.

- **The Pinboard and the Document Map.** The Pinboard works from the keyboard: the arrow keys go from card to card, and **Shift+F10** opens a card's menu to move, resize or file it. Boxes and lists work inside table cells. PM's **Reduced motion** setting now reaches both mods. PM downloads their latest versions by itself.

- **Quieter fixes.** Backups say when a destination can't be reached and when each last received one, watched folders cope with a file that has two names, AI & Models updates without reopening, each model on your own key explains its Effort choice, the numbers in Usage & cost no longer run together, and the parts PM is built on are up to date.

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

**Secrets need a running keychain.** PM stores its encryption keys in the freedesktop Secret Service — KWallet (KDE) or GNOME Keyring — over D-Bus. Every mainstream desktop provides one, so expect a one-time wallet/keyring prompt on first launch. On a minimal window-manager setup you must run one yourself, or PM can't store the key that protects its database.

## Third-party

Windows and Linux builds bundle a relocatable **CPython** runtime from [python-build-standalone](https://github.com/astral-sh/python-build-standalone) for the document features. Python itself is distributed under the PSF License Agreement.

That runtime is not only CPython: it links **OpenSSL, SQLite, libffi, liblzma, mpdecimal, bzip2, expat and zlib**, each under its own terms. PM therefore ships the licence-bearing build rather than the smaller `install_only` one, so every component's licence travels with the binary: `python/licenses/` inside the installed app holds one file per component, CPython's own among them as `LICENSE.cpython.txt`. The licence files come from the exact build PM pins, so they cannot drift from what is actually linked.

PM's own third-party dependencies and their licences are listed in `THIRD-PARTY-NOTICES.txt`, attached to each release: the Rust crates it is built from, and the npm packages compiled into its interface — including the typefaces it self-hosts. It also credits the map data PM embeds: the time zone boundaries that turn a location into a time zone (timezone-boundary-builder, © OpenStreetMap contributors, under the Open Database License 1.0). The Pinboard and the Document Map are mods, downloaded separately, and each carries its own licence and notices.

The document features also install a small set of **Python packages from PyPI** the first time you use them — onto your machine, not inside the installer, which is why they are not in that file. Every one of them is recorded with its licence in `sidecar/licences.json` in the source repository, and a check refuses a package whose terms nobody has read.
