PM desktop release — **v3.266.6-alpha**.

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

## What's new in 3.266.6-alpha

**Write documents in PM, let chat search the web, open PM from anywhere**, contacts that reach Google and iCloud reliably, and a long list of fixes since v3.235.1.

Three things to know when you update:

- **On a Mac, PM now needs Apple Silicon (M1 or later) and macOS 14 or newer.** Update macOS before you click **Restart now**: the section above says how. An Intel Mac keeps the version it has. Nothing changes on Windows and Linux.
- **Update PM everywhere you use it.** If you share your vault with another account on this computer, update PM there too: once this version has opened the vault, an older one can't, and says to update. The same goes for backups: update PM on any computer before you restore a new backup there.
- **If you use your own Google Gemini key** and never chose a model for Background, PM now uses Gemini 3.5 Flash-Lite there, because Google switches the older one off in May. It costs a little more: $0.30 per million tokens in and $2.50 out, where it was $0.25 and $1.50. If you chose Gemini 4 Argon for anything, pick another model in **Settings › AI & Models**: Google has retired it.

And here's what's new:

- **Write in PM.** Open a text or Markdown document you added and press **Edit**, or start one with **New document**. You get a proper page with headings, lists, checkboxes, tables and links. For a PDF, a chat's answer or a Pinboard note, **Edit a copy** makes a document of your own. Files in Google Drive, OneDrive or a folder PM watches are still edited there.

- **Chat can search the web.** Save your own Brave Search key in **Settings › Search** and press **Web** beside the message box, or let PM decide when a question needs it. It is off until you turn it on. What you type in that message goes to Brave with your key, or, if you let PM decide, words from what you typed in the chat. Your files never do. Brave charges per search, and PM doesn't count that in its spending. The pages an answer used are linked under it until PM closes or locks.

- **Open PM from anywhere.** Choose a key, and what it opens, in **Settings › General**. **Ctrl K** (⌘K on a Mac) now does things too: type "add task buy milk", press Enter, and a new task opens with its title filled in, ready to save.

- **People.** A Social section for Instagram, LinkedIn, Facebook and WhatsApp, what someone is to you (Mum, Flatmate, or your own word), **This is me** for your own record, and a person's sections in the order you like. **Find**, which looked addresses up online, is gone, because PM couldn't say what the service behind it kept.

- **Contacts that arrive.** Changes that were stuck on "Waiting to go to Google" now go through, usually within a minute. One detail that Google or iCloud won't take no longer holds up the rest, and PM says which it was. If iCloud ever loses a photo or something else PM left alone, PM stops sending to it and tells you. Sending to iCloud is off until you turn it on, and has had little use on real accounts: save a copy of your contacts from iCloud.com first (a PM backup can't put iCloud back).

- **Calendar, projects and Focus.** Link an event to a project, and drag a milestone to another day. Month shows as many events as fit, with **+N more** to see the rest. Focus tells you when a deadline is close and nothing has moved. Every project can now be deleted.

- **Your files.** PM can encrypt the files of your documents, chats and photos as well as its database: off unless you turn it on, with no password to type. Make a backup first: if your computer's keychain is ever lost, only a backup brings the files back. Backups can go to a folder or a USB drive, and PM keeps working while it makes one. PM also tells you when a backup didn't get somewhere, and why.

- **Changing your vault's passphrase is safe while PM is busy.** PM waits for what it is still writing first. If a change is cut off half-way, PM puts it right the next time you open the vault. (The last release asked you to be careful here.)

- **AI on your terms.** PM can time a model on your own computer and correct its advice with the result. It says plainly when a model from Ollama runs in the cloud, and asks before a Local only job uses one.

- **Mods.** Any mod can show its dates on your Calendar. A mod can use your own AI key once you say yes, for that mod and that company, and your spending limits count it. Two mods are new: **News**, and a **World Map** that follows shortly after this release. It can show your people if you turn that on: PM works out on your computer where their addresses are, and the map itself comes from OpenFreeMap once you choose it.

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
