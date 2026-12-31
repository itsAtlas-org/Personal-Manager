PM desktop release — **v3.361.1-alpha**.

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

## What's new in 3.361.1-alpha

**A Mail tab, an assistant that plans your day, documents you can change where they live, and a new design in seven looks**, with much more since v3.266.6.

Three things to know when you update:

- **Update PM everywhere you use it.** If you share your vault with another account on this computer, update PM there too: once this version has opened the vault, an older one can't, and says to update. The same goes for backups: update PM on any computer before you restore a new backup there.
- **Chats see nothing of what you keep in PM until you allow it**, old chats included. When a question needs your files, calendar, tasks or contacts, PM asks first, and you allow it for that chat or for every chat. To have chats work as before without being asked, open **What chats can see** in **Settings › Assistant** and set **Files and past chats**, **Calendar** and **What PM learned about you** to **Always**. Without the last one, chats no longer follow the preferences you taught PM, such as the language to answer in.
- **PM looks different.** Slate became Daybook, Editorial became Front Page and Terminal became Strip Bay. Everything you have is still there, and you choose another look in **Settings › Look**.

And here's what's new:

- **Mail.** Read Gmail, Outlook and iCloud Mail in one place, with the look their senders gave them. Answer and write, save and attach files, and see who waits for whom. Make rules in your own words, and put your own tags on mail. In Gmail and iCloud, file a mail with one press in the folder PM expects, and let PM tidy up a full inbox by sender. PM can't move Outlook mail yet, except by a rule that runs in Outlook itself. You link each account yourself in **Settings › Connectors**. Sending, filing in Gmail, and rules that run at Google or Microsoft are each off until you turn them on. In iCloud Mail, filing works once you link it, but only when you press or by a rule you made. Before a mail goes, PM shows every word and everyone who gets it, and nothing is sent until you press **Send** there. Your mail is encrypted on your computer. It isn't in PM's backups, and neither are your tags, rules and unsent drafts. The first copy of a big mailbox can take hours: recent mail comes first, and PM goes on where it stopped. For Gmail you turn on the Gmail API in your own Google project first, and many organisations let only an admin allow it for Outlook.

- **An assistant.** Turn it on in **Settings › Assistant** and it plans your day: what to do first and why, and what you may have missed. Ask it things in the **Focus** box, or tell it "add a task to renew the insurance by Friday" or "move the dentist to Friday at 10". It shows what will change first, unless you let it do small task changes at once, and there is **Undo**. It reads everything you keep in PM, your contacts too unless you switch that off, but not your mail. It uses your Background model until you choose another, and Settings says where your data goes with that model. Press **Plan my day** once and it makes a plan every day, which your AI company may charge for. You can set the most it may cost in a month.

- **Documents.** They open looking like the file they are: Word files, Google Docs, PDFs, slides, spreadsheets and photos. Change a Word file, a Google Doc or a text file right in PM, and **Save** writes it back where it lives, in a watched folder, Google Drive or OneDrive. For Google Drive and OneDrive, PM asks for that permission the first time, for each account. It writes nothing over a file that changed in the meantime. PM's own documents have colours, highlights, alignment, and find and replace.

- **Documents you watch.** With the assistant on, PM can tell you what was added to a document or a folder you watch, and suggest a project for each new entry. You say yes first, unless you let PM file that document's entries by itself.

- **Calendars.** PM can change **Outlook** and **iCloud** calendars too, not only Google's, once you turn it on for each account. Outlook emails a meeting's guests by itself when you change it, so PM says who before you save. iCloud events with guests stay read-only. Put people on an event without inviting them, and let Focus remind you ahead of time.

- **Seven looks**, each in light and dark with three sets of colours: Daybook, Front Page, Strip Bay, Skylight, Plain, Poster and Margin. You can change the font, the corners and how much moves in any of them.

- **Setup and Connectors.** Setup is five short steps and can link your accounts. **Settings › Connectors** shows one card for each account, and **Sync everything** asks them all. PM can bring your **Outlook contacts** into **People**, and read **iCloud Drive** on a Mac, or on a PC with iCloud for Windows.

- **Answers.** For a file in Google Drive, OneDrive or a watched folder, PM now reads the file itself and not only a summary. You can also say that one document replaces another.

- **Your other AI apps.** Claude Code, or another AI app on your computer, can ask PM's assistant, leave suggestions, and add or change tasks and milestones, if you tick that for it in **Settings › Connected apps**. An app you connected before has to be revoked and connected again first. You can undo what it changed.

- **Mods.** New versions follow shortly after this release, with four new mods. **Voice** lets you speak instead of typing, **Meetings** writes down what was said, **Finances** keeps your subscriptions and bank statements, and **Daily quote** shows one a day on Focus. The mods you have go on working until then. Voice and Meetings use a speech model on your own computer (a 651 MB download, once you ask for it), unless you choose a company for it. Tell everyone before you record a meeting.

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
