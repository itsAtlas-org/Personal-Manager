# PM on Android

PM's own engine (`src-tauri`, the same code as the desktop's) with a page made for a phone. Mail, calendar,
tasks and quick notes; the accounts are signed in on the phone, and nothing goes through a server of PM's.
It lives on the branch `phone-app`.

| Folder                                     | What it is                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `ui/`                                      | The page: plain modules, bundled by Vite. `app.js` runs it, `store.js` holds what it shows, `engine.js` asks the engine |
| `src-tauri/`                               | A small crate that joins the engine, the page and Android                                                               |
| `src-tauri/gen/android/app/src/main/java/` | Android's side, in Kotlin                                                                                               |
| `../src-tauri/src/phone/`                  | What the engine does differently on a phone                                                                             |
| `try/`                                     | The checks                                                                                                              |

## The Pinboard

The board is the computer's: one value in the place the Pinboard mod keeps it (`src-tauri/src/phone/board.rs`).
The page shows it card by card (`ui/cards.js`) and sends only what was changed on a card, so what it has no
name for stays. What only this phone knows of a card is a row beside it and never goes over a link.

## The link with the computer

The engine's (`src-tauri/src/linked/`, with the connection in `link/`). Here are only its screens (`ui/link.js`), the
camera that reads the code (`ui/scan.js`), and what Android has to say: `Nets` tells of another network, and
`LinkService` keeps PM going out of sight when the person asked to stay connected. Otherwise the link rests
while nobody looks at PM (`phone_rest`).

## Spoken notes

`ui/words.js` puts together what Android's recogniser says, which repeats itself, and makes a list of it: new
lines at pauses, stops and spoken numbers. `try/words.test.mjs` has what a real phone said.

A note that is spoken while PM is locked may be anybody's. It is no card of the board until the person proves
who they are right after speaking, or says in the open PM that it is theirs (`WAIT` in `phone/board.rs`). So no
other device and nothing that reads the board takes a stranger's words for the person's.

With "Only my voice" (`ui/voice.js`, under Settings, Security) PM learns the person's voice from six sentences, and
then compares each note with it (`phone/voice.rs`, and the crate `voiceprint/`). What was surely theirs is a card as
soon as PM is unlocked. Anything else waits and says why. Only one part of an app can have the microphone, so PM
records then: `Mic` gives the sound to the engine and, through `Tap`, to Android's recogniser. That takes Android 13
and a recogniser on the phone. The page never has the sound. It has a number for it, `take`, which it hands back with
the note, and the engine puts the two together, whichever comes first. In the open PM it is as on the computer: what
clearly sounds like somebody else is shown, and the person decides.

## Health

What `Health` read and `phone/health.rs` stored, shown in PM's own way (`ui/health.js`): one day, each figure
beside what is usual for the person, and its days along 2 weeks, 3 months or a year. `ui/figures.js` does the
sums and takes what "usual" means from the Health mod (`mods/atlas.health/src/health/usual.ts`), so that the
phone and the computer say the same. `try/figures.test.mjs` checks it.

## Contacts

The engine fetches them from Google and iCloud itself (`src-tauri/src/contacts_sync`), without the computer.
`ui/contacts.js` lists them, finds them (`search_people`), and changes names, numbers, addresses and notes. Calls and messages
are handed to the phone's own apps. Nobody can be deleted here: that stays on the computer.

## Projects and tasks

`ui/projects.js`: a project's status, milestones, tasks and meetings, and the whole of a task. The engine works out
every status and date (`list_project_overviews`), and the link brings them over. The order is the desktop's
"Smart" one. Merging, renaming and deleting a project stay on the computer, as they ask about its files and chats.

## Tidying up, and mail rules

`ui/tidy.js`: the inbox in piles, as the desktop's "Tidy up" has them. The engine says which mails belong together and
where they would go (`mail_tidy_piles`), and moves a pile once its Move was pressed, also while another screen is open. A
pile that was moved can become a rule. Rules are kept on each device by itself; one that runs in Gmail or Outlook works
for all of them. Writing a rule from nothing stays on the computer.

