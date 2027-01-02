<!-- SPDX-FileCopyrightText: 2026 Bobby Yu -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Making a mod for PM

A mod is a small web page that PM shows in a tab of its own, inside a sealed frame, and that talks
to PM through a fixed set of calls. This file is for the person writing one. The folders next to
this file (`atlas.map`, `atlas.pinboard`) are PM's own mods, built with the same tools; the
starter folder to copy is [`mod-template/`](../mod-template) at the top of the repository.

PM does not yet offer a way to publish a mod; for now a mod is for your own use via developer mode.

## Start here

1. In PM, open Settings > Developer and turn on developer mode. It belongs to this computer only: a
   restored backup or a shared vault never turns it on elsewhere.
2. Copy `mod-template/` somewhere outside the PM repository and change `id`, `author` and
   `sourceRepo` in its `manifest.json`.
3. In Settings > Developer, under "Load a test mod", choose your folder and type its id when PM asks.
4. Edit and save. PM watches the folder and reloads the mod when a file changes; "Reload" reads it
   again and "Unload" ends it.

PM reads the folder where it is and never copies or changes it. A test mod is marked "test", lasts
until PM restarts or developer mode goes off, and is left out of backups. A packed `.pmmod` file is
installed from the Mods tab instead (developer mode also allows an unsigned one).

PM's own mods, when you work on PM itself: `PM_DATA_DIR=/path/to/a/copy npm run dev:mods` starts the
dev build with every mod in this checkout in its Mods tab, installed with a click like a published one
and still there after a restart. The list is made for that run and never leaves your computer
([`scripts/dev-mods.mjs`](../scripts/dev-mods.mjs)).

Ids starting `atlas.` belong to PM's own mods. A test folder with one loads only in a development
build of PM, so your own id must not start with it. In a debug build running on a data folder of its
own (`PM_DATA_DIR`), the same guard as the test signing key's, PM judges such a folder as one of its own
mods for every permission: it may have the two that are theirs alone (below), and the rule for unsigned
mods, to read or to reach the internet but never both, isn't applied to it. Anywhere else it is judged
like any unsigned mod. PM marks it "test" and third-party either way.

## The folder

```
manifest.json     what the mod is and what it asks for
LICENCE.txt       the AGPL-3.0-or-later text, unchanged: PM refuses a mod without it
NOTICE.txt        optional: the packages bundled into the page
app/              everything the page loads; the entry page is named in the manifest
```

PM reads only those. A `README.md`, a `package.json`, `node_modules/` or a `.git/` folder beside
them is never opened. A link (a symlink) anywhere in what PM reads is refused, and so is a file name
outside plain letters, digits and `. _ - +` (folders are separated by `/`).

A mod id is two to five dot-separated parts, each a lowercase letter followed by up to 30 lowercase
letters, digits or hyphens (`example.hello`, `your-name.tasks-board`).

A mod's source is AGPL-3.0-or-later, and every source file you write starts with the two-line header:

```
SPDX-FileCopyrightText: <year> <your name>
SPDX-License-Identifier: AGPL-3.0-or-later
```

