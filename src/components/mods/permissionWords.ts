// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What each permission means, in plain words, for the screens PM draws about a mod (Mods spec §1.5's
// table). The backend sends a permission's id, its class and the maker's own reason; the words for the
// id are PM's, so a maker can't dress "reads all your documents" up as something else, and a screen
// never shows the user a dotted name. The maker's reason is shown beside these, as the maker's.
// `permissionWords.test.ts` pins the list to the backend's table.

import type { ModPermission, PermissionClass } from "../../lib/modsTypes";
import { MONEY_PROMPT_WORDS } from "./aiMoneyWords";
import { modText } from "./modText";
import { say } from "../../kit/lib/words";

/** What a screen says about a permission that has no checkbox of its own (one asked at install gets
 *  a checkbox instead). */
export function standingLine(
  p: Pick<ModPermission, "when" | "offBecause"> & { id?: string },
): string {
  switch (p.when) {
    case "auto":
      // `ai` is "on" for a first-party mod but is not free in general: the money question still
      // comes, from the call, the first time a request would cost something.
      return p.id === "ai" ? MONEY_PROMPT_WORDS.standingAuto() : say("Always on.");
    case "first-use":
    case "install-then-first-use":
      return say("PM asks you the first time the mod needs this.");
    case "never":
      // Nothing the person does turns it on, so it never says "until you turn it on".
      return p.offBecause ?? say("Only a mod Atlas made and signed can have this.");
    default:
      // "ask" (a mod nobody has checked, one permission at a time) and anything PM doesn't know:
      // off until it is turned on from the Mods tab.
      return p.offBecause ?? say("Off until you turn it on in the Mods tab.");
  }
}

/** A widening an update asks for, in words (`permission:<id>`, `host:<site>`, `secret:<name>`,
 *  `contribution:<what>`, as the backend lists them). One PM doesn't know is shown as it is. */
export function wideningWords(w: string): string {
  const at = w.indexOf(":");
  const kind = at < 0 ? "" : w.slice(0, at);
  const rest = at < 0 ? w : w.slice(at + 1);
  switch (kind) {
    case "permission":
      return permissionWords(rest);
    // The site, key name and contribution are the mod's own words: one plain line each.
    case "host":
      return say("Reach {rest} on the internet", { rest: modText(rest) });
    case "secret":
      return say("Keep a saved key called “{rest}”", { rest: modText(rest) });
    case "contribution":
      if (rest === "focus.panel") return say("Have a panel of its own on Focus");
      if (rest === "assistant.things")
        return say("Let PM's assistant read its list and suggest changes to it");
      if (rest === "voice.input")
        return say("Put a microphone on PM's text boxes, and let you talk with the assistant");
      if (rest === "voice.meetings") return say("Add a Meetings tab that records");
      return say("Add something of its own to PM: {rest}", { rest: modText(rest) });
    default:
      return modText(w);
  }
}

const WORDS: Record<string, string> = {
  storage: say("Keep its own saved data inside PM"),
  "ui.tab": say("Have a tab of its own in the sidebar"),
  notify: say("Show you notices inside PM"),
  "projects.read": say("Read your projects, milestones and tags"),
  "tasks.read": say("Read your tasks"),
  "documents.meta": say("See your documents' titles, projects, tags, dates and types"),
  "documents.vectors": say("Read the numbers PM uses to tell how alike your documents are"),
  "documents.text": say("Read the text of your documents and search them"),
  "calendar.read": say("Read the time, title and place of your calendar events"),
  "calendar.details": say("Read your calendar events' guests, organiser, description and links"),
  "tasks.write": say("Add tasks, and change your tasks' status"),
  "milestones.write": say("Add milestones, and change your milestones"),
  "documents.write": say("Save notes into your documents"),
  ai: say("Ask an AI model to do things for it, which can cost money"),
  internet: say("Send and fetch things from sites on the internet"),
  links: say("Open web links in your browser"),
  "map.tiles": say("Show map data that PM downloads or streams when you choose it"),
  "people.places": say(
    "Read the names, addresses and current places of the people in your address book",
  ),
  "calendar.pick": say("Ask you to pick repeating events from your calendar"),
  "calendar.sync": say("Give PM a list to keep in your Google Calendar, if you turn that on"),
  "voice.words": say("Take the words you speak into its text boxes"),
  "map.share": say("Give the World Map the places and flights it keeps"),
  "map.layers": say("Read the places and flights your other mods give it"),
  "bookings.pick": say("Ask you to pick flights, trains and stays that PM finds"),
  "documents.pick": say("Ask you to pick documents, and open those in PM"),
  "people.relations": say(
    "Read the names and labels in your address book, and who is related to whom",
  ),
  "pictures.save": say("Save pictures it draws, where you say"),
  "files.save": say("Save what it keeps to a file, where you say"),
  "health.read": say("Read your steps, sleep, workouts, body figures and moods"),
  "people.pick": say("Ask you to pick people, and get what you tick of each"),
  "documents.words": say("Ask you to pick a document, and read that one"),
  "trips.share": say("Give Health the days and towns of your trips"),
  "trips.read": say("Read the days and towns of your trips that Travel gives it"),
  "places.read": say("Read your own places: their names and where they are"),
  "places.offer": say("Offer places for your own list, for you to tick"),
};

