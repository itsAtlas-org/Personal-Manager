PM desktop release — **v3.221.0-alpha**.

## Install

⬇️ **Download ONE file — the one for your system. Ignore everything else on this page.**

🪟 **Windows** — download the file ending in **`-setup.exe`** and run it.
🍎 **macOS** — download the **`.dmg`** file, then drag **PM** to **Applications**. On a Mac, the document features need Apple Silicon (M1 or later) and macOS 14 or newer; PM itself still installs on an Intel Mac or an older macOS.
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

**🍎 If the banner says the update couldn't apply** (possible on macOS while PM is unsigned): download the `.dmg` above and drag **PM** to **Applications** again, choosing **Replace** when asked. Everything you have is kept — just replace the old copy rather than keeping two around.

**🐧 Linux.** The **AppImage** updates itself exactly like the Windows app. A **package** install (**`.rpm`** or **`.deb`**) can't self-update — PM only shows a small "reinstall to update" note when a new version lands; download the new package (see the Linux guide below) and run the same install command. Your notes, projects and settings are kept.

## What's new in 3.221.0-alpha

The big one: **mods**, add-ons that give PM a new tab or tool, with the Pinboard and the Map as the first two. Plus your own AI keys, an address book, a Calendar that keeps every event, help when you travel, and the fixes since v3.169.1.

**When you update, open PM while you're online.** If you used the Pinboard, PM downloads it as a mod, with your board just as it was. If you have documents, it downloads the **Document Map**, the Map's new name, with your Map settings. Their tabs sit below **Mods** in the sidebar now, and until then they say Installing. Open each one and press **Turn on**. The next time PM needs its document engine it also sets it up again, once, and that needs the internet too.

A few other things change on the way:

- **Your time zone follows your computer.** If PM was set to a different zone, it switches once, and the first time you open **Settings › General › Time zone** it names the old zone, with a button to keep it.
- **Voice input is gone.** PM removes its speech engine and model, which frees up to about 400 MB.
- **Older versions can't restore new backups.** A backup made with this version needs this version or later, so update PM first on any computer you restore one to.
- **One vault, more than one computer or user account?** Update PM on each of them before it opens the vault again. An older PM opens a vault this version has changed without any warning, and the Pinboard and the Map may not work properly in it. An older PM can also clear the Calendar's older events, which this version then downloads again at its next calendar sync.
- **A file listed twice?** If an earlier version turned a file in a folder PM keeps up with into two documents, delete the newer, unsorted copy in Documents, then press **Sync now** for that folder in **Settings › Connectors › Local folders**. The original takes the file back.
- **Developer mode is now set on each computer,** so the update switches it off. If you use it, switch it on again in **Settings › Developer**.

And here's what's new:

- **Mods.** A new **Mods** tab is the home for add-ons that give PM a new tab or tool. Each mod runs walled off from the rest of PM and gets only what you allow: you see what it asks for before it runs, and you can turn any permission off, pause it or remove it at any time. A bar across the top of a mod's page, drawn by PM, names the mod and says **Mod**, which tells it from one of PM's own pages. PM also checks a safety list a few times a day, and pauses or removes a mod that's on it. If PM didn't download the Pinboard or the Document Map for you, add them here whenever you like. In the Pinboard, a link now opens only if it's an https link to a website name; other links show as plain text. Backups include a mod's own data unless you turn that off in **Settings › Backup**.

- **Your own AI keys.** Use your own OpenAI, Gemini or Anthropic key as well as OpenRouter. Each is off until you turn it on in **Settings › AI & Models › Your own keys**, and PM checks a key when you save it. A request to your own key isn't zero data retention, and PM says so wherever you choose it. A free Gemini key isn't used in the UK, the EEA or Switzerland, where Google's terms allow only paid keys. PM goes by your computer's time zone, so it also won't use one when the zone can't say where you are, such as UTC, and it says what it read when it refuses. Mods never get your own keys.

- **One list of models for Chat, one for Background.** Put any mix in each: models on OpenRouter, on your own keys, or the model on this computer. PM moves down the list only when a model fails before it has charged you, and never uses a model that isn't in your list, so the order of the list replaces the old auto-switch setting. If you never edit a list, PM answers just as before, though saved models it wasn't using no longer show.