## PM's assistant

`ui/talk.js` is the conversation that the field on Focus opens, and the day's plan; `ui/ai.js` its settings; `ui/guide.js`
what it is told about PM on a phone. The engine does the rest as on the computer (`src-tauri/src/assistant`): a line is
placed (`route_focus_input`), answered from PM's own store, or becomes changes that wait for a yes. It never looks on the
web. "Search the web" opens the browser with the line as it stands, after a press. No model runs on the phone: each
request goes to the one company whose key the person put in, and no other is left in the assistant's list. A key Google
may train on isn't kept. Mail, contacts and health are read only once they are switched on here; no such yes and no key
comes over the link. By itself the phone asks a model for the day's plan alone, and that only after the first press.

## The home screen and the quick settings

`Home.kt` draws two widgets (what is coming, and four buttons) and the tile "Speak a note"; `res/xml/shortcuts.xml` is what
a long press on PM's icon offers. None of it reads PM's store. `ui/home.js` writes down the events of two weeks and the
colours of PM's look, and only while a widget is there. Whatever is pressed opens PM with `pm.do`, which `BEGIN` in
`ui/app.js` begins. Speaking goes ahead in front of PM's lock, as its own button there does; the rest waits for the finger.

## The battery saver

A switch in the menu (`S.on.saver`): nothing on the page moves, the phone doesn't tremble, and PM looks for
changes once a minute at most. New mail still comes at once where `WatchService` stays connected.

## Android's side

- `WatchService` stays connected to the inboxes that should ring, in a process of its own (`:mail`), so that
  it lives on when the app is swiped away. It opens them read-only.
- `CopyService` shows how far the first copy of the mail is, and so keeps PM going while nobody looks at it.
  Swiping PM away ends the copy, which goes on when PM is opened again.
- `Reminders` rings before events with Android's own alarm, at the times the event or its calendar says.
- `Health` reads Health Connect (Android 14 on, no library), by days and since the last time. It only reads,
  and only while PM is open. `phone/health.rs` in the engine puts it into PM's own health tables.
- `Code` keeps PM's own password or pattern: a slow hash, locked with the key in the phone's hardware.
- `Keys` and `Native` keep the store's key and the accounts' secrets encrypted, with a key in the phone's
  secure hardware. What PM learned of the person's voice has another one there, which opens nothing while the phone is
  locked (Android 15 on).
- `Ears` listens with the phone's own recognition. Words never leave the phone. `Mic` is the microphone when PM has
  it itself, and `Tap` the way of its sound to the recogniser.
- `PhonePlugin` answers the page and the engine (`ASKS` in `phone/ask.rs`).

## Signing in to Google

As on the desktop: with a Google Cloud project of the person's own and its "Desktop app" client. The sign-in
opens in the browser and comes back to `127.0.0.1`.

## Building

Needs Java 21, Rust with `aarch64-linux-android`, and the Android toolkit: platforms 36 and 37, build tools
36, NDK 29. The engine takes about 10 GB of memory to compile.

```sh
export ANDROID_HOME=… NDK_HOME=$ANDROID_HOME/ndk/29.0.14206865
export RANLIB_aarch64_linux_android=$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-ranlib
npm ci
npm run android
```

The result isn't signed. Sign it with `zipalign` and `apksigner` from the build tools, and always with the
same key, or the phone won't take it as an update. The key is never in this repository. The version in
`src-tauri/tauri.conf.json` goes up with every build that is handed out.

## Checking

- `npm test`: reading words and speech, and that the engine has every request the page makes.
- `npm run test:page`: the page in a browser with a made-up engine, with fingers, in every look and size.
  Needs Chrome, or another Chromium that `CHROMIUM` names.
- `.github/workflows/phone-trial.yml`: the app on a simulated phone, on every push to `phone-app`. A computer's voice
  speaks into its microphone, and as it has no speech recognition, a small app says how many seconds it heard
  (`try/ear/`).
- `npm run dev` with `try/made-up.js` loaded first shows the page in any browser.
