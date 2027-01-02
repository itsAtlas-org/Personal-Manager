# Security Policy

PM holds people's mail, files and calendars, so we take its security seriously. It is also alpha
software by a very small team: we answer as fast as we can and say honestly what we know, and there is
no bug bounty.

- [Reporting a vulnerability](#reporting-a-vulnerability)
- [Supported versions](#supported-versions) and [what is in scope](#scope)
- [Keeping yourself safe](#keeping-yourself-safe): what you can do
- [How PM protects your data](#how-pm-protects-your-data)
- [What leaves your computer](#what-leaves-your-computer)
- [Where things are kept](#where-things-are-kept)
- [What a stolen sign-in could do](#what-a-stolen-sign-in-could-do)
- [Each part in detail](#each-part-in-detail)

## Reporting a vulnerability

**Please do not open a public issue for security bugs.** Public issues are
visible to everyone before there's a fix.

Report privately through GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Fill in the form — this opens a private advisory only the maintainers can see.

Please include:

- **Steps to reproduce** (a proof of concept if you have one).
- The **affected version** (see Settings → What's New, or the title bar).
- The **impact** as you understand it — what an attacker could do.
- Any **diagnostic code** PM showed (e.g. `SBX-2104`) and, for a sidecar-sandbox
  concern, the **Developer mode → Sidecar sandbox** readout. See
  [`ERROR_CODES.md`](ERROR_CODES.md) for what the codes mean.

What to expect:

- A **best-effort acknowledgement within a few days**. We're a small team, so
  this isn't a guaranteed SLA.
- **Status updates** as we investigate and work on a fix.
- **Coordinated disclosure** — please give us reasonable time to ship a fix
  before disclosing publicly. We'll credit you if you'd like once it's resolved.

## Supported versions

PM auto-updates, and only the **most recent release** receives security fixes.
Older versions are unsupported — if you're on one, update to the latest
release. From 4.0.0 on that is the newest beta, or the newest alpha if you asked to be
told of those. There are no long-term support branches.

| Version              | Supported          |
| -------------------- | ------------------ |
| Latest release       | :white_check_mark: |
| Any earlier build    | :x:                |

(Versioning note: the earliest pre-release builds were tagged `1.x`, sorting
below the first public `2.0.0-alpha`; alpha releases have continued from there.
Whatever the number, only the newest release is supported.)

## Scope

**In scope:**

- The **PM desktop app** (Tauri/Rust backend + the web frontend).
- **Mods**: a way out of the sealed frame, past a permission or past the signature check, and the signed catalogue
  in [PM-Mods](https://github.com/itsAtlas-org/PM-Mods).
- **The assistant, chats and connected apps**: a way for a document, a mail, a web page, a mod or an app to see or
  change something you didn't allow.
- The **Python sidecars** (document conversion, embeddings and on-device photo OCR; speech to words).
- The **build / release / signing pipeline** (CI, the signed update feed, the updater).

**Out of scope:**

- **Third-party providers**: OpenRouter, the other companies you link, and the AI models themselves. Report
  those to the relevant vendor.
- **Mods by other people.** Tell their maker. If PM should stop one, tell us too, in the same private way.
- Issues that **require an already-compromised host or OS** (e.g. malware or an
  attacker who already has your account, your keychain, or filesystem access).
- **Social engineering**, phishing, or physical access.

## Keeping yourself safe

Many break-ins begin with a small mistake, not with a hole in a program. These help most:

- **Get PM from one place only:**
  [this project's releases page](https://github.com/itsAtlas-org/Personal-Manager/releases/latest).
  Mods come from the Mods tab inside PM. Be wary of a PM that somebody sends you.
- **Nobody from PM will ask for your passphrase, a key or a code**, by mail, in a chat, in an issue or on
  a website.
- **Turn on your system's disk encryption** (BitLocker, FileVault or LUKS), and lock the computer when you
  leave it. If other programs needn't read your documents, turn on **Encrypt your files too**
  (Settings → Data & Security).
- **Give backups and shared vaults a long passphrase you use nowhere else,** and keep it in a password
  manager. PM has no way to recover one. Keep a backup somewhere other than this computer.
- **Link only what you use.** Reading, editing and sending are separate switches where the service allows
  it, so leave off what you don't need, and disconnect an account you no longer use. Where a provider
  offers app passwords, use one of those.
- **Share a vault only with people who may read all of it.** Whoever can open it can read what is in it.
- **Know where your AI runs.** A cloud model gets the text it needs for an answer. A model on your computer
  sends nothing. An AI app you connect passes on what it reads to its own provider.
- **Install mods from makers you trust,** and allow only what fits what the mod does. A mod marked as
  checked by nobody is just that.
- **Look before you share a screenshot or a file** in an issue: everybody can read it. The report PM makes
  for sending has nothing of yours in it (Settings → Data & Security → What PM records).

## How PM protects your data

- **Local first.** Your data is on your own machine. PM has no server and no account of its own, and
  no telemetry, analytics or crash reporting.
- **Encrypted store.** The database is always encrypted (SQLCipher), with a key in the system's keychain.
- **Secrets stay in Rust.** Keys and sign-ins are in the keychain, and PM's Rust side never hands one back to
  the window.
- **Everything that comes in is data, never instructions.** Documents, mail, calendar feeds, web pages and
  model output can't make PM act on your behalf.
- **A change needs your yes.** What the assistant or an app suggests waits for you, unless you allowed that
  kind of change yourself, and it stands in a log with an undo.
- **Mods are sealed off.** A mod runs in a frame of its own. It has to ask PM for everything, and PM checks
  each call against what you allowed ([more](#mods)).
- **Signed updates.** PM installs only updates and catalogue mods that carry the project's signature.

A bug matters most in the **encrypted store**, in **how secrets are handled**, and in the **signed release
and update pipeline** (a bad update is the strongest way to reach somebody's computer). Reports that touch
those are the most valuable.

## What leaves your computer

This is the whole list. Nothing else leaves the machine from PM itself.

### By itself

- **An update check** at launch, against the signed release feed, and the download if you accept an update.
- **The mod safety list**: two small files from the project's public `PM-Mods` GitHub release, at launch and
  every six hours. The request holds nothing but a generic `PM-mods/1` user agent, and PM accepts the list
  only with the project's signature. A mod you install from the catalogue, and its updates, come from the
  same place and are checked against that list's hash before PM reads them.
- **The Document Map, once**, from that same catalogue, for a vault that already had documents when the Map
  stopped being built in. The screen where you turn it on says so.
- **PM's on-device models and Python dependencies**, once, at the first run. (Your local model runner, if you
  use one, fetches model weights itself.)
- **The model that reads Hindi in pictures**, once, when photo text recognition is installed and a photo needs
  it, from Hugging Face (`huggingface.co`). The photo stays on your computer.
- **The model that says what a photo shows**, once, when you press its button in Settings → Search, from Hugging
  Face (`huggingface.co`) too. It runs on your computer, and no photo leaves it.

### The AI you chose

- **Model calls** go to your cloud AI provider or, if you set one up, to a local model endpoint. A server on
  this machine sends nothing off it. A remote or LAN endpoint receives the requests you route to it, and PM
  refuses to send a token and chats in the clear to a public address.
- **A mod that uses AI** makes its requests through your own Background AI route
  ([more](#a-mods-ai-use-and-its-money-limit)).
- **Speech**: what you say into PM's text boxes, or to the assistant in a talk, once you have chosen
  OpenRouter, OpenAI or ElevenLabs in Settings → Voice, and what the assistant answers you aloud once you have
  chosen OpenRouter or ElevenLabs for that ([more](#speech)).
- **Speech models**: the one you press Download for in Settings → Voice, the one that tells voices apart in
  Meetings, and the voice PM answers with in a talk, from Hugging Face (`huggingface.co`), with a fixed
  `PM-speech/1` user agent and nothing about you. With those, the sound of what you say, and the reading
  aloud, stay on your computer. PM opens the microphone only when you press its button or shortcut, and in a
  talk again after each answer until you pause or end it. It shows the microphone while it is open and doesn't
  save the sound. For a meeting you record it also hears what your computer plays, unless you turn that off,
  and keeps the sound, encrypted, until it is written down.

### Looking something up

- **A web search**, for each chat message you switch it on for, each line in the Focus box you press "Search
  the web" for, or, if you let PM decide, one it decides needs it ([more](#web-search)).
- **A link you save**, once, when you press "Look at the link". PM opens the page over HTTPS on the public
  internet, never an address on this machine or your network, with no cookie and a fixed `PM-link/1` user agent.
  For a YouTube link it asks only YouTube's public address for a title and a channel
  (`www.youtube.com/oembed`), and Instagram, TikTok, Facebook, X, Threads and LinkedIn it asks nothing. The site
  sees your internet address and the link. Saving asks the web nothing. What the page says is kept as a document
  that somebody else wrote (`src-tauri/src/saved_links/`). A page can also come from the browser on this computer,
  through the extension in `extension/` and the address `atlas-pm:`. Any website and any program can open such an
  address, once the browser has asked you, so it only fills in PM's window: nothing is saved and no site is asked
  before you press a button there.
- **This project's public list of issues and pull requests** (two fixed addresses on `api.github.com`,
  `src-tauri/src/pm_public.rs`), when you ask in the Focus box for something PM doesn't have or what is coming
  to it, at most once an hour, with nothing you typed and nothing about you in the request.
- **This project's public list of releases** (one more fixed address on `api.github.com`), once at each start,
  if you switched on "Tell me about alpha releases".
- **A search in Google Drive, Gmail and Google Calendar** for a question you ask, if you link an account for
  searching live and tick them, from Google's own servers for AI tools (`drivemcp.googleapis.com`,
  `gmailmcp.googleapis.com`, `calendarmcp.googleapis.com`), only ever read ([more](#searching-google-live)).

### The accounts you link

| What | Where it goes | What PM does there |
| --- | --- | --- |
| **Calendars** | The calendar's own service | Reads. Once you turn on editing for a Google, Outlook or iCloud account, it also sends the event changes you make |
| **Google Contacts** | `people.googleapis.com`, and `openidconnect.googleapis.com` to ask which account signed in, and, without your sign-in, `*.googleusercontent.com` for the contacts' photos | Reads. Once you turn on sending for that account, it also writes the changes you make in PM ([more](#google-contacts)) |
| **Apple (iCloud) contacts and calendars** | Apple's own hosts only: `contacts.icloud.com`, `caldav.icloud.com` and the `*.icloud.com` servers they send PM on to, with an app-specific password you made for PM | Reads. Once you turn on sending contacts, or editing calendars, it also writes the changes you make in PM ([more](#apple-icloud-contacts-and-calendar)) |
| **iCloud Mail** | `imap.mail.me.com` | Changes only what you press or a rule you made says: a mail moved to a folder or marked read, a folder made |
| **Outlook contacts** | Microsoft Graph, `graph.microsoft.com` | Reads, and asks for no permission to change them ([more](#outlook-contacts)) |
| **Gmail** | `gmail.googleapis.com` | Reads. Once you turn on filing, it also changes what you press or a rule you made says: a mail moved to a label or marked read, a label made, and, once you allow it, the filters you have PM make there ([more](#gmail)) |
| **Outlook Mail** | Microsoft Graph, `graph.microsoft.com` | Reads, but for the mail you send and, once you allow it, the mail you file and the rules you have PM make there ([more](#outlook-mail)) |
| **Other mail** | The one mail server you name or accept. To find it, PM asks the domain of the address you type whether a mail server is there, with no password | Reads, and moves a mail when you say so ([more](#mail-at-other-providers)) |
| **Mail you send** | The services above, `smtp.mail.me.com` for iCloud, or the server for sending you turned on | Only once sending is on, and only when you press Send ([more](#sending-mail)) |
| **Google Health** | `health.googleapis.com` | Reads what you tick ([more](#google-health)) |
| **Google Drive, Google Sheets, OneDrive** | Google and Microsoft | Reads. PM changes something in one case only: you open a document from there for editing, allow it for that account when PM asks, and press Save (`docs.googleapis.com` joins the hosts then) |
| **Encrypted backups** | Your own cloud, a folder or a USB drive | One to a folder goes over the network only if you choose a network folder ([more](#backups)) |

**Pictures in a mail** are fetched when you press Show pictures, or for every mail from a sender you said so
for, from wherever the sender keeps them, over https, with no cookie and nothing about you or PM. That site
sees your internet address and that the picture was fetched, which can tell the sender that you opened the
mail.

### A phone you link

**What your computer and your phone tell each other**, once you link the two. It goes straight from one to the
other; to find each other they ask a public relay, `*.relay.n0.iroh.link` ([more](#a-linked-phone)).

### Maps and mods

- **The websites a mod declares and you allow.** A mod reaches only those exact hostnames, over HTTPS on the
  standard port, to the public internet only and never to an address on this machine or your network, with no
  proxy, and a fixed `PM-mod/1` user agent.
- **A map**, if you turn on streaming it for one of PM's own mods: the parts you look at, and the parts of an
  area you press Download for. Each is fetched by its place in the map's grid from OpenFreeMap
  (`tiles.openfreemap.org`), with a fixed `PM-map/1` user agent and nothing about you. The site and its network
  provider, Cloudflare, see your internet address, as any website does, and so which area you asked for. Once
  one of those mods has asked where your people are, PM streams the map no nearer than a town, until it shows
  them no more or you say otherwise.
- **The lists of the world's postcodes and towns**, if you press Download for them, from GeoNames
  (`download.geonames.org`), which sees your internet address and that you asked for the whole world's, never a
  country. PM looks up addresses, and the town a photo was taken in, on your computer and sends none of them.

### What the parts PM is built on report

PM records its own failures, and with your yes what you do in it, on this computer only (Settings → Data &
Security → What PM records). A report leaves only when you save or copy one yourself. The report to send has
nothing of yours in it: no names, words, files or accounts, nothing you did, and no times of day. A log of what
you ask the assistant, word for word, exists only if you turn it on in the Developer tab, and stays on this
computer the same way. PM also switches off the usage reporting of the libraries in its document engine
(onnxruntime, huggingface_hub, hf-xet) and the system profile pip would send PyPI.

Two components do reporting of their own. Beyond WebView2's crash dumps, PM can't change either:

- **Microsoft's Edge WebView2 Runtime**, on Windows, sends Microsoft its required diagnostic data (no app can
  turn that off) and optional data when Windows allows it. PM starts it with custom crash reporting on
  (`IsCustomCrashReportingEnabled`), so its crash dumps stay on the computer, in WebView2's own crash folder.
  Three runs are exceptions, where crash reports follow Windows' settings: one where PM had to fall back to
  WebView2's default environment, and one on a WebView2 Runtime too old to have the option (both leave its
  webview engine unsealed), and possibly the first launch after the update that brought this, if the previous
  version's WebView2 browser process was still running, which may not show as unsealed.
- **The Proton Drive CLI** reports to Proton if the Proton account's "Collect usage diagnostics" was on when the
  CLI last signed in (it reads the setting only then), and can send a crash report if it fails while starting
  up, before it has read the setting. Settings → Backup says where to turn the setting off; then disconnect and
  reconnect Proton Drive there.

### What can reach PM

Three things. While a sign-in is open in your browser, PM waits on this computer for its answer. An AI app on
the same computer can ask PM, if you connect one
([more](#connected-apps-the-one-standing-way-in-for-other-programs)). And a phone you linked can reach PM over
the network, for which PM keeps a port open while the link exists ([more](#a-linked-phone)).

## Where things are kept

### The encrypted store

The **SQLCipher store** (settings, mail, contacts, search index) is encrypted with a key held in the OS
keychain. The webview's **`localStorage` holds interface state only**: theme and accent, panel sizes, view
modes, which sections you have folded away. Anything that names your content (project names, calendar ids, the
cloud accounts you back up to, the Google account you last added a contact to) lives in the encrypted store,
not beside it.

### Your documents

Your **documents live in a plaintext Markdown vault** unless you turn on "Encrypt your files too" (off by
default; the key is in the OS keychain) or protect the vault with a passphrase. So their at-rest protection
relies on your own OS full-disk encryption (BitLocker, FileVault or LUKS): a deliberate choice to keep your
notes openable by any tool, not a gap to report.

If you share a vault with another account on the same PC, **changing its passphrase never transfers ownership
without an explicit confirmation**. A re-key carries the recorded owner forward, and a takeover is a separate,
confirmed act that PM records in the vault's tamper-evident metadata.

**Your own places** (home, work and others you named in the Teach tab) are in the encrypted store and in your backups. PM asks nobody
online where one is, no AI gets any, and of the mods only PM's own World Map, if you allow it. In a shared vault PM shows them to
the vault's owner alone, but whoever can open a shared vault holds the key to its store, and the places are in that store like
the rest: don't add your home in a vault you share with somebody who shouldn't know it (INVARIANTS.md I-60).

### Connected files

**Copies of cloud files** that PM keeps (Settings → Connectors: the files you open, everything, or nothing) lie
beside the store, each encrypted with a key of its own that is only in the store, also when your vault isn't
encrypted. They are in no backup unless you turn that on, which then holds them as they are, encrypted;
they are in no export, and they go when you disconnect the account.

**What PM keeps of a connected file's text** is your choice (Settings → Search): a short summary alone, also its
words with their places, from which the text could be pieced together, or the whole text. Both are in the
SQLCipher store and nowhere else, so an encrypted backup of PM has them. Choosing less deletes what is no longer
kept, and disconnecting a Google Drive account deletes all of it.

### Backups

A backup is one file locked with your passphrase. Whoever has the drive or the cloud account sees its name and
size, and needs the passphrase to open it. In a folder or on a USB drive there is also a small file with a
random number that PM knows the folder by. It stays when you stop using the folder, and you can delete it once
no PM backs up there.

### Keys and sign-ins

**How PM's secrets (the database key, your API keys, any OAuth tokens) are stored differs by platform.**

- On **macOS** they share a *single keychain item*, so one "Always Allow" covers all of them instead of a
  separate prompt per secret. That is a deliberate trade-off, and worth stating plainly: the single grant is
  *coarser* than a per-secret grant, so any code running as PM, once you allow it, can read every secret rather
  than just the one it asked for.
- On **Windows and Linux** each secret is its own keychain item, because Windows Credential Manager caps one
  credential at 2560 bytes and PM's secrets together exceed it. Neither platform prompts per item, so nothing is
  lost by keeping them separate.
- On **Windows**, a secret PM saves for the first time (an API key added where none was saved, an account
  connected for the first time, the database key of a new install) is kept in Credential Manager for **this
  computer only** (`CRED_PERSIST_LOCAL_MACHINE`), so it doesn't follow you to other PCs with a work or school
  roaming profile. A secret saved before keeps the setting it had, and PM keeps that setting when it updates it,
  so no other computer that shares it loses it and nothing needs reconnecting. Two limits follow. A secret that
  already roams keeps roaming, even when PM replaces its value, until it is removed and saved again (by
  disconnecting and reconnecting an account, or, for the OpenRouter keys and the database key, only through
  Remove PM data). And on a roaming profile shared with a PC running an older PM, that PC may still save roaming
  copies.

**A mod's saved keys are the one exception to "the OS keychain".** A key you type for a mod (a password or API
key for a site the mod declares) is kept in PM's encrypted database, not in the keychain, because the keychain
holds the database key itself and Windows caps how much one item can hold. Anyone who can open the vault can
read it, which includes another account that shares the vault. A key is bound to the one site and header the mod
declared when you saved it and is only ever added by PM to a request to that site; the mod never sees the value.
Backups and exports leave mod keys out, so after a restore you type them again.

## What a stolen sign-in could do

Every permission you give PM is also worth something to a thief, so PM asks for each one only when you turn on
what needs it.

- **Calendar editing.** A Google account with editing on holds a token that can create, change and delete events
  on every calendar that account can edit, put them on another of its calendars, add video calls, and send
  invitations, and replies to invitations, in its name. "Turn off editing" in PM stops PM using it at once but
  doesn't narrow what Google granted. Disconnecting the account removes the grant at Google only when nothing
  else in PM uses that account; while Google Drive, backups or Contacts still do, the calendar write permission
  stays granted until you remove PM at myaccount.google.com/permissions. If you also let PM make and share
  calendars, a permission asked for separately the first time you use it and together with the rest by "Link
  everything", that token can make, rename, share and delete whole calendars (`calendar.calendars`,
  `calendar.calendarlist`, `calendar.acls`). PM itself never deletes one, and shares one only after you said yes
  to who gets to see what. An Outlook account's token is the same
  (`Calendars.ReadWrite`): Outlook emails guests by itself. It also reads the mailbox's settings
  (`MailboxSettings.Read`), of which PM asks for the category names and colours alone. The calendars others shared
  with it are asked for separately (`Calendars.ReadWrite.Shared`). You take the access back at account.live.com or
  myapps.microsoft.com.
- **Sending changes to Google Contacts.** A Google account with that on holds a token that can change and
  permanently delete every contact in its address book, not only the ones PM made. Turning sending off or
  stopping syncing stops PM using it at once but doesn't narrow what Google granted, which is removed only when
  nothing else of PM's (Calendar, Google Drive, backups) uses that account, or when you remove PM at
  myaccount.google.com/permissions.
- **Editing documents in Google Drive or OneDrive.** Neither company offers a permission for the one file you
  edit, so an account you allowed it for holds a token that can change and delete every file it can reach. PM
  asks on your first Edit there and never at sign-in. It uses the token for the document you save and nothing
  else (`INVARIANTS.md` I-43), and disconnecting the account ends it in PM.
- **Mail, iCloud, health and live search** are described with each of them below.

## Each part in detail

### Mods

PM's own mods, and any it lists, come as signed packages from the catalogue in
[PM-Mods](https://github.com/itsAtlas-org/PM-Mods). PM checks the signature, and keeps a signed safety list with
which it can pause or remove a mod that turned out to be a problem. Neither says that a mod is good: PM can't check
that. Each mod runs in a sealed frame and reaches PM only through a fixed set of calls, each checked against what you
allowed. A mod nobody has checked (an unsigned one) may read your data or use the internet, never both, and starts
with everything off. It also can't read your data in a run where PM couldn't seal its web engine.

### A mod's AI use and its money limit

A mod that asks for `ai` uses your Background AI route
(Settings → AI & Models), or the part of it a mod may use: a local model and the OpenRouter models,
or, when your first cloud model is on your own key, a local model above it and that one model. A mod
never moves on to another company. PM asks for a monthly limit in US dollars before it first can
cost money. Calls through OpenRouter ask for zero data retention and a local model stays on your own
endpoint. A model on your own OpenAI, Google Gemini or Anthropic key follows that company's terms,
which are not zero data retention, so PM asks you by name, once for each mod and company, before the
mod's first request to it. That yes is kept for the computer you gave it on. The limit and the spend
are kept in PM's database with the mod's record, so two edges are accepted: uninstalling and
reinstalling a mod starts its month's spend at zero again, and restoring an older backup puts the spend back to what it was then.

### Speech

The model on your computer turns speech into words unless you choose a company in Settings →
Voice, on each computer anew and after a question that says your voice will leave it. With OpenRouter, PM
sends what you said as one recording when you stop (a long one in pieces of a few minutes), asks for zero data
retention with every request, and offers only models OpenRouter lists as having it. With OpenAI, the sound
goes to `api.openai.com` while you speak, on your own key and under OpenAI's API terms, which are not zero
data retention. With ElevenLabs it goes to `api.elevenlabs.io` while you speak, on your own key and under your
account's terms there: ElevenLabs offers zero retention to enterprise accounts only, and may train its models on
what you send unless you turn that off in your account, which PM says before you choose it. PM checks a new
ElevenLabs key by opening a connection and sending no sound. The key stays in PM's Rust side, the "Listening" sign names the company, and each request is
in your usage and counts towards your daily limit for that company. PM never moves from your computer to a
company, or from one company to another, by itself.

In a talk with the assistant (the live talk icon beside the Focus box) what you say goes to the assistant as if you
had typed it, when you pause or press Done: as words, to the model you chose for it, which may be in the cloud.
The microphone opens again after each answer, until you pause or end the talk. PM's answer is spoken by a voice you download, on your computer, unless you choose
a company for that too. That is a question of its own, because an answer can hold anything PM knows, such as your
mail and your calendar: choosing who writes down what you say sends no answers anywhere. Your health figures
are in it only if you also let the assistant send those to that company, which ElevenLabs can't be. After your yes each
sentence goes, as text and as it is said, to OpenRouter (with zero data retention asked for every time, and only
models OpenRouter lists as having it) or to ElevenLabs (`api.elevenlabs.io`, with your key and under your account's
terms, as above). The bar shows the company's name while it speaks. Without a voice, or when a company fails, PM
is silent and you read the answer. Neither your voice nor PM's is kept as sound.

With a voice that can say a sentence warmly or calmly (ElevenLabs' v4), the assistant's model is asked to put one of
eleven fixed words for that in front of a sentence. PM takes these words out of the answer before it is shown or
kept, and gives them only to such a voice. While ElevenLabs reads the answers, PM opens a connection to it
when a turn of a talk begins, without your key or any words, so that the voice comes sooner.

When you choose a voice of ElevenLabs, PM asks `api.elevenlabs.io`, with your key, for the voices of your account, or
for those of its library. That request holds your filters and what you typed into the search, and the first one the
language PM is in. "Use" beside a voice of the library adds it to your account there. A preview is ElevenLabs' own
recording of the voice. PM fetches it from `elevenlabs.io` or from where ElevenLabs keeps it
(`storage.googleapis.com`), without your key, and only from there. A voice without a recording says PM's own sample
instead, which has nothing of yours in it and is charged to your key.

PM can learn your voice, and then leave out what somebody else says into a text box or to the assistant ("Only my
voice" in Settings, under Voice, off until you read six sentences aloud for it). A small model that you download does
that inside PM, on your computer, also when a company turns the speech into words. PM keeps numbers that describe
your voice, and no sound. They are encrypted with a key that only your computer's keychain has, they are in no
backup and no export, and "Forget my voice" deletes the key and the numbers. Of other voices nothing is kept. This is no
lock: a recording of you, or a good copy of your voice made by a computer, sounds like you. So your voice never opens
PM and never allows anything, and while the check is on a change that the assistant suggests in a talk needs the
button. What was left out is shown to you, because the check is sometimes wrong. With the app lock on, PM asks whether
it is you before it learns a voice, forgets it or stops checking.

If you turn on "Tidy up what you said" there, off until you do, your Background AI model is sent the words you
spoke into a text box, once you have stopped, and nothing else from the box or from PM. That is one request, under
the terms of whoever runs that model: the switch says who that is now, and "Tidying up" beside the box names them
each time, before anything is sent. If you have typed on or gone to another place in PM by then, nothing is. Going
to another program only ends the listening, and the words are still tidied up. Keep a Background model on your
computer, and the words stay there too.

A recorded meeting goes the same way, by the same choice, in pieces while it is recorded. Its sound is kept on
your computer, encrypted, until its document is there, and then deleted unless you chose to keep it. If you ask
for a summary, your Background AI model is sent all of the words, like any other background task. Saving the
sound makes an ordinary file where you say, which isn't encrypted.

The document of a meeting can say who spoke. A model that you download in Meetings tells the voices apart, always
on your computer, also when a company turns the speech into words. It calls them Speaker 1, Speaker 2 and so on.
PM keeps nothing about these voices once the document is there, so it can't recognise anybody in another meeting. The
names are yours to give: PM offers the people on the calendar event of that time and whoever said their own name,
and writes down only what you save.

### Web search

With a key for Brave's Search API saved, a chat message can be searched for on the
web, one message at a time: you switch it on beside the message box, and it is off again once the
message is sent, or you press "Search the web" for a line in the Focus box (see The assistant). PM then makes one request to `api.search.brave.com` holding what you typed in that
message (its first 400 characters or 50 words, if it is longer) and fixed settings, and nothing else:
no file, no summary, no earlier message, no learned preference, no place and no language. It is sent
also when chat runs on a local model. Brave says it keeps a record of queries for at most 90 days for
billing and troubleshooting, subject to its legal obligations. A mod, a connected app and PM's own
background work have no way to search. **Let PM decide when to search** (off unless you turn it on)
lets a search happen without the button: before each answer PM asks your chat model one short
question, holding only your message (the first and last 1,000 characters of one over 2,000), up to
three you typed before it in that chat (each cut to 1,000 characters), what PM last searched for by
itself for one of the last three answers there, and today's date, never a file,
a reply, a summary, your profile or a project's name. It is off on each computer until you turn it on
there. If
the model says the web would help, the search words it wrote go to Brave, at most once for a message,
and a line under the answer shows them.
Words that hold the first name, a nickname or the full name of somebody in your contacts are never sent
this way: PM looks that up on this computer, and neither the model nor Brave is told why. So words from your last few typed messages can reach Brave,
also when chat runs on a local model. A line in the Focus box that is only about the world then goes to a chat, and so to
Brave, without a press too. The question is a request to your chat model like any other: it
counts towards a daily limit once PM has its cost. PM drops it after 15 seconds (a model on this
computer that still has to be loaded gets two minutes more), and a cloud provider may bill one that
was dropped without PM recording it. The key is in the OS keychain, goes only to that host (no
redirect is followed), and is never handed back to the window. Web pages are the most hostile text PM
reads: it takes at most six results of a title, an address and a short excerpt, never opens a page
itself, and gives them to the model (the site's name in place of the whole address) in the user message
inside the same fences as your documents, as data. An address is shown as a link only if it is http(s)
and has no user name or password in it. No title, address or excerpt that Brave gave is stored with
the answer, because Brave's terms don't allow keeping them: the database holds only that a web page
was a source, and when PM asked. (The answer's own words are the model's and are kept like any
other.) The titles and addresses under an answer stay in memory, for the latest 200 such answers,
until PM closes, the vault closes or the chat is deleted. PM holds what the search found, excerpts
included, in memory while the reply is being written and for about five minutes after one that
failed, so that sending the message again doesn't search, and charge you, twice; it lets go of it
sooner when the message is answered, its chat is deleted or the vault closes, and always within about
half an hour. An error says what went wrong in PM's words and never quotes Brave's reply.

### Searching Google live

Off until you link an account for it, and then only what you tick: Google Drive, Gmail,
Google Calendar. For a question that isn't asked in a project's chat, PM sends Google's MCP servers for those
(`drivemcp.googleapis.com`, `gmailmcp.googleapis.com`, `calendarmcp.googleapis.com`) the words of that question that name
something (with those of the one before, where it goes on from that) and the days it names. Drive is asked where the answer may see your files, and up to two of the files found are
read. Gmail is asked where it may see your mail, which a chat asks you for first, when the question is about mail or has two
such words; up to three of the conversations found are read. Google Calendar is asked where it may see your calendar and
the question is about it. PM calls six tools that search, list and read, and has no code for the others, which write, send,
share or delete. The sign-in asks for `drive.readonly`, `gmail.readonly`, and `calendar.events.readonly` with
`calendar.calendarlist.readonly`, each only if ticked, and the two sign-in scopes below, with a client you make for this.
Both are in the OS keychain (`google_oauth_token_live::<email>`, `google_live_client_id`, `google_live_client_secret`).
What comes back is given to the model inside the same fences as your documents and dropped with the answer: nothing of it
is filed, indexed or turned into vectors. The title and the link of a file that was a source stay with the answer,
encrypted. Only links to Google's own pages for these three are kept or opened. Each search has six seconds, after which the
answer goes ahead without it. Google's refusals are logged as codes, never in its words. Disconnecting the account deletes
its sign-in and takes PM's access back at Google, unless another of PM's connections to that account uses the same Cloud
project; the last account takes the client with it. Taking a tick away stops PM from asking; Google's permission for it ends
with the next sign-in or the disconnect.

### Gmail

Linking a Google account's mail asks Google for `gmail.readonly`'s narrower part,
`gmail.messages.readonly` (your messages, not your mail settings), and `gmail.labels.readonly` (the names of your
labels), besides the two sign-in scopes below. With those PM sends Gmail nothing but reads. Only when you press
**Turn on filing** for an account does it ask for two more: `gmail.messages.modify`, to change the labels of your
mail, and `gmail.labels.create`, to make a label. None of them can delete a mail for good or send one, though
leave to change labels also lets its holder put mail in the bin. PM does that only when you press Delete, and
Undo takes it out again; it never empties a bin. A stolen
sign-in could read all of that account's mail, password-reset links included, and with filing on hide a mail
from the inbox. When you press **Turn on sending** for an account it asks for `gmail.send`, which can send mail
as you and read none (see Sending mail below). When you make a rule that runs in Gmail itself it asks once for
`gmail.settings.filters`, to list, make and delete filters. PM deletes only those it made, and makes none that
delete or forward mail; a stolen sign-in could. To take filing or rules back, remove the account under Gmail and link it again. The sign-in is its own keychain entry,
`google_oauth_token_mail::<email>`, never the database, a backup or a log. The mail PM copies is in the encrypted
database and in no backup or export. Removing the account deletes the copy and the sign-in, and takes PM's access
back at Google when nothing else in PM uses that account.

### Google Health

Linking a Google account's health data asks Google for three permissions, all of them
read-only: activity (steps, distance, energy, workouts), sleep, and health metrics (weight, body fat, heart rate, and breathing, blood oxygen and skin temperature asleep). PM works
with the ones you tick, and never asks for routes, heart traces, cycles or symptoms. It is not part of "Link
everything at once". The sign-in is its own keychain entry, `google_oauth_token_health::<email>`, never the
database, a backup or a log. What PM reads is in the encrypted database and in your encrypted backups, is given to
nobody, and no AI model sees it until you let PM's assistant (below). PM's use of information received from Google Health follows the
[Google Health API policy](https://developers.google.com/health/policy), its Limited Use requirements included:
it is used only to show it to you, and to answer your questions about it once you let the assistant. Removing the account deletes what PM read and the sign-in, and takes PM's access
back at Google when nothing else in PM uses that account.

### Health files

An export you downloaded from Strava, Whoop, Google Fit, Fitbit or Daylio is read on this computer, when
you choose it. PM sends nothing anywhere for it and keeps its workouts, sleeps and day figures, encrypted, after you
press **Add to PM**. Routes, notes and Whoop's journal are left out. From Daylio PM takes the moods with their
activities and notes. Of the file itself PM makes no copy, unless you
tick **Keep the files in PM too**. Such a file is whole, with the routes and notes that are in it. It lies beside the
store, encrypted with a key of its own that is only in the store, also when your vault isn't encrypted. It is in every
encrypted backup, because it may be the last one you have, and in no export. You can save it as an ordinary file or
delete it in Settings → Connectors, and removing that service's data deletes it too.

### Your moods

What you enter in the Moods tab and what you brought in from Daylio is kept encrypted on this
computer, is in every encrypted backup, and goes nowhere by itself. Of the mods only PM's own Health mod gets it, which
has no way to send anything. No search and no chat finds it. The assistant sees the moods and what you did, for a
question about them, only after a switch of their own beside the one below, and never what you wrote.

### Your health and the assistant

Off until you switch it on, for each computer, and off again after a restored
backup. Then a question about your health typed in Focus is answered from the figures that fit it, by a model you run
yourself. A company's model gets them only after a second switch with that company's name on it, Ollama's cloud
included; PM leaves every other model out of such a question, and says so when none is left. The daily plan, chats,
web searches, mods and connected apps never get them, and PM's log keeps that you asked, not the answer.

### Outlook Mail

Linking a Microsoft account's mail, personal or work, asks Microsoft for `Mail.Read` (your own
mailbox; not the shared ones you can open), `User.Read` (which account signed in) and `offline_access` (to stay
signed in). When you press **Turn on filing** it asks for `Mail.ReadWrite` in place of `Mail.Read`. Microsoft has no
smaller one for moving mail: that one would also let an app change what your mails say or delete them, which PM has
no code for, but somebody who stole the sign-in could do it. When you press **Turn on sending** it asks for
`Mail.Send` too (see Sending mail below), and when you make a rule that runs in Outlook itself for `MailboxSettings.ReadWrite`. Microsoft has none for rules
alone: that one also opens settings such as your automatic replies, which PM has no code for. A stolen sign-in
could change those, or make a rule that forwards your mail. Apart from a
mail you send, the mail you file and the rules you make, PM gives Microsoft Graph nothing but reads, and it refuses to follow a link to any other host. A stolen sign-in could read all of that account's mail. It is its own keychain entry,
`microsoft_oauth_token_mail::<email>`, never the database, a backup or a log. The mail PM copies is kept as Gmail's
is. Removing the account deletes the copy and the sign-in here. Microsoft gives an app no way to end its own
access, so PM links to the page where you do. An error shows PM's own words and never quotes Microsoft's reply.

### Mail at other providers

A mailbox at Yahoo, Fastmail, a work or a domain of your own is linked with its server's
name, a user name and a password. The password goes only to that server, and to the server for sending once you turn
sending on for it, which PM shows you by name first. Each gets it over an encrypted connection, and only after it
showed a valid certificate for its name. PM has no way to go on without one.
The password is in the OS keychain with the servers' names beside it, as `mail_server_password::<address>`, never in the
database, a backup or a log, and PM uses it for no other server, also when a restored vault names one. A stolen
password opens all that your provider lets it open, which can be the whole mailbox: where your provider offers
app passwords, use one. PM moves a mail there only when you say so, and only where the server can do that in one
step; it has no command that deletes one. The mail PM copies is kept as Gmail's is. Removing the mailbox
deletes the copy and the password here; to end an app password, delete it at your provider too. (INVARIANTS.md
I-49.)

### Sending mail

PM sends from an account only after you turned that on for it, and each mail only when you press
Send on a page that shows who gets it, every word and the name of every file. No setting skips that page, and the assistant, mods and
connected apps can't send. A stolen sign-in with sending on could send mail as you. Gmail and Outlook mail
goes through the services above; iCloud mail goes to `smtp.mail.me.com` over an encrypted line with the same app-specific
password, and mail from another provider's mailbox to the server for sending you turned on. A mail names no program, and nothing in it reports back when it is read. Mails you
haven't sent, with a copy of the files you attach, are in the encrypted database only, not in your mailbox, a backup or an export. **Turn off sending**
in Settings stops PM from sending; Google's or Microsoft's permission itself ends when you remove the account
there.

### What the assistant and chats read of your mail

The assistant reads the mail of an account only after you allowed it
for that account, and only when you ask for something, but for the daily plan (below). An account you keep from it is kept from chats too, and a chat
needs a yes of its own besides ("Let this chat see your mail?"). PM works out on your computer which mails fit the
question, and those go to the model that answers: who wrote, when, the subject and the start of the text. The answer
names each with a link. No words of a mail go into a web search. What a chat answers is kept in that chat, as
everything it says is; another chat finds it only if that one may see your mail as well. A project's own chat gets no mail.

Under the assistant's daily plan PM shows how many conversations are new and how many wait, and up to three that have
waited longest for you, from the accounts you allowed. Your computer works that out. The model that writes the plan is told of
those three who wrote, since when and the subject, and no word of the mail. To leave mail out of both, switch off "Show mail
with it" in Settings → Assistant.

### Help with writing a mail

When you ask the assistant to write one, the conversation, what you typed and the few things your words call
for go to the model you chose for the assistant, which may be a service on the internet: when you are free on the
days in question, an event you named, a contact's detail you asked for. PM lists what it used. Nothing a mail says
can add to that. The assistant can't send, and doesn't choose who gets the mail.

### Files in mail

PM fetches a file that came with a mail only when you press Save on it, or when you hand that
mail on. It never opens one. A saved file lies unencrypted where you put it, and is marked as downloaded from the
internet, so that Windows and macOS warn before a program in it runs.

### Google Contacts

Linking an account for People asks Google for `contacts.readonly`, to read its
contacts, and two non-sensitive sign-in scopes, `userinfo.email` and `openid`, with which PM asks
Google's userinfo endpoint which account signed in before anything is saved (PM reads only the
address from the answer, and refuses one Google says isn't verified). Sending your changes back is
a second, separate consent for `contacts`, whose wording on Google's screen is "see, edit,
download, and permanently delete your contacts", asked only when you turn on "Send my PM changes
to Google" for that account. Each account's sign-in is its own keychain entry,
`google_oauth_token_contacts::<email>`, never the database, a backup or a log. Nothing PM changes
is sent to Google, and nothing in Google is changed, unless that switch is on. Even then PM deletes
a Google contact only when you tick "Also delete them from Google Contacts", and a Google label
only when you delete that label in PM or merge it with another. PM reads a contact again just before it would delete it, and if
it has changed since you deleted the person in PM, it asks you instead. Every
update to an existing contact is built from a fresh copy of it, so what PM doesn't model (photos, phonetic names,
fields Google adds) is kept, and a change Google made meanwhile becomes a question in "Changes to
check" and is never overwritten. All of it goes through one sender, which in a debug build refuses
every change unless `PM_CONTACTS_WRITE_ALLOW` names one Google label, and then only contacts in it. A
reply's body from Google never reaches an error message or a log: a failure shows a status and a
fixed sentence, because Google can echo contact fields back in a refusal; the one exception is the
"People API isn't turned on" answer, whose body is only Google's enable link. A contact's photo is fetched from
`https://*.googleusercontent.com` and nowhere else, without a sign-in and without following a redirect. Contacts are third
parties' personal data: they live in the encrypted store, travel in every backup and export, and can
be read by everyone who can open a shared vault; Google sync runs only on the profile that holds the
account's sign-in. They never reach a mod or the connected-apps socket, but for the names and places a
map of Atlas's own may show once you allow it, and they reach no model but the assistant's, and a chat's once you allow chats to see contacts, both below: no code
on a model path, in a mod or on that socket may name the address book, the People API or the sender beyond
those named reads, and `just contacts-write-fence` fails the build if it does, and also if any other Rust
file names the address book without a reasoned entry on its allow-list (INVARIANTS.md I-40, I-17). Reports of a
way around any of that are in scope.

### The assistant

Off on each computer until you turn it on (Settings → Assistant), and still growing. It
reads everything in PM: your calendar, tasks, projects, chat summaries, document summaries, Pinboard notes,
what mods have saved, and your contacts with their phone numbers, addresses, birthdays and your notes. It is
made to give that to the AI model you chose, and if that model is in the cloud, the text leaves your
computer; the switch says so. Nothing is sent until you press "Plan my day"; from then on it plans
each day by itself, until you switch it off. With the assistant on, a question typed in the Focus box also goes to that
model, with what PM holds that fits it, passages of your files and past chats included. The assistant itself never goes to the
web. A line that needs the web is looked up by a chat that sees nothing of PM, once you press "Search the web", or by itself if
you let PM decide when to search (see Web search). If it also needs something PM knows, such as where an event is, the assistant writes
the words, PM shows them exactly as they would go, and only your press sends them. What the chat found comes back as text; no
later question hands it to a model, and only the pages the search itself returned are links. The answers are kept in the encrypted store until
you clear them. Settings → Assistant shows the text it collects, and the last plan is kept in
the encrypted store. If you choose, in the Developer tab, a Google document in which another AI app logs your
work, the assistant reads that as well, and PM remembers its lines in the encrypted store until you press "Stop
and forget". You can give the assistant models of its own, apart from Chat's and Background's: with only a local
model in its list, nothing it reads goes to a cloud model. Contacts have a switch of their own, which keeps them out. Only the people who matter now are read, the
assistant can't change a contact, and a restored backup starts with the assistant off.

### Chats

Chats see nothing of what you keep in PM until you allow it, because a chat can search the web and its
model may be in the cloud. When a question needs your calendar, tasks and projects, files and past chats,
contacts, notes and mods, what PM learned about you, or mail, PM asks first, before anything is sent. You allow it
for that chat or for every chat, one kind at a time, and can take it back by the message box or in the
Assistant page in Settings. What you allowed goes to the model only when a question needs it, and the answer says where PM
looked. PM's Rust side does the checking, and only its main window can change the answers. A way for a chat, a web page, a
document or a mod to see something you didn't allow is in scope.

### Apple (iCloud) Contacts and Calendar

Apple has no sign-in a desktop app can use, so you link an Apple account
with your Apple Account email and an **app-specific password** you make at account.apple.com
(Sign-In and Security, App-Specific Passwords). **That password can't be narrowed:** per Apple, an app
holding one can access the mail, contacts and calendars you keep in iCloud (see
support.apple.com/en-us/102654), so a stolen copy opens all of that, iCloud Mail included. PM reads your
contacts, your calendars and your mail with it, each only once you turn it on, changes your calendars only once you turn on editing for that account, moves
a mail to a folder only when you press it, and changes nothing else in iCloud unless you
turn on sending contacts for that account: a switch in
PM, off until you do, because the password itself could change your contacts all along. With it on, PM
changes a contact on a fresh copy of it, touching only the lines your change is about, so photos and
everything else PM doesn't show go back exactly as they were; a change made on your iPhone meanwhile
becomes a question in "Changes to check" and is never overwritten; and a contact is deleted from iCloud
only when you ask for that, and only if it is still as PM last saw it (otherwise PM asks you). While you
keep that account's lists in sync, your PM labels are lists there: PM makes a list, renames it, and puts on
it or takes off it the people you did, leaves everyone else on it alone, and deletes it only when you delete
the label or merge it with another, by the same check. If someone is in both Google and iCloud, a change that comes from one goes on to
the other if you turned sending on for it. All of it goes through one sender, which in a debug build refuses every
change unless `PM_CONTACTS_WRITE_ALLOW` names one of the account's lists, and then only that list and people in it. PM
keeps the password only in the OS keychain, as
`icloud_app_password::<apple id>` (never the database, a backup, an export or a log), holds it in memory
as a redacting secret, and sends it only to `https://` hosts on port 443 at `icloud.com` or a subdomain
of it (a redirect anywhere else is refused, not followed) and, once you turn on Mail, to `imap.mail.me.com` on
port 993, over TLS. It reaches PM's Rust code once, when you
link, and is never sent back to the page. Apple is asked first and nothing is saved unless it accepts
the password. A reply's body from Apple never reaches an error message or a log, only a status and a
fixed sentence. **Only you can revoke it:** PM has no call that does, so unlinking deletes PM's copy and
asks you to delete "PM" at account.apple.com, which is also where "Revoke All" lives; changing your
Apple Account password revokes every app-specific password at once. Remove PM data deletes the
keychain item and names the Apple IDs so you can do the same. A backup never holds the password, so a
restored or joined vault shows Reconnect. Contacts are third parties' personal data and are guarded as
above (INVARIANTS.md I-40, I-42): no code on a model path, in a mod or on the connected-apps socket may name the
DAV client, the Apple host or the Apple account code, and `just contacts-write-fence` fails the build if it does.

### Outlook contacts

Linking a Microsoft account for People asks Microsoft for `Contacts.Read`, in a sign-in
of its own apart from OneDrive's and Outlook Calendar's, so PM can read that account's contacts and can't change
one. The sign-in is kept only in your keychain, as `microsoft_oauth_token_contacts::<email>`, never in the
database, a backup or a log, and a reply's body never reaches an error message or a log. Microsoft has no call
that lets PM give a permission back: Stop syncing and Copy once delete PM's copy, and you take PM off
Microsoft's own list at account.live.com. The contacts are guarded as Google's and Apple's are
(INVARIANTS.md I-40).

### Photos of contacts

PM reads the photos of the contacts in a linked account, and never changes one there. It asks
only the provider itself: an address in a contact that points anywhere else is never asked, because whoever gave
you that contact would learn your internet address, or could make PM ask something inside your network. PM keeps no file
as it came: it draws the picture again, at most 512 pixels, without the place or anything else the camera wrote, and
keeps it in the encrypted database. A contact file you import is read by the same rules, and an address in it is
never asked at all. Exporting people puts PM's copy of their photos in the file unless you untick it. No model, mod or connected app is given one.

### Mail

PM reads a mailbox you link into its encrypted store. Looking for mail changes nothing: PM opens folders read-only.
A Gmail or Outlook mailbox PM can't change at all until you turn on filing for it. A mailbox changes only
by what you do in the Mail tab: a mail you open is marked read there, or unread when you press that, and PM
can move a mail to another folder of the same account, undo that,
and make a folder. In Gmail a folder is a label, and the mail stays in All mail. PM has no command that deletes, empties or sends. Which folder it offers is worked out on your
computer by counting where mail like it went before, and nothing moves until you press. It keeps who
wrote, the subject and the date of all of it, and the text for about 90 days; older text is fetched when you open
the mail. Spam, deleted mail and drafts are in folders of their own, and in no other list or search. How a mail looks is asked
of the mailbox when you open it and is not stored. PM never gives a sender's page to a browser: it draws its own
from a short list of elements and styles, with no script, form or frame in it. Pictures from the web stay off until
you press Show pictures, so a sender can't tell that you read the mail before that; you can say once that a
sender's pictures always show, and in Spam they never do. The line under a mail says where a link really goes, and
files are only named. PM compares the letters of each link's site, and of the sender's, with a list of well-known sites and with those you
have mail with, and says so when one is written to be taken for another (`paypa1.com`). It does that on this computer and asks nobody, it can
be wrong either way, and it blocks nothing. Mail is in no backup and no export, and no mod or connected app
gets any of it, but for one thing: when one of PM's own mods (Travel) asks for your flights, trains and stays, PM can look for them
in your mail too, once you press the button for that in PM's own window. It asks the mailbox for the mails that sound like a booking,
reads what the airline, hotel or booking site wrote in them for machines, on this computer and with no AI, and gives the mod only the bookings
you tick: what was booked, where, when, its number and its reference, not the mail. Nor does a model get any but as this file says under "What the assistant and chats read of your mail". In a shared vault PM shows it to the vault's owner alone, but whoever can open a shared vault holds
the key to its store, and the mail is in that store like the rest: don't link a mailbox in a vault you share with
somebody who shouldn't be able to read it (INVARIANTS.md I-47).

### A linked phone

Off until you link one under Settings → Devices. This computer shows a code, the phone scans
it, and both show six digits that are the same only if nobody sits between them; nothing of yours is sent before
you said on both that they are. The code works once, for one day. From then on tasks, projects, milestones and the Pinboard go both ways, and
the health figures your phone reads come here, unless you turn that off. No password, key, mail, calendar, file,
chat or spend is synced, and the other side can ask for nothing else. A web link you share into PM on the phone is handed to
this computer, which saves it as a document. And one exception: if you choose on the phone that
PM's assistant there uses this computer's own AI model, each question comes here with the parts of PM it needs (mail and
health only if you allowed the assistant those on the phone). The local model answers it, a model that passes its
questions on to a company is refused, and neither question nor answer is kept here. You can turn this off on this computer. Each link has keys of its own, in the OS
keychain (`link_key::<link>`) and in no backup, so a copied or restored store is linked with nothing.
It is encrypted from one device to the other (TLS 1.3 in QUIC, X25519 with ML-KEM-768). The relays are run by the makers
of iroh, the library underneath (`link/`). One sees your devices' internet addresses, that the two talk, when and how much,
never what. It carries only the first greeting: content waits for a direct way, and while that
is open PM cuts the line to the relay (`link/src/valve.rs`). Without a direct way nothing is sent, unless you
allow it on **both** devices; then the relay passes on what it can't read. While a link exists, PM has a network
port open for it, may ask your router to let the phone through (UPnP, PCP or NAT-PMP), and hangs up on whoever
can't prove that they hold the other device's key. "Remove" on this computer ends the link at once. The
phone then deletes everything it has in common with this computer, as soon as the two can reach each other (PM waits 90 days for that), and only
then the key goes; what was written on the phone and never came over stays there. Another device that is linked
with this computer says when a new one joins. "Remove" on the phone ends the link and deletes nothing. It guards against somebody on the network, the relay, and a stranger with a code
that was used or has run out. It does not guard against somebody who holds your unlocked phone and keeps it offline.
No outsider has reviewed the protocol yet.

### Connected apps: the one standing way in for other programs

Everything above is traffic PM sends, or a device you linked. PM can also
answer an AI app running on the same computer, over MCP, through a local Unix socket (no network
port; Linux and macOS only for now, Windows has no version of it yet). It is **off by default, per
device and per vault**: a restored backup, a copied database or a shared vault never switches it
on, and the Settings section for it is offered in release builds on Linux only, where it has passed
its live test; it stays hidden on macOS and Windows until PM has been tested there. When you turn it on, the socket sits in a folder only your account can enter (mode 0700,
checked at every start; the socket itself is 0600 and a connection from another user is dropped),
and an app is let in only with a token you generated for it in PM, shown once and kept only as a
hash (on this device, and in the vault's list of connected apps). Each app is limited to the scopes you ticked (documents, tasks, calendar
events without attendees, projects and milestones; documents are off unless you tick them, and a search of
them also reads the files in your connected drives that fit best, up to four at a time) and
changes nothing in PM unless you tick that too. Two more ticks, both off, let it talk to PM's assistant. With *Ask the
assistant* it can put a question, and the assistant answers from what that app may read and nothing else: no
mail, no contacts, no guests, no past chats. The question can't start a web search, it goes to the model you
chose for the assistant, and the Assistant page in Settings lists each one with its answer. With *Leave suggestions* it can
propose a task, a day or that something is done, and nothing happens until you say yes. The last two, off as well, let it **add and change tasks, or
milestones**, right away. It can't delete anything, make a project or touch your calendar, it makes 200 changes a
day at most, and the Assistant page in Settings lists each one under the app's name, where you can undo it. Tick them only
for an app you trust with that: a document it reads can talk its AI into a change you didn't want. For an app that helps to fix PM there are two
more, off like the rest: PM's own report (what failed, what was slow, and what you did in PM if you have that recorded),
and the words in it (what errors said, and the assistant's log if you keep one). What it reads goes to that app and
on to whichever AI provider the app uses, **outside PM's zero-data-retention promise**, which covers
only PM's own requests. A document, task or event can contain instructions aimed at the app's AI,
and PM can't stop an app acting on them; every tool says so in its description. The attacker this
guards against is another program running as your user, a member of a shared vault who can edit its
database, a stale or foreign socket and a malformed client; it does not defend against someone with
root or your vault key.

Thanks for helping keep PM and its users safe.