- **AI costs in hand.** Set a daily spending limit for each provider, off until you set one: once it's reached, PM pauses only that provider until midnight and doesn't move the reply to another company by itself. It counts what PM logged, so for a hard stop also set a limit in your provider's account. When a reply can't be answered, chat says why in plain words and offers other models for that reply, one click each. **Usage & cost** now shows which way each call went.

- **People, your own address book.** Keep numbers, emails, birthdays, where you met and a timeline of when you met. After a meeting with guests, **Focus** asks **Who did you meet?** (for up to two weeks), and so does the meeting's own card in the Calendar: guests who accepted start ticked, so saving it is usually one press. When you invite people to an event, **Add guests** offers the matching people from People. Import contacts from your phone or iCloud with a vCard file, merge duplicates (with Undo for 30 seconds), export to a vCard file, and find anyone with Search. In **Settings › Connectors** you can copy your Google contacts in once, or keep them in sync and turn on sending if you want your changes to reach Google too: until you do, PM changes nothing in your Google contacts. If you connected Google with your own Google Cloud project, turn on its People API; PM links to the setting if it's off.

- **A Calendar that keeps everything.** Scroll back years, and Search (**Ctrl+K**, or **⌘K** on a Mac) finds past events as well as coming ones. The first sync after the update can take a while on a busy calendar. When you click an empty spot to make an event, an **Event | Task** switch lets you make a task there instead. The Agenda has **Hide done**, and Month, Year and the Agenda have an **All | All-day** switch. Month and Year scroll without stopping, a sideways swipe in Week no longer flicks the dates back and forth as it settles, and editing your events now works in the pop-out Calendar.

- **Help when you travel.** Focus, your deadlines, the briefing and chat follow your computer's time zone, and if you set the zone by hand in **Settings › General › Time zone**, you can now search for it. When your Google calendar has a flight and this computer is still on the zone you left, Calendar and Focus say so, and Day and Week can show the new zone, or keep home, as an extra column. On Linux, if you installed PM from the .rpm or .deb package (not the AppImage), you can also let PM check where this computer is, in **Settings › General › Time zone**: it's off until you turn it on, and PM never saves or sends the position, though your system's location service may ask an online service to work it out. PM never changes your computer's time zone for you.

- **Right-click menus across PM.** Calendar events, tasks, milestones, Runway cards, files, chats and projects in the sidebar, Focus cards, Review rows and chat answers each have a menu of what you can do there. **Shift+F10**, or the Menu key, opens it from the keyboard. Every button you had is still there: the menus repeat them, with a few new Copy choices. Right-click a sidebar tab to pin it to the top or hide it.

- **Connected apps, on Linux.** Let an AI app on this computer read from PM while PM is open, so it can look up your tasks, projects, milestones and coming events when you ask it something. Turn on **Let apps on this computer read PM** in **Settings › Data & Security › Connected apps**, then connect each app: PM shows you a configuration once, to paste into that app's MCP settings (the app has to support MCP). If you lose it, revoke the app and connect it again. Apps can read, never change anything. Documents are searched only if you tick **Documents search** for that app, events marked private are included, events you declined and events on quiet calendars are left out, and your contacts and who is invited to an event never are. What an app reads goes to that app's own AI provider, outside PM's zero data retention promise. Any program running as you on this computer could read an app's saved configuration and use its key, so revoke an app you no longer use.

- **Quieter improvements.** PM no longer tells OpenRouter it is the app making your requests, the document engine no longer sends usage reports or details about your computer, and a picture in a document or chat answer shows as its description instead of a broken image. On a Mac, PM's windows no longer check web addresses with an online service, and on Windows PM now asks Windows to keep their crash reports on your computer. **Save as note** under a chat answer works again. You can turn off the Calendar's single-key shortcuts in **Settings › Accessibility › Keyboard**, fields and switches have clearer edges, and help mode explains the sidebar and Documents. A file renamed in a folder PM keeps up with shows its new name, and a folder moved into one shows in Documents within a minute. Backups check there is enough free space before they start, and say plainly when the disk is full. And several security updates.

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