/** What a permission's one line leaves open and the person should know before they say yes. Only what PM
 *  itself holds to: `people.places`, `people.relations`, `people.pick`, `health.read` and `places.read` are refused beside `internet` and `links` (`ABOUT_PEOPLE` in
 *  package.rs). "Of its own", because `map.tiles` may stand beside it: PM fetches the squares of the map
 *  the mod looks at. And what `map.status` tells a mod beside the map itself: an area's name is the
 *  person's own word for a place they looked at. */
const NOTES: Record<string, string> = {
  "map.tiles": say(
    "It also sees which areas of the map you downloaded and what they are called, but not where you keep them.",
  ),
  "people.places": say(
    "It can't read phone numbers, emails or notes, and it has no internet access of its own: PM refuses that to any mod that asks for this.",
  ),
  "calendar.pick": say(
    "PM shows you the list. The mod sees only the events you tick: their title, the day of the next one and how often they repeat.",
  ),
  "calendar.sync": say(
    "It is off until you turn it on in PM's own window, which shows what will be written. PM writes it, never the mod, and the mod isn't told which calendar it is. What is on the list then goes to Google.",
  ),
  "voice.words": say(
    "Only while the Voice mod is on, and only after you press its microphone or the shortcut. PM listens, and the mod gets the words, never the sound.",
  ),
  "map.share": say(
    "Only a map that Atlas made can read them, and only if you allow that map to. PM keeps them on this computer and leaves them out of backups.",
  ),
  "bookings.pick": say(
    "PM lists the ones in your calendars, and in your mail when you ask it to. The mod gets only what you tick there: what it is called, its place, days and times, and out of a mail the flight or train number and the booking reference. It never gets the mail.",
  ),
  "documents.pick": say(
    "PM shows you the list. The mod gets only the titles of the documents you tick. It can't read what is in them, and it can't see your other documents.",
  ),
  "people.relations": say(
    "It can't read phone numbers, emails, addresses or notes, and it has no internet access: PM refuses that to any mod that asks for this.",
  ),
  "pictures.save": say(
    "Your system asks you each time where the picture goes, and nothing is saved if you close its window. The mod learns only whether it was saved.",
  ),
  "files.save": say(
    "Your system asks you each time where the file goes, and nothing is saved if you close its window. The mod learns only whether it was saved. The file isn't encrypted, so keep it somewhere safe.",
  ),
  "health.read": say(
    "It has no internet access and no AI. All it can read beside this is when you were on a trip and in which town, if you allow it: PM refuses the rest to any mod that asks for this.",
  ),
  "trips.share": say(
    "Only Health can read them, and only if you allow it to. It gets the name of a trip, its days and the towns, never an exact place. Travel gets none of your health figures. PM keeps the trips on this computer and leaves them out of backups.",
  ),
  "places.offer": say(
    "PM shows them in a window of its own and keeps only the ones you tick. It isn't told which those are, or what is on your list already.",
  ),
  "places.read": say(
    "They show where you live, so it has no internet access of its own and no AI: PM refuses that to any mod that asks for this. While they are on the map, PM streams it no closer than a town, unless you told PM that it may.",
  ),
  "people.pick": say(
    "PM shows you the list. The mod gets only the names and the things you tick there, never a phone number, an email or an address, and it has no internet access: PM refuses that to any mod that asks for this.",
  ),
  "documents.words": say(
    "PM shows you the list. The mod gets the title and the text of the one you tick, and it can't see your other documents.",
  ),
  "map.layers": say(
    "They can show where you live. While they are on the map, PM streams it no closer than a town, unless you told PM that it may.",
  ),
};

/** The permission ids this file has words for (the test compares them to the backend's). */
export const PERMISSION_IDS: readonly string[] = Object.keys(WORDS);

const CLASS_WORDS: Record<PermissionClass, string> = {
  local: say("Stays inside PM"),
  read: say("Reads your data"),
  write: say("Changes your data"),
  money: say("Can cost money"),
  egress: say("Reaches outside PM"),
};

/** What a permission lets a mod do. An id PM has no words for is shown as it is, never hidden. */
export function permissionWords(id: string): string {
  return Object.prototype.hasOwnProperty.call(WORDS, id) ? WORDS[id] : say('Use "{id}"', { id });
}

/** The second line a permission has under its first, or null: most need none. `PermissionNote` draws it. */
export function permissionNote(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(NOTES, id) ? NOTES[id] : null;
}

/** The kind of thing a permission touches. A class PM doesn't know says nothing rather than
 *  guessing. */
export function classWords(cls: string): string | null {
  return Object.prototype.hasOwnProperty.call(CLASS_WORDS, cls)
    ? CLASS_WORDS[cls as PermissionClass]
    : null;
}