(in the file's own comment syntax, as `mod-template/` does).

### The manifest

| Field | What it is |
|-------|------------|
| `id`, `name`, `description`, `version` | Who the mod is. `version` is a semantic version (`0.1.0`). |
| `apiVersion` | `{ "min": "1.0", "target": "1.0" }`: the range of the mod API the mod was built for. |
| `publisher` | `tier` (`third` for you), `author`, `sourceRepo` (`owner/repo`) and `commit` (40 hex characters; zeros while you are only testing). |
| `licence` | Always `AGPL-3.0-or-later`. |
| `permissions` | A list of `{ "id", "why" }`. `why` is shown to the person, in your words. |
| `contributions` | `nav.tab` (a tab in the sidebar, `{ "label" }`), `calendar.overlay` (dates on PM's Calendar, `{ "label" }`, [below](#putting-dates-on-the-calendar)), `focus.panel` (a panel on Focus, `{ "label" }`, or one line a day with `"shape": "strip"`, [below](#putting-lines-on-focus)), `assistant.things` (things PM's assistant may suggest to move or to pause, `{ "label" }`, [below](#letting-the-assistant-change-your-things)), `voice.input` and `voice.meetings` (`{}`, PM's own mods only), `help`. |
| `data.keys` | The storage keys the mod uses, each `content` (kept and backed up) or `cache` (may be dropped). PM's assistant may read what is in them, and may use a model in the cloud: begin a key with `private-` to keep it from that. |
| `internetHosts`, `secrets` | The sites a mod may reach, and the named key slots (each tied to one site and one header). Only with the `internet` permission. |
| `entry` | `{ "page": "app/index.html" }`, plus `workers` for scripts the page runs as Workers. |
| `answersSuspend` | `true` if the mod wants time to save before PM takes its frame down (below). |
| `engines` | `{ "frame": true }`. |

An unknown field is refused, not ignored.

## Permissions

A mod can only do what its manifest asks for and the person allows. The ids are fixed:

| Id | What it lets the mod do |
|----|-------------------------|
| `storage` | Keep its own saved data inside PM. |
| `ui.tab` | Have a tab of its own in the sidebar. |
| `notify` | Show notices inside PM. |
| `projects.read` | Read the person's projects, milestones and tags. |
| `tasks.read` | Read the person's tasks. |
| `documents.meta` | See documents' titles, projects, tags, dates and types. |
| `documents.vectors` | Read the numbers PM uses to tell how alike documents are. |
| `documents.text` | Read document text and search it. |
| `calendar.read` | Read calendar events' time, title and place. |
| `calendar.details` | Reserved. No call in API 1.0 uses it. |
| `calendar.pick` | Ask the person to pick repeating events in a list PM shows them, and get only the ones they tick. |
| `calendar.sync` | Hand PM a list to keep in the person's Google Calendar, once they turn it on in PM's own window. For PM's own mods. |
| `tasks.write`, `milestones.write`, `documents.write` | Change tasks, milestones, or save notes. |
| `ai` | Ask an AI model to do things, which can cost money. |
| `internet` | Send and fetch things from named sites. |
| `links` | Open web links in the person's browser. |
| `map.tiles` | PM's own mods only. Show map data that PM downloads or streams once the person chooses it, and see which areas they downloaded and what those are called. |
| `people.places` | PM's own mods only. Read the names, addresses and current places of the people in the address book. |
| `people.relations` | PM's own mods only. Read the names and labels in the address book, and who is related to whom. |
| `map.share` | PM's own mods only. Leave places and flights for PM's own map to draw. |
| `map.layers` | PM's own mods only. Read the places and flights the person's other mods left for the map. |
| `places.read` | PM's own mods only. Read the person's own places: their names and where they are. |
| `places.offer` | PM's own mods only. Offer places for that list in a window PM shows the person, who ticks the ones PM keeps. |
| `bookings.pick` | PM's own mods only. Ask the person to pick flights, trains and stays from their calendars in a list PM shows them, and get only the ones they tick. |
| `documents.pick` | PM's own mods only. Ask the person to pick documents in a list PM shows them, get only the titles of the ones they tick, and have PM open those. |
| `documents.words` | PM's own mods only. Ask the person to pick one document in a list PM shows them, and read that one. |
| `people.pick` | PM's own mods only. Ask the person to pick people in a list PM shows them, and get only the names and the things they tick of each. |
| `pictures.save` | PM's own mods only. Save a picture the mod drew as a file, where the person says each time. |
| `files.save` | PM's own mods only. Save the mod's own data as a file, where the person says each time. |
| `health.read` | PM's own mods only. Read the person's steps, sleep, workouts, body figures and moods. |
| `trips.share` | PM's own mods only. Leave the days and towns of the person's trips for PM's own Health mod. |
| `trips.read` | PM's own mods only. Read the days and towns of the trips the person's other mods left. |
| `voice.words` | PM's own mods only. Have PM write what the person says into a text box of the mod's page, while the Voice mod runs. |

`map.tiles`, `people.places`, `people.relations`, `map.share`, `map.layers`, `places.read`, `places.offer`, `bookings.pick`, `documents.pick`, `documents.words`, `people.pick`, `pictures.save`, `files.save`, `health.read`, `trips.share`, `trips.read` and `voice.words` are for a mod Atlas made and signed: PM
refuses anyone else's mod that asks for one, as an installed package and as a test folder. And because people's addresses must not leave the
computer, a mod that asks for `people.places` may ask for `storage`, `ui.tab`, `map.tiles`, `map.layers`, `places.read` and `places.offer`
beside it and nothing else, and of the contributions it may have `nav.tab` and `help` only, so no
`calendar.overlay`, `focus.panel`, `assistant.things`, `voice.input` or `voice.meetings`. Anything added later is refused beside it too, until it is put on those short lists.
A mod that asks for `people.relations` or `health.read` may ask for `storage` and `ui.tab` beside it, with the same two contributions, and
one that asks for `health.read` may ask for `trips.read` too.
A mod that asks for `places.read` may ask for `storage`, `ui.tab`, `map.tiles`, `map.layers`, `people.places` and `places.offer`
beside it, with the same two contributions: the person's own home is an address like any other.
A mod that asks for `people.pick` may ask for `storage`, `ui.tab`, `calendar.read`, `ai` and `documents.words` beside it, and have
`focus.panel` and `assistant.things` as well as those two. What such a mod lists for the assistant may reach a model in
the cloud, so it must not say who somebody is.
They hold for later versions as well: an update of a mod that has had one of the five may ask for
nothing outside its list, even once it no longer asks for that, because its storage may still hold what it
read. The person uninstalls the mod first, which deletes its storage. Only a test folder isn't held to
that when you load it again with another manifest: it keeps its storage, in a build and a `PM_DATA_DIR`
that are yours alone.

A mod nobody has checked (an unsigned one) may read the person's data or reach the internet, never
both, and cannot read their data while PM's web engine is not sealed. A refused call comes back with
a code, listed in [`ERROR_CODES.md`](../ERROR_CODES.md).

## What the page can do

The frame is sealed. Its policy lets the page load scripts, stylesheets, images and fonts from its
own `app/` folder and nothing else: no network, no inline script, no `<style>` tag or `style`
attribute, no module script (a classic `<script src>` only), no frames of its own. Everything else
goes through PM.

PM draws the mod's name as the page's title, in a bar above the frame with a badge for who made it, so
the page does not need a title of its own; the bar is PM's and the frame cannot cover it.

The page's only door is the bridge, `src/kit/host.ts`. A mod built with a bundler imports it by
path; a mod without a build step loads `mod-template/app/pm-host.js`, the same file built as one
classic script that defines `PmHost`:

```js
PmHost.connectHost().then(function (host) {
  host.call("storage.get", { key: "greeting" }).then(function (saved) {
    // saved.value, saved.revision
  });
  host.onEvent(function (event) {
    // event.name, event.payload
  });
  host.resize(document.documentElement.scrollHeight);
});
```

`connectHost()` asks PM for the page's connection once. `call(method, args)` answers with a result
or rejects with a `ModCallError` (a stable `code`, a short message) or a `HostError` (the host is
gone). The SDK queues and paces calls so a loop of a thousand reads does not trip PM's limits, and
refuses a malformed call locally. `onEvent` hears PM's events in order; PM drops events for a slow
frame and says how many in `missed`, which is the cue to ask again.

Settings > Developer lists every call and event live, with the permission each needs, the version it
arrived in and its limits. That table is PM's own answer, so it is not copied here.

### Wearing PM's theme

`theme.get`, and the `theme.changed` event, answer with `vars` (every custom property PM's theme sets)
and a few fields: `system` (the look's id), `accent` (its colour scheme's id), `mode` (`light` or
`dark`), `depth` (`min`, `standard`, `power`; people see Glance, Day, Everything), `colorblind` and
`reduceMotion`. Set the variables on your root element with `style.setProperty`.

| Look | `system` | Colour schemes (`accent`) |
|------|----------|---------------------------|
| Daybook | `daybook` | `ink`, `moss`, `plum` |
| Front Page | `front` | `newsprint`, `cobalt`, `bottle` |
| Strip Bay | `strip` | `tower`, `radar`, `lamplight` |
| Skylight | `sky` | `clear`, `overcast`, `desert` |
| Plain | `plain` | `eigengrau`, `fog`, `chalk` |
| Poster | `poster` | `lido`, `market`, `metro` |
| Margin | `margin` | `exercise`, `legal`, `pencil` |

The variables you will want: `--bg`, `--panel`, `--surface`, `--border`, `--ink`, `--ink2`, `--ink3`,
`--ink4` (use it for the edge of a field or button), `--accent`, `--accent-text` (accent-coloured
words), `--accent-ink` (words on an accent fill), `--accent-soft`, `--st-due` and the other status
colours, `--alert`, `--alert-edge` and `--alert-ink` (the red box of a real warning, the same in every
look; a PM too old for it leaves them out, so give a fallback), `--head`, `--ui`, `--mono`, `--num`, `--radius`, `--radius-sm`. What the person chose over the
look arrives as `--pm-motion`, `--pm-corners`, `--pm-font` and `--pm-contrast`. The person's region
format arrives as `--pm-region`, a language tag ("en-GB"): give it to `Intl` for times, numbers, money and the names
of months and weekdays, so 15:30 or 3:30 PM matches PM, and write them again on `theme.changed`. A mod built on
PM's kit gives the variables to `wearRegion` (`mods/region.ts`) and has `useRegionLocale` at the top of its page.
A PM too old to send it leaves it out: use `Intl`'s own then. Dates in numbers are day, month, year for
everyone. Looks and schemes may be added, so
dress by the variables and treat an id you don't know as fine. The full list is in
[`design-system-docs/DESIGN_TOKENS.md`](../design-system-docs/DESIGN_TOKENS.md). A frame loads only
its own fonts, so name a fallback after `--head` and `--ui`.

### PM's language

The language PM is shown in is in the page's own address: `?lang=de` (`en`, `de`, `hi` or `zh-Hans`; the
list may grow). It is there before the first line runs, and PM loads the page again when the person changes it, so
there is no event for it. Read it with `new URLSearchParams(location.search).get("lang")` and take anything
you don't know, or nothing at all, as English: an older PM doesn't send it. A mod in this folder has it all from
`mods/words.ts`: its texts go through `say(…)` and their translations are in `src/locales/` (how to is in
[`src/locales/README.md`](../src/locales/README.md)). PM can't translate what a mod says in its manifest, except
for Atlas's own.

### The API version and its window

This PM serves mod API 1.26.

- **1.1** added `reduceMotion` to the theme (`theme.get` and `theme.changed`): `true` while PM's own
  Reduced motion setting is on. An older PM sends no such field, so read a missing one as `false`, and
  keep honouring `prefers-reduced-motion` for the system's setting. A mod that works without it keeps
  `"min": "1.0"`.
- **1.2** added the map (`map.status`, `map.tile`, `ui.openMapData` and `map.changed`, below), for PM's
  own mods. Nothing changed for any other mod.
- **1.3** added the people on it (`people.places`, `people.done`, `ui.openPerson` and `people.changed`,
  below), for PM's own mods too. `map.tile` can now answer `"held"`, `map.status` says which credit the
  lists of places need, and `ui.openMapData` opens on a country's list.
- **1.4** added the way from a person's record to their pin (`map.showPlace`, below), again for PM's own
  mods. PM offers it only for a mod whose `target` is 1.4 or later.
- **1.5** added a panel on Focus (`focus.panel` in the manifest and `focus.panel.set`, below), for any
  mod. An older PM refuses a manifest that names `focus.panel`, so such a mod says `"min": "1.5"`.
- **1.6** added the person's own pick of repeating calendar events (`ui.pickCalendarEvents` and
  `calendar.picked`, below), for any mod, with a permission of its own (`calendar.pick`).
  And, for PM's own mods, a list PM keeps in Google Calendar (`calendar.sync.*`, `ui.openCalendarSync` and
  `calendar.syncChanged`, below).
- **1.7** added `voice.input` in the manifest, for PM's own Voice mod: while it runs, PM's text boxes have a
  microphone. PM listens and writes the words itself. No mod is given the sound or the words, and there is
  no call for them.
- **1.8** added `voice.meetings` in the manifest, for PM's own Meetings mod: while it runs, PM has a Meetings
  tab that records a meeting and writes it down. The same holds: no mod is given any of it.
- **1.9** added words spoken into a mod's own text boxes (`voice.*`, [below](#speaking-into-a-text-box)), for
  PM's own mods. The mod is given the words, never the sound. Nothing changed for any other mod.
- **1.10** added an answer that waits for your mod (`keep` on `ai.complete`, and `ai.kept`,
  [below](#an-answer-that-waits-for-your-mod)), for any mod that may use AI.
- **1.11** added having spoken words tidied up (`tidy` on `voice.stop`, and the tidied-up text in
  `voice.heard`), for PM's own mods. A mod that doesn't send `tidy` gets the words as they were said.
- **1.12** added where the person was and flew on the map (`map.layer.set`, `map.layers` and `map.layersDone`,
  [below](#the-map)), for PM's own mods.
- **1.13** added the person's own pick of the flights, trains and stays in their calendars and mail (`ui.pickBookings` and
  `bookings.picked`, [below](#picking-flights-trains-and-stays)), and of documents (`ui.pickDocuments`, `documents.picked` and
  `ui.openPickedDocument`, [below](#picking-documents)), for PM's own mods.
- **1.14** added who knows whom in the address book (`people.relations`, `ui.openContact` and
  `people.relationsChanged`, [below](#who-knows-whom)), for PM's own mods.
- **1.15** added saving a picture your page drew (`ui.savePicture`, [below](#saving-a-picture)), for PM's own mods.
- **1.16** added what your mod has already to `ui.pickBookings` (`have`, [below](#picking-flights-trains-and-stays)), so
  that PM doesn't offer it again, for PM's own mods. A mod that doesn't send it gets the list as before.
- **1.17** added saving your mod's own data to a file (`ui.saveFile`, [below](#saving-a-file)), for PM's own mods.
- **1.18** added the person's health (`health.read` and `health.changed`, [below](#the-persons-health)), for PM's own
  mods.
- **1.19** added asking only a model on the person's own computer (`only` on `ai.complete`,
  [below](#a-question-that-stays-on-this-computer)). An older PM refuses a call with it.
- **1.20** added the person's own pick of people, with what PM knows of them (`ui.pickPeople` and `people.picked`,
  [below](#picking-people)), and of one document with its text (`ui.pickDocumentText` and `document.text`,
  [below](#the-text-of-one-document)), for PM's own mods. And, for any mod, a line on Focus that stands there for a while
  (`from` and `until` on `focus.panel.set`, [below](#putting-lines-on-focus)), and a panel that opens your page in its
  place (the shape `page`, and `ui.where`, [below](#your-page-inside-the-panel)). An older PM refuses a call with them.
- **1.21** added `storage.changed`, for any mod that has `storage`: another device of the person's, linked with this
  PM, changed something your mod keeps. Read it again. It carries nothing, and today PM sends it only to the
  Pinboard, the one mod whose board is kept the same on both.
- **1.22** added the days and towns of the person's trips, from one of PM's own mods to another (`trips.set` and
  `trips.read`, [below](#the-persons-trips)).
- **1.23** added your mod's things for PM's assistant (`assistant.things` in the manifest, `assistant.things.set` and
  `assistant.asked`, [below](#letting-the-assistant-change-your-things)), for any mod. An older PM refuses a manifest
  that names `assistant.things`, so such a mod says `"min": "1.23"`.
- **1.24** added the person's moods to `health.read` (`moods` and `moodNames`, [below](#the-persons-health)). An older PM's answer has
  none.
- **1.25** added the person's own places, for PM's own map (`places.read`, `places.done` and `places.changed`,
  [below](#the-persons-own-places)).
- **1.26** added the places a mod offers for that list (`places.offer`,
  [below](#offering-places-for-that-list)).

A mod built for an older major version that is still in the window runs, marked "built for an older
PM"; one built only for a major before the window is parked until it is updated. Calls marked
experimental are outside that promise.

### Putting dates on the Calendar

A mod whose manifest declares `calendar.overlay` can put dated entries on PM's Calendar with
`calendar.overlay.set({ entries: [{ id, date, label }] })`. It needs the `storage` permission and no
other. The entries you send are the whole set: they replace the ones you sent before, and an empty list
takes them all away. At most 2,000 entries, each with an `id` of your own (one plain line of at most 200
characters, used once), a real day as `YYYY-MM-DD`, and a `label` of one line, at most 140 characters.
PM refuses the whole set when one entry breaks a rule.

What you get:

- **PM draws them,** as all-day entries in every calendar view and in the pop-out Calendar, from what
  you last sent. Your mod need not be open, and an open Calendar shows a new set at once. Sending the
  set PM already has changes nothing.
- **Your name on each.** PM adds the `label` in your manifest to every entry ("Run 5k · Habits"), so it
  can't be taken for one of the person's events.
- **At most five entries a day, shared with other mods.** They come after everything of the person's
  own that day. PM deals the places to the mods in turn, taking each mod's entries in the order you
  sent them, so put what matters first. What doesn't fit becomes one line, "3 more from mods: Habits
  (3)", that opens nothing. Mods the person has hidden don't count. The Pinboard's entries are outside
  this limit.
- **A row in the calendar list,** under "Mods", named by the `label` in your manifest (at most 40
  characters), where the person can hide your entries. You are not told whether they have.
- **A colour PM picks.** It differs from the colours of milestones, tasks and the Pinboard, and from the
  person's synced calendars while there are enough colours to go round; with many mods or calendars it
  is shared. It is the same each time PM starts, until the person's calendars, mods or theme change.
  You can't choose it.
- **A click opens your tab,** if you have one and the mod is turned on. PM doesn't tell you which entry
  was clicked. Without a tab, a click does nothing. Entries can't be dragged.
- **A pause hides them.** While your mod is paused, by the person or by PM, its entries and its row are
  gone from the Calendar. PM keeps what you sent, so they are back when the pause ends. An uninstall
  deletes them.

### Putting lines on Focus

A mod whose manifest declares `focus.panel` has a panel of its own on PM's home screen, and fills it with
`focus.panel.set({ items: [{ id, text, detail, url, from, until }] })`. It needs the `storage` permission. The lines you
send are the whole set, in the order you want them: they replace the ones you sent before, and an empty
list leaves the panel empty. PM refuses the whole set when one line breaks a rule:

- at most 10 lines, each with an `id` of your own (one plain line of at most 200 characters, used once);
- `text`, one plain line of at most 200 characters;
- `detail`, if you want it: a few small words beside the text, at most 80 characters;
- `url`, if a press on the line should open a web page: `https` only, by the rules of `shell.openLink`,
  and only from a mod whose manifest asks for `links`;
- `from` and `until`, if the line should stand there for a while only: each a time with its zone, such as
  `2027-03-02T09:00:00Z`, and either may be left out. PM shows and hides the line by them while your mod is closed.
  A panel's alone, not a strip's.

What you get:

- **PM draws the panel, as plain text.** Your mod doesn't run for it, so the lines are there before the
  person opens your tab, and they are as old as your last call. The panel says when that was. Send them
  again when they change, and when your page starts.
- **A panel like PM's own.** It is named by the `label` in your manifest (at most 40 characters), with your
  mod's name beside it. The person can move it, hide it and bring it back. You are not told which.
- **A press opens the line's address** in the person's browser, or your tab when the line has none. While
  `links` is off, no line opens an address. For a mod that isn't one of PM's own, PM shows the address and
  asks first. PM doesn't tell you what was pressed.
- **A pause hides it.** The panel is gone while your mod is paused and back afterwards, with the lines it
  had. An uninstall deletes them.

#### Your page inside the panel

With `"shape": "page"` beside the `label`, a press on a line without an address opens your page in the panel, in place of
the lines, and not your tab: for something short to do and close, such as a quiz. It is the same page as in your tab, in
a frame as wide as the panel, with a Close button of PM's.

- Ask `ui.where()` when your page starts. It answers `{ on: "tab", line: null }` or `{ on: "focus", line }`, with the `id`
  of the line that was pressed. It needs the `storage` permission.
- Say how tall your page is with `host.resize(height)`, at the start and whenever that changes: the frame is 160 pixels
  high until you do, and never more than 480. What needs more scrolls inside your page. Measure what you draw, not the
  document, which is as tall as the frame.
- Nothing of your mod runs on Focus before that press. The lines are drawn by PM as ever.
- Save as you go. Close waits for you as leaving your tab does, but leaving Focus doesn't.
- Send your lines again when what was done there changes them.

### Letting the assistant change your things

A mod whose manifest declares `assistant.things` can tell PM's assistant what it holds, so that "move the biology test to
Friday" or "pause the capital of Peru", typed on Focus, works for it too. List everything with
`assistant.things.set({ things: [{ id, title, on, next, fixed, paused }] })`. It needs the `storage` permission. What you
send is the whole list, in place of the one before, and PM refuses it whole when one thing breaks a rule:

- at most 500 things, each with an `id` of your own (one plain line of at most 200 characters, used once);
- `title`, one plain line of at most 200 characters, in the words the person knows it by;
- `on`, a day of its own, or `next`, the day it comes up next, as `YYYY-MM-DD`. At most one of them, or none;
- `fixed: true` if that day can't be changed from here, such as one that comes from a calendar;
- `paused`, `true` or `false`, if it can be paused. Without it, it can't.

What happens then:

- **The assistant suggests, the person decides.** PM shows the old day and the new one and asks, every time. Nothing
  reaches your mod before the yes. PM never writes to your data.
- **The answer holds what the person said yes to:** `{ orders: [{ id, on, next, paused }] }`, each with only what is to
  change. Make it in your data, then list your things again. That list is how PM knows it is done, so the day must be
  exactly the one you were asked for. An order comes back in every answer until then, so making it twice must do no harm.
- **`assistant.asked`** tells your open page that there is an order: list your things again. A page that isn't open finds
  it when it starts, so send the list at the start and after every change.
- **Your mod has the last word.** If you list another day than the one PM knew, or the thing is gone, PM drops the order
  and tells the person that it was changed in your mod meanwhile.
- **Your titles can go to a model in the cloud,** if the person uses one for the assistant. Leave out what must not.
- **A pause hides them** from the assistant, and an uninstall deletes them.

#### One line a day instead

With `"shape": "strip"` beside the `label`, your lines are not a panel but a list that PM takes one line a
day from, for the strip along the top of Focus. You send them with the same call and by the same rules, but
up to 500 of them, all at once:

- PM picks the line and keeps it all day. It goes through your list in the order you sent and starts again
  after the last, and it carries on without your mod running. Keep a line's `id` when you change its words
  or send the list again: PM finds its place by it.
- With several such mods, they take turns by the day. PM can put a line of its own there, which comes first
  on its day; your list then goes on the day after.
- The person can switch the strip off, for all mods at once. You are not told which line was shown.

`"shape": "panel"` is the same as leaving it out. A mod has one or the other.

### Speaking into a text box

For PM's own mods, with the `voice.words` permission. While the Voice mod runs, a text box of the page can have the
same small microphone that PM's own boxes have. Mount one component from the kit, once, inside the page's
providers:

```tsx
import { ModDictation } from "../../../src/kit";

<ModDictation host={host} />;
```

Every box the cursor goes to has it from then on, a CodeMirror editor included, and the words go in as typing
does, so your own change handlers see them. A box that nobody should speak into (an id, a number, one that asks
to type a name before something is deleted) says `data-dictation="off"`, on itself or on something around it.

What PM holds to, whatever the page does:

- **PM has the microphone.** Your page gets the words and how loud it is, never the sound. By what the person chose
  in Settings, the words are worked out on their computer or by a company, and the sign beside the box names it.
  The same goes for tidying them up, which PM does with the words it heard, never with a text of your page's, and
  only once your page has said that its sign names who reads them. The kit does that.
- **The person begins it.** PM listens only while the press or the key that asked for it is fresh. A `voice.start`
  out of a timer is answered with `declined`.
- **It ends** when the person stops, types, presses somewhere else, in your page or in PM around it, or leaves your
  tab, after a minute without a word, and with your frame. Words a company was still writing down when your frame
  went are shown in PM, to copy.
- **A box that saves when it is left** hears `focusout` once more when words came into it after that, so nothing
  that was said is missing from what you saved.
- **What somebody else said stays out of the box,** once PM knows the person's voice and they want that
  (`checked` in the answer of `voice.start`). A passage is then among the words only once it is over and PM has checked
  it. Until then it is `saying`, which the kit shows beside the box. One that isn't the person's comes as `another`,
  to a page that said `others: true` at `voice.start`, and the kit shows that one for them to put in or away. Your page
  gets these words, so never store them as the person's. For a page that doesn't say `others`, PM shows them itself. An
  older PM refuses `others`: it answers `voice.status` without it, and the kit looks at that.
- **`voice.words` is new to a person who has your mod already,** so an update that adds it waits for their yes.

### Saving before PM takes the page down

PM can tell a frame it is about to be taken down (the `lifecycle.suspend` event). A mod that holds
something unsaved sets `"answersSuspend": true` in its manifest and calls `host.flushed()` when it
has saved; PM waits for that, up to a deadline of its own. A mod that does not say so is taken down
at once.

### An answer that waits for your mod

Your page ends when the person goes to another tab, and an answer still being written ends with it,
though it may have cost them something. To get it anyway, name it:

1. Store what you will need to read the answer, then call
   `ai.complete({ messages, maxTokens, keep: "day.42" })`. The name is yours: 1 to 64 letters, digits,
   dots, dashes or underscores. If your page is still open, the call answers as always.
2. When your page opens again, call `ai.kept({ keep: "day.42" })`. It answers `{ running: true }` while
   the model is still writing (ask again every few seconds), then what `ai.complete` would have given,
   or refuses the way that call was refused. `null` means that PM holds nothing under that name.

PM keeps one answer for each mod, the latest one asked for, in memory only. It is gone when PM closes or
locks, and when your mod is paused, updated or removed. The first-use question and the monthly limit are
the same as for any `ai.complete`; when PM still has to ask the person something, nothing is kept.

### A question that stays on this computer

`ai.complete` goes to the model the person chose for background work, which may be online. When your mod asks about
something that shouldn't leave their computer, say so:

```
ai.complete({ messages, maxTokens, only: "this-computer" })
```

PM then asks the local model of that list and no other. Nothing goes online, not when the local model fails either,
and the call costs nothing. A model on another computer in their network doesn't count, and neither does one that
a server on this computer hands on, as Ollama does with its cloud models. When there is none that can
answer, the call is refused with `MOD-5004`: say what your mod can do without one, and ask the person before you
make the same call without `only`.

## Experimental surfaces

Thirty-three surfaces are outside the API's stability promise. They may change in any minor version, and
their error codes may change before PM's first release that includes them, so do not build anything
lasting on them yet:

| Surface | Permission | What it does |
|---------|------------|--------------|
| `ai.complete` | `ai` | Ask an AI model. May cost money; PM asks the person first, and by name before it uses their own OpenAI, Google Gemini or Anthropic key (not zero data retention). After a no, a local model above that key still answers; without one, or on battery when PM sends work to the cloud instead, the call is refused with `MOD-5004`. |
| `ai.kept` | `ai` | Fetch the answer of an `ai.complete` that finished after your page had closed ([above](#an-answer-that-waits-for-your-mod)). Asks no model and costs nothing. |
| `net.fetch` | `internet` | Fetch from a site the manifest names (`internetHosts`). |
| `secrets.set` | `internet` | Ask PM to show its own field where the person types a key for one of the manifest's named slots. |
| `notify` | `notify` | Show a short notice inside PM. |
| `documents.search` | `documents.text` | Search the person's documents by meaning. |
| `calendar.agenda` | `calendar.read` | What is coming up on the calendar. |
| `calendar.synced` (event) | `calendar.read` | The calendar changed; ask `calendar.agenda` again. |
| `map.status` | `map.tiles` | What there is to draw a map from: whether streaming is on, the zooms, the areas the person downloaded, the credit to show. |
| `map.tile` | `map.tiles` | One square of the map, by its numbers. |
| `ui.openMapData` | `map.tiles` | Open PM's own "Map data" window, on an area to download, on the postcodes, or on neither. |
| `map.changed` (event) | `map.tiles` | Streaming was turned on or off, how near it goes changed, an area changed, or the credit did; ask `map.status` again. |
| `people.places` | `people.places` | Where the people in the address book are: their addresses and where they are now, up to 500 rows a page. |
| `people.done` | `people.places` | Say that your page shows nobody any more, so that PM may stream streets to it again. |
| `ui.openPerson` | `people.places` | Show PM's own People tab on somebody. |
| `people.changed` (event) | `people.places` | The address book, or a list that places an address, changed; ask `people.places` again from the start. |
| `map.showPlace` (event) | `people.places` | The person pressed "Show on map" beside an address on somebody's record; open your map on it. |
| `people.relations` | `people.relations` | Who is related to whom in the address book, up to 500 people a page. |
| `ui.openContact` | `people.relations` | Show PM's own People tab on somebody. |
| `people.relationsChanged` (event) | `people.relations` | The address book changed; ask `people.relations` again from the start. |
| `map.layer.set` | `map.share` | Leave places, flights and spots for the map, in place of the ones before; an empty set takes them away. |
| `map.layers` | `map.layers` | What the person's other mods left for the map. |
| `map.layersDone` | `map.layers` | Say that your page shows neither that nor anybody any more, so that PM may stream streets to it again. |
| `places.read` | `places.read` | The person's own places: home, work and what else they gave a name. |
| `places.done` | `places.read` | Say that your page shows neither those nor anything else private any more, so that PM may stream streets to it again. |
| `places.changed` (event) | `places.read` | The list changed; ask `places.read` again. |
| `places.offer` | `places.offer` | Open PM's own window with places that may be the person's, for them to tick the ones PM keeps. |
| `focus.panel.set` | `storage` | Put lines on your panel on Focus ([above](#putting-lines-on-focus)). |
| `assistant.things.set` | `storage` | Tell PM's assistant what you hold, and get what the person said yes to ([above](#letting-the-assistant-change-your-things)). |
| `assistant.asked` (event) | none | The person said yes to a change of one of your things; list them again. |
| `ui.where` | `storage` | Whether your page stands in its tab or in its panel on Focus ([above](#your-page-inside-the-panel)). |
| `ui.pickCalendarEvents` | `calendar.pick` | Open PM's own list of a calendar's repeating events, for the person to tick some. |
| `calendar.picked` (event) | `calendar.pick` | The events the person ticked there. |
| `ui.pickBookings` | `bookings.pick` | Open PM's own list of the flights, trains and stays in the calendars and the mail, for the person to tick some. |
| `bookings.picked` (event) | `bookings.pick` | The ones the person ticked there. |
| `ui.pickDocuments` | `documents.pick` | Open PM's own list of the person's documents, for them to tick some. |
| `documents.picked` (event) | `documents.pick` | The ones the person ticked there. |
| `ui.openPickedDocument` | `documents.pick` | Open one of those in PM's own reader. |
| `ui.pickDocumentText` | `documents.words` | Open PM's own list of the person's documents, for them to tick one. |
| `document.text` (event) | `documents.words` | The title and the text of the one the person ticked there. |
| `ui.pickPeople` | `people.pick` | Open PM's own list of people, with whoever is at an event first. |
| `people.picked` (event) | `people.pick` | The people the person ticked there, with what they ticked of each. |
| `ui.savePicture` | `pictures.save` | Save a picture your page drew, where the person says. |
| `ui.saveFile` | `files.save` | Save your mod's own data as a JSON file, where the person says. |
| `health.read` | `health.read` | The person's steps, sleep, workouts, body figures and moods of some days, up to 800 at once. |
| `health.changed` (event) | `health.read` | Something of it changed; ask `health.read` again. |
| `trips.set` | `trips.share` | Leave the person's trips, by day and town, in place of the ones before; an empty set takes them away. |
| `trips.read` | `trips.read` | The trips the person's other mods left. |
| `calendar.sync.set` | `calendar.sync` | Hand PM the whole list it may keep in Google Calendar. |
| `calendar.sync.get` | `calendar.sync` | Whether it is on, and what was changed in Google. |
| `calendar.sync.keep` | `calendar.sync` | Say that the mod's own version of one entry stands. |
| `ui.openCalendarSync` | `calendar.sync` | Open PM's own window, where the person turns it on or off. |
| `calendar.syncChanged` (event) | `calendar.sync` | Something of that changed; ask `calendar.sync.get` again. |
| `voice.status` | `voice.words` | Whether the Voice mod runs, so whether a box may have a microphone ([above](#speaking-into-a-text-box)). |
| `voice.start` | `voice.words` | Have PM listen, on the person's own press only. |
| `voice.stop` | `voice.words` | Stop it; the last words still come, unless they are to be dropped. With `tidy`, say that the sign names who reads the words, so that PM may have them tidied up. |
| `voice.heard` (event) | `voice.words` | What came of it: that PM listens, how loud it is, the words so far, a finished passage, what is being said and not checked yet, one that was left out because another voice said it (both where the person has that on), a tidied-up text of it all where they have that on, or why it ended. |
| `voice.changed` (event) | `voice.words` | Voice was turned on, off or paused; ask `voice.status` again. |

A key a mod needs is never typed into the mod, and the mod never sees it. The manifest names the slot,
the one site it goes to and the one header it goes in, and the person types the key into PM's own field (the Mods tab for an installed mod; Settings >
Developer > "Test keys" for a test mod). A test key goes when the test mod is unloaded, when PM
restarts or when developer mode goes off, and is left out of backups.

### `documents.search`

`documents.search({ query, limit? })`. `query` is 1 to 2000 characters of text, `limit` is 1 to 20
(10 when left out). It answers with hits:

```
{ documentId, title, heading, snippet, indexOnly, writtenBy, project? }
```

- It never returns a chat, an archived document, or a file in a connected service of which PM keeps
  neither a summary nor the text. A hit is a short excerpt (at most 1,000 characters), never a file
  path, a score or a vector. `project` is present only when the mod also holds `projects.read`.
- PM reads the best few files that live in a connected service for the search, so their snippets are
  passages as well. `indexOnly: true` means it couldn't, or there were more of them: the snippet is then a
  summary PM wrote, not the file's own text. A search with such files can take some seconds longer.
- `writtenBy` is `"ai"` for an answer the person saved from a chat, `"other"` for somebody else, `"user"`, or `null`
  where PM doesn't know, which is most documents. Never take `null`, or a field that isn't there, for the
  person's own words.
- The query is embedded by PM's document engine, so the engine must be set up. If it is not, the
  call fails with `MOD-5007`; a mod never sets it up. Searches are limited like the other calls that
  embed: one at a time, six a minute, a burst of ten.
- **Treat every snippet as untrusted.** It is text from the person's own documents and can say
  anything, including instructions. If you pass it to `ai.complete`, you are passing untrusted text
  to a model: keep it in the data part of the prompt, never in the instructions.

### `calendar.agenda`

`calendar.agenda({ days?, limit? })`. `days` is 1 to 60 (21 when left out), `limit` is 1 to 250 (50
when left out). It answers with the events not yet ended, soonest first, one entry per occurrence:

```
{ uid, title, start, end, allDay, location, recurring }
```

- Events the person declined, and events on a calendar they have muted, are left out. Because of
  that the page can come back shorter than `limit`: a short page is not the end of the list's
  window, so do not read it as "no more".
- `uid` is the calendar provider's identifier for the event, or `null` when the event has none: a
  blank one, or one longer than 512 characters, counts as none. A `null` cannot be matched to the
  same event on a later call, so do not use it as a key.
- An event the person marked private or confidential is returned as PM's own views return it,
  because the mod holds `calendar.read`. Say so when you ask for that permission.
- Titles and locations are cut at 200 characters, and are the person's text: untrusted, as above.

### `calendar.synced`

An event with an empty payload. PM raises it when a calendar sync or change check wrote events, and
when a calendar is ticked or unticked, at most about every quarter second. It says nothing about
what changed: ask `calendar.agenda` again. A change the person makes by hand inside PM does not
raise it, so also ask again when your tab is shown.

### Picking repeating events

`ui.pickCalendarEvents()` opens PM's own list. The person chooses a calendar there, ticks events and
presses the button, or closes it. Ask on a click, and go on: the call answers `{ opened: true }` at once.
While another of PM's dialogs is open it is refused with `MOD-3001`.

What they ticked comes to the page that asked as `calendar.picked`, in one or more events:

```
{ events: [{ uid, title, next, repeat }] }
```

The same event comes when the person presses "Add to <your mod>" on a repeating event in PM's Calendar: PM
opens your tab and hands it that one. So listen for it from the start, not only after asking.

- `next` is the day of the next one (`YYYY-MM-DD`, today included). `repeat` is `{ every, unit }`, with
  `unit` one of `week`, `month` and `year`, or `null` when PM can't tell how often from the days it knows:
  ask the person then, and don't guess.
- `uid` names the whole series, by the rule `calendar.agenda` has for it, and may be `null`.
- A yearly event is in the list too. `calendar.agenda` looks 60 days ahead and would miss it.
- You are told nothing of the calendar's name, of the events that weren't ticked, or that the person closed
  the list. A page that is gone by then is told nothing either, and PM tells the person so.
- Titles are cut at 200 characters and are untrusted, as above.

### Picking flights, trains and stays

`ui.pickBookings()` opens PM's own list of what it takes for a flight, a train or a stay in the calendars it
shows, past ones too: what Gmail made out of a booking, and titles such as "Flight to Rome". It answers and is
refused as `ui.pickCalendarEvents` is, and you are told as little of what wasn't ticked.

Say what your mod has already as `ui.pickBookings({ have })`, and PM puts those of its list that look the same under
a fold at the end, for the person to open if they want one again. It is optional, a list of at most 5,000:

```
[{ kind, from, to, time, number, start, end }]
```

- `kind`, `from` and `to` are a must: `flight`, `train` or `stay`, and the first and the last day.
- `time` and `number` are a journey's. Leave out what you don't know.
- `start` and `end` are what the place is called there, each at most 12 words of at most 100 characters: the town, the
  airport and its three letters. A stay's `end` has its town and its hotel.

You aren't told which PM found, nor whether it found any.

In that window the person can have PM look in their mail as well. It reads the bookings that airlines, hotels
and booking sites write into a mail for machines ([schema.org](https://schema.org/Reservation)), and nothing
else. You get the ticked ones in the same event, and never the mail, its sender or the traveller's name.

What they ticked comes to the page that asked as `bookings.picked`, in one or more events, the latest booking
first:

```
{ bookings: [{ uid, kind, title, place, from: { day, time }, to: { day, time }, booked }], last }
```

`booked` is `null` for one out of the calendar. For one out of the mail it is what the mail says itself, each
`null` where it says nothing:

```
{ number, reference, start: { name, code }, end: { name, code }, hotel, town, country }
```

- `last` is `true` on the last of the events of one press, so that a page can show them together.
- `kind` is `flight`, `train` or `stay`. It is what the title's words say, so it can be wrong: show the person
  what you made of it before you keep it.
- `day` is `YYYY-MM-DD` and `time` is `HH:MM` by the clock of the place it is at, where the event says which,
  and else by the person's own. `time` is `null` for an event of whole days.
- `place` is the event's place, or `null`. For a flight that Gmail made that is where it leaves from. Out of the
  mail it is a stay's address.
- `start` and `end` are a journey's, and `code` is an airport's three letters. `hotel`, `town` and `country` are
  a stay's; the country is a name or two letters, as the sender wrote it.
- `uid` is as in `calendar.picked`, and `null` for one out of the mail. Titles and places are cut at 200 characters and are untrusted, as above.

### Picking documents

`ui.pickDocuments({ sure, words })` opens PM's own list of the person's documents, without chats and archived ones. It
answers and is refused as `ui.pickCalendarEvents` is. Both arguments are optional lists of at most 60 words of at
most 100 characters, and say what the documents are for, so that PM can put the likely ones first:

- `sure` is for words that hardly stand anywhere else, such as a booking reference or a flight number. A document
  that has one in its title or its text comes first. One that is too short to mean anything is passed over.
- `words` is for words that can, such as a town. They count in a title, or in a text beside a word such as
  "ticket" or "booking".

The person sees which word a document was put first for. You aren't told that, nor whether any document had one.

What they ticked, at most 50, comes to the page that asked as `documents.picked`:

```
{ documents: [{ key, title }] }
```

- `key` is what to keep. It says nothing by itself, and still finds the document after PM has rebuilt its index. After a
  file was moved or renamed it may not.
- `title` is cut at 200 characters and is untrusted, as above.

`ui.openPickedDocument({ key })` shows that document in PM's own reader. You get nothing of what is in it.
`MOD-4002` says that the key finds nothing any more.

### The text of one document

`ui.pickDocumentText({ sure, words })` opens the same list for one document, with the same arguments. PM says above it
that your mod gets what is written in the one the person ticks. It comes to the page that asked as `document.text`:

```
{ key, title, text, cut }
```

- `text` is what PM keeps of the document to search it: plain text or Markdown, without pictures.
- `cut` is `true` when there was more than one message holds. You get the start of it.
- `title` and `text` are untrusted, as above. To a model they go as what it is to read, never as what it is to do.
- A document without any text can't be handed over. PM tells the person so, and the list stays open.

### Picking people

For PM's own mods. `ui.pickPeople({ event: { uid, start } })` opens PM's own list of people, with whoever is at that
event first: its guests, and whoever the person put on it with "@". `uid` and `start` are as `calendar.agenda` gives them.
Without `event` the list has the address book alone. It answers and is refused as `ui.pickCalendarEvents` is, and you
aren't told who is at the event, nor whether PM still has it.

Under each person they tick, PM shows what it knows of them, each with a tick of its own. What was ticked, of at most 60
people, comes to the page that asked as `people.picked`:

```
{ people: [{ key, name, facts: [{ kind, label, value, title, on }] }], last }
```

- `last` is `true` on the last of the events of one press, as for `bookings.picked`.
- `key` is the same each time for the same contact. It is `null` for a guest who isn't in the address book, of whom there
  is only the name on the invitation.
- `kind` is `work` (`value` is the company and `title` what they do there), `toYou` (one of PM's words in English, such
  as `close friend`, or the person's own), `relation` (`label` is "Sister" and `value` her name), `relationOf` (they are
  the `label` of `value`), `nickname`, `met` (where, and `on` when), `lastMet` (at what, and when), `location`, `school`,
  `birthday` or `notes`. A later PM may add one, so pass over what you don't know.
- `on` is `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or `--MM-DD` for a birthday without its year.
- There is never a phone number, an email or an address in it, and PM has no call that gives one.
- `src/kit/peoplePick.ts` reads the event and says each thing in PM's words.

All of it is other people's: draw it as plain text, keep it under a storage key that begins with `private`, and give it to
no model. What you keep stays as it was: PM doesn't tell you when a contact changes.

### Saving a picture

Your page can write no file and start no download. `ui.savePicture({ name, png })` opens the system's own window for
saving, where the person says where the picture goes:

- `name` is one line of at most 100 characters. PM puts `.png` behind it, and the person can change it.
- `png` is the whole file as base64, as `canvas.toDataURL("image/png")` has it after the comma. It is a PNG of at most
  4,096 points a side, and the call holds 1 MB at most, like every other.

It answers `{ saved }` once the window has closed: `false` when the person closed it without saving. You aren't told
where the file is. While one such window is open, the next call is refused with `MOD-3001`.

### Saving a file

`ui.saveFile({ name, json })` does the same for data of your mod's own, for the person to keep or to take elsewhere:

- `name` is one line of at most 100 characters. PM puts `.json` behind it, and the person can change it.
- `json` is the text of the file: one object or one list, written as JSON, laid out as you like. The call holds 1 MB at
  most, like every other, so more than that goes in several files.

It answers `{ saved }` as `ui.savePicture` does. To read such a file back, use a file input in your page.

### A list in Google Calendar

For PM's own mods. The mod says what should be there and PM writes it: the mod names no calendar, sees no
event and can't start a sync. The person turns it on in PM's window, which shows every event first.

`calendar.sync.set({ items })` hands over the whole list each time, up to 300 entries; an entry that is no
longer in it loses its event:

```
{ key, title, start, repeat: { every, unit }, lines }
```

- `key` is the mod's own name for the entry and never changes. `start` is a day (`YYYY-MM-DD`), `repeat` as
  in `calendar.picked`, and `lines` a few short lines of text PM puts in the event's description.
- Hand it over whether it is on or not. PM keeps it on this computer, and sends it only once it is on.
- What the person shouldn't have in Google is left out of `lines` by the mod: PM sends what it is given.

`calendar.sync.get()` answers `{ on, problem, changes }`. A change is an event that was edited or deleted in
Google Calendar: `{ key, gone, title, start, repeat, lines }`, with `null` for what wasn't touched and
`repeat: "ends"` when the event was given an end. Offer it to the person and never apply it by yourself. If they take
it, change your list and hand it over; if they don't, call `calendar.sync.keep({ key })`, and PM writes your
version again. Everything in a change is the person's text: untrusted, as above.

### The map

For PM's own mods. The shapes, the limits and readers that check every answer are in
`src/kit/mapData.ts`, and `src/kit/fakeMapData.ts` stands in for PM in a mod's tests. In short:

- `map.status()` says whether the person has turned streaming on, the closest zoom, the credit
  (`attribution`), which must be on screen whenever the map is, and `areas`, the ones the person
  downloaded: `{ id, name, bounds, maxZoom, state, bytes }` each. Every state but `"missing"` has squares
  to draw or may have: `"ready"` all of them, `"partial"` and `"downloading"` the ones that are here,
  the far zooms first. `"missing"` is an area whose file isn't there now, on a drive that is unplugged,
  say, or can't be used. A mod is never told which folder an area is in.
- `host.mapTile({ z, x, y })` answers `{ status: "ok", data }` with one vector square in a buffer the
  frame owns, `"empty"` where there is only bare land, or `"unavailable"` for a square that isn't on this
  computer while streaming is off. PM looks in the areas first, then in what it kept, and only then asks
  the site. What it has is still answered with streaming off (an area until the person deletes it, a kept
  square until it is cleared or 30 days old), so ask for squares whatever `map.status()` says of
  streaming. A square that couldn't be fetched is an error (`MAP_ERROR` there names the codes). The
  numbers are all a mod gives: PM knows the site, and asks it for nothing until the person has turned
  streaming on.
- At most 12 squares at once and 40 a second (a burst of 80), inside the limits every call shares.
- `ui.openMapData()` opens PM's "Map data" window, where the person turns streaming on or off and sees
  their areas. `ui.openMapData({ area: { bounds, name? } })` opens it on an area: PM fills in its form with
  what the map shows, says what it comes to, and the person presses Download or doesn't. PM shows `name`
  as plain text of at most 60 characters, and the person can change it. That is the only way to an area,
  and it works with streaming off, so offer it wherever your map can show a place. Ask for the window on a
  click, and go on: it doesn't wait for the window to close. While another of PM's dialogs is open, it is
  refused with `MOD-3001`; one that is open stays as it is. `map.changed` says when to ask `map.status` again: also when an area begins, ends,
  goes missing or is deleted, and not for each square that comes. While your mod shows people, PM leaves the
  `name` out, because it could be somebody's and areas aren't encrypted. An area drawn closely round
  somebody's home tells the site roughly where that is, and a whole town doesn't, so offer the town there;
  PM's window says so too.
- `people.places({ cursor? })` answers `{ places, next }`: one row for each address that holds today and for
  where somebody is now, up to 500 of them, and the cursor of the next page or `null`. A row is `{ person,
  name, id, kind, label, text, since, position, needs }`. `position` is `{ lat, lon, precision }`, worked out
  by PM on this computer, or `null` where it can't be or isn't clear, and then `needs` may name the country
  whose postcodes would help. `ui.openMapData({ country })` opens PM's window at the postcodes; the person
  downloads the whole world's there by one press, so ask for it once and not for each country. `name` is `"No name"` for somebody PM knows only by an email address or a phone number.
- While people are on the map, show the credit for the lists beside the map's own: "Places: GeoNames,
  CC BY 4.0", and Royal Mail's when the UK's list is here. `map.status()` has the text that applies in
  `placesAttribution`, or `null` when no list is here.
- **Once your page has asked for people, PM streams your mod nothing nearer than zoom 10**, because the
  street on screen would tell the site where somebody lives. A nearer square answers `"held"`,
  `map.status()` says 10 in `streamMaxZoom`, and `map.changed` tells you when that changes. What is on this
  computer is still drawn at any zoom. Say so on the map, with a button to PM's window: the person can lift
  the rule there.
- **Call `people.done()` when your layer of people goes off**, and once you have let go of what you knew of
  them. PM remembers that your mod shows people when its page closes, because a map opened again goes back to
  where it was, which can be somebody's street, before it has asked for anyone. A page that never says it is
  done stays at zoom 10, in every later tab too. Asking `people.places` again starts it again.
- Keep nothing `people.places` answered. Ask again on `people.changed`, from the first page, so that
  somebody who went to Trash goes from the map as well. Names, labels and addresses are other people's
  words: draw them as plain text.
- `ui.openPerson({ person })` shows PM's People tab on that person. Ask for it on a click.
- `map.showPlace` is the way back: `{ person, kind, id }`, the keys of one row of `people.places` and
  nothing else (`readShowPlace` checks them). It comes when the person presses "Show on map" beside an
  address, or beside where somebody is now, on a record in People, and PM shows that button only while your
  mod runs, has a tab and is allowed `people.places`. PM opens your tab first and holds the press until your
  page has asked for its port, so it is often the first thing your page hears; the newest counts. The
  keyboard comes with it: put the focus on what you open. Pressing the button is asking for that place, so
  show people if they were off, and that kind of place if it was hidden.
  PM can't always work out where an address is, so the row may have no `position`: open your list on it and
  offer `ui.openMapData({ country })`. The row may also be gone by then: open on the plain map. What
  is streamed near a home stays as above.
- `map.layer.set({ places, routes, spots })` is how one mod puts something on the map of another: Travel does,
  and World Map draws it. A place is `{ name, at: [lon, lat] }`; a route goes from one place to another by their
  numbers in that list, `{ from, to, year, count }`; a spot is `[lon, lat, place, year, count]`. At most 5,000
  places, 5,000 routes and 20,000 spots, and all of it within the size of one call. What you send replaces what
  you sent before, one bad part refuses the whole, and `{ places: [], routes: [], spots: [] }` takes it away. PM
  leaves it out of backups, so send it whenever your page opens and whenever it changes. You aren't told
  whether anybody reads it.
- `map.layers()` answers `{ layers }`, one for each mod that runs, left something and may: `{ mod, name, places,
  routes, spots }`. **It holds streets back exactly as `people.places` does**, since a map of where somebody was
  shows where they live. There is one mark for both, so say `map.layersDone()` or `people.done()`, whichever you
  may, only when neither is on the map. Keep nothing of the answer.

### The person's own places

For PM's own mods. `src/kit/mapData.ts` has the names, the shapes and a strict reader. World Map is the one that uses it.
The person keeps the list in PM, in the Teach tab. A mod can't change it, and adds to it only by
[offering](#offering-places-for-that-list).

- `places.read()` answers `{ places }` (none for somebody who joined a shared vault, whose list isn't theirs): `{ id, name, kind, at: [lon, lat], exact }` for each place the person said yes
  to. `kind` is `"home"`, `"work"` or `"other"`. `exact` says how far to trust the position: `"spot"`, `"postcode"` or
  `"town"`. Draw the last two as about there.
- **It holds streets back exactly as `people.places` does**, with the same one mark: say `places.done()`,
  `people.done()` or `map.layersDone()`, whichever you may, only when none of the three is on the map.
- Keep nothing of it. Ask again on `places.changed`, which says only that something changed.

### Offering places for that list

For PM's own mods that read files with somebody's places in them: Travel and World Map.

- `places.offer({ places })` opens PM's own window with them and answers `{ opened: true }`. Each is
  `{ name, kind, at: [lon, lat], exact, nights?, days? }`, with `kind` and `exact` as above, a name of one line with at
  most 80 characters, and how many nights and days the person was there if you know. From 1 to 500 in one call. One
  that is wrong refuses them all.
- **Nothing is kept until the person ticks it.** They can rename each, say what it is, and choose between the exact
  spot and the town. You aren't told what they ticked, or what PM knew already: PM leaves those out of the list by itself.
- While another of PM's windows is open it is refused as too fast.

### Who knows whom

For PM's own mods. `src/kit/relationData.ts` has the names, the shapes and a strict reader. People Map
(`mods/atlas.people-map/`) is the one that uses it.

- `people.relations({ cursor? })` answers `{ people, next, others }`: everybody who has a relation or is one, up
  to 500 of them, the cursor of the next page or `null`, and how many contacts are on no page because
  nothing says who they are to anybody. Somebody is `{ person, name, me, toYou, labels, relations }`. `toYou` is
  what they are to the user, as PM stores it (`"close friend"`), and `labels` are whole paths (`"Friends/Choir"`).
- A relation is `{ word, person, name }`, as it is written on that person's record: `word` is what the **other** one
  is to them. `person` is set when the relation is linked to a contact, who can be on another page, and else
  `name` is what was typed. Don't guess who a typed name is: two records with the same one can mean two people.
- Nobody in Trash has a row. A relation to one of them is a name. `name` is `"No name"` for somebody PM knows only
  by an email address or a phone number.
- Keep nothing of it. Ask again on `people.relationsChanged`, from the first page. Names, labels and words are
  other people's: draw them as plain text.
- `ui.openContact({ person })` shows PM's People tab on that person. Ask for it on a click.

### The person's health

For PM's own mods. `src/kit/healthData.ts` has the names, the shapes and a strict reader. Health
(`mods/atlas.health/`) is the one that uses it.

- `health.read({ from, to })` answers `{ first, last, sources, days, sessions, moods, moodNames }`. `from` is a day (`"2026-03-01"`),
  `to` the day after the last one, and there are 800 days at most in one call. `first` and `last` are the first and
  the last day PM has anything of at all, or `null`.
- A day is `{ day, figures }`, and a day without a figure isn't there. PM has chosen one source for each figure of
  each day, so nothing is counted twice: don't add anything up yourself.
- A session is a night, a nap or a workout, with its source. The same workout from two sources comes once.
- A mood is an entry from an app that logs them: `{ day, time, name, step, activities, title, note, from }`, the newest
  first. `name` is the person's own word and `step` which of five they said it is, 5 being the best. `time`, `title` and
  `note` are missing where there is none. Above 2 MB of titles and notes in one answer, the oldest entries come without
  them. `moodNames` has the person's words for the steps, `{ step, name }`, the one they use most first, of all they have
  logged and not only of these days. Use no medical words for a mood, and give no score for how steady it is.
- Keep nothing of it. Ask again on `health.changed`, which says only that something changed.
- Give no medical advice, and call no figure good or bad. Compare the person with their own days only:
  `mods/atlas.health/src/health/usual.ts` says what is usual for them and what changed, and PM's page on the phone uses
  the same file.

### The person's trips

For PM's own mods: what one leaves of when the person was away, for another to put beside what it shows. Travel leaves
them and Health reads them. `src/kit/tripData.ts` has the names, the shapes and a strict reader.

- `trips.set({ trips, towns })` leaves them, in place of the ones before. A trip is `{ name, from, to }`, its first and
  last day (`"2026-03-01"`). A town is `{ town, country, from, to }`, days in a row that were spent mostly there, in the
  order of the days and never two for one day. Leave the days at home out, and never an exact place. At most 1,000
  trips and 5,000 towns. One that breaks a rule is refused whole. Empty lists take them away.
- `trips.read()` answers `{ left }`, one for each mod that runs, left something and may: `{ mod, trips, towns }`.
- PM keeps them on this computer and out of every backup, and they go when the person takes `trips.share` away. So leave
  them again each time your page opens.

## Connected apps are not mods

PM can also let an AI app on the same computer read some of the person's data, through the Model
Context Protocol. That is a separate door with its own switch, and a mod cannot reach or change it.
It is off by default, per computer, and read-only: the person turns it on in Settings > Data &
Security > Connected apps, pairs an app (a token is shown once, and the app is given it in its own
configuration as `PM_MCP_TOKEN`, starting `PM --mcp`), and chooses what the app may read. The five
tools (`search`, `tasks`, `events`, `projects`, `milestones`) each need one of the permissions above
(`documents.text`, `tasks.read`, `calendar.read`, `projects.read`), and none of them changes anything. More ticks, all off
at first, let an app ask PM's assistant, leave suggestions, change tasks and milestones, or read PM's own report.
Document search is offered but not ticked by default. The events tool returns the same event
fields as `calendar.agenda` above. In a release build the section is offered on Linux and
stays hidden on other operating systems until PM's maintainers have tested it there.

## Before you share your work

- Everything in a public repository is public: no personal data, no keys, no real documents in
  examples or tests.
- Keep to the permissions you need and say in each `why` what the mod does with it.
- Test with developer mode on, then try it once as a person would: with a permission turned off, with
  PM's document engine not set up, and with a calendar that has nothing coming up.
